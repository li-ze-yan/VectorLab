import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTransport, HttpError } from '../src/index.js'

const reply = () => Response.json({ value: 'example' })
const remote = 'https://api.example.invalid'
const path = '/resource'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('受控单次传输', () => {
  it('同源限制凭据，服务端固定来源与允许头，每个请求只有一次发送', async () => {
    const send = vi.fn<typeof fetch>(async () => reply())
    const headers = new Headers({ 'x-allowed': 'first', cookie: 'omit' })
    const server = createTransport({
      baseUrl: remote + '/',
      fetch: send,
      headers,
      allowedHeaders: ['x-allowed'],
    })
    headers.set('x-allowed', 'changed')
    const browser = createTransport({ fetch: send, headers })
    await Promise.all([server(path), browser(path)])
    expect(send).toHaveBeenCalledTimes(2)
    const [[first, serverInit], [second, browserInit]] = send.mock.calls
    expect(first).toBe(remote + path)
    expect(serverInit).toMatchObject({
      method: 'GET',
      cache: 'no-store',
      redirect: 'error',
      credentials: 'omit',
    })
    expect(Object.fromEntries(new Headers(serverInit?.headers))).toEqual({ 'x-allowed': 'first' })
    expect(second).toBe(path)
    expect(browserInit).toMatchObject({
      mode: 'same-origin',
      credentials: 'same-origin',
      redirect: 'error',
    })
    expect(Object.fromEntries(new Headers(browserInit?.headers))).toEqual({})
  })

  it('越界目标、无效期限和已取消任务在发送前失败', async () => {
    const send = vi.fn<typeof fetch>()
    for (const baseUrl of [
      'bad',
      remote + '/base',
      remote + '?x',
      'file:///tmp',
      'https://name@example.invalid',
      remote + '#fragment',
    ]) {
      expect(() => createTransport({ baseUrl, fetch: send })).toThrow(HttpError)
    }
    const request = createTransport({ fetch: send })
    for (const target of [
      '//example.invalid',
      '/\\example.invalid',
      '/x/../y',
      '/x/%2e%2E/y',
      '/%2fother',
      '/x#hash',
      'https://example.invalid',
    ]) {
      await expect(request(target as `/${string}`)).rejects.toMatchObject({ kind: 'validation' })
    }
    await expect(request(path, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      kind: 'cancelled',
    })
    await expect(request(path, { remainingMs: 0 })).rejects.toMatchObject({ kind: 'timeout' })
    await expect(request(path, { remainingMs: Number.NaN })).rejects.toMatchObject({
      kind: 'validation',
    })
    expect(send).not.toHaveBeenCalled()
  })

  it('拒绝已跟随的重定向，单次返回安全错误', async () => {
    const response = reply()
    Object.defineProperty(response, 'redirected', { value: true })
    const send = vi.fn(async () => response)
    await expect(createTransport({ fetch: send })(path)).rejects.toMatchObject({
      kind: 'validation',
    })
    expect(send).toHaveBeenCalledOnce()
    expect(response.bodyUsed).toBe(true)
  })

  it.each(['cancelled', 'timeout'] as const)(
    '忽略中断的传输也会按期结束，晚到的正文被取消 %s',
    async (kind) => {
      vi.useFakeTimers()
      let finish!: (reply: Response) => void
      const send = vi.fn<typeof fetch>(
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
      const controller = new AbortController()
      const remove = vi.spyOn(controller.signal, 'removeEventListener')
      const pending = createTransport({ fetch: send })(path, {
        remainingMs: 50,
        signal: controller.signal,
      })
      const check = expect(pending).rejects.toMatchObject({ kind })
      if (kind === 'cancelled') controller.abort('private')
      else await vi.advanceTimersByTimeAsync(50)
      await check
      const cancel = vi.fn()
      finish(new Response(new ReadableStream({ cancel })))
      await Promise.resolve()
      expect(cancel).toHaveBeenCalledOnce()
      expect(send.mock.calls[0][1]?.signal?.aborted).toBe(true)
      expect(remove).toHaveBeenCalledOnce()
      expect(vi.getTimerCount()).toBe(0)
    },
  )

  it.each(['cancelled', 'timeout'] as const)(
    '等待正文时中断并释放 reader、订阅和计时器 %s',
    async (kind) => {
      vi.useFakeTimers()
      const controller = new AbortController()
      const remove = vi.spyOn(controller.signal, 'removeEventListener')
      const cancel = vi.fn()
      const body = new ReadableStream({ cancel })
      const response = new Response(body, { headers: { 'x-request-id': 'safe-1' } })
      const send = vi.fn(async () => response)
      const pending = createTransport({ fetch: send })(path, {
        remainingMs: 50,
        signal: controller.signal,
      })
      const check = expect(pending).rejects.toMatchObject({
        kind,
        status: 200,
        requestId: 'safe-1',
      })
      await Promise.resolve()
      expect(body.locked).toBe(true)
      if (kind === 'cancelled') controller.abort()
      else await vi.advanceTimersByTimeAsync(50)
      await check
      expect(cancel).toHaveBeenCalledOnce()
      expect(body.locked).toBe(false)
      expect(remove).toHaveBeenCalledOnce()
      expect(vi.getTimerCount()).toBe(0)
    },
  )

  it('后台停顿跨过截止时间，恢复时拒绝晚到结果。正常响应也释放监听', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    const send = vi.fn<typeof fetch>(async () => reply())
    const request = createTransport({ fetch: send })
    await expect(request(path, { signal: controller.signal })).resolves.toMatchObject({
      data: { value: 'example' },
    })
    const pending = request(path, { signal: controller.signal, remainingMs: 20 })
    vi.setSystemTime(Date.now() + 21)
    await expect(pending).rejects.toMatchObject({ kind: 'timeout' })
    expect(remove).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('只返回解析后的最早重试时间，非法和溢出值无效', async () => {
    vi.useFakeTimers()
    const now = Date.UTC(2026, 1, 1)
    vi.setSystemTime(now)
    for (const [header, time] of [
      ['2', now + 2000],
      [new Date(now + 10_000).toUTCString(), now + 10_000],
      ['2.5', undefined],
      ['-1', undefined],
      ['never', undefined],
      ['9'.repeat(30), undefined],
    ] as const) {
      const send = vi.fn(async () =>
        Response.json({}, { status: 429, headers: { 'Retry-After': header } }),
      )
      const value = await createTransport({ fetch: send })(path)
      expect(value.retryAt).toBe(time)
      expect(send).toHaveBeenCalledOnce()
      expect(value).not.toHaveProperty('headers')
    }
  })
})
