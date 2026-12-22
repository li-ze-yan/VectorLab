import { expect, test, type Page } from '@playwright/test'
import { ready } from './common'

const cookieName = 'vector-lab-web-theme'
const article = '/docs/coordinates#坐标原点'
type Theme = 'light' | 'dark'
function cookie(theme: Theme) {
  const updatedAt = Date.now()
  return encodeURIComponent(
    JSON.stringify({
      version: 1,
      data: { theme },
      updatedAt,
      expiresAt: updatedAt + 365 * 86400000,
    }),
  )
}

const trigger = (page: Page) => page.getByRole('button', { name: /^外观/ })
const radio = (page: Page, theme: Theme) =>
  page.getByRole('radio', { name: theme === 'dark' ? '深色' : '浅色' })
async function visibleTheme(page: Page, theme: Theme) {
  const root = page.locator('html')
  await expect(root).toHaveAttribute('data-theme', theme)
  await expect(root).toHaveCSS(
    'background-color',
    theme === 'dark' ? 'rgb(6, 7, 10)' : 'rgb(250, 250, 250)',
  )
}

test('主题首屏按每份请求隔离，直达、刷新与无脚本错误页均不泄露原始 Cookie', async ({
  browser,
  baseURL,
}) => {
  await Promise.all(
    (['dark', 'light'] as const).map(async (theme) => {
      const context = await browser.newContext({
        baseURL,
        javaScriptEnabled: false,
        colorScheme: theme === 'dark' ? 'light' : 'dark',
      })
      try {
        const value = cookie(theme)
        await context.addCookies([{ name: cookieName, value, url: baseURL! }])
        const page = await context.newPage()
        for (const path of ['/', article, '/unknown-theme-page']) {
          const response = await page.goto(path)
          if (path === '/') expect([200, 503]).toContain(response?.status())
          else expect(response?.status()).toBe(path === '/unknown-theme-page' ? 404 : 200)
          expect(response?.headers()['cache-control']).toContain('no-store')
          const body = await response!.text()
          expect(body.includes(value) || body.includes(decodeURIComponent(value))).toBe(false)
          await visibleTheme(page, theme)
          await expect(page.locator('#global-loading')).toBeHidden()
          await page.reload()
          await visibleTheme(page, theme)
        }
      } finally {
        await context.close()
      }
    }),
  )
})

test('首次选择与系统相同仍保存，跨标签变更、清除与恢复系统色不产生二次写入', async ({
  page,
  context,
}) => {
  await page.goto('/')
  await ready(page)
  await visibleTheme(page, 'light')
  const second = await context.newPage()
  await second.goto('/')
  await ready(second)
  await trigger(page).click()
  await radio(page, 'light').click()
  const saved = async () => (await context.cookies()).find((item) => item.name === cookieName)
  const first = await saved()
  expect(first?.path).toBe('/')
  expect(JSON.parse(decodeURIComponent(first!.value))).toMatchObject({
    version: 1,
    data: { theme: 'light' },
  })
  await page.emulateMedia({ colorScheme: 'dark' })
  await visibleTheme(page, 'light')
  await radio(page, 'light').click()
  expect((await saved())?.value === first?.value).toBe(true)
  await radio(page, 'dark').click()
  await visibleTheme(second, 'dark')
  await trigger(second).click()
  await expect(radio(second, 'dark')).toBeChecked()
  await page.evaluate((key) => {
    document.cookie = key + '=; Max-Age=0; Path=/'
    const channel = new BroadcastChannel(key)
    channel.postMessage(key)
    channel.close()
  }, cookieName)
  await visibleTheme(second, 'light')
  await expect(radio(second, 'light')).toBeChecked()
  await second.emulateMedia({ colorScheme: 'dark' })
  await visibleTheme(second, 'dark')
  expect(await saved()).toBeUndefined()
})

