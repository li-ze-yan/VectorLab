import { HttpError, type Transport } from '@vector-lab/http'
import type {
  GetLivenessData,
  GetLivenessResponses,
  GetReadinessData,
  GetReadinessErrors,
  GetReadinessResponses,
} from './generated/index.js'

export type ApiErrorKind = HttpError['kind'] | 'business' | 'http'

const messages: Record<ApiErrorKind, string> = {
  cancelled: '请求已取消',
  timeout: '请求超时',
  network: '网络连接失败',
  parse: '响应无法解析',
  validation: '请求或响应不符合契约',
  business: '操作未完成',
  http: '服务请求失败',
  unknown: '请求失败',
}

export class ApiError extends Error {
  constructor(
    readonly kind: ApiErrorKind,
    readonly status?: number,
    readonly requestId?: string,
    readonly code?: string,
    readonly retryAt?: number,
  ) {
    super(messages[kind])
    this.name = 'ApiError'
  }
}

export interface RequestOptions {
  readonly signal?: AbortSignal
  readonly remainingMs?: number
}

type Endpoint<T> = <O extends RequestOptions = RequestOptions>(
  options?: O & Record<Exclude<keyof O, keyof RequestOptions>, never>,
) => Promise<T & { requestId: string }>

export interface ApiClient {
  readonly getReadiness: Endpoint<GetReadinessResponses[200]>
  readonly getLiveness: Endpoint<GetLivenessResponses[200]>
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function task(input: RequestOptions = {}, limit: number): RequestOptions {
  if (!object(input) || ![null, Object.prototype].includes(Object.getPrototypeOf(input)))
    throw new ApiError('validation')
  for (const key of Reflect.ownKeys(input)) {
    if (
      (key !== 'signal' && key !== 'remainingMs') ||
      !('value' in Object.getOwnPropertyDescriptor(input, key)!)
    )
      throw new ApiError('validation')
  }
  const { signal, remainingMs = limit } = input
  if (
    (signal !== undefined && !(signal instanceof AbortSignal)) ||
    typeof remainingMs !== 'number' ||
    !Number.isFinite(remainingMs)
  )
    throw new ApiError('validation')
  if (signal?.aborted) throw new ApiError('cancelled')
  if (remainingMs <= 0) throw new ApiError('timeout')
  return { signal, remainingMs: Math.min(remainingMs, limit) }
}

async function send(
  transport: Transport,
  path: `/api/${string}`,
  input: RequestOptions | undefined,
  limit: number,
) {
  let context: RequestOptions
  try {
    context = task(input, limit)
  } catch (error) {
    throw error instanceof ApiError ? error : new ApiError('validation')
  }
  try {
    return await transport(path, context)
  } catch (error) {
    if (error instanceof HttpError) throw new ApiError(error.kind, error.status, error.requestId)
    throw new ApiError('unknown')
  }
}

/** 供本包后续业务端点绑定校验器，不从包根导出通用请求入口。 */
export async function requestJson<T>(
  transport: Transport,
  path: `/api/${string}`,
  validate: (data: unknown) => data is T,
  options?: RequestOptions,
): Promise<{ data: T; requestId?: string }> {
  const { data, status, requestId, json, retryAt } = await send(transport, path, options, 15_000)
  if (!json) throw new ApiError('validation', status, requestId)
  const ok = status >= 200 && status < 300
  if (
    object(data) &&
    typeof data.code === 'string' &&
    /^[A-Za-z0-9_.-]{1,80}$/.test(data.code) &&
    typeof data.message === 'string' &&
    Object.keys(data).length === 2
  ) {
    throw new ApiError(
      ok ? 'business' : 'http',
      status,
      requestId,
      data.code,
      status === 429 ? retryAt : undefined,
    )
  }
  if (ok) {
    try {
      if (validate(data)) return { data, requestId }
    } catch {
      throw new ApiError('unknown', status, requestId)
    }
  }
  throw new ApiError('validation', status, requestId)
}

function matches(
  value: unknown,
  status: GetReadinessResponses[200]['status'] | GetReadinessErrors[503]['status'],
) {
  return (
    object(value) &&
    value.status === status &&
    (value.version === undefined || typeof value.version === 'string') &&
    Object.keys(value).every((key) => key === 'version' || key === 'status')
  )
}

export function bindApiClient(transport: Transport, target: 'direct' | 'proxy'): ApiClient {
  async function probe(
    path: GetReadinessData['url'] | GetLivenessData['url'],
    options?: RequestOptions,
  ) {
    const { status, data, requestId, json, noStore } = await send(transport, path, options, 3_000)
    if (requestId && json && noStore) {
      if (status === 200 && matches(data, 'ok')) {
        const result: GetReadinessResponses[200] & { requestId: string } = {
          status: 'ok',
          requestId,
        }
        if (object(data) && typeof data.version === 'string') result.version = data.version
        return result
      }
      if (
        status === 503 &&
        (target === 'proxy' || path === '/api/health/ready') &&
        matches(data, 'unavailable')
      )
        throw new ApiError('http', status, requestId)
    }
    throw new ApiError('validation', status, requestId)
  }
  const client: ApiClient = {
    getReadiness: (options) => probe('/api/health/ready', options),
    getLiveness: (options) => probe('/api/health/live', options),
  }
  return Object.freeze(client)
}
