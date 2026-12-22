import { createStorage, type StorageIssue, type SyncStorage } from '@vector-lab/storage'

export type Theme = 'light' | 'dark'
export type ThemeSelection = { theme: Theme | null }
const key = 'vector-lab-web-theme'
const version = 1
const lifetime = 365 * 24 * 60 * 60
const valid = (value: unknown): value is Theme => value === 'light' || value === 'dark'

// 只解码本模块的值。多个同名条目的路径归属不明，不能靠顺序猜测或覆盖。
function cookieValue(source?: string) {
  const matches = source
    ?.split(';')
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith(key + '='))
  if (!matches?.length) return null
  if (matches.length > 1) throw new Error('主题记录冲突')
  const encoded = matches[0].slice(key.length + 1)
  try {
    return decodeURIComponent(encoded)
  } catch {
    return encoded
  }
}

function record(raw: string) {
  const value = JSON.parse(raw) as {
    version?: number
    updatedAt?: number
    expiresAt?: number
    data?: { theme?: unknown }
  } | null
  // 新版本先交给存储层保护，即使它已过期或有不认识的字段。
  if (typeof value?.version === 'number' && value.version > version) return value
  if (
    value?.version === version &&
    typeof value.updatedAt === 'number' &&
    Number.isSafeInteger(value.updatedAt) &&
    value.updatedAt >= 0 &&
    typeof value.expiresAt === 'number' &&
    Number.isSafeInteger(value.expiresAt) &&
    value.expiresAt > value.updatedAt &&
    value.expiresAt - value.updatedAt <= lifetime * 1000 &&
    valid(value.data?.theme)
  )
    return value
}

function activeTheme(text: string | null): Theme | undefined {
  const saved = text ? record(text) : undefined
  if (
    saved?.version === version &&
    saved.expiresAt &&
    saved.expiresAt > Date.now() &&
    valid(saved.data?.theme)
  ) {
    return saved.data.theme
  }
}

export function parseThemeCookie(raw: string | undefined): Theme | undefined {
  try {
    return activeTheme(cookieValue(raw))
  } catch {
    // 首屏既不序列化原文也不回写。
  }
}

export function themeStorage() {
  let channel: BroadcastChannel | undefined
  let latestRead: string | null = null
  let snapshot: string | null = null
  let revision = 0
  let unsaved: StorageIssue | undefined
  let deletion = 0
  function write(value: string, age: number) {
    const secure = location.protocol === 'https:' ? '; Secure' : ''
    document.cookie =
      key + '=' + encodeURIComponent(value) + '; Path=/; Max-Age=' + age + '; SameSite=Lax' + secure
  }
  const cookies: SyncStorage = {
    getItem() {
      if (navigator.cookieEnabled === false) throw new Error('无法读取主题偏好')
      const raw = cookieValue(document.cookie)
      latestRead = raw
      if (raw === null) return null
      try {
        if (record(raw)) return raw
      } catch {
        // 使用包含原值的无效 JSON 保留快照差异，禁止把读取错误当成删除通知。
      }
      return 'invalid:' + raw
    },
    setItem: (_, value) => write(value, lifetime),
    removeItem() {
      write('', 0)
      deletion++
    },
  }
  const storage = createStorage<ThemeSelection>({
    key,
    version,
    defaults: { theme: null },
    fields: { theme: (value) => value === null || valid(value) },
    clearOn: 'reset',
    ttlMs: lifetime * 1000,
    area: () => cookies,
  })

  function notify() {
    try {
      channel?.postMessage(key)
    } catch {
      // 通知失败不影响已复读成功的写入，回前台还会再次复核。
    }
  }
  function listen(refresh: () => void) {
    try {
      channel = new window.BroadcastChannel(key)
      channel.onmessage = (event) => {
        if (event.origin === location.origin && event.data === key) refresh()
      }
    } catch {
      channel = undefined
    }
    const foreground = () => {
      if (!document.hidden) refresh()
    }
    const changed = (event: CookieChangeEvent) => {
      if ([...event.changed, ...event.deleted].some((entry) => entry.name === key)) refresh()
    }
    // Cookie Store 在部分浏览器或非安全上下文中不可用。
    let changes: CookieStore | undefined
    try {
      changes = window.cookieStore
      changes?.addEventListener('change', changed)
    } catch {
      changes = undefined
    }
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) refresh()
    }
    document.addEventListener('visibilitychange', foreground)
    window.addEventListener('pageshow', restore)
    return () => {
      document.removeEventListener('visibilitychange', foreground)
      window.removeEventListener('pageshow', restore)
      changes?.removeEventListener('change', changed)
      channel?.close()
      channel = undefined
    }
  }

  return {
    ...storage,
    listen,
    read() {
      const atStart = ++revision
      let result = storage.read()
      // 若复核过程中已处理新选择或通知，丢弃旧快照。保存失败也不能被旧读清除。
      if (revision !== atStart) {
        if (unsaved) return { issue: unsaved }
        result = storage.read()
      }
      if (!result.issue) snapshot = latestRead
      return result
    },
    save(state: ThemeSelection) {
      if (!valid(state.theme)) return 'invalid' as const
      revision++
      try {
        if (
          snapshot !== null &&
          activeTheme(snapshot) === state.theme &&
          cookies.getItem(key) === snapshot
        ) {
          unsaved = undefined
          return
        }
        unsaved = storage.save(state)
      } catch {
        unsaved = 'unavailable'
      }
      if (!unsaved) {
        snapshot = latestRead
        notify()
      }
      return unsaved
    },
    remove() {
      const before = deletion
      const issue = storage.remove()
      if (deletion !== before && !issue) {
        snapshot = null
        notify()
      }
      return issue
    },
  }
}
