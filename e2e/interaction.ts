import { test, expect } from '@playwright/test'
import { ready, fits } from './common'

test('GLB 不可读时可在三维区域重试', async ({ page }) => {
  await page.route('**/*.glb', (route) => route.fulfill({ status: 502, body: '' }), { times: 1 })
  await page.goto('/lab/3d')
  await ready(page)
  await expect(page.getByText(/无法显示三维模型/)).toBeVisible()
  const supported = await page.evaluate(() =>
    Boolean(document.createElement('canvas').getContext('webgl2')),
  )
  if (supported) {
    await page.getByRole('button', { name: '重新加载' }).click()
    await expect(page.getByRole('button', { name: '选择模型' })).toBeEnabled()
  }
})

test('键盘与点击完成两组图形操作，重置不改对象坐标', async ({ page }) => {
  for (const view of ['2d', '3d']) {
    await page.goto('/lab/' + view)
    await ready(page)
    const model = view === '3d'
    if (
      model &&
      !(await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2')))
    ) {
      await expect(page.getByRole('button', { name: '重新加载' })).toBeVisible()
      continue
    }
    const select = page.getByRole('button', { name: model ? '选择模型' : '选择图形' })
    await expect(select).toBeEnabled()
    await select.focus()
    for (const modifier of ['altKey', 'metaKey', 'ctrlKey', 'shiftKey']) {
      const preserved = await select.evaluate(
        (button, key) =>
          button.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: 'ArrowLeft',
              bubbles: true,
              cancelable: true,
              [key]: true,
            }),
          ),
        modifier,
      )
      expect(preserved).toBe(true)
      await expect(select).toBeFocused()
    }
    await page.keyboard.press('ArrowRight')
    await expect(page.getByRole('button', { name: model ? '向左旋转' : '向左移动' })).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await expect(select).toBeFocused()
    const label = page.locator('section p[role=status]')
    for (const keyboard of [true, false]) {
      const activate = async (name: string) => {
        const control = page.getByRole('button', { name, exact: true })
        if (keyboard) await control.press('Enter')
        else await control.click()
      }
      await activate(model ? '选择模型' : '选择图形')
      await expect(select).toHaveAttribute('aria-pressed', 'true')
      await activate(model ? '向右旋转' : '向右移动')
      await activate('放大')
      await expect(label).toContainText('120%')
      await expect(label).toMatchAriaSnapshot(`- status: /已选中折带.*120%/`)
      const changed = (await label.textContent())!.split(' · ')[1]
      if (!model) await activate('网格')
      await activate('恢复视图')
      await expect(label).toContainText('100%')
      await expect(label).toContainText(model ? '水平 -24°' : changed)
      await activate(model ? '选择模型' : '选择图形')
      await expect(select).toHaveAttribute('aria-pressed', 'false')
    }
    await page.setViewportSize({ width: 375, height: 568 })
    await fits(page)
  }
})

test('画布初始化失败局部恢复', async ({ page }) => {
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: function (kind: string, ...args: unknown[]) {
        return kind === '2d' && sessionStorage.getItem('enable') !== 'yes'
          ? null
          : Reflect.apply(get, this, [kind, ...args])
      },
    })
  })
  await page.goto('/lab/2d')
  await ready(page)
  await expect(page.getByText(/画布暂不可用|视图资源未能加载/)).toBeVisible()
  await page.evaluate(() => sessionStorage.setItem('enable', 'yes'))
  await page.getByRole('button', { name: '重新加载' }).click()
  await expect(page.locator('canvas')).toHaveCount(2)
})

