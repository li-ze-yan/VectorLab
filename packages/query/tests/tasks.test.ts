import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { onlineManager, focusManager, MutationObserver } from '@tanstack/react-query'
import {
  defineQuery,
  defineRequest,
  defineMutation,
  queryKey,
  createQueryClient,
  disposeQueryClient,
  loadQuery,
  type TaskContext,
  type Failure,
} from '../src/index.js'

const key = queryKey('catalog', 'list', 'read', 'shared')
let client: ReturnType<typeof createQueryClient>
const source = { endpoint: 'read', contract: 'one' }
beforeEach(() => {
  vi.useFakeTimers()
  client = createQueryClient({ classify: (error) => error as Failure })
})
afterEach(() => {
  disposeQueryClient(client)
  onlineManager.setOnline(true)
  focusManager.setFocused(undefined)
  vi.useRealTimers()
})
const http = (status: number) => ({ kind: 'http', status })
it.each([
  { errors: [{ kind: 'network' }, http(502), http(503)], count: 3 },
  { errors: [http(504), { kind: 'timeout' }, http(502)], count: 3 },
  { errors: [{ kind: 'timeout' }, { kind: 'timeout' }], count: 2 },
  ...[400, 401, 403, 404, 429, 500].map((status) => ({ errors: [http(status)], count: 1 })),
  ...['business', 'cancelled', 'parse', 'validation', 'unknown'].map((kind) => ({
    errors: [{ kind, status: 502 }],
    count: 1,
  })),
])('重试预算和不可重放故障 $errors', async ({ errors, count }) => {
  let calls = 0
  const request = defineRequest({
    ...source,
    method: 'GET',
    replay: true,
    execute: async () => {
      throw errors[calls++]
    },
  })
  const result = loadQuery(client, defineQuery({ key, request })).catch((error) => error)
  await vi.advanceTimersByTimeAsync(15000)
  expect(await result).toEqual(errors.at(-1))
  expect(calls).toBe(count)
})

it('只有声明可重放的 GET 才能重试，健康探测始终零重试', async () => {
  const execute = vi.fn(async () => {
    throw http(503)
  })
  for (const preset of ['health', 'short'] as const) {
    const request = defineRequest({
      ...source,
      method: 'GET',
      replay: preset === 'health',
      execute,
    })
    await expect(
      loadQuery(client, defineQuery({ key: queryKey('m', preset), request, preset })),
    ).rejects.toEqual(http(503))
  }
  expect(execute).toHaveBeenCalledTimes(2)
})

it('有效 Retry-After 不可提前，后续尝试仅使用剩余期限', async () => {
  const records: TaskContext[] = []
  const request = defineRequest({
    ...source,
    method: 'GET',
    replay: true,
    execute: async (task: TaskContext) => {
      records.push(task)
      if (records.length === 1) throw { ...http(429), retryAt: Date.now() + 8000 }
      return 'ok'
    },
  })
  const pending = loadQuery(client, defineQuery({ key, request }))
  await vi.advanceTimersByTimeAsync(7999)
  expect(records).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(await pending).toBe('ok')
  expect(records.map((item) => item.remainingMs)).toEqual([15000, 7000])
})

it.each([NaN, Infinity, -1, 1e15])('拒绝无效及超预算的最早重试时间 %s', async (retryAt) => {
  const execute = vi.fn(async () => {
    throw { ...http(429), retryAt }
  })
  const request = defineRequest({ ...source, method: 'GET', replay: true, execute })
  await expect(loadQuery(client, defineQuery({ key, request }))).rejects.toMatchObject({
    status: 429,
  })
  expect(execute).toHaveBeenCalledTimes(1)
})

