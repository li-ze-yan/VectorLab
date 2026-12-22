import { freeze, produce, type Draft } from 'immer'
import { createStore, useStore, type StoreApi } from 'zustand'
import { persist, type PersistStorage } from 'zustand/middleware'

export type PersistenceIssue = 'unavailable' | 'write' | 'invalid' | 'future' | 'conflict'
export interface PersistenceStatus {
  readonly dirty: boolean
  readonly issue?: PersistenceIssue
}
interface Restored<T> {
  data?: Partial<T>
  issue?: PersistenceIssue
}
export interface PersistencePort<T, Event> {
  readonly key: string
  readonly version: number
  read(): Restored<T>
  save(state: T): PersistenceIssue | undefined
  remove(): PersistenceIssue | undefined
  receive(event: Event, dirty?: boolean): Restored<T> | undefined
  subscribe(listener: (event: Event) => void): () => void
}

interface ChangeEvent {
  key: string | null
  newValue: string | null
  oldValue?: string | null
  storageArea: {
    getItem(key: string): string | null
    setItem(key: string, value: string): void
    removeItem(key: string): void
  } | null
}

export function createScopedStore<T extends object, Event = ChangeEvent>({
  initial,
  persistence,
}: {
  initial: T
  persistence?: PersistencePort<T, Event>
}) {
  const defaults = freeze(structuredClone(initial), true) as T
  const statuses = createStore<PersistenceStatus>(() => Object.freeze({ dirty: false }))
  let edited = false
  let restored = false
  let destroyed = false
  let action: 'edit' | 'reset' | undefined
  let mounts = 0
  let generation = 0
  let stop: (() => void) | undefined
  const subscriptions = new Set<() => void>()
  const cancellation = new AbortController()

  function report(issue?: PersistenceIssue, dirty = false) {
    const previous = statuses.getState()
    if (previous.issue !== issue || previous.dirty !== dirty) {
      statuses.setState(Object.freeze({ dirty, issue }), true)
    }
  }

  function persistentStore(port: PersistencePort<T, Event>) {
    const storage: PersistStorage<Partial<T>> = {
      getItem() {
        try {
          const { data, issue } = port.read()
          if (issue && statuses.getState().dirty) {
            report(issue, true)
            return null
          }
          report(issue)
          return data ? { state: data, version: port.version } : null
        } catch {
          report('unavailable', statuses.getState().dirty)
          return null
        }
      },
      setItem(_, value) {
        // persist 也会在迁移和外部状态更新时调用此入口。只给显式动作放行一次。
        if (!action || destroyed) return
        const pending = action
        action = undefined
        try {
          const issue = pending === 'reset' ? port.remove() : port.save(value.state as T)
          report(issue, !!issue)
        } catch {
          report('write', true)
        }
      },
      removeItem() {},
    }
    return createStore<T>()(
      persist(() => defaults, {
        name: port.key,
        version: port.version,
        storage,
        skipHydration: true,
        merge: (saved, current) =>
          saved && !edited && !destroyed
            ? (freeze({ ...current, ...(saved as Partial<T>) }, true) as T)
            : current,
      }),
    )
  }
  const persistent = persistence && persistentStore(persistence)
  const state = persistent ?? createStore<T>()(() => defaults)

  function restore() {
    if (restored || destroyed) return
    restored = true
    if (!edited) void persistent?.persist.rehydrate()
  }

  function reload() {
    if (destroyed || !persistent) return
    restored = false
    edited = false
    restore()
  }

  function change(recipe: (draft: Draft<T>) => void) {
    if (destroyed) return
    const previous = state.getState()
    let next = produce(previous, recipe)
    // 首次恢复之前的编辑以首屏值为依据。仅合并用户未触及的其他字段，
    // 避免先把旧快照推送给订阅者，再以初始值覆盖其他偏好。
    if (!restored && !edited && persistence && next !== previous) {
      const untouched = (Object.keys(previous) as Array<keyof T>).filter((key) =>
        Object.is(previous[key], next[key]),
      )
      if (untouched.length) {
        try {
          const { data } = persistence.read()
          if (data) {
            const merged = { ...next }
            for (const key of untouched) {
              if (Object.hasOwn(data, key)) merged[key] = data[key] as T[typeof key]
            }
            next = freeze(merged, true) as T
          }
        } catch {
          edited = true
          state.setState(next, true)
          report('unavailable', true)
          return
        }
      }
    }
    edited = true
    action = 'edit'
    try {
      state.setState(next, true)
    } finally {
      action = undefined
    }
  }

  function reset() {
    if (destroyed) return
    edited = true
    action = 'reset'
    try {
      state.setState(defaults, true)
    } finally {
      action = undefined
    }
  }

  function receive(event: Event) {
    if (destroyed || !persistence) return
    const { dirty } = statuses.getState()
    try {
      const result = persistence.receive(event, dirty)
      if (!result) return
      if (dirty) {
        if (result.issue === 'future') report('future', true)
        return
      }
      if (result.data && !result.issue) {
        state.setState(freeze({ ...state.getState(), ...result.data }, true) as T, true)
      }
      report(result.issue, result.issue === 'conflict')
    } catch {
      report('unavailable', dirty)
    }
  }

  function stopSync() {
    const detach = stop
    stop = undefined
    try {
      detach?.()
    } catch {
      // 旧回调由挂载代次和销毁标记隔离。释放端口异常不得阻止其他订阅清理。
      if (!destroyed && !statuses.getState().issue) report('unavailable', statuses.getState().dirty)
    }
  }

  function mount() {
    if (destroyed) return () => {}
    restore()
    if (++mounts === 1 && persistence) {
      try {
        const activeGeneration = ++generation
        stop = persistence.subscribe((event) => {
          if (mounts && generation === activeGeneration) receive(event)
        })
      } catch {
        report('unavailable', statuses.getState().dirty)
      }
    }
    let active = true
    return () => {
      if (!active || destroyed) return
      active = false
      if (--mounts === 0) stopSync()
    }
  }

  function observe<Value>(store: StoreApi<Value>) {
    function subscribe(listener: (value: Readonly<Value>, previous: Readonly<Value>) => void) {
      if (destroyed) return () => {}
      const unsub = store.subscribe(listener)
      subscriptions.add(unsub)
      return () => {
        subscriptions.delete(unsub)
        unsub()
      }
    }
    return { getState: store.getState, getInitialState: store.getInitialState, subscribe }
  }
  const observed = observe(state)
  const observedStatus = observe(statuses)

  function destroy() {
    if (destroyed) return
    destroyed = true
    cancellation.abort()
    stopSync()
    for (const unsub of subscriptions) unsub()
    subscriptions.clear()
  }

  return {
    getState: (): Readonly<T> => state.getState(),
    getInitialState: (): Readonly<T> => defaults,
    subscribe: observed.subscribe,
    useSelector<R>(select: (value: Readonly<T>) => R) {
      return useStore(observed, select)
    },
    useStatus() {
      return useStore(observedStatus, (value) => value)
    },
    status: statuses.getState,
    signal: cancellation.signal,
    change,
    reset,
    restore,
    reload,
    receive,
    mount,
    destroy,
  }
}
