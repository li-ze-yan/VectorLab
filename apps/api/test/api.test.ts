import 'reflect-metadata'
import { readFileSync } from 'node:fs'
import { request as requestHttp } from 'node:http'
import { connect } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'

import { Body, Controller, Get, Post, ValidationPipe } from '@nestjs/common'
import { Type, Exclude } from 'class-transformer'
import { IsInt, Min } from 'class-validator'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createApi, shutdown } from '../src/app.js'
import { readSettings } from '../src/config.js'
import { HealthService } from '../src/health/service.js'

const settings = readSettings({
  DATABASE_URL: 'postgresql://localhost/fixture',
  MONITOR_TOKEN: 'example-monitor-only',
  SSR_TOKEN: 'example-ssr-only',
})
const monitor = { 'x-monitor-token': settings.monitorKey! }
const ssr = { 'x-ssr-token': settings.ssrKey!, 'x-client-id': 'reader-1' }
const ready = '/api/health/ready'
const live = '/api/health/live'

// 只写入请求头。直接检查线上的字节，避免 HTTP 客户端自动丢弃 HEAD 正文。
function probeHeaders(base: string, path: string, method: string, headers: Record<string, string>) {
  const url = new URL(base)
  return new Promise<{ status: number; headers: Headers; body: string }>((resolve, reject) => {
    const socket = connect(Number(url.port), url.hostname, () => {
      const fields = Object.entries(headers).map(([key, value]) => `${key}: ${value}`)
      socket.write(
        [
          `${method} ${path} HTTP/1.1`,
          `Host: ${url.host}`,
          'Connection: close',
          ...fields,
          '',
          '',
        ].join('\r\n'),
      )
    })
    let data = ''
    socket.setTimeout(1000, () => socket.destroy(new Error('请求头发出后仍在等待正文')))
    socket.on('error', reject)
    socket.setEncoding('utf8')
    socket.on('data', (part) => (data += part))
    socket.on('end', () => {
      const index = data.indexOf('\r\n\r\n')
      const [line, ...fields] = data.slice(0, index).split('\r\n')
      const headers = new Headers()
      for (const field of fields) {
        const split = field.indexOf(':')
        headers.append(field.slice(0, split), field.slice(split + 1))
      }
      resolve({ status: Number(line.split(' ')[1]), headers, body: data.slice(index + 4) })
    })
  })
}

class FixtureInput {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  count!: number
}

class FixtureOutput {
  @Exclude()
  privateValue = 'fixture-internal'
  constructor(readonly count: number) {}
}

const delayedResponse = vi.fn(async (body: { count: number }) => {
  await delay(300)
  return new FixtureOutput(body.count)
})

