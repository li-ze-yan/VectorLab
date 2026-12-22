import { EventEmitter } from 'node:events'
import type { ExecutionContext, NestInterceptor } from '@nestjs/common'
import type { Request, RequestHandler, Response } from 'express'
import { lastValueFrom, Subject, TimeoutError, type Observable } from 'rxjs'
import { afterEach, expect, it, vi } from 'vitest'
import { installHttp, type Policy } from '../src/index.js'
import type { NestExpressApplication } from '@nestjs/platform-express'

afterEach(() => vi.useRealTimers())

function harness() {
  const middleware: RequestHandler[] = []
  let deadline!: NestInterceptor
  const app = {
    getHttpServer: () => ({}),
    use(handler: RequestHandler) {
      middleware.push(handler)
    },
    setGlobalPrefix() {},
    useBodyParser() {},
    useGlobalPipes() {},
    useGlobalInterceptors(first: NestInterceptor) {
      deadline = first
    },
    useGlobalFilters() {},
    get() {},
  } as unknown as NestExpressApplication
  const policy: Policy<unknown> = {
    prefix: 'api',
    deadline: 20,
    bodyBytes: 100,
    identify: () => undefined,
    source: () => 'public',
    acceptId: () => false,
    consume: vi.fn(),
    classify: () => 'api',
    draining: () => false,
    failure: (status) => ({ status, body: {}, reason: 'timeout' }),
    record: vi.fn(),
  }
  return { app, policy, middleware, getDeadline: () => deadline }
}

it('无效期限拒绝，重复装配在挂载中间件前失败', () => {
  const { app, policy } = harness()
  expect(() => installHttp(app, { ...policy, deadline: 0 })).toThrow('请求限制')
  installHttp(app, policy)
  expect(() => installHttp(app, policy)).toThrow('已安装')
})

it('正文传输先结束，异步解码仍受入口期限约束，迟到的解码不进入控制器', () => {
  vi.useFakeTimers()
  const { app, policy, middleware } = harness()
  installHttp(app, policy)
  const request = Object.assign(new EventEmitter(), {
    headers: { 'content-length': '8', 'content-encoding': 'gzip' },
    get: vi.fn(),
    is: () => true,
  }) as unknown as Request
  const status = vi.fn().mockReturnThis()
  const response = Object.assign(new EventEmitter(), {
    locals: {},
    setHeader: vi.fn(),
    status,
    json() {
      Object.assign(this, { headersSent: true, writableEnded: true })
    },
  }) as unknown as Response
  const controller = vi.fn()
  middleware[1](request, response, vi.fn())
  request.emit('end')
  vi.advanceTimersByTime(policy.deadline)
  expect(status).toHaveBeenCalledExactlyOnceWith(408)
  expect(response.locals.signal.aborted).toBe(true)
  middleware[2](request, response, controller)
  expect(controller).not.toHaveBeenCalled()
  expect(status).toHaveBeenCalledOnce()
})

it('控制器多次发出中间值，未完成的请求不能重新获得整段期限', () => {
  vi.useFakeTimers()
  const { app, policy, getDeadline } = harness()
  installHttp(app, policy)
  const response = Object.assign(new EventEmitter(), {
    locals: { deadlineAt: performance.now() + policy.deadline },
  })
  const context = {
    switchToHttp: () => ({ getResponse: () => response }),
  } as ExecutionContext
  const stream = new Subject<number>()
  const error = vi.fn()
  const output = getDeadline().intercept(context, { handle: () => stream }) as Observable<number>
  output.subscribe({ error })
  vi.advanceTimersByTime(policy.deadline - 1)
  stream.next(1)
  vi.advanceTimersByTime(1)
  expect(error).toHaveBeenCalledExactlyOnceWith(expect.any(TimeoutError))
  expect(stream.observed).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['disconnect', 'committed'] as const)(
  '已有中间值的控制器遇到 %s 后不能让 Nest 把中间值当作成功结果回写',
  async (race) => {
    vi.useFakeTimers()
    const { app, policy, getDeadline } = harness()
    installHttp(app, policy)
    const response = Object.assign(new EventEmitter(), {
      locals: { deadlineAt: performance.now() + policy.deadline },
      destroyed: false,
      headersSent: false,
    })
    const context = {
      switchToHttp: () => ({ getResponse: () => response }),
    } as ExecutionContext
    const stream = new Subject<number>()
    const output = getDeadline().intercept(context, { handle: () => stream }) as Observable<number>
    // RouterResponseController 以 lastValueFrom 将观察序列的终值交给适配器写入。
    const result = lastValueFrom(output)
    stream.next(1)
    if (race === 'disconnect') {
      response.destroyed = true
      response.emit('close')
    } else {
      response.headersSent = true
      stream.complete()
    }
    await expect(result).rejects.toThrow()
    expect(stream.observed).toBe(false)
    expect(response.listenerCount('close')).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  },
)
