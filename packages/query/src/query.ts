import {
  QueryClient,
  QueryObserver,
  hashKey,
  isCancelledError,
  type QueryKey,
  type UseQueryOptions,
  type UseInfiniteQueryOptions,
  type InfiniteData,
} from '@tanstack/react-query'
import {
  checkRequest,
  checkOptions,
  duration,
  executeTask,
  fields,
  invalid,
  protectOptions,
  QueryTaskError,
  type Classifier,
  type ReadRequest,
} from './task.js'

type Parameter =
  | string
  | boolean
  | number
  | null
  | ReadonlyArray<Parameter>
  | { readonly [name: string]: Parameter }
declare const keyBrand: unique symbol
export type ResourceKey = QueryKey & { readonly [keyBrand]: true }
const keys = new WeakSet<object>()
export function requireKey(key: QueryKey) {
  if (!keys.has(key)) invalid()
}
export function normalize(value: unknown, ancestors = new Set<object>()): Parameter {
  if (typeof value === 'boolean' || typeof value === 'string' || value === null) return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'object' || ancestors.has(value)) return invalid()
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      if (
        Object.getPrototypeOf(value) !== Array.prototype ||
        Reflect.ownKeys(value).length !== value.length + 1
      )
        invalid()
      for (let i = 0; i < value.length; i++) {
        const prop = Object.getOwnPropertyDescriptor(value, i)
        if (!prop?.enumerable || !('value' in prop)) invalid()
      }
      return Object.freeze(value.map((part: Parameter) => normalize(part, ancestors)))
    }
    fields(value, Object.keys(value))
    return Object.freeze(
      Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, v]) => {
            if (
              /(?:token|password|secret|credential|authorization|email|phone|user.?id|__proto__)/i.test(
                k,
              )
            )
              invalid()
            return [k, normalize(v, ancestors)]
          }),
      ),
    )
  } finally {
    ancestors.delete(value)
  }
}
export function queryKey(
  module: string,
  resource: string,
  operation?: string,
  scope?: string,
  params?: Parameter,
): ResourceKey {
  const parts = [module, resource]
  if ((operation ?? 'read') !== 'read' || (scope ?? 'public') !== 'public' || params !== undefined)
    parts.push(operation ?? 'read', scope ?? 'public')
  if (parts.some((part) => typeof part !== 'string' || !part.trim())) invalid()
  const result = Object.freeze(params === undefined ? parts : [...parts, normalize(params)])
  keys.add(result)
  return result as ResourceKey
}

const minute = 60000
export const presets = {
  realtime: [0, minute],
  short: [30000, 5 * minute],
  normal: [5 * minute, 15 * minute],
  long: [30 * minute, 60 * minute],
  static: [Infinity, 24 * 60 * minute],
  health: [0, 0],
} as const
Object.values(presets).forEach(Object.freeze)
Object.freeze(presets)
type Strategy =
  | {
      preset?: Exclude<keyof typeof presets, 'health'>
      enabled?: boolean
      staleTime?: never
      gcTime?: never
    }
  | { preset: 'health'; enabled?: false; staleTime?: never; gcTime?: never }
  | { preset: 'manual'; enabled?: false; staleTime: number; gcTime: number }
