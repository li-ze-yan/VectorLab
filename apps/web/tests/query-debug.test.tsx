// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { createQueryClient, disposeQueryClient, type ManagedQueryClient } from '@vector-lab/query'
import { afterEach, expect, it, vi } from 'vitest'
import Diagnostics from '../src/query-debug'
import { onlineManager } from '@tanstack/react-query'

let panel: ManagedQueryClient | undefined
let network: typeof onlineManager
vi.mock('@tanstack/query-devtools', () => ({
  TanstackQueryDevtools: class {
    constructor(options: { client: ManagedQueryClient; onlineManager: typeof onlineManager }) {
      panel = options.client
      network = options.onlineManager
    }
    mount() {}
    unmount() {}
  },
}))
afterEach(() => {
  cleanup()
  panel = undefined
})

it('调试面板仅收到固定键和布尔值，真实请求、缓存和调试写入彼此隔离', async () => {
  const source = createQueryClient()
  const key = ['private-fixture', 'secret']
  source.setQueryData(key, { address: 'private-fixture' })
  const view = render(<Diagnostics source={source} />)
  const isolated = panel!
  const before = onlineManager.isOnline()
  expect(network).not.toBe(onlineManager)
  network.setOnline(!before)
  expect(onlineManager.isOnline()).toBe(before)
  expect(isolated).not.toBe(source)
  const inspect = () => isolated.getQueriesData({})
  expect(inspect()).toStrictEqual([[['VectorQueryActivity'], { busy: false }]])
  let finish!: (value: string) => void
  const response = new Promise<string>((resolve) => {
    finish = resolve
  })
  const task = source.fetchQuery({
    queryKey: key,
    queryFn: () => response,
    meta: { raw: 'private-fixture' },
  })
  expect(inspect()).toStrictEqual([[['VectorQueryActivity'], { busy: true }]])
  expect(
    JSON.stringify(
      isolated
        .getQueryCache()
        .getAll()
        .map((q) => q.state),
    ),
  ).not.toContain('private-fixture')
  isolated.clear()
  expect(source.getQueryData(key)).toEqual({ address: 'private-fixture' })
  finish('done')
  await task
  expect(inspect()).toStrictEqual([[['VectorQueryActivity'], { busy: false }]])
  view.unmount()
  source.setQueryData(key, 'late')
  expect(inspect()).toEqual([])
  disposeQueryClient(source)
})

it('无法构造安全预览时关闭调试，保留应用内容', () => {
  const source = createQueryClient()
  const view = render(
    <>
      <span>可继续操作</span>
      <Diagnostics source={source} />
    </>,
  )
  const isolated = panel!
  vi.spyOn(source, 'isFetching').mockReturnValue(NaN)
  act(() => {
    source.setQueryData(['private-fixture'], true)
  })
  expect(isolated.getQueryCache().getAll()).toEqual([])
  expect(view.getByText('可继续操作')).toBeTruthy()
  disposeQueryClient(source)
})
