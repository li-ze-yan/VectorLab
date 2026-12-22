import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { setTimeout as wait } from 'node:timers/promises'
import { expect, test } from '@playwright/test'
import { accessible, ready, fits } from './common'

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('本地测试端口不可用')
  return String(address.port)
}

// A real production Web process and a local, deterministic upstream. Browser interception
// alone cannot prove the number of direct SSR requests or exercise late upstream failures.
test('同一浏览器真实 503 接管、超时、显式重试、历史恢复和重新导航', async ({ page }) => {
  const token = randomUUID()
  const calls: string[] = []
  const marker = randomUUID()
  const updatedAt = Date.now()
  const cookie = {
    name: 'vector-lab-web-theme',
    value: encodeURIComponent(
      JSON.stringify({
        version: 1,
        data: { theme: 'dark' },
        updatedAt,
        expiresAt: updatedAt + 86400000,
        marker,
      }),
    ),
  }
  let exposed = false
  let status = 200
  let delay = 0
  const upstream = createServer(async (req, res) => {
    exposed ||= req.headers.cookie !== undefined || JSON.stringify(req.headers).includes(marker)
    const id = 'request-' + (calls.length + 1)
    const internal = req.headers['x-ssr-token']
    const client = req.headers['x-client-id']
    if (internal === token && client) calls.push('SSR')
    else if (internal === undefined && client === undefined) calls.push('browser')
    else calls.push('unexpected identity')
    const code = status
    if (delay) await wait(delay)
    if (res.destroyed) return
    res.writeHead(code, {
      'content-type': 'application/json',
      'x-request-id': id,
      'cache-control': 'no-store',
    })
    res.end(
      JSON.stringify({
        status: code === 200 ? 'ok' : 'unavailable',
        version: '</script><private-fixture>',
      }),
    )
  })
  const endpoint = 'http://127.0.0.1:' + (await listen(upstream))
  const reserve = createServer()
  const port = await listen(reserve)
  await new Promise<void>((resolve) => reserve.close(() => resolve()))
  const origin = 'http://127.0.0.1:' + port
  const web = spawn(process.execPath, ['serve.mjs'], {
    cwd: new URL('../apps/web/', import.meta.url),
    env: {
      HOST: '127.0.0.1',
      PORT: port,
      API_ORIGIN: endpoint,
      SSR_TOKEN: token,
      NODE_ENV: 'production',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  for (const stream of [web.stdout, web.stderr]) {
    let tail = ''
    stream.setEncoding('utf8').on('data', (chunk: string) => {
      const text = tail + chunk
      exposed ||= text.includes(marker)
      tail = text.slice(1 - marker.length)
    })
  }
  try {
    await page.context().addCookies([{ ...cookie, url: origin }])
    await expect
      .poll(async () => {
        try {
          const response = await fetch(origin + '/version.txt')
          await response.body?.cancel()
          return response.headers.get('cache-control')
        } catch {
          return null
        }
      })
      .toContain('must-revalidate')
    const checkDocument = async (code: number) => {
      const response = await page.goto(origin)
      expect((await response!.request().headerValue('cookie'))?.includes(marker)).toBe(true)
      expect(response?.status()).toBe(code)
      expect(JSON.stringify(response!.headers()).includes(marker)).toBe(false)
      expect(response?.headers()['cache-control']).toBe('no-store')
      expect(response?.headers()['content-security-policy']).not.toMatch(/unsafe-|blob:/)
      expect(
        await page.evaluate(() =>
          Boolean(
            document.querySelector<HTMLLinkElement>('link[rel=stylesheet]')?.sheet?.cssRules.length,
          ),
        ),
      ).toBe(true)
      const html = await response!.text()
      for (const value of [
        token,
        marker,
        endpoint,
        'private-fixture',
        'readiness',
        'queryHash',
        'queryKey',
      ])
        expect(html.includes(value)).toBe(false)
      await ready(page)
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await page.evaluate(() => {
        window.dispatchEvent(new Event('focus'))
        window.dispatchEvent(new Event('online'))
      })
      await expect(page.locator('h1')).toHaveText(code === 200 ? '服务运行正常' : '服务暂不可用')
      await fits(page)
    }
    await checkDocument(200)
    expect(calls).toEqual(['SSR'])
    status = 503
    delay = 250
    await checkDocument(503)
    await expect(page).not.toHaveTitle(/运行正常/)
    await accessible(page)
    await expect(page.getByText('请求编号 request-2')).toBeVisible()
    expect(calls).toEqual(['SSR', 'SSR'])
    status = 200
    const response = page.waitForResponse(origin + '/api/health/ready')
    await page.getByRole('button', { name: '重试' }).evaluate((button) => {
      for (let i = 0; i < 3; i++) (button as HTMLButtonElement).click()
    })
    const retry = await response
    expect(retry.headers()['cache-control']).toBe('no-store')
    expect(await retry.request().headerValue('cookie')).toBeNull()
    await expect(page.locator('h1')).toHaveText('服务运行正常')
    expect(calls).toEqual(['SSR', 'SSR', 'browser'])
    status = 503
    await page.evaluate(() => {
      for (let i = 0; i < 2; i++)
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    })
    await expect(page.locator('h1')).toHaveText('正在检查服务')
    await expect(page.locator('h1')).toHaveText('服务暂不可用')
    expect(calls).toHaveLength(4)
    expect((await page.goto(origin + '/missing'))?.status()).toBe(404)
    await ready(page)
    expect(calls).toHaveLength(4)
    status = 200
    await page.getByRole('main').getByRole('link', { name: '返回首页', exact: true }).click()
    await expect(page.locator('h1')).toHaveText('正在检查服务')
    await expect(page.locator('h1')).toHaveText('服务运行正常')
    expect(calls).toHaveLength(5)
    delay = 3400
    await checkDocument(503)
    delay = 0
    await checkDocument(200)
    expect(calls).toEqual(['SSR', 'SSR', 'browser', 'browser', 'browser', 'SSR', 'SSR'])
    // 直达入口会带上站点 Cookie，实际代理出站仍须隔离，成功和故障都不能缓存或回显。
    for (status of [200, 503]) {
      for (const path of ['/api/health/live', '/api/health/ready']) {
        for (const method of ['GET', 'HEAD']) {
          for (const include of [true, false]) {
            const before = calls.length
            const probe = await fetch(origin + path, {
              method,
              headers: include ? { Cookie: cookie.name + '=' + cookie.value } : {},
            })
            expect(probe.status).toBe(status)
            expect(probe.headers.get('cache-control')).toBe('no-store')
            expect(probe.headers.get('x-content-type-options')).toBe('nosniff')
            expect(probe.headers.get('content-type')).toContain('application/json')
            expect(JSON.stringify([...probe.headers]).includes(marker)).toBe(false)
            const body = await probe.text()
            expect(body.includes(marker)).toBe(false)
            if (method === 'HEAD') expect(body).toBe('')
            else expect(JSON.parse(body).status).toBe(status === 200 ? 'ok' : 'unavailable')
            expect(calls.slice(before)).toEqual(['browser'])
          }
        }
      }
    }
  } finally {
    if (web.exitCode === null && !web.signalCode) {
      const exited = once(web, 'close')
      web.kill()
      await exited
    }
    upstream.closeAllConnections()
    upstream.close()
  }
  expect(exposed).toBe(false)
})

test('检查期间离线并恢复历史页，终止旧请求并保留手动重试', async ({ page, context }) => {
  await page.goto('/')
  await ready(page)
  let release!: () => void
  const hold = new Promise<void>((done) => {
    release = done
  })
  await page.route(
    '**/api/health/ready',
    async (route) => {
      await hold
      await route.abort()
    },
    { times: 1 },
  )
  const started = page.waitForRequest('**/api/health/ready')
  const button = page.locator('main button')
  await button.click()
  try {
    await started
    await expect(button).toHaveAttribute('aria-busy', 'true')
    await context.setOffline(true)
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    })
    await expect(page.locator('h1')).toHaveText('暂时无法确认')
    await expect(button).toBeEnabled()
  } finally {
    release()
    await context.setOffline(false)
  }
  await button.press('Enter')
  await expect(page.locator('h1')).toHaveText('服务运行正常')
})

test('脚本授权与异步异常去重，不泄露异常正文', async ({ page }) => {
  const messages: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') messages.push(message.text())
  })
  await page.goto('/')
  await ready(page)
  expect(
    await page.evaluate(() => {
      const script = document.createElement('script')
      script.textContent = 'document.body.dataset.unauthorized="true"'
      document.head.append(script)
      return document.body.dataset.unauthorized
    }),
  ).toBeUndefined()
  await page.getByRole('button', { name: '重新检查' }).click()
  await expect(page.getByRole('button', { name: '重新检查' })).toBeEnabled()
  await page.evaluate(() => {
    const error = new Error('private-fixture')
    window.dispatchEvent(new ErrorEvent('error', { error }))
    window.dispatchEvent(
      new PromiseRejectionEvent('unhandledrejection', {
        reason: error,
        promise: Promise.resolve(),
      }),
    )
  })
  await expect(page.getByRole('alert')).toHaveCount(1)
  await expect(page.locator('#startup-failure')).toBeVisible()
  await expect(page.locator('body')).not.toContainText('private-fixture')
  expect(messages.some((value) => value.includes('private-fixture'))).toBe(false)
  await expect(page.locator('h1')).toHaveText('服务运行正常')
})