type Settings<T, S, P> = Strategy & {
  key: ResourceKey
  request: ReadRequest<T, P>
  select?: (data: T) => S
  invalidate?: readonly ResourceKey[]
}
type Resource = {
  request: ReadRequest<unknown>
  hash: string
  signature: string
  auto: boolean
  health: boolean
  options: object
}
const definitions = new WeakMap<object, Resource>()
const queries = new WeakMap<object, Resource>()
export function resourceFor(definition: object) {
  const resource = queries.get(definition)
  if (!resource) invalid()
  return resource
}
const waiting = new WeakMap<object, { end: number; timeout: () => void; cancel?: () => void }>()
export const subscriptionKey = Symbol()
export function watchDeadline(
  client: QueryClient,
  hash: string,
  subscription: object,
  { signal, waitMs }: WaitOptions,
  fail: (reason: 'cancelled' | 'timeout') => void,
) {
  const observer = client
    .getQueryCache()
    .get(hash)
    ?.observers.find((item) => Reflect.get(item.options, subscriptionKey) === subscription)
  if (!observer) return
  const end = waitMs === undefined ? Infinity : Date.now() + waitMs
  const timeout = () => finish('timeout')
  const cancel = () => finish('cancelled')
  const timer = waitMs !== undefined && waitMs < 15000 ? setTimeout(timeout, waitMs) : undefined
  // React 的下一次渲染可能晚于网络恢复。复核到期后同步解除这个观察者，
  // 使末位退出立刻中止传输，同时保留其他使用方的订阅。
  function finish(reason?: 'cancelled' | 'timeout') {
    if (!observer || !waiting.delete(observer)) return
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
    if (!reason || (reason === 'timeout' && !observer.getCurrentResult().isFetching)) return
    observer.destroy()
    fail(reason)
  }
  waiting.set(observer, { end, timeout })
  if (signal?.aborted) cancel()
  else signal?.addEventListener('abort', cancel, { once: true })
  return () => finish()
}
const resources = new WeakMap<QueryClient, Map<string, Resource>>()
const classifiers = new WeakMap<QueryClient, Classifier>()
export function register(client: QueryClient, key: QueryKey, resource: Resource) {
  const store = resources.get(client)
  if (!store) invalid()
  const hash = hashKey(key)
  const known = store.get(hash)
  if (hash !== resource.hash || (known && known.signature !== resource.signature))
    throw new QueryTaskError('conflict')
  if (!known) store.set(hash, resource)
  return known ?? resource
}
export function registered(client: QueryClient, hash: string) {
  return resources.get(client)?.get(hash)
}
export function activeScope(client: QueryClient) {
  return resources.has(client)
}
class ScopedClient extends QueryClient {
  override defaultMutationOptions: QueryClient['defaultMutationOptions'] = (opts) => {
    if (opts) checkOptions(opts, true)
    return super.defaultMutationOptions(opts)
  }
  override defaultQueryOptions: QueryClient['defaultQueryOptions'] = (opts) => {
    checkOptions(opts, false)
    const resource = typeof opts.queryFn === 'function' ? definitions.get(opts.queryFn) : undefined
    if (resource) {
      if (
        (!resource.auto && opts.enabled !== false) ||
        opts.suspense ||
        opts.persister ||
        opts.queryKeyHashFn ||
        Object.entries(resource.options).some(
          ([name, value]) => Reflect.get(opts, name) !== value,
        ) ||
        (opts.queryHash !== undefined && opts.queryHash !== resource.hash)
      )
        invalid()
      register(this, opts.queryKey, resource)
    }
    return super.defaultQueryOptions(opts)
  }
  override invalidateQueries: QueryClient['invalidateQueries'] = (filters, opts) =>
    super.invalidateQueries(filters, { ...opts, cancelRefetch: false })
}
export type ManagedQueryClient = QueryClient
export function createQueryClient(options: { classify?: Classifier } = {}): ManagedQueryClient {
  fields(options, ['classify'])
  const client = new ScopedClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  if (options.classify !== undefined && typeof options.classify !== 'function') invalid()
  if (options.classify) classifiers.set(client, options.classify)
  resources.set(client, new Map())
  // A dormant observer of a manual query must not keep a cancelled wait alive.
  client.getQueryCache().subscribe((event) => {
    if (event.type !== 'observerRemoved') return
    const { query } = event
    if (
      query.state.fetchStatus !== 'idle' &&
      query.getObserversCount() > 0 &&
      !query.isActive() &&
      !query.observers.some((observer) => waiting.has(observer))
    )
      void query.cancel({ revert: true })
  })
  return client
}
export function disposeQueryClient(client: ManagedQueryClient) {
  resources.delete(client)
  classifiers.delete(client)
  client.clear()
}

