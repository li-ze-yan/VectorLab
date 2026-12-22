// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { createStorage } from '@vector-lab/storage'
import { gridPreferences } from '../src/modules/grid/store'
import { gridKey, gridStorage } from '../src/modules/grid/persistence'
import { local, pinch, zoomAt } from '@vector-lab/konva'

beforeEach(() => {
  localStorage.removeItem(gridKey)
})
afterEach(() => {
  vi.restoreAllMocks()
})
// 外部窗口写入绕过当前实例计数，业务动作、迁移和同步仍走实际 Storage。
const publish = localStorage.setItem.bind(localStorage)
const erase = localStorage.removeItem.bind(localStorage)
const v2 = (grid: boolean, extra = {}) =>
  JSON.stringify({ version: 2, data: { grid }, updatedAt: 10, ...extra })
const future = JSON.stringify({ version: 3, data: null, expiresAt: 1 })
const encode = (version: number, grid: boolean) =>
  version === 2
    ? v2(grid)
    : JSON.stringify({ version, state: version === 0 ? { visible: grid, shape: 1 } : { grid } })
const event = (newValue: string | null) => ({ storageArea: localStorage, key: gridKey, newValue })

function counts() {
  const write = vi.spyOn(Storage.prototype, 'setItem')
  const remove = vi.spyOn(Storage.prototype, 'removeItem')
  function check(writes: number, removals: number) {
    expect(write).toHaveBeenCalledTimes(writes)
    expect(remove).toHaveBeenCalledTimes(removals)
    if (writes) expect(write).toHaveBeenCalledWith(gridKey, expect.any(String))
    if (removals) expect(remove).toHaveBeenCalledWith(gridKey)
  }
  return { write, remove, check }
}

it.each([0, 1, 2])('v%i 两种值首次与重复恢复、同步及重置事件均零写删', (version) => {
  const { check } = counts()
  for (const grid of [true, false]) {
    const raw = encode(version, grid)
    publish(gridKey, raw)
    const p = gridPreferences()
    expect(p.current()).toBe(true)
    p.restore()
    p.restore()
    expect(p.current()).toBe(grid)
    expect(localStorage.getItem(gridKey)).toBe(raw)
    check(0, 0)
    const next = encode(version, !grid)
    publish(gridKey, next)
    p.receive(event(next))
    p.receive(event(next))
    p.receive(event(raw))
    expect(p.current()).toBe(!grid)
    erase(gridKey)
    p.receive(event(null))
    expect(p.current()).toBe(true)
    check(0, 0)
  }
})

it.each([0, 1, 2])('v%i 隐藏记录切回默认或显式重置各只删除一次本键', (version) => {
  publish('independent', 'ok')
  const { check } = counts()
  for (const reset of [false, true]) {
    publish(gridKey, encode(version, false))
    const p = gridPreferences()
    p.restore()
    if (reset) p.reset()
    else p.change(true)
    expect(p.current()).toBe(true)
    expect(localStorage.getItem(gridKey)).toBeNull()
    p.reset()
    check(0, reset ? 2 : 1)
    expect(localStorage.getItem('independent')).toBe('ok')
  }
})

it('缺键零写入，关闭只写一层 v2，刷新读取成功，旧版适配器回退不能降级或删除', () => {
  expect(gridKey).toBe('vector-lab:canvas:shared:grid')
  const { check } = counts()
  const p = gridPreferences()
  p.restore()
  p.reset()
  check(0, 0)
  p.change(false)
  check(1, 0)
  const raw = localStorage.getItem(gridKey)!
  expect(JSON.parse(raw)).toEqual({
    version: 2,
    data: { grid: false },
    updatedAt: expect.any(Number),
  })
  const refreshed = gridPreferences()
  refreshed.restore()
  expect(refreshed.current()).toBe(false)
  // 旧版兼容夹具支持的最高版本为 1，绝不通过迁移或清理覆盖 v2。
  const legacy = createStorage<{ grid: boolean }>({
    key: gridKey,
    version: 1,
    defaults: { grid: true },
    fields: { grid: (value) => typeof value === 'boolean' },
    clearOn: 'reset',
  })
  expect(legacy.read().issue).toBe('future')
  expect(legacy.save({ grid: false })).toBe('future')
  expect(legacy.remove()).toBe('future')
  expect(localStorage.getItem(gridKey)).toBe(raw)
  check(1, 0)
  refreshed.change(true)
  check(1, 1)
  expect(localStorage.getItem(gridKey)).toBeNull()
})

it('损坏、过期和字段不合法只读，独立清理前须复核续期和结构版本', () => {
  const { check } = counts()
  const expired = v2(false, { expiresAt: 20 })
  for (const raw of [
    '{',
    JSON.stringify({ version: 0, state: { visible: 0 } }),
    JSON.stringify({ version: 1, state: { grid: 'false' } }),
    JSON.stringify({ version: 2, data: { grid: 0 }, updatedAt: 10 }),
    expired,
    future,
  ]) {
    publish(gridKey, raw)
    const p = gridPreferences()
    p.restore()
    expect(p.current()).toBe(true)
    expect(localStorage.getItem(gridKey)).toBe(raw)
    check(0, 0)
  }
  publish(gridKey, expired)
  const area = gridStorage()
  area.read()
  publish(gridKey, v2(false, { expiresAt: Date.now() + 100000 }))
  expect(area.clearExpired()).toBe('conflict')
  publish(gridKey, future)
  expect(area.clearExpired()).toBe('future')
  check(0, 0)
  publish(gridKey, expired)
  gridStorage().clearExpired()
  check(0, 1)
})

