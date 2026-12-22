import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { expect, test } from '@playwright/test'

const host = '127.0.0.1'

async function listen(server: Server) {
  server.listen(0, host)
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('本地测试端口不可用')
  return String(address.port)
}

// Node 可能静默丢弃对已关闭连接的写入。在隔离子进程观察真实写操作，
// 只报告是否迟写，不记录请求、响应、异常内容或地址。
const observer = `
  import { subscribe } from 'node:diagnostics_channel'
  subscribe('http.server.request.start', ({ response }) => {
    for (const name of ['writeHead', 'write', 'end']) {
      const write = response[name]
      response[name] = function (...args) {
        if (this.destroyed || this.writableEnded) process.stderr.write('late response')
        return write.apply(this, args)
      }
    }
  })
`

test('公开探测断开时终止上游，等待响应头与读体均无二次回写或异常输出', async () => {
  let phase: 'headers' | 'body' | 'ok' = 'headers'
  let closed = 0
  const calls: string[] = []
  const upstream = createServer((req, res) => {
    calls.push(req.method + ' ' + req.url)
    res.on('close', () => {
      if (!res.writableFinished) closed++
    })
    if (phase === 'headers') return
    res.writeHead(200, {
      'content-type': 'application/json',
      'x-request-id': 'probe-id',
      'cache-control': 'no-store',
    })
    if (phase === 'ok') res.end('{"status":"ok"}')
    else res.write('{"status":"')
  })
  const endpoint = 'http://' + host + ':' + (await listen(upstream))
  const reserve = createServer()
  const port = await listen(reserve)
  await new Promise<void>((done) => reserve.close(() => done()))
  const origin = 'http://' + host + ':' + port
  const web = spawn(
    process.execPath,
    ['--import', 'data:text/javascript,' + encodeURIComponent(observer), 'serve.mjs'],
    {
      cwd: new URL('../apps/web/', import.meta.url),
      env: { HOST: host, PORT: port, API_ORIGIN: endpoint, NODE_ENV: 'production' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  let output = 0
  web.stdout.on('data', () => output++)
  web.stderr.on('data', () => output++)
  const live = '/api/health/live'
  const ready = '/api/health/ready'
  const cases = [live, ready].flatMap((path) => ['GET', 'HEAD'].map((method) => ({ path, method })))
  try {
    await expect
      .poll(async () => {
        try {
          const response = await fetch(origin + '/version.txt')
          await response.body?.cancel()
          return response.status
        } catch {
          return null
        }
      })
      .toBe(200)
    for (phase of ['headers', 'body'] as const) {
      const expected = calls.length + cases.length
      const controller = new AbortController()
      const pending = Promise.allSettled(
        cases.map(({ path, method }) =>
          fetch(origin + path, { method, signal: controller.signal }),
        ),
      )
      await expect.poll(() => calls.length, { timeout: 1500 }).toBe(expected)
      controller.abort()
      for (const result of await pending)
        expect(result).toMatchObject({ status: 'rejected', reason: { name: 'AbortError' } })
      await expect.poll(() => closed, { timeout: 1500 }).toBe(expected)
      expect(calls.slice(-cases.length).sort()).toEqual(
        cases.map(({ path }) => 'GET ' + path).sort(),
      )
    }
    phase = 'ok'
    const response = await fetch(origin + live)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok' })
    expect(calls).toHaveLength(2 * cases.length + 1)
  } finally {
    upstream.closeAllConnections()
    upstream.close()
    if (web.exitCode === null && !web.signalCode) {
      const exited = once(web, 'close')
      web.kill()
      await exited
    }
  }
  expect(output).toBe(0)
})
