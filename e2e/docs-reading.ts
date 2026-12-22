import { readFileSync } from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { ready, report } from './common'

const start = '/docs/coordinates'
const article = '/docs/viewport'
const heading = '固定缩放中心'
const menu = '[data-directory]'
const anchor = menu + ' a[href="#' + heading + '"]'

function chunks() {
  const { required } = JSON.parse(
    readFileSync('apps/web/.tanstack/lab-dist/client/.vite/docs-navigation.json', 'utf8'),
  )
  const paths = Object.values(required)
  expect(new Set(paths).size).toBe(paths.length)
  for (const path of paths) expect(path).toMatch(/^assets\/[\w-]+\.js$/)
  return required as Record<string, string>
}

async function verifyTarget(page: Page, id: string) {
  await expect(page.locator('#' + id)).toBeInViewport()
  const box = await page.evaluate((key) => {
    const top = document.getElementById(key)!.getBoundingClientRect().top
    const header = document.querySelector('header')!.getBoundingClientRect().bottom
    return { top, header }
  }, id)
  expect(box.top).toBeGreaterThanOrEqual(box.header - 1)
}

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBe(0)
}

async function marks(page: Page) {
  return page.evaluate(() =>
    performance
      .getEntriesByType('mark')
      .filter((mark) => mark.name.startsWith('vector:'))
      .map((mark) => [mark.name, mark.startTime]),
  )
}

async function settled(page: Page, title: string) {
  await expect(page.locator('h1')).toHaveText(title)
  await expect(page.locator('#global-loading')).toBeHidden()
  await expect(page.locator('#startup-failure')).toBeHidden()
}

async function holdFile(page: Page, pattern: string) {
  let release!: () => void
  const gate = new Promise<void>((done) => {
    release = done
  })
  const seen = page.waitForRequest(pattern)
  await page.route(pattern, async (route) => {
    await gate
    await route.continue()
  })
  return { release, seen }
}

async function activate(link: Locator, touch: boolean) {
  if (touch) await link.tap()
  else {
    await link.focus()
    await expect(link).toBeFocused()
    await link.press('Enter')
  }
}

