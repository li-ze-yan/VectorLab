// @vitest-environment jsdom
import { runInNewContext } from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'
import source from '../src/loading/bootstrap.js?raw'

afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
})

it('遮罩避开键盘焦点，在当前模态内播报，退出时清理播报且不移焦', () => {
  vi.useFakeTimers()
  document.body.innerHTML = `
    <div id="global-loading" hidden><div><span>正在加载…</span></div><div data-loading-shade></div></div>
    <div id="startup-failure" hidden></div>
    <dialog><button>确定</button></dialog>`
  const first = document.querySelector('dialog')!
  const button = first.querySelector('button')!
  const badge = document.querySelector('span')!
  const bounds = () => new DOMRect(100, 100, 100, 44)
  button.getBoundingClientRect = bounds
  badge.getBoundingClientRect = bounds
  // jsdom has no top layer. Playwright exercises showModal and the actual stacking order.
  first.open = true
  button.focus()
  const media = Object.assign(new EventTarget(), { matches: true })
  const page = Object.assign(new EventTarget(), {
    matchMedia: () => media,
    vectorLoading: window.vectorLoading,
  })
  runInNewContext(source, {
    window: page,
    document,
    setTimeout,
    clearTimeout,
    performance,
    MutationObserver,
    HTMLDialogElement,
    KeyboardEvent,
  })
  vi.advanceTimersByTime(200)
  expect(document.activeElement).toBe(button)
  expect(first.querySelector('[data-loading-status]')?.textContent).toBe(badge.textContent)
  expect(badge.parentElement?.dataset.placement).toMatch(/^(top|bottom)$/)
  page.vectorLoading!.finish(1)
  vi.advanceTimersByTime(600)
  expect(first.querySelector('[data-loading-status]')).toBeNull()
  expect(document.activeElement).toBe(button)
})
