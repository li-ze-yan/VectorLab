import { randomBytes } from 'node:crypto'
import { createStartHandler, StartServer } from '@tanstack/react-start/server'
import {
  createSsrStreamResponse,
  getSsrStatus,
  transformReadableStreamWithRouter,
} from '@tanstack/react-router/ssr/server'
import { createElement } from 'react'
import { renderToReadableStream } from 'react-dom/server'
import { failureDocument } from './loading/failure.server'
import { documentHeaders } from './security.server'
import { publicProbe } from './transport.server'
import type { Health } from './health'
import { parseThemeCookie } from './modules/theme'

const start = createStartHandler(async ({ router, request, responseHeaders }) => {
  const { signal } = request
  const match = router.state.matches.at(-1)
  const verdict = (
    match?.routeId === '/' || (__LAB__ && match?.routeId === '/lab/error')
      ? match.loaderData
      : undefined
  ) as Health | { state: 'error' } | undefined
  const fallback = () =>
    failureDocument(parseThemeCookie(request.headers.get('cookie') ?? undefined))
  const status = getSsrStatus(router)
  const code =
    status !== 200
      ? status
      : verdict?.state === 'unavailable'
        ? 503
        : verdict?.state === 'error'
          ? 500
          : status
  // React 会把 Suspense 内的同步错误交给 onError 而非拒绝整个流。
  // 在首段可写前完成状态判定，发头后仅由局部边界处理，绝不回显原始异常。
  let failed = false
  try {
    const stream = await renderToReadableStream(createElement(StartServer, { router }), {
      signal,
      nonce: router.options.ssr?.nonce,
      progressiveChunkSize: Number.POSITIVE_INFINITY,
      onError: () => {
        failed = true
        return 'RENDER_FAILED'
      },
    })
    if (failed) {
      await stream.cancel().catch(() => {})
      return fallback()
    }
    const body = transformReadableStreamWithRouter(router, stream, {
      rendererSafePoint: 'script-close',
      signal,
    })
    return createSsrStreamResponse(
      router,
      new Response(body, { headers: responseHeaders, status: code }),
    )
  } catch {
    signal.throwIfAborted()
    return fallback()
  }
})

export default {
  async fetch(request: Request) {
    const { pathname } = new URL(request.url)
    if (pathname === '/version.txt')
      return new Response(__REVISION__ + '\n', {
        headers: {
          'Cache-Control': 'no-cache, must-revalidate',
          'Content-Type': 'text/plain; charset=utf-8',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    if (pathname === '/api' || pathname.startsWith('/api/')) return publicProbe(request, pathname)
    const nonce = randomBytes(24).toString('base64')
    request.headers.set('x-vector-nonce', nonce)
    const response = await start(request)
    for (const [key, value] of Object.entries(documentHeaders(nonce, __LAB__, import.meta.env.DEV)))
      response.headers.set(key, value)
    return response
  },
}
