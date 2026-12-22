import { expect, test } from '@playwright/test'
import { ready } from './common'

test('分包版本不匹配只隔离视图，允许明确刷新', async ({ page }) => {
  await page.route(
    '**/assets/CanvasView-*.js',
    (route) => route.fulfill({ status: 404, body: '' }),
    { times: 1 },
  )
  await page.goto('/lab/2d')
  await ready(page)
  await expect(page.getByText(/视图资源未能加载/)).toBeVisible()
  await page.getByRole('button', { name: '重新加载' }).click()
  await expect(page.locator('canvas')).toHaveCount(2)
  await ready(page)
})

test('局部分包超时可恢复，导航后迟到结果不能覆盖当前页面', async ({ page }) => {
  await page.clock.install()
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  const request = page.waitForRequest('**/assets/CanvasView-*.js')
  await page.route('**/assets/CanvasView-*.js', async (route) => {
    await pending
    await route.continue()
  })
  await page.goto('/lab/2d', { waitUntil: 'commit' })
  const received = page.waitForResponse('**/assets/CanvasView-*.js')
  try {
    await request
    await page.clock.fastForward(10001)
    await expect(page.getByText(/视图资源未能加载/)).toBeVisible()
    await expect(page.locator('#global-loading')).toBeHidden()
    await page.getByRole('link', { name: '首页', exact: true }).click()
    await expect(page.locator('h1')).toHaveText('服务运行正常')
  } finally {
    release()
  }
  await (await received).finished()
  await page.waitForLoadState('load')
  await expect(page.locator('canvas')).toHaveCount(0)
  await expect(page.locator('h1')).toHaveText('服务运行正常')
})

test('等待内置模型不阻塞导航、视图切换与 Loading 结束', async ({ page }) => {
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  const requested = page.waitForRequest('**/assets/*.glb')
  await page.route('**/assets/*.glb', async (route) => {
    await pending
    await route.continue()
  })
  await page.goto('/lab/3d', { waitUntil: 'commit' })
  try {
    await requested
    await ready(page)
    await page.getByRole('link', { name: '二维画布' }).click()
    await expect(page.locator('canvas')).toHaveCount(2)
    await expect(page.locator('#global-loading')).toBeHidden()
  } finally {
    release()
  }
})

