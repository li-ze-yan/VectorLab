import { expect, test } from '@playwright/test'
import { accessible, ready, fits } from './common'

declare global {
  interface Window {
    vectorLoading: { begin: () => number; finish: (id: number) => void; id: number }
    observedLoadingMarks: string[]
  }
}

test('加载层覆盖已有、新开和重新打开的原生模态，保留焦点与中断', async ({ page }) => {
  await page.goto('/')
  await ready(page)
  await page.evaluate(() => {
    const trigger = document.querySelector('main button') as HTMLButtonElement
    trigger.focus()
    for (const id of ['first', 'second']) {
      const dialog = document.createElement('dialog')
      dialog.id = id
      const button = document.createElement('button')
      button.textContent = '确认'
      button.addEventListener('click', () => (dialog.dataset.activated = 'true'))
      dialog.append(button)
      document.body.append(dialog)
    }
    document.querySelector('dialog')!.showModal()
    window.vectorLoading!.begin()
  })
  const overlay = page.locator('#global-loading')
  await expect(overlay).toBeVisible()
  await fits(page)
  const first = page.locator('#first button')
  const second = page.locator('#second button')
  const checkFocus = async (id: string) => {
    const modal = page.locator('#' + id)
    await expect(modal.locator('[data-loading-status][role=status]')).toHaveText('正在加载…')
    await expect(page.locator('[data-loading-status]')).toHaveCount(1)
    await expect
      .poll(async () => {
        const a = await modal.locator('button').boundingBox()
        const b = await overlay.locator('span').boundingBox()
        return !!(
          a &&
          b &&
          (a.y + a.height <= b.y ||
            b.y + b.height <= a.y ||
            a.x + a.width <= b.x ||
            b.x + b.width <= a.x)
        )
      })
      .toBe(true)
  }
  await expect(first).toBeFocused()
  await checkFocus('first')
  for (let i = 0; i < 2; i++) {
    await page.locator('#second').evaluate((dialog) => (dialog as HTMLDialogElement).showModal())
    await expect(second).toBeFocused()
    await checkFocus('second')
    expect(await overlay.evaluate((el) => el.matches(':popover-open'))).toBe(true)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Space')
    await second.evaluate((button) => (button as HTMLButtonElement).click())
    await expect(page.locator('#second')).not.toHaveAttribute('data-activated', 'true')
    await page.keyboard.press('Escape')
    await expect(first).toBeFocused()
    await checkFocus('first')
  }
  await page.evaluate(() => window.vectorLoading!.finish(window.vectorLoading!.id))
  await expect(overlay).toBeHidden()
  await expect(page.locator('[data-loading-status]')).toHaveCount(0)
  await expect(first).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.locator('main button')).toBeFocused()
})

test('模拟软键盘收缩和视口平移，加载提示避开输入焦点并跟随可视区域', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await ready(page)
  await page.evaluate(() => {
    const dialog = document.createElement('dialog')
    const input = document.createElement('input')
    input.setAttribute('aria-label', '输入测试')
    dialog.append(input)
    document.body.append(dialog)
    dialog.showModal()
    window.vectorLoading.begin()
  })
  const overlay = page.locator('#global-loading')
  await expect(overlay).toBeVisible()
  const field = page.getByRole('textbox', { name: '输入测试' })
  for (const [top, left, height, width, type] of [
    [300, 60, 244, 270, 'resize'],
    [180, 0, 244, 270, 'scroll'],
    [384, 120, 244, 270, 'scroll'],
    [0, 0, 844, 390, 'resize'],
  ] as const) {
    await page.evaluate(
      ({ top, left, height, width, type }) => {
        const viewport = window.visualViewport!
        for (const [name, value] of Object.entries({
          offsetTop: top,
          offsetLeft: left,
          width,
          height,
        }))
          Object.defineProperty(viewport, name, { configurable: true, value })
        viewport.dispatchEvent(new Event(type))
      },
      { top, left, height, width, type },
    )
    await expect(field).toBeFocused()
    const focus = (await field.boundingBox())!
    const badge = (await overlay.locator('span').boundingBox())!
    expect(badge.x).toBeGreaterThanOrEqual(left)
    expect(badge.x + badge.width).toBeLessThanOrEqual(left + width)
    expect(badge.y).toBeGreaterThanOrEqual(top)
    expect(badge.y + badge.height).toBeLessThanOrEqual(top + height)
    expect(badge.y + badge.height <= focus.y - 6 || badge.y >= focus.y + focus.height + 6).toBe(
      true,
    )
  }
  await page.evaluate(() => window.vectorLoading.finish(window.vectorLoading.id))
  await expect(overlay).toBeHidden()
  await expect(field).toBeFocused()
})

