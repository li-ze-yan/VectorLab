import { expect, it, vi } from 'vitest'
import { createScopedStore, type PersistencePort } from '../src/index.js'

type State = { enabled: boolean; temporary: { count: number } }
const initial: State = { enabled: true, temporary: { count: 0 } }
const edit = (draft: State) => {
  draft.enabled = false
}

function fixture() {
  const stop = vi.fn()
  const persistence = {
    key: 'example:module:shared:enabled',
    version: 2,
    read: vi.fn<PersistencePort<State, boolean>['read']>(() => ({ data: { enabled: false } })),
    remove: vi.fn<PersistencePort<State, boolean>['remove']>(() => undefined),
    save: vi.fn<PersistencePort<State, boolean>['save']>(() => undefined),
    receive: vi.fn((enabled: boolean) => ({ data: { enabled } })),
    subscribe: vi.fn<PersistencePort<State, boolean>['subscribe']>(() => stop),
  }
  const scope = createScopedStore<State, boolean>({ initial, persistence })
  return { persistence, scope, stop }
}

it('纯内存按请求隔离，Immer 深层更新保持旧快照，未暴露底层写入口', () => {
  const a = createScopedStore({ initial })
  const b = createScopedStore({ initial })
  const first = a.getInitialState()
  expect(a).not.toHaveProperty('setState')
  expect(a).not.toHaveProperty('persist')
  a.change((draft) => {
    draft.temporary.count++
  })
  expect(a.getState().temporary.count).toBe(1)
  expect(first.temporary.count).toBe(0)
  expect(b.getState()).toEqual(initial)
  expect(initial.temporary.count).toBe(0)
  a.reset()
  expect(a.getState()).toEqual(initial)
})

it('首屏一致，重复挂载只恢复一次并复用单个监听，离开时不删除偏好', () => {
  const { persistence, scope, stop } = fixture()
  expect(scope.getState()).toEqual(initial)
  expect(persistence.read).not.toHaveBeenCalled()
  const one = scope.mount()
  const two = scope.mount()
  scope.restore()
  expect(scope.getState().enabled).toBe(false)
  expect(scope.getInitialState().enabled).toBe(true)
  expect(persistence.read).toHaveBeenCalledTimes(1)
  expect(persistence.subscribe).toHaveBeenCalledTimes(1)
  expect(persistence.save).not.toHaveBeenCalled()
  const stale = persistence.subscribe.mock.calls[0][0]
  one()
  one()
  expect(stop).not.toHaveBeenCalled()
  two()
  expect(stop).toHaveBeenCalledTimes(1)
  stale(true)
  const remount = scope.mount()
  stale(true)
  expect(scope.getState().enabled).toBe(false)
  expect(persistence.receive).not.toHaveBeenCalled()
  remount()
  expect(persistence.read).toHaveBeenCalledTimes(1)
  expect(persistence.remove).not.toHaveBeenCalled()
})

it('接管前编辑优先，显式动作值经写入口一次交付，主动重置只删一次', () => {
  const { persistence, scope } = fixture()
  scope.change((draft) => {
    draft.enabled = true
  })
  scope.restore()
  expect(scope.getState().enabled).toBe(true)
  expect(persistence.save).toHaveBeenCalledTimes(1)
  expect(persistence.save).toHaveBeenCalledWith(initial)
  scope.reset()
  expect(persistence.remove).toHaveBeenCalledTimes(1)
  expect(persistence.save).toHaveBeenCalledTimes(1)
})

it('正常外部更新只同步内存，未保存动作保留到显式复核', () => {
  const { persistence, scope } = fixture()
  scope.restore()
  scope.receive(true)
  expect(scope.getState().enabled).toBe(true)
  expect(persistence.save).not.toHaveBeenCalled()
  expect(persistence.remove).not.toHaveBeenCalled()
  persistence.save.mockReturnValueOnce('conflict')
  scope.change(edit)
  scope.receive(true)
  expect(scope.status()).toEqual({ dirty: true, issue: 'conflict' })
  expect(scope.getState().enabled).toBe(false)
  expect(persistence.save).toHaveBeenCalledTimes(1)
  persistence.read.mockReturnValueOnce({ issue: 'unavailable' })
  scope.reload()
  expect(scope.status()).toEqual({ dirty: true, issue: 'unavailable' })
  expect(scope.getState().enabled).toBe(false)
  persistence.read.mockReturnValueOnce({ data: { enabled: true } })
  scope.reload()
  expect(scope.getState().enabled).toBe(true)
  expect(scope.status().dirty).toBe(false)
  expect(persistence.save).toHaveBeenCalledTimes(1)
})

