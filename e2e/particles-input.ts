import { expect, test, type Page } from '@playwright/test'
import { ready } from './common'

// 从实际 WebGL 程序读取命中、力度、衰减与单次反馈，避免只检查 React 按钮状态。
function uniform(page: Page, name: string) {
  return page.locator('[data-particles] canvas').evaluate((element, name) => {
    const gl = (element as HTMLCanvasElement).getContext('webgl2')!
    const program = gl.getParameter(gl.CURRENT_PROGRAM)
    return Array.from<number>(gl.getUniform(program, gl.getUniformLocation(program, name)!))
  }, name)
}
const pressure = async (page: Page) => (await uniform(page, 'uTouch'))[3]
const pulse = async (page: Page) => (await uniform(page, 'uPulse'))[2]

test.describe('粒子输入', () => {
  test.use({
    viewport: { width: 768, height: 600 },
    hasTouch: true,
    reducedMotion: 'no-preference',
  })

  test('降档后反向拖动、取消、轻触和键盘，静止绘制期间不干扰正文原生操作', async ({ page }) => {
    test.setTimeout(60000)
    await page.goto('/docs/coordinates')
    await ready(page)
    const pause = page.getByRole('button', { name: '暂停粒子' })
    const view = page.getByRole('button', { name: '查看粒子' })
    const panel = page.getByRole('button', { name: /^外观/ })
    await pause.click()
    await page.waitForTimeout(160)
    const pixels = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('[data-particles] canvas')!
      const initial = canvas.width * canvas.height
      const gl = canvas.getContext('webgl2')!
      const draw = gl.drawElements.bind(gl)
      let time = performance.now()
      const budget = 1000 / (matchMedia('(pointer: coarse)').matches ? 30 : 60)
      // 先降一级，再持续给出中性窗口，以相同的绘制分辨率检查全部命中。
      performance.now = () => time
      gl.drawElements = (...args) => {
        draw(...args)
        time += budget * (canvas.width * canvas.height === initial ? 1.4 : 1.16)
      }
      document.querySelector<HTMLButtonElement>('[aria-label="继续播放"]')!.click()
      return initial
    })
    const area = () =>
      page
        .locator('[data-particles] canvas')
        .evaluate((el) => (el as HTMLCanvasElement).width * (el as HTMLCanvasElement).height)
    await expect.poll(area, { timeout: 15000 }).toBeLessThan(pixels)
    const lower = await area()
    await view.press('Enter')
    await page.mouse.move(126, 202)
    await page.mouse.down()
    await expect.poll(() => pressure(page)).toBeGreaterThan(0.5)
    await page.mouse.move(580, 202, { steps: 3 })
    await expect.poll(async () => (await uniform(page, 'uTouch'))[0]).toBeGreaterThan(0.7)
    await page.mouse.move(126, 202, { steps: 3 })
    await expect.poll(async () => (await uniform(page, 'uTouch'))[0]).toBeLessThan(0.2)
    await page.mouse.up()
    await expect.poll(() => pulse(page)).toBeGreaterThan(0)
    const [x, y, time] = await uniform(page, 'uPulse')
    expect(x).toBeCloseTo(126 / 768, 4)
    expect(y).toBeCloseTo(1 - 202 / 600, 4)
    await expect.poll(() => pressure(page)).toBeLessThan(0.02)
    for (const event of ['pointercancel', 'lostpointercapture', 'blur']) {
      await page.mouse.down()
      await expect.poll(() => pressure(page)).toBeGreaterThan(0.6)
      await page.evaluate((type) => {
        if (type === 'blur') window.dispatchEvent(new Event(type))
        else document.dispatchEvent(new PointerEvent(type, { pointerId: 1, isPrimary: true }))
      }, event)
      await expect.poll(() => pressure(page)).toBeLessThan(0.02)
      await page.mouse.up()
      expect(await pulse(page)).toBe(time)
    }
    await page.touchscreen.tap(375, 175)
    await expect.poll(() => pulse(page)).toBeGreaterThan(time)
    const touched = await pulse(page)
    await page.getByRole('button', { name: '扰动粒子' }).press('Enter')
    await expect.poll(() => pulse(page)).toBeGreaterThan(touched)
    await page.keyboard.press('Escape')
    const native = await pulse(page)
    await panel.click()
    await page.getByRole('radio', { name: '点阵' }).click()
    await page.keyboard.press('Escape')
    await expect(panel).toHaveAccessibleName(/点阵/)
    const paragraph = page.locator('article p').first()
    const rect = (await paragraph.boundingBox())!
    await page.mouse.move(rect.x + 3, rect.y + 12)
    await page.mouse.down()
    await page.mouse.move(rect.x + 128, rect.y + 12, { steps: 6 })
    await page.mouse.up()
    expect(
      await page.evaluate(() => window.getSelection()?.toString().trim().length),
    ).toBeGreaterThan(0)
    await paragraph.evaluate((node) => {
      const slider = document.createElement('input')
      slider.type = 'range'
      slider.value = '0'
      node.before(slider)
    })
    const slider = page.getByRole('slider')
    const box = (await slider.boundingBox())!
    await page.mouse.move(box.x + 7, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.75, box.y + box.height / 2, { steps: 4 })
    await page.mouse.up()
    expect(Number(await slider.inputValue())).toBeGreaterThan(50)
    await expect(slider).toBeFocused()
    await page.mouse.wheel(0, 300)
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(100)
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (value: string) => Reflect.set(window, 'particleCopy', value),
        },
      })
    })
    const source = page.locator('figure[data-block=source-block]').first()
    await source.locator('button').tap()
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, 'particleCopy')))
      .toBe(await source.locator('pre code').textContent())
    expect(await pulse(page)).toBe(native)
    expect(await area()).toBe(lower)
    await pause.click()
    await expect(page.getByRole('button', { name: '继续播放' })).toBeEnabled()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.getByRole('button', { name: '继续播放' })).toBeDisabled()
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect(page.getByRole('button', { name: '继续播放' })).toBeEnabled()
    expect(await pressure(page)).toBe(0)
    await page.getByRole('button', { name: '继续播放' }).press('Enter')
    const protocol = await page.context().newCDPSession(page)
    for (const dx of [60, 80, 100, 120, 155, 185]) {
      await protocol.send('Input.dispatchTouchEvent', {
        type: dx === 60 ? 'touchStart' : 'touchMove',
        touchPoints: [
          { x: 384 - dx, y: 254, id: 0 },
          { x: 384 + dx, y: 254, id: 1 },
        ],
      })
    }
    await protocol.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect.poll(() => page.evaluate(() => visualViewport!.scale)).toBeGreaterThan(1)
    expect(await pulse(page)).toBe(0)
  })
})
