// @vitest-environment jsdom
import { afterEach, beforeEach, expect, expectTypeOf, it, vi } from 'vitest'
import { createElement, type ReactNode } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import {
  QueryClientProvider,
  QueryObserver,
  MutationObserver,
  useInfiniteQuery,
  useMutation,
  useQuery,
  queryOptions,
  onlineManager,
  focusManager,
} from '@tanstack/react-query'
import {
  createQueryClient,
  defineQuery,
  defineRequest,
  queryKey,
  loadQuery,
  prefetchQuery,
  disposeQueryClient,
  useManagedQuery,
  defineInfiniteQuery,
  defineMutation,
  QueryTaskError,
  type TaskContext,
} from '../src/index.js'

const key = queryKey('catalog', 'items', 'list', 'public', { category: 'all', page: 1 })
const source = { endpoint: 'items', contract: 'v1' }
const value = { count: 2 }
const execute = async () => value
const request = defineRequest({ ...source, execute })
let client: ReturnType<typeof createQueryClient>
function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client }, children)
}
beforeEach(() => {
  vi.useFakeTimers()
  client = createQueryClient()
})
afterEach(() => {
  cleanup()
  disposeQueryClient(client)
  onlineManager.setOnline(true)
  focusManager.setFocused(undefined)
  vi.useRealTimers()
})

function tracked() {
  const calls: TaskContext[] = []
  const done: Array<(value: { count: number }) => void> = []
  const task = defineRequest({
    ...source,
    execute: (input: TaskContext) => {
      calls.push(input)
      return new Promise<typeof value>((resolve) => done.push(resolve))
    },
  })
  const definition = defineQuery({ key, request: task })
  return { calls, done, definition, task }
}
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

it('归一化结果参数，拒绝危险键与运行时越权选项', () => {
  expect(queryKey('catalog', 'items', 'list', 'public', { page: 1, category: 'all' })).toEqual(key)
  expect(queryKey('catalog', 'items', 'read', 'public')).toEqual(queryKey('catalog', 'items'))
  expect(queryKey('catalog', 'items', 'detail', 'private')).not.toEqual(key)
  for (const input of [{ token: 'fixture' }, new Date(), { bad: undefined }, () => 1, NaN]) {
    expect(() => queryKey('m', 'r', 'read', 'scope', input as never)).toThrow(QueryTaskError)
  }
  expect(() => defineRequest({ ...source, execute, parser: ' ' })).toThrow(QueryTaskError)
  const valid = { key, request }
  for (const bad of [
    { preset: 'manual' },
    { preset: 'manual', staleTime: 3, gcTime: 4, enabled: true },
    { preset: 'health', enabled: true },
    { retry: 4 },
    { queryKey: [] },
    { staleTime: 0 },
    { preset: 'missing' },
    { select: 1 },
    { key: ['inline'] },
    { request: { ...request } },
  ]) {
    expect(() => defineQuery({ ...valid, ...bad } as never)).toThrow(QueryTaskError)
  }
  expect(client.getQueryCache().getAll()).toHaveLength(0)
  const def = defineQuery(valid)
  for (const injected of [
    { retry: 1 },
    { staleTime: Infinity },
    { suspense: true },
    { refetchOnWindowFocus: true },
    { networkMode: 'online' },
    { queryFn: execute },
    { initialData: value },
    { enabled: () => true },
  ]) {
    expect(() => new QueryObserver(client, { ...def, ...injected } as never)).toThrow(
      QueryTaskError,
    )
  }
  expect(client.getQueryCache().getAll()).toHaveLength(0)
  const save = defineMutation({ key, request: { method: 'POST', execute } })
  for (const injected of [{ retry: 2 }, { mutationFn: execute }, { mutationKey: ['override'] }]) {
    expect(() => new MutationObserver(client, { ...save, ...injected } as never)).toThrow(
      QueryTaskError,
    )
  }
  expect(client.getMutationCache().getAll()).toHaveLength(0)
  const invalidDefinitions = () => {
    // @ts-expect-error 开启自动重试必须明确声明 GET
    defineRequest({ ...source, execute, replay: true })
    // @ts-expect-error 乐观写必须绑定目标
    defineMutation({ key, request: { method: 'PATCH', execute, optimistic: () => value } })
    // @ts-expect-error 只允许受控查询键
    defineQuery({ key: ['inline'], request })
    // @ts-expect-error 读取请求必须通过工厂生成
    defineQuery({ key, request: { ...source, execute } })
    // @ts-expect-error 不得为健康预设启用自动查询
    defineQuery({ key, request, preset: 'health', enabled: true })
    // @ts-expect-error 缺少手动策略回收时间
    defineQuery({ key, request, preset: 'manual', staleTime: 0 })
    // @ts-expect-error 禁止自行覆盖重试次数
    defineQuery({ key, request, retry: 2 })
  }
  expect(invalidDefinitions).toBeTypeOf('function')
})