test('加载中和异常提示均提供可读状态和可达的恢复入口', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 320 })
  await page.goto('/')
  await ready(page)
  const id = await page.evaluate(() => window.vectorLoading.begin())
  const overlay = page.locator('#global-loading')
  const shade = overlay.locator('[data-loading-shade]')
  const badge = overlay.locator('span')
  await expect(overlay).toBeVisible()
  await expect(overlay).toMatchAriaSnapshot(`- status: 正在加载…`)
  await expect(shade).toHaveAttribute('aria-hidden', 'true')
  await expect(shade).toHaveCSS('opacity', '1')
  await expect(badge).toBeVisible()
  const ink = await page.locator('html').evaluate((el) => getComputedStyle(el).color)
  const canvas = await page.locator('html').evaluate((el) => getComputedStyle(el).backgroundColor)
  await expect(badge).toHaveCSS('background-color', ink)
  await expect(badge).toHaveCSS('color', canvas)
  await accessible(page)
  await page.evaluate((id) => window.vectorLoading.finish(id), id)
  await expect(overlay).toBeHidden()
  await expect(shade).toHaveCSS('opacity', '0')
  await page.evaluate(() =>
    window.dispatchEvent(new ErrorEvent('error', { error: new Error('fixture') })),
  )
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCSS('background-color', ink)
  await expect(page.getByRole('alert')).toHaveCSS('color', canvas)
  await expect(page.getByRole('alert').getByRole('link', { name: '重新加载首页' })).toBeVisible()
  await accessible(page)
})

test('遮罩期间接管抛错仍可恢复，保留可读的 SSR 首屏', async ({ page }) => {
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/assets/index-*.js', async (route) => {
    await pending
    await route.fulfill({
      contentType: 'application/javascript',
      body: 'throw new Error("test startup failure")',
    })
  })
  await page.goto('/', { waitUntil: 'commit' })
  try {
    await expect(page.locator('#global-loading')).toBeVisible()
  } finally {
    release()
  }
  await expect(page.locator('#startup-failure')).toBeVisible()
  await expect(page.locator('#global-loading')).toBeHidden()
  await expect(page.locator('h1')).toHaveText('服务运行正常')
  await expect(page.locator('#startup-failure a')).toHaveAttribute('href', '/')
})

test('遮罩启动期限独立于主脚本，迟到接管不重开旧任务', async ({ page }) => {
  await page.clock.install()
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/assets/index-*.js', async (route) => {
    await pending
    await route.continue()
  })
  await page.goto('/', { waitUntil: 'commit' })
  try {
    await expect(page.locator('#global-loading')).toBeVisible()
    // Playwright's virtual clock does not persist performance marks.
    await page.evaluate(() => {
      window.observedLoadingMarks = []
      const original = performance.mark.bind(performance)
      performance.mark = (name, options) => {
        window.observedLoadingMarks.push(name)
        return original(name, options)
      }
    })
    await page.clock.fastForward(12001)
    await expect(page.locator('#startup-failure')).toBeVisible()
    await expect(page.locator('#global-loading')).toBeHidden()
  } finally {
    release()
  }
  await page.waitForLoadState('load')
  await page.waitForFunction(() => window.observedLoadingMarks.includes('vector:first-frame'))
  const marks = await page.evaluate(() => window.observedLoadingMarks)
  expect(marks).not.toContain('vector:shown')
  expect(marks.filter((m) => m === 'vector:complete')).toHaveLength(1)
  expect(marks).not.toContain('vector:hydrated')
  await expect(page.locator('#global-loading')).toBeHidden()
})