it('读取、保存及重置失败均保留内存并提示，不自动重试', () => {
  const { persistence, scope } = fixture()
  persistence.read.mockImplementationOnce(() => {
    throw new Error('read')
  })
  scope.restore()
  expect(scope.status().issue).toBe('unavailable')
  expect(persistence.save).not.toHaveBeenCalled()
  persistence.save.mockImplementationOnce(() => {
    throw new Error('blocked')
  })
  scope.change(edit)
  expect(scope.getState().enabled).toBe(false)
  expect(scope.status()).toEqual({ dirty: true, issue: 'write' })
  persistence.remove.mockReturnValueOnce('future')
  scope.reset()
  expect(scope.status()).toEqual({ dirty: true, issue: 'future' })
  expect(scope.getState()).toEqual(initial)
})

it('销毁停止同步和待执行任务，迟到事件及动作不改变值或偏好', () => {
  const { persistence, scope, stop } = fixture()
  const cleanup = scope.mount()
  const listener = vi.fn()
  scope.subscribe(listener)
  const delayed = persistence.subscribe.mock.calls[0][0]
  scope.destroy()
  scope.destroy()
  cleanup()
  delayed(true)
  scope.change((draft) => {
    draft.temporary.count = 1
  })
  scope.reset()
  scope.reload()
  expect(scope.signal.aborted).toBe(true)
  expect(stop).toHaveBeenCalledTimes(1)
  expect(persistence.save).not.toHaveBeenCalled()
  expect(persistence.remove).not.toHaveBeenCalled()
  expect(listener).not.toHaveBeenCalled()
  expect(scope.getState()).toEqual({ enabled: false, temporary: { count: 0 } })
})

it('只读状态快照不能用来解除未保存编辑的保护', () => {
  const { persistence, scope } = fixture()
  expect(Reflect.set(scope.status(), 'dirty', true)).toBe(false)
  scope.restore()
  persistence.save.mockReturnValueOnce('conflict')
  scope.change(edit)
  expect(Reflect.set(scope.status(), 'dirty', false)).toBe(false)
  scope.receive(true)
  expect(scope.status()).toEqual({ dirty: true, issue: 'conflict' })
  expect(scope.getState().enabled).toBe(false)
})

it.each(['unmount', 'destroy'])('存储监听清理失败不打断 %s，也不重复清理', (phase) => {
  const { persistence, scope, stop } = fixture()
  const unmount = scope.mount()
  const delayed = persistence.subscribe.mock.calls[0][0]
  stop.mockImplementation(() => {
    throw new Error('unavailable')
  })
  if (phase === 'unmount') expect(unmount).not.toThrow()
  expect(scope.destroy).not.toThrow()
  delayed(true)
  unmount()
  scope.destroy()
  expect(scope.signal.aborted).toBe(true)
  expect(stop).toHaveBeenCalledOnce()
  expect(persistence.receive).not.toHaveBeenCalled()
  expect(persistence.save).not.toHaveBeenCalled()
  expect(persistence.remove).not.toHaveBeenCalled()
})

it('恢复前只修改其他字段时一并保留已保存偏好，不通知中间状态', () => {
  const { scope, persistence } = fixture()
  const listener = vi.fn()
  scope.subscribe(listener)
  scope.change((draft) => {
    draft.temporary.count = 2
  })
  scope.restore()
  expect(scope.getState()).toEqual({ enabled: false, temporary: { count: 2 } })
  expect(listener).toHaveBeenCalledTimes(1)
  expect(persistence.read).toHaveBeenCalledTimes(1)
  expect(persistence.save).toHaveBeenCalledTimes(1)
})