it('官方 Hook 和构造器保留选择器、分页、错误及变更变量推断', () => {
  type ReadError = Error & { kind: 'read' }
  const def = defineQuery<typeof value, string, ReadError>({
    key,
    request,
    select: (item) => String(item.count),
  })
  const page = defineInfiniteQuery({
    key,
    request: defineRequest<typeof value, number>({ ...source, execute }),
    initialPageParam: 0,
    getNextPageParam: (last) => last.count,
  })
  expect(page.queryKey).not.toEqual(key)
  const write = defineMutation({
    key,
    request: { method: 'POST', execute: async (input: { n: number }) => input.n },
  })
  const { result } = renderHook(
    () => ({
      item: useQuery(queryOptions(def)),
      pages: useInfiniteQuery(page),
      save: useMutation(write),
    }),
    { wrapper },
  )
  expectTypeOf(result.current.item.data).toEqualTypeOf<string | undefined>()
  expectTypeOf(result.current.item.error).toEqualTypeOf<ReadError | null>()
  expectTypeOf(result.current.pages.data?.pages).toEqualTypeOf<(typeof value)[] | undefined>()
  expectTypeOf(result.current.save.variables).toEqualTypeOf<{ n: number } | undefined>()
  expectTypeOf(result.current.save.data).toEqualTypeOf<number | undefined>()
})

it('普通、分页与变更定义在 Hook 入口不匹配时拒绝执行和写缓存', () => {
  const run = vi.fn(execute)
  const ordinary = defineQuery({ key, request: defineRequest({ ...source, execute: run }) })
  const pages = defineInfiniteQuery({
    key,
    request: defineRequest<typeof value, number>({ ...source, execute: run }),
    initialPageParam: 0,
    getNextPageParam: (last) => last.count,
  })
  const write = defineMutation({ key, request: { method: 'POST', execute: run } })
  for (const hook of [
    () => useQuery(pages as never),
    () => useInfiniteQuery(ordinary as never),
    () => useMutation(ordinary as never),
    () => useQuery(write as never),
  ]) {
    expect(() => renderHook<unknown, void>(hook, { wrapper })).toThrow(QueryTaskError)
    expect(run).not.toHaveBeenCalled()
    expect(client.getQueryCache().getAll()).toHaveLength(0)
    expect(client.getMutationCache().getAll()).toHaveLength(0)
  }
})

it('同键冲突在观察前即被拒绝，不能读到其他定义的新鲜数据', async () => {
  const { task, calls, done, definition } = tracked()
  const variants = [
    defineQuery({ key, request: task, preset: 'long' }),
    defineQuery({ key, request: defineRequest({ ...source, execute, contract: 'v2' }) }),
    defineQuery({ key, request: defineRequest({ ...source, execute, parser: 'other' }) }),
    defineQuery({ key, request: task, invalidate: [queryKey('m', 'other')] }),
    defineQuery({ key, request: defineRequest({ ...source, execute, endpoint: 'other' }) }),
    defineQuery({ key, request: defineRequest({ ...source, execute, budgetMs: 1000 }) }),
    defineQuery({
      key,
      request: defineRequest({ ...source, execute, method: 'GET', replay: true }),
    }),
  ]
  new QueryObserver(client, definition)
  for (const other of variants) {
    expect(() => new QueryObserver(client, other)).toThrow('conflict')
    const inverse = createQueryClient()
    new QueryObserver(inverse, other)
    expect(() => new QueryObserver(inverse, definition)).toThrow('conflict')
    disposeQueryClient(inverse)
  }
  expect(calls).toHaveLength(0)
  const read = loadQuery(client, definition)
  for (const other of variants)
    await expect(loadQuery(client, other)).rejects.toMatchObject({ kind: 'conflict' })
  expect(calls).toHaveLength(1)
  const selected = loadQuery(client, defineQuery({ key, request, select: (item) => item.count }))
  done[0](value)
  expect(await read).toEqual(value)
  expect(await selected).toBe(2)
  for (const other of variants)
    await expect(loadQuery(client, other)).rejects.toMatchObject({ kind: 'conflict' })
  expect(client.getQueryData(key)).toEqual(value)
  expect(client.getQueryCache().getAll()).toHaveLength(1)
})

