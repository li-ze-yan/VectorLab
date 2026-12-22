import { ApiError, type ApiClient } from '@vector-lab/api-client'

export function healthEndpoint(api: Pick<ApiClient, 'getReadiness'>) {
  return async (task: { signal: AbortSignal; remainingMs: number }) => {
    const { requestId } = await api.getReadiness({
      signal: task.signal,
      remainingMs: task.remainingMs,
    })
    // 版本来自 Web 自己的构建。连请求级缓存也不接收服务端版本。
    return { requestId }
  }
}
export function publicFailure(error: unknown) {
  if (!(error instanceof ApiError)) return {}
  if (error.kind === 'cancelled') throw error
  return error.requestId ? { requestId: error.requestId } : {}
}
