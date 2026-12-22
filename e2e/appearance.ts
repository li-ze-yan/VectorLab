import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { ready, report } from './common'

const toolbar = (page: Page) => page.getByRole('button', { name: /^外观/ })
const view = (page: Page) => page.getByRole('button', { name: '查看粒子' })
const doc = (page: Page) => page.getByRole('link', { name: '文档', exact: true })
const expected = ['暂停粒子', '查看粒子', '外观']
const trace = (page: Page) =>
  page.evaluate(
    () =>
      document.activeElement?.getAttribute('aria-label')?.split('，')[0] ??
      document.activeElement?.textContent,
  )
async function keys(page: Page, buttons: string[]) {
  // macOS WebKit 跳过链接，逆向回到文档链接时启用全控件键盘导航。
  const order = []
  for (const button of buttons) {
    await page.keyboard.press(
      button === 'Shift+Tab' && page.context().browser()?.browserType().name() === 'webkit'
        ? 'Alt+Shift+Tab'
        : button,
    )
    order.push(await trace(page))
  }
  return order
}

test('首页、错误和未知文章不预取任何粒子分包，真实文档按需加载', async ({ page }) => {
  const manifest = JSON.parse(
    readFileSync('apps/web/dist/client/.vite/docs-particles.json', 'utf8'),
  )
  const files = Object.keys(manifest.files).map((file) => '/' + file)
  const observed: string[] = []
  page.on('request', (request) => {
    const file = new URL(request.url()).pathname
    if (files.includes(file)) observed.push(file)
  })
  for (const path of ['/', '/unknown', '/docs/unknown']) {
    const response = await page.goto(path)
    await ready(page)
    expect(response?.status()).toBe(path === '/' ? 200 : 404)
    for (const file of files) expect(await response!.text()).not.toContain(file)
    await expect(view(page)).toHaveCount(0)
    await toolbar(page).click()
    await expect(page.getByRole('radio')).toHaveCount(2)
    await page.keyboard.press('Escape')
    await expect(toolbar(page)).toBeFocused()
    expect(observed).toEqual([])
  }
  await doc(page).click()
  await expect.poll(() => observed).toContain('/' + manifest.entry)
  expect(observed.filter((item) => item === '/' + manifest.entry)).toHaveLength(1)
})

for (const scheme of ['light', 'dark'] as const) {
  test('P2 工具栏实际焦点、连续切换和横竖屏 ' + scheme, async ({ page, browserName }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' })
    await page.goto('/docs/coordinates')
    await ready(page)
    await expect(view(page)).toBeEnabled()
    const controls = page.locator('header button')
    const positions = await controls.evaluateAll((items) =>
      items.map((button) => ({
        name: button.getAttribute('aria-label')?.split('，')[0],
        left: button.getBoundingClientRect().left,
        tabindex: button.tabIndex,
      })),
    )
    const order = positions.map((p) => p.name)
    expect(order).toEqual(expected)
    expect([...positions].sort((a, b) => a.left - b.left).map((p) => p.name)).toEqual(expected)
    expect(positions.every((p) => p.tabindex === 0)).toBeTruthy()
    await doc(page).focus()
    const forward = await keys(page, ['Tab', 'Tab', 'Tab'])
    const backward = await keys(page, ['Shift+Tab', 'Shift+Tab', 'Shift+Tab'])
    expect(forward).toEqual(expected)
    expect(backward).toEqual(['查看粒子', '暂停粒子', '文档'])
    report(browserName + '-P2-' + scheme, { positions, forward, backward })
    // 只改变 DOM 顺序，同时用 flex order 恢复原视觉位置。截图不能发现这类倒序。
    await controls.evaluateAll((items) =>
      items.forEach((item, index) => {
        item.style.order = String(index)
        item.parentElement!.prepend(item)
      }),
    )
    expect(
      (
        await controls.evaluateAll((items) =>
          items.map((item) => item.getBoundingClientRect().left),
        )
      ).reverse(),
    ).toEqual(positions.map((p) => p.left))
    expect(await keys(page, ['Tab', 'Tab', 'Tab'])).toEqual([...expected].reverse())
    await controls.evaluateAll((items) =>
      items.forEach((item) => {
        item.style.removeProperty('order')
        item.parentElement!.prepend(item)
      }),
    )
    await toolbar(page).focus()
    await page.keyboard.press('Enter')
    const radio = (name: string) => page.getByRole('radio', { name })
    await expect(radio('星尘')).toBeFocused()
    for (const target of ['点阵', '纸雪', '星尘']) {
      await page.keyboard.press('ArrowRight')
      await expect(radio(target)).toBeFocused()
      await expect(radio(target)).toBeChecked()
      await expect(radio(scheme === 'light' ? '浅色' : '深色')).toBeChecked()
      await expect(page.getByRole('radio', { checked: true })).toHaveCount(2)
    }
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('Tab')
    await page.keyboard.press('ArrowLeft')
    const theme = radio(scheme === 'light' ? '深色' : '浅色')
    for (const [width, height] of [
      [280, 580],
      [390, 844],
      [768, 285],
      [1440, 900],
    ]) {
      await page.setViewportSize({ width, height })
      await expect(theme).toBeFocused()
      await expect(theme).toBeChecked()
      await expect(radio('纸雪')).toBeChecked()
      await expect(page.getByRole('radiogroup')).toHaveCount(2)
      await expect(page.getByRole('region', { name: '外观设置' })).toBeInViewport({ ratio: 0.97 })
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      ).toBeTruthy()
    }
    await page.keyboard.press('Shift+Tab')
    await expect(radio('纸雪')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(toolbar(page)).toBeFocused()
    const top = await page.evaluate(() => {
      window.scrollTo(0, 570)
      return scrollY
    })
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('button', { name: '返回阅读' })).toBeFocused()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Space')
    const panel = page.locator('[data-appearance-panel]:not([inert])')
    await expect(panel).toBeVisible()
    await expect
      .poll(() =>
        panel.evaluate(
          (node) =>
            node.getBoundingClientRect().bottom < node.parentElement!.getBoundingClientRect().top,
        ),
      )
      .toBeTruthy()
    await page.keyboard.press('Escape')
    await expect(toolbar(page)).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(view(page)).toBeFocused()
    expect(await page.evaluate(() => scrollY)).toBe(top)
  })
}

