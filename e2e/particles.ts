import './particles-input'
import { registerFixture, distribution } from './particles-fixture'
import { expect, test, type Page } from '@playwright/test'
import { ready, report } from './common'

const article = '/docs/coordinates'
const particleCanvas = (page: Page) => page.locator('[data-particles] canvas')
const inspect = (page: Page) => page.getByRole('button', { name: '查看粒子' })
const home = (page: Page) => page.getByRole('link', { name: 'Vector Lab 首页' })
const panel = (page: Page) => page.getByRole('button', { name: /^外观/ })

// 资源测试固定返回首页的耗时，避免依赖外部 API 可用性。
async function fixedHealth(page: Page) {
  await page.route('**/api/health/ready', (route) =>
    route.fulfill({
      headers: { 'cache-control': 'no-store', 'x-request-id': 'particle-fixture' },
      json: { status: 'ok' },
    }),
  )
}

test('粒子局部故障不影响阅读和主题', async ({ page }) => {
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value(this: HTMLCanvasElement, key: string, ...args: unknown[]) {
        if (key === 'webgl2') return null
        return Reflect.apply(get, this, [key, ...args])
      },
    })
  })
  await fixedHealth(page)
  await page.goto(article)
  await ready(page)
  const retry = page.getByRole('button', { name: '重试粒子' })
  await expect(retry).toBeVisible()
  await expect(inspect(page)).toBeDisabled()
  await expect(particleCanvas(page)).toHaveCount(0)
  await panel(page).click()
  await expect(page.getByRole('radio', { name: '纸雪' })).toBeDisabled()
  await page.getByRole('radio', { name: '深色' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-reading] h1')).toBeVisible()
  await retry.click()
  await expect(retry).toBeVisible()
  await home(page).click()
  await expect(page.locator('h1')).toHaveText('服务运行正常')
})

test('粒子分包挂起与离开后迟到不占用全局加载', async ({ page }) => {
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  let requested = false
  await page.route('**/assets/particle-engine-*.js', async (route) => {
    requested = true
    await pending
    await route.continue()
  })
  try {
    await fixedHealth(page)
    await page.goto(article, { waitUntil: 'domcontentloaded' })
    await ready(page)
    await expect.poll(() => requested).toBe(true)
    await expect(inspect(page)).toBeDisabled()
    await expect(particleCanvas(page)).toHaveCount(0)
    await panel(page).click()
    await expect(page.getByRole('radio', { name: '纸雪' })).toBeDisabled()
    await page.keyboard.press('Escape')
    await home(page).click()
    await expect(page.locator('h1')).toHaveText('服务运行正常')
    const loaded = page.waitForResponse(/\/assets\/particle-engine-.*\.js/)
    release()
    await loaded
    await page.waitForTimeout(200)
    await expect(page.locator('canvas')).toHaveCount(0)
    await expect(page.locator('#global-loading')).toBeHidden()
  } finally {
    release()
  }
})

interface Sample {
  contexts: number
  textures: number
  buffers: number
  observers: number
  canvases: number
  draws: number
  particles: number
  pixels: number
  frames: number[]
  dpr: number
}
declare global {
  interface Window {
    particleSample: () => Sample
  }
}

