import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parse } from 'yaml'
import {
  consumerDependencies,
  projectUiManifest,
  resolutionDigest,
  verifyResolutions,
} from './package-consumer.mjs'

import { checkDelivery } from './package-check.mjs'

test('消费前将归档实际实现和声明绑定同一次干净复建', () => {
  const files = [
    { path: 'package/dist/index.js', sha256: 'js' },
    { path: 'package/dist/index.d.ts', sha256: 'types' },
  ]
  const expected = { jsSha256: 'js', typesSha256: 'types' }
  checkDelivery({ files }, expected)
  for (const key of Object.keys(expected))
    assert.throws(() => checkDelivery({ files }, { ...expected, [key]: 'other' }))
  assert.throws(() => checkDelivery({ files: files.slice(0, 1) }, expected))
})

const input = readFileSync('packages/ui/package.json', 'utf8')
const configured = {
  '@vector-lab/typescript-config': 'workspace:*',
  '@types/node': '24.19.5',
  vitest: '4.1.12',
}

test('迁移前和配置迁移目标投影相同，未知输入在打包前拒绝', () => {
  const source = JSON.parse(input)
  const project = () => projectUiManifest(JSON.stringify(source)).metadata
  for (const key of Object.keys(configured)) delete source.devDependencies[key]
  const motion = '@vector-lab/motion'
  assert.throws(project)
  delete source.devDependencies[motion]
  const baseline = project()
  assert.ok(!baseline.devDependencies && !baseline.scripts)
  Object.assign(source.devDependencies, configured)
  assert.deepEqual(project(), baseline)
  source.devDependencies[motion] = 'workspace:*'
  assert.deepEqual(project(), baseline)
  for (const [name, value] of [
    ['@vector-lab/motion', 'link:../motion'],
    ['@vector-lab/typescript-config', 'link:../typescript-config'],
    ['vitest', 'npm:example@1.0.0'],
    ['@types/node', '24.19.6'],
  ]) {
    const modified = { ...source, devDependencies: { ...source.devDependencies, [name]: value } }
    assert.throws(() => projectUiManifest(JSON.stringify(modified)))
  }
  assert.throws(() => projectUiManifest(input.replace('"clsx":', '"clsx":"2.1.1","clsx":')))
  assert.throws(() => projectUiManifest(JSON.stringify({ ...source, extra: true })))
  source.peerDependencies.react = '^19.1.0'
  assert.throws(project)
})

test('两端实际解析分别绑定原包，不接受漏项、未审增量、完整性变化或交换记录', () => {
  const { metadata, devDependencies } = projectUiManifest(input)
  const archive = { ...metadata, metadata, sha512: 'a'.repeat(128) }
  const packages = parse(readFileSync('pnpm-lock.yaml', 'utf8')).packages
  const ui = metadata.name + '@' + metadata.version
  const roots = Object.entries(consumerDependencies(devDependencies))
    .map(([name, v]) => (name === metadata.name ? ui : name + '@' + v))
    .sort()
  const external = Object.entries(metadata.dependencies).map(([name, v]) => name + '@' + v)
  const components = [...roots, ...external].map((id) => ({
    id,
    source: id === ui ? 'archive' : 'npm',
    role:
      id === ui
        ? 'candidate'
        : id.startsWith('@types/')
          ? 'verification'
          : external.includes(id)
            ? 'external'
            : 'host',
    integrity:
      id === ui
        ? 'sha512-' + Buffer.from(archive.sha512, 'hex').toString('base64')
        : packages[id].resolution.integrity,
    dependsOn:
      id === ui
        ? [...external, ...roots.filter((id) => id !== ui && !id.startsWith('@types/'))].sort()
        : [],
  }))
  const result = (tool, overrides = {}) => {
    const body = {
      tool,
      archiveSha512: archive.sha512,
      lockSha256: 'b'.repeat(64),
      roots,
      components,
      ...overrides,
    }
    return { ...body, sha256: resolutionDigest(body) }
  }
  const npm = result('npm'),
    pnpm = result('pnpm')
  const verify = (values) => verifyResolutions(values, archive, packages, devDependencies)
  assert.equal(verify({ npm, pnpm }).size, 5)
  assert.throws(() => verify({ npm }))
  assert.throws(() => verify({ npm: pnpm, pnpm: npm }))
  assert.throws(() => verify({ npm: { ...npm, lockSha256: 'd'.repeat(64) }, pnpm }))
  for (const bad of [
    { archiveSha512: '0'.repeat(128) },
    { components: components.slice(1) },
    { components: components.map((v) => (v.id === ui ? { ...v, dependsOn: [] } : v)) },
    { components: components.map((v) => (v.id === ui ? { ...v, integrity: 'unknown' } : v)) },
    { components: components.map((v) => (v.id === ui ? { ...v, source: 'npm' } : v)) },
    {
      components: components.map((v) =>
        v.id === external[0] ? { ...v, role: 'verification' } : v,
      ),
    },
    {
      components: [
        ...components,
        { id: 'unreviewed@1.0.0', source: 'npm', role: 'external', dependsOn: [] },
      ],
    },
  ])
    assert.throws(() => verify({ npm: result('npm', bad), pnpm }))
  delete packages[external[0]]
  assert.throws(() => verify({ npm, pnpm }))
})
