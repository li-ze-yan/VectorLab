import { test, expect } from '@playwright/test'
import { capture } from './capture'
import { accessible, fits, ready } from './common'

test('固定长文案、忙碌态、快速重试及窄屏重排', async ({ page, browserName }) => {
  await page.goto('/')
  await ready(page)
  const label = page.locator('h1')
  const description = page.locator('main [role=status] p').first()
  await page.setViewportSize({ width: 320, height: 480 })
  await description.evaluate((el) => {
    el.textContent = '连接已恢复，正在确认服务状态。'.repeat(8)
  })
  await label.evaluate((el) => {
    el.textContent = '正在重新确认当前工作区服务状态'
  })
  await accessible(page)
  if (browserName === 'chromium') {
    await capture(page, {
      path: 'reports/chromium-long.png',
      fullPage: true,
      mask: [page.locator('footer a')],
    })
  }
  await page.reload()
  await ready(page)
  const button = page.locator('main button')
  let calls = 0
  let release!: () => void
  const wait = new Promise<void>((done) => {
    release = done
  })
  await page.route('**/api/health/ready', async (route) => {
    calls++
    await wait
    await route.continue()
  })
  try {
    await button.click()
    await expect(button).toHaveAttribute('aria-busy', 'true')
    await expect(button).toHaveAttribute('aria-disabled', 'true')
    await button.press('Enter')
    await button.press('Space')
    await button.dispatchEvent('click')
    await accessible(page)
    if (browserName === 'chromium')
      await capture(page, {
        path: 'reports/chromium-disabled.png',
        fullPage: true,
        mask: [page.locator('footer a')],
      })
    expect(calls).toBe(1)
  } finally {
    release()
  }
  await expect(button).toBeEnabled()
  await button.click()
  await expect.poll(() => calls).toBe(2)
})

test('窄屏键盘顺序、短视口重排与安全区内可操作性', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await ready(page)
  if (browserName === 'chromium') {
    const protocol = await page.context().newCDPSession(page)
    await protocol.send('Emulation.setSafeAreaInsetsOverride', {
      insets: { left: 44, right: 40, top: 34, bottom: 20 },
    })
    await expect
      .poll(async () => (await page.locator('header').boundingBox())!.x)
      .toBeGreaterThanOrEqual(44)
    const header = (await page.locator('header').boundingBox())!
    expect(header.y).toBeGreaterThanOrEqual(34)
    expect(header.x + header.width).toBeLessThanOrEqual(350)
  }
  // WebKit defaults to skipping links for Tab on macOS. Use its all-controls shortcut.
  const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab'
  for (const selector of ['header a', 'main button', 'footer a']) {
    const target = page.locator(selector)
    await page.keyboard.press(tab)
    await expect(target).toBeFocused()
    for (const height of [320, 640]) {
      await page.setViewportSize({ width: 390, height })
      await expect(target).toBeFocused()
      await target.scrollIntoViewIfNeeded()
      expect(
        await target.evaluate((el) => {
          const rect = el.getBoundingClientRect()
          const style = getComputedStyle(el)
          return (
            el.matches(':focus-visible') &&
            parseFloat(style.outlineWidth) >= 2 &&
            el.contains(
              document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
            )
          )
        }),
      ).toBe(true)
      await fits(page)
    }
  }
  await page.setViewportSize({ width: 320, height: 240 })
  await accessible(page)
})
test('触摸和高像素比下的短视口', async ({ browser, baseURL }) => {
  for (const dpr of [2, 3]) {
    const context = await browser.newContext({
      deviceScaleFactor: dpr,
      hasTouch: true,
      viewport: { width: 375, height: 640 },
      reducedMotion: 'reduce',
    })
    try {
      const page = await context.newPage()
      await page.goto(baseURL!)
      await ready(page)
      await fits(page)
      const response = page.waitForResponse('**/api/health/ready')
      await page.getByRole('button', { name: '重新检查' }).tap()
      expect((await response).status()).toBe(200)
      await page.setViewportSize({ width: 640, height: 320 })
      await fits(page)
    } finally {
      await context.close()
    }
  }
})
