import { test, expect, type Page } from '@playwright/test'
import { ready, report } from './common'

type RGB = number[]
function luminance(color: RGB) {
  const [r, g, b] = color.map((value) => {
    const channel = value / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
function contrast(foreground: RGB, background: RGB) {
  const a = luminance(foreground),
    b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}
const over = (a: RGB, b: RGB, alpha: number) => a.map((c, i) => c * alpha + b[i] * (1 - alpha))

type Sample = {
  time: number
  progress: number
  opacity: number
  shade: number
  front: RGB
  back: RGB
  canvas: RGB
  focus: string
  visible: boolean
}
async function record(page: Page) {
  await page.evaluate(() => {
    const samples: Sample[] = []
    const node = document.querySelector<HTMLElement>('#global-loading')!
    const badge = node.querySelector('span')!
    const shade = node.querySelector('[data-loading-shade]')!
    const rgb = (text: string) => text.match(/[\d.]+/g)!.map(Number)
    let frame = 0
    function sample() {
      const root = getComputedStyle(document.documentElement)
      const style = getComputedStyle(badge)
      if (!node.hidden && style.visibility === 'visible') {
        const focus = document.activeElement
        const rect = focus?.getBoundingClientRect()
        samples.push({
          time: performance.now(),
          progress: Number(root.getPropertyValue('--theme-progress')),
          opacity:
            Number(style.opacity) *
            Number(getComputedStyle(node).opacity) *
            Number(getComputedStyle(badge.parentElement!).opacity),
          shade: Number(getComputedStyle(shade).opacity),
          front: rgb(style.color),
          back: rgb(style.backgroundColor),
          canvas: rgb(root.backgroundColor),
          focus: focus?.tagName ?? '',
          visible: !!rect && rect.bottom > 0 && rect.top < innerHeight && focus!.checkVisibility(),
        })
      }
      frame = requestAnimationFrame(sample)
    }
    sample()
    Reflect.set(window, 'finishFrames', () => {
      cancelAnimationFrame(frame)
      if (!node.isConnected) throw new Error('加载节点被替换')
      return {
        samples,
        marks: performance
          .getEntriesByType('mark')
          .filter((e) => e.name.startsWith('vector:'))
          .map((e) => [e.name, e.startTime] as const),
      }
    })
  })
}
function gate() {
  let resolve!: () => void
  const promise = new Promise<void>((release) => {
    resolve = release
  })
  return { promise, resolve }
}
const change = (peer: Page, dark: boolean) =>
  peer
    .getByRole('radio', { name: dark ? '深色' : '浅色' })
    .evaluate((node: HTMLElement) => node.click())
const waitShade = (page: Page, phase: 'enter' | 'exit' | 'full') =>
  page.waitForFunction(
    (phase) => {
      const shade = document.querySelector<HTMLElement>('[data-loading-shade]')!
      const value = Number(shade.style.opacity)
      return (
        !shade.parentElement!.hidden &&
        (phase === 'full' ? value === 1 : phase === 'enter' ? value > 0 : value < 0.99 && value > 0)
      )
    },
    phase,
    { timeout: 4500 },
  )

for (const dark of [true, false]) {
  test(
    'P1 真实路由与跨标签主题逐帧交叠 ' + (dark ? '浅至深' : '深至浅'),
    async ({ page, context, browserName }) => {
      test.skip(browserName !== 'chromium', '同一渲染时钟下记录双向逐帧轨迹')
      const peer = await context.newPage()
      await peer.goto('/')
      await ready(peer)
      await peer.getByRole('button', { name: /^外观/ }).click()
      await change(peer, !dark)
      await page.bringToFront()
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await page.goto('/')
      await ready(page)
      await page.getByRole('link', { name: '文档', exact: true }).click()
      const article = page.locator('main a[href="/docs/viewport"]')
      await expect(article).toBeVisible()
      await expect(page.getByRole('button', { name: '查看粒子' })).toBeEnabled()
      await expect(page.locator('#global-loading')).toBeHidden()
      const chunk = gate()
      const probe = gate()
      await page.route('**/assets/02-viewport-*.js', async (route) => {
        await chunk.promise
        await route.continue()
      })
      await page.route('**/api/health/ready', async (route) => {
        await probe.promise
        await route.continue()
      })
      try {
        await record(page)
        await article.click()
        await waitShade(page, 'enter')
        await change(peer, dark)
        await waitShade(page, 'full')
        await change(peer, !dark)
        await page.waitForFunction(
          (target) =>
            Number(
              getComputedStyle(document.documentElement).getPropertyValue('--theme-progress'),
            ) === target,
          dark ? 0 : 1,
        )
        chunk.resolve()
        await expect(page.locator('[data-article] h1')).toBeVisible()
        await waitShade(page, 'exit')
        await change(peer, dark)
        await page.waitForFunction(
          () =>
            Number(document.documentElement.style.getPropertyValue('--theme-progress')) > 0 &&
            Number(document.documentElement.style.getPropertyValue('--theme-progress')) < 1,
        )
        await page.evaluate(() => history.go(-2))
        await waitShade(page, 'full')
        await page.emulateMedia({ reducedMotion: 'reduce' })
        probe.resolve()
        await expect(page.locator('h1')).toHaveText('服务运行正常')
        await expect(page.locator('#global-loading')).toBeHidden()
        const { samples, marks }: { samples: Sample[]; marks: [string, number][] } =
          await page.evaluate(() => Reflect.get(window, 'finishFrames')())
        const frames = samples.map((sample, index) => {
          const delta = sample.shade - (samples[index - 1]?.shade ?? 0)
          const ratio = (alpha: number) =>
            contrast(
              over(sample.front, sample.canvas, alpha),
              over(sample.back, sample.canvas, alpha),
            )
          return { ...sample, delta, ratio: ratio(sample.opacity), negative: ratio(sample.shade) }
        })
        const worst = frames.reduce((a, b) => (a.ratio < b.ratio ? a : b))
        report('P1-load-' + (dark ? 'dark' : 'light'), { worst, frames, marks })
        expect(worst.ratio).toBeGreaterThanOrEqual(4.5)
        expect(
          frames.every(
            (f) => f.opacity === 1 && f.front.length === 3 && f.back.length === 3 && f.shade > 0,
          ),
        ).toBeTruthy()
        expect(frames.some((f) => f.negative < 4.5)).toBeTruthy()
        const moving = frames.filter((f) => f.progress > 0 && f.progress < 1)
        expect(moving.some((f) => f.delta > 0)).toBeTruthy()
        expect(moving.some((f) => f.shade === 1)).toBeTruthy()
        expect(moving.some((f) => f.delta < 0)).toBeTruthy()
        const exit = frames.findIndex((f) => f.delta < 0)
        expect(frames.slice(exit + 1).some((f) => f.delta > 0 && f.shade < 1)).toBeTruthy()
        const time = (key: string) =>
          marks.filter(([name]) => name === 'vector:' + key).map(([, value]) => value)
        expect(time('shown').at(-1)! - time('navigation').at(-2)!).toBeGreaterThanOrEqual(198)
        expect(time('hidden').at(-1)! - time('shown').at(-1)!).toBeGreaterThanOrEqual(598)
      } finally {
        chunk.resolve()
        probe.resolve()
        await peer.close()
      }
    },
  )
}

// 使用真实像素而非令牌推断磨砂和透明叠层。在同一时钟步内暂时去掉字形填充，
// 保留版式、背景、粒子、磨砂与选中态。PNG 解码在浏览器内完成，DPR 固定为 1。
test('P1 阅读页和面板使用每个时钟步实际合成的底色', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', '与三引擎真实操作分开记录固定渲染时钟的像素值')
  test.setTimeout(120000)
  await page.clock.install()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.setViewportSize({ width: 1560, height: 1720 })
  await page.goto('/docs/viewport')
  // Playwright 时钟没有原生 performance.mark，按真实宿主就绪与遮罩退出判断。
  await expect(page.getByRole('button', { name: '查看粒子' })).toBeEnabled()
  await expect(page.locator('#global-loading')).toBeHidden()
  await page.getByRole('button', { name: /^外观/ }).focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('radio', { name: '浅色' })).toBeFocused()
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 900)))
  await page.evaluate(() => {
    const article = document.querySelector('[data-article]')!
    const lead = article.querySelectorAll('p')[3]
    const range = document.createRange()
    range.selectNodeContents(lead.firstChild!)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(range)
    Reflect.set(window, 'p1Article', article)
    if (!getSelection()!.toString().trim()) throw new Error('未建立选区')
    document.body.style.setProperty('-webkit-text-fill-color', 'transparent')
    for (const element of document.querySelectorAll('[data-article] svg text, [data-article] math'))
      (element as HTMLElement).style.visibility = 'hidden'
    Reflect.set(window, 'p1Selection', getSelection()!.toString())
  })
  const measured = []
  for (const [direction, next, steps] of [
    ['dark', true, 24],
    ['reverse', false, 5],
    ['interrupt', true, 20],
    ['light', false, 24],
  ] as const) {
    await page
      .getByRole('radio', { name: next ? '深色' : '浅色' })
      .evaluate((button: HTMLElement) => button.click())
    for (let step = 0; step < steps; step++) {
      await page.clock.runFor(16)
      const png = await page.screenshot()
      const samples = await page.evaluate(async (encoded) => {
        const rgb = (value: string) =>
          value
            .match(/[\d.]+/g)!
            .map(Number)
            .slice(0, 3)
        const bitmap = await createImageBitmap(
          new Blob([Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))], { type: 'image/png' }),
        )
        const context = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!
        const progress = Number(
          getComputedStyle(document.documentElement).getPropertyValue('--theme-progress'),
        )
        const article = document.querySelector('[data-article]')!
        if (
          article !== Reflect.get(window, 'p1Article') ||
          getSelection()!.toString() !== Reflect.get(window, 'p1Selection') ||
          scrollY !== 0
        )
          throw new Error('切换重置了正文、滚动或选区')
        const result: {
          name: string
          front: number[]
          back: number[]
          progress: number
          limit: number
        }[] = []
        const sample = (name: string, node: Element, limit = 4.5) => {
          const rect = node.getBoundingClientRect()
          const x = Math.floor(rect.x + Math.min(6, rect.width / 2))
          const y = Math.floor(rect.y + Math.min(12, rect.height / 2))
          if (x < 0 || y < 0 || x >= bitmap.width || y >= bitmap.height) return
          const style = getComputedStyle(node)
          context.drawImage(bitmap, x, y, 1, 1, 0, 0, 1, 1)
          result.push({
            name,
            progress,
            front: rgb(node.tagName === 'text' ? style.fill : style.color),
            back: Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3)),
            limit,
          })
        }
        sample('标题', article.querySelector('h1')!, 3)
        sample('导语', article.querySelector('p')!)
        sample('正文', article.querySelectorAll('p')[1])
        sample('链接', article.querySelector('a')!)
        sample('公式', article.querySelector('math')!)
        sample('流程图', article.querySelector('svg text')!)
        sample('磨砂浮层', document.querySelector('[data-appearance-panel] p')!)
        sample('选项', document.querySelector('[aria-label="阅读主题"] [aria-checked=true]')!)
        for (const node of article.querySelectorAll('pre [data-token]'))
          sample('代码 ' + node.getAttribute('data-token'), node)
        const selection = getComputedStyle(article.querySelectorAll('p')[3], '::selection')
        result.push({
          name: '选区',
          progress,
          front: rgb(selection.color),
          back: rgb(selection.backgroundColor),
          limit: 4.5,
        })
        bitmap.close()
        return result
      }, png.toString('base64'))
      measured.push(
        ...samples.map((sample) => ({
          ...sample,
          step,
          direction,
          ratio: contrast(sample.front, sample.back),
        })),
      )
    }
  }
  const worst = new Map<string, (typeof measured)[number]>()
  for (const row of measured) {
    const key = row.direction + ' ' + row.name
    if ((worst.get(key)?.ratio ?? Infinity) > row.ratio) worst.set(key, row)
  }
  report('P1-document', { worst: [...worst.values()], samples: measured.length })
  for (const direction of ['dark', 'light', 'reverse', 'interrupt']) {
    const scan = measured.filter((row) => row.direction === direction)
    expect(scan.some((row) => row.progress > 0 && row.progress < 1)).toBeTruthy()
    expect(scan.some((row) => row.name.startsWith('代码'))).toBeTruthy()
    for (const name of [
      '标题',
      '导语',
      '正文',
      '选区',
      '链接',
      '公式',
      '流程图',
      '磨砂浮层',
      '选项',
    ])
      expect(worst.has(direction + ' ' + name)).toBeTruthy()
  }
  for (const row of worst.values())
    expect(row.ratio, JSON.stringify(row)).toBeGreaterThanOrEqual(row.limit)
})