for (const initial of ['light', 'dark'] as const)
  for (const clear of [false, true]) {
    test(
      '延迟接管时另一标签' + (clear ? '清除' : '修改') + initial + ' 主题，首次复核即同步',
      async ({ context, page, baseURL }) => {
        const next: Theme = initial === 'dark' ? 'light' : 'dark'
        const sender = await context.newPage()
        await sender.goto('/')
        await ready(sender)
        await context.addCookies([{ name: cookieName, value: cookie(initial), url: baseURL! }])
        await page.bringToFront()
        await page.emulateMedia({ colorScheme: next, reducedMotion: 'no-preference' })
        await page.setViewportSize({ width: 390, height: 844 })
        await page.addInitScript((key) => {
          const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie')!
          const trace = { writes: 0, intermediate: false }
          Object.defineProperty(window, 'themeTrace', { value: trace })
          Object.defineProperty(Document.prototype, 'cookie', {
            ...descriptor,
            set(value: string) {
              if (value.startsWith(key + '=')) trace.writes++
              descriptor.set!.call(this, value)
            },
          })
          new MutationObserver(() => {
            if (document.documentElement?.style.getPropertyValue('--theme-progress'))
              trace.intermediate = true
          }).observe(document, { subtree: true, attributes: true, attributeFilter: ['style'] })
        }, cookieName)
        let hydrateMismatch = false
        page.on('console', (event) => {
          if (/hydration|hydrating|#418|#425/i.test(event.text())) hydrateMismatch = true
        })
        let release!: () => void
        const suspended = new Promise<void>((resolve) => {
          release = resolve
        })
        await page.route('**/assets/index-*.js', async (route) => {
          await suspended
          await route.continue()
        })
        await page.goto(article, { waitUntil: 'commit' })
        try {
          await visibleTheme(page, initial)
          await expect(page.locator('#global-loading')).toBeVisible()
          expect(await page.evaluate(() => document.hidden)).toBe(false)
          await sender.evaluate(
            ({ key, value }) => {
              document.cookie =
                key + '=' + value + '; Path=/; SameSite=Lax' + (value ? '' : '; Max-Age=0')
            },
            { key: cookieName, value: clear ? '' : cookie(next) },
          )
          await visibleTheme(page, initial)
        } finally {
          release()
        }
        await ready(page)
        await visibleTheme(page, next)
        await trigger(page).click()
        await expect(radio(page, next)).toBeChecked()
        expect(await page.evaluate(() => Reflect.get(window, 'themeTrace'))).toEqual({
          writes: 0,
          intermediate: false,
        })
        expect(hydrateMismatch).toBe(false)
        await page.emulateMedia({ colorScheme: initial, reducedMotion: 'reduce' })
        await visibleTheme(page, clear ? initial : next)
      },
    )
  }

test('禁止读取 Cookie 时沿用 SSR 配色，显式选择保留在内存并给出提示', async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([{ name: cookieName, value: cookie('dark'), url: baseURL! }])
  await page.addInitScript(() => {
    Object.defineProperty(Document.prototype, 'cookie', {
      configurable: true,
      get() {
        throw new DOMException('unavailable', 'SecurityError')
      },
      set() {
        throw new DOMException('unavailable', 'SecurityError')
      },
    })
  })
  const response = await page.goto('/')
  expect([200, 503]).toContain(response?.status())
  await ready(page)
  await visibleTheme(page, 'dark')
  await trigger(page).click()
  await radio(page, 'light').click()
  await page.keyboard.press('Escape')
  await visibleTheme(page, 'light')
  await expect(page.getByText(/无法访问主题偏好|无法保存主题/)).toBeVisible()
  const message = response?.status() === 200 ? '服务运行正常' : '服务暂不可用'
  await expect(page.getByRole('heading', { name: message })).toBeVisible()
})

test('站点 Cookie 可直达公开探测地址，应用主动探测不发送浏览器凭据', async ({
  page,
  context,
  baseURL,
  request: independent,
}) => {
  const value = cookie('dark')
  await context.addCookies([{ name: cookieName, value, url: baseURL! }])
  expect((await page.goto('/'))?.status()).toBe(200)
  await ready(page)
  const probe = page.waitForRequest(
    (request) => new URL(request.url()).pathname === '/api/health/ready',
  )
  await page.getByRole('button', { name: '重新检查' }).click()
  const request = await probe
  expect(await request.headerValue('cookie')).toBeNull()
  expect(await request.headerValue('authorization')).toBeNull()
  expect((await request.response())?.status()).toBe(200)
  for (const path of ['/api/health/ready', '/api/health/live']) {
    const direct = await page.goto(path)
    expect(direct?.status()).toBe(200)
    expect((await direct!.request().headerValue('cookie'))?.includes(value)).toBe(true)
    expect((await direct!.text()).includes(value)).toBe(false)
    for (const method of ['GET', 'HEAD']) {
      for (const include of [true, false]) {
        const response = await independent.fetch(path, {
          method,
          headers: include ? { Cookie: cookieName + '=' + value } : {},
        })
        expect(response.status()).toBe(200)
        expect(response.headers()['cache-control']).toBe('no-store')
        expect(JSON.stringify(response.headers()).includes(value)).toBe(false)
        const body = await response.text()
        expect(body.includes(value)).toBe(false)
        if (method === 'HEAD') expect(body).toBe('')
        else expect(JSON.parse(body)).toMatchObject({ status: 'ok' })
      }
    }
  }
})

test('未选主题且主脚本失败时，SSR 与恢复入口继续跟随系统色', async ({
  page,
  context,
  browserName,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.route('**/assets/index-*.js', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: 'throw new Error("test startup failure")',
    }),
  )
  await page.goto('/docs')
  const root = page.locator('html')
  await expect(root).not.toHaveAttribute('data-theme')
  await expect(root).toHaveCSS('background-color', 'rgb(6, 7, 10)')
  await expect(page.locator('#startup-failure')).toBeVisible()
  await expect(page.locator('#global-loading')).toBeHidden()
  const retry = page.locator('#startup-failure a')
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
  await expect(retry).toBeFocused()
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(root).toHaveCSS('background-color', 'rgb(250, 250, 250)')
  await expect(retry).toBeFocused()
  expect((await context.cookies()).some((item) => item.name === cookieName)).toBe(false)
})
