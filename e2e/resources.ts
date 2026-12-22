import { test, expect } from '@playwright/test'
import { ready, report } from './common'

declare global {
  interface Window {
    sampleScene: () => {
      frames: number[]
      contexts: number
      observers: number
      textures: number
      canvases: number
    }
  }
}

// Instrument the dedicated test browser only. Avoid retaining discarded scenes.
function observeScene() {
  const frames = new Set<number>()
  const canvases: WeakRef<HTMLCanvasElement>[] = []
  const seen = new WeakSet<HTMLCanvasElement>()
  const active = new Set<number>()
  const textures = new Set<number>()
  const observations = new Set<number>()
  let counter = 0
  class Observer extends ResizeObserver {
    index = ++counter
    override observe(target: Element, options?: ResizeObserverOptions) {
      observations.add(this.index)
      super.observe(target, options)
    }
    override disconnect() {
      observations.delete(this.index)
      super.disconnect()
    }
  }
  window.ResizeObserver = Observer
  const get = HTMLCanvasElement.prototype.getContext
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    value: function (this: HTMLCanvasElement, kind: string, ...args: unknown[]) {
      const ctx = Reflect.apply(get, this, [kind, ...args])
      if (ctx && !seen.has(this)) {
        seen.add(this)
        canvases.push(new WeakRef(this))
        if (kind === 'webgl2') {
          const id = ++counter
          active.add(id)
          this.addEventListener('webglcontextlost', () => active.delete(id), { once: true })
          const resource = new WeakMap<WebGLTexture, number>()
          const gl = ctx as WebGL2RenderingContext
          const create = gl.createTexture.bind(gl),
            remove = gl.deleteTexture.bind(gl)
          gl.createTexture = () => {
            const texture = create()
            if (texture) {
              const item = ++counter
              resource.set(texture, item)
              textures.add(item)
            }
            return texture
          }
          gl.deleteTexture = (texture) => {
            if (texture) textures.delete(resource.get(texture) ?? 0)
            remove(texture)
          }
          this.addEventListener(
            'webglcontextlost',
            () => {
              if (!this.isConnected && active.size === 0) textures.clear()
            },
            { once: true },
          )
        }
        for (const key of kind === '2d' ? ['clearRect'] : ['drawArrays', 'drawElements']) {
          const original = Reflect.get(ctx, key)
          if (typeof original !== 'function') continue
          Reflect.set(ctx, key, (...params: unknown[]) => {
            if (this.isConnected) frames.add(document.timeline.currentTime as number)
            return Reflect.apply(original, ctx, params)
          })
        }
      }
      return ctx
    },
  })
  window.sampleScene = () => ({
    frames: [...frames],
    contexts: active.size,
    textures: textures.size,
    observers: observations.size,
    canvases: canvases.filter((c) => c.deref()).length,
  })
}

for (const view of ['2d', '3d']) {
  test('静止绘制和二十轮卸载 ' + view, async ({ page, browserName }) => {
    test.setTimeout(180000)
    const protocol = await page.context().newCDPSession(page)
    await protocol.send('Performance.enable')
    await page.addInitScript(observeScene)
    await page.goto('/lab/' + view)
    await ready(page)
    const choose = page.getByRole('button', { name: view === '2d' ? '选择图形' : '选择模型' })
    await expect(choose).toBeEnabled()
    const surface = page.locator('canvas').last()
    await surface.scrollIntoViewIfNeeded()
    await expect
      .poll(() => page.evaluate(() => window.sampleScene().frames.length))
      .toBeGreaterThan(0)
    await page.waitForTimeout(350)
    const box = (await surface.boundingBox())!
    await page.mouse.move(box.x + box.width / 2 - 45, box.y + box.height / 2)
    const start = await page.evaluate(() => performance.now())
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 95, box.y + box.height / 2 + 60, { steps: 36 })
    await page.mouse.up()
    await page.waitForTimeout(300)
    const frames = await page.evaluate(
      (start) => window.sampleScene().frames.filter((f) => f > start),
      start,
    )
    expect(frames.length).toBeGreaterThan(2)
    const intervals = frames.slice(1).map((v, i) => v - frames[i])
    const fps = ((frames.length - 1) * 1000) / (frames.at(-1)! - frames[0])
    await page.waitForTimeout(400)
    expect(
      await page.evaluate(
        (start) => window.sampleScene().frames.filter((f) => f > start).length,
        start,
      ),
    ).toEqual(frames.length)
    const samples = []
    // Warm up the route cache, JS optimizer and WebGL before the measured cycles.
    const warmup = 10
    for (let round = 1 - warmup; round <= 20; round++) {
      if (round > 1 - warmup) {
        await page.goBack()
        await expect(choose).toBeEnabled()
        await expect(page.locator('#global-loading')).toBeHidden()
      }
      await choose.click()
      await page.getByRole('button', { name: '放大' }).click()
      await expect(page.getByText(/120%/)).toBeVisible()
      await page.getByRole('link', { name: '首页', exact: true }).click()
      await expect(page.locator('h1')).toHaveText('服务运行正常')
      await expect(page.locator('canvas')).toHaveCount(0)
      // R3F schedules root cleanup after unmount. Sample each cycle at the same point.
      await page.waitForTimeout(view === '3d' ? 750 : 170)
      await protocol.send('HeapProfiler.collectGarbage')
      const { metrics } = await protocol.send('Performance.getMetrics')
      const counters = await protocol.send('Memory.getDOMCounters')
      const { contexts, observers, textures, canvases } = await page.evaluate(() =>
        window.sampleScene(),
      )
      if (round < 0) continue
      samples.push({
        round,
        contexts,
        observers,
        textures,
        canvases,
        listeners: counters.jsEventListeners,
        heap: metrics.find((m) => m.name === 'JSHeapUsedSize')!.value,
      })
    }
    report(browserName + '-' + view, {
      samples,
      warmup,
      fps,
      intervals,
      view,
      measurement: 'draw ticks, not presentation timestamps',
    })
    for (const sample of samples) {
      expect(sample.contexts).toBe(0)
      expect(sample.observers).toBe(0)
    }
    for (const key of ['canvases', 'listeners', 'heap', 'textures'] as const) {
      const values = samples.slice(1).map((s) => s[key])
      const slope =
        (values.slice(-5).reduce((a, b) => a + b) - values.slice(0, 5).reduce((a, b) => a + b)) / 5
      expect(slope, '卸载前后均值增量 ' + key).toBeLessThanOrEqual(
        { canvases: 3, listeners: 8, heap: 1500000, textures: 0 }[key],
      )
    }
  })
}