function policy<T, P>(
  input: Strategy & {
    key: QueryKey
    request: ReadRequest<T, P>
    invalidate?: readonly ResourceKey[]
    select?: unknown
  },
  page?: P,
) {
  const { key, request, preset = 'short', enabled, select, invalidate = [] } = input
  const infinite = page !== undefined
  fields(input, [
    'key',
    'request',
    'preset',
    'select',
    'enabled',
    'invalidate',
    ...(preset === 'manual' ? ['staleTime', 'gcTime'] : []),
    ...(infinite ? ['initialPageParam', 'getNextPageParam'] : []),
  ])
  requireKey(key)
  checkRequest(request)
  if (!Array.isArray(invalidate)) invalid()
  invalidate.forEach(requireKey)
  const health = preset === 'health'
  const auto = !health && preset !== 'manual'
  if (
    (enabled !== undefined && typeof enabled !== 'boolean') ||
    (!auto && enabled) ||
    (select !== undefined && typeof select !== 'function')
  )
    invalid()
  if (preset !== 'manual' && !Object.hasOwn(presets, preset)) invalid()
  const [staleTime, gcTime] =
    input.preset === 'manual' ? [input.staleTime, input.gcTime] : presets[input.preset ?? 'short']
  if (!(typeof staleTime === 'number' && staleTime >= 0 && Number.isFinite(gcTime) && gcTime >= 0))
    invalid()
  const initial = infinite ? normalize(page) : null
  const queryKey = infinite
    ? Object.freeze([Object.freeze({ pagination: 'infinite', initial }), ...key])
    : key
  const signature = JSON.stringify([
    request.endpoint,
    request.contract,
    request.parser ?? request.contract,
    request.replay === true,
    request.budgetMs,
    preset,
    String(staleTime),
    gcTime,
    invalidate,
    infinite,
    initial,
  ])
  const options = {
    staleTime,
    gcTime,
    networkMode: 'always' as const,
    retry: false as const,
    retryOnMount: false,
    refetchOnMount: auto,
    refetchOnWindowFocus: auto && afterSuccess,
    refetchOnReconnect: auto && afterSuccess,
    refetchInterval: false as const,
  }
  const resource = { request, hash: hashKey(queryKey), signature, auto, health, options }
  function queryFn({
    client,
    signal,
    pageParam,
  }: {
    client: QueryClient
    signal: AbortSignal
    pageParam?: unknown
  }) {
    // TanStack can adopt a later observer's queryFn. Reuse the original
    // operation even when the module reconstructs equivalent closures.
    const bound = register(client, queryKey, resource)
    function checkWaits() {
      // Throttled tabs can process an online event before a stale timer fires.
      const query = client.getQueryCache().get(resource.hash)
      for (const observer of [...(query?.observers ?? [])]) {
        const wait = waiting.get(observer)
        if (!wait) continue
        if (signal.aborted) wait.cancel?.()
        else if (Date.now() >= wait.end) wait.timeout()
      }
    }
    // TanStack may resolve a cancelled refresh with the previous cached value.
    // Explicit waiters must still observe cancellation.
    signal.addEventListener('abort', checkWaits, { once: true })
    return executeTask(
      bound.request as ReadRequest<T, P>,
      signal,
      health,
      pageParam as P,
      classifiers.get(client),
      checkWaits,
    ).finally(() => signal.removeEventListener('abort', checkWaits))
  }
  definitions.set(queryFn, resource)
  return { queryKey, queryFn, ...options, enabled: auto && enabled !== false }
}
function afterSuccess(query: { state: { status: string } }) {
  return query.state.status === 'success'
}
const definitionBrand = Symbol()
export type QueryDefinition<T, S = T, E = Error> = Readonly<
  UseQueryOptions<T, E, S> & {
    queryKey: ResourceKey
    staleTime: number
    gcTime: number
    enabled: boolean
    [definitionBrand]: true
  }
