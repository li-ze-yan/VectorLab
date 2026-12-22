import { createTransport, type Transport } from '@vector-lab/http'
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'

import { bindApiClient, requestJson } from '../src/endpoints.js'
import {
  ApiError,
  createApiClient,
  getLiveness,
  getReadiness,
  type RequestOptions,
} from '../src/index.js'

const remote = 'https://api.example.invalid'
const headers = { 'x-request-id': 'request-1', 'cache-control': 'no-store' }
const success = { status: 'ok', version: '1.0.0' }
const unavailable = { status: 'unavailable' }
const isText = (value: unknown): value is string => typeof value === 'string'
function reply(status: number, data: unknown) {
  return vi.fn<typeof fetch>(async () => Response.json(data, { status, headers }))
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe.each(['', remote])('绑定的契约客户端 %s', (baseUrl) => {
  it('真实端点路径和类型严格保留，顶层兼容入口固定同源', async () => {
    const send = reply(200, success)
    const client = createApiClient({ baseUrl, fetch: send })
    for (const [read, path] of [
      [client.getReadiness, 'ready'],
      [client.getLiveness, 'live'],
    ] as const) {
      const result = await read()
      expectTypeOf(result.status).toEqualTypeOf<'ok'>()
      expectTypeOf(result.version).toEqualTypeOf<string | undefined>()
      expect(result).toEqual({ ...success, requestId: 'request-1' })
      expect(send).toHaveBeenLastCalledWith(
        baseUrl + '/api/health/' + path,
        expect.objectContaining({ cache: 'no-store', redirect: 'error' }),
      )
    }
    vi.stubGlobal('fetch', send)
    await getReadiness()
    expect(send).toHaveBeenLastCalledWith('/api/health/ready', expect.anything())
    await getLiveness()
    expect(send).toHaveBeenLastCalledWith('/api/health/live', expect.anything())
    expect(Object.keys(client).sort()).toEqual(['getLiveness', 'getReadiness'])
  })

  it('协议内 503 与畸形状态或正文分别失败，直连 live 不接受 503', async () => {
    const send = reply(503, unavailable)
    const client = createApiClient({ baseUrl, fetch: send })
    await expect(client.getReadiness()).rejects.toMatchObject({
      kind: 'http',
      status: 503,
      requestId: 'request-1',
    })
    expect(send).toHaveBeenCalledOnce()
    await expect(client.getLiveness()).rejects.toMatchObject({
      kind: baseUrl ? 'validation' : 'http',
      status: 503,
    })
    expect(send).toHaveBeenCalledTimes(2)
    for (const [status, body] of [
      [200, { ...success, private: true }],
      [200, unavailable],
      [200, { status: 'ok', version: 1 }],
      [201, success],
      [503, success],
      [503, { ...unavailable, debug: true }],
      [503, { code: 'BUSY', message: 'not a probe' }],
      [429, unavailable],
    ] as const) {
      for (const read of Object.values(createApiClient({ baseUrl, fetch: reply(status, body) })))
        await expect(read()).rejects.toMatchObject({
          kind: 'validation',
          status,
          requestId: 'request-1',
        })
    }
  })

  it('成功与失败都要核验必要头，无效编号不会传给调用者', async () => {
    for (const [key, value] of [
      ['x-request-id', ''],
      ['x-request-id', 'bad id'],
      ['x-request-id', 'x'.repeat(65)],
      ['cache-control', ''],
      ['cache-control', 'public'],
      ['content-type', 'text/plain'],
      ['content-type', ''],
    ]) {
      for (const status of [200, 503]) {
        const fetch = async () => {
          const response = await reply(status, status === 200 ? success : unavailable)('')
          if (value) response.headers.set(key, value)
          else response.headers.delete(key)
          return response
        }
        await expect(createApiClient({ baseUrl, fetch }).getReadiness()).rejects.toMatchObject({
          kind: 'validation',
          status,
          requestId: key === 'x-request-id' ? undefined : 'request-1',
        })
      }
    }
  })

  it('动态越权选项对真实和替代传输均零调用', async () => {
    const send = reply(200, success)
    const transport = vi.fn<Transport>()
    const abort = new AbortController()
    const fake = bindApiClient(transport, baseUrl ? 'direct' : 'proxy')
    const real = createApiClient({ baseUrl, fetch: send })
    const forbidden = { signal: abort.signal, baseUrl: remote }
    // @ts-expect-error 别名也不得向已绑定端点传入地址。
    await expect(real.getReadiness(forbidden)).rejects.toMatchObject({ kind: 'validation' })
    for (const value of [
      { fetch: send },
      { headers },
      { timeoutMs: 12 },
      { credentials: 'include' },
      { redirect: 'follow' },
      { signal: 4 },
      { remainingMs: Number.NaN },
      { [Symbol('test')]: 1 },
      Object.create({ headers }),
      Object.defineProperty({}, 'signal', {
        get() {
          throw new Error('private')
        },
      }),
    ]) {
      const task = value as RequestOptions
      for (const client of [real, fake]) {
        await expect(client.getReadiness(task)).rejects.toMatchObject({ kind: 'validation' })
        await expect(client.getLiveness(task)).rejects.toMatchObject({ kind: 'validation' })
      }
      await expect(requestJson(transport, '/api/fixture', isText, task)).rejects.toMatchObject({
        kind: 'validation',
      })
    }
    expect(transport).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('普通接口优先处理解析与校验错误，保留安全分类、状态和编号', async () => {
    const read = (fetch: typeof globalThis.fetch) =>
      requestJson(createTransport({ baseUrl, fetch }), '/api/fixture', isText)
    const error = { code: 'BUSY', message: 'private-data' }
    await expect(read(reply(200, 'text'))).resolves.toEqual({
      data: 'text',
      requestId: 'request-1',
    })
    for (const [kind, send, status] of [
      ['business', reply(200, error), 200],
      ['http', reply(502, error), 502],
      ['validation', reply(503, { ...error, debug: 'private-data' }), 503],
      ['validation', reply(200, {}), 200],
      ['parse', async () => new Response('<html>private-data', { status: 502, headers }), 502],
      [
        'network',
        async () => {
          throw new TypeError('private-data')
        },
        undefined,
      ],
      [
        'unknown',
        async () => {
          throw new Error('private-data')
        },
        undefined,
      ],
    ] as const) {
      const caught: unknown = await read(send).catch((err: unknown) => err)
      expect(caught).toBeInstanceOf(ApiError)
      expect(caught).toMatchObject({
        kind,
        status,
        requestId: status ? 'request-1' : undefined,
        code: ['business', 'http'].includes(kind) ? 'BUSY' : undefined,
      })
      expect(String(caught) + JSON.stringify(caught)).not.toContain('private-data')
    }
  })

  it('429 仅交付有效的最早重试时间，其他故障不污染重试判定', async () => {
    vi.useFakeTimers()
    for (const [status, after, data, kind, delay] of [
      [429, '3', { code: 'RATE_LIMITED', message: 'test' }, 'http', 3000],
      [429, 'invalid', { code: 'RATE_LIMITED', message: 'test' }, 'http', undefined],
      [429, '2', {}, 'validation', undefined],
      [503, '2', { code: 'BUSY', message: 'test' }, 'http', undefined],
    ] as const) {
      const fetch = vi.fn(async () =>
        Response.json(data, { status, headers: { ...headers, 'Retry-After': after } }),
      )
      await expect(
        requestJson(createTransport({ baseUrl, fetch }), '/api/fixture', isText),
      ).rejects.toMatchObject({ kind, status, retryAt: delay ? Date.now() + delay : undefined })
      expect(fetch).toHaveBeenCalledOnce()
    }
  })
})

it('浏览器与两个并发 SSR 实例只取各自必要的头', async () => {
  const send = reply(200, success)
  const clients = ['', 'first', 'second'].map((name) =>
    createApiClient({
      fetch: send,
      baseUrl: name ? 'https://' + name + '.example.invalid' : '',
      headers: {
        'x-ssr-token': name || 'private',
        'x-client-id': name || 'private',
        cookie: 'private',
        authorization: 'private',
        'x-forwarded-for': 'private',
      },
    }),
  )
  await Promise.all(clients.map((client) => client.getReadiness()))
  expect(send).toHaveBeenCalledTimes(3)
  expect(
    send.mock.calls.map(([input, init]) => [input, Object.fromEntries(new Headers(init?.headers))]),
  ).toEqual([
    ['/api/health/ready', {}],
    ...['first', 'second'].map((name) => [
      'https://' + name + '.example.invalid/api/health/ready',
      { 'x-client-id': name, 'x-ssr-token': name },
    ]),
  ])
})

it('主动取消与短期限各自生效，探测与普通请求不能延长总预算', async () => {
  vi.useFakeTimers()
  const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise(() => {}))
  const controller = new AbortController()
  const client = createApiClient({ fetch })
  const pending = client.getReadiness({ signal: controller.signal })
  controller.abort()
  await expect(pending).rejects.toMatchObject({ kind: 'cancelled' })
  await expect(client.getReadiness({ signal: controller.signal })).rejects.toMatchObject({
    kind: 'cancelled',
  })
  await expect(client.getLiveness({ remainingMs: 0 })).rejects.toMatchObject({ kind: 'timeout' })
  expect(fetch).toHaveBeenCalledOnce()
  for (const [call, ms] of [
    [() => client.getReadiness({ remainingMs: 7 }), 7],
    [() => client.getLiveness({ remainingMs: 20_000 }), 3_000],
    [
      () =>
        requestJson(createTransport({ fetch }), '/api/fixture', isText, { remainingMs: 40_000 }),
      15_000,
    ],
  ] as const) {
    const check = expect(call()).rejects.toMatchObject({ kind: 'timeout' })
    await vi.advanceTimersByTimeAsync(ms - 1)
    expect(fetch.mock.calls.at(-1)?.[1]?.signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await check
    expect(fetch.mock.calls.at(-1)?.[1]?.signal?.aborted).toBe(true)
  }
  expect(fetch).toHaveBeenCalledTimes(4)
  expect(vi.getTimerCount()).toBe(0)
})
