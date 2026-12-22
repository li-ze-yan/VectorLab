import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MutationObserver, QueryObserver } from '@tanstack/react-query'
import {
  createQueryClient,
  dehydratePublic,
  hydratePublic,
  publicQuery,
  disposeQueryClient,
  defineRequest,
  defineQuery,
  defineMutation,
  queryKey,
  loadQuery,
  prefetchQuery,
} from '../src/index.js'

const key = queryKey('catalog', 'summary', 'read', 'public', { p: 1 })
const text = '</script><span title="quoted">公开说明</span>'
type Data = { title: string; privateMarker?: string }
const source = { endpoint: 'summary', contract: 'v1' }
const labels = { title: (raw: unknown) => (typeof raw === 'string' ? raw : undefined) }
const read = (title: string): Data => ({ title, privateMarker: 'UNLISTED' })
function resource(execute: () => Promise<Data>, target = key) {
  return defineQuery({ key: target, request: defineRequest({ ...source, execute }) })
}
const execute = vi.fn(async () => read(text))
const def = resource(execute)
const rule = publicQuery(def, labels)
let a: ReturnType<typeof createQueryClient>
let b: typeof a
let browser: typeof a
beforeEach(() => {
  vi.useFakeTimers()
  execute.mockClear()
  a = createQueryClient()
  b = createQueryClient()
  browser = createQueryClient()
})
afterEach(() => {
  for (const client of [a, b, browser]) disposeQueryClient(client)
  vi.useRealTimers()
})

it('隔离并发实例，按键、字段、原更新时间双向登记，新鲜数据接管不发请求', async () => {
  await Promise.all([
    prefetchQuery(a, def),
    prefetchQuery(
      b,
      resource(async () => read('SECOND')),
    ),
  ])
  expect(dehydratePublic(a)).toEqual([])
  const payload = dehydratePublic(a, [rule])
  expect(payload).toEqual([
    {
      queryKey: key,
      queryHash: JSON.stringify(key),
      data: { title: text },
      dataUpdatedAt: Date.now(),
    },
  ])
  expect(dehydratePublic(b, [rule])[0].data).toEqual({ title: 'SECOND' })
  const updatedAt = Date.now()
  disposeQueryClient(a)
  await vi.advanceTimersByTimeAsync(12000)
  hydratePublic(browser, payload)
  expect(browser.getQueryCache().getAll()).toHaveLength(0)
  hydratePublic(browser, JSON.parse(JSON.stringify(payload)), [rule])
  expect(await loadQuery(browser, def)).toEqual({ title: text })
  expect(browser.getQueryState(key)?.dataUpdatedAt).toBe(updatedAt)
  expect(execute).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(18000)
  await loadQuery(browser, def)
  expect(execute).toHaveBeenCalledTimes(2)
})

it('失败、待定、重验、未知、私有、变更和原始元信息均不进入载荷', async () => {
  const unknown = queryKey('catalog', 'unknown')
  a.setQueryData(unknown, 'UNKNOWN')
  const privateDef = resource(
    async () => read('PRIVATE'),
    queryKey('catalog', 'me', 'read', 'private'),
  )
  expect(() => publicQuery(privateDef, labels)).toThrow()
  await loadQuery(a, privateDef)
  const failed = resource(
    async () => {
      throw new Error('EXCEPTION')
    },
    queryKey('catalog', 'failed'),
  )
  await expect(loadQuery(a, failed)).rejects.toThrow()
  const pending = resource(() => new Promise<Data>(() => {}), queryKey('catalog', 'pending'))
  const wait = loadQuery(a, pending).catch((error) => error.kind)
  const write = defineMutation({
    key: queryKey('actions', 'save'),
    request: { method: 'POST', execute: async () => read('MUTATION') },
  })
  await new MutationObserver(a, write).mutate(undefined)
  await loadQuery(a, def)
  new QueryObserver(a, { ...def, meta: { note: 'METADATA' } })
  const rules = [rule, publicQuery(failed, labels), publicQuery(pending, labels)]
  expect(dehydratePublic(a, rules)).toEqual([
    {
      queryKey: key,
      queryHash: JSON.stringify(key),
      dataUpdatedAt: Date.now(),
      data: { title: text },
    },
  ])
  await vi.advanceTimersByTimeAsync(30001)
  expect(await wait).toBe('timeout')
  execute.mockImplementationOnce(() => new Promise<Data>(() => {}))
  const refreshing = loadQuery(a, def).catch((error) => error.kind)
  expect(dehydratePublic(a, rules)).toEqual([])
  disposeQueryClient(a)
  expect(await refreshing).toBe('cancelled')
})

it('接管拒绝伪造键、哈希、外部元信息、异常时间和不合规字段', async () => {
  await loadQuery(a, def)
  const [item] = dehydratePublic(a, [rule])
  const invalid = [
    null,
    false,
    [],
    { ...item, queryHash: 'FRAUD' },
    { ...item, queryKey: ['OTHER'] },
    { ...item, meta: 'META' },
    { ...item, dataUpdatedAt: Infinity },
    { ...item, dataUpdatedAt: Date.now() + 1000 },
    { ...item, data: { title: 12 } },
    { ...item, data: { title: { private: 'BAD' } } },
  ]
  hydratePublic(browser, invalid, [rule])
  expect(browser.getQueryCache().getAll()).toHaveLength(0)
  hydratePublic(browser, [...invalid, { ...item, data: read(text) }], [rule])
  expect(browser.getQueryData(key)).toEqual({ title: text })
  await vi.advanceTimersByTimeAsync(1)
  browser.setQueryData(key, { title: 'NEW' })
  hydratePublic(browser, [item], [rule])
  expect(browser.getQueryData(key)).toEqual({ title: 'NEW' })
})

it.each(['success', 'error', 'pending'] as const)(
  '健康查询 %s 无法登记或套用同键普通规则',
  async (status) => {
    const health = defineQuery({
      key,
      request: defineRequest({
        ...source,
        execute: async () => {
          if (status === 'pending') return new Promise<Data>(() => {})
          if (status === 'error') throw new Error('HEALTH_ERROR')
          return read('HEALTH_PRIVATE')
        },
      }),
      preset: 'health',
    })
    expect(() => publicQuery(health, labels)).toThrow()
    const result = loadQuery(a, health).catch((error) => error)
    if (status !== 'pending') await result
    expect(dehydratePublic(a, [rule])).toEqual([])
    await loadQuery(b, def)
    hydratePublic(a, dehydratePublic(b, [rule]), [rule])
    expect(a.getQueryData(key)).toEqual(status === 'success' ? read('HEALTH_PRIVATE') : undefined)
    disposeQueryClient(a)
    await result
  },
)

it('脱水前再次校验时间、载荷和缓存键哈希', async () => {
  await loadQuery(a, def)
  const query = a.getQueryCache().getAll()[0]
  const original = query.state
  query.setState({ dataUpdatedAt: 'UNTRUSTED_TIME' as never })
  expect(dehydratePublic(a, [rule])).toEqual([])
  query.setState({ ...original, data: { title: 12 } })
  expect(dehydratePublic(a, [rule])).toEqual([])
  query.setState(original)
  query.queryHash = 'UNTRUSTED_HASH'
  expect(dehydratePublic(a, [rule])).toEqual([])
})
