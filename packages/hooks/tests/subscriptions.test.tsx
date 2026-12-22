// @vitest-environment jsdom
import { StrictMode } from 'react'
import { renderToString } from 'react-dom/server'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { usePageVisibility, useViewport } from '../src/index.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('严格模式接管、容器变化、跨屏和可见性更新，卸载后旧回调不重新订阅', () => {
  const callbacks: Array<() => void> = []
  const observe = vi.fn()
  const disconnect = vi.fn()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(notify: () => void) {
        callbacks.push(notify)
      }
      observe = observe
      disconnect = disconnect
    },
  )
  const media = new EventTarget()
  const subscribe = vi.spyOn(media, 'addEventListener')
  const unsubscribe = vi.spyOn(media, 'removeEventListener')
  const match = vi.fn(() => media)
  vi.stubGlobal('matchMedia', match)
  vi.stubGlobal('devicePixelRatio', 3)
  const hide = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  let width = 360
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(580)
  const added = vi.spyOn(document, 'addEventListener')
  const removed = vi.spyOn(document, 'removeEventListener')
  const first: string[] = []
  function Preview() {
    const { frame, width, height, dpr } = useViewport()
    const visible = usePageVisibility()
    const label = [width, height, dpr, visible].join('/')
    first.push(label)
    return <div ref={frame}>{label}</div>
  }
  const app = (
    <StrictMode>
      <Preview />
    </StrictMode>
  )
  const container = document.createElement('div')
  container.innerHTML = renderToString(app)
  document.body.append(container)
  const content = container.firstChild
  const view = render(app, { container, hydrate: true })
  expect(first.slice(0, 2)).toEqual(['0/0/1/true', '0/0/1/true'])
  expect(container.firstChild).toBe(content)
  expect(container.textContent).toBe('360/580/3/false')
  const visibleListeners = () =>
    added.mock.calls.filter(([event]) => event === 'visibilitychange').length -
    removed.mock.calls.filter(([event]) => event === 'visibilitychange').length
  expect(visibleListeners()).toBe(2)
  expect(observe.mock.calls.length - disconnect.mock.calls.length).toBe(1)
  width = 480
  act(() => callbacks.at(-1)!())
  expect(container.textContent).toBe('480/580/3/false')
  hide.mockReturnValue(false)
  vi.stubGlobal('devicePixelRatio', 2)
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(container.textContent).toBe('480/580/2/true')
  vi.stubGlobal('devicePixelRatio', 1.25)
  act(() => {
    media.dispatchEvent(new Event('change'))
  })
  expect(match).toHaveBeenLastCalledWith('(resolution: 1.25dppx)')
  expect(container.textContent).toBe('480/580/1.25/true')
  vi.stubGlobal('devicePixelRatio', 1)
  act(() => {
    content!.dispatchEvent(new Event('pointerdown'))
  })
  expect(container.textContent).toBe('480/580/1/true')
  view.unmount()
  const second = render(app)
  second.unmount()
  const before = match.mock.calls.length
  vi.stubGlobal('devicePixelRatio', 2.5)
  for (const notify of callbacks) notify()
  expect(match).toHaveBeenCalledTimes(before)
  expect(subscribe.mock.calls.length).toBe(unsubscribe.mock.calls.length)
  expect(disconnect.mock.calls.length).toBe(observe.mock.calls.length)
  expect(visibleListeners()).toBe(0)
})
