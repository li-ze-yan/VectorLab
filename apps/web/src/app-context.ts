import {
  createQueryClient,
  disposeQueryClient,
  dehydratePublic,
  hydratePublic,
  type PublicRule,
} from '@vector-lab/query'
import { createNavigation } from '@vector-lab/router'
import { bindTransport, classifyFailure } from './transport'
import { createHealthCheck } from './modules/health/query'

export function createAppContext(
  options?: Parameters<typeof bindTransport>[0],
  signal?: AbortSignal,
) {
  const client = createQueryClient({ classify: classifyFailure })
  const navigation = createNavigation()
  const checkHealth = createHealthCheck(client, bindTransport(options))
  let disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    signal?.removeEventListener('abort', dispose)
    navigation.dispose()
    disposeQueryClient(client)
  }
  if (signal?.aborted) dispose()
  else signal?.addEventListener('abort', dispose, { once: true })
  // 目前只有健康结论需要交接，它走路由数据。其余查询须先显式登记字段。
  const rules: readonly PublicRule[] = []
  return {
    client,
    navigation,
    checkHealth,
    dehydrate: () => dehydratePublic(client, rules),
    hydrate: (payload: unknown) => hydratePublic(client, payload, rules),
    dispose,
  }
}