// 只在浏览器测试夹具里记录。资源释放后不再强引用画布、监听器或 WebGL 对象。
function instrument() {
  let observers = 0,
    contexts = 0,
    draws = 0,
    particles = 0,
    pixels = 0
  let buffers = 0,
    textures = 0
  const canvases: WeakRef<HTMLCanvasElement>[] = []
  const seen = new WeakSet<HTMLCanvasElement>()
  const frames: number[] = []
  window.ResizeObserver = class extends ResizeObserver {
    private observing = false
    override observe(target: Element, options?: ResizeObserverOptions) {
      if (!this.observing) observers++
      this.observing = true
      super.observe(target, options)
    }
    override disconnect() {
      if (this.observing) observers--
      this.observing = false
      super.disconnect()
    }
  }
  const get = HTMLCanvasElement.prototype.getContext
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    value(this: HTMLCanvasElement, key: string, ...args: unknown[]) {
      const context = Reflect.apply(get, this, [key, ...args])
      if (!context || key !== 'webgl2' || seen.has(this)) return context
      seen.add(this)
      canvases.push(new WeakRef(this))
      contexts++
      const gl = context as WebGL2RenderingContext
      const activeBuffers = new Set<WebGLBuffer>()
      const activeTextures = new Set<WebGLTexture>()
      const makeBuffer = gl.createBuffer.bind(gl)
      const makeTexture = gl.createTexture.bind(gl)
      const deleteBuffer = gl.deleteBuffer.bind(gl)
      const deleteTexture = gl.deleteTexture.bind(gl)
      gl.createBuffer = () => {
        const buffer = makeBuffer()
        if (buffer) {
          buffers++
          activeBuffers.add(buffer)
        }
        return buffer
      }
      gl.createTexture = () => {
        const texture = makeTexture()
        if (texture) {
          textures++
          activeTextures.add(texture)
        }
        return texture
      }
      gl.deleteTexture = (texture) => {
        if (texture && activeTextures.delete(texture)) textures--
        deleteTexture(texture)
      }
      gl.deleteBuffer = (buffer) => {
        if (buffer && activeBuffers.delete(buffer)) buffers--
        deleteBuffer(buffer)
      }
      this.addEventListener(
        'webglcontextlost',
        () => {
          contexts--
          textures -= activeTextures.size
          buffers -= activeBuffers.size
          activeTextures.clear()
          activeBuffers.clear()
        },
        { once: true },
      )
      const original = gl.drawElements.bind(gl)
      gl.drawElements = (mode, count, type, offset) => {
        draws++
        frames.push(document.timeline.currentTime as number)
        particles = count / 6
        pixels = gl.drawingBufferWidth * gl.drawingBufferHeight
        original(mode, count, type, offset)
      }
      return context
    },
  })
  window.particleSample = () => ({
    canvases: canvases.filter((ref) => ref.deref()).length,
    contexts,
    textures,
    buffers,
    observers,
    draws,
    particles,
    pixels,
    frames: frames.splice(0),
    dpr: devicePixelRatio,
  })
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
]) {
  test('粒子静止绘制与二十轮卸载 ' + width, async ({ page, browser }) => {
    test.setTimeout(180000)
    await page.setViewportSize({ width, height })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.addInitScript(instrument)
    const protocol = await page.context().newCDPSession(page)
    await protocol.send('Performance.enable')
    const presented: number[] = []
    protocol.on('Tracing.dataCollected', ({ value }) => {
      for (const event of value)
        if (event.name === 'Display::FrameDisplayed' && typeof event.ts === 'number')
          presented.push(event.ts / 1000)
    })
    await fixedHealth(page)
    await page.goto(article)
    await ready(page)
    const origin = await page.evaluate(() => performance.timeOrigin)
    const sample = () => page.evaluate(() => window.particleSample())
    const canvas = particleCanvas(page)
    const pause = page.getByRole('button', { name: '暂停粒子' })
    const resume = page.getByRole('button', { name: '继续播放' })
    const samples = []
    let performanceSample
    const warmup = 3
    for (let round = 1 - warmup; round <= 20; round++) {
      if (round > 1 - warmup) await page.goBack()
      await expect(inspect(page)).toBeEnabled()
      await expect(canvas).toHaveCount(1)
      await expect(page.locator('#global-loading')).toBeHidden()
      if (round > 1 - warmup) await resume.press('Enter')
      await expect(pause).toBeEnabled()
      await inspect(page).press('Enter')
      await expect(page.getByRole('button', { name: '返回阅读' })).toBeEnabled()
      const trace = round === 1
      if (trace) {
        await page.waitForTimeout(450)
        await sample()
        await protocol.send('Tracing.start', {
          categories: '-*,disabled-by-default-display.framedisplayed',
        })
      }
      await page.mouse.move(width * 0.2, height * 0.4)
      await page.mouse.down()
      await page.mouse.move(width * 0.7, height * 0.55, { steps: trace ? 40 : 3 })
      await page.mouse.move(width * 0.2, height * 0.4, { steps: trace ? 40 : 3 })
      await page.mouse.up()
      if (trace) {
        const complete = new Promise<void>((resolve) =>
          protocol.once('Tracing.tracingComplete', () => resolve()),
        )
        await protocol.send('Tracing.end')
        await complete
        const { frames, particles, pixels, dpr } = await sample()
        expect(presented.length).toBeGreaterThan(2)
        expect(frames.length).toBeGreaterThan(2)
        performanceSample = {
          engine: browser.version(),
          width,
          height,
          particles,
          pixels,
          dpr,
          environment:
            'Chromium headless，模拟视口。呈现为合成器 Display::FrameDisplayed，非真机。',
          presentation: distribution(presented, 1000 / 60),
          submissions: distribution(frames, 1000 / 60),
        }
      }
      await panel(page).press('Enter')
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('ArrowLeft')
      await page.setViewportSize({ width: width - 20, height: height - 30 })
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await page.setViewportSize({ width, height })
      await pause.press('Enter')
      await expect(resume).toBeEnabled()
      await page.waitForTimeout(180)
      const paused = await sample()
      expect(paused.contexts).toBe(1)
      expect(paused.buffers).toBeGreaterThan(0)
      await page.mouse.move(width * 0.1, height * 0.2)
      await page.waitForTimeout(100)
      expect((await sample()).draws).toBe(paused.draws)
      await home(page).press('Enter')
      await expect(page.locator('h1')).toHaveText('服务运行正常')
      await expect(canvas).toHaveCount(0)
      await expect.poll(async () => (await sample()).contexts).toBe(0)
      await page.waitForTimeout(160)
      await protocol.send('HeapProfiler.collectGarbage')
      const { metrics } = await protocol.send('Performance.getMetrics')
      const { jsEventListeners } = await protocol.send('Memory.getDOMCounters')
      const end = await sample()
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin)
      expect(end).toMatchObject({ contexts: 0, textures: 0, buffers: 0, draws: paused.draws })
      if (round > 0)
        samples.push({
          ...end,
          round,
          jsEventListeners,
          heap: metrics.find((m) => m.name === 'JSHeapUsedSize')!.value,
        })
    }
    report('chromium-particles-' + width, { warmup, performanceSample, samples })
    for (const key of ['canvases', 'observers', 'jsEventListeners', 'heap'] as const) {
      const values = samples.map((s) => s[key])
      const mean = (items: number[]) => items.reduce((a, b) => a + b) / items.length
      expect(mean(values.slice(-5)) - mean(values.slice(0, 5)), key).toBeLessThanOrEqual(
        { canvases: 2, observers: 0, jsEventListeners: 8, heap: 1500000 }[key],
      )
    }
  })
}