>
export function defineQuery<T, S = T, E = Error>(
  input: Settings<T, S, never>,
): QueryDefinition<T, S, E> {
  const options = policy(input)
  const result = protectOptions('query', {
    ...options,
    queryKey: input.key,
    select: input.select,
    [definitionBrand]: true as const,
  })
  queries.set(result, definitions.get(options.queryFn)!)
  return result
}
export function defineInfiniteQuery<T, P, S = InfiniteData<T, P>, E = Error>(
  input: Omit<Settings<T, S, P>, 'select' | 'preset'> &
    Strategy & {
      initialPageParam: P
      getNextPageParam: (last: T, pages: T[]) => P | undefined | null
      select?: (data: InfiniteData<T, P>) => S
    },
): UseInfiniteQueryOptions<T, E, S, QueryKey, P> {
  if (input.initialPageParam === undefined || typeof input.getNextPageParam !== 'function')
    invalid()
  return protectOptions('infinite', {
    ...policy(input, input.initialPageParam),
    select: input.select,
    initialPageParam: normalize(input.initialPageParam) as P,
    getNextPageParam: input.getNextPageParam,
  })
}

export type WaitOptions = { signal?: AbortSignal; waitMs?: number }
export function checkWaitOptions(wait: WaitOptions) {
  fields(wait, ['signal', 'waitMs'])
  if (wait.signal !== undefined && !(wait.signal instanceof AbortSignal)) invalid()
  if (wait.waitMs !== undefined) duration(wait.waitMs)
}

export async function loadQuery<T, S, E>(
  client: ManagedQueryClient,
  definition: QueryDefinition<T, S, E>,
  wait: WaitOptions = {},
): Promise<S> {
  checkWaitOptions(wait)
  const { signal, waitMs } = wait
  if (signal?.aborted) throw new QueryTaskError('cancelled')
  const end = waitMs === undefined ? Infinity : Date.now() + waitMs
  const resource = resourceFor(definition)
  register(client, definition.queryKey, resource)
  const observer = new QueryObserver<T, E, S>(client, { ...definition, enabled: false })
  const query = observer.getCurrentQuery()
  if (
    resource.auto &&
    query.state.fetchStatus === 'idle' &&
    !query.isStaleByTime(definition.staleTime)
  ) {
    const result = observer.getCurrentResult()
    if (result.isError) throw result.error
    return result.data as S
  }
  const release = observer.subscribe(() => {})
  return new Promise<S>((resolve, reject) => {
    let complete = false
    let timer: ReturnType<typeof setTimeout> | undefined
    function finish(done: () => void) {
      if (complete) return
      complete = true
      signal?.removeEventListener('abort', cancel)
      clearTimeout(timer)
      waiting.delete(observer)
      release()
      done()
    }
    function fail(reason: unknown) {
      finish(() => reject(isCancelledError(reason) ? new QueryTaskError('cancelled') : reason))
    }
    function cancel() {
      fail(new QueryTaskError('cancelled'))
    }
    function timeout() {
      fail(new QueryTaskError('timeout'))
    }
    waiting.set(observer, { end, timeout, cancel })
    signal?.addEventListener('abort', cancel, { once: true })
    if (waitMs !== undefined && waitMs <= 15000) timer = setTimeout(timeout, waitMs)
    observer.refetch({ cancelRefetch: false, throwOnError: true }).then((result) => {
      if (Date.now() >= end) return timeout()
      if (!resources.has(client)) return cancel()
      if (result.isError) return fail(result.error)
      finish(() => resolve(result.data as S))
    }, fail)
  })
}

export async function prefetchQuery<T, S, E>(
  client: ManagedQueryClient,
  definition: QueryDefinition<T, S, E>,
  wait?: WaitOptions,
) {
  if (!resourceFor(definition).auto) invalid()
  await loadQuery(client, definition, wait)
}
