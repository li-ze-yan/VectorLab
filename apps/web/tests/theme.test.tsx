// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseThemeCookie, useTheme, type Theme } from '../src/modules/theme'
import { themeStorage } from '../src/modules/theme/persistence'
import { themePreferences } from '../src/modules/theme/store'

const key = 'vector-lab-web-theme'
const year = 365 * 24 * 3600 * 1000
const cookie = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie')!
function valid(theme: Theme, updatedAt = Date.now()) {
  return { version: 1, data: { theme }, updatedAt, expiresAt: updatedAt + year }
}
function encode(record: unknown) {
  return key + '=' + encodeURIComponent(JSON.stringify(record))
}

class Media extends EventTarget {
  constructor(public matches: boolean) {
    super()
  }
  update(matches: boolean) {
    this.matches = matches
    this.dispatchEvent(new Event('change'))
  }
}

function environment(dark = false) {
  const scheme = new Media(dark)
  const reduce = new Media(true)
  vi.stubGlobal('matchMedia', (query: string) => (query.includes('scheme') ? scheme : reduce))
  const postMessage = vi.fn()
  const close = vi.fn()
  const channel = {
    postMessage,
    close,
    onmessage: undefined as undefined | ((event: MessageEvent) => void),
  }
  vi.stubGlobal(
    'BroadcastChannel',
    class {
      constructor() {
        return channel
      }
    },
  )
  return {
    scheme,
    reduce,
    postMessage,
    close,
    notify: (data: unknown = key, origin = location.origin) =>
      channel.onmessage?.(new MessageEvent('message', { origin, data })),
  }
}

beforeEach(() => {
  document.cookie = key + '=; Max-Age=0; Path=/'
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  Object.defineProperty(Document.prototype, 'cookie', cookie)
  vi.unstubAllGlobals()
  vi.useRealTimers()
  delete document.documentElement.dataset.theme
})

it('SSR 只交付独立合法未过期的主题，忽略其他 Cookie、无效值与冲突', () => {
  const now = Date.now()
  const dark = encode(valid('dark'))
  const light = encode(valid('light'))
  for (const source of [
    undefined,
    '',
    key + '=%zz',
    key + '=%7B',
    encode(null),
    'other=' + dark,
    encode({ ...valid('dark'), version: 2 }),
    encode({ ...valid('dark'), expiresAt: undefined }),
    encode({ ...valid('light'), updatedAt: NaN }),
    encode({ ...valid('dark'), data: { theme: '<script>example</script>' } }),
    encode(valid('dark', now - year)),
    dark + '; ' + light,
  ])
    expect(parseThemeCookie(source)).toBeUndefined()
  expect(parseThemeCookie('unrelated=%zz; ' + dark + '; another=123')).toBe('dark')
  expect(parseThemeCookie(light)).toBe('light')
  expect(parseThemeCookie(dark)).toBe('dark')
  function Mark({ initial }: { initial?: Theme }) {
    const { theme, progress } = useTheme(initial)
    return <div data-theme={theme} data-level={progress.get()} />
  }
  const read = vi.spyOn(Document.prototype, 'cookie', 'get')
  for (const initial of ['light', 'dark', undefined] as const) {
    const markup = renderToStaticMarkup(<Mark initial={initial} />)
    expect(markup).toContain('data-level="' + (initial === 'dark' ? 1 : 0) + '"')
  }
  expect(read).not.toHaveBeenCalled()
})

it('首次选择即使等于系统也写入，主动变更和重置各一次，读取和重复选择不续期', () => {
  environment()
  const now = Date.now()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  const write = vi.spyOn(Document.prototype, 'cookie', 'set')
  const storage = themeStorage()
  expect(storage.read()).toEqual({ data: { theme: null } })
  storage.remove()
  expect(write).not.toHaveBeenCalled()
  storage.save({ theme: 'light' })
  expect(write).toHaveBeenCalledOnce()
  expect(write.mock.calls[0][0]).toBe(
    encode(valid('light', now)) + '; Path=/; Max-Age=31536000; SameSite=Lax',
  )
  vi.setSystemTime(now + 1000)
  storage.save({ theme: 'dark' })
  expect(write).toHaveBeenCalledTimes(2)
  expect(document.cookie).toBe(encode(valid('dark', now + 1000)))
  vi.setSystemTime(now + year)
  expect(storage.read()).toEqual({ data: { theme: 'dark' } })
  storage.save({ theme: 'dark' })
  expect(write).toHaveBeenCalledTimes(2)
  vi.setSystemTime(now + year + 1000)
  expect(storage.read()).toMatchObject({ data: { theme: null } })
  expect(parseThemeCookie(document.cookie)).toBeUndefined()
  expect(write).toHaveBeenCalledTimes(2)
  storage.remove()
  storage.remove()
  expect(write).toHaveBeenCalledTimes(3)
  expect(write.mock.calls[2][0]).toContain('Max-Age=0')
})

