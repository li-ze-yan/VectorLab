import { Client } from 'pg'
import { expect, it, vi } from 'vitest'

import { readBaseline } from '../scripts/history.js'
import { createApi } from '../src/app.js'
import { readSettings } from '../src/config.js'
import { Database } from '../src/database.js'
import { fixtureBaseline } from './baseline.js'
import { temporaryPostgres } from './postgres.js'
import { prisma, verifyUpgrade } from './migration.js'

it('独立空库重放应用自身的完整迁移并和 Prisma 模型核对', async () => {
  const cluster = await temporaryPostgres()
  const run = (args: string[]) => prisma(cluster.url, args, undefined, 'prisma.config.ts')
  try {
    cluster.start()
    expect(run(['deploy'])).toBe(0)
    expect(
      run([
        'diff',
        '--from-config-datasource',
        '--to-schema',
        'prisma/schema.prisma',
        '--exit-code',
      ]),
    ).toBe(0)
  } finally {
    await cluster.dispose()
  }
}, 60_000)

it('真实数据库晚于应用启动，断开、恢复及停机释放连接', async () => {
  const cluster = await temporaryPostgres()
  try {
    const settings = readSettings({ DATABASE_URL: cluster.url })
    const app = await createApi(settings)
    try {
      await app.listen(0, '127.0.0.1')
      const base = await app.getUrl()
      async function probe(status: number) {
        const live = await fetch(base + '/api/health/live')
        expect(live.status).toBe(200)
        const ready = await fetch(base + '/api/health/ready')
        expect(ready.status).toBe(status)
        expect(ready.headers.get('cache-control')).toBe('no-store')
        expect(ready.headers.get('x-request-id')).toBeTruthy()
        expect(await ready.json()).toEqual({ status: status === 200 ? 'ok' : 'unavailable' })
      }
      await probe(503)
      cluster.start()
      await probe(200)
      cluster.stop()
      await probe(503)
      cluster.start()
      await probe(200)
    } finally {
      await app.close()
    }

    const observer = new Client({ connectionString: cluster.url })
    await observer.connect()
    try {
      await vi.waitFor(async () => {
        const { rows } = await observer.query(
          'SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()',
        )
        expect(rows).toHaveLength(0)
      })
    } finally {
      await observer.end()
    }
  } finally {
    await cluster.dispose()
  }
}, 60_000)

it('真实连接池达到上限，获取连接和慢查询均有时限，恢复后可复用', async () => {
  const cluster = await temporaryPostgres()
  try {
    cluster.start()
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let active = 0
    class SlowDatabase extends Database {
      hold() {
        return this.client.$transaction(async () => {
          active++
          await held
        })
      }

      slow() {
        return this.client.$queryRaw`SELECT 1 FROM pg_sleep(1)`
      }
    }
    const store = new SlowDatabase(
      readSettings({ DATABASE_URL: cluster.url, DB_TIMEOUT_MS: '200', DB_POOL_SIZE: '2' }),
    )
    try {
      await store.ping()
      const busy = Promise.all([store.hold(), store.hold()])
      try {
        await vi.waitFor(() => expect(active).toBe(2))
        await expect(store.ping()).rejects.toThrow()
      } finally {
        release()
        await busy
      }
      await expect(store.slow()).rejects.toThrow()
      await store.ping()
    } finally {
      await store.onModuleDestroy()
    }
  } finally {
    await cluster.dispose()
  }
}, 60_000)

it('在独立 PostgreSQL 库核对旧版数据升级、空库重放及目标结构漂移', async () => {
  await verifyUpgrade(await fixtureBaseline(), true)
}, 90_000)

it('应用从无业务表的隔离旧版升级，结构和空库重放一致', async () => {
  await verifyUpgrade(await fixtureBaseline(true))
}, 90_000)

if (process.env.REVIEWED_CONTRACT_SHA) {
  it('从外部指定的受审旧提交升级到本次应用迁移', async () => {
    await verifyUpgrade(readBaseline(process.env.REVIEWED_CONTRACT_SHA!))
  }, 90_000)
}