it.each([false, true])('组件、loader 和预取共享真实请求，短等待先加入 %s', async (first) => {
  const { calls, done, definition } = tracked()
  const short = () => loadQuery(client, definition, { waitMs: 1000 }).catch((error) => error.kind)
  const loader = first ? short() : undefined
  const { result } = renderHook(() => useQuery(definition), { wrapper })
  const pending = loader ?? short()
  const prefetch = prefetchQuery(client, definition)
  await advance(1000)
  expect(await pending).toBe('timeout')
  expect(calls).toHaveLength(1)
  expect(calls[0].remainingMs).toBe(15000)
  expect(calls[0].signal.aborted).toBe(false)
  expect(client.getQueryState(key)?.error).toBeNull()
  await advance(1000)
  done[0](value)
  await prefetch
  await advance(1)
  expect(result.current.data).toEqual(value)
  expect(client.getQueryState(key)?.dataUpdatedAt).toBe(Date.now() - 1)
  await loadQuery(client, definition)
  expect(calls).toHaveLength(1)
})

it('组件先超时不写共享失败，真实预取仍可完成', async () => {
  const { calls, done, definition } = tracked()
  const hook = renderHook(() => useManagedQuery(definition, { waitMs: 500 }), { wrapper })
  const pending = prefetchQuery(client, definition)
  await advance(500)
  expect(hook.result.current.error).toMatchObject({ kind: 'timeout' })
  expect(calls[0].signal.aborted).toBe(false)
  done[0](value)
  await pending
  expect(client.getQueryData(key)).toEqual(value)
  expect(hook.result.current.data).toBeUndefined()
})

it.each(['seed', 'loaded'])(
  '组件在 %s 新鲜缓存期间取消后立即退出，失效不再触发读取',
  async (phase) => {
    const { calls, done, definition } = tracked()
    if (phase === 'seed') client.setQueryData(key, value)
    const task = new AbortController()
    const hook = renderHook(
      () => useManagedQuery(definition, { signal: task.signal, waitMs: 50 }),
      {
        wrapper,
      },
    )
    if (phase === 'loaded') done[0](value)
    await advance(100)
    expect(hook.result.current.data).toEqual(value)
    act(() => task.abort())
    const invalidation = client.invalidateQueries({ queryKey: key })
    expect(calls).toHaveLength(phase === 'loaded' ? 1 : 0)
    expect(hook.result.current.error).toMatchObject({ kind: 'cancelled' })
    expect(client.getQueryData(key)).toEqual(value)
    expect(client.getQueryCache().find({ queryKey: key })?.getObserversCount()).toBe(0)
    await invalidation
  },
)

it('无效读取信号在创建观察者前即被拒绝', async () => {
  const { definition, calls } = tracked()
  const wait = { signal: {} as AbortSignal }
  await expect(loadQuery(client, definition, wait)).rejects.toMatchObject({ kind: 'invalid' })
  expect(() => renderHook(() => useManagedQuery(definition, wait), { wrapper })).toThrow(
    QueryTaskError,
  )
  expect(calls).toHaveLength(0)
  expect(client.getQueryCache().getAll()).toHaveLength(0)
})

it('组件主动取消后立刻结束末位等待，新信号能重新订阅并忽略旧响应', async () => {
  const { calls, done, definition } = tracked()
  const initial = new AbortController()
  const hook = renderHook((signal) => useManagedQuery(definition, { signal, waitMs: 500 }), {
    wrapper,
    initialProps: initial.signal,
  })
  act(() => initial.abort())
  expect(calls[0].signal.aborted).toBe(true)
  expect(hook.result.current.error).toMatchObject({ kind: 'cancelled' })
  hook.rerender(new AbortController().signal)
  expect(calls).toHaveLength(2)
  done[0]({ count: 99 })
  done[1](value)
  await advance(501)
  expect(hook.result.current.data).toEqual(value)
  expect(hook.result.current.error).toBeNull()
})

it.each([true, false])('后台延迟计时器不延长组件等待，恢复前复核剩余使用方 %s', async (other) => {
  onlineManager.setOnline(false)
  const { calls, done, definition } = tracked()
  const hook = renderHook(() => useManagedQuery(definition, { waitMs: 100 }), { wrapper })
  const pending = other ? prefetchQuery(client, definition) : undefined
  await act(async () => {
    vi.setSystemTime(Date.now() + 200)
    onlineManager.setOnline(true)
    await vi.advanceTimersByTimeAsync(1)
  })
  expect(hook.result.current.error).toMatchObject({ kind: 'timeout' })
  expect(calls).toHaveLength(other ? 1 : 0)
  if (pending) {
    done[0](value)
    await pending
  }
  expect(client.getQueryData(key)).toEqual(other ? value : undefined)
  expect(hook.result.current.data).toBeUndefined()
})

