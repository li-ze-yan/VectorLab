import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { accessible, fits, ready } from './common'

const lab = '/lab/navigation'
const target = '路由资源已就绪'
const denied = '页面资源未能加载'
const marker = /private-(?:loader|render|deferred)-fixture|(?:\\n|\n)\s+at \S+\s*\(|\bfile:\/\//i

function requiredChunk() {
  const manifest = JSON.parse(
    readFileSync('apps/web/.tanstack/lab-dist/client/.vite/navigation.json', 'utf8'),
  )
  expect(manifest.required).toMatch(/^assets\/RequiredPage-[\w-]+\.js$/)
  return '/' + manifest.required
}

type RecordMark = { name: string; time: number; heading: string; hidden: boolean }
async function prepare(page: Page) {
  await page.goto(lab)
  await ready(page)
  await page.evaluate(() => {
    const events: RecordMark[] = []
    Reflect.set(window, 'navigationRecords', events)
    const mark = performance.mark.bind(performance)
    performance.mark = (name, options) => {
      if (name.startsWith('vector:'))
        events.push({
          name: name.slice(7),
          time: performance.now(),
          heading: document.querySelector('h1')?.textContent ?? '',
          hidden: document.hidden,
        })
      return mark(name, options)
    }
  })
}
async function records(page: Page) {
  return page.evaluate(() => Reflect.get(window, 'navigationRecords') as RecordMark[])
}
async function settled(page: Page, heading: string) {
  await expect(page.locator('h1')).toHaveText(heading)
  await expect.poll(async () => (await records(page)).some((e) => e.name === 'complete')).toBe(true)
  await expect(page.locator('#global-loading')).toBeHidden()
  await expect(page.locator('#startup-failure')).toBeHidden()
  const log = await records(page)
  const names = log.map((e) => e.name)
  expect(names.filter((name) => name === 'complete')).toHaveLength(1)
  expect(names.indexOf('navigation')).toBe(0)
  const frame = log.find((e) => e.name === 'first-frame')
  expect(frame?.heading).toBe(heading)
  const complete = log.find((e) => e.name === 'complete')!
  expect(complete.time).toBeGreaterThanOrEqual(frame!.time)
  const shown = log.find((e) => e.name === 'shown')
  if (complete.time - log[0].time < 198) expect(shown).toBeUndefined()
  if (shown) {
    expect(shown.time - log[0].time).toBeGreaterThanOrEqual(198)
    expect(log.find((e) => e.name === 'hidden')!.time - shown.time).toBeGreaterThanOrEqual(598)
  }
  return log
}

test.describe('导航任务', () => {
  test('独立引导未执行不遮挡 SSR，正文与后续导航可用', async ({ page }) => {
    await page.route('**' + lab, async (route) => {
      const response = await route.fetch()
      const html = await response.text()
      const body = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, (script) =>
        script.includes('window.vectorLoading =') ? '' : script,
      )
      expect(body.length).toBeLessThan(html.length)
      await route.fulfill({ response, body })
    })
    await page.goto(lab)
    await expect(page.locator('h1')).toHaveText('导航验证')
    await expect(page.locator('#global-loading')).toBeHidden()
    expect(await page.evaluate(() => Boolean(window.vectorLoading))).toBe(false)
    await page.getByRole('link', { name: '进入目标页' }).click()
    await expect(page.locator('h1')).toHaveText(target)
  })

  test('主入口破坏预渲染节点后抛错，独立引导仍能恢复手动入口', async ({ page }) => {
    const failures: string[] = []
    page.on('pageerror', (error) => failures.push(error.message))
    // 故障入口与恢复后的正常版本使用不同 URL，避免 WebKit 重用损坏的模块记录。
    await page.route('**' + lab, async (route) => {
      const response = await route.fetch()
      const body = (await response.text()).replace(
        /\/assets\/index-[\w-]+\.js/g,
        '$&?startup-failure',
      )
      await route.fulfill({ response, body })
    })
    await page.route(
      '**/assets/index-*.js?startup-failure',
      (route) =>
        route.fulfill({
          contentType: 'application/javascript',
          headers: { 'cache-control': 'no-store' },
          body: 'document.body.replaceChildren(); throw new Error("private-entry-fixture")',
        }),
      { times: 1 },
    )
    await page.goto(lab)
    const link = page.getByRole('link', { name: '重新加载首页' })
    await expect(link).toBeVisible()
    await expect(page.locator('#global-loading')).toBeHidden()
    expect(failures.some((value) => value.includes('private-entry-fixture'))).toBe(false)
    await link.click()
    await expect(page.locator('h1')).toHaveText('服务运行正常')
    await ready(page)
  })

  test('超时后再次导航和连续重试，迟到分包只交给最新等待者', async ({ page }) => {
    let release!: () => void
    const hold = new Promise<void>((done) => {
      release = done
    })
    const path = requiredChunk()
    await page.route('**' + path, async (route) => {
      await hold
      await route.continue()
    })
    await prepare(page)
    try {
      await page.getByRole('link', { name: '进入目标页' }).click()
      await settled(page, denied)
      await page.getByRole('link', { name: '返回导航验证' }).click()
      await expect(page.locator('h1')).toHaveText('导航验证')
      await expect
        .poll(async () => (await records(page)).filter((e) => e.name === 'complete').length)
        .toBe(2)
      await page.getByRole('link', { name: '进入目标页' }).click()
      await expect(page.locator('#global-loading')).toBeVisible()
      await page.goBack()
      await expect(page.locator('h1')).toHaveText('导航验证')
      await expect(page.locator('#global-loading')).toBeHidden()
      await page.getByRole('button', { name: '等待关键数据' }).click()
      await expect(page.locator('#global-loading')).toBeVisible()
      const data = page.waitForResponse('**/api/health/ready')
      release()
      await data
      await expect(page.locator('h1')).toHaveText(target)
      await expect(page.locator('#global-loading')).toBeHidden()
      const log = await records(page)
      expect(log.filter((e) => e.name === 'required-chunk')).toHaveLength(1)
      expect(log.filter((e) => e.name === 'complete' && e.heading === target)).toHaveLength(1)
      expect(log.filter((e) => e.name === 'cancelled')).toHaveLength(1)
      expect(new URL(page.url()).pathname).toBe('/lab/slow')
    } finally {
      release()
    }
  })

  for (const fault of ['拒绝', '版本不匹配'] as const) {
    test('必需分包' + fault + '只在已加载外层恢复，首帧结束任务，无循环刷新', async ({ page }) => {
      let loads = 0
      let documents = 0
      page.on('request', (req) => {
        if (req.isNavigationRequest()) documents++
      })
      await page.route(
        '**' + requiredChunk(),
        async (route) => {
          loads++
          if (fault === '拒绝') await route.abort()
          else
            await route.fulfill({
              contentType: 'application/javascript',
              body: "export const revision='old'; export function pageData(){return {title:'旧页面'}}",
            })
        },
        { times: 1 },
      )
      await prepare(page)
      expect(loads).toBe(0)
      await page.getByRole('link', { name: '进入目标页' }).click()
      await settled(page, denied)
      expect(loads).toBe(1)
      expect(documents).toBe(1)
      await fits(page)
      await page.getByRole('button', { name: '重新加载此页' }).click()
      await expect(page.locator('h1')).toHaveText(target)
      await ready(page)
      expect(documents).toBe(2)
    })
  }

  for (const mode of ['超时', '后退取消'] as const) {
    test('必需分包' + mode + '后再返回网络结果，焦点、滚动和任务均保持', async ({ page }) => {
      const chunk = requiredChunk()
      let release!: () => void
      const wait = new Promise<void>((resolve) => {
        release = resolve
      })
      await page.route('**' + chunk, async (route) => {
        await wait
        await route.continue()
      })
      await prepare(page)
      const network = page.waitForRequest('**' + chunk)
      const response = page.waitForResponse('**' + chunk)
      try {
        await page.getByRole('link', { name: '进入目标页' }).click()
        await network
        await expect(page.locator('#global-loading')).toBeVisible()
        expect((await records(page)).map((e) => e.name)).not.toContain('complete')
        await expect(page.locator('h1')).not.toHaveText(target)
        if (mode === '后退取消') {
          await page.goBack()
          const events = await settled(page, '导航验证')
          expect(events.some((e) => e.name === 'cancelled')).toBe(true)
        } else {
          const events = await settled(page, denied)
          expect(
            events.find((e) => e.name === 'complete')!.time - events[0].time,
          ).toBeGreaterThanOrEqual(1198)
          await page.getByRole('link', { name: '返回导航验证' }).click()
          await expect(page.locator('h1')).toHaveText('导航验证')
          await expect
            .poll(async () => (await records(page)).filter((e) => e.name === 'complete').length)
            .toBe(2)
        }
        await page.getByRole('link', { name: '跳到页尾' }).click()
        const end = page.getByRole('link', { name: '从页尾进入' })
        await end.focus()
        await expect(end).toBeFocused()
        const position = await page.evaluate(() => window.scrollY)
        expect(position).toBeGreaterThan(0)
        const before = await records(page)
        release()
        await (await response).finished()
        await page.evaluate(
          () =>
            new Promise<void>((done) =>
              requestAnimationFrame(() => requestAnimationFrame(() => done())),
            ),
        )
        await expect(end).toBeFocused()
        expect(await page.evaluate(() => window.scrollY)).toBe(position)
        expect(await records(page)).toEqual(before)
        await expect(page.locator('h1')).toHaveText('导航验证')
        await expect(page.locator('#global-loading')).toBeHidden()
      } finally {
        release()
      }
    })
  }

  test('程序化导航的关键数据比必需分包期限慢，仍按请求预算交付', async ({ page }) => {
    const requests: string[] = []
    page.on('request', (req) => requests.push(new URL(req.url()).pathname))
    await page.route('**/api/health/ready', async (route) => {
      await new Promise((done) => setTimeout(done, 1550))
      await route.continue()
    })
    await prepare(page)
    await page.getByRole('button', { name: '等待关键数据' }).click()
    await expect(page.locator('#global-loading')).toBeVisible()
    expect((await records(page)).map((e) => e.name)).not.toContain('complete')
    const log = await settled(page, target)
    expect(
      log.find((e) => e.name === 'complete')!.time -
        log.find((e) => e.name === 'required-chunk')!.time,
    ).toBeGreaterThan(1200)
    expect(requests.filter((path) => path === requiredChunk())).toHaveLength(1)
    expect(requests.filter((path) => path === '/api/health/ready')).toHaveLength(1)
  })

  test('后台分包完成即交付，回前台只补可见余额，同页锚点与历史恢复', async ({ page }) => {
    let release!: () => void
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route('**' + requiredChunk(), async (route) => {
      await pending
      await route.continue()
    })
    await prepare(page)
    await page.getByRole('link', { name: '跳到页尾' }).click()
    const end = page.getByRole('link', { name: '从页尾进入' })
    await expect(end).toBeInViewport()
    const position = await page.evaluate(() => window.scrollY)
    expect(await records(page)).toEqual([])
    await end.click()
    await expect(page.locator('#global-loading')).toBeVisible()
    const hiddenAt = await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true })
      document.dispatchEvent(new Event('visibilitychange'))
      return performance.now()
    })
    release()
    await expect(page.locator('h1')).toHaveText(target)
    await expect
      .poll(async () => (await records(page)).find((e) => e.name === 'complete')?.hidden)
      .toBe(true)
    await page.waitForTimeout(620)
    await expect(page.locator('#global-loading')).toBeVisible()
    const restoredAt = await page.evaluate(() => {
      Reflect.deleteProperty(document, 'hidden')
      document.dispatchEvent(new Event('visibilitychange'))
      return performance.now()
    })
    await expect(page.locator('#global-loading')).toBeHidden()
    const log = await records(page)
    const visible =
      hiddenAt -
      log.find((e) => e.name === 'shown')!.time +
      log.find((e) => e.name === 'hidden')!.time -
      restoredAt
    expect(visible).toBeGreaterThanOrEqual(598)
    await page.goBack()
    await expect(end).toBeInViewport()
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(position, 0)
    await page.goForward()
    await expect(page.locator('h1')).toHaveText(target)
    await expect
      .poll(async () => (await records(page)).filter((e) => e.name === 'complete').length)
      .toBe(3)
  })
})