const particleKey = 'vector-lab:web:docs:particles'
const gridKey = 'vector-lab:canvas:shared:grid'
async function watchPreferences(page: Page) {
  await page.addInitScript(
    ({ particleKey, gridKey }) => {
      const set = Storage.prototype.setItem
      const remove = Storage.prototype.removeItem
      const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie')!
      const grid = JSON.stringify({ version: 2, updatedAt: 1, data: { grid: false } })
      if (!localStorage.getItem(gridKey)) set.call(localStorage, gridKey, grid)
      const counts = { writes: 0, deletes: 0, cookies: 0, grid: 0 }
      Storage.prototype.setItem = function (key, value) {
        if (key === particleKey) counts.writes++
        if (key === gridKey) counts.grid++
        set.call(this, key, value)
      }
      Storage.prototype.removeItem = function (key) {
        if (key === particleKey) counts.deletes++
        if (key === gridKey) counts.grid++
        remove.call(this, key)
      }
      Object.defineProperty(Document.prototype, 'cookie', {
        ...descriptor,
        set(value: string) {
          if (value.startsWith('vector-lab-web-theme=')) counts.cookies++
          descriptor.set!.call(this, value)
        },
      })
      Object.defineProperty(window, 'particleCounts', { value: counts })
    },
    { particleKey, gridKey },
  )
}

