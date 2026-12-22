// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createAppContext } from '../src/app-context'
import type { Health } from '../src/health'
import { HealthPage } from '../src/pages'
import { renderToStaticMarkup } from 'react-dom/server'
import { Sculpture } from '../src/art'

it('首屏图形的三角函数结果使用固定精度，接管不受最后一位浮点差异影响', () => {
  const html = renderToStaticMarkup(<Sculpture fault={false} />)
  const shapes = Array.from(html.matchAll(/<ellipse [^>]*>/g), (match) => match[0])
  expect(shapes).toHaveLength(72)
  for (const shape of shapes) {
    for (const name of ['cx', 'cy', 'ry']) {
      expect(shape).toMatch(new RegExp(name + '="\\d+\\.\\d{5}"'))
    }
  }
})

const router = { subscribe: vi.fn(() => () => {}) }
const send = vi.fn<typeof fetch>()
const context = createAppContext({ fetch: send })
let initial: Health = { state: 'ready' }
vi.mock('@tanstack/react-router', () => ({
  useLoaderData: () => initial,
  useRouteContext: () => context,
  useRouter: () => router,
}))

afterEach(() => {
  cleanup()
  context.client.clear()
  send.mockReset()
  vi.restoreAllMocks()
  initial = { state: 'ready' }
})

it('重试中进入历史缓存，离线返回后允许手动检查且不自动重放', async () => {
  sentButUnfinished()
  render(<HealthPage />)
  const button = screen.getByRole('button', { name: '重新检查' })
  fireEvent.click(button)
  expect(button.getAttribute('aria-busy')).toBe('true')
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  await act(async () => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })
  expect(screen.getByRole('heading').textContent).toBe('暂时无法确认')
  expect(button.hasAttribute('aria-busy')).toBe(false)
  expect(button.getAttribute('aria-disabled')).not.toBe('true')
  online.mockReturnValue(true)
  fireEvent(window, new Event('online'))
  expect(send).toHaveBeenCalledOnce()
  fireEvent.click(button)
  expect(send).toHaveBeenCalledTimes(2)
})

it('导航替换旧的路由结论时不能继续沿用正常状态或未完成的重试', () => {
  sentButUnfinished()
  const view = render(<HealthPage />)
  fireEvent.click(screen.getByRole('button'))
  initial = { state: 'unavailable', requestId: 'new-navigation' }
  view.rerender(<HealthPage />)
  expect(screen.getByRole('heading').textContent).toBe('服务暂不可用')
  expect(screen.getByRole('status').textContent).toContain('new-navigation')
  expect(screen.getByRole('button').hasAttribute('aria-busy')).toBe(false)
  expect(send.mock.calls[0][1]?.signal?.aborted).toBe(true)
})

function sentButUnfinished() {
  send.mockImplementation(
    (_, init) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      }),
  )
}
