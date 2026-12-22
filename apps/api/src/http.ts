import { NotReady } from './health/service.js'
const errors = new Map<number, [string, string]>([
  [400, ['INVALID_INPUT', '输入不符合要求']],
  [404, ['NOT_FOUND', '接口不存在']],
  [408, ['REQUEST_TIMEOUT', '请求超时']],
  [413, ['BODY_TOO_LARGE', '请求内容过大']],
  [415, ['UNSUPPORTED_TYPE', '不支持此内容类型']],
  [429, ['RATE_LIMITED', '访问频繁，请稍后重试']],
  [500, ['INTERNAL_ERROR', '请求处理失败']],
  [503, ['UNAVAILABLE', '服务暂不可用']],
  [504, ['GATEWAY_TIMEOUT', '请求超时']],
])

export function classifyRoute(method: string, path: string) {
  if (method !== 'GET' && method !== 'HEAD') return 'api'
  if (/^\/api\/health\/ready\/?$/i.test(path)) return 'ready'
  if (/^\/api\/health\/live\/?$/i.test(path)) return 'live'
  return 'api'
}

export const reasons = [
  ...Array.from(errors.values(), ([name]) => name),
  'capacity',
  'dependency',
  'shutdown',
  'internal',
  'configuration',
  'timeout',
  'cancelled',
  'REQUEST_FAILED',
]

export function failure(status: number, route: string, error: unknown) {
  // 进程已能处理请求。错过通用时限只记入诊断，不能让平台误判进程已失活。
  if (route === 'live' && status === 504)
    return { status: 200, body: { status: 'ok' }, reason: 'timeout' }
  if (route === 'ready')
    return {
      status: 503,
      body: { status: 'unavailable' },
      reason: error instanceof NotReady ? error.reason : status === 504 ? 'timeout' : 'internal',
    }
  const [code, message] = errors.get(status) ?? ['REQUEST_FAILED', '请求处理失败']
  return { status, body: { code, message }, reason: code }
}