test.describe('文档阅读', () => {
  test('直达、无效文章和安全的 SSR 正文', async ({ page, request }) => {
    const res = await request.get(article)
    expect(res.status()).toBe(200)
    expect(res.headers()['content-security-policy']).not.toMatch(/unsafe-/)
    const raw = await page.evaluate(
      (source) => {
        const doc = new DOMParser().parseFromString(source, 'text/html')
        const section = doc.querySelector('[data-article]')!
        return {
          heading: section.querySelector('h1')?.textContent,
          content: section.querySelector('#固定缩放中心')?.textContent,
          directory: doc.querySelector('[data-directory]')?.hasAttribute('open'),
          formula: !!section.querySelector('math[display="block"]'),
          image: !!section.querySelector('svg[aria-label="坐标变换顺序"]'),
          graph: section.querySelector('details code')?.textContent,
          code: section.querySelectorAll('pre [data-token]').length,
          unsafe: section.querySelectorAll('iframe,script,[style],style,foreignObject').length,
        }
      },
      await res.text(),
    )
    expect(raw).toMatchObject({
      heading: '平移与缩放',
      content: heading,
      directory: false,
      formula: true,
      image: true,
      unsafe: 0,
    })
    expect(raw.graph).toContain('flowchart')
    expect(raw.code).toBeGreaterThan(0)
    const error = (await page.goto('/docs/missing'))!
    expect(error.status()).toBe(404)
    expect((await error.text()).includes('data-particles=')).toBe(false)
    await ready(page)
    await settled(page, '页面未找到')
    await page.goto(article + '#' + heading)
    await ready(page)
    await verifyTarget(page, heading)
    await page.reload()
    await ready(page)
    await verifyTarget(page, heading)
    await expect(
      page.locator('[data-article] :is(script,[style],style,foreignObject)'),
    ).toHaveCount(0)
  })

  test('固定主题且无图形运行时，代码原文与章节复制不触发导航', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: (value: string) => {
            Reflect.set(window, 'copiedText', value)
            return Promise.resolve()
          },
        },
      })
      const original = HTMLCanvasElement.prototype.getContext
      Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
        value: function (this: HTMLCanvasElement, type: string) {
          return type.startsWith('webgl') ? null : Reflect.apply(original, this, [type])
        },
      })
    })
    const evidence = []
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      await page.goto(article)
      await ready(page)
      const initial = await marks(page)
      await page.getByRole('link', { name: '复制章节链接 ' + heading }).click()
      await expect
        .poll(() =>
          page.evaluate(() => decodeURIComponent(Reflect.get(window, 'copiedText') ?? '')),
        )
        .toContain(article + '#' + heading)
      const source = page.locator('figure[data-block=source-block]').last()
      const text = await source.locator('pre code').textContent()
      await source.locator('button').click()
      await expect.poll(() => page.evaluate(() => Reflect.get(window, 'copiedText'))).toBe(text)
      await page
        .getByRole('navigation', { name: '本页目录' })
        .getByRole('link', { name: '固定缩放中心', exact: true })
        .click()
      await verifyTarget(page, heading)
      expect(await marks(page)).toEqual(initial)
      evidence.push({ scheme, codeLength: text?.length, chapter: heading })
    }
    expect(evidence).toHaveLength(2)
  })

  for (const input of ['键盘', '触控'])
    test('窄屏禁脚本' + input + '阅读与横向代码', async ({ browser, browserName, baseURL }) => {
      const touch = input === '触控'
      const nativeSwipe = touch && browserName === 'chromium'
      if (touch && !nativeSwipe)
        test.info().annotations.push({
          type: '触摸滚动',
          description: '本引擎无原生滑动注入，轻触导航和键盘滚动分开验收',
        })
      const context = await browser.newContext({
        baseURL,
        javaScriptEnabled: false,
        hasTouch: touch,
      })
      const page = await context.newPage()
      const results = []
      try {
        for (const [width, height] of [
          [280, 640],
          [320, 660],
          [390, 844],
          [740, 330],
        ]) {
          await page.setViewportSize({ width, height })
          await page.goto('/docs')
          await activate(page.locator('main a[href="' + article + '"]'), touch)
          await settled(page, '平移与缩放')
          await noOverflow(page)
          const summary = page.locator(menu + ' > summary')
          await activate(summary, touch)
          await expect(page.locator(menu)).toHaveAttribute('open', '')
          await activate(page.locator(anchor), touch)
          await verifyTarget(page, heading)
          expect(decodeURIComponent(new URL(page.url()).hash)).toBe('#' + heading)
          const pre = page.locator('pre:visible').first()
          const overflow = await pre.evaluate((el) => el.scrollWidth - el.clientWidth)
          expect(overflow).toBeGreaterThan(0)
          if (nativeSwipe) {
            const cdp = await context.newCDPSession(page)
            await pre.evaluate((el) => el.scrollIntoView({ block: 'center' }))
            const bounds = (await pre.boundingBox())!
            const y = Math.floor(Math.min(height - 20, Math.max(120, bounds.y + bounds.height / 2)))
            for (let count = 0; count < 5; count++) {
              for (let i = 0; i <= 5; i++) {
                const x = bounds.x + bounds.width * (0.9 - i * 0.16)
                await cdp.send('Input.dispatchTouchEvent', {
                  type: i === 0 ? 'touchStart' : 'touchMove',
                  touchPoints: [{ x, y }],
                })
              }
              await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
              if (await pre.evaluate((el) => el.scrollLeft + 1 >= el.scrollWidth - el.clientWidth))
                break
            }
            await cdp.detach()
          } else {
            await pre.focus()
            await expect(pre).toBeFocused()
            // WebKit 将短时间内的重复按键合并为一次原生滚动。
            for (let i = 0; i < 24; i++) {
              await page.keyboard.press('ArrowRight', { delay: browserName === 'webkit' ? 110 : 0 })
              if (await pre.evaluate((el) => el.scrollLeft + 1 >= el.scrollWidth - el.clientWidth))
                break
            }
          }
          await expect
            .poll(() => pre.evaluate((el) => el.scrollWidth - el.clientWidth - el.scrollLeft))
            .toBeLessThanOrEqual(1)
          if (!nativeSwipe) {
            await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab')
            await expect(pre).not.toBeFocused()
          }
          await noOverflow(page)
          await activate(page.getByRole('link', { name: /下一篇/ }), touch)
          await settled(page, '高清画布')
          await activate(page.getByRole('link', { name: /上一篇/ }), touch)
          await settled(page, '平移与缩放')
          await activate(page.getByRole('link', { name: /上一篇/ }), touch)
          await settled(page, '坐标与向量')
          results.push({
            width,
            height,
            input,
            horizontalInput: nativeSwipe ? 'native-emulated-swipe' : 'keyboard',
            heading,
            overflow,
            navigation: ['viewport', 'resolution', 'viewport', 'coordinates'],
          })
        }
      } finally {
        await context.close()
      }
      report('docs-reading-noscript-' + browserName + '-' + (touch ? 'touch' : 'keyboard'), results)
    })
})

