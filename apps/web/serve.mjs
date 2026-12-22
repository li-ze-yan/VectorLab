import { createHmac } from 'node:crypto'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
const lab = process.argv.includes('--lab')
const output = lab ? './.tanstack/lab-dist' : './dist'
const { default: handler } = lab
  ? await import('./.tanstack/lab-dist/server/server.js')
  : await import('./dist/server/server.js')
// 在 serve 替换全局 Response 前载入适配器的已处理标记。
const { RESPONSE_ALREADY_SENT } = await import('@hono/node-server/utils/response')

const web = new Hono()
web.use(
  '/assets/*',
  serveStatic({
    root: output + '/client',
    onFound(path, ctx) {
      ctx.header('X-Content-Type-Options', 'nosniff')
      ctx.header(
        'Cache-Control',
        /-[a-zA-Z0-9_-]{8,}\.[a-z0-9]+$/.test(path)
          ? 'public, max-age=31536000, immutable'
          : 'no-cache',
      )
    },
  }),
)
web.all('*', async (ctx) => {
  const request = ctx.req.raw
  request.headers.delete('x-vector-client')
  const peer = ctx.env.incoming.socket.remoteAddress
  if (peer && process.env.SSR_TOKEN) {
    request.headers.set(
      'x-vector-client',
      createHmac('sha256', process.env.SSR_TOKEN).update(peer).digest('hex'),
    )
  }
  try {
    return await handler.fetch(request)
  } catch (error) {
    // Hono 默认将未处理的异常打印并转换成 500。连接关闭后不再提交任何响应。
    if (request.signal.aborted) return RESPONSE_ALREADY_SENT
    throw error
  }
})
const server = serve({
  async fetch(request, env) {
    const response = await web.fetch(request, env)
    // Hono 会为 HEAD 重建响应，需在路由返回后把原始标记交给 Node 适配器。
    return request.signal.aborted ? RESPONSE_ALREADY_SENT : response
  },
  port: Number(process.env.PORT ?? 3000),
  hostname: lab ? '127.0.0.1' : (process.env.HOST ?? '127.0.0.1'),
})
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close())
