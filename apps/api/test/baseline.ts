import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { readBaseline } from '../scripts/history.js'

// 仅用于隔离测试的旧版，不以此审批应用契约或迁移。使用独立脚本模拟无业务表与已有迁移两种历史。
const initial = `CREATE TABLE "fixture" (
  "id" INTEGER NOT NULL,
  "label" TEXT NOT NULL,
  CONSTRAINT "fixture_pkey" PRIMARY KEY ("id")
);
`

// 用独立的简化探测契约演练同一主版本下的破坏性修改。
function response(status: string) {
  return {
    description: status,
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['status'],
          additionalProperties: false,
          properties: { status: { type: 'string', enum: [status] }, version: { type: 'string' } },
        },
      },
    },
  }
}

const previousContract = {
  openapi: '3.0.0',
  info: { title: '历史夹具', version: '1.0.0' },
  paths: {
    '/api/health/live': { get: { responses: { 200: response('ok') } } },
    '/api/health/ready': {
      get: { responses: { 200: response('ok'), 503: response('unavailable') } },
    },
  },
}

export async function fixtureBaseline(
  empty = false,
  issue?: 'shallow' | 'abbreviated' | 'symlink' | 'invalid-json',
) {
  const cwd = await mkdtemp(join(tmpdir(), 'vector-baseline-'))
  const api = join(cwd, 'apps/api')
  const migrations = join(api, 'prisma/migrations')
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: cwd,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
        GIT_COMMITTER_NAME: 'fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      },
    }).trim()
  try {
    await mkdir(migrations, { recursive: true })
    await writeFile(join(migrations, 'migration_lock.toml'), 'provider = "postgresql"\n')
    const schema = join(api, 'prisma/schema.prisma')
    if (issue === 'symlink') {
      await symlink('fixture.prisma', schema)
    } else if (empty) {
      await writeFile(schema, 'datasource db {\n  provider = "postgresql"\n}\n')
    } else {
      await mkdir(join(migrations, '001_initial'))
      await writeFile(join(migrations, '001_initial/migration.sql'), initial)
      await cp('test/fixtures/previous.prisma', schema)
    }
    await writeFile(
      join(api, 'openapi.json'),
      issue === 'invalid-json' ? 'invalid-fixture' : JSON.stringify(previousContract),
    )
    git('init', '-q', issue === 'abbreviated' ? '--object-format=sha256' : '--object-format=sha1')
    git('add', 'apps')
    const tree = git('write-tree')
    const previous = git('commit-tree', tree, '-m', '测试：旧版夹具')
    const candidate = git('commit-tree', tree, '-p', previous, '-m', '测试：候选夹具')
    git('update-ref', 'HEAD', candidate)
    if (issue === 'shallow') await writeFile(join(cwd, '.git/shallow'), previous + '\n')
    // 工作区已被修改，历史读取必须仍然来自 previous。
    await rm(join(api, 'prisma'), { recursive: true })
    await writeFile(join(api, 'openapi.json'), '{}')
    return readBaseline(issue === 'abbreviated' ? previous.slice(0, 40) : previous, api)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}