it('版本复核先于有效期，旧快照、过期的新版本、损坏记录均不会被被动清理', () => {
  const storage = themeStorage()
  const write = vi.spyOn(Document.prototype, 'cookie', 'set')
  for (const value of [
    { version: 2, expiresAt: 0 },
    { version: 1, data: { theme: 'dark' } },
    null,
  ]) {
    document.cookie = encode(value)
    write.mockClear()
    const read = storage.read()
    expect(read.issue).toBe(value?.version === 2 ? 'future' : 'invalid')
    storage.clearExpired()
    storage.remove()
    if (read.issue === 'future') storage.save({ theme: 'light' })
    expect(write).not.toHaveBeenCalled()
  }
  document.cookie = encode(valid('light'))
  storage.read()
  document.cookie = encode(valid('dark'))
  write.mockClear()
  expect(storage.save({ theme: 'light' })).toBe('conflict')
  expect(storage.remove()).toBe('conflict')
  document.cookie = encode({ version: 4, expiresAt: 0 })
  write.mockClear()
  expect(storage.save({ theme: 'light' })).toBe('future')
  expect(storage.remove()).toBe('future')
  expect(write).not.toHaveBeenCalled()
})

describe.each(['light', 'dark'] as const)('带 %s SSR 初值接管', (initial) => {
  const opposite: Theme = initial === 'light' ? 'dark' : 'light'
  it.each([true, false])('订阅前发生修改或清除，首次复核即时采用当前记录，清除 %s', (clear) => {
    const { scheme, reduce, notify, postMessage, close } = environment(opposite === 'dark')
    reduce.matches = false
    if (!clear) document.cookie = encode(valid(opposite))
    const read = vi.spyOn(Document.prototype, 'cookie', 'get')
    const write = vi.spyOn(Document.prototype, 'cookie', 'set')
    const listen = vi.spyOn(scheme, 'addEventListener')
    const { result, unmount } = renderHook(() => useTheme(initial))
    expect(listen.mock.invocationCallOrder[0]).toBeLessThan(read.mock.invocationCallOrder[0])
    expect(result.current.theme).toBe(opposite)
    expect(result.current.progress.get()).toBe(opposite === 'dark' ? 1 : 0)
    expect(result.current.progress.isAnimating()).toBe(false)
    expect(document.documentElement.dataset.theme).toBe(opposite)
    act(() => {
      reduce.update(true)
      scheme.update(initial === 'dark')
      notify()
    })
    expect(result.current.theme).toBe(clear ? initial : opposite)
    expect(write).not.toHaveBeenCalled()
    expect(postMessage).not.toHaveBeenCalled()
    unmount()
    expect(close).toHaveBeenCalledOnce()
    const count = read.mock.calls.length
    act(() => {
      scheme.update(false)
      notify()
    })
    expect(read).toHaveBeenCalledTimes(count)
  })
})

