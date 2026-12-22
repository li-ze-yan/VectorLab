import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { OpenAPIObject } from '@nestjs/swagger'

interface Migration {
  id: string
  digest: string
}

const lock = 'migration_lock.toml'

function digest(sql: Buffer) {
  return createHash('sha256').update(sql).digest('hex')
}

/** 只从指定的历史提交读取文件，不运行该提交的配置或脚本。 */
export function readBaseline(sha: string, cwd = process.cwd()) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) throw new Error('须提供受审来源的完整提交编号')
  const git = (...args: string[]) =>
    execFileSync('git', ['--no-replace-objects', ...args], {
      cwd,
      env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 5_000_000,
    })
  if (git('rev-parse', '--is-shallow-repository').toString().trim() !== 'false')
    throw new Error('核对受审来源需要完整历史')
  const candidate = git('rev-parse', '--verify', 'HEAD').toString().trim()
  if (candidate.length !== sha.length) throw new Error('须提供受审来源的完整提交编号')
  if (git('cat-file', '-t', sha).toString().trim() !== 'commit' || candidate === sha)
    throw new Error('基准必须是候选提交的严格祖先')
  git('merge-base', '--is-ancestor', sha, candidate)
  const blob = (path: string) => git('cat-file', 'blob', sha + ':apps/api/' + path)
  // pnpm 从 apps/api 启动，缺少 --full-tree 时 Git 会将已缩小的子树再次按工作目录过滤。
  const required = ['apps/api/openapi.json', 'apps/api/prisma/schema.prisma']
  const filesInTree = git('ls-tree', '--full-tree', '-z', sha, '--', ...required)
    .toString()
    .split('\0')
    .filter(Boolean)
  if (
    filesInTree.length !== required.length ||
    filesInTree.some((record) => !/^100(?:644|755) blob /.test(record))
  )
    throw new Error('受审契约和模型必须为常规文件')
  const records = git('ls-tree', '--full-tree', '-rz', sha + ':apps/api/prisma/migrations')
    .toString()
    .split('\0')
    .filter(Boolean)
  const names = records.map((record) => {
    const match =
      /^100(?:644|755) blob [0-9a-f]+\t(migration_lock\.toml|[^/\\]+\/migration\.sql)$/.exec(record)
    if (!match) throw new Error('受审迁移清单存在异常路径')
    return match[1]
  })
  if (!names.includes(lock)) throw new Error('受审迁移清单缺少数据库锁文件')
  const files = names
    .filter((name) => name !== lock)
    .map((name) => name.split('/')[0])
    .sort()
    .map((id) => ({ id, sql: blob('prisma/migrations/' + id + '/migration.sql') }))
  const schema = blob('prisma/schema.prisma')
  const provider = blob('prisma/migrations/' + lock)
  let contract: OpenAPIObject
  try {
    contract = JSON.parse(blob('openapi.json').toString())
  } catch {
    // JSON 解析异常可能带出未审核的原文片段。
    throw new Error('受审契约格式无效')
  }
  return {
    contract,
    history: files.map(({ id, sql }) => ({ id, digest: digest(sql) })),
    async writePrisma(directory: string) {
      const migrations = join(directory, 'migrations')
      await mkdir(migrations)
      await writeFile(join(directory, 'schema.prisma'), schema)
      await writeFile(join(migrations, lock), provider)
      for (const { id, sql } of files) {
        await mkdir(join(migrations, id))
        await writeFile(join(migrations, id, 'migration.sql'), sql)
      }
    },
  }
}

export async function migrationHistory(directory: string): Promise<Migration[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  if (!entries.some((item) => item.name === lock && item.isFile()))
    throw new Error('迁移清单缺少数据库锁文件')
  const ids = entries
    .filter((item) => item.name !== lock)
    .map((item) => {
      if (!item.isDirectory()) throw new Error('迁移清单存在异常路径')
      return item.name
    })
    .sort()
  return Promise.all(
    ids.map(async (id) => {
      const path = join(directory, id)
      const files = await readdir(path, { withFileTypes: true })
      if (files.length !== 1 || files[0].name !== 'migration.sql' || !files[0].isFile())
        throw new Error('迁移脚本缺失或路径异常')
      return { id, digest: digest(await readFile(join(path, 'migration.sql'))) }
    }),
  )
}

export function assertHistory(previous: readonly Migration[], current: readonly Migration[]) {
  if (
    previous.some(
      ({ id, digest }, index) =>
        !id ||
        !/^[0-9a-f]{64}$/.test(digest) ||
        id !== current[index]?.id ||
        digest !== current[index]?.digest,
    )
  )
    throw new Error('迁移历史不完整或已被修改')
}
