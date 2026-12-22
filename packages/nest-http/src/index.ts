import 'reflect-metadata'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import {
  Catch,
  ClassSerializerInterceptor,
  HttpException,
  ValidationPipe,
  type ArgumentsHost,
  type CallHandler,
  type ExceptionFilter,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { Request, Response, NextFunction } from 'express'
import helmet from 'helmet'
import { timer, map, TimeoutError, fromEvent, takeUntil, tap } from 'rxjs'

export type RequestKind = 'live' | 'ready' | 'api'
export interface RequestRecord {
  source: string
  route: RequestKind
  requestId: string
  durationMs: number
  status: number
  reason?: string
}
export interface Policy<C> {
  prefix: string
  deadline: number
  bodyBytes: number
  identify(request: Request): C
  source(caller: C): string
  acceptId(caller: C): boolean
  consume(caller: C): void
  classify(method: string, path: string): RequestKind
  draining(): boolean
  failure(
    status: number,
    kind: RequestKind,
    error: unknown,
  ): { status: number; body: object; reason: string }
  record(entry: RequestRecord): void
}
const installed = new WeakSet<NestExpressApplication>()
const controllers = new WeakMap<Response, AbortController>()
const readers = new WeakMap<Response, () => void>()
function finishReading(response: Response) {
  readers.get(response)?.()
  readers.delete(response)
}
function abort(response: Response) {
  controllers.get(response)?.abort()
}
function expired(response: Response) {
  return performance.now() >= response.locals.deadlineAt
}
function canReply(response: Response) {
  return !response.headersSent && !response.destroyed && !response.writableEnded
}
@Catch()
class Errors<C> implements ExceptionFilter {
  constructor(private policy: Policy<C>) {}
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>()
    finishReading(res)
    if (!canReply(res)) return
    const slow = error instanceof TimeoutError
    if (slow) abort(res)
    const status = slow ? 504 : error instanceof HttpException ? error.getStatus() : 500
    const mapped = this.policy.failure(status, res.locals.route ?? 'api', error)
    res.locals.reason = mapped.reason
    res.status(mapped.status).json(mapped.body)
  }
}

class Deadline implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const res = context.switchToHttp().getResponse<Response>()
    // 断开会使 takeUntil 完成序列。若已有中间值，正常完成会让 Nest 继续回写该值。
    const checkResponse = () => {
      if (!canReply(res)) throw new Error('请求已结束')
      if (expired(res)) throw new TimeoutError()
    }
    checkResponse()
    const remaining = res.locals.deadlineAt - performance.now()
    // 独立倒计时，避免 timeout(number) 在 Observable 每次发值时重新计时。
    const deadline = timer(Math.ceil(remaining)).pipe(
      map(() => {
        throw new TimeoutError()
      }),
    )
    return next
      .handle()
      .pipe(
        takeUntil(deadline),
        takeUntil(fromEvent(res, 'close')),
        tap({ next: checkResponse, error: checkResponse, complete: checkResponse }),
      )
  }
}

export function installHttp<C>(app: NestExpressApplication, policy: Policy<C>) {
  if (installed.has(app)) throw new Error('请求管线已安装')
  if (![policy.deadline, policy.bodyBytes].every((v) => Number.isSafeInteger(v) && v > 0))
    throw new Error('请求限制无效')
  installed.add(app)
  const server: Server = app.getHttpServer()
  server.requestTimeout = server.headersTimeout = policy.deadline
  app.setGlobalPrefix(policy.prefix)
  app.use(helmet())
  app.use((req: Request, res: Response, next: NextFunction) => {
    const start = performance.now()
    const caller = policy.identify(req)
    const source = policy.source(caller)
    const route = policy.classify(req.method, req.path)
    const inbound = req.get('x-request-id')
    const requestId =
      policy.acceptId(caller) && inbound && /^[a-zA-Z0-9_-]{1,64}$/.test(inbound)
        ? inbound
        : randomUUID()
    const controller = new AbortController()
    controllers.set(res, controller)
    const bytes = Number(req.headers['content-length'] ?? 0)
    const framed = bytes > 0 || req.headers['transfer-encoding'] !== undefined
    const malformed = route !== 'api' && framed
    Object.assign(res.locals, {
      source,
      deadlineAt: start + policy.deadline,
      signal: controller.signal,
      route: malformed ? 'api' : route,
    })
    res.setHeader('X-Request-ID', requestId)
    res.setHeader('Cache-Control', 'no-store')
    // 探测与普通错误不允许被条件请求降为 304。
    if (route !== 'api') {
      // 空探测不参与内容解析，不能让声明的压缩格式或字符集改变结果。
      if (!framed) delete req.headers['content-length']
      delete req.headers['if-none-match']
      delete req.headers['if-modified-since']
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    let finished = false
    function complete() {
      if (finished) return
      finished = true
      clearTimeout(timer)
      readers.delete(res)
      if (!res.writableFinished) controller.abort()
      controllers.delete(res)
      policy.record({
        source,
        requestId,
        route: res.locals.route,
        status: res.writableFinished ? res.statusCode : 499,
        durationMs: Math.round(performance.now() - start),
        reason: res.writableFinished ? res.locals.reason : 'cancelled',
      })
    }
    res.once('finish', complete)
    res.once('close', complete)
    if (malformed) res.setHeader('Connection', 'close')
    if (route === 'api' || malformed) policy.consume(caller)
    if (malformed) throw new HttpException('invalid body', 400)
    if (route === 'api' && policy.draining()) throw new HttpException('unavailable', 503)
    if (bytes > policy.bodyBytes) throw new HttpException('body too large', 413)
    if (framed && !req.is('application/json')) throw new HttpException('unsupported content', 415)
    if (framed) {
      const late = () => {
        if (finished || !canReply(res)) return
        controller.abort()
        const fail = policy.failure(408, 'api', undefined)
        res.locals.reason = fail.reason
        res.setHeader('Connection', 'close')
        res.status(fail.status).json(fail.body)
      }
      timer = setTimeout(late, Math.max(0, Math.ceil(res.locals.deadlineAt - performance.now())))
      // 压缩流的 end 仅表示收到原始字节，解码和校验完成后才结束读体计时。
      readers.set(res, () => {
        clearTimeout(timer)
        if (expired(res)) late()
      })
    }
    next()
  })
  app.useBodyParser('json', { limit: policy.bodyBytes })
  app.use((_req: Request, res: Response, next: NextFunction) => {
    finishReading(res)
    if (canReply(res)) next()
  })
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      forbidUnknownValues: true,
      validationError: { target: false, value: false },
    }),
  )
  app.useGlobalInterceptors(new Deadline(), new ClassSerializerInterceptor(app.get(Reflector)))
  app.useGlobalFilters(new Errors(policy))
}
