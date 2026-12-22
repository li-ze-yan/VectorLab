import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { Client } from 'pg'
import { expect } from 'vitest'

import { assertHistory, migrationHistory, type readBaseline } from '../scripts/history.js'
import { temporaryPostgres } from './postgres.js'

export function prisma(
  url: string,
  args: string[],
  migrations?: string,
  config = 'test/fixtures/prisma.config.ts',
) {
  const proc = spawnSync('node_modules/.bin/prisma', ['migrate', ...args, '--config', config], {
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      DATABASE_URL: url,
      FIXTURE_MIGRATIONS: migrations,
    },
    encoding: 'utf8',
    timeout: 30_000,
  })
  if (proc.status !== 0 && proc.status !== 2) {
    // 不把连接信息或驱动错误写入诊断。
    const code = proc.stderr?.match(/\bP\d{4}\b/)?.[0]
    throw new Error(`隔离迁移检查失败 ${args[0]} ${code ?? 'unknown'}`)
  }
  return proc.status
}

type Baseline = ReturnType<typeof readBaseline>

async function checkApplied(client: Client, expected: Baseline['history']) {
  const { rows } = await client.query(
    `SELECT migration_name AS id, checksum AS digest,
            (finished_at IS NOT NULL AND rolled_back_at IS NULL) AS complete
       FROM "_prisma_migrations" ORDER BY started_at, migration_name`,
  )
  if (rows.length !== expected.length || rows.some((row) => !row.complete))
    throw new Error('迁移记录缺失或状态异常')
  assertHistory(expected, rows)
}

// Prisma 差异检查不覆盖所有对象。另对比两条路径的实际结构，包括视图、触发器和约束。
function structure(connection: string, passfile: string) {
  const url = new URL(connection)
  const dump = spawnSync(
    join(process.env.PG_BIN ?? '', 'pg_dump'),
    ['--schema-only', '--no-owner'],
    {
      env: {
        PATH: process.env.PATH,
        LC_ALL: 'C',
        PGHOST: url.hostname,
        PGPORT: url.port,
        PGUSER: url.username,
        PGPASSFILE: passfile,
        PGDATABASE: url.pathname.slice(1),
      },
      encoding: 'utf8',
      timeout: 30_000,
    },
  )
  if (dump.status !== 0 || !dump.stdout) throw new Error('无法比对隔离数据库结构')
  // PostgreSQL 会为每次导出生成不同的保护标识。
  return dump.stdout.replace(/^\\(?:un)?restrict .*$/gm, '')
}

export async function verifyUpgrade(baseline: Baseline, fixture = false) {
  const directory = fixture ? 'test/fixtures' : 'prisma'
  const migrations = resolve(directory, 'migrations')
  const history = await migrationHistory(migrations)
  assertHistory(baseline.history, history)
  const diff = (url: string, source = directory) =>
    prisma(url, [
      'diff',
      '--from-config-datasource',
      '--to-schema',
      join(source, 'schema.prisma'),
      '--exit-code',
    ])
  const cluster = await temporaryPostgres()
  const old = await mkdtemp(join(tmpdir(), 'vector-migrations-'))
  const client = new Client({ connectionString: cluster.url })
  const clean = new URL('/replay', cluster.url).href
  const replay = new Client({ connectionString: clean })
  try {
    // 临时集群的随机口令只通过受限文件交给 pg_dump，随本次临时目录销毁。
    const url = new URL(cluster.url)
    const passfile = join(old, 'pgpass')
    await writeFile(passfile, `${url.hostname}:${url.port}:*:${url.username}:${url.password}\n`, {
      mode: 0o600,
    })
    await baseline.writePrisma(old)
    cluster.start()
    await client.connect()
    await client.query('CREATE DATABASE replay')
    await replay.connect()
    expect(prisma(cluster.url, ['deploy'], join(old, 'migrations'))).toBe(0)
    // 待执行的候选迁移不构成目标漂移。先按旧版核对已应用记录及模型。
    await checkApplied(client, baseline.history)
    expect(diff(cluster.url, old)).toBe(0)
    if (fixture) {
      await client.query('BEGIN')
      await client.query(`UPDATE "_prisma_migrations" SET checksum = repeat('0', 64)`)
      await expect(checkApplied(client, baseline.history)).rejects.toThrow('迁移历史')
      await client.query('ROLLBACK')
      await client.query("INSERT INTO fixture (id,label) VALUES (1,'fixture')")
    }

    for (const [url, db] of [
      [cluster.url, client],
      [clean, replay],
    ] as const) {
      expect(prisma(url, ['deploy'], migrations)).toBe(0)
      await checkApplied(db, history)
      expect(diff(url)).toBe(0)
    }
    const reference = structure(clean, passfile)
    expect(structure(cluster.url, passfile) === reference).toBe(true)
    if (fixture) {
      expect((await client.query('SELECT * FROM fixture')).rows).toEqual([
        { id: 1, label: 'fixture', quantity: 1 },
      ])
      await expect(
        client.query("INSERT INTO fixture (id,label) VALUES (1,'duplicate')"),
      ).rejects.toMatchObject({ code: '23505' })
    }
    // 在隔离目标上分别证明结构复核和 Prisma 差异检查能发现漂移，即使基线没有业务表。
    await client.query('CREATE VIEW unexpected_view AS SELECT 1 AS id')
    expect(structure(cluster.url, passfile) === reference).toBe(false)
    await client.query(
      fixture
        ? 'ALTER TABLE fixture ADD COLUMN unexpected text'
        : 'CREATE TABLE unexpected (id integer PRIMARY KEY)',
    )
    expect(diff(cluster.url)).toBe(2)
  } finally {
    await Promise.allSettled([client.end(), replay.end()])
    await cluster.dispose()
    await rm(old, { recursive: true, force: true })
  }
}