it.each(['offline', 'backoff', 'limit', 'body'] as const)(
  '总预算覆盖 %s，离线或转后台不续期，晚加入不补发',
  async (phase) => {
    if (phase === 'offline') onlineManager.setOnline(false)
    const execute = vi.fn(async ({ signal }: TaskContext) => {
      if (phase === 'body')
        return new Promise<number>((resolve) => signal.addEventListener('abort', () => resolve(7)))
      throw phase === 'limit' ? { ...http(429), retryAt: Date.now() + 800 } : http(502)
    })
    const request = defineRequest({
      ...source,
      method: 'GET',
      replay: true,
      budgetMs: 1000,
      execute,
    })
    const def = defineQuery({ key, request })
    const first = loadQuery(client, def).catch((error) => error)
    focusManager.setFocused(false)
    await vi.advanceTimersByTimeAsync(900)
    const late = loadQuery(client, def).catch((error) => error)
    await vi.advanceTimersByTimeAsync(100)
    expect(await first).toMatchObject({ kind: 'timeout' })
    expect(await late).toMatchObject({ kind: 'timeout' })
    focusManager.setFocused(true)
    onlineManager.setOnline(true)
    await vi.advanceTimersByTimeAsync(15000)
    expect(execute).toHaveBeenCalledTimes(phase === 'offline' ? 0 : 1)
    if (phase !== 'offline') expect(execute.mock.calls[0][0].signal.aborted).toBe(true)
    expect(client.getQueryData(key)).toBeUndefined()
  },
)