test('P1 无文档和画布的主题夹具保持错误状态、动态表单及焦点可读', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', '固定时钟之外的真实帧对照')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const peer = await context.newPage()
  await peer.goto('/')
  await ready(peer)
  await peer.getByRole('button', { name: /^外观/ }).click()
  await page.bringToFront()
  await page.goto('/unknown')
  await ready(page)
  await expect(page.locator('canvas')).toHaveCount(0)
  await page.evaluate(() => {
    const editor = document.createElement('input')
    editor.value = '继续编辑'
    document.querySelector('main')!.append(editor)
    editor.focus()
    editor.setSelectionRange(1, 3)
    const samples: { progress: number; front: number[]; back: number[]; name: string }[] = []
    const rgb = (value: string) =>
      value
        .match(/[\d.]+/g)!
        .map(Number)
        .slice(0, 3)
    let frame = 0
    const fixture = document.createElement('div')
    fixture.dataset.article = ''
    fixture.innerHTML =
      '<h2>标题</h2><p>导语</p><p>正文 <a href="#helper">链接</a></p><pre><code><span data-token="hljs-keyword">return</span></code></pre><svg role="img" aria-label="图示" width="120" height="30"><text y="20" fill="currentColor">图示</text></svg>'
    function read() {
      const root = getComputedStyle(document.documentElement)
      const progress = Number(root.getPropertyValue('--theme-progress'))
      if (progress > 0 && progress < 1 && !fixture.isConnected)
        document.querySelector('main')!.append(fixture)
      const nodes = [
        ...document.querySelectorAll(
          'main [role=status] span,main h1,main p,main h2,main a,main code span,main svg text',
        ),
      ]
      for (const node of nodes) {
        if (!node.textContent?.trim()) continue
        const style = getComputedStyle(node)
        let ancestor: Element | null = node
        while (ancestor && getComputedStyle(ancestor).backgroundColor === 'rgba(0, 0, 0, 0)')
          ancestor = ancestor.parentElement
        samples.push({
          name: node.tagName + ' ' + node.textContent.slice(0, 20),
          progress,
          front: rgb(node.tagName === 'text' ? style.fill : style.color),
          back: rgb(ancestor ? getComputedStyle(ancestor).backgroundColor : root.backgroundColor),
        })
      }
      if (editor.matches(':focus-visible'))
        samples.push({
          name: '焦点',
          progress,
          front: rgb(getComputedStyle(editor).outlineColor),
          back: rgb(root.backgroundColor),
        })
      frame = requestAnimationFrame(read)
    }
    read()
    Reflect.set(window, 'reportPalette', () => {
      cancelAnimationFrame(frame)
      return samples
    })
  })
  for (const target of [true, false]) {
    await change(peer, target)
    await page.waitForFunction(
      (end) =>
        Number(getComputedStyle(document.documentElement).getPropertyValue('--theme-progress')) ===
        end,
      target ? 1 : 0,
    )
    await expect(page.locator('main input')).toBeFocused()
    expect(
      await page
        .locator('main input')
        .evaluate((node: HTMLInputElement) => [node.value, node.selectionStart, node.selectionEnd]),
    ).toEqual(['继续编辑', 1, 3])
  }
  const frames: { name: string; progress: number; front: RGB; back: RGB }[] = await page.evaluate(
    () => Reflect.get(window, 'reportPalette')(),
  )
  const ranked = frames
    .map((f) => ({ ...f, ratio: contrast(f.front, f.back) }))
    .sort((a, b) => a.ratio - b.ratio)
  const worst = ranked.filter((f, i) => ranked.findIndex((row) => row.name === f.name) === i)
  report('P1-independent', { worst, frames: frames.length })
  expect(worst.some((row) => row.name === '焦点')).toBeTruthy()
  expect(worst.some((row) => row.name.includes('图示'))).toBeTruthy()
  expect(worst.some((row) => row.name.includes('404'))).toBeTruthy()
  for (const sample of worst)
    expect(sample.ratio, JSON.stringify(sample)).toBeGreaterThanOrEqual(
      sample.name === '焦点' ? 3 : 4.5,
    )
  await peer.close()
})
