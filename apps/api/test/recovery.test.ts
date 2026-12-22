import { afterEach, expect, it, vi } from 'vitest'

import { readSettings } from '../src/config.js'
import type { ProbeDatabase } from '../src/database.js'
import { HealthService } from '../src/health/service.js'
import { Recovery } from '../src/recovery.js'

function deferred<T>() {
  let finish!: (value: T) => void
  const promise = new Promise<T>((resolve) => {
    finish = resolve
  })
  return { finish, promise }
}

afterEach(() => vi.useRealTimers())

it('复核批次快照只能释放旧代，迟到重复通知不动新代，停机不再释放或重试', async () => {
  vi.useFakeTimers()
  const old = deferred<Set<number>>()
  const current = deferred<Set<number>>()
  const review = vi
    .fn<(pids: number[], signal: AbortSignal) => Promise<Set<number>>>(() => current.promise)
    .mockReturnValueOnce(old.promise)
  const events = vi.fn()
  const recovery = new Recovery(review, events)
  const first = vi.fn()
  const second = vi.fn()
  void recovery.hold(1).then(first)
  await vi.advanceTimersByTimeAsync(25)
  void recovery.hold(1).then(second)
  await vi.advanceTimersByTimeAsync(5000)
  expect(review).toHaveBeenCalledOnce()
  old.finish(new Set())
  await vi.advanceTimersByTimeAsync(25)
  expect(first).toHaveBeenCalledOnce()
  expect(review).toHaveBeenCalledTimes(2)
  old.finish(new Set())
  expect(recovery.size).toBe(1)
  const stopped = recovery.stop()
  expect(review.mock.calls[1][1].aborted).toBe(true)
  current.finish(new Set())
  await stopped
  expect(second).not.toHaveBeenCalled()
  expect(first).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('旧进程仍存在或复核故障均保留名额，退避有上限，仅实证退出后归还', async () => {
  vi.useFakeTimers()
  const review = vi.fn(async () => new Set<number>()).mockResolvedValueOnce(new Set([1]))
  for (let i = 0; i < 7; i++) review.mockRejectedValueOnce(new Error('private-fixture'))
  const events = vi.fn()
  const recovery = new Recovery(review, events)
  const release = vi.fn()
  void recovery.hold(1).then(release)
  for (const [index, delay] of [25, 50, 100, 200, 400, 800, 1000, 1000, 1000].entries()) {
    await vi.advanceTimersByTimeAsync(delay - 1)
    expect(review).toHaveBeenCalledTimes(index)
    expect(release).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
  }
  expect(release).toHaveBeenCalledOnce()
  expect(JSON.stringify(events.mock.calls)).not.toContain('private-fixture')
  expect(recovery.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('复核间隔从本次结束算起，跨批次保留，停机立即撤销', async () => {
  vi.useFakeTimers()
  const first = deferred<Set<number>>()
  const review = vi.fn(async () => new Set<number>()).mockReturnValueOnce(first.promise)
  const recovery = new Recovery(review, vi.fn(), 1750)
  const released = recovery.hold(1)
  await vi.advanceTimersByTimeAsync(2500)
  first.finish(new Set())
  await released
  await vi.advanceTimersByTimeAsync(500)
  void recovery.hold(2)
  await vi.advanceTimersByTimeAsync(1274)
  expect(review).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  expect(review).toHaveBeenCalledTimes(2)
  void recovery.hold(3)
  await recovery.stop()
  expect(vi.getTimerCount()).toBe(0)
})

it('有限队列内取消、超时和停机均不补发，内部保留独立，迟到完成不释放新代', async () => {
  vi.useFakeTimers()
  const settings = readSettings({
    DATABASE_URL: 'postgresql://localhost/fixture',
    DB_POOL_SIZE: '2',
  })
  const evidence = deferred<void>()
  const active = deferred<void>()
  const stop = vi.fn()
  const ping = vi
    .fn<ProbeDatabase['ping']>()
    .mockImplementationOnce(async (task) => {
      task!.retain(evidence.promise)
      throw new Error('private-fixture')
    })
    .mockResolvedValueOnce(undefined)
    .mockReturnValueOnce(active.promise)
  const service = new HealthService({ ping, stopRecovery: stop }, settings)
  await expect(service.verify(false)).rejects.toMatchObject({ reason: 'dependency' })
  const abort = new AbortController()
  const cancelled = service.verify(false, abort.signal)
  await expect(service.verify(false)).rejects.toMatchObject({ reason: 'capacity' })
  abort.abort()
  await expect(cancelled).rejects.toMatchObject({ reason: 'capacity' })
  await service.verify(true)
  const expired = expect(service.verify(false)).rejects.toMatchObject({ reason: 'capacity' })
  await vi.advanceTimersByTimeAsync(settings.waitMs)
  await expired
  expect(ping).toHaveBeenCalledTimes(2)
  const next = service.verify(false)
  evidence.finish()
  await vi.advanceTimersByTimeAsync(0)
  expect(ping).toHaveBeenCalledTimes(3)
  evidence.finish()
  const queued = service.verify(false)
  service.draining = true
  service.draining = true
  await expect(queued).rejects.toMatchObject({ reason: 'shutdown' })
  active.finish()
  await expect(next).rejects.toMatchObject({ reason: 'shutdown' })
  expect(ping).toHaveBeenCalledTimes(3)
  expect(stop).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})
