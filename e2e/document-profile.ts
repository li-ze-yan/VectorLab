import { expect, test } from '@playwright/test'
import { capture } from './capture'
import { ready, report, timings } from './common'

for (const particles of [true, false]) {
  test(
    '中文长文冷启动、热缓存与历史恢复 ' + (particles ? '动态粒子' : '隔离引擎'),
    async ({ page, browserName }) => {
      test.skip(browserName !== 'chromium', '以 CDP 在不关闭 HTTP 缓存的情况下阻断指定分包')
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await page.setViewportSize({ width: 1440, height: 900 })
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Network.enable')
      if (!particles) await cdp.send('Network.setBlockedURLs', { urls: ['*particle-engine-*.js'] })
      await page.addInitScript(() => {
        const sample = { lcp: null as number | null, cls: 0, events: [] as number[] }
        Reflect.set(window, 'readingCost', sample)
        for (const type of ['largest-contentful-paint', 'layout-shift', 'event']) {
          if (!PerformanceObserver.supportedEntryTypes.includes(type)) continue
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (type === 'largest-contentful-paint') sample.lcp = entry.startTime
              if (type === 'layout-shift' && !Reflect.get(entry, 'hadRecentInput'))
                sample.cls += Reflect.get(entry, 'value')
              if (type === 'event' && Reflect.get(entry, 'interactionId'))
                sample.events.push(entry.duration)
            }
          }).observe({ type, buffered: true, durationThreshold: 16 } as PerformanceObserverInit)
        }
      })
      const data = []
      for (const phase of ['cold', 'warm', 'history']) {
        let start = 0
        if (phase === 'cold') await page.goto('/docs/viewport')
        if (phase === 'warm') await page.reload()
        if (phase === 'history') {
          await page.getByRole('link', { name: '文档', exact: true }).click()
          await expect(page.locator('main h1')).toHaveText('图形基础')
          await expect(page.locator('#global-loading')).toBeHidden()
          start = await page.evaluate(() => performance.now())
          await page.goBack()
        }
        await expect(page.locator('[data-article] h1')).toBeVisible()
        await ready(page)
        if (particles) await expect(page.getByRole('button', { name: '查看粒子' })).toBeEnabled()
        else {
          await expect(page.getByRole('button', { name: '重试粒子' })).toBeVisible()
          await expect(page.locator('[data-particles] canvas')).toHaveCount(0)
        }
        const body = page.locator('[data-article]')
        await expect(body.locator('math').first()).toBeAttached()
        await expect(body.locator('svg text').first()).toBeVisible()
        const button = page.getByRole('button', { name: /^外观/ })
        await button.evaluate((node) =>
          node.addEventListener(
            'click',
            () => {
              const start = performance.now()
              requestAnimationFrame(() =>
                requestAnimationFrame(() =>
                  Reflect.set(window, 'panelFrame', performance.now() - start),
                ),
              )
            },
            { once: true },
          ),
        )
        await button.click()
        await expect(page.getByRole('radio', { name: '深色' })).toBeVisible()
        await page.waitForFunction(() => Reflect.has(window, 'panelFrame'))
        const cost = await page.evaluate((start) => {
          const cost = Reflect.get(window, 'readingCost')
          const marks = performance.getEntriesByName('vector:complete')
          const assetBytes = performance
            .getEntriesByType('resource')
            .filter((e) => e.startTime >= start)
            .reduce((n, e) => n + (e as PerformanceResourceTiming).transferSize, 0)
          const result = {
            complete: marks.at(-1)!.startTime - start,
            assetBytes,
            events: cost.events,
            panelFrame: Reflect.get(window, 'panelFrame'),
            ...(start ? {} : { cls: cost.cls, lcp: cost.lcp }),
          }
          Reflect.deleteProperty(window, 'panelFrame')
          cost.events = []
          return result
        }, start)
        expect(cost.complete).toBeGreaterThan(0)
        data.push({ phase, ...cost, ...(phase === 'history' ? {} : await timings(page)) })
        if (phase === 'history') {
          await page.getByRole('radio', { name: '深色' }).click()
          await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
        }
        await page.keyboard.press('Escape')
      }
      report('reading-' + (particles ? 'particles' : 'static'), data)
    },
  )
}

test('文档明暗和窄屏缩略图复核候选', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', '固定 DPR 与字体环境')
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme })
    await page.goto('/docs/viewport')
    await ready(page)
    await expect(page.getByRole('button', { name: '查看粒子' })).toBeEnabled()
    await capture(page, { path: 'reports/chromium-reading' + colorScheme + '.png' })
    await page.getByRole('button', { name: /^外观/ }).click()
    await expect(page.getByRole('radio', { name: '点阵' })).toBeVisible()
    await capture(page, { path: 'reports/chromium-panel' + colorScheme + '.png' })
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByRole('radio', { name: '点阵' })).toBeInViewport()
    await capture(page, { path: 'reports/chromium-compact' + colorScheme + '.png' })
  }
})
