import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createNavigation, restorationKey, waitForChunk, ChunkTimeout } from '../src/index.js'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('导航替换立即取消旧任务，过期首帧不能改滚动或结束新任务', () => {
  const nav = createNavigation()
  const commit = vi.fn()
  const a = nav.begin()
  const b = nav.begin()
  expect(a.signal.aborted).toBe(true)
  expect(nav.signal).toBe(b.signal)
  expect(a.finish(commit)).toBe(false)
  expect(b.finish(commit)).toBe(true)
  expect(b.finish(commit)).toBe(false)
  expect(commit).toHaveBeenCalledOnce()
  const c = nav.begin()
  nav.cancel()
  expect(c.signal.aborted).toBe(true)
  expect(c.isCurrent()).toBe(false)
  nav.dispose()
  expect(() => nav.begin()).toThrow()
})

it('中止触发同步接替时最新导航仍持有任务', () => {
  const nav = createNavigation()
  const a = nav.begin()
  a.signal.addEventListener('abort', () => {
    nav.begin()
  })
  const interrupted = nav.begin()
  expect(interrupted.isCurrent()).toBe(false)
  expect(interrupted.signal.aborted).toBe(true)
  expect(nav.signal?.aborted).toBe(false)
  nav.dispose()
})

it.each(['cancel', 'timeout', 'elapsed'] as const)(
  '必需分包 %s 后新导航可继续，旧结果无效',
  async (how) => {
    const nav = createNavigation()
    let resolve!: (value: string) => void
    const load = () =>
      new Promise<string>((done) => {
        resolve = done
      })
    const task = nav.begin()
    const chunk = waitForChunk(load, task.signal, 1200)
    const end =
      how === 'cancel'
        ? expect(chunk).rejects.toMatchObject({ name: 'AbortError' })
        : expect(chunk).rejects.toBeInstanceOf(ChunkTimeout)
    if (how === 'cancel') nav.begin()
    if (how === 'timeout') await vi.advanceTimersByTimeAsync(1200)
    if (how === 'elapsed') {
      vi.setSystemTime(Date.now() + 1300)
      resolve('late')
    }
    await end
    expect(vi.getTimerCount()).toBe(0)
    const fresh = nav.begin()
    resolve('old')
    expect(await waitForChunk(async () => 7, fresh.signal, 1200)).toBe(7)
    await vi.advanceTimersByTimeAsync(5000)
    expect(fresh.isCurrent()).toBe(true)
    expect(fresh.signal.aborted).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  },
)

it('导入立即拒绝、已取消、无效时限不留下监听或计时器', async () => {
  const nav = createNavigation()
  const { signal } = nav.begin()
  const remove = vi.spyOn(signal, 'removeEventListener')
  const load = vi.fn(async () => {
    throw new Error('load')
  })
  await expect(waitForChunk(load, signal, 200)).rejects.toThrow('load')
  expect(remove).toHaveBeenCalledOnce()
  await expect(waitForChunk(load, signal, 0)).rejects.toThrow(RangeError)
  nav.dispose()
  await expect(waitForChunk(load, signal, 300)).rejects.toMatchObject({ name: 'AbortError' })
  expect(load).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('相同 URL 不同历史条目独立恢复，旧状态取身份键', () => {
  const href = '/example'
  expect(restorationKey({ href, state: { __TSR_key: 'one', key: 'two' } })).toBe('one')
  expect(restorationKey({ href, state: { key: 'two' } })).toBe('two')
  expect(restorationKey({ href, state: {} })).toBe(href)
})
