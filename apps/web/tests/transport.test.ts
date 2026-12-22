import { once } from 'node:events'
import { createServer, type RequestListener } from 'node:http'

import { getRequestListener } from '@hono/node-server'
import { createApiClient } from '@vector-lab/api-client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAppContext } from '../src/app-context'
import { bindTransport } from '../src/transport'
import { publicProbe, serverOptions } from '../src/transport.server'

vi.mock('@tanstack/react-start/server', () => ({ getRequestHeader: () => 'ssr-fixture' }))

const ready = '/api/health/ready'
const live = '/api/health/live'
const origin = 'https://api.example.invalid'
const headers = {
  'cache-control': 'no-store',
  'content-type': 'application/json',
  'x-request-id': 'probe-1',
  'x-internal': 'private-fixture',
  'set-cookie': 'session=private-fixture',
  'retry-after': '12',
}
const spoofed = {
  'x-ssr-token': 'example-untrusted',
  'x-monitor-token': 'example-untrusted',
  'x-client-id': 'untrusted',
  'x-vector-client': 'untrusted',
  'x-forwarded-for': 'untrusted',
  'x-request-id': 'untrusted',
  authorization: 'Bearer untrusted',
  cookie: 'session=untrusted; vector-lab-web-theme=example-theme-marker',
  'if-none-match': '*',
  'if-modified-since': 'Wed, 21 Oct 2037 07:28:00 GMT',
  'x-private': 'untrusted',
}
const ok = { status: 'ok', version: '1.0.0' }
const unavailable = { status: 'unavailable' }

function request(
  path: string,
  method: string,
  extra?: Record<string, string>,
  signal?: AbortSignal,
) {
  return new Request('https://web.example.invalid' + path, {
    method,
    headers: { ...spoofed, ...extra },
    signal,
  })
}

async function listen(listener: RequestListener) {
  const server = createServer(listener).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('无法启动测试服务')
  return {
    url: 'http://127.0.0.1:' + address.port,
    async close() {
      server.closeAllConnections()
      await new Promise<void>((done) => server.close(() => done()))
    },
  }
}

async function check(response: Response, method: string, status: number, id = true) {
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('content-type')).toMatch(/^application\/json\b/)
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(response.headers.get('x-request-id')).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
  expect(response.headers.get('x-request-id') === 'probe-1').toBe(id)
  expect(response.headers.has('set-cookie')).toBe(false)
  expect(response.headers.has('x-internal')).toBe(false)
  if (method === 'HEAD') {
    expect(response.body).toBeNull()
    expect(await response.text()).toBe('')
  } else expect(await response.json()).toEqual(status === 200 ? ok : unavailable)
}

