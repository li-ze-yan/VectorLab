import { afterEach, expect, it, vi } from 'vitest'

import { createApi, log } from '../src/app.js'
import { readSettings } from '../src/config.js'

afterEach(() => vi.restoreAllMocks())

it('数据库连接编码和驱动覆盖参数在启动时校验，错误不包含原值', () => {
  const base = 'postgresql://localhost/fixture'
  for (const suffix of [
    '%FF',
    '%C3%28',
    '%00',
    '?port=0',
    '?port=65536',
    '?port=5432x',
    '?port=5432&port=invalid',
    '?sslnegotiation=private-fixture',
  ]) {
    expect(() => readSettings({ DATABASE_URL: base + suffix })).toThrow(
      /^配置项 DATABASE_URL 缺失或格式错误$/,
    )
  }
  const url = base + '%20%E6%B5%8B%E8%AF%95?port=5432&sslnegotiation=postgres'
  expect(readSettings({ DATABASE_URL: url }).databaseUrl).toBe(url)
})

it('配置入口统一保护驱动期限和复核预算，不接受连接串覆盖', () => {
  const url = 'postgresql://localhost/fixture'
  for (const option of [
    'statement_timeout',
    'idle_session_timeout',
    'idle_in_transaction_session_timeout',
    'query_timeout',
    'connect_timeout',
    'connectionTimeoutMillis',
    'options',
    'replication',
    'application_name',
    'pipeline',
    'max',
  ]) {
    expect(() => readSettings({ DATABASE_URL: url + '?' + option + '=private-fixture' })).toThrow(
      /^配置项 DATABASE_URL 缺失或格式错误$/,
    )
  }
  const values = {
    DATABASE_URL: url,
    DB_POOL_SIZE: '2',
    REQUEST_TIMEOUT_MS: '400',
    DB_TIMEOUT_MS: '150',
  }
  expect(() => readSettings({ ...values, READY_QUEUE_MS: '100' })).toThrow('REQUEST_TIMEOUT_MS')
  const config = readSettings({ ...values, READY_QUEUE_MS: '99' })
  expect(config.connectionBudget).toBe(3)
  expect(() => readSettings({ ...values, DB_POOL_SIZE: '1' })).toThrow('DB_POOL_SIZE')
})

it('请求、错误、启停和故障复核只记录允许字段，响应编号与日志一一匹配', async () => {
  const marker = 'private-fixture'
  const logs: string[] = []
  for (const method of ['log', 'info', 'error', 'warn', 'debug'] as const)
    vi.spyOn(console, method).mockImplementation((...args) => {
      logs.push(args.map(String).join(' '))
    })
  const app = await createApi(readSettings({ DATABASE_URL: 'postgresql://localhost/fixture' }), {
    ping: async () => {
      throw new Error('SQL ' + marker)
    },
  })
  try {
    await app.listen(0, '127.0.0.1')
    const base = await app.getUrl()
    const headers = {
      authorization: marker,
      cookie: marker,
      'x-request-id': marker,
      'content-type': 'application/json',
    }
    for (const [path, init, status, reason] of [
      ['/api/health/ready', { headers }, 503, 'dependency'],
      [
        '/api/' + marker,
        { headers, method: 'POST', body: '{"token":"' + marker + '"' },
        400,
        'INVALID_INPUT',
      ],
    ] as const) {
      const response = await fetch(base + path, init)
      expect(response.status).toBe(status)
      expect(await response.text()).not.toContain(marker)
      const requestId = response.headers.get('x-request-id')
      expect(requestId).not.toBe(marker)
      const entries = logs
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.requestId === requestId)
      expect(entries).toEqual([
        {
          event: 'http.request',
          requestId,
          source: 'public',
          status,
          reason,
          route: status === 503 ? 'ready' : 'api',
          durationMs: expect.any(Number),
        },
      ])
    }
    for (const event of [
      'api.started',
      'api.stopped',
      'db.pool.error',
      'db.probe.unknown',
      'db.recovery.failed',
      'db.recovery.complete',
    ]) {
      const extra = {
        event,
        message: marker,
        query: marker,
        exception: new Error(marker),
        reason: marker,
      }
      log(extra, 'warn')
      expect(JSON.parse(logs.at(-1)!)).toEqual({ event })
    }
    expect(logs.join('')).not.toContain(marker)
  } finally {
    await app.close()
  }
})