it('只按同源通知重读，删除通知迟到、前台变化与历史恢复均不回写', () => {
  const { notify, postMessage, scheme } = environment()
  const { result } = renderHook(() => useTheme(undefined))
  document.cookie = encode(valid('dark'))
  const write = vi.spyOn(Document.prototype, 'cookie', 'set')
  act(() => {
    notify('other')
    notify(key, 'https://other.example.invalid')
    notify({ theme: 'dark' })
  })
  expect(result.current.theme).toBe('light')
  act(() => notify())
  expect(result.current.theme).toBe('dark')
  expect(write).not.toHaveBeenCalled()
  document.cookie = key + '=; Path=/; Max-Age=0'
  document.cookie = encode(valid('light'))
  write.mockClear()
  act(() => {
    notify()
    notify()
    scheme.update(true)
  })
  expect(result.current.theme).toBe('light')
  expect(write).not.toHaveBeenCalled()
  document.cookie = key + '=; Path=/; Max-Age=0'
  write.mockClear()
  act(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  expect(result.current.theme).toBe('dark')
  expect(write).not.toHaveBeenCalled()
  document.cookie = encode(valid('light'))
  write.mockClear()
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(result.current.theme).toBe('light')
  expect(write).not.toHaveBeenCalled()
  expect(postMessage).not.toHaveBeenCalled()
})

it('读取失败沿用 SSR 初值，本地选择保存受阻后忽略迟到通知，不误报删除', () => {
  const { notify, postMessage } = environment()
  const read = vi.spyOn(Document.prototype, 'cookie', 'get').mockImplementation(() => {
    throw new Error('disabled')
  })
  const write = vi.spyOn(Document.prototype, 'cookie', 'set')
  const { result } = renderHook(() => useTheme('dark'))
  expect(result.current.theme).toBe('dark')
  expect(result.current.notice).toBeTruthy()
  act(() => result.current.selectTheme('light'))
  read.mockRestore()
  act(() => {
    notify()
    notify()
  })
  expect(result.current.theme).toBe('light')
  expect(result.current.notice).toBeTruthy()
  expect(postMessage).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it.each([false, true])('首次复核读到陈旧值时保护期间的新选择，保存受阻 %s', (blocked) => {
  const { notify, postMessage } = environment()
  document.cookie = encode(valid('light'))
  const preference = themePreferences('dark')
  const write = vi.spyOn(Document.prototype, 'cookie', 'set')
  if (blocked)
    write.mockImplementation(() => {
      throw new Error('blocked')
    })
  const old = document.cookie
  vi.spyOn(Document.prototype, 'cookie', 'get').mockImplementationOnce(() => {
    preference.selectTheme('dark')
    return old
  })
  const stop = preference.mount(() => {})
  expect(preference.current()).toBe('dark')
  notify()
  expect(preference.current()).toBe('dark')
  expect(write).toHaveBeenCalledOnce()
  expect(postMessage).toHaveBeenCalledTimes(blocked ? 0 : 1)
  stop()
})

it('首次重读期间收到新的同源变更，以复核后的最新记录为准', () => {
  const { notify, postMessage } = environment()
  document.cookie = encode(valid('dark'))
  const stale = document.cookie
  vi.spyOn(Document.prototype, 'cookie', 'get').mockImplementationOnce(() => {
    document.cookie = encode(valid('light'))
    notify()
    return stale
  })
  const { result } = renderHook(() => useTheme('dark'))
  expect(result.current.theme).toBe('light')
  expect(result.current.progress.get()).toBe(0)
  expect(result.current.progress.isAnimating()).toBe(false)
  expect(postMessage).not.toHaveBeenCalled()
})

it('快速反向沿用当前进度，途中减动立即停止且不会残留临时颜色', () => {
  const { reduce } = environment()
  reduce.matches = false
  const root = document.documentElement
  const style = root.style
  const computed = getComputedStyle(root)
  vi.spyOn(computed, 'getPropertyValue').mockImplementation((key) =>
    key.startsWith('--light-') ? '#fafafa' : '#111114',
  )
  vi.stubGlobal('getComputedStyle', () => computed)
  const { result } = renderHook(() => useTheme(undefined))
  const { progress, selectTheme } = result.current
  act(() => selectTheme('dark'))
  expect(progress.isAnimating()).toBe(true)
  act(() => progress.set(0.42))
  const previous = style.getPropertyValue('--color-canvas')
  expect(previous).toContain('rgba')
  act(() => selectTheme('light'))
  expect(progress.get()).toBe(0.42)
  expect(style.getPropertyValue('--color-canvas')).toEqual(previous)
  act(() => reduce.update(true))
  expect(progress.get()).toBe(0)
  expect(progress.isAnimating()).toBe(false)
  expect(style.getPropertyValue('--theme-progress')).toBe('')
  expect(style.getPropertyValue('--color-canvas')).toBe('')
  act(() => reduce.update(false))
  expect(progress.isAnimating()).toBe(false)
})
