import { afterEach, expect, it, vi } from 'vitest'
import {
  createStorage,
  localStorageArea,
  memoryStorage,
  sessionStorageArea,
  type StorageOptions,
} from '../src/index.js'

type State = { enabled: boolean; transient?: string }
const key = 'example:module:shared:option'
const saved = (enabled = false, extra = {}) =>
  JSON.stringify({ version: 2, data: { enabled }, updatedAt: 10, ...extra })
const defaults = { enabled: true }
const future = JSON.stringify({ version: 3, expiresAt: 1, data: 'invalid' })

function fixture(raw: string | null = null, options: Partial<StorageOptions<State>> = {}) {
  const area = memoryStorage()
  if (raw !== null) area.setItem(key, raw)
  area.setItem('other', 'unchanged')
  const write = vi.spyOn(area, 'setItem')
  const remove = vi.spyOn(area, 'removeItem')
  const read = vi.spyOn(area, 'getItem')
  const port = createStorage<State>({
    key,
    version: 2,
    defaults,
    fields: { enabled: (v) => typeof v === 'boolean' },
    migrate: (v, r) => ({
      enabled: (r.state as Record<string, unknown>)[v === 0 ? 'active' : 'enabled'],
    }),
    clearOn: 'reset',
    area: () => area,
    now: () => 20,
    ...options,
  })
  return { area, port, write, remove, read }
}

afterEach(() => vi.unstubAllGlobals())

it('无浏览器全局可导入并操作内存，两个浏览器适配惰性取得各自存储区', () => {
  const local = memoryStorage(),
    session = memoryStorage()
  const port = fixture(null, { area: sessionStorageArea }).port
  vi.stubGlobal('window', { localStorage: local, sessionStorage: session })
  expect(localStorageArea()).toBe(local)
  expect(port.save({ enabled: false })).toBeUndefined()
  expect(session.getItem(key)).toBeTruthy()
  expect(local.getItem(key)).toBeNull()
  vi.stubGlobal('window', {
    localStorage: local,
    get sessionStorage() {
      throw new Error('denied')
    },
  })
  expect(port.save({ enabled: true })).toBe('unavailable')
  expect(local.getItem(key)).toBeNull()
})

it('只保存白名单的单层记录，缺键和默认值零写入，主动清理只处理本键', () => {
  const { area, port, write, remove } = fixture(null, { ttlMs: 30 })
  expect(port.read().data).toEqual(defaults)
  port.save(defaults)
  expect(write).not.toHaveBeenCalled()
  expect(remove).not.toHaveBeenCalled()
  port.save({ enabled: false, transient: 'excluded' })
  expect(write).toHaveBeenCalledTimes(1)
  expect(JSON.parse(area.getItem(key)!)).toEqual({
    version: 2,
    data: { enabled: false },
    updatedAt: 20,
    expiresAt: 50,
  })
  port.clearIdentity()
  expect(remove).not.toHaveBeenCalled()
  port.save(defaults)
  port.remove()
  expect(remove).toHaveBeenCalledTimes(1)
  expect(area.getItem('other')).toBe('unchanged')
})

it('旧版、损坏、过期和迁移失败的恢复均保持原字节', () => {
  for (const enabled of [true, false]) {
    for (const raw of [
      JSON.stringify({ version: 0, state: { active: enabled } }),
      JSON.stringify({ version: 1, state: { enabled } }),
      saved(enabled),
    ]) {
      const { port, area, write, remove } = fixture(raw)
      expect(port.read().data).toEqual({ enabled })
      expect(port.read().issue).toBeUndefined()
      expect(area.getItem(key)).toBe(raw)
      expect(write).not.toHaveBeenCalled()
      expect(remove).not.toHaveBeenCalled()
    }
  }
  for (const raw of [
    '{',
    'null',
    '{}',
    JSON.stringify({ version: 1 }),
    saved(false, { updatedAt: 'bad' }),
  ]) {
    const { port, write, remove } = fixture(raw)
    expect(port.read().issue).toBe('invalid')
    expect(write).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  }
})

it('字段损坏只回退该字段，错误的保存值不能写入', () => {
  const area = memoryStorage()
  area.setItem(key, saved(false, { data: { enabled: false, label: 9 } }))
  const port = createStorage<{ enabled: boolean; label: string }>({
    key,
    version: 2,
    clearOn: 'reset',
    area: () => area,
    defaults: { enabled: true, label: 'ok' },
    fields: { enabled: (v) => typeof v === 'boolean', label: (v) => typeof v === 'string' },
  })
  expect(port.read()).toEqual({ data: { enabled: false, label: 'ok' }, issue: 'invalid' })
  // @ts-expect-error 运行时同样拒绝不匹配的字段
  expect(port.save({ enabled: 'no', label: 'hi' })).toBe('invalid')
})

it('独立校验器抛错时保留其他合法字段，恢复不改动原记录', () => {
  const raw = saved(false, { data: { enabled: false, transient: 9 } })
  const { port, area, write, remove } = fixture(raw, {
    defaults: { enabled: true, transient: 'ok' },
    fields: {
      enabled: (v) => typeof v === 'boolean',
      transient: (v) => {
        if (typeof v !== 'string') throw new TypeError('无效值')
        return true
      },
    },
  })
  expect(port.read()).toEqual({ data: { enabled: false, transient: 'ok' }, issue: 'invalid' })
  expect(write).not.toHaveBeenCalled()
  expect(remove).not.toHaveBeenCalled()
  expect(area.getItem(key)).toEqual(raw)
})