const counts = (page: Page) => page.evaluate(() => Reflect.get(window, 'particleCounts'))
const option = (page: Page, name: string) => page.getByRole('radio', { name, exact: true })
const switchTo = async (page: Page, name: string) => {
  await panel(page).click()
  await option(page, name).click()
  await page.keyboard.press('Escape')
}

test('粒子静止绘制与双标签共用暂停、恢复默认，独立保存主题和网格', async ({ page, context }) => {
  const other = await context.newPage()
  for (const p of [page, other]) {
    await watchPreferences(p)
    await p.setViewportSize({ width: 390, height: 844 })
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await other.addInitScript(instrument)
  await page.goto(article)
  await ready(page)
  await expect(inspect(page)).toBeEnabled()
  await other.goto('/docs/viewport')
  await ready(other)
  await expect(inspect(other)).toBeEnabled()
  await switchTo(page, '纸雪')
  await switchTo(page, '纸雪')
  await expect(panel(other)).toHaveAccessibleName(/纸雪/)
  await page.getByRole('button', { name: '暂停粒子' }).click()
  await expect(other.getByRole('button', { name: '继续播放' })).toBeDisabled()
  await switchTo(page, '星尘')
  await expect(panel(other)).toHaveAccessibleName(/星尘/)
  expect(await counts(page)).toEqual({ writes: 3, deletes: 0, cookies: 0, grid: 0 })
  expect(await counts(other)).toEqual({ writes: 0, deletes: 0, cookies: 0, grid: 0 })
  await other.reload()
  await ready(other)
  await expect(inspect(other)).toBeEnabled()
  await expect(other.getByRole('button', { name: '继续播放' })).toBeDisabled()
  await switchTo(other, '深色')
  await expect(panel(page)).toHaveAccessibleName(/星尘.*深色/)
  await page.getByRole('button', { name: '继续播放' }).click()
  await expect(other.getByRole('button', { name: '暂停粒子' })).toBeDisabled()
  expect(await counts(page)).toEqual({ writes: 3, deletes: 1, cookies: 0, grid: 0 })
  expect(await counts(other)).toEqual({ writes: 0, deletes: 0, cookies: 1, grid: 0 })
  expect(await other.evaluate((key) => localStorage.getItem(key), particleKey)).toBeNull()
  await other.waitForTimeout(140)
  const draws = await other.evaluate(() => window.particleSample().draws)
  await other.mouse.move(5, 134)
  await other.mouse.move(190, 460, { steps: 10 })
  expect(await other.evaluate(() => window.particleSample().draws)).toBe(draws)

  await switchTo(other, '点阵')
  await expect(panel(page)).toHaveAccessibleName(/点阵.*深色/)
  await page.evaluate((key) => {
    window.dispatchEvent(
      new StorageEvent('storage', { key, storageArea: localStorage, newValue: null }),
    )
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    document.dispatchEvent(new Event('visibilitychange'))
  }, particleKey)
  await expect(panel(page)).toHaveAccessibleName(/点阵.*深色/)
  expect(await counts(page)).toEqual({ writes: 3, deletes: 1, cookies: 0, grid: 0 })
  await switchTo(other, '星尘')
  await expect(panel(page)).toHaveAccessibleName(/星尘.*深色/)
  expect(await counts(other)).toEqual({ writes: 1, deletes: 1, cookies: 1, grid: 0 })
  expect(await counts(page)).toEqual({ writes: 3, deletes: 1, cookies: 0, grid: 0 })
  expect(
    await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).data, gridKey),
  ).toEqual({ grid: false })
})

