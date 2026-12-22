import { capture } from './capture'
import './navigation'
import './docs-reading'
import './interaction'
import './chunks'
import './resources'
import { test, expect } from '@playwright/test'
import { accessible, ready, fits } from './common'
test('500 与开发验证路由', async ({ page, browserName }) => {
  expect((await page.goto('/lab/error'))?.status()).toBe(500)
  await ready(page)
  await expect(page.locator('h1')).toHaveText('页面发生错误')
  await accessible(page)
  await capture(page, {
    path: 'reports/' + browserName + '-500.png',
    mask: [page.locator('footer a')],
  })
  await fits(page)
})
test('画布操作、缓存、选择与跨标签重置', async ({ page, context, browserName }) => {
  await page.goto('/lab/2d')
  await ready(page)
  await expect(page.locator('canvas')).toHaveCount(2)
  await expect(page.getByRole('button', { name: '选择图形' })).toBeEnabled()
  await accessible(page)
  await capture(page, { path: 'reports/' + browserName + '-canvas.png', fullPage: true })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('向右移动').press('Enter')
  await expect(page.getByText(/已选中折带 · X 12/)).toBeVisible()
  await button('放大').press('Space')
  await expect(page.getByText(/120%/)).toBeVisible()
  await button('恢复视图').click()
  const gridRecord = () =>
    page.evaluate(() => localStorage.getItem('vector-lab:canvas:shared:grid'))
  expect(await gridRecord()).toBeNull()
  const scene = page.getByRole('img', { name: /组成 V 形折带/ })
  await expect(scene).toHaveAccessibleName(/背景为方格/)
  await button('网格').click()
  await expect(scene).toHaveAccessibleName(/折带。$/)
  const saved = await gridRecord()
  expect(JSON.parse(saved!)).toStrictEqual({
    version: 2,
    updatedAt: expect.any(Number),
    data: { grid: false },
  })
  await page.reload()
  await ready(page)
  await expect(button('网格')).toHaveAttribute('aria-pressed', 'false')
  expect(await gridRecord()).toBe(saved)
  await expect(page.getByText(/未选择图形 · X 0/)).toBeVisible()
  const tab = await context.newPage()
  await tab.goto('/lab/2d')
  await ready(tab)
  await tab.getByRole('button', { name: '网格' }).click()
  await expect(button('网格')).toHaveAttribute('aria-pressed', 'true')
  expect(await gridRecord()).toBeNull()
  await tab.close()
  await page.bringToFront()
  for (const width of [280, 320, 375, 390, 768, 1024, 1440, 1920, 2560, 3840, 1280]) {
    await page.setViewportSize({ width, height: 480 })
    await fits(page)
  }
  const canvas = page.locator('canvas').last()
  await canvas.scrollIntoViewIfNeeded()
  const box = (await canvas.boundingBox())!
  const x = box.x + box.width / 2 - 52,
    y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 45, y + 15, { steps: 5 })
  await page.mouse.up()
  await expect(page.getByText(/已选中折带 · X [1-9]/)).toBeVisible()
})
test('三维实物、旋转、缩放、选择和局部降级', async ({ page, browserName }) => {
  await page.goto('/lab/3d')
  await ready(page)
  const gpu = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))
  if (!gpu) {
    expect(browserName).not.toBe('chromium')
    await expect(page.getByText(/无法显示三维模型/)).toBeVisible()
    test.info().annotations.push({ type: 'WebGL 2', description: '仅验证降级' })
    await capture(page, { path: 'reports/' + browserName + '-model.png', fullPage: true })
    return
  }
  await expect(page.locator('canvas')).toHaveCount(1)
  await expect(page.getByRole('button', { name: '选择模型' })).toBeEnabled()
  await accessible(page)
  const canvas = page.locator('canvas')
  const selector = page.getByRole('button', { name: '选择模型' })
  await canvas.click()
  await expect(selector).toHaveAttribute('aria-pressed', 'true')
  await canvas.click({ position: { x: 12, y: 12 } })
  await expect(selector).toHaveAttribute('aria-pressed', 'false')
  await page.getByRole('button', { name: '选择模型' }).press('Space')
  await page.getByRole('button', { name: '向右旋转' }).click()
  await page.getByRole('button', { name: '放大' }).press('Enter')
  await expect(page.getByText(/已选中折带模型 · 水平 -9° .*120%/)).toBeVisible()
  await capture(page, { path: 'reports/' + browserName + '-model.png', fullPage: true })
  for (const width of [280, 320, 375, 390, 768, 1024, 1280, 1440, 1920, 2560, 3840, 320]) {
    await page.setViewportSize({ width, height: width < 768 ? 640 : 480 })
    await fits(page)
    await expect(page.getByText(/已选中折带模型 · 水平 -9° .*120%/)).toBeVisible()
  }
  await page
    .locator('canvas')
    .evaluate((canvas: HTMLCanvasElement) =>
      canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true })),
    )
  await expect(page.getByText(/无法显示三维模型/)).toBeVisible()
  await accessible(page)
  await expect(selector).toBeDisabled()
  await page.getByRole('button', { name: '重新加载', exact: true }).click()
  await expect(page.locator('canvas')).toHaveCount(1)
  await expect(selector).toBeEnabled()
  await expect(page.getByText(/已选中折带模型 · 水平 -9° .*120%/)).toBeVisible()
})
test('图形不可用只影响三维区域', async ({ page }) => {
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value: function (kind: string, ...args: unknown[]) {
        return kind === 'webgl2' ? null : Reflect.apply(get, this, [kind, ...args])
      },
    })
  })
  await page.goto('/lab/3d')
  await ready(page)
  await expect(page.getByText(/无法显示三维模型/)).toBeVisible()
  await page.getByRole('link', { name: '二维画布' }).click()
  await expect(page.locator('canvas')).toHaveCount(2)
})