it.each(['last', 'dispose', 'health', 'backoff'] as const)('终止和清理 %s', async (mode) => {
  const execute = vi.fn(async (task: TaskContext) => {
    if (mode === 'backoff') throw http(502)
    return new Promise<number>((resolve) => task.signal.addEventListener('abort', () => resolve(3)))
  })
  const request = defineRequest({ ...source, method: 'GET', replay: true, execute })
  const abort = new AbortController()
  const pending = loadQuery(
    client,
    defineQuery({ key, request, preset: mode === 'health' ? 'health' : 'short' }),
    { signal: abort.signal, waitMs: mode === 'last' ? 500 : 15000 },
  ).catch((error) => error)
  await vi.advanceTimersByTimeAsync(1)
  if (mode === 'dispose') disposeQueryClient(client)
  if (mode === 'backoff') abort.abort()
  await vi.advanceTimersByTimeAsync(mode === 'health' ? 2999 : 499)
  expect(await pending).toMatchObject({
    kind: mode === 'dispose' || mode === 'backoff' ? 'cancelled' : 'timeout',
  })
  expect(execute).toHaveBeenCalledTimes(1)
  expect(execute.mock.calls[0][0].signal.aborted).toBe(true)
  expect(client.getQueryData(key)).toBeUndefined()
  disposeQueryClient(client)
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)(
  '重复 %s 防重，未知结果不重放，失败只回滚对应缓存',
  async (method) => {
    const other = queryKey('catalog', 'other')
    client.setQueryData(key, 1)
    client.setQueryData(other, 9)
    const execute = vi.fn(async (value: number) => {
      throw new Error(String(value))
    })
    const write = defineMutation({
      key: queryKey('actions', method),
      request: {
        method,
        execute,
        target: key,
        optimistic: (previous: number, value: number) => previous + value,
      },
    })
    const observer = new MutationObserver(client, write)
    const operations = Promise.allSettled([observer.mutate(2), observer.mutate(2)])
    await vi.advanceTimersByTimeAsync(1000)
    expect((await operations).map((op) => op.status)).toEqual(['rejected', 'rejected'])
    expect(execute).toHaveBeenCalledTimes(1)
    expect(client.getQueryData(key)).toBe(1)
    expect(client.getQueryState(key)?.isInvalidated).toBe(true)
    expect(client.getQueryData(other)).toBe(9)
    expect(client.getQueryState(other)?.isInvalidated).toBe(false)
  },
)

it('迟到失败不覆盖较新的成功', async () => {
  client.setQueryData(key, 1)
  let fail!: (reason: unknown) => void
  const old = new MutationObserver(
    client,
    defineMutation({
      key: queryKey('actions', 'older'),
      request: {
        method: 'PATCH',
        target: key,
        execute: () =>
          new Promise<number>((_, reject) => {
            fail = reject
          }),
        optimistic: (previous: number) => previous + 1,
      },
    }),
  )
  const next = new MutationObserver(
    client,
    defineMutation({
      key: queryKey('actions', 'newer'),
      request: {
        method: 'PATCH',
        target: key,
        execute: async () => 4,
        commit: (n: number) => n,
      },
    }),
  )
  const pending = old.mutate(undefined).catch((error) => error)
  await vi.advanceTimersByTimeAsync(0)
  expect(client.getQueryData(key)).toBe(2)
  await next.mutate(undefined)
  fail(http(504))
  await pending
  expect(client.getQueryData(key)).toBe(4)
  expect(client.getQueryState(key)?.isInvalidated).toBe(false)
})

it.each([
  [false, false, 1],
  [true, false, 20],
  ['invalidate', false, 1],
  [false, true, 30],
  [true, true, 30],
] as const)(
  '同目标并发乐观操作 A 成功 %s、B 成功 %s，只保留已确认值',
  async (firstOK, secondOK, expected) => {
    for (const reverse of [false, true]) {
      const target = queryKey('catalog', reverse ? 'reverse' : 'normal')
      const firstList = queryKey('catalog', 'firstList')
      const secondList = queryKey('catalog', 'secondList')
      client.setQueryData(target, 1)
      client.setQueryData(firstList, [1])
      client.setQueryData(secondList, [1])
      function edit(action: string, ok: boolean | 'invalidate', confirmed: number) {
        let settle!: () => void
        const mutation = defineMutation({
          key: queryKey('edit', action),
          invalidate: action === 'A' ? [firstList, target] : [secondList],
          request: {
            method: 'PATCH',
            target,
            optimistic: (previous: number) => previous + 1,
            execute: () =>
              new Promise<number>((resolve, reject) => {
                settle = () => (ok ? resolve(confirmed) : reject(http(503)))
              }),
            commit: ok === 'invalidate' ? undefined : (value: number) => value,
          },
        })
        const done = new MutationObserver(client, mutation)
          .mutate(undefined)
          .catch((error) => error)
        return async () => {
          settle()
          expect(await done).toEqual(ok ? confirmed : http(503))
        }
      }
      const first = edit('A', firstOK, 20)
      await vi.advanceTimersByTimeAsync(0)
      expect(client.getQueryData(target)).toBe(2)
      const second = edit('B', secondOK, 30)
      await vi.advanceTimersByTimeAsync(0)
      expect(client.getQueryData(target)).toBe(3)
      expect(client.getQueryCache().find({ queryKey: target })?.getObserversCount()).toBe(0)
      await (reverse ? second() : first())
      await (reverse ? first() : second())
      expect(client.getQueryData(target)).toBe(expected)
      expect(client.getQueryState(firstList)?.isInvalidated).toBe(Boolean(firstOK))
      expect(client.getQueryState(secondList)?.isInvalidated).toBe(Boolean(secondOK))
      if (firstOK !== true && !secondOK)
        expect(client.getQueryState(target)?.isInvalidated).toBe(true)
      if (secondOK) expect(client.getQueryState(target)?.isInvalidated).toBe(false)
    }
  },
)

it.each(['commit', 'invalidate'])(
  '同一目标的普通写操作，先写成功时后写待定或失败不吞掉 %s',
  async (mode) => {
    client.setQueryData(key, 1)
    function edit(action: string) {
      let settle!: () => void
      const mutation = defineMutation({
        key: queryKey('edit', action),
        request: {
          method: 'PATCH',
          target: key,
          execute: () =>
            new Promise<number>((resolve, reject) => {
              settle = () => (action === 'A' ? resolve(20) : reject(http(503)))
            }),
          commit: mode === 'commit' ? (value: number) => value : undefined,
        },
      })
      const done = new MutationObserver(client, mutation).mutate(undefined).catch((error) => error)
      return () => {
        settle()
        return done
      }
    }
    const first = edit('A')
    const second = edit('B')
    await vi.advanceTimersByTimeAsync(0)
    expect(await first()).toBe(20)
    expect(await second()).toEqual(http(503))
    expect(client.getQueryData(key)).toBe(mode === 'commit' ? 20 : 1)
    expect(client.getQueryState(key)?.isInvalidated).toBe(mode === 'invalidate')
  },
)

it.each(['commit', 'optimistic', 'invalidate'])(
  '写成功时停止提交前开始的冲突读取，迟到结果不能覆盖新值或撤销失效 %s',
  async (mode) => {
    client.setQueryData(key, 1)
    let finish!: (value: number) => void
    const execute = () =>
      new Promise<number>((resolve) => {
        finish = resolve
      })
    const def = defineMutation({
      key: queryKey('actions', 'update'),
      request:
        mode === 'invalidate'
          ? { method: 'PUT', execute }
          : {
              method: 'PUT',
              execute,
              target: key,
              commit: (value: number) => value,
              optimistic: mode === 'optimistic' ? () => 2 : undefined,
            },
      invalidate: mode === 'invalidate' ? [key] : [],
    })
    const write = new MutationObserver(client, def).mutate(undefined)
    await vi.advanceTimersByTimeAsync(0)
    let late!: (value: number) => void
    const request = defineRequest({
      ...source,
      execute: () =>
        new Promise<number>((resolve) => {
          late = resolve
        }),
    })
    const pending = loadQuery(client, defineQuery({ key, request, preset: 'realtime' })).catch(
      (error) => error.kind,
    )
    finish(3)
    await write
    late(1)
    expect(await pending).toBe('cancelled')
    expect(client.getQueryData(key)).toBe(mode === 'invalidate' ? 1 : 3)
    expect(client.getQueryState(key)?.isInvalidated).toBe(mode === 'invalidate')
  },
)

it.each([true, false])(
  '在线事件先于延迟计时器，先移除过期等待，再按剩余预算发送 %s',
  async (hasLater) => {
    onlineManager.setOnline(false)
    const execute = vi.fn(async () => 'ok')
    const def = defineQuery({ key, request: defineRequest({ ...source, execute }) })
    const early = loadQuery(client, def, { waitMs: 100 }).catch((error) => error.kind)
    const later = hasLater ? loadQuery(client, def) : undefined
    vi.setSystemTime(Date.now() + 200)
    onlineManager.setOnline(true)
    expect(await early).toBe('timeout')
    if (later) expect(await later).toBe('ok')
    expect(execute).toHaveBeenCalledTimes(hasLater ? 1 : 0)
    expect(client.getQueryData(key)).toBe(hasLater ? 'ok' : undefined)
  },
)

it('同动作同内容防重，不同内容拒绝，提交后只失效已声明精确键', async () => {
  const nested = queryKey('catalog', 'list', 'read', 'shared', { p: 1 })
  client.setQueryData(key, 1)
  client.setQueryData(nested, 2)
  let finish!: (value: number) => void
  const execute = vi.fn<(value: { n: number }) => Promise<number>>(
    () =>
      new Promise<number>((resolve) => {
        finish = resolve
      }),
  )
  const def = defineMutation({
    key: queryKey('actions', 'create'),
    request: { method: 'POST', execute },
    invalidate: [key],
  })
  const observer = new MutationObserver(client, def)
  const first = observer.mutate({ n: 1 })
  const duplicate = observer.mutate({ n: 1 })
  await expect(observer.mutate({ n: 2 })).rejects.toMatchObject({ kind: 'conflict' })
  finish(3)
  expect(await Promise.all([first, duplicate])).toEqual([3, 3])
  expect(execute).toHaveBeenCalledTimes(1)
  expect(client.getQueryState(key)?.isInvalidated).toBe(true)
  expect(client.getQueryState(nested)?.isInvalidated).toBe(false)
})

it('乐观写先取消冲突读取，销毁后的旧操作不能写入缓存', async () => {
  client.setQueryData(key, 1)
  let cancelled = false
  const request = defineRequest({
    ...source,
    execute: ({ signal }) =>
      new Promise<number>((resolve) =>
        signal.addEventListener('abort', () => {
          cancelled = true
          resolve(8)
        }),
      ),
  })
  const read = loadQuery(client, defineQuery({ key, request, preset: 'realtime' })).catch(
    (error) => error.kind,
  )
  let finish!: (value: number) => void
  const def = defineMutation({
    key: queryKey('actions', 'update'),
    request: {
      method: 'PUT',
      target: key,
      optimistic: (previous: number) => previous + 1,
      commit: (next: number) => next,
      execute: () =>
        new Promise<number>((resolve) => {
          finish = resolve
        }),
    },
  })
  const write = new MutationObserver(client, def).mutate(undefined)
  await vi.advanceTimersByTimeAsync(1)
  expect(await read).toBe('cancelled')
  expect(cancelled).toBe(true)
  expect(client.getQueryData(key)).toBe(2)
  disposeQueryClient(client)
  finish(3)
  await write
  expect(client.getQueryData(key)).toBeUndefined()
})
