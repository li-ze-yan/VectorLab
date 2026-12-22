import { once } from 'node:events'
import { connect, createServer, type Socket } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'

import { Client } from 'pg'
import { afterEach, expect, it, vi } from 'vitest'

import { createApi, shutdown } from '../src/app.js'
import { readSettings } from '../src/config.js'
import { Database } from '../src/database.js'
import { temporaryPostgres } from './postgres.js'

afterEach(() => vi.restoreAllMocks())

// 仅测试进程持有慢语句，应用仍通过真实 PrismaPg 从池中取得连接。
class ControlledDatabase extends Database {
  slow = 0
  attempts = 0
  protected override executeProbe(marker: string) {
    this.attempts++
    if (!this.slow) return super.executeProbe(marker)
    this.slow--
    return this.client.$queryRaw`SELECT ${marker}::text FROM pg_sleep(5)`
  }
}

// 故障只作用于应用到临时库的 TCP 通道，观察连接始终直连。转发器不保存报文。
// 可先断开应用一端，同时保留服务端半开会话，验证诊断不把本地 close 当作终态。
async function relay(url: string) {
  const target = new URL(url)
  const peers = new Map<Socket, Socket>()
  const retained = new Set<Socket>()
  const route = {
    offline: false,
    blockReview: false,
    heldReviews: 0,
    attempts: 0,
    delayed: 0,
    pauseMs: 0,
  }
  const server = createServer((client) => {
    client.on('error', () => client.destroy())
    route.attempts++
    if (route.offline) return client.destroy()
    const upstream = connect(Number(target.port), target.hostname)
    let muted = false
    peers.set(client, upstream)
    upstream.on('error', () => upstream.destroy())
    upstream.on('close', () => {
      retained.delete(upstream)
      if (!muted) client.destroy()
    })
    client.on('close', () => {
      peers.delete(client)
      if (!retained.has(upstream)) upstream.destroy()
    })
    let control = false
    client.on('data', (bytes) => {
      if (muted) return
      if (bytes.includes('vector-recovery')) control = true
      // pg 扩展协议 Parse 帧。只推迟发往真实数据库的首帧，驱动已开始计时，
      // 服务端 statement_timeout 仍按相同的合法配置执行。
      if (bytes[0] === 80) {
        if (control && route.blockReview) {
          route.heldReviews++
          // 双向丢失，包括服务端超时关闭的通知，应用必须自行结束等待。
          muted = true
          return
        }
        if (!control && route.delayed) {
          route.delayed--
          client.pause()
          setTimeout(() => {
            if (!upstream.destroyed && !client.destroyed) upstream.write(bytes)
            client.resume()
          }, route.pauseMs)
          return
        }
      }
      upstream.write(bytes)
    })
    upstream.on('data', (bytes) => {
      if (!client.destroyed && !muted) client.write(bytes)
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('临时通道未启动')
  const endpoint = new URL(url)
  endpoint.port = String(address.port)
  return {
    route,
    url: endpoint.href,
    disconnect(keep = false) {
      route.offline = true
      for (const [client, upstream] of peers) {
        if (keep) retained.add(upstream)
        client.destroy()
      }
    },
    retire() {
      for (const connection of retained) connection.destroy()
    },
    async close() {
      this.disconnect()
      this.retire()
      await new Promise<void>((done) => server.close(() => done()))
    },
  }
}

async function fixture() {
  vi.spyOn(console, 'info').mockImplementation(() => {})
  const db = await temporaryPostgres()
  try {
    db.start()
    const network = await relay(db.url)
    const observer = new Client({ connectionString: db.url, application_name: 'fixture-observer' })
    const events: string[] = []
    const settings = readSettings({
      DATABASE_URL: network.url,
      DB_POOL_SIZE: '3',
      DB_TIMEOUT_MS: '1200',
      READY_QUEUE_MS: '50',
      REQUEST_TIMEOUT_MS: '2600',
      MONITOR_TOKEN: 'example-monitor-fixture',
      SSR_TOKEN: 'example-ssr-fixture',
    })
    const store = new ControlledDatabase(settings, (event) => events.push(event))
    const app = await createApi(settings, store)
    try {
      await observer.connect()
      await app.listen(0, '127.0.0.1')
      const base = await app.getUrl()
      const request = async (
        kind: 'public' | 'ssr' | 'monitor' | 'live' = 'public',
        signal?: AbortSignal,
      ) => {
        const headers = new Headers({ 'if-none-match': '*' })
        if (kind === 'ssr') {
          headers.set('x-client-id', 'reader')
          headers.set('x-ssr-token', settings.ssrKey!)
        }
        if (kind === 'monitor') headers.set('x-monitor-token', settings.monitorKey!)
        const response = await fetch(base + '/api/health/' + (kind === 'live' ? 'live' : 'ready'), {
          headers,
          signal,
        })
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(await response.json()).toEqual({
          status: response.status === 200 ? 'ok' : 'unavailable',
        })
        return response.status
      }
      const observed = async () => {
        const { rows } = await observer.query<{
          pid: number
          session: string
          statement: string
          active: boolean
          review: boolean
        }>(`SELECT pid, backend_start::text AS session, query_start::text AS statement,
                   state='active' AND wait_event='PgSleep' AS active,
                   application_name='vector-recovery' AS review
            FROM pg_stat_activity
            WHERE datname = current_database() AND pid <> pg_backend_pid()
              AND application_name IN ('vector-probe','vector-recovery')`)
        expect(rows.length).toBeLessThanOrEqual(settings.connectionBudget)
        expect(rows.filter(({ review }) => review).length).toBeLessThanOrEqual(1)
        return rows
      }
      const active = async () => (await observed()).filter(({ active }) => active)
      const waitActive = async (count: number) => {
        await vi.waitFor(async () => expect((await active()).length).toBe(count), {
          interval: 10,
          timeout: 1800,
        })
        const initial = await active()
        expect(initial.length).toBe(count)
        return {
          async unchanged() {
            const current = await active()
            expect(current.length).toBe(count)
            expect(
              initial.every((before) =>
                current.some(
                  (now) =>
                    before.pid === now.pid &&
                    before.session === now.session &&
                    before.statement === now.statement,
                ),
              ),
            ).toBe(true)
          },
          async cancel() {
            const { rows } = await observer.query(
              'SELECT pg_cancel_backend(pid) AS cancelled FROM pg_stat_activity WHERE pid=ANY($1::int[])',
              [initial.map(({ pid }) => pid)],
            )
            expect(rows.filter(({ cancelled }) => cancelled).length).toBe(count)
          },
        }
      }
      let stopped = false
      const stop = async () => {
        if (stopped) return
        stopped = true
        await shutdown(app, settings.drainMs)
      }
      return {
        store,
        events,
        request,
        network,
        observed,
        waitActive,
        stop,
        async close() {
          try {
            await stop()
            network.retire()
            await vi.waitFor(async () => expect((await observed()).length).toBe(0), {
              timeout: 3000,
            })
          } finally {
            await observer.end()
            await network.close()
            await db.dispose()
          }
        },
      }
    } catch {
      await app.close()
      await observer.end()
      await network.close()
      throw new Error('临时探测环境启动失败')
    }
  } catch {
    await db.dispose()
    throw new Error('隔离探测环境不可用')
  }
}

it('HTTP 先断开、驱动先超时后数据库仍在工作，外部不得补位且保留内部真实容量', async () => {
  const f = await fixture()
  try {
    f.network.route.delayed = 2
    f.network.route.pauseMs = 700
    f.store.slow = 2
    const controller = new AbortController()
    const first = f.request('public', controller.signal)
    const second = f.request('ssr')
    const old = await f.waitActive(2)
    controller.abort()
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    await old.unchanged()
    expect(await f.request('live')).toBe(200)
    expect(await f.request()).toBe(503)
    expect(await f.request('monitor')).toBe(200)
    expect(f.store.attempts).toBe(3)
    expect(await second).toBe(503)
    await vi.waitFor(
      () => expect(f.events.filter((event) => event === 'db.probe.unknown')).toHaveLength(2),
      { interval: 5 },
    )
    await old.unchanged()
    expect(await f.request('ssr')).toBe(503)
    expect(f.store.attempts).toBe(3)
    await old.unchanged()
    await vi.waitFor(() => expect(f.events.includes('db.recovery.complete')).toBe(true), {
      timeout: 3000,
    })
    expect(await f.request()).toBe(200)
    expect(f.store.attempts).toBe(4)
  } finally {
    await f.close()
  }
}, 30_000)

it('服务端先确认语句取消，归还一次并允许同一进程重新就绪', async () => {
  const f = await fixture()
  try {
    f.store.slow = 2
    const pending = [f.request(), f.request('ssr')]
    const old = await f.waitActive(2)
    await old.cancel()
    expect(await Promise.all(pending)).toEqual([503, 503])
    await vi.waitFor(() => expect(f.events.includes('db.recovery.complete')).toBe(true))
    expect(await f.request()).toBe(200)
    expect(await f.request('ssr')).toBe(200)
    expect(f.store.attempts).toBe(4)
  } finally {
    await f.close()
  }
}, 30_000)

it('连续复核自身半开，服务端回收前无重叠，旧探测也须确认退出才恢复', async () => {
  const f = await fixture()
  const { network, store } = f
  const { route } = network
  try {
    store.slow = 3
    const pending = [f.request(), f.request('ssr'), f.request('monitor')]
    const old = await f.waitActive(3)
    network.disconnect(true)
    expect(await Promise.all(pending)).toEqual([503, 503, 503])
    await old.unchanged()
    route.blockReview = true
    route.offline = false
    const deadline = performance.now() + 23_000
    let disconnected = 0
    let retired = 0
    // 每次查询都立即断言总数与复核数。不能用 waitFor 吞掉中间的超额。
    while (!f.events.includes('db.recovery.complete')) {
      expect(performance.now()).toBeLessThan(deadline)
      const rows = await f.observed()
      const reviews = rows.filter(({ review }) => review)
      if (!reviews.length) retired = disconnected
      if (route.heldReviews > disconnected && reviews.length) {
        expect(retired).toBe(disconnected)
        expect(rows.length).toBe(4)
        network.disconnect(true)
        route.offline = false
        if (++disconnected === 3) route.blockReview = false
        expect(await f.request('live')).toBe(200)
        expect(await f.request('monitor')).toBe(503)
        expect(await f.request('ssr')).toBe(503)
        expect(store.attempts).toBe(3)
      }
      await delay(disconnected < 3 ? 10 : 40)
    }
    // 整个过程中未主动清理上游，探测与复核都由服务端清理失联会话。
    expect(disconnected).toBe(3)
    expect(retired).toBe(3)
    // 最早退出者可能是内部连接。内部探测可以使用任一已确认的空位。
    expect(await f.request('monitor')).toBe(200)
    expect(store.attempts).toBe(4)
  } finally {
    await f.close()
  }
}, 30_000)

it('全池失联时复核限流，复核再断开仍按会话实际退出恢复，停机撤销复核', async () => {
  const f = await fixture()
  const { network, store } = f
  const { route } = network
  const saturate = async (internalFirst = false) => {
    store.slow = 3
    const first = [f.request(internalFirst ? 'monitor' : 'public'), f.request('ssr')]
    await f.waitActive(2)
    const third = f.request(internalFirst ? 'public' : 'monitor')
    const old = await f.waitActive(3)
    network.disconnect(true)
    expect(await Promise.all([...first, third])).toEqual([503, 503, 503])
    await old.unchanged()
  }
  const blocked = async () => {
    const expected = route.heldReviews + 1
    route.blockReview = true
    route.offline = false
    await vi.waitFor(
      async () => {
        const rows = await f.observed()
        expect(route.heldReviews).toBe(expected)
        expect(rows.filter(({ review }) => review).length).toBe(1)
        expect(rows.length).toBe(4)
      },
      { timeout: 3000, interval: 10 },
    )
  }
  try {
    await saturate()
    await vi.waitFor(
      () =>
        expect(
          f.events.filter((event) => event === 'db.recovery.failed').length,
        ).toBeGreaterThanOrEqual(3),
      { timeout: 6000 },
    )
    const attempts = route.attempts
    await delay(350)
    expect(route.attempts - attempts).toBeLessThanOrEqual(2)
    expect(await f.request('live')).toBe(200)
    expect(await f.request()).toBe(503)
    expect(await f.request('monitor')).toBe(503)
    expect(store.attempts).toBe(3)
    await blocked()
    // 第一次复核已连接但读不到结果和断开通知，由应用的绝对时限结束。
    const failures = f.events.filter((event) => event === 'db.recovery.failed').length
    await vi.waitFor(
      () => {
        expect(f.events.filter((event) => event === 'db.recovery.failed').length).toBe(failures + 1)
      },
      { timeout: 2200, interval: 10 },
    )
    await blocked()
    network.disconnect(true)
    route.blockReview = false
    route.offline = false
    await delay(1100)
    // 即使语句已经超时，保留的旧会话未退出，仍不允许替补连接。
    expect(await f.request('ssr')).toBe(503)
    expect(await f.request('monitor')).toBe(503)
    expect(store.attempts).toBe(3)
    expect(f.events.includes('db.recovery.complete')).toBe(false)
    network.retire()
    await vi.waitFor(() => expect(f.events.includes('db.recovery.complete')).toBe(true), {
      timeout: 3000,
    })
    expect(await f.request()).toBe(200)
    expect(store.attempts).toBe(4)
    await saturate(true)
    await blocked()
    await f.stop()
    const finalAttempts = route.attempts
    await delay(250)
    expect(route.attempts).toBe(finalAttempts)
  } finally {
    await f.close()
  }
}, 30_000)
