import { expect, test, type CDPSession } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { ready, report } from './common'

export function distribution(times: number[], budget: number) {
  const intervals = times.slice(1).map((value, index) => value - times[index])
  let stalls = 0,
    consecutive = 0
  for (const interval of intervals) {
    consecutive = interval > budget * 1.25 ? consecutive + 1 : 0
    stalls = Math.max(stalls, consecutive)
  }
  return { intervals, stalls, fps: (intervals.length * 1000) / (times.at(-1)! - times[0]) }
}

// 在内存中只统计 BindGroup 实例字段。快照含页面内容，不写入报告或文件。
async function bindings(session: CDPSession) {
  let data = ''
  const collect = (event: { chunk: string }) => {
    data += event.chunk
  }
  session.on('HeapProfiler.addHeapSnapshotChunk', collect)
  try {
    await session.send('HeapProfiler.takeHeapSnapshot')
  } finally {
    session.off('HeapProfiler.addHeapSnapshotChunk', collect)
  }
  const {
    snapshot: { meta },
    edges,
    strings,
  } = JSON.parse(data)
  const field = strings.indexOf('_keyedIds')
  const property = meta.edge_types[0].indexOf('property')
  expect(field).toBeGreaterThan(0)
  let count = 0
  for (let i = 0; i < edges.length; i += meta.edge_fields.length)
    if (edges[i] === property && edges[i + 1] === field) count++
  return count
}

