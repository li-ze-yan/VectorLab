import { afterEach, describe, it, expect, vi } from 'vitest'
import { ApiError } from '@vector-lab/api-client'
import { defineQuery, defineRequest, loadQuery, queryKey } from '@vector-lab/query'
import { createAppContext } from '../src/app-context'
import { documentHeaders } from '../src/security.server'
import { publicProbe } from '../src/transport.server'

vi.mock('@tanstack/react-start/server', () => ({ getRequestHeader: () => undefined }))
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const headers = { 'cache-control': 'no-store', 'x-request-id': 'safe-123' }
const success = () => Response.json({ status: 'ok' }, { headers })
const failure = () => Response.json({ status: 'unavailable' }, { status: 503, headers })
const stalled: typeof fetch = (_, init) =>
  new Promise((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
  })

it('装配层只允许受控 API 错误触发普通 GET 重试，探测和未知异常不重放', async () => {
  vi.useFakeTimers()
  const send = vi.fn<typeof fetch>(async () => failure())
  const app = createAppContext({ fetch: send })
  const run = (name: string, error: unknown) => {
    const execute = vi.fn(async () => {
      throw error
    })
    const request = defineRequest({
      endpoint: name,
      contract: 'v1',
      method: 'GET',
      replay: true,
      execute,
    })
    const definition = defineQuery({ key: queryKey('test', name), request })
    return { execute, done: loadQuery(app.client, definition).catch((cause) => cause) }
  }
  try {
    const trusted = run('trusted', new ApiError('http', 503))
    const unknown = run('unknown', { kind: 'http', status: 503 })
    const health = app.checkHealth()
    await vi.advanceTimersByTimeAsync(1000)
    await Promise.all([trusted.done, unknown.done, health])
    expect(trusted.execute).toHaveBeenCalledTimes(3)
    expect(unknown.execute).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledOnce()
  } finally {
    app.dispose()
  }
})

describe.each(['', 'https://api.example.invalid'])('探测地址 %s', (baseUrl) => {
  it('每个请求单独创建 Query，复用同一在途探测，密钥不进入缓存标识或路由数据', async () => {
    const send = vi.fn<typeof fetch>(async () => success())
    const options = {
      baseUrl,
      fetch: send,
      headers: baseUrl ? { 'x-ssr-token': 'test-only' } : undefined,
    }
    const first = createAppContext(options)
    const second = createAppContext(options)
    const result = await Promise.all([
      first.checkHealth(),
      first.checkHealth(),
      second.checkHealth(),
    ])
    expect(result.map((value) => value.state)).toEqual(['ready', 'ready', 'ready'])
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[0][0]).toBe(baseUrl + '/api/health/ready')
    expect(send.mock.calls[0][1]?.cache).toBe('no-store')
    expect(first.client).not.toBe(second.client)
    expect(JSON.stringify(result)).not.toContain('test-only')
    expect(first.client.getQueryCache().getAll()[0].queryKey).toEqual(['health', 'readiness'])
    expect(first.dehydrate()).toEqual([])
    const browser = createAppContext({ fetch: send })
    browser.hydrate([
      {
        queryKey: ['health', 'readiness'],
        queryHash: '["health","readiness"]',
        dataUpdatedAt: Date.now(),
        data: { requestId: 'private-fixture' },
      },
    ])
    expect(browser.client.getQueryCache().getAll()).toEqual([])
  })

  it('非 2xx 只交接脱敏状态和编号，不作为成功缓存，明确重试只调用一次', async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(failure())
      .mockResolvedValueOnce(success())
    const app = createAppContext({ baseUrl, fetch: send })
    expect(await app.checkHealth()).toStrictEqual({ state: 'unavailable', requestId: 'safe-123' })
    expect(app.dehydrate()).toEqual([])
    expect(app.client.getQueryData(['health', 'readiness'])).toBeUndefined()
    expect(send).toHaveBeenCalledOnce()
    expect((await app.checkHealth()).state).toBe('ready')
    expect(send).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['解析失败', async () => new Response('broken')],
    ['意外字段', async () => Response.json({ status: 'ok', debug: 'internal' }, { headers })],
    [
      '网络中断',
      async () => {
        throw new TypeError('internal')
      },
    ],
    ['超时', stalled],
  ] as const)('%s 时不返回内部错误信息', async (_, send) => {
    vi.useFakeTimers()
    const app = createAppContext({ baseUrl, fetch: send })
    const pending = app.checkHealth()
    await vi.advanceTimersByTimeAsync(3000)
    const result = await pending
    expect(result.state).toBe('unavailable')
    expect(JSON.stringify(result)).not.toContain('internal')
    expect(app.client.getQueryData(['health', 'readiness'])).toBeUndefined()
  })

  it('主动取消不误报故障', async () => {
    const controller = new AbortController()
    const pending = createAppContext({ baseUrl, fetch: stalled }).checkHealth(controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ kind: 'cancelled' })
  })

  it('取消后同一轮事件立即重试，不复用已取消的探测', async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(stalled)
      .mockResolvedValueOnce(success())
    const app = createAppContext({ baseUrl, fetch: send })
    const controller = new AbortController()
    const pending = app.checkHealth(controller.signal)
    controller.abort()
    const retry = app.checkHealth()
    await expect(pending).rejects.toMatchObject({ kind: 'cancelled' })
    await expect(retry).resolves.toMatchObject({ state: 'ready' })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[0][1]?.signal?.aborted).toBe(true)
  })

  it('取消一个读取方不会中断其他读取方共享的探测', async () => {
    const send = vi.fn<typeof fetch>(async () => success())
    const app = createAppContext({ baseUrl, fetch: send })
    const controller = new AbortController()
    const pending = app.checkHealth(controller.signal)
    const other = app.checkHealth()
    controller.abort()
    await expect(pending).rejects.toMatchObject({ kind: 'cancelled' })
    await expect(other).resolves.toMatchObject({ state: 'ready' })
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0][1]?.signal?.aborted).toBe(false)
  })
})