it('已观察到未来版本，过期、损坏、旧事件及所有删除入口均不能绕过', () => {
  for (const stage of ['read', 'write', 'event']) {
    const { port, area, write, remove } = fixture(stage === 'read' ? future : null, {
      sync: true,
      clearOn: 'identity',
    })
    port.read()
    if (stage !== 'read') area.setItem(key, future)
    write.mockClear()
    if (stage === 'event')
      expect(port.receive({ storageArea: area, key, newValue: future })?.issue).toBe('future')
    expect(port.save({ enabled: false })).toBe('future')
    port.receive({ storageArea: area, key, newValue: null })
    for (const op of [
      port.remove,
      port.clearIdentity,
      port.clearExpired,
      () => port.save(defaults),
    ])
      expect(op()).toBe('future')
    expect(write).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(area.getItem(key)).toBe(future)
  }
})

it('同版更新、修订变化、新建与删除均使所有旧动作失效，独立清理复核过期时间', () => {
  for (const [before, after] of [
    [saved(), saved(true)],
    [saved(), saved(false, { revision: 2 })],
    [saved(), null],
    [null, saved()],
  ] as const) {
    const { port, area, remove, write } = fixture(before, { clearOn: 'identity' })
    port.read()
    if (after === null) area.removeItem(key)
    else area.setItem(key, after)
    write.mockClear()
    remove.mockClear()
    for (const action of [
      port.remove,
      port.clearIdentity,
      port.clearExpired,
      () => port.save({ enabled: false }),
    ])
      expect(action()).toBe('conflict')
    expect(write).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  }
  const { port, area, remove } = fixture(saved(false, { expiresAt: 20 }))
  expect(port.read().data).toEqual(defaults)
  expect(remove).not.toHaveBeenCalled()
  area.setItem(key, saved(false, { expiresAt: 21 }))
  expect(port.clearExpired()).toBe('conflict')
  expect(remove).not.toHaveBeenCalled()
  const expired = fixture(saved(false, { expiresAt: 20 }))
  expired.port.clearExpired()
  expect(expired.remove).toHaveBeenCalledTimes(1)
})

it('末次读取失败、配额耗尽与写后仍可见的竞争不得重试或回滚', () => {
  const { port, read, write, remove } = fixture()
  port.read()
  read.mockImplementationOnce(() => {
    throw new Error('denied')
  })
  expect(port.save({ enabled: false })).toBe('unavailable')
  expect(write).not.toHaveBeenCalled()
  write.mockImplementationOnce(() => {
    throw new Error('full')
  })
  expect(port.save({ enabled: false })).toBe('write')
  read.mockReturnValueOnce(null).mockReturnValueOnce(saved(true))
  expect(port.save({ enabled: false })).toBe('conflict')
  expect(write).toHaveBeenCalledTimes(2)
  expect(remove).not.toHaveBeenCalled()
})

it('同步默认关闭，启用后过滤重复、乱序、错域和错误删除，不回写', () => {
  const raw = saved()
  const { port, area, write, remove } = fixture(raw, { sync: true })
  const event = { key, storageArea: area, newValue: raw }
  expect(fixture(raw, { area: () => area }).port.receive(event)).toBeUndefined()
  for (const wrong of [{ key: 'another' }, { storageArea: memoryStorage() }, { newValue: null }]) {
    expect(port.receive({ ...event, ...wrong })).toBeUndefined()
  }
  expect(port.receive(event)?.data).toEqual({ enabled: false })
  expect(port.receive(event)).toBeUndefined()
  area.removeItem(key)
  remove.mockClear()
  expect(port.receive({ ...event, newValue: null })?.data).toEqual(defaults)
  expect(write).not.toHaveBeenCalled()
  expect(remove).not.toHaveBeenCalled()
})

it('写后事件暴露前值冲突时停止同步，最后复核与写入之间不可见的中间值无法找回', () => {
  const { port, area, write, remove } = fixture(null, { sync: true })
  port.read()
  const replacement = saved(true)
  expect(port.save({ enabled: false })).toBeUndefined()
  area.setItem(key, replacement)
  expect(
    port.receive({ key, storageArea: area, newValue: replacement, oldValue: null })?.issue,
  ).toBe('conflict')
  expect(write).toHaveBeenCalledTimes(2)
  expect(remove).not.toHaveBeenCalled()
  expect(area.getItem(key)).toBe(replacement)

  const target = memoryStorage()
  const store = fixture(null, { area: () => target }).port
  const original = target.setItem
  target.setItem = (name, value) => {
    original(name, future)
    original(name, value)
  }
  store.read()
  expect(store.save({ enabled: false })).toBeUndefined()
  expect(target.getItem(key)).toBe(saved(false, { updatedAt: 20 }))
})

it('身份清理只删除旧作用域的受支持快照，存储区更换后相同字节也不能删除', () => {
  const old = memoryStorage()
  const next = memoryStorage()
  for (const target of [old, next]) {
    target.setItem(key, saved())
    target.setItem('independent', 'untouched')
  }
  let active = old
  const port = fixture(null, { area: () => active, clearOn: 'identity' }).port
  port.read()
  active = next
  expect(port.clearIdentity()).toBe('conflict')
  expect(next.getItem(key)).toBe(saved())
  active = old
  expect(port.clearIdentity()).toBeUndefined()
  expect(old.getItem(key)).toBeNull()
  expect(old.getItem('independent')).toBe('untouched')
  expect(next.getItem('independent')).toBe('untouched')
})
