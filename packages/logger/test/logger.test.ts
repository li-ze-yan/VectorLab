import { afterEach, expect, it, vi } from 'vitest'
import { consoleSink, createLogger } from '../src/index.js'

afterEach(() => vi.restoreAllMocks())

it('只输出登记类别和安全标量，忽略扩展字段与序列化回调', () => {
  const sink = vi.fn()
  const events = ['request']
  const log = createLogger(
    { events, sources: ['public'], routes: ['route'], reasons: ['timeout'] },
    sink,
  )
  events.push('private-fixture')
  const safe = {
    event: 'request',
    requestId: 'id-1',
    source: 'public',
    route: 'route',
    reason: 'timeout',
    status: 503,
    durationMs: 14,
  }
  const unsafe = {
    ...safe,
    durationMs: 13.6,
    request: { authorization: 'private-fixture' },
    sql: 'private-fixture',
    exception: new Error('private-fixture'),
    toJSON: vi.fn(() => 'private-fixture'),
  }
  log(unsafe, 'warn')
  log({ event: 'private-fixture' })
  expect(unsafe.toJSON).not.toHaveBeenCalled()
  expect(sink).toHaveBeenCalledOnce()
  expect(JSON.parse(sink.mock.calls[0][0])).toEqual(safe)
  expect(sink.mock.calls[0][1]).toBe('warn')
})

it('异常类别值、访问器及衍生对象不能绕过白名单，输出目标失败不回显', () => {
  const output = vi.spyOn(console, 'info').mockImplementation(() => {})
  const log = createLogger({ events: ['startup'], fields: ['PORT'] }, consoleSink)
  const read = vi.fn(() => 'private-fixture')
  log({
    event: 'startup',
    field: 'PORT',
    reason: 'private-fixture',
    status: 99,
    durationMs: Infinity,
    requestId: 'private fixture',
    get route() {
      return read()
    },
  })
  log(Object.create({ event: 'startup', source: 'private-fixture' }))
  expect(read).not.toHaveBeenCalled()
  expect(output).toHaveBeenCalledOnce()
  expect(JSON.parse(output.mock.calls[0][0])).toEqual({ event: 'startup', field: 'PORT' })
  const broken = createLogger({ events: ['startup'] }, () => {
    throw new Error('private-fixture')
  })
  expect(() => broken({ event: 'startup' })).not.toThrow()
  expect(output).toHaveBeenCalledOnce()
})
