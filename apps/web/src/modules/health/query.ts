import {
  defineQuery,
  defineRequest,
  loadQuery,
  queryKey,
  QueryTaskError,
  type ManagedQueryClient,
} from '@vector-lab/query'
import type { AppContext } from '../../health'
import { healthEndpoint, publicFailure } from './api'

export function createHealthCheck(
  client: ManagedQueryClient,
  api: Parameters<typeof healthEndpoint>[0],
): AppContext['checkHealth'] {
  const readiness = defineQuery({
    key: queryKey('health', 'readiness'),
    preset: 'health',
    request: defineRequest({ endpoint: 'ready', contract: 'v1', execute: healthEndpoint(api) }),
  })
  return async (signal) => {
    try {
      const { requestId } = await loadQuery(client, readiness, { signal })
      return { state: 'ready', requestId }
    } catch (error) {
      if (signal?.aborted || (error instanceof QueryTaskError && error.kind === 'cancelled'))
        throw new QueryTaskError('cancelled')
      const failure = publicFailure(error)
      if (typeof window !== 'undefined' && !window.navigator.onLine) return { state: 'offline' }
      return { state: 'unavailable', ...failure }
    }
  }
}
