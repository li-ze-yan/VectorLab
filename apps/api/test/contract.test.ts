import { appendFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, it, expect } from 'vitest'

import { assertCompatible } from '../scripts/compatibility.js'
import { assertHistory, migrationHistory, readBaseline } from '../scripts/history.js'
import { fixtureBaseline } from './baseline.js'

const baseline = await fixtureBaseline()
const snapshot = baseline.contract

describe('兼容性约束', () => {
  it.each([
    ['shallow', '完整历史'],
    ['abbreviated', '完整提交编号'],
    ['symlink', '常规文件'],
    ['invalid-json', '受审契约格式无效'],
  ] as const)('拒绝来源不可信的历史基准 %s', async (issue, cause) => {
    await expect(fixtureBaseline(true, issue)).rejects.toThrow(cause)
  })

  it('候选接口与调用方已同步也不能删除字段或收紧参数', () => {
    expect(() => assertCompatible(snapshot, structuredClone(snapshot))).not.toThrow()
    const next = structuredClone(snapshot)
    const operation = next.paths['/api/health/ready'].get!
    operation.parameters = [{ in: 'query', name: 'extra', required: true }]
    expect(() => assertCompatible(snapshot, next)).toThrow('已有接口')
    const withoutVersion = structuredClone(snapshot)
    const response = withoutVersion.paths['/api/health/ready'].get!.responses['200']
    const schema =
      response && 'content' in response ? response.content?.['application/json']?.schema : undefined
    if (!schema || !('properties' in schema) || !schema.properties?.version)
      throw new Error('缺少可选版本字段')
    delete schema.properties.version
    expect(() => assertCompatible(snapshot, withoutVersion)).toThrow('已有接口')
    expect(() => assertCompatible({ ...snapshot, paths: {} }, snapshot)).toThrow('基准')
  })

  it('禁止通过全局安全设置或复用参数间接收紧既有接口', () => {
    const previous = structuredClone(snapshot)
    const limit = { in: 'query', name: 'limit', required: false } as const
    previous.components = { parameters: { limit } }
    previous.paths['/api/health/ready'].get!.parameters = [
      { $ref: '#/components/parameters/limit' },
    ]
    const next = structuredClone(previous)
    next.components!.parameters!.limit = { ...limit, required: true }
    expect(() => assertCompatible(previous, next)).toThrow('复用定义')
    expect(() => assertCompatible(snapshot, { ...snapshot, security: [{ key: [] }] })).toThrow(
      '全局',
    )
  })

  it('在 API 子目录从指定历史对象取得非空清单，最终结构相同的改写也拒绝', async () => {
    expect(() => readBaseline('')).toThrow('受审来源')
    expect(baseline.contract.info.title).toBe('历史夹具')
    expect(baseline.history).toEqual([
      {
        id: '001_initial',
        digest: '7a473fe0700d0b421256eaa35b843c7b9cb7df7aa97b9baa4ea546c80970dfc2',
      },
    ])
    const current = await mkdtemp(join(tmpdir(), 'vector-candidate-'))
    try {
      await baseline.writePrisma(current)
      const migrations = join(current, 'migrations')
      await appendFile(join(migrations, '001_initial/migration.sql'), '\n-- fixture-only change\n')
      const changed = await migrationHistory(migrations)
      expect(() => assertHistory(baseline.history, changed)).toThrow('迁移历史')
      await rm(join(migrations, 'migration_lock.toml'))
      await expect(migrationHistory(migrations)).rejects.toThrow('锁文件')
    } finally {
      await rm(current, { recursive: true, force: true })
    }
  })

  it('历史标识、顺序和摘要独立于最终结构', () => {
    const one = { id: 'one', digest: 'a'.repeat(64) }
    const two = { id: 'two', digest: 'b'.repeat(64) }
    const base = [one, two]
    for (const records of [
      [one],
      [two, one],
      [{ ...one, id: 'other' }, two],
      [one, { ...two, digest: one.digest }],
    ]) {
      expect(() => assertHistory(base, records)).toThrow('迁移历史')
    }
    expect(() => assertHistory([one], base)).not.toThrow()
  })
})
