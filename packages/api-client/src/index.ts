import { createTransport, type TransportOptions } from '@vector-lab/http'
import { bindApiClient, type ApiClient, ApiError } from './endpoints.js'

export { ApiError, type ApiClient, type ApiErrorKind, type RequestOptions } from './endpoints.js'

export type ApiClientOptions = Pick<TransportOptions, 'baseUrl' | 'fetch' | 'headers'>

/** 仅供受信装配。默认同源代理，有可信来源时直接调用 NestJS。 */
export function createApiClient(
  options: ApiClientOptions = {},
  target: 'direct' | 'proxy' = options.baseUrl ? 'direct' : 'proxy',
): ApiClient {
  try {
    const transport = createTransport({
      baseUrl: options.baseUrl,
      fetch: options.fetch,
      headers: options.headers,
      allowedHeaders: options.baseUrl && target === 'direct' ? ['x-ssr-token', 'x-client-id'] : [],
    })
    return bindApiClient(transport, target)
  } catch {
    throw new ApiError('validation')
  }
}

export const getReadiness: ApiClient['getReadiness'] = (options) =>
  createApiClient().getReadiness(options)
export const getLiveness: ApiClient['getLiveness'] = (options) =>
  createApiClient().getLiveness(options)
