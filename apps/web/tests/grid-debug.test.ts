// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { gridPreferences } from '../src/modules/grid/store'
import { gridKey } from '../src/modules/grid/persistence'

const sample = 'fictional-private-marker'
function extension() {
  const channel = { init: vi.fn(), send: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn() }
  const connect = vi.fn(() => channel)
  vi.stubGlobal('__REDUX_DEVTOOLS_EXTENSION__', { connect })
  return { connect, channel }
}

beforeEach(() => {
  localStorage.removeItem(gridKey)
  vi.stubEnv('DEV', true)
  vi.stubEnv('SSR', false)
  vi.stubEnv('VITE_VECTOR_DEVTOOLS', '1')
})
afterEach(() => {
  vi.doUnmock('../src/modules/grid/debug')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it.each([
  [true, false, undefined],
  [true, false, 'true'],
  [false, false, '1'],
  [true, true, '1'],
] as const)('DEV=%s、SSR=%s、开关=%s 时不请求调试模块', async (dev, ssr, flag) => {
  vi.stubEnv('DEV', dev)
  vi.stubEnv('SSR', ssr)
  vi.stubEnv('VITE_VECTOR_DEVTOOLS', flag)
  const load = vi.fn(() => ({ debugGrid: vi.fn() }))
  vi.doMock('../src/modules/grid/debug', load)
  const { connect } = extension()
  const scope = gridPreferences()
  const release = scope.mount()
  await vi.dynamicImportSettled()
  scope.change(false)
  expect(scope.current()).toBe(false)
  expect(load).not.toHaveBeenCalled()
  expect(connect).not.toHaveBeenCalled()
  release()
})

it('仅挂载后按需连接，重复挂载共享镜像，恢复和冲突不发送键、旧字段、错误或提示', async () => {
  const { connect, channel } = extension()
  localStorage.setItem(
    gridKey,
    JSON.stringify({ version: 1, state: { grid: false, token: sample } }),
  )
  const scope = gridPreferences()
  await vi.dynamicImportSettled()
  expect(connect).not.toHaveBeenCalled()
  const first = scope.mount()
  const second = scope.mount()
  await vi.dynamicImportSettled()
  expect(connect.mock.calls).toEqual([
    [{ name: 'VectorPreferencePreview', features: false, trace: false }],
  ])
  expect(channel.init.mock.calls).toEqual([[{ enabled: false }]])
  expect(channel.subscribe).not.toHaveBeenCalled()
  first()
  first()
  expect(channel.unsubscribe).not.toHaveBeenCalled()
  localStorage.setItem(gridKey, JSON.stringify({ version: 3, data: { private: sample } }))
  scope.change(true)
  expect(scope.dirty()).toBe(true)
  expect(scope.message()).toContain('较新版本')
  expect(channel.send.mock.calls).toEqual([[{ type: 'preview/update' }, { enabled: true }]])
  second()
  scope.change(false)
  expect(channel.send).toHaveBeenCalledOnce()
  expect(channel.unsubscribe).toHaveBeenCalledOnce()
  const third = scope.mount()
  await vi.dynamicImportSettled()
  expect(connect).toHaveBeenCalledTimes(2)
  scope.destroy()
  third()
  expect(channel.unsubscribe).toHaveBeenCalledTimes(2)
})

it('卸载或销毁后不建立迟到连接，重挂载只发布加载完成时的当前值', async () => {
  const { connect, channel } = extension()
  const old = gridPreferences()
  const end = old.mount()
  old.destroy()
  end()
  const scope = gridPreferences()
  scope.mount()()
  const release = scope.mount()
  scope.change(false)
  await vi.dynamicImportSettled()
  expect(connect).toHaveBeenCalledOnce()
  expect(channel.init.mock.calls).toEqual([[{ enabled: false }]])
  expect(channel.send).not.toHaveBeenCalled()
  release()
  expect(channel.unsubscribe).toHaveBeenCalledOnce()
})

it('扩展篡改快照并抛错不改变实际状态、存储或写删次数', async () => {
  const { channel } = extension()
  const write = vi.spyOn(Storage.prototype, 'setItem')
  const remove = vi.spyOn(Storage.prototype, 'removeItem')
  channel.send.mockImplementation((_action, snapshot) => {
    Object.assign(snapshot, { enabled: true, key: sample })
    throw new Error(sample)
  })
  const scope = gridPreferences()
  const release = scope.mount()
  await vi.dynamicImportSettled()
  scope.change(false)
  expect(scope.current()).toBe(false)
  expect(scope.message()).toBe('')
  expect(write).toHaveBeenCalledOnce()
  expect(JSON.parse(localStorage.getItem(gridKey)!).data).toEqual({ grid: false })
  expect(channel.unsubscribe).toHaveBeenCalledOnce()
  scope.change(true)
  expect(remove).toHaveBeenCalledOnce()
  expect(channel.send).toHaveBeenCalledOnce()
  release()
})

it('开发模块加载失败静默关闭，仍可修改与恢复偏好', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const load = vi.fn(() => {
    throw new Error(sample)
  })
  vi.doMock('../src/modules/grid/debug', load)
  const scope = gridPreferences()
  const release = scope.mount()
  await vi.dynamicImportSettled()
  expect(load).toHaveBeenCalledOnce()
  scope.change(false)
  const next = gridPreferences()
  next.restore()
  expect(next.current()).toBe(false)
  expect(error).not.toHaveBeenCalled()
  expect(warn).not.toHaveBeenCalled()
  release()
})
