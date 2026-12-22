import { afterEach, expect, it, vi } from 'vitest'
import { previewFlag } from '../src/debug.js'

const sample = 'fictional-sensitive-value'
const unsafe = { enabled: true, token: sample } as unknown as boolean

function setup() {
  const controller = new AbortController()
  const detach = vi.fn()
  const subscribe = vi.fn<(listener: (value: boolean) => void) => () => void>(() => detach)
  const channel = {
    init: vi.fn(),
    send: vi.fn(),
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
  }
  const connect = vi.fn(() => channel)
  vi.stubGlobal('window', { __REDUX_DEVTOOLS_EXTENSION__: { connect } })
  return { controller, detach, subscribe, channel, connect }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('在服务端、没有扩展、无效初值或已销毁时不连接也不监听', () => {
  const signal = new AbortController().signal
  const listener = vi.fn()
  previewFlag(true, listener, signal)
  vi.stubGlobal('window', {})
  previewFlag(true, listener, signal)
  const { controller, connect } = setup()
  previewFlag(unsafe, listener, signal)
  controller.abort()
  previewFlag(true, listener, controller.signal)
  expect(connect).not.toHaveBeenCalled()
  expect(listener).not.toHaveBeenCalled()
})

it('单向传输只含固定名称、通用动作和布尔快照，扩展不能修改镜像或传入反向消息', () => {
  const { controller, subscribe, detach, channel, connect } = setup()
  previewFlag(true, subscribe, controller.signal)
  expect(connect.mock.calls).toEqual([
    [{ name: 'VectorPreferencePreview', trace: false, features: false }],
  ])
  expect(channel.init.mock.calls).toEqual([[{ enabled: true }]])
  expect(channel.subscribe).not.toHaveBeenCalled()
  Object.assign(channel.init.mock.calls[0][0], { enabled: false, token: sample })
  const notify = subscribe.mock.calls[0][0]
  notify(true)
  notify(false)
  notify(false)
  notify(true)
  expect(channel.send.mock.calls).toEqual([
    [{ type: 'preview/update' }, { enabled: false }],
    [{ type: 'preview/update' }, { enabled: true }],
  ])
  controller.abort()
  notify(false)
  expect(channel.send).toHaveBeenCalledTimes(2)
  expect(channel.unsubscribe).toHaveBeenCalledOnce()
  expect(detach).toHaveBeenCalledOnce()
})

it('订阅期间遇到非布尔值立即断开，忽略随后的业务变更和迟到回调', () => {
  const { controller, subscribe, detach, channel } = setup()
  subscribe.mockImplementation((notify) => {
    notify(unsafe)
    return detach
  })
  previewFlag(true, subscribe, controller.signal)
  subscribe.mock.calls[0][0](false)
  controller.abort()
  expect(channel.send).not.toHaveBeenCalled()
  expect(channel.unsubscribe).toHaveBeenCalledOnce()
  expect(detach).toHaveBeenCalledOnce()
})

it('缺少发送接口时不展示快照，不订阅，收回已建立的连接', () => {
  const { controller, subscribe, channel } = setup()
  Reflect.deleteProperty(channel, 'send')
  previewFlag(true, subscribe, controller.signal)
  expect(channel.init).not.toHaveBeenCalled()
  expect(subscribe).not.toHaveBeenCalled()
  expect(channel.unsubscribe).toHaveBeenCalledOnce()
})

it.each(['connect', 'init', 'send', 'subscribe'] as const)(
  '%s 抛错时静默关闭，清理异常也不影响业务',
  (step) => {
    const { controller, subscribe, detach, channel, connect } = setup()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fail = () => {
      throw new Error(sample)
    }
    const methods = { connect, init: channel.init, send: channel.send, subscribe }
    methods[step].mockImplementation(fail)
    detach.mockImplementation(fail)
    channel.unsubscribe.mockImplementation(fail)
    previewFlag(true, subscribe, controller.signal)
    if (step === 'send') {
      const notify = subscribe.mock.calls[0][0]
      notify(false)
      notify(true)
      expect(channel.send).toHaveBeenCalledOnce()
      expect(detach).toHaveBeenCalledOnce()
    }
    controller.abort()
    expect(channel.unsubscribe).toHaveBeenCalledTimes(step === 'connect' ? 0 : 1)
    expect(error).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  },
)