async function directoryState(page: Page) {
  return page.evaluate(() => {
    const node = document.querySelector<HTMLDetailsElement>('[data-directory]')!
    return {
      open: node.open,
      focus: document.activeElement?.tagName,
      hash: decodeURIComponent(location.hash),
      top: document.getElementById('固定缩放中心')!.getBoundingClientRect().top,
    }
  })
}

async function setThemeCookie(sender: Page, theme: 'light' | 'dark' | null) {
  await sender.evaluate((theme) => {
    const updatedAt = Date.now()
    const value = theme
      ? encodeURIComponent(
          JSON.stringify({
            version: 1,
            data: { theme },
            updatedAt,
            expiresAt: updatedAt + 86400000,
          }),
        )
      : '; Max-Age=0'
    document.cookie = 'vector-lab-web-theme=' + value + '; Path=/; SameSite=Lax'
  }, theme)
}

async function checkTheme(page: Page, theme: 'light' | 'dark') {
  const root = page.locator('html')
  await expect(root).toHaveAttribute('data-theme', theme)
  await expect(root).toHaveCSS(
    'background-color',
    theme === 'dark' ? 'rgb(6, 7, 10)' : 'rgb(250, 250, 250)',
  )
}

test.describe('文档阅读延迟接管', () => {
  for (const kind of ['未操作', '展开聚焦', '主动收起', '中文章节', '拦截激活']) {
    test(kind, async ({ browser, baseURL, browserName }) => {
      const evidence = []
      const messages: string[] = []
      // 在两个已展开的状态中分别模拟静默改色和清除。接管期间不切标签、不补发通知。
      const clear = kind === '中文章节'
      const firstTheme = clear ? 'dark' : 'light'
      const nextTheme = clear ? 'light' : 'dark'
      for (const [width, height] of [
        [390, 844],
        [740, 330],
      ]) {
        // WebKit 同页面再次直达可能复用模块，须隔离两次首访。
        const context = await browser.newContext({
          baseURL,
          viewport: { width, height },
          colorScheme: 'light',
          hasTouch: true,
        })
        try {
          const page = await context.newPage()
          page.on('console', (msg) => {
            if (msg.type() === 'error') messages.push(msg.text())
          })
          const sender = clear || kind === '展开聚焦' ? await context.newPage() : undefined
          if (sender) {
            await sender.goto('/')
            await ready(sender)
            await setThemeCookie(sender, firstTheme)
            await page.bringToFront()
          }
          const initial = Date.now()
          await page.clock.install({ time: new Date(initial) })
          await page.clock.pauseAt(new Date(initial + 1000))
          const script = '**/assets/index-*.js'
          const pending = await holdFile(page, script)
          const summary = page.locator(menu + ' > summary')
          let before
          try {
            await page.goto(article, { waitUntil: 'commit' })
            await pending.seen
            await expect(summary).toBeVisible()
            await expect(
              page.locator('[data-enhanced]'),
              '脚本放行前应停留在服务端目录 ' + width,
            ).toHaveCount(0)
            await expect(page.locator('#global-loading')).toBeHidden()
            if (kind !== '未操作') {
              await summary.focus()
              if (kind === '拦截激活') {
                await page.clock.fastForward(201)
                await expect(page.locator('#global-loading')).toBeVisible()
                await page.keyboard.press('Space')
                await page.keyboard.press('Enter')
                const rect = (await summary.boundingBox())!
                const [x, y] = [rect.x + 16, rect.y + 18]
                await page.mouse.click(x, y)
                await page.touchscreen.tap(x, y)
                await expect(summary).toBeFocused()
              } else {
                await page.keyboard.press('Enter')
                await expect(page.locator(menu)).toHaveJSProperty('open', true)
                if (kind === '主动收起') await page.keyboard.press('Space')
                else {
                  await page.locator(anchor).focus()
                  if (kind === '中文章节') {
                    await page.keyboard.press('Enter')
                    await verifyTarget(page, heading)
                  }
                }
              }
            }
            before = await directoryState(page)
            expect(before.open).toBe(kind === '展开聚焦' || kind === '中文章节')
            await page.evaluate(() => {
              Reflect.set(window, 'originalMenu', document.querySelector('[data-directory]'))
              Reflect.set(window, 'originalFocus', document.activeElement)
            })
            if (sender) {
              await checkTheme(page, firstTheme)
              await setThemeCookie(sender, clear ? null : nextTheme)
              expect(await page.evaluate(() => document.hidden)).toBe(false)
              await checkTheme(page, firstTheme)
            }
            await expect(page.locator('[data-enhanced]'), '操作时未接管 ' + width).toHaveCount(0)
          } finally {
            pending.release()
          }
          await expect(page.locator('[data-enhanced]')).toHaveCount(1)
          await page.clock.runFor(32)
          expect(await directoryState(page)).toEqual(before)
          if (sender) await checkTheme(page, nextTheme)
          await page.clock.runFor(720)
          await expect(page.locator('#global-loading')).toBeHidden()
          expect(await directoryState(page)).toEqual(before)
          expect(
            await page.evaluate(
              () =>
                document.activeElement === Reflect.get(window, 'originalFocus') &&
                document.querySelector('[data-directory]') === Reflect.get(window, 'originalMenu'),
            ),
          ).toBe(true)
          await summary.focus()
          await page.keyboard.press('Enter')
          await expect(page.locator(menu)).toHaveJSProperty('open', !before.open)
          await summary.evaluate((node) => node.scrollIntoView({ block: 'center' }))
          const rect = (await summary.boundingBox())!
          await page.touchscreen.tap(rect.x + 12, rect.y + 15)
          await expect(page.locator(menu)).toHaveJSProperty('open', before.open)
          evidence.push({
            width,
            height,
            kind,
            open: before.open,
            hash: before.hash,
            top: before.top,
            theme: sender && { initial: firstTheme, clear, applied: nextTheme },
          })
        } finally {
          await context.close()
        }
      }
      expect(messages.filter((msg) => /hydration|didn't match|水合|接管|渲染/.test(msg))).toEqual(
        [],
      )
      report('docs-takeover-' + browserName + '-' + kind, evidence)
    })
  }
})

function trace(page: Page) {
  const files: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/assets/')) files.push(path.slice(1))
  })
  return files
}