it('恢复前先改、读取被禁和配额耗尽均保留编辑，不重试、不向其他窗口回写', () => {
  publish(gridKey, '{')
  const p = gridPreferences()
  p.restore()
  expect(p.message()).toContain('默认')
  const { write, check } = counts()
  write.mockImplementation(() => {
    throw new DOMException('full')
  })
  p.change(false)
  expect(p.current()).toBe(false)
  expect(p.message()).toContain('无法保存')
  expect(p.dirty()).toBe(true)
  publish(gridKey, v2(true))
  p.receive(event(v2(true)))
  expect(p.current()).toBe(false)
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new DOMException('denied')
  })
  const q = gridPreferences()
  q.change(false)
  q.restore()
  expect(q.current()).toBe(false)
  expect(q.dirty()).toBe(true)
  check(1, 0)
})

it.each(['首次编辑', '初读', '事件', '写前', '删前', '重置前'])(
  '%s 发现高版本后保持只读，不受旧事件影响',
  (stage) => {
    const { check } = counts()
    const p = gridPreferences()
    if (stage === '初读') publish(gridKey, future)
    if (stage !== '首次编辑') p.restore()
    publish(gridKey, future)
    if (stage === '事件') p.receive(event(future))
    if (stage === '重置前') p.reset()
    else p.change(stage === '删前')
    p.restore()
    p.receive(event(encode(1, false)))
    p.change(false)
    expect(p.current()).toBe(false)
    p.change(true)
    p.reset()
    expect(p.dirty()).toBe(true)
    expect(p.message()).toContain('较新版本')
    check(0, 0)
    expect(localStorage.getItem(gridKey)).toBe(future)
  },
)

it('同版修改、新建、删除或修订变化分别阻止写入和删除，复核后允许新动作', () => {
  const { check } = counts()
  for (const [before, after] of [
    [null, v2(true)],
    [v2(true), null],
    [v2(false), v2(true)],
    [v2(false), v2(false, { revision: 1 })],
  ] as const) {
    for (const action of ['save', 'default', 'reset']) {
      if (before === null) erase(gridKey)
      else publish(gridKey, before)
      const p = gridPreferences()
      p.restore()
      if (after === null) erase(gridKey)
      else publish(gridKey, after)
      if (action === 'reset') p.reset()
      else p.change(action === 'default')
      expect(p.current()).toBe(action !== 'save')
      expect(p.dirty()).toBe(true)
      expect(p.message()).toContain('另一窗口')
      expect(localStorage.getItem(gridKey)).toBe(after)
      p.receive(event(after))
      expect(p.current()).toBe(action !== 'save')
      p.reload()
      expect(p.dirty()).toBe(false)
      expect(p.current()).toBe(after === null ? true : JSON.parse(after).data.grid)
      check(0, 0)
    }
  }
  const q = gridPreferences()
  q.restore()
  publish(gridKey, v2(true))
  q.change(false)
  q.reload()
  q.change(false)
  expect(q.dirty()).toBe(false)
  check(1, 0)
})

it('重读失败和最后检查后才出现的可观察竞争不自动回滚或重写', () => {
  const { write, check } = counts()
  const p = gridPreferences()
  p.restore()
  vi.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(() => {
    throw new DOMException('denied')
  })
  p.change(false)
  expect(p.dirty()).toBe(true)
  check(0, 0)
  p.reload()
  write.mockImplementationOnce((name, value) => {
    publish(name, value)
    publish(name, v2(true))
  })
  p.change(false)
  expect(p.current()).toBe(false)
  expect(p.dirty()).toBe(true)
  expect(localStorage.getItem(gridKey)).toBe(v2(true))
  check(1, 0)
  p.reload()
  p.change(false)
  publish(gridKey, v2(true))
  p.receive({ ...event(v2(true)), oldValue: null })
  expect(p.dirty()).toBe(true)
  expect(p.current()).toBe(false)
  check(2, 0)
})

it('只采纳当前存储区、键和值，销毁后不再同步或保存', () => {
  const p = gridPreferences()
  p.restore()
  const { check } = counts()
  const raw = encode(1, false)
  publish(gridKey, raw)
  p.receive({ ...event(raw), storageArea: sessionStorage })
  p.receive({ ...event(raw), key: 'independent' })
  p.receive(event(null))
  expect(p.current()).toBe(true)
  p.receive(event(raw))
  expect(p.current()).toBe(false)
  p.destroy()
  erase(gridKey)
  p.receive(event(null))
  p.change(true)
  expect(p.current()).toBe(false)
  check(0, 0)
})

it('缩放后保持双指中心命中的世界坐标，重叠和超界手势不会溢出', () => {
  const a = pinch([
      { x: 0, y: 20 },
      { x: 0, y: 20 },
    ]),
    b = pinch([
      { x: 0, y: 40 },
      { x: 20, y: 70 },
    ])
  const from = { scale: 2, offset: { x: 5, y: 2 } }
  const to = zoomAt(from, a.center, b.center, b.distance / a.distance)
  expect(local(b.center, to)).toEqual(local(a.center, from))
  expect(to.scale).toBe(4)
  expect(zoomAt(from, a.center, a.center, 0).scale).toBe(0.35)
})