// 用构建清单中的真实同源入口，在已接管、没有活动图形的宿主页独立挂载。
// 固定长文、内存偏好和主题信号均在浏览器夹具内创建，不给生产增加调试出口。
export function registerFixture(instrument: () => void) {
  for (const width of [1440, 390]) {
    test('粒子独立夹具静止绘制与绑定组回收 ' + width, async ({ page }) => {
      test.setTimeout(120000)
      const { entry } = JSON.parse(
        readFileSync('apps/web/dist/client/.vite/docs-particles.json', 'utf8'),
      )
      expect(entry).toMatch(/^assets\/particle-engine-[\w-]+\.js$/)
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 })
      await page.addInitScript(instrument)
      await page.goto('/particle-fixture')
      await ready(page)
      await page.route('**/fixture-particles.mjs', (route) =>
        route.fulfill({
          contentType: 'text/javascript',
          body:
            'import {mountParticles} from "/' + entry + '"; window.mountFixture = mountParticles',
        }),
      )
      await page.addScriptTag({ type: 'module', url: '/fixture-particles.mjs' })
      await page.evaluate(() => {
        const host = document.createElement('div')
        host.className = 'pointer-events-none fixed inset-0'
        const article = document.createElement('article')
        article.dataset.reading = ''
        article.className = 'mx-auto max-w-3xl'
        article.textContent = '固定阅读夹具。浏览器窗口中的每个点都有自己的坐标。'.repeat(300)
        document.body.append(host, article)
        const next = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        const mount = Reflect.get(window, 'mountFixture')
        const settings = {
          width: innerWidth,
          height: innerHeight,
          dpr: devicePixelRatio,
          mode: 'stardust',
          paused: false,
          visible: true,
          reduced: false,
          expanded: true,
        }
        async function cycle(trace: boolean) {
          const controller = new AbortController()
          let theme = 0
          let notify: (() => void) | undefined
          let started = false
          let failed = false
          const app = await mount(
            host,
            {
              get: () => theme,
              on(_: string, handler: () => void) {
                notify = handler
                return () => {
                  notify = undefined
                }
              },
            },
            controller.signal,
            () => {
              started = true
            },
            () => {
              failed = true
            },
          )
          try {
            app.update(settings)
            await next()
            if (trace) {
              for (let frame = 0; frame < 30; frame++) await next()
              window.particleSample()
              await Reflect.get(window, 'traceStart')()
              for (let frame = 0; frame < 90; frame++) {
                document.body.dispatchEvent(
                  new PointerEvent('pointermove', {
                    bubbles: true,
                    pointerId: 1,
                    isPrimary: true,
                    clientX: innerWidth * (0.5 + 0.38 * Math.sin(frame / 10)),
                    clientY: innerHeight * (0.5 + 0.2 * Math.cos(frame / 10)),
                  }),
                )
                await next()
              }
              await Reflect.get(window, 'traceEnd')(window.particleSample())
            }
            for (const [i, mode] of ['grid', 'paper', 'stardust'].entries()) {
              theme = 1 - theme
              notify?.()
              app.update({ ...settings, mode, width: innerWidth - i * 10 })
              const event = {
                bubbles: true,
                pointerId: 1,
                button: 0,
                buttons: 1,
                isPrimary: true,
                clientX: innerWidth * (i === 1 ? 0.8 : 0.2),
                clientY: innerHeight * 0.4,
              }
              document.body.dispatchEvent(
                new PointerEvent(i ? 'pointermove' : 'pointerdown', event),
              )
              await next()
            }
            document.body.dispatchEvent(
              new PointerEvent('pointerup', { bubbles: true, pointerId: 1, isPrimary: true }),
            )
            app.update({ ...settings, paused: true, expanded: false })
            await next()
            const paused = window.particleSample()
            await next()
            if (
              !started ||
              failed ||
              paused.contexts !== 1 ||
              paused.draws !== window.particleSample().draws
            )
              throw new Error('独立场景初始化或停绘异常')
          } finally {
            controller.abort()
          }
          await next()
          return notify === undefined && host.childElementCount === 0
        }
        Object.defineProperty(window, 'particleCycle', { value: cycle })
      })
      const session = await page.context().newCDPSession(page)
      await session.send('Performance.enable')
      const presented: number[] = []
      session.on('Tracing.dataCollected', ({ value }) => {
        for (const event of value)
          if (event.name === 'Display::FrameDisplayed' && typeof event.ts === 'number')
            presented.push(event.ts / 1000)
      })
      let interaction: unknown
      await page.exposeFunction('traceStart', () =>
        session.send('Tracing.start', {
          categories: '-*,disabled-by-default-display.framedisplayed',
        }),
      )
      await page.exposeFunction(
        'traceEnd',
        async ({ frames, dpr, particles, pixels }: ReturnType<Window['particleSample']>) => {
          const complete = new Promise<void>((resolve) =>
            session.once('Tracing.tracingComplete', () => resolve()),
          )
          await session.send('Tracing.end')
          await complete
          expect(presented.length).toBeGreaterThan(2)
          expect(frames.length).toBeGreaterThan(2)
          interaction = {
            dpr,
            particles,
            pixels,
            width,
            height: width === 1440 ? 900 : 844,
            engine: page.context().browser()?.version(),
            presentation: distribution(presented, 1000 / 60),
            submissions: distribution(frames, 1000 / 60),
          }
        },
      )
      const warmup = 10
      const samples = []
      let before = 0
      for (let round = 1 - warmup; round <= 20; round++) {
        expect(
          await page.evaluate((trace) => Reflect.get(window, 'particleCycle')(trace), round === 1),
        ).toBe(true)
        if (round < 0) continue
        await expect.poll(() => page.evaluate(() => window.particleSample().contexts)).toBe(0)
        await session.send('HeapProfiler.collectGarbage')
        if (round === 0) before = await bindings(session)
        const counters = await session.send('Memory.getDOMCounters')
        const { metrics } = await session.send('Performance.getMetrics')
        const sample = await page.evaluate(() => window.particleSample())
        expect(sample).toMatchObject({
          contexts: 0,
          canvases: 0,
          textures: 0,
          buffers: 0,
          observers: 0,
        })
        samples.push({
          round,
          ...sample,
          listeners: counters.jsEventListeners,
          heap: metrics.find((m) => m.name === 'JSHeapUsedSize')!.value,
        })
      }
      const after = await bindings(session)
      report('chromium-particles-isolated-' + width, {
        warmup,
        before,
        after,
        samples,
        interaction,
      })
      expect(after).toBeLessThanOrEqual(before)
      expect(samples.at(-1)!.listeners).toBeLessThanOrEqual(samples[0].listeners)
    })
  }
}