test('粒子静止绘制时保护并发冲突、未保存选择和过期高版本', async ({ page }) => {
  await watchPreferences(page)
  await page.goto(article)
  await ready(page)
  await expect(inspect(page)).toBeEnabled()
  // 同一页直接写入不会收到 storage 通知，复现其他窗口已保存、通知尚未送达的间隙。
  await page.evaluate((key) => {
    localStorage.setItem(
      key,
      JSON.stringify({ version: 1, updatedAt: 1, data: { mode: 'grid', paused: true } }),
    )
  }, particleKey)
  await switchTo(page, '纸雪')
  await expect(page.getByText(/本页修改尚未保存/)).toBeVisible()
  await page.evaluate((key) => {
    window.dispatchEvent(
      new StorageEvent('storage', { key, storageArea: localStorage, newValue: null }),
    )
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  }, particleKey)
  await expect(panel(page)).toHaveAccessibleName(/纸雪/)
  expect(await counts(page)).toEqual({ writes: 1, deletes: 0, cookies: 0, grid: 0 })
  await page.evaluate((key) => {
    localStorage.setItem(
      key,
      JSON.stringify({
        version: 2,
        updatedAt: 1,
        expiresAt: 2,
        data: { mode: 'grid', paused: true },
      }),
    )
  }, particleKey)
  await page.reload()
  await ready(page)
  await expect(inspect(page)).toBeEnabled()
  await switchTo(page, '纸雪')
  await switchTo(page, '星尘')
  expect(await counts(page)).toEqual({ writes: 0, deletes: 0, cookies: 0, grid: 0 })
  await expect(page.getByText(/较新版本/)).toBeVisible()
})

for (const fps of [60, 30]) {
  test.describe('帧预算 ' + fps, () => {
    test.use({
      hasTouch: fps === 30,
      viewport: { width: 768, height: 520 },
      reducedMotion: 'no-preference',
    })
    test('粒子静止绘制后回放连续两窗降档与四窗恢复', async ({ page }) => {
      await page.goto(article)
      await ready(page)
      await page.getByRole('button', { name: '暂停粒子' }).click()
      await page.waitForTimeout(200)
      expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(fps === 30)
      const samples = await page.evaluate(async (fps) => {
        const canvas = document.querySelector<HTMLCanvasElement>('[data-particles] canvas')!
        const gl = canvas.getContext('webgl2')!
        const B = 1000 / fps
        const now = performance.now.bind(performance)
        let t = now()
        const draw = gl.drawElements.bind(gl)
        const intervals: number[] = []
        const samples: { particles: number; pixels: number }[] = []
        function slow(n = 24) {
          for (let i = 0; i < 30; i++) intervals.push(1.25 * B + (i < n ? 0.02 : 0))
        }
        function stable(n = 27) {
          for (let i = 0; i < 30; i++) intervals.push(1.1 * B + (i < n ? 0 : 0.02))
        }
        slow(1)
        slow()
        stable()
        slow(23)
        slow()
        slow()
        for (let i = 0; i < 3; i++) stable()
        stable(26)
        for (let i = 0; i < 4; i++) stable()
        // 每次真实 drawElements 提交后才推进下一帧的 Motion 时钟。此处不测实际帧率。
        performance.now = () => t
        return new Promise<typeof samples>((resolve) => {
          gl.drawElements = (mode, count, type, offset) => {
            draw(mode, count, type, offset)
            const n = samples.length
            samples.push({
              particles: count / 6,
              pixels: gl.drawingBufferWidth * gl.drawingBufferHeight,
            })
            t += intervals[n] ?? B
            if (n === intervals.length + 1) {
              performance.now = now
              gl.drawElements = draw
              resolve(samples)
            }
          }
          document.querySelector<HTMLButtonElement>('button[aria-label="继续播放"]')!.click()
        })
      }, fps)
      const before = samples[0],
        lowered = samples[181]
      expect(
        samples
          .slice(0, 181)
          .every((v) => v.particles === before.particles && v.pixels === before.pixels),
      ).toBe(true)
      expect(lowered.particles).toBeLessThan(before.particles)
      expect(lowered.pixels).toBeLessThan(before.pixels)
      expect(
        samples
          .slice(181, 421)
          .every((v) => v.particles === lowered.particles && v.pixels === lowered.pixels),
      ).toBe(true)
      expect(samples[421]).toEqual(before)
      report('chromium-particles-budget-' + fps, {
        fps,
        initial: before,
        frame181: lowered,
        frame421: samples[421],
      })
    })
  })
}
registerFixture(instrument)