async function visit(page: Page, from: string) {
  await page.goto(from)
  await ready(page)
  await page.evaluate(() => performance.clearMarks())
}

async function enter(page: Page, from: string) {
  if (from === '/') await page.getByRole('link', { name: '快速开始' }).click()
  else await page.getByRole('link', { name: /下一篇/ }).click()
}

// WebKit 可以在 focus() 返回后才滚动到文章末尾。以实际激活前最后一刻的
// 位置验收历史恢复，避免把点击之前的目录锚点误当成离开文章时的位置。
async function leaveAtPosition(page: Page, from: string) {
  const link = page.getByRole('link', { name: from === '/' ? '快速开始' : /下一篇/ })
  await link.scrollIntoViewIfNeeded()
  await expect(link).toBeInViewport({ ratio: 0.95 })
  await link.evaluate((node) =>
    node.addEventListener(
      'click',
      () => {
        Reflect.set(window, 'readingDeparture', window.scrollY)
      },
      { capture: true, once: true },
    ),
  )
  await link.click()
  const position = await page.evaluate(() => Reflect.get(window, 'readingDeparture') as number)
  expect(Number.isFinite(position)).toBeTruthy()
  if (from !== '/') expect(position).toBeGreaterThan(0)
  return position
}

test.describe('文档阅读导航', () => {
  test('冷首页直入目录，清单与网络证明无独立必需分包', async ({ page, browserName }) => {
    const required = chunks()
    const { directory } = JSON.parse(
      readFileSync('apps/web/.tanstack/lab-dist/client/.vite/docs-navigation.json', 'utf8'),
    )
    const files = trace(page)
    await visit(page, '/')
    expect(files).toContain(directory)
    const offset = files.length
    await page
      .getByRole('navigation', { name: '主导航' })
      .getByRole('link', { name: '文档', exact: true })
      .click()
    await settled(page, '图形基础')
    await expect(page.locator('main a[href="' + article + '"]')).toBeVisible()
    expect(files.filter((file) => Object.values(required).includes(file))).toEqual([])
    expect(files.slice(offset)).not.toContain(directory)
    report('docs-index-' + browserName, {
      directory,
      required,
      initial: files.slice(0, offset),
      next: files.slice(offset),
      marks: await marks(page),
    })
  })

  test('冷首页直达文章，跨篇与历史返回分别核对复用和阅读位置', async ({ page, browserName }) => {
    const required = chunks()
    const files = trace(page)
    await visit(page, '/')
    expect(files.filter((file) => Object.values(required).includes(file))).toEqual([])
    await enter(page, '/')
    await settled(page, '坐标与向量')
    await verifyTarget(page, '坐标原点')
    expect(files.filter((file) => file === required.coordinates)).toHaveLength(1)
    const first = files.length
    const position = await leaveAtPosition(page, start)
    await settled(page, '平移与缩放')
    expect(files.slice(first).filter((file) => file === required.viewport)).toHaveLength(1)
    const second = files.length
    await page.goBack()
    await settled(page, '坐标与向量')
    await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(position, 0)
    expect(files.slice(second).filter((file) => Object.values(required).includes(file))).toEqual([])
    report('docs-deep-' + browserName, {
      required,
      first: files.slice(0, first),
      next: files.slice(first, second),
      back: files.slice(second),
      position,
      marks: await marks(page),
    })
  })

  for (const from of ['/', start]) {
    const slug = from === '/' ? 'coordinates' : 'viewport'
    const title = from === '/' ? '坐标与向量' : '平移与缩放'
    const path = from === '/' ? '冷首页' : '跨文章'
    for (const fault of ['拒绝', '版本失配']) {
      test(path + '必需分包' + fault + '可刷新', async ({ page }) => {
        const file = chunks()[slug]
        const files = trace(page)
        let documents = 0
        page.on('request', (request) => {
          if (request.isNavigationRequest()) documents++
        })
        await page.route(
          '**/' + file,
          (route) =>
            fault === '拒绝'
              ? route.abort()
              : route.fulfill({
                  contentType: 'application/javascript',
                  body: 'export const revision="old";export default {slug:"old"}',
                }),
          { times: 1 },
        )
        await visit(page, from)
        expect(files).not.toContain(file)
        await enter(page, from)
        await settled(page, '文章暂时无法加载')
        expect(files.filter((name) => name === file)).toHaveLength(1)
        expect(documents).toBe(1)
        await expect
          .poll(async () => (await marks(page)).map(([name]) => name))
          .toContain('vector:complete')
        await page.getByRole('button', { name: '重新加载文章' }).click()
        await settled(page, title)
        await ready(page)
        expect(documents).toBe(2)
      })
    }
    for (const fault of ['超时', '取消']) {
      test(path + '必需分包' + fault + '后隔离迟到响应', async ({ page, browserName }) => {
        const file = chunks()[slug]
        const files = trace(page)
        const pending = await holdFile(page, '**/' + file)
        const response = page.waitForResponse('**/' + file)
        try {
          await visit(page, from)
          expect(files).not.toContain(file)
          const position = await leaveAtPosition(page, from)
          await pending.seen
          await expect(page.locator('#global-loading')).toBeVisible()
          expect((await marks(page)).map(([name]) => name)).not.toContain('vector:complete')
          if (fault === '超时') {
            await expect(page.locator('h1')).toHaveText('文章暂时无法加载', { timeout: 13000 })
            await settled(page, '文章暂时无法加载')
            await expect(page.getByRole('button', { name: '重新加载文章' })).toBeVisible()
          }
          await page.goBack()
          if (from === start) await settled(page, '坐标与向量')
          else await expect(page.getByRole('link', { name: '快速开始' })).toBeVisible()
          await expect(page.locator('#global-loading')).toBeHidden()
          await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(position, 0)
          const link = page
            .getByRole('navigation', { name: '主导航' })
            .getByRole('link', { name: '文档', exact: true })
          await link.focus()
          // 快速返回可能在等待期内完成，不显示遮罩。要等返回首帧后再放行旧请求。
          await expect
            .poll(
              async () => (await marks(page)).filter(([name]) => name === 'vector:complete').length,
            )
            .toBe(fault === '超时' ? 2 : 1)
          const before = await marks(page)
          if (fault === '超时') {
            const begin = Number(before.find(([name]) => name === 'vector:navigation')?.[1])
            const complete = Number(before.find(([name]) => name === 'vector:complete')?.[1])
            expect(complete - begin).toBeGreaterThanOrEqual(9998)
          }
          pending.release()
          await (await response).finished()
          await page.evaluate(
            () =>
              new Promise<void>((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
              ),
          )
          expect(await marks(page)).toEqual(before)
          expect(new URL(page.url()).pathname).toBe(from)
          await expect(link).toBeFocused()
          await expect(page.locator('#global-loading')).toBeHidden()
          report('docs-' + slug + '-' + fault + '-' + browserName, {
            file,
            deadline: 10000,
            files,
            position,
            before,
          })
        } finally {
          pending.release()
        }
      })
    }
  }
})

for (const [from, slug, title] of [
  ['/', 'coordinates', '坐标与向量'],
  [start, 'viewport', '平移与缩放'],
]) {
  test('文档阅读 ' + slug + ' 连续取消再进入，只有最新请求能交付', async ({ page }) => {
    const file = chunks()[slug]
    const files = trace(page)
    const pending = await holdFile(page, '**/' + file)
    try {
      await visit(page, from)
      for (let i = 0; i < 2; i++) {
        await enter(page, from)
        await pending.seen
        await expect(page.locator('#global-loading')).toBeVisible()
        await page.goBack()
        await expect(page.locator('#global-loading')).toBeHidden()
        expect(new URL(page.url()).pathname).toBe(from)
      }
      await enter(page, from)
      await expect(page.locator('#global-loading')).toBeVisible()
      pending.release()
      await settled(page, title)
      // WebKit 可为每次显式进入分别下载，其他引擎可合并同一模块的在途请求。
      const requests = files.filter((name) => name === file)
      expect(requests.length).toBeGreaterThan(0)
      expect(requests.length).toBeLessThanOrEqual(3)
      const events = await marks(page)
      expect(events.filter(([name]) => name === 'vector:cancelled')).toHaveLength(2)
      expect(events.filter(([name]) => name === 'vector:complete')).toHaveLength(3)
    } finally {
      pending.release()
    }
  })
}

test('文档阅读 可选粒子挂起，文章首帧仍结束任务', async ({ page }) => {
  const { entry } = JSON.parse(
    readFileSync('apps/web/.tanstack/lab-dist/client/.vite/docs-particles.json', 'utf8'),
  )
  const pending = await holdFile(page, '**/' + entry)
  try {
    await visit(page, '/')
    await enter(page, '/')
    await pending.seen
    await settled(page, '坐标与向量')
    await verifyTarget(page, '坐标原点')
    await expect
      .poll(async () => (await marks(page)).map(([name]) => name))
      .toContain('vector:complete')
    await expect(page.locator('article a[href="/docs/viewport"]').last()).toBeVisible()
  } finally {
    pending.release()
  }
})