@Controller('fixture')
class FixtureController {
  @Post()
  create(
    @Body(
      new ValidationPipe({
        expectedType: FixtureInput,
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    body: FixtureInput,
  ) {
    return new FixtureOutput(body.count)
  }

  @Get()
  get() {
    return {}
  }

  @Get('throw')
  error() {
    throw new Error('fixture-internal')
  }

  @Post('delayed')
  delayed(@Body() body: { count: number }) {
    return delayedResponse(body)
  }

  @Get('late-error')
  lateError() {
    // 模拟占用事件循环的同步任务，计时器只能在本次调用结束后触发。
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 160)
    throw new Error('fixture-internal')
  }

  @Get('slow')
  async slow() {
    await delay(250)
    return {}
  }
}

async function open(ping = async () => {}, overrides: Partial<typeof settings> = {}) {
  const api = await createApi({ ...settings, ...overrides }, { ping }, [FixtureController])
  await api.listen(0, '127.0.0.1')
  const base = await api.getUrl()
  const request = (path: string, init?: RequestInit) => fetch(base + path, init)
  return { request, api }
}

afterEach(() => vi.restoreAllMocks())

describe('启动边界', () => {
  it('无效配置脱敏拒启，服务配置冲突即停止', () => {
    for (const url of [
      '',
      'http://localhost/not-a-database',
      'hidden-value',
      'postgresql://localhost:0/db',
      'postgresql://localhost/db%zz',
      'postgresql://localhost/db?statement_timeout=0',
    ]) {
      expect(() => readSettings({ DATABASE_URL: url })).toThrow(
        /^配置项 DATABASE_URL 缺失或格式错误$/,
      )
    }
    expect(() => readSettings({ DATABASE_URL: settings.databaseUrl, PORT: '65536' })).toThrow(
      'PORT',
    )
    expect(() =>
      readSettings({ DATABASE_URL: settings.databaseUrl, REQUEST_TIMEOUT_MS: '500' }),
    ).toThrow('REQUEST_TIMEOUT_MS')
    expect(() => readSettings({ DATABASE_URL: settings.databaseUrl, SSR_TOKEN: 'short' })).toThrow(
      'SSR_TOKEN',
    )
  })

  it('存活不查询数据库，就绪受限，遵守缓存、编号与脱敏要求', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const ping = vi.fn(async () => {
      throw new Error('fixture-internal')
    })
    const { api, request } = await open(ping)
    try {
      const live = await request('/api/health/live')
      expect(live.status).toBe(200)
      expect(await live.json()).toEqual({ status: 'ok' })
      expect(live.headers.get('cache-control')).toBe('no-store')
      expect(live.headers.get('x-content-type-options')).toBe('nosniff')
      expect(ping).not.toHaveBeenCalled()
      const id = 'trusted-request'
      for (const [headers, trusted] of [
        [{ 'x-request-id': id, 'x-forwarded-for': 'fixture-internal' }, false],
        [{ ...ssr, 'x-request-id': id }, true],
        [{ ...ssr, 'x-request-id': 'invalid id' }, false],
        [{ ...monitor, 'x-request-id': id }, true],
      ] as const) {
        const response = await request(ready, { headers })
        expect(response.status).toBe(503)
        expect(response.headers.get('cache-control')).toBe('no-store')
        const received = response.headers.get('x-request-id')
        expect(received).toBeTruthy()
        expect(received === id).toBe(trusted)
        expect(await response.json()).toEqual({ status: 'unavailable' })
        expect(info).toHaveBeenCalledWith(expect.stringContaining(received!))
      }
      expect(JSON.stringify(info.mock.calls)).not.toMatch(
        /fixture-internal|example-ssr-only|example-monitor-only/,
      )
    } finally {
      await api.close()
    }
  })

  it.each(['GET', 'HEAD'])('按快照核对真实探测 %s，条件请求和异常均保持契约', async (method) => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const ping = vi.fn(async () => {})
    const { api, request } = await open(ping)
    const { paths } = JSON.parse(readFileSync('openapi.json', 'utf8'))
    try {
      expect(Object.keys(paths[live].get.responses)).toEqual(['200'])
      expect(Object.keys(paths[ready].get.responses)).toEqual(['200', '503'])
      const check = async (path: string, status: number, withZeroLength: boolean) => {
        expect(paths[path]).not.toHaveProperty('head')
        const response = await probeHeaders(await api.getUrl(), path, method, {
          'if-none-match': '*',
          'if-modified-since': 'Wed, 21 Oct 2037 07:28:00 GMT',
          ...(withZeroLength && {
            'content-length': '0',
            'content-type': 'application/json; charset=iso-8859-1',
            'content-encoding': 'gzip',
          }),
        })
        expect(response.status).toBe(status)
        const declaration = paths[path].get.responses[status]
        const { schema } = declaration.content['application/json']
        expect(response.headers.get('content-type')).toMatch(/^application\/json\b/)
        expect(declaration.headers['Cache-Control'].schema.enum).toEqual([
          response.headers.get('cache-control'),
        ])
        const id = response.headers.get('x-request-id')!
        const format = declaration.headers['X-Request-ID'].schema
        expect(id).toMatch(new RegExp(format.pattern))
        expect(id.length).toBeGreaterThanOrEqual(format.minLength)
        expect(id.length).toBeLessThanOrEqual(format.maxLength)
        expect(schema.additionalProperties).toBe(false)
        if (method === 'HEAD') expect(response.body).toBe('')
        else expect(JSON.parse(response.body)).toEqual({ status: schema.properties.status.enum[0] })
      }
      const verify = vi.spyOn(api.get(HealthService), 'verify')
      for (const framed of [false, true]) {
        await check(live, 200, framed)
        expect(ping).not.toHaveBeenCalled()
        await check(ready, 200, framed)
        expect(ping).toHaveBeenCalledOnce()
        verify.mockRejectedValueOnce(new Error('fixture-internal'))
        await check(ready, 503, framed)
        expect(ping).toHaveBeenCalledOnce()
        ping.mockClear()
      }
      for (const path of [live, ready])
        expect((await request(path, { method: 'POST' })).status).toBe(404)
      expect((await request('/api/health/unknown', { method })).status).toBe(404)
      expect(verify).toHaveBeenCalledTimes(4)
    } finally {
      await api.close()
    }
  })

  it.each(['GET', 'HEAD'])('带正文帧的 %s 在解析和排队前按普通额度拒绝', async (method) => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const ping = vi.fn(async () => {})
    const { api } = await open(ping, { publicLimit: 4, ssrLimit: 4 })
    const verify = vi.spyOn(api.get(HealthService), 'verify')
    try {
      const base = await api.getUrl()
      for (const source of [{}, ssr]) {
        for (const status of [400, 429]) {
          for (const path of [live, ready]) {
            for (const [name, value] of [
              ['content-length', '1'],
              ['transfer-encoding', 'chunked'],
            ]) {
              const response = await probeHeaders(base, path, method, {
                ...source,
                [name]: value,
                'content-type': 'application/json',
              })
              expect(response.status).toBe(status)
              expect(response.headers.get('x-request-id')).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
              if (method === 'HEAD') expect(response.body).toBe('')
              else
                expect(JSON.parse(response.body)).toEqual({
                  code: status === 400 ? 'INVALID_INPUT' : 'RATE_LIMITED',
                  message: expect.any(String),
                })
            }
          }
        }
      }
      expect(verify).not.toHaveBeenCalled()
      expect(ping).not.toHaveBeenCalled()
    } finally {
      await api.close()
    }
  })