test('图形上下文丢失时只交接已失效控件的焦点', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', '通过真实 WEBGL_lose_context 扩展验证')
  test.setTimeout(90000)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/docs/viewport')
  await ready(page)
  for (const expanded of [false, true]) {
    for (const target of ['粒子', '暂停', '继续', '主题', '文档', ...(expanded ? [] : ['查看'])]) {
      await expect(view(page)).toBeEnabled()
      const pause = page.getByRole('button', { name: /暂停粒子|继续播放/ })
      if ((await pause.getAttribute('aria-label')) === '继续播放') await pause.click()
      if (expanded) await view(page).click()
      const active = toolbar(page)
      if (target === '粒子' || target === '主题') {
        await active.focus()
        await page.keyboard.press('Enter')
        if (target === '主题') await page.keyboard.press('Tab')
      } else if (target === '查看') await view(page).focus()
      else if (target === '文档') {
        if (expanded) await page.getByRole('button', { name: '返回阅读' }).focus()
        else await doc(page).focus()
      } else {
        await pause.focus()
        if (target === '继续') await page.keyboard.press('Space')
      }
      await page.locator('[data-particles] canvas').evaluate((canvas: HTMLCanvasElement) => {
        const extension = canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')
        if (!extension) throw new Error('未取得实际 WebGL 上下文')
        extension.loseContext()
      })
      await expect(pause).toBeDisabled()
      if (target === '粒子' || target === '主题') {
        await expect(page.getByRole('radio', { name: '浅色' })).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(active).toBeFocused()
      } else if (target === '文档')
        await expect(
          expanded ? page.getByRole('button', { name: '返回阅读' }) : doc(page),
        ).toBeFocused()
      else await expect(active).toBeFocused()
      if (expanded) {
        await page.keyboard.press('Escape')
        await expect(active).toBeFocused()
      }
      const retry = page.getByRole('button', { name: '重试粒子' })
      await retry.focus()
      await page.keyboard.press('Enter')
      await expect(view(page)).toBeEnabled()
      await expect(active).toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(view(page)).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(active).toBeFocused()
    }
  }
})

test('焦点处于正文或原生模态时引擎故障不移动焦点', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', '使用真实上下文失效扩展')
  await page.goto('/docs/viewport')
  await ready(page)
  const lose = async () => {
    await page.locator('[data-particles] canvas').evaluate((canvas: HTMLCanvasElement) => {
      canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext()
    })
    await expect(view(page)).toBeDisabled()
  }
  await expect(view(page)).toBeEnabled()
  const link = page.locator('[data-article] h2 a').first()
  await link.focus()
  await lose()
  await expect(link).toBeFocused()
  await page.getByRole('button', { name: '重试粒子' }).click()
  await expect(view(page)).toBeEnabled()
  await page.evaluate(() => {
    const dialog = document.createElement('dialog')
    const input = document.createElement('input')
    dialog.append(input)
    document.body.append(dialog)
    dialog.showModal()
  })
  await lose()
  await expect(page.locator('dialog input')).toBeFocused()
})

test('查看粒子时浏览器跨篇后退会显示原文且不套用下一篇的滚动量', async ({ page }) => {
  await page.goto('/docs/coordinates')
  await ready(page)
  await expect(view(page)).toBeEnabled()
  const next = page.locator('nav[aria-label="相邻文章"] a[href="/docs/viewport"]')
  await next.scrollIntoViewIfNeeded()
  const top = await page.evaluate(() => scrollY)
  expect(top).toBeGreaterThan(200)
  await next.click()
  await expect(page.locator('article h1')).toHaveText('平移与缩放')
  await view(page).click()
  await toolbar(page).click()
  await expect(page.locator('[data-particle-view]')).toHaveCount(1)
  await page.goBack()
  await expect(page.locator('article h1')).toHaveText('坐标与向量')
  await expect(page.locator('article')).toBeVisible()
  await expect(page.locator('[data-particle-view], [data-appearance-panel]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(top, 0)
})

test('滚动后旋转短横屏保持已打开面板和返回焦点在视口内', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/docs/viewport')
  await ready(page)
  await expect(view(page)).toBeEnabled()
  await page.evaluate(() => window.scrollTo(0, 545))
  await toolbar(page).focus()
  await page.keyboard.press('Enter')
  await page.setViewportSize({ width: 844, height: 390 })
  await expect(page.getByRole('radio', { name: '星尘' })).toBeFocused()
  await expect(page.getByRole('radio', { name: '星尘' })).toBeInViewport({
    ratio: 0.95,
    timeout: 1800,
  })
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1440, height: 900 })
  await view(page).click()
  await page.setViewportSize({ width: 844, height: 390 })
  await page.keyboard.press('Escape')
  await expect(view(page)).toBeFocused()
  await expect(view(page)).toBeInViewport({ ratio: 0.95 })
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(545)
})
