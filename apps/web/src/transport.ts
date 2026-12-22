import { ApiError, createApiClient, type ApiClientOptions } from '@vector-lab/api-client'

export function classifyFailure(error: unknown) {
  if (!(error instanceof ApiError)) return { kind: 'unknown' }
  const { kind, status, retryAt } = error
  return { kind, status, retryAt }
}

// 只有应用入口持有目标和传输选项，业务层收到的端点已经完成绑定。
export function bindTransport(options: ApiClientOptions = {}) {
  if (options.baseUrl) return createApiClient(options)
  const send = options.fetch ?? globalThis.fetch
  return createApiClient({
    ...options,
    fetch: (input, init) =>
      input === '/api/health/live' || input === '/api/health/ready'
        ? send(input, { ...init, credentials: 'omit' })
        : send(input, init),
  })
}