  it.each(['GET', 'HEAD'])('就绪 %s 超时只写一次 503，迟到的查询不影响存活', async (method) => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    let release!: () => void
    const query = new Promise<void>((resolve) => {
      release = resolve
    })
    const ping = vi.fn(() => query)
    const { api } = await open(ping, { deadline: 100 })
    try {
      const base = await api.getUrl()
      const response = await probeHeaders(base, ready, method, { 'if-none-match': '*' })
      expect(response.status).toBe(503)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(response.headers.get('content-type')).toMatch(/^application\/json\b/)
      expect(response.headers.get('x-request-id')).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
      if (method === 'HEAD') expect(response.body).toBe('')
      else expect(JSON.parse(response.body)).toEqual({ status: 'unavailable' })
      release()
      expect((await probeHeaders(base, live, method, {})).status).toBe(200)
      expect(ping).toHaveBeenCalledOnce()
      expect(info).toHaveBeenCalledTimes(2)
    } finally {
      release()
      await api.close()
    }
  })

  it('入口已耗尽期限时存活仍为 200，就绪返回专用 503，普通接口保留 504', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const ping = vi.fn(async () => {})
    const api = await createApi({ ...settings, deadline: 100 }, { ping }, [FixtureController])
    api.use((_req: unknown, _res: unknown, next: () => void) => {
      // 模拟进入控制器前事件循环短暂阻塞，此时进程已经恢复响应。
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 130)
      next()
    })
    try {
      await api.listen(0, '127.0.0.1')
      const base = await api.getUrl()
      for (const method of ['GET', 'HEAD']) {
        const alive = await probeHeaders(base, live, method, { 'if-none-match': '*' })
        expect(alive.status).toBe(200)
        expect(alive.headers.get('cache-control')).toBe('no-store')
        expect(alive.headers.get('x-request-id')).toBeTruthy()
        if (method === 'HEAD') expect(alive.body).toBe('')
        else expect(JSON.parse(alive.body)).toEqual({ status: 'ok' })
      }
      const unavailable = await probeHeaders(base, ready, 'GET', {})
      expect(unavailable.status).toBe(503)
      expect(JSON.parse(unavailable.body)).toEqual({ status: 'unavailable' })
      expect(ping).not.toHaveBeenCalled()
      expect((await probeHeaders(base, '/api/fixture', 'GET', {})).status).toBe(504)
    } finally {
      await api.close()
    }
  })

  it('DTO 输入转换、拒绝未知字段、序列化、大小、超时与内部错误', async () => {
    const { api, request } = await open(undefined, { bodyBytes: 64, deadline: 100 })
    const post = (body: unknown) =>
      request('/api/fixture', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    try {
      expect(await (await post({ count: '2' })).json()).toEqual({ count: 2 })
      expect((await post({ count: 2, other: 1 })).status).toBe(400)
      expect((await post({ count: 'bad' })).status).toBe(400)
      expect((await post({ count: '1'.repeat(100) })).status).toBe(413)
      const error = await request('/api/fixture/throw')
      expect(await error.json()).toEqual({ code: 'INTERNAL_ERROR', message: '请求处理失败' })
      expect((await request('/api/fixture/slow')).status).toBe(504)
      expect((await request('/api/fixture/late-error')).status).toBe(504)
    } finally {
      await api.close()
    }
  })

  it('正文和控制器分别可及时完成，但合计超限只记一次 504', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const delayed = delayedResponse.mockClear()
    const { api } = await open(undefined, { deadline: 450 })
    try {
      const url = await api.getUrl()
      const response = await new Promise<{ status?: number; body: string }>((resolve, reject) => {
        const req = requestHttp(
          url + '/api/fixture/delayed',
          {
            method: 'POST',
            headers: {
              ...ssr,
              'x-request-id': 'shared-deadline',
              'content-type': 'application/json',
            },
          },
          (res) => {
            let body = ''
            res.setEncoding('utf8').on('data', (chunk) => (body += chunk))
            res.on('end', () => resolve({ status: res.statusCode, body }))
            res.on('error', reject)
          },
        )
        req.on('error', reject)
        req.write('{"count":')
        const finish = setTimeout(() => req.end('1}'), 270)
        req.once('close', () => clearTimeout(finish))
      })
      expect(response.status).toBe(504)
      expect(JSON.parse(response.body).code).toBe('GATEWAY_TIMEOUT')
      expect(delayed).toHaveBeenCalledExactlyOnceWith({ count: 1 })
      await delayed.mock.results[0].value
      expect(
        info.mock.calls.filter(([line]) => String(line).includes('shared-deadline')),
      ).toHaveLength(1)
    } finally {
      await api.close()
    }
  })

  it('读取请求体也使用总请求期限，慢速上传不能延迟进入控制器', async () => {
    const { api } = await open(undefined, { deadline: 100 })
    try {
      const url = await api.getUrl()
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const req = requestHttp(
          url + '/api/fixture',
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
          },
          (res) => {
            res.resume()
            resolve(res.statusCode)
          },
        )
        req.on('error', reject)
        req.write('{"count":')
        const finish = setTimeout(() => req.end('1}'), 400)
        req.once('close', () => clearTimeout(finish))
      })
      expect(status).toBe(408)
    } finally {
      await api.close()
    }
  })

  it('路由未匹配及请求体错误也计入普通额度，不消耗探测或 SSR 额度', async () => {
    const { api, request } = await open(undefined, { publicLimit: 2 })
    try {
      expect((await request('/api/missing')).status).toBe(404)
      expect(
        (
          await request('/api/fixture', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{',
          })
        ).status,
      ).toBe(400)
      expect((await request('/api/fixture')).status).toBe(429)
      expect((await request('/api/fixture', { headers: ssr })).status).toBe(200)
      expect((await request(ready)).status).toBe(200)
    } finally {
      await api.close()
    }
  })

  it('普通流量与 SSR 分别限流，拒绝自报身份', async () => {
    const { api, request } = await open(undefined, { publicLimit: 1, ssrLimit: 2 })
    try {
      const access = async (headers: HeadersInit = {}) =>
        (await request('/api/fixture', { headers })).status
      expect(await access()).toBe(200)
      expect(await access({ 'x-ssr-token': 'invalid', 'x-forwarded-for': 'different' })).toBe(429)
      expect(await access(ssr)).toBe(200)
      expect(await access(ssr)).toBe(429)
      expect(await access({ ...ssr, 'x-client-id': 'reader-2' })).toBe(200)
      expect(await access({ ...ssr, 'x-client-id': 'reader-3' })).toBe(429)
      expect((await request(ready)).status).toBe(200)
    } finally {
      await api.close()
    }
  })

  it('保留内部探测容量，查询超时后禁止提前释放并发名额', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const ping = vi.fn().mockReturnValueOnce(held).mockResolvedValue(undefined)
    const { api, request } = await open(ping, { poolSize: 2, waitMs: 10, deadline: 100 })
    try {
      const first = request(ready)
      await vi.waitFor(() => expect(ping).toHaveBeenCalledOnce(), { interval: 5 })
      expect((await request(ready)).status).toBe(503)
      expect((await request(ready, { headers: ssr })).status).toBe(503)
      expect((await request(ready, { headers: monitor })).status).toBe(200)
      expect((await request('/api/health/live')).status).toBe(200)
      expect((await first).status).toBe(503)
      expect((await request(ready)).status).toBe(503)
      release()
      expect((await request(ready)).status).toBe(200)
      api.get(HealthService).draining = true
      expect((await request(ready)).status).toBe(503)
    } finally {
      release()
      await api.close()
    }
  })

  it('停机先退出就绪，在途请求在期限内收尾', async () => {
    let finish!: () => void
    const pending = new Promise<void>((resolve) => {
      finish = resolve
    })
    const ping = vi.fn(() => pending)
    const { api, request } = await open(ping)
    const inFlight = request(ready)
    await vi.waitFor(() => expect(ping).toHaveBeenCalledOnce())
    const closing = shutdown(api, 1000)
    finish()
    expect((await inFlight).status).toBe(503)
    await closing
  })
})