it('缓存失效重验不取消已有任务，卸载及部分取消不影响其他使用方', async () => {
  const { calls, done, definition } = tracked()
  const seed = loadQuery(client, definition)
  done[0](value)
  await seed
  await advance(30000)
  const hook = renderHook(() => useQuery(definition), { wrapper })
  const a = new AbortController()
  const b = new AbortController()
  const one = loadQuery(client, definition, { signal: a.signal })
  const two = prefetchQuery(client, definition, { signal: b.signal })
  const invalidated = client.invalidateQueries({ queryKey: key })
  expect(calls).toHaveLength(2)
  hook.unmount()
  a.abort()
  await expect(one).rejects.toMatchObject({ kind: 'cancelled' })
  expect(calls[1].signal.aborted).toBe(false)
  b.abort()
  await expect(two).rejects.toMatchObject({ kind: 'cancelled' })
  expect(calls[1].signal.aborted).toBe(true)
  await invalidated
  const latest = loadQuery(client, definition)
  done[1]({ count: 3 })
  done[2]({ count: 4 })
  expect(await latest).toEqual({ count: 4 })
  expect(client.getQueryData(key)).toEqual({ count: 4 })
})

it.each([
  ['short', 30000, 300000],
  ['realtime', 0, 60000],
  ['normal', 300000, 900000],
  ['long', 1800000, 3600000],
  ['static', Infinity, 86400000],
] as const)('预设 %s 新鲜期与回收时间', async (preset, stale, gc) => {
  const def = defineQuery({ key, request, preset })
  expect(def.staleTime).toBe(stale)
  expect(def.gcTime).toBe(gc)
  const hook = renderHook(() => useQuery(def), { wrapper })
  await advance(gc + 1)
  expect(client.getQueryData(key)).toEqual(value)
  hook.unmount()
  await advance(gc - 1)
  expect(client.getQueryData(key)).toEqual(value)
  await advance(1)
  expect(client.getQueryData(key)).toBeUndefined()
})

it.each(['manual', 'health'] as const)(
  '%s 挂载、重连、聚焦、失效无请求，显式调用复用在途',
  async (preset) => {
    const { calls, done, task } = tracked()
    const definition = defineQuery({
      key,
      request: task,
      ...(preset === 'manual' ? { preset, staleTime: 0, gcTime: 30 } : { preset }),
    })
    const view = renderHook(() => useQuery(definition), { wrapper })
    onlineManager.setOnline(false)
    onlineManager.setOnline(true)
    focusManager.setFocused(false)
    focusManager.setFocused(true)
    await client.invalidateQueries({ queryKey: key })
    expect(calls).toHaveLength(0)
    await expect(prefetchQuery(client, definition)).rejects.toMatchObject({ kind: 'invalid' })
    const controller = new AbortController()
    const a = loadQuery(client, definition, { signal: controller.signal })
    const b = loadQuery(client, definition)
    expect(calls).toHaveLength(1)
    controller.abort()
    await expect(a).rejects.toMatchObject({ kind: 'cancelled' })
    done[0](value)
    await b
    await client.invalidateQueries({ queryKey: key })
    await advance(1)
    expect(calls).toHaveLength(1)
    view.unmount()
  },
)

it.each(['offline', 'backoff'] as const)(
  '挂载组件在 %s 超期后重连和聚焦不再补发',
  async (phase) => {
    if (phase === 'offline') onlineManager.setOnline(false)
    const read = vi.fn(async () => {
      throw new Error('network')
    })
    const mounted = createQueryClient({ classify: () => ({ kind: 'network' }) })
    const def = defineQuery({
      key,
      request: defineRequest({
        ...source,
        method: 'GET',
        replay: true,
        budgetMs: 1000,
        execute: read,
      }),
    })
    const hook = renderHook(() => useQuery(def), {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client: mounted }, children),
    })
    focusManager.setFocused(false)
    await advance(1001)
    expect(hook.result.current.error).toMatchObject({ kind: 'timeout' })
    focusManager.setFocused(true)
    onlineManager.setOnline(true)
    await advance(1000)
    expect(read).toHaveBeenCalledTimes(phase === 'offline' ? 0 : 1)
    hook.unmount()
    disposeQueryClient(mounted)
  },
)