beforeEach(() => {
  vi.stubEnv('API_ORIGIN', origin)
  vi.stubEnv('SSR_TOKEN', 'example-ssr-fixture-token')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('非法源地址只影响探测，路由创建可继续，任何请求都不发出', async () => {
  const send = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', send)
  for (const source of [
    'invalid',
    'ftp://example.invalid',
    'https://user@example.invalid',
    origin + '/path/..',
    origin + '?',
    origin + '#fragment',
  ]) {
    vi.stubEnv('API_ORIGIN', source)
    const app = createAppContext(serverOptions())
    try {
      await expect(app.checkHealth()).resolves.toMatchObject({ state: 'unavailable' })
      for (const path of [ready, live]) {
        for (const method of ['GET', 'HEAD'])
          await check(await publicProbe(request(path, method), path), method, 503, false)
      }
    } finally {
      app.dispose()
    }
  }
  expect(send).not.toHaveBeenCalled()
})

it('其他路径、方法和声明正文的探测均在代理入口拒绝，上游零调用', async () => {
  const send = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', send)
  for (const path of ['/api', '/api/private', ready + '/', live + '/other', '/api/health/%6cive']) {
    for (const method of ['GET', 'HEAD', 'POST']) {
      const result = await publicProbe(request(path, method), path)
      expect(result.status).toBe(404)
      expect(result.body).toBeNull()
    }
  }
  for (const path of [ready, live]) {
    for (const method of ['POST', 'PUT', 'PATCH', 'OPTIONS', 'DELETE']) {
      const result = await publicProbe(request(path, method), path)
      expect(result.status).toBe(405)
      expect(result.headers.get('allow')).toBe('GET, HEAD')
    }
    for (const method of ['GET', 'HEAD']) {
      for (const [name, value] of [
        ['content-length', '1'],
        ['transfer-encoding', 'chunked'],
      ]) {
        const result = await publicProbe(request(path, method, { [name]: value }), path)
        expect(result.status).toBe(400)
        expect(result.body).toBeNull()
      }
      const aborted = AbortSignal.abort()
      await expect(publicProbe(request(path, method, {}, aborted), path)).rejects.toMatchObject({
        name: 'AbortError',
      })
    }
  }
  expect(send).not.toHaveBeenCalled()
})

describe.each([live, ready])('%s', (path) => {
  const endpoint = path === live ? 'getLiveness' : 'getReadiness'

  it.each([200, 503])('主动探测在受控装配层省略同源凭据，响应 %i 不追加请求', async (status) => {
    const send = vi.fn<typeof fetch>(async () =>
      Response.json(status === 200 ? ok : unavailable, { status, headers }),
    )
    const probe = bindTransport({ fetch: send, headers: spoofed })[endpoint]
    await expect(probe({ credentials: 'include' } as never)).rejects.toMatchObject({
      kind: 'validation',
    })
    expect(send).not.toHaveBeenCalled()
    if (status === 200) await expect(probe()).resolves.toMatchObject(ok)
    else await expect(probe()).rejects.toMatchObject({ kind: 'http', status })
    expect(send).toHaveBeenCalledOnce()
    const [input, init] = send.mock.calls[0]
    expect(input).toBe(path)
    expect(init).toMatchObject({
      method: 'GET',
      mode: 'same-origin',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
    })
    expect(Object.fromEntries(new Headers(init?.headers))).toEqual({})
  })

  it('真实 HTTP 直连与代理分开判定 503，代理只发一次无身份 GET 并重建响应', async () => {
    let status = 200
    const calls: Array<{ method?: string; url?: string; headers: Record<string, unknown> }> = []
    const api = await listen((req, res) => {
      calls.push({ method: req.method, url: req.url, headers: req.headers })
      res.writeHead(status, headers)
      res.end(JSON.stringify(status === 200 ? ok : unavailable))
    })
    vi.stubEnv('API_ORIGIN', api.url)
    vi.stubEnv('DEV', false)
    const web = await listen(
      getRequestListener((incoming) => publicProbe(incoming, new URL(incoming.url).pathname), {
        overrideGlobalObjects: false,
      }),
    )
    try {
      const direct = bindTransport(serverOptions())[endpoint]
      const proxy = createApiClient({ baseUrl: web.url }, 'proxy')[endpoint]
      for (status of [200, 503]) {
        if (status === 200) await expect(direct()).resolves.toEqual({ ...ok, requestId: 'probe-1' })
        else
          await expect(direct()).rejects.toMatchObject({
            kind: path === live ? 'validation' : 'http',
            status,
          })
        expect(calls).toHaveLength(1)
        const upstream = calls.pop()!.headers
        expect(upstream).not.toHaveProperty('cookie')
        expect(upstream).toMatchObject({
          'x-ssr-token': 'example-ssr-fixture-token',
          'x-client-id': 'ssr-fixture',
        })
        for (const method of ['GET', 'HEAD']) {
          const response = await fetch(web.url + path + '?private=untrusted', {
            method,
            headers: spoofed,
          })
          await check(response, method, status)
          if (status === 503)
            expect(response.headers.get('retry-after')).toBe(path === ready ? '12' : null)
          expect(calls).toHaveLength(1)
          const sent = calls.pop()!
          expect(sent).toMatchObject({ method: 'GET', url: path })
          for (const name of Object.keys(spoofed)) expect(sent.headers).not.toHaveProperty(name)
        }
        if (status === 200) await expect(proxy()).resolves.toEqual({ ...ok, requestId: 'probe-1' })
        else await expect(proxy()).rejects.toMatchObject({ kind: 'http', status })
        expect(calls).toHaveLength(1)
        calls.pop()
      }
    } finally {
      await web.close()
      await api.close()
    }
  })

  it('直连保留故障类型，代理 GET 与 HEAD 校验正文且不透传错误和非法头', async () => {
    const scenarios: Array<[string, () => Response, boolean?]> = [
      ['validation', () => Response.json(ok, { status: 201, headers })],
      ['validation', () => Response.json(unavailable, { headers })],
      ['validation', () => Response.json({ ...ok, version: 1 }, { headers })],
      ['validation', () => Response.json({ ...ok, internal: 'private-fixture' }, { headers })],
      ['validation', () => Response.json(ok, { status: 503, headers })],
      [
        'validation',
        () =>
          Response.json({ ...unavailable, internal: 'private-fixture' }, { status: 503, headers }),
      ],
      [
        'validation',
        () => Response.json({ code: 'ERROR', detail: 'private-fixture' }, { status: 500, headers }),
      ],
      ['parse', () => new Response('private-fixture', { headers })],
      [
        'network',
        () => {
          throw new TypeError('private-fixture')
        },
        false,
      ],
      [
        'network',
        () =>
          new Response(
            new ReadableStream({
              start(stream) {
                stream.error(new TypeError('private-fixture'))
              },
            }),
            { headers },
          ),
      ],
    ]
    for (const [name, value] of [
      ['cache-control', 'private'],
      ['cache-control', ''],
      ['content-type', 'text/plain'],
      ['content-type', ''],
      ['x-request-id', 'invalid id'],
      ['x-request-id', 'x'.repeat(65)],
      ['x-request-id', ''],
    ]) {
      for (const status of [200, 503]) {
        scenarios.push([
          'validation',
          () => {
            const response = Response.json(status === 200 ? ok : unavailable, { status, headers })
            if (value) response.headers.set(name, value)
            else response.headers.delete(name)
            return response
          },
          name !== 'x-request-id',
        ])
      }
    }
    for (const [kind, response, hasId = true] of scenarios) {
      const send = vi.fn<typeof fetch>(async () => response())
      vi.stubGlobal('fetch', send)
      const direct = createApiClient(serverOptions())[endpoint]
      const error: unknown = await direct().catch((error: unknown) => error)
      expect(error).toMatchObject({ kind, requestId: hasId ? 'probe-1' : undefined })
      expect(String(error) + JSON.stringify(error)).not.toContain('private-fixture')
      for (const method of ['GET', 'HEAD']) {
        const result = await publicProbe(request(path, method), path)
        await check(result, method, 503, hasId)
        expect(result.headers.has('retry-after')).toBe(false)
      }
      expect(send).toHaveBeenCalledTimes(3)
    }
  })

  it.each(['GET', 'HEAD'])(
    '%s 只允许受信来源、零长度、受审的 Retry-After 数字格式',
    async (method) => {
      for (const value of ['0', '123456', '1234567', '-1', '1.2', '1, 2', 'private-fixture']) {
        const send = vi.fn<typeof fetch>(async () =>
          Response.json(unavailable, {
            status: 503,
            headers: { ...headers, 'retry-after': value },
          }),
        )
        vi.stubGlobal('fetch', send)
        const result = await publicProbe(request(path, method, { 'content-length': '0' }), path)
        await check(result, method, 503)
        expect(result.headers.get('retry-after')).toBe(
          path === ready && ['0', '123456'].includes(value) ? value : null,
        )
        expect(send).toHaveBeenCalledOnce()
        const [input, init] = send.mock.calls[0]
        expect(input).toBe(origin + path)
        expect(init).toMatchObject({
          method: 'GET',
          redirect: 'error',
          credentials: 'omit',
          cache: 'no-store',
        })
        expect(Object.fromEntries(new Headers(init?.headers))).toEqual({})
      }
    },
  )

  it.each(['headers', 'body'])(
    '直连与代理共用 3 秒总期限，等待 %s 时超时或断开均终止上游',
    async (phase) => {
      vi.useFakeTimers()
      for (const method of ['direct', 'GET', 'HEAD']) {
        for (const abort of [false, true]) {
          const cancelled = vi.fn()
          let reply!: (value: Response) => void
          const send = vi.fn<typeof fetch>(
            () =>
              new Promise((resolve) => {
                reply = resolve
              }),
          )
          vi.stubGlobal('fetch', send)
          const controller = new AbortController()
          const { signal } = controller
          const direct = method === 'direct'
          const task = direct
            ? createApiClient(serverOptions())[endpoint]({ signal })
            : publicProbe(request(path, method, {}, signal), path)
          const result = task.catch((error: unknown) => error)
          await vi.advanceTimersByTimeAsync(700)
          if (phase === 'body')
            reply(new Response(new ReadableStream({ cancel: cancelled }), { headers }))
          await vi.advanceTimersByTimeAsync(abort ? 300 : 2299)
          const upstream = send.mock.calls[0][1]!.signal!
          expect(upstream.aborted).toBe(false)
          if (abort) controller.abort('private-fixture')
          else await vi.advanceTimersByTimeAsync(1)
          if (direct) expect(await result).toMatchObject({ kind: abort ? 'cancelled' : 'timeout' })
          else if (abort) expect(await result).toMatchObject({ name: 'AbortError' })
          else await check((await result) as Response, method, 503, phase === 'body')
          expect(upstream.aborted).toBe(true)
          if (phase === 'headers') {
            reply(new Response(new ReadableStream({ cancel: cancelled }), { headers }))
            await vi.advanceTimersByTimeAsync(0)
          }
          expect(cancelled).toHaveBeenCalledOnce()
          expect(send).toHaveBeenCalledOnce()
          expect(vi.getTimerCount()).toBe(0)
        }
      }
    },
  )
})