for (const dimension of ['二维', '三维'] as const) {
  const model = dimension === '三维'
  const path = model ? '/lab/3d' : '/lab/2d'
  const count = model ? 8 : 9
  const selection = model ? '选择模型' : '选择图形'
  const description = model ? '立体蓝色折带' : '四块蓝色多边形'
  const instructions = model ? '拖动旋转' : '拖动图形可移动'
  test(
    dimension + '原始 HTML 和禁脚本均保留工具栏、说明、替代内容及导航',
    async ({ request, browser, baseURL, page }) => {
      const response = await request.get(path)
      expect(response.status()).toBe(200)
      const csp = response.headers()['content-security-policy']
      expect(csp.split('; ')).toContain("style-src 'self'")
      expect(csp).not.toContain("'unsafe-inline'")
      const html = await response.text()
      const raw = await page.evaluate((source) => {
        const doc = new DOMParser().parseFromString(source, 'text/html')
        doc.querySelectorAll('script,style,template').forEach((node) => node.remove())
        const toolbar = doc.querySelector('[role=toolbar]')
        const buttons = [...(toolbar?.querySelectorAll('button') ?? [])]
        return {
          title: toolbar?.getAttribute('aria-label'),
          names: buttons.map((button) => button.getAttribute('aria-label') ?? button.textContent),
          disabled: buttons.filter((button) => button.disabled).length,
          text: doc.querySelector('section')?.textContent,
          navigation: doc.querySelector('nav[aria-label=视图] a[href="/"]')?.textContent,
          frame: doc.querySelector('section .h-scene') !== null,
          canvas: doc.querySelector('canvas') !== null,
          inline: doc.querySelectorAll('section [style]').length,
        }
      }, html)
      expect(raw.title).toBe(dimension + '工具栏')
      expect(raw.disabled).toBe(count)
      expect(raw.names).toContain(selection)
      expect(raw.names).toContain('放大')
      expect(raw.names).toContain('恢复视图')
      if (!model) expect(raw.names).toContain('网格')
      expect(raw.navigation).toBe('首页')
      expect(raw.text).toContain(description)
      expect(raw.text).toContain(instructions)
      expect(raw.frame).toBe(true)
      expect(raw.canvas).toBe(false)
      expect(raw.inline).toBe(0)

      const context = await browser.newContext({ baseURL, javaScriptEnabled: false })
      try {
        const document = await context.newPage()
        await document.goto(path)
        const toolbar = document.getByRole('toolbar', { name: dimension + '工具栏' })
        await expect(toolbar.locator('button:disabled')).toHaveCount(count)
        await expect(document.getByText(description, { exact: false })).toBeVisible()
        await expect(document.getByText(instructions, { exact: false })).toBeVisible()
        await expect(document.locator('section .h-scene')).toBeVisible()
        await expect(document.locator('#global-loading')).toBeHidden()
        await expect(document.locator('canvas')).toHaveCount(0)
        await expect(document.getByRole('link', { name: '首页', exact: true })).toBeVisible()
      } finally {
        await context.close()
      }
    },
  )

  test(dimension + '复用 SSR 节点，Motion 入场可被减动中断且 CSP 零违规', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.addInitScript(() => {
      const violations: string[] = []
      Reflect.set(window, 'sceneCspViolations', violations)
      document.addEventListener('securitypolicyviolation', (event) => {
        violations.push(event.effectiveDirective)
      })
    })
    let resume!: () => void
    const hold = new Promise<void>((resolve) => {
      resume = resolve
    })
    await page.route('**/assets/index-*.js', async (route) => {
      await hold
      await route.continue()
    })
    const toolbar = page.getByRole('toolbar', { name: dimension + '工具栏' })
    const surface = page.locator('section .h-scene > [aria-label]')
    try {
      await page.goto(path, { waitUntil: 'commit' })
      await expect(toolbar.locator('button:disabled')).toHaveCount(count)
      await expect(surface).toHaveCSS('opacity', '0')
      await expect(page.getByText('正在准备视图…')).toBeVisible()
      await page.evaluate(() => {
        const frame = document.querySelector('section .h-scene > [aria-label]')!
        Reflect.set(window, 'ssrScene', frame)
        Reflect.set(window, 'ssrToolbar', document.querySelector('[role=toolbar]'))
        // 采样真实绘制帧，避免在主入口放行到 Playwright 断言之间漏掉入场。
        function measure() {
          if (!frame.isConnected || document.querySelector('section [role=alert]')) return
          const opacity = Number(getComputedStyle(frame).opacity)
          if (opacity > 0 && opacity < 1) Reflect.set(window, 'sceneFading', true)
          else if (opacity === 0) requestAnimationFrame(measure)
        }
        requestAnimationFrame(measure)
      })
    } finally {
      resume()
    }
    await page.waitForFunction(
      () => Reflect.get(window, 'sceneFading') || document.querySelector('section [role=alert]'),
    )
    if (await page.evaluate(() => !!Reflect.get(window, 'sceneFading'))) {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await expect(surface).toHaveCSS('opacity', '1', { timeout: 300 })
      await expect(page.getByText('正在准备视图…')).toHaveCount(0)
      await expect(toolbar.getByRole('button', { name: selection })).toBeEnabled()
    } else {
      expect(model).toBe(true)
      await expect(page.getByText(/无法显示三维模型/)).toBeVisible()
      await expect(toolbar.getByRole('button', { name: selection })).toBeDisabled()
    }
    await ready(page)
    expect(await surface.evaluate((node) => node === Reflect.get(window, 'ssrScene'))).toBe(true)
    expect(await toolbar.evaluate((node) => node === Reflect.get(window, 'ssrToolbar'))).toBe(true)
    expect(await page.evaluate(() => Reflect.get(window, 'sceneCspViolations'))).toEqual([])
  })

  test.describe(dimension + '按需初始化', () => {
    test.use({ hasTouch: true })
    for (const asset of model ? ['ModelEngine-*.js', '*.glb'] : ['CanvasEngine-*.js']) {
      test(asset + ' 挂起仅禁用局部操作，不积压鼠标、触控或键盘输入', async ({ page }) => {
        const other = model ? /Canvas(?:Engine|View)-/ : /Model(?:Engine|View)-|\.glb$/
        const resources: string[] = []
        page.on('request', (request) => {
          const file = new URL(request.url()).pathname.split('/').at(-1)!
          if (other.test(file)) resources.push(file)
        })
        const supported =
          !model ||
          (await page.evaluate(() => {
            const probe = document.createElement('canvas').getContext('webgl2')
            probe?.getExtension('WEBGL_lose_context')?.loseContext()
            return !!probe
          }))
        if (!supported && asset.endsWith('glb')) {
          await page.goto(path)
          await ready(page)
          await expect(page.getByText(/无法显示三维模型/)).toBeVisible()
          test.info().annotations.push({ type: 'WebGL 2', description: '无模型请求，仅验证降级' })
          return
        }
        const url = '**/assets/' + asset
        let resume!: () => void
        const hold = new Promise<void>((resolve) => {
          resume = resolve
        })
        const request = page.waitForRequest(url)
        await page.route(url, async (route) => {
          await hold
          await route.continue()
        })
        const toolbar = page.getByRole('toolbar', { name: dimension + '工具栏' })
        const select = toolbar.getByRole('button', { name: selection })
        const label = page.locator('section p[role=status]')
        try {
          await page.goto(path, { waitUntil: 'commit' })
          await request
          await ready(page)
          await expect(toolbar.locator('button:disabled')).toHaveCount(count)
          await expect(page.getByText(instructions, { exact: false })).toBeVisible()
          await expect(page.getByRole('link', { name: '首页', exact: true })).toBeVisible()
          await expect(page.locator('canvas')).toHaveCount(0)
          await select.click({ force: true })
          await select.tap({ force: true })
          await select.press('Enter')
          await select.press('Space')
          await toolbar.getByRole('button', { name: '放大' }).click({ force: true })
          await expect(label).toContainText('100%')
          await expect(select).toHaveAttribute('aria-pressed', 'false')
        } finally {
          resume()
        }
        if (supported) {
          await expect(select).toBeEnabled()
          await expect(toolbar.locator('button:disabled')).toHaveCount(0)
          await expect(select).toHaveAttribute('aria-pressed', 'false')
          await expect(label).toContainText('100%')
          await select.tap()
          await expect(select).toHaveAttribute('aria-pressed', 'true')
          await toolbar.getByRole('button', { name: '放大' }).tap()
          await expect(label).toContainText('120%')
        } else {
          await expect(page.getByText(/无法显示三维模型/)).toBeVisible()
          await expect(select).toBeDisabled()
        }
        expect(resources).toEqual([])
      })
    }
  })
}
