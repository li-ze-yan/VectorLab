export interface SyncStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function memoryStorage(): SyncStorage {
  const entries = new Map<string, string>()
  return {
    getItem: (key) => entries.get(key) ?? null,
    setItem(key, value) {
      entries.set(key, value)
    },
    removeItem(key) {
      entries.delete(key)
    },
  }
}

// 获取存储区本身也可能抛错，仅在实际操作时求值。
export const localStorageArea = (): SyncStorage => window.localStorage
export const sessionStorageArea = (): SyncStorage => window.sessionStorage

export type StorageIssue = 'future' | 'invalid' | 'unavailable' | 'conflict' | 'write'
export interface StorageChange {
  storageArea: SyncStorage | null
  key: string | null
  newValue: string | null
  oldValue?: string | null
}
export interface StorageRead<T> {
  data?: Partial<T>
  issue?: StorageIssue
}
export interface StorageOptions<T extends object> {
  key: string
  version: number
  defaults: T
  fields: Partial<Record<keyof T, (value: unknown) => boolean>>
  migrate?: (version: number, record: Record<string, unknown>) => unknown
  clearOn: 'reset' | 'identity'
  ttlMs?: number
  sync?: boolean
  area?: () => SyncStorage
  now?: () => number
}

interface Snapshot {
  area: SyncStorage
  raw: string | null
  localEdit?: boolean
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const timestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export function createStorage<T extends object>(options: StorageOptions<T>) {
  const {
    key,
    version,
    fields,
    ttlMs,
    migrate,
    sync,
    now = Date.now,
    area = localStorageArea,
  } = options
  const names = Object.keys(fields) as Array<keyof T & string>
  if (
    !key ||
    !timestamp(version) ||
    !names.length ||
    (ttlMs !== undefined && (!timestamp(ttlMs) || !ttlMs))
  )
    throw new TypeError('存储策略无效')

  function accepts(name: keyof T, value: unknown) {
    return (
      (typeof value === 'boolean' ||
        typeof value === 'string' ||
        value === null ||
        (typeof value === 'number' && Number.isFinite(value))) &&
      fields[name]?.(value)
    )
  }
  const defaults: Partial<T> = {}
  for (const name of names) {
    if (!Object.hasOwn(options.defaults, name) || !accepts(name, options.defaults[name])) {
      throw new TypeError('持久化字段缺少合法默认值')
    }
    defaults[name] = options.defaults[name]
  }

  let snapshot: Snapshot | undefined
  let protectedVersion = false
  let needsReview = false

  function inspect(raw: string | null): StorageRead<T> & { expired?: boolean } {
    if (raw === null) return { data: { ...defaults } }
    try {
      const record: unknown = JSON.parse(raw)
      if (!isRecord(record)) return { issue: 'invalid' }
      const v = record.version
      if (typeof v === 'number' && v > version) {
        protectedVersion = true
        return { issue: 'future' }
      }
      if (!timestamp(v) || (v === version && !timestamp(record.updatedAt)))
        return { issue: 'invalid' }
      if (record.expiresAt !== undefined) {
        if (!timestamp(record.expiresAt)) return { issue: 'invalid' }
        if (record.expiresAt <= now()) return { data: { ...defaults }, expired: true }
      }
      const saved = v === version ? record.data : migrate?.(v, record)
      if (!isRecord(saved)) return { issue: 'invalid' }
      const data = { ...defaults }
      let issue: StorageIssue | undefined
      for (const name of names) {
        try {
          const value = saved[name]
          if (Object.hasOwn(saved, name) && accepts(name, value))
            data[name] = value as T[typeof name]
          else issue = 'invalid'
        } catch {
          // 字段校验器可抛出异常，其他通过校验的字段仍可恢复。
          issue = 'invalid'
        }
      }
      return { data, issue }
    } catch {
      return { issue: 'invalid' }
    }
  }

  function current(): Snapshot {
    const target = area()
    return { area: target, raw: target.getItem(key) }
  }

  function read(): StorageRead<T> {
    try {
      snapshot = current()
      needsReview = false
      protectedVersion = false
      return inspect(snapshot.raw)
    } catch {
      needsReview = true
      return { issue: 'unavailable' }
    }
  }

  function commit(next: string | null, expiredOnly = false): StorageIssue | undefined {
    if (protectedVersion) return 'future'
    if (needsReview) return 'unavailable'
    let before: Snapshot
    try {
      if (!snapshot) read()
      if (!snapshot) return 'unavailable'
      const previous = snapshot
      before = current()
      const checked = inspect(before.raw)
      if (protectedVersion) return 'future'
      if (previous.area !== before.area || previous.raw !== before.raw) return 'conflict'
      if (expiredOnly && !checked.expired) return checked.issue
      if (next === null && checked.issue) return checked.issue
      if (next === null && before.raw === null) return
    } catch {
      return 'unavailable'
    }
    // Web Storage 无跨窗口原子比较并交换。事后再读只能发现仍可观察的冲突。
    try {
      if (next === null) before.area.removeItem(key)
      else before.area.setItem(key, next)
    } catch {
      return 'write'
    }
    try {
      const after = current()
      if (after.area !== before.area || after.raw !== next) {
        inspect(after.raw)
        return protectedVersion ? 'future' : 'conflict'
      }
      snapshot = { ...after, localEdit: true }
    } catch {
      needsReview = true
      return 'unavailable'
    }
  }

  function save(state: T): StorageIssue | undefined {
    try {
      const data: Partial<T> = {}
      let reset = true
      for (const name of names) {
        const value = state[name]
        if (!Object.hasOwn(state, name) || !accepts(name, value)) return 'invalid'
        data[name] = value
        if (!Object.is(value, defaults[name])) reset = false
      }
      if (reset) return commit(null)
      const updatedAt = now()
      if (!timestamp(updatedAt) || (ttlMs && !timestamp(updatedAt + ttlMs))) return 'invalid'
      return commit(
        JSON.stringify({
          version,
          data,
          updatedAt,
          ...(ttlMs && { expiresAt: updatedAt + ttlMs }),
        }),
      )
    } catch {
      return 'invalid'
    }
  }

  function receive(event: StorageChange, dirty = false): StorageRead<T> | undefined {
    if (!sync || event.key !== key) return
    try {
      const target = area()
      if (event.storageArea !== target) return
      const raw = target.getItem(key)
      const checked = inspect(raw)
      if (protectedVersion) return { issue: 'future' }
      if (dirty) return
      if (raw !== event.newValue || (snapshot?.area === target && snapshot.raw === raw)) return
      // 已成功复读的本地编辑若不是事件说明的前值，不能证明这次更新基于该编辑。
      if (snapshot?.localEdit && event.oldValue !== undefined && event.oldValue !== snapshot.raw) {
        return { issue: 'conflict' }
      }
      if (checked.issue || checked.expired) return { issue: 'invalid' }
      snapshot = { area: target, raw }
      needsReview = false
      return checked
    } catch {
      return { issue: 'unavailable' }
    }
  }

  function subscribe(listener: (event: StorageChange) => void) {
    if (!sync || typeof window === 'undefined') return () => {}
    window.addEventListener('storage', listener)
    return () => window.removeEventListener('storage', listener)
  }

  return {
    key,
    version,
    read,
    save,
    receive,
    subscribe,
    remove: () => commit(null),
    clearExpired: () => commit(null, true),
    clearIdentity: () => (options.clearOn === 'identity' ? commit(null) : undefined),
  }
}
