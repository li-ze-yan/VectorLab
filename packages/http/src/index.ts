export interface TransportOptions {
  readonly baseUrl?: string
  readonly fetch?: typeof fetch
  readonly headers?: HeadersInit
  readonly allowedHeaders?: readonly string[]
}

export interface Task {
  readonly signal?: AbortSignal
  readonly remainingMs?: number
}

export type Transport = (path: `/${string}`, task?: Task) => Promise<HttpResponse>

export interface HttpResponse {
  readonly status: number
  readonly requestId?: string
  readonly data: unknown
  readonly json: boolean
  readonly noStore: boolean
  readonly retryAt?: number
}

type Failure = 'network' | 'timeout' | 'cancelled' | 'parse' | 'validation' | 'unknown'

export class HttpError extends Error {
  constructor(
    readonly kind: Failure,
    readonly status?: number,
    readonly requestId?: string,
  ) {
    super('传输失败')
    this.name = 'HttpError'
  }
}

function origin(baseUrl: string) {
  if (baseUrl === '') return ''
  try {
    const url = new URL(baseUrl)
    if (/^https?:\/\/[^/?#\\\s@]+\/?$/i.test(baseUrl) && !url.username && !url.password)
      return url.origin
  } catch {
    // 不回显无效来源，避免把输入带入异常。
  }
  throw new HttpError('validation')
}

function checkPath(path: string) {
  if (typeof path !== 'string' || !/^\/(?!\/)/.test(path) || /[\\#\s]/.test(path))
    throw new HttpError('validation')
  const pathname = path.split('?')[0]
  if (/%2f|%5c|(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(pathname)) throw new HttpError('validation')
}

function retryAt(value: string | null) {
  if (!value) return
  if (/^\d+$/.test(value)) {
    const time = Date.now() + Number(value) * 1000
    return Number.isSafeInteger(time) ? time : undefined
  }
  const time = Date.parse(value)
  if (Number.isFinite(time) && new Date(time).toUTCString() === value)
    return Math.max(Date.now(), time)
}

function publicHeaders(options: TransportOptions) {
  try {
    const headers = new Headers()
    const source = new Headers(options.headers)
    for (const name of options.allowedHeaders ?? []) {
      const value = source.get(name)
      if (value !== null) headers.set(name, value)
    }
    return headers
  } catch {
    throw new HttpError('validation')
  }
}

/** 每个工厂在装配时固定可信来源与可传递的头。每次调用只执行一次 GET。 */
export function createTransport(options: TransportOptions = {}): Transport {
  const base = origin(options.baseUrl ?? '')
  const send = options.fetch ?? globalThis.fetch
  const headers = publicHeaders(options)

  return async (path, { signal, remainingMs = 15_000 } = {}) => {
    checkPath(path)
    if (
      (signal !== undefined && !(signal instanceof AbortSignal)) ||
      !Number.isFinite(remainingMs) ||
      remainingMs > 2_147_483_647
    )
      throw new HttpError('validation')
    if (signal?.aborted) throw new HttpError('cancelled')
    if (remainingMs <= 0) throw new HttpError('timeout')
    const deadline = Date.now() + remainingMs
    const controller = new AbortController()
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    let status: number | undefined
    let requestId: string | undefined
    let failure: HttpError | undefined

    // 注入的 Fetch 可能忽略取消。独立结束等待，并显式取消已锁定的读体流。
    let stop!: (kind: 'cancelled' | 'timeout') => void
    const interrupted = new Promise<never>((_, reject) => {
      stop = (kind) => {
        if (failure) return
        failure = new HttpError(kind, status, requestId)
        reject(failure)
        controller.abort()
        void reader?.cancel().catch(() => {})
      }
    })
    const cancel = () => stop('cancelled')
    const guard = () => {
      if (signal?.aborted) cancel()
      if (Date.now() >= deadline) stop('timeout')
      if (failure) throw failure
    }
    const timer = setTimeout(() => stop('timeout'), Math.ceil(remainingMs))
    signal?.addEventListener('abort', cancel, { once: true })
    async function read() {
      guard()
      const response = await send(base + path, {
        method: 'GET',
        cache: 'no-store',
        redirect: 'error',
        credentials: base ? 'omit' : 'same-origin',
        ...(base ? {} : { mode: 'same-origin' as const }),
        headers: new Headers(headers),
        signal: controller.signal,
      })
      if (failure || response.redirected) {
        void response.body?.cancel().catch(() => {})
        throw failure ?? new HttpError('validation')
      }
      status = response.status
      const id = response.headers.get('x-request-id')
      if (id && /^[A-Za-z0-9_-]{1,64}$/.test(id)) requestId = id
      const earliest = retryAt(response.headers.get('retry-after'))
      reader = response.body?.getReader()
      let text = ''
      const decoder = new TextDecoder()
      if (reader) {
        try {
          guard()
          for (;;) {
            const part = await reader.read()
            guard()
            if (part.done) break
            text += decoder.decode(part.value, { stream: true })
          }
          text += decoder.decode()
        } finally {
          reader.releaseLock()
          reader = undefined
        }
      }
      return {
        status,
        requestId,
        retryAt: earliest,
        json:
          response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ===
          'application/json',
        noStore: response.headers.get('cache-control')?.toLowerCase() === 'no-store',
        data: JSON.parse(text) as unknown,
      }
    }
    try {
      const result = await Promise.race([read(), interrupted])
      guard()
      return result
    } catch (error) {
      guard()
      const kind =
        error instanceof SyntaxError
          ? 'parse'
          : error instanceof TypeError
            ? 'network'
            : error instanceof HttpError
              ? error.kind
              : 'unknown'
      throw new HttpError(kind, status, requestId)
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
    }
  }
}