describe.each(['等待响应头', '读体'])('浏览器 → 同源代理 → API，%s', (phase) => {
  it.each(['浏览器先到期', '主动取消'])('%s 时终止上游，拒绝重发与迟到写入', async (mode) => {
    vi.useFakeTimers()
    vi.stubEnv('API_ORIGIN', 'https://api.example.invalid')
    const cancel = vi.fn()
    const upstream = vi.fn<typeof fetch>(
      phase === '等待响应头'
        ? stalled
        : async () =>
            new Response(new ReadableStream({ cancel }), {
              headers: { ...headers, 'content-type': 'application/json' },
            }),
    )
    vi.stubGlobal('fetch', upstream)
    const responses: number[] = []
    const browser = vi.fn<typeof fetch>(async (path, init) => {
      // 传输延迟意味着代理自己的超时会比浏览器晚到。
      await new Promise((resolve) => setTimeout(resolve, 125))
      const request = new Request(new URL(String(path), 'https://web.example.invalid'), init)
      const result = await publicProbe(request, new URL(request.url).pathname)
      responses.push(result.status)
      return result
    })
    const app = createAppContext({ fetch: browser })
    const controller = new AbortController()
    const action = app.checkHealth(controller.signal)
    const done =
      mode === '主动取消'
        ? expect(action).rejects.toMatchObject({ kind: 'cancelled' })
        : expect(action).resolves.toMatchObject({ state: 'unavailable' })
    await vi.advanceTimersByTimeAsync(2999)
    expect(upstream).toHaveBeenCalledOnce()
    const upstreamSignal = upstream.mock.calls[0][1]?.signal
    expect(upstreamSignal?.aborted).toBe(false)
    if (mode === '主动取消') controller.abort()
    await vi.advanceTimersByTimeAsync(1)
    await done
    expect(upstreamSignal?.aborted).toBe(true)
    if (phase === '读体') expect(cancel).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(5000)
    expect(responses).toEqual([])
    expect(browser).toHaveBeenCalledOnce()
    expect(upstream).toHaveBeenCalledOnce()
    expect(app.client.getQueryData(['health', 'readiness'])).toBeUndefined()
    app.dispose()
  })
})

it('SSR 断开时清理该请求的缓存与在途读取，重复清理不影响其他请求', async () => {
  const controller = new AbortController()
  const send = vi.fn<typeof fetch>(stalled)
  const first = createAppContext({ fetch: send }, controller.signal)
  const next = createAppContext({ fetch: async () => success() })
  const pending = first.checkHealth()
  controller.abort()
  first.dispose()
  await expect(pending).rejects.toMatchObject({ kind: 'cancelled' })
  expect(send.mock.calls[0][1]?.signal?.aborted).toBe(true)
  expect(first.client.getQueryCache().getAll()).toEqual([])
  await expect(next.checkHealth()).resolves.toMatchObject({ state: 'ready' })
  next.dispose()
})

it('生产文档仅允许同源与授权脚本，不泄露验证环境权限', () => {
  const headers = documentHeaders('example', false, false)
  expect(headers['Cache-Control']).toBe('no-store')
  const csp = headers['Content-Security-Policy']
  expect(csp).toContain("script-src 'self' 'nonce-example'")
  expect(csp).toContain("frame-ancestors 'none'")
  expect(csp).not.toMatch(/unsafe-|blob:|wss?:/)
  expect(documentHeaders('example', true, false)['Content-Security-Policy']).toContain('blob:')
})
