import './document-profile'
import './theme-frames'
import './appearance'
import './theme'
import './particles'
import { capture } from './capture'
import './visual'
import './recovery'
import './loading'
import { test, expect } from '@playwright/test'
import { accessible, fits, ready, report, timings } from './common'

const widths = [
  280, 320, 375, 390, 479, 480, 639, 640, 767, 768, 1023, 1024, 1279, 1280, 1440, 1535, 1536, 1919,
  1920, 2559, 2560, 3839, 3840,
]
test('生产首屏、缓存、全尺寸布局及同源重试', async ({ page, browserName }) => {
  await page.addInitScript(() => {
    const observations: Record<string, number> = {}
    let sessionStart = 0,
      lastShift = 0,
      shift = 0
    Object.defineProperty(window, 'pageSample', { value: observations })
    for (const type of ['largest-contentful-paint', 'layout-shift', 'event']) {
      if (!PerformanceObserver.supportedEntryTypes.includes(type)) continue
      const options: PerformanceObserverInit & { durationThreshold: number } = {
        type,
        buffered: true,
        durationThreshold: 16,
      }
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const item = entry as PerformanceEntry & {
            value?: number
            hadRecentInput?: boolean
            interactionId?: number
          }
          if (type === 'largest-contentful-paint') observations.lcp = item.startTime
          else if (type === 'layout-shift' && !item.hadRecentInput && item.value !== undefined) {
            if (
              !shift ||
              item.startTime - lastShift >= 1000 ||
              item.startTime - sessionStart >= 5000
            ) {
              sessionStart = item.startTime
              shift = 0
            }
            lastShift = item.startTime
            shift += item.value
            observations.maxLayoutShiftSession = Math.max(
              observations.maxLayoutShiftSession ?? 0,
              shift,
            )
          } else if (type === 'event' && item.interactionId)
            observations.maxInteraction = Math.max(observations.maxInteraction ?? 0, item.duration)
        }
      }).observe(options)
    }
  })
  const paths: string[] = []
  page.on('request', (request) => paths.push(new URL(request.url()).pathname))
  const response = await page.goto('/')
  expect(response?.status()).toBe(200)
  const headers = response!.headers()
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'")
  expect(headers['content-security-policy']).not.toMatch(/unsafe-inline|blob:/)
  expect(headers['referrer-policy']).toBe('same-origin')
  expect(headers['permissions-policy']).toContain('camera=()')
  expect(await response!.text()).not.toMatch(
    /postgres|DATABASE_URL|file:\/\/|\/Users\/|\/home\/|127\.0\.0\.1/i,
  )
  await ready(page)
  await expect(page.locator('h1')).toHaveText('服务运行正常')
  const cold = await timings(page)
  const runtime = paths.filter((p) => /^\/assets\/react-runtime-[\w-]+\.js$/.test(p))
  expect(runtime).toHaveLength(1)
  expect((await page.request.get(runtime[0])).headers()['cache-control']).toContain('immutable')
  await capture(page, {
    path: 'reports/' + browserName + '-home.png',
    mask: [page.locator('footer a')],
    fullPage: true,
  })
  expect(paths.filter((p) => p.startsWith('/api/'))).toHaveLength(0)
  for (const width of widths) {
    await page.setViewportSize({ width, height: width === 768 ? 320 : 800 })
    await fits(page)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await capture(page, {
    path: 'reports/' + browserName + '-mobile.png',
    mask: [page.locator('footer a')],
    fullPage: true,
  })
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.reload()
  await ready(page)
  const warm = await timings(page)
  expect(paths.filter((p) => /glb|konva|three|CanvasView|ModelView/i.test(p))).toEqual([])
  const asset = paths.find((p) => p.endsWith('.css'))!
  expect((await page.request.get(asset)).headers()['cache-control']).toContain('immutable')
  const reentry = await page.evaluate(() => {
    const start = performance.now()
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    return start
  })
  await expect.poll(() => paths.filter((p) => p.includes('/api/health/ready')).length).toBe(1)
  await expect(page.locator('h1')).toHaveText('服务运行正常')
  const recoveryMs = await page.evaluate((t) => performance.now() - t, reentry)
  const retry = page.getByRole('button', { name: '重新检查' })
  await retry.focus()
  await expect(retry).toBeFocused()
  await retry.press('Enter')
  await expect.poll(() => paths.filter((p) => p.includes('/api/health/ready')).length).toBe(2)
  await expect(retry).toBeEnabled()
  const violations = await accessible(page)
  report(browserName + '-page', {
    cold,
    warm,
    widths,
    history: { event: 'simulated pageshow', recoveryMs },
    afterInteraction: await page.evaluate(() => Reflect.get(window, 'pageSample')),
    violations,
  })
})
test('404 直接响应、导航恢复、离线与重新检查', async ({ page, context, browserName }) => {
  const response = await page.goto('/missing')
  expect(response?.status()).toBe(404)
  expect(response?.headers()['content-security-policy']).toContain("base-uri 'none'")
  await ready(page)
  await expect(page.locator('h1')).toHaveText('页面未找到')
  await accessible(page)
  await capture(page, {
    path: 'reports/' + browserName + '-404.png',
    mask: [page.locator('footer a')],
    fullPage: true,
  })
  const home = page.getByRole('main').getByRole('link', { name: '返回首页', exact: true })
  await expect(home).toHaveAttribute('href', '/')
  await home.click()
  await expect(page.locator('h1')).toHaveText('服务运行正常')
  await context.setOffline(true)
  await expect(page.locator('h1')).toHaveText('暂时无法确认')
  await expect(page.locator('main')).toMatchAriaSnapshot(`
    - main:
      - status:
        - heading "暂时无法确认" [level=1]
        - paragraph: 请检查网络连接后重试。
      - button "重试"
  `)
  await expect(page).not.toHaveTitle(/运行正常/)
  await accessible(page)
  await context.setOffline(false)
  await page.getByRole('button', { name: '重试' }).click()
  await expect(page.locator('h1')).toHaveText('服务运行正常')
  await page.goBack()
  await expect(page.locator('h1')).toHaveText('页面未找到')
  await fits(page)
})
test('脚本禁用时 SSR 正文仍可见', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ javaScriptEnabled: false })
  try {
    await page.goto(baseURL!)
    await expect(page.locator('h1')).toHaveText('服务运行正常')
    await expect(page.locator('#global-loading')).toBeHidden()
  } finally {
    await page.close()
  }
})
test('延迟入口时可见 Loading，接管后复用并退出', async ({ page, browserName }) => {
  await page.route('**/assets/index-*.js', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1200))
    await route.continue()
  })
  await page.goto('/', { waitUntil: 'commit' })
  const overlay = page.locator('#global-loading')
  await expect(overlay).toBeVisible()
  await expect(overlay.locator('[data-loading-shade]')).toHaveCSS('opacity', '1')
  await expect(overlay.locator('span')).toBeVisible()
  const original = await overlay.elementHandle()
  if (browserName === 'chromium')
    await capture(page, {
      path: 'reports/chromium-loading.png',
      mask: [page.locator('footer a')],
    })
  await ready(page)
  expect(
    await original.evaluate((node) => node === document.getElementById('global-loading')),
  ).toBe(true)
  const marks = await page.evaluate(() =>
    Object.fromEntries(
      performance.getEntriesByType('mark').map(({ name, startTime }) => [name, startTime]),
    ),
  )
  expect(marks['vector:shown']).toBeGreaterThanOrEqual(198)
  expect(marks['vector:hidden'] - marks['vector:shown']).toBeGreaterThanOrEqual(598)
})
for (const asset of ['index', 'react-runtime']) {
  test(asset + ' 加载失败保留手动恢复且不循环刷新', async ({ page }) => {
    let requests = 0
    let navigations = 0
    page.on('request', (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
    })
    await page.route('**/assets/' + asset + '-*.js', (route) => {
      requests++
      return route.abort()
    })
    await page.goto('/')
    await expect(page.locator('#startup-failure')).toBeVisible({ timeout: 15000 })
    await expect(page.locator('#global-loading')).toBeHidden()
    await expect(page.locator('h1')).toHaveText('服务运行正常')
    // 模块预加载失败后，浏览器可在实际 import 时再请求一次。整页不应重新导航。
    const preloads = page.locator('link[rel="modulepreload"][href*="/assets/' + asset + '-"]')
    const preloadCount = await preloads.count()
    expect(preloadCount).toBeLessThanOrEqual(1)
    expect(requests).toBeGreaterThan(0)
    expect(requests).toBeLessThanOrEqual(1 + preloadCount)
    expect(navigations).toBe(1)
  })
}

import './disconnect'