test.describe('真实异常', () => {
  for (const [path, label] of [
    ['/lab/fault-loader', '加载异常'],
    ['/lab/fault-render', '渲染异常'],
    ['/lab/deferred', '延迟数据'],
    ['/lab/local-render', '局部渲染'],
  ] as const) {
    test(label + '校验发头阶段、CSP、局部边界和站内恢复', async ({ page }) => {
      const after = path === '/lab/deferred' || path === '/lab/local-render'
      const renderFailure = path === '/lab/fault-render'
      if (renderFailure) {
        await page.goto(lab)
        await ready(page)
        await page.getByRole('button', { name: /^外观/ }).click()
        await page.getByRole('radio', { name: '深色' }).click()
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      }
      const errors: string[] = []
      const statuses: number[] = []
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text())
      })
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('response', (res) => {
        if (res.request().isNavigationRequest()) statuses.push(res.status())
      })
      const response = (await page.goto(path))!
      const html = await response.text()
      const csp = response.headers()['content-security-policy']
      expect(csp).toContain("frame-ancestors 'none'")
      expect(csp).not.toMatch(/unsafe-|wss?:/)
      const nonce = csp.match(/'nonce-([^']+)'/)?.[1]
      expect(Boolean(nonce)).toBe(true)
      const scripts = Array.from(html.matchAll(/<script\b[^>]*>/g), (m) => m[0])
      expect(scripts.every((tag) => tag.includes('nonce="' + nonce + '"'))).toBe(true)
      expect(scripts.length > 0).toBe(!renderFailure)
      if (renderFailure) {
        // 独立错误页没有接管脚本，在系统浅色下也要直接给出已选的深色首屏。
        const cookie = (await page.context().cookies()).find(
          (c) => c.name === 'vector-lab-web-theme',
        )
        expect(cookie).toBeDefined()
        expect(
          html.includes(cookie!.value) || html.includes(decodeURIComponent(cookie!.value)),
        ).toBe(false)
        expect(response.headers()['cache-control']).toContain('no-store')
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
        await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(6, 7, 10)')
      }
      expect(marker.test(html)).toBe(false)
      expect(html).toContain(after ? '主要内容可用' : '页面发生错误')
      if (!renderFailure) await ready(page)
      expect(statuses).toEqual([after ? 200 : 500])
      if (after) {
        await expect(page.getByRole('alert')).toContainText('详细内容暂不可用')
        await page.getByRole('button', { name: '恢复简要视图' }).click()
        await expect(page.getByText('已恢复简要视图')).toBeVisible()
        await page.getByRole('link', { name: '返回导航验证' }).click()
        await expect(page.locator('h1')).toHaveText('导航验证')
      } else {
        await expect(page.locator('h1')).toHaveText('页面发生错误')
        await expect(page.getByRole('button', { name: /重新加载/ })).toBeVisible()
        await accessible(page)
        await page.getByRole('main').getByRole('link', { name: '返回首页', exact: true }).click()
        await expect(page.locator('h1')).toHaveText('服务运行正常')
      }
      await prepare(page)
      await page.getByRole('link', { name: label }).click()
      await settled(page, after ? '主要内容可用' : '页面发生错误')
      if (after) await expect(page.getByRole('alert')).toContainText('详细内容暂不可用')
      expect(marker.test(await page.content())).toBe(false)
      expect(errors.some((msg) => marker.test(msg))).toBe(false)
    })
  }
  test('延迟数据在安全首段发出后才拒绝，原响应保留 200', async ({ baseURL }) => {
    const response = await fetch(new URL('/lab/deferred', baseURL))
    expect(response.status).toBe(200)
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    const first = decoder.decode((await reader.read()).value, { stream: true })
    expect(first.includes('主要内容可用')).toBe(true)
    expect(first.includes('详细内容不可用')).toBe(false)
    let rest = ''
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      rest += decoder.decode(chunk.value, { stream: true })
    }
    expect(rest.includes('详细内容不可用')).toBe(true)
    expect(marker.test(first + rest)).toBe(false)
  })
})
