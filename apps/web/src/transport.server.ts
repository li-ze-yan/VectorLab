import { getRequestHeader } from '@tanstack/react-start/server'
import { ApiError, createApiClient, type ApiClientOptions } from '@vector-lab/api-client'

function apiOrigin() {
  const source = process.env.API_ORIGIN ?? 'http://127.0.0.1:3001'
  // 先核对原串，避免 URL 规范化隐藏路径回退、空查询或凭据。
  if (!/^https?:\/\/[^/?#\\\s@]+\/?$/i.test(source)) return
  return URL.parse(source)?.origin
}

export function serverOptions(): ApiClientOptions {
  const baseUrl = apiOrigin()
  // Leave the router usable for unknown paths and independent error pages.
  if (!baseUrl)
    return {
      fetch: async () => {
        throw new Error('API_ORIGIN 格式不正确')
      },
    }
  const token = process.env.SSR_TOKEN
  const clientId = !import.meta.env.DEV && getRequestHeader('x-vector-client')
  return {
    baseUrl,
    ...(token && clientId ? { headers: { 'x-ssr-token': token, 'x-client-id': clientId } } : {}),
  }
}

// Only expose the public probe contract. Never forward identity headers or an
// unchecked response body. HEAD performs the same validation and omits the body.
export async function publicProbe(request: Request, path: string) {
  const deadline = Date.now() + 3000
  const checkConnection = () => {
    if (request.signal.aborted) throw new DOMException('请求已取消', 'AbortError')
  }
  checkConnection()
  if (path !== '/api/health/ready' && path !== '/api/health/live')
    return new Response(null, { status: 404 })
  if (!['GET', 'HEAD'].includes(request.method))
    return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } })
  const length = request.headers.get('content-length')
  if (request.headers.has('transfer-encoding') || (length !== null && !/^0+$/.test(length)))
    return new Response(null, { status: 400, headers: { 'Cache-Control': 'no-store' } })
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  })
  function respond(
    status: number,
    body: { status: 'ok' | 'unavailable'; version?: string },
    id?: string,
  ) {
    headers.set('X-Request-ID', id ?? crypto.randomUUID())
    return new Response(request.method === 'HEAD' ? null : JSON.stringify(body), {
      status,
      headers,
    })
  }
  const baseUrl = apiOrigin()
  if (!baseUrl) return respond(503, { status: 'unavailable' })
  let retryAfter: string | undefined
  try {
    const api = createApiClient({
      baseUrl,
      fetch: async (input, init) => {
        const response = await fetch(input, init)
        const value = response.headers.get('retry-after')
        if (value && /^\d{1,6}$/.test(value)) retryAfter = value
        return response
      },
    })
    const check = path === '/api/health/ready' ? api.getReadiness : api.getLiveness
    const { status, version, requestId } = await check({
      signal: request.signal,
      remainingMs: deadline - Date.now(),
    })
    checkConnection()
    if (Date.now() >= deadline) return respond(503, { status: 'unavailable' }, requestId)
    return respond(200, { status, version }, requestId)
  } catch (error) {
    checkConnection()
    // 仅在端点已核验直连 ready 的 503 后转交安全的等待秒数。
    if (error instanceof ApiError && error.kind === 'http' && error.status === 503 && retryAfter)
      headers.set('Retry-After', retryAfter)
    return respond(
      503,
      { status: 'unavailable' },
      error instanceof ApiError ? error.requestId : undefined,
    )
  }
}