it.each(['loader', 'prefetch', 'component'] as const)(
  '首次读取末位 %s 退出才中止，立即重入使用新任务',
  async (last) => {
    const { calls, definition, done } = tracked()
    const a = new AbortController()
    const b = new AbortController()
    const prefetch = prefetchQuery(client, definition, { signal: b.signal }).catch(
      (error) => error.kind,
    )
    const loader = loadQuery(client, definition, { signal: a.signal }).catch((error) => error.kind)
    const hook = renderHook(() => useQuery(definition), { wrapper })
    if (last !== 'component') hook.unmount()
    if (last !== 'loader') a.abort()
    if (last !== 'prefetch') b.abort()
    expect(calls).toHaveLength(1)
    expect(calls[0].signal.aborted).toBe(false)
    if (last === 'component') hook.unmount()
    if (last === 'loader') a.abort()
    if (last === 'prefetch') b.abort()
    expect(calls[0].signal.aborted).toBe(true)
    const next = loadQuery(client, definition)
    done[0]({ count: 10 })
    done[1](value)
    expect(await next).toEqual(value)
    expect(await loader).toBe('cancelled')
    expect(await prefetch).toBe('cancelled')
    expect(client.getQueryData(key)).toEqual(value)
  },
)

it.each(['short', 'static'] as const)(
  '新鲜命中、过期及主动失效，仅重验当前观察资源 %s',
  async (preset) => {
    const { calls, task, done } = tracked()
    const def = defineQuery({ key, request: task, preset })
    const seed = prefetchQuery(client, def)
    done[0](value)
    await seed
    const hook = renderHook(() => useQuery(def), { wrapper })
    const first = client.getQueryState(key)?.dataUpdatedAt
    expect(hook.result.current.data).toEqual(value)
    await advance(29999)
    onlineManager.setOnline(false)
    onlineManager.setOnline(true)
    focusManager.setFocused(false)
    focusManager.setFocused(true)
    await advance(1)
    expect(calls).toHaveLength(1)
    focusManager.setFocused(false)
    focusManager.setFocused(true)
    await advance(1)
    expect(calls).toHaveLength(preset === 'short' ? 2 : 1)
    const invalidation = client.invalidateQueries({ queryKey: key, exact: true })
    const loader = loadQuery(client, def)
    const prefetch = prefetchQuery(client, def)
    const abort = new AbortController()
    const cancelled = loadQuery(client, def, { signal: abort.signal })
    abort.abort()
    await expect(cancelled).rejects.toMatchObject({ kind: 'cancelled' })
    expect(calls).toHaveLength(2)
    expect(calls[1].signal.aborted).toBe(false)
    expect(client.getQueryState(key)?.dataUpdatedAt).toBe(first)
    done[1]({ count: 5 })
    expect(await loader).toEqual({ count: 5 })
    await Promise.all([invalidation, prefetch])
    await advance(1)
    expect(hook.result.current.data).toEqual({ count: 5 })
    expect(client.getQueryData(key)).toEqual({ count: 5 })
    expect(client.getQueryState(key)?.dataUpdatedAt).toBe(Date.now() - 1)
  },
)

it.each([false, true])(
  '同端点、契约与解析标识的函数引用变化不能替换首次登记的读取，交换顺序 %s',
  async (reverse) => {
    const first = vi.fn(async () => ({ count: 1 }))
    const second = vi.fn(async () => ({ count: 2 }))
    const [canonical, later] = reverse ? [second, first] : [first, second]
    const count = reverse ? 2 : 1
    const original = defineQuery({ key, request: defineRequest({ ...source, execute: canonical }) })
    const view = defineQuery({
      key: queryKey('catalog', 'items', 'list', 'public', { page: 1, category: 'all' }),
      request: defineRequest({ ...source, execute: later, parser: source.contract }),
      select: (row) => row.count,
    })
    new QueryObserver(client, original)
    expect(await loadQuery(client, view)).toBe(count)
    expect(await loadQuery(client, original)).toEqual({ count })
    const hook = renderHook(() => useQuery(view), { wrapper })
    await advance(30001)
    await client.invalidateQueries({ queryKey: key })
    await advance(1)
    expect(hook.result.current.data).toBe(count)
    expect(canonical).toHaveBeenCalledTimes(2)
    expect(later).toHaveBeenCalledTimes(0)
    expect(client.getQueryData(key)).toEqual({ count })
    hook.unmount()
  },
)
