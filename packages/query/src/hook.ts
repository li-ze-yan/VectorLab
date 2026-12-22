import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import {
  checkWaitOptions,
  resourceFor,
  subscriptionKey,
  watchDeadline,
  type QueryDefinition,
  type WaitOptions,
} from './query.js'
import { QueryTaskError } from './task.js'

// Components that need a shorter per-view deadline can leave the observation
// independently. Other observers of this cache entry remain subscribed.
export function useManagedQuery<T, S, E>(
  definition: QueryDefinition<T, S, E>,
  wait: WaitOptions = {},
) {
  resourceFor(definition)
  checkWaitOptions(wait)
  const { waitMs, signal } = wait
  const client = useQueryClient()
  const [subscription] = useState(() => ({}))
  const hash = hashKey(definition.queryKey)
  const [failure, setFailure] = useState<{
    hash: string
    client: typeof client
    error: QueryTaskError
    signal?: AbortSignal
  }>()
  const expired =
    failure?.hash === hash && failure.client === client && signal === failure.signal
      ? failure.error
      : undefined
  const active = !expired && !signal?.aborted
  const options = {
    ...definition,
    enabled: active && definition.enabled,
    subscribed: active,
    [subscriptionKey]: subscription,
  }
  const result = useQuery<T, E, S>(options)
  useEffect(() => {
    // 等待时限只覆盖在途请求，取消信号覆盖订阅本身，含新鲜缓存命中和重验间隙。
    if (!active || !definition.enabled || (!result.isFetching && !signal)) return
    const options = { signal, waitMs: result.isFetching ? waitMs : undefined }
    return watchDeadline(client, hash, subscription, options, (reason) =>
      setFailure({ hash, client, signal, error: new QueryTaskError(reason) }),
    )
  }, [client, hash, subscription, signal, waitMs, active, definition.enabled, result.isFetching])
  if (!active)
    return {
      status: 'error' as const,
      error: expired ?? new QueryTaskError('cancelled'),
      data: undefined,
      isFetching: false,
    }
  return {
    status: result.status,
    error: result.error,
    data: result.data,
    isFetching: result.isFetching,
  }
}