test('高像素比触控画布、双指缩放、取消及单指恢复', async ({ page, browserName }) => {
  expect(browserName).toBe('chromium')
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 })
  const viewport = (deviceScaleFactor: number) =>
    cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor,
      mobile: true,
    })
  await viewport(3)
  await page.goto('/lab/2d')
  await ready(page)
  const canvas = page.locator('canvas').last()
  await expect(canvas).toBeVisible()
  const box = (await canvas.boundingBox())!
  const pixelRatio = () => canvas.evaluate((el: HTMLCanvasElement) => el.width / el.clientWidth)
  await expect.poll(pixelRatio).toBe(2)
  const touch = (
    type: 'touchStart' | 'touchMove' | 'touchCancel' | 'touchEnd',
    ...offsets: number[]
  ) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: offsets.map((n, id) => ({
        id,
        x: box.x + box.width / 2 + n,
        y: box.y + box.height / 2,
      })),
    })
  await touch('touchStart', -50)
  await touch('touchStart', -50, 50)
  await touch('touchMove', -75, 75)
  await touch('touchCancel')
  await expect(page.locator('section p[role=status]')).toContainText('150%')
  await page.getByRole('button', { name: '恢复视图' }).click()
  await touch('touchStart', -43)
  await touch('touchMove', -18)
  await touch('touchEnd')
  await expect(page.getByText(/已选中折带 · X [1-9]/)).toBeVisible()
  const status = page.locator('section p[role=status]')
  const previous = await status.innerText()
  const pen = (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', x: number) =>
    cdp.send('Input.dispatchMouseEvent', {
      type,
      button: 'left',
      pointerType: 'pen',
      buttons: type === 'mouseReleased' ? 0 : 1,
      x: box.x + box.width / 2 + x,
      y: box.y + box.height / 2,
      clickCount: 1,
    })
  await pen('mousePressed', -18)
  await pen('mouseMoved', -6)
  await pen('mouseReleased', -6)
  await expect(status).not.toHaveText(previous)
  await expect(status).toContainText('已选中折带')
  await viewport(1)
  // CDP can update devicePixelRatio without firing change, resize or observer callbacks.
  await touch('touchStart', -6)
  await touch('touchEnd')
  await expect(page.getByText(/已选中折带 · X [1-9]/)).toBeVisible()
  await expect.poll(pixelRatio).toBe(1)
})

test.describe('三维输入', () => {
  test.use({ hasTouch: true })
  test('高像素比触控画布切屏后保留取景，双指取消后可单指和笔旋转', async ({
    page,
    browserName,
  }) => {
    expect(browserName).toBe('chromium')
    const protocol = await page.context().newCDPSession(page)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.name))
    await protocol.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 })
    const viewport = (width: number, height: number, deviceScaleFactor: number) =>
      protocol.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor,
        mobile: true,
      })
    await viewport(390, 844, 3)
    await page.goto('/lab/3d')
    await ready(page)
    const canvas = page.locator('canvas')
    const label = page.locator('section p[role=status]')
    const ratio = () => canvas.evaluate((node: HTMLCanvasElement) => node.width / node.clientWidth)
    await expect(page.getByRole('button', { name: '选择模型' })).toBeEnabled()
    await expect.poll(ratio).toBeCloseTo(2, 1)
    await canvas.tap()
    await expect(label).toContainText('已选中折带模型')
    await page.getByRole('button', { name: '向右旋转' }).click()
    await viewport(844, 390, 1)
    await fits(page)
    await expect.poll(ratio).toBeCloseTo(1, 1)
    await expect(label).toContainText('已选中折带模型 · 水平 -9°')
    await canvas.scrollIntoViewIfNeeded()
    const bounds = (await canvas.boundingBox())!
    const x = bounds.x + bounds.width / 2,
      y = bounds.y + bounds.height / 2
    const touch = (
      type: 'touchStart' | 'touchMove' | 'touchCancel' | 'touchEnd',
      ...positions: number[]
    ) =>
      protocol.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: positions.map((n, id) => ({ id, x: x + n, y })),
      })
    await touch('touchStart', -40)
    await touch('touchStart', -40, 40)
    await touch('touchMove', -65, 65)
    await touch('touchCancel')
    await expect(label).not.toContainText('100%')
    await touch('touchStart', -35)
    await touch('touchMove', 20)
    await touch('touchEnd')
    await expect(label).not.toContainText('水平 -9°')
    const last = await label.innerText()
    const pen = (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', offset: number) =>
      protocol.send('Input.dispatchMouseEvent', {
        type,
        button: 'left',
        pointerType: 'pen',
        buttons: type === 'mouseReleased' ? 0 : 1,
        x: x + offset,
        y,
        clickCount: 1,
      })
    await pen('mousePressed', -20)
    await pen('mouseMoved', 15)
    await pen('mouseReleased', 15)
    await expect(label).not.toHaveText(last)
    expect(errors).toEqual([])
  })
})
