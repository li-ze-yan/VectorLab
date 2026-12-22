import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve as absolutePath } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'
import {
  checkInlineModules,
  checkMetadata,
  checkPolicy,
  dependencyGraph,
  enforceRisks,
  findings,
  publicVersions,
  verifyBundle,
  verifyDependencySources,
  workspaceInventory,
} from './supply.mjs'

const pkg = { name: 'example-dep', version: '1.0.1', license: 'MIT' }
const versions = { [pkg.name]: [pkg.version, '1.1.0'] }
const notice = { id: 321, severity: 'high', vulnerable_versions: '>=1.0.0 <1.1.0' }
const affected = findings(versions, { [pkg.name]: [notice] })
const approved = {
  ...affected[0],
  owner: '测试负责人',
  approvedBy: '测试维护者',
  reason: '等待上游适配',
  mitigation: '隔离输入',
  review: '发布前复测',
  approvedAt: '2026-01-01T00:00:00Z',
  expiresAt: '2026-01-02T00:00:00Z',
}

test('本地私包与未评审来源无法生成向外查询的参数', () => {
  for (const id of ['@vector-lab/fixture@1.0.1', 'example-new@1.0.1']) {
    assert.throws(
      () => publicVersions({ [id]: { resolution: { integrity: 'example' } } }),
      /停止外部查询/,
    )
  }
})
test('依赖脚本默认禁用，新增或已核对脚本的任何变化必须阻断', () => {
  checkPolicy({ onlyBuiltDependencies: [] })
  for (const policy of [
    {},
    { onlyBuiltDependencies: ['example-dep'] },
    { onlyBuiltDependencies: [], dangerouslyAllowAllBuilds: true },
    { onlyBuiltDependencies: [], allowBuilds: { example: true } },
  ]) {
    assert.throws(() => checkPolicy(policy))
  }
  checkMetadata(pkg)
  for (const hook of ['preinstall', 'install', 'postinstall'])
    assert.throws(() => checkMetadata({ ...pkg, scripts: { [hook]: 'node fixture.js' } }))
  assert.throws(() => checkMetadata({ ...pkg, gypfile: true }))
  assert.throws(() =>
    checkMetadata({
      ...pkg,
      name: 'esbuild',
      version: '0.28.2',
      scripts: { postinstall: 'node changed.js' },
    }),
  )
})
test('缺失、未知、未许可和缺署名的实际分发均失败', (t) => {
  for (const license of [undefined, 'UNLICENSED', 'GPL-3.0-only', 'MIT AND GPL-3.0-only'])
    assert.throws(() => checkMetadata({ ...pkg, license }))
  const dir = mkdtempSync(join(tmpdir(), 'supply-fixture-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const records = new Map([['example-dep@1.0.1', { ...pkg, dir }]])
  const entry = {
    ...pkg,
    identifier: 'MIT',
    text: 'Copyright (c) 2026 Example\nPermission is hereby granted',
  }
  writeFileSync(join(dir, 'LICENSE'), entry.text)
  assert.equal(verifyBundle([entry], records).size, 1)
  for (const list of [
    [],
    [{ ...entry, text: 'Permission is hereby granted' }],
    [{ ...entry, identifier: 'ISC' }],
  ]) {
    assert.throws(() => verifyBundle(list, records))
  }
})
test('锁文件中的别名和可选平台包纳入闭包，缺失传递引用失败', () => {
  const manifests = {
    '.': {
      name: 'fixture',
      private: true,
      version: '1.0.0',
      dependencies: { example: 'npm:alias@1.0.0' },
    },
  }
  const lock = {
    importers: {
      '.': {
        dependencies: {
          example: { specifier: 'npm:alias@1.0.0', version: 'alias@1.0.0(peer@1.0.0)' },
        },
      },
    },
    packages: { 'alias@1.0.0': {}, 'tool@1.0.0': {} },
    snapshots: {
      'alias@1.0.0(peer@1.0.0)': { optionalDependencies: { tool: '1.0.0' } },
      'tool@1.0.0': { optional: true },
    },
  }
  const { closure, direct } = dependencyGraph(lock, manifests)
  assert.deepEqual([...direct], ['alias@1.0.0'])
  assert.deepEqual([...closure('.', ['example'])], ['alias@1.0.0', 'tool@1.0.0'])
  delete lock.packages['tool@1.0.0']
  assert.throws(() => dependencyGraph(lock, manifests))
})

function linkedTools() {
  const config = '@vector-lab/eslint-config'
  const plugin = '@vector-lab/eslint-plugin'
  const tool = (name) => ({ name, version: '1.0.0', private: true })
  const link = (path) => ({ specifier: 'workspace:*', version: 'link:' + path })
  const manifests = {
    '.': { ...tool('fixture'), devDependencies: { [config]: 'workspace:*' } },
    'packages/eslint-config': { ...tool(config), dependencies: { [plugin]: 'workspace:*' } },
    'packages/eslint-plugin': {
      ...tool(plugin),
      dependencies: { parser: '1.0.0' },
      devDependencies: { vitest: '1.0.0' },
    },
  }
  const version = { specifier: '1.0.0', version: '1.0.0' }
  const lock = {
    importers: {
      '.': { devDependencies: { [config]: link('packages/eslint-config') } },
      'packages/eslint-config': { dependencies: { [plugin]: link('../eslint-plugin') } },
      'packages/eslint-plugin': {
        dependencies: { parser: version },
        devDependencies: { vitest: version },
      },
    },
    packages: { 'parser@1.0.0': {}, 'visitor@1.0.0': {}, 'vitest@1.0.0': {} },
    snapshots: {
      'parser@1.0.0': { dependencies: { visitor: '1.0.0' } },
      'visitor@1.0.0': {},
      'vitest@1.0.0': {},
    },
  }
  return { lock, manifests, config, plugin, link }
}

test('内部 SBOM 保留配置、插件及外部传递边，运行闭包不混入插件自身的测试依赖', () => {
  const { lock, manifests, config, plugin } = linkedTools()
  const inventory = dependencyGraph(lock, manifests)
  assert.deepEqual(
    [...inventory.closure('.', [config])],
    [config + '@1.0.0', plugin + '@1.0.0', 'parser@1.0.0', 'visitor@1.0.0'],
  )
  const { components, dependencies, usage } = workspaceInventory(inventory)
  const edges = new Map(dependencies.map((entry) => [entry.ref, entry.dependsOn]))
  assert.deepEqual(edges.get('fixture@1.0.0'), [config + '@1.0.0'])
  assert.deepEqual(edges.get(config + '@1.0.0'), [plugin + '@1.0.0'])
  assert.deepEqual(edges.get(plugin + '@1.0.0'), ['parser@1.0.0', 'vitest@1.0.0'])
  assert.deepEqual(edges.get('parser@1.0.0'), ['visitor@1.0.0'])
  assert.equal(components.length, 3)
  assert.ok(usage.development.has('vitest@1.0.0'))
  assert.ok(usage['development-tool'].has('visitor@1.0.0'))
  assert.ok(!usage['development-tool'].has('vitest@1.0.0'))
  assert.ok(usage['development-config'].has(config + '@1.0.0'))
})

test('工作区链接越界、漂移、指错、未声明、成环或缺失传递来源均失败', () => {
  for (const mutate of [
    ({ lock }) => delete lock.importers['packages/eslint-plugin'],
    ({ manifests }) => delete manifests['packages/eslint-plugin'],
    ({ manifests, plugin }) => delete manifests['packages/eslint-config'].dependencies[plugin],
    ({ lock, plugin }) => delete lock.importers['packages/eslint-config'].dependencies[plugin],
    ({ lock }) => delete lock.snapshots['visitor@1.0.0'],
    ({ lock }) => delete lock.snapshots['parser@1.0.0'].dependencies.visitor,
    ({ lock }) => delete lock.packages['visitor@1.0.0'],
    ({ lock, manifests, plugin }) => {
      manifests['packages/eslint-config'].dependencies[plugin] = '1.0.0'
      lock.importers['packages/eslint-config'].dependencies[plugin].specifier = '1.0.0'
    },
    ({ lock, manifests, config, link }) => {
      manifests['packages/eslint-plugin'].dependencies[config] = 'workspace:*'
      lock.importers['packages/eslint-plugin'].dependencies[config] = link('../eslint-config')
    },
    ...['../../../outside', '../eslint-config', '/tmp/example', '../other/../eslint-plugin'].map(
      (path) =>
        ({ lock, plugin, link }) => {
          lock.importers['packages/eslint-config'].dependencies[plugin] = link(path)
        },
    ),
  ]) {
    const fixture = linkedTools()
    mutate(fixture)
    assert.throws(() => dependencyGraph(fixture.lock, fixture.manifests))
  }
})

test('同一传递组件存在其他来源也不能掩盖单条快照漏报', () => {
  const { lock, manifests } = linkedTools()
  const requirements = { visitor: '1.0.0' }
  const records = new Map(
    ['parser', 'visitor', 'vitest'].map((name) => [
      name + '@1.0.0',
      checkMetadata({
        name,
        version: '1.0.0',
        license: 'MIT',
        dependencies: name === 'visitor' ? {} : requirements,
      }),
    ]),
  )
  lock.snapshots['vitest@1.0.0'].dependencies = requirements
  verifyDependencySources(lock, records)
  delete lock.snapshots['parser@1.0.0'].dependencies
  assert.ok(dependencyGraph(lock, manifests).graph.has('visitor@1.0.0'))
  assert.throws(() => verifyDependencySources(lock, records), /传递引用/)
})

test('实际锁文件可离线生成分用途的工作区清单，工具不进入应用与候选包的运行依赖', () => {
  const lock = parse(readFileSync('pnpm-lock.yaml', 'utf8'))
  const inventory = dependencyGraph(lock)
  const { components, dependencies, usage } = workspaceInventory(inventory)
  assert.equal(components.length, Object.keys(lock.importers).length)
  assert.equal(dependencies.length, Object.keys(lock.packages).length + components.length + 1)
  const names = (ids) => [...ids].map((id) => id.slice(0, id.lastIndexOf('@')))
  assert.ok(names(usage['development-config']).includes('@vector-lab/typescript-config'))
  assert.ok(names(usage['build-tool']).includes('vite'))
  const web = names(inventory.closure('apps/web', ['@vector-lab/ui']))
  assert.ok(web.includes('@vector-lab/ui'))
  assert.ok(web.includes('react'))
  assert.ok(!web.includes('vite'))
  assert.ok(!web.includes('@tanstack/react-query-devtools'))
  assert.ok(!web.includes('@tanstack/query-devtools'))
  assert.ok(!web.includes('@vector-lab/typescript-config'))
  assert.ok(!web.includes('vitest'))
  const api = inventory.closure('apps/api', Object.keys(lock.importers['apps/api'].dependencies))
  assert.ok(!names(api).includes('@vector-lab/eslint-config'))
  assert.ok(!names(api).includes('@vector-lab/test-postgres'))
  assert.ok(!web.includes('@vector-lab/motion'))
  assert.ok(!web.includes('@vector-lab/test-postgres'))
  assert.deepEqual(
    Object.keys(publicVersions(lock.packages)).filter((n) => n.startsWith('@vector-lab/')),
    [],
  )
})

test('UI 内联只接受两个已核对的自有动效成品', () => {
  const sources = [
    'packages/ui/src/index.tsx',
    'packages/motion/dist/presets.js',
    'packages/motion/dist/react.js',
  ].map((x) => absolutePath(x))
  checkInlineModules(sources)
  for (const path of [
    'packages/motion/src/react.ts',
    'packages/motion/dist/index.js',
    'packages/other/dist/react.js',
    'node_modules/react/index.js',
  ]) {
    assert.throws(() => checkInlineModules([...sources.slice(0, 2), absolutePath(path)]))
  }
  assert.throws(() =>
    checkInlineModules([...sources, absolutePath('node_modules/motion/index.js')]),
  )
})
test('公告只影响匹配范围，高危与严重均阻断，中低危保留报告', () => {
  assert.deepEqual(affected, [
    {
      id: 321,
      severity: 'high',
      name: pkg.name,
      version: pkg.version,
      range: notice.vulnerable_versions,
    },
  ])
  for (const severity of ['high', 'critical'])
    assert.throws(() => enforceRisks([{ ...affected[0], severity }]))
  for (const severity of ['low', 'moderate']) enforceRisks([{ ...affected[0], severity }])
})
test('风险例外仅在有效时间、指定公告、组件、版本、等级内生效，字段须完整', () => {
  const expires = Date.parse(approved.expiresAt)
  enforceRisks(affected, [approved], expires - 1)
  assert.throws(() => enforceRisks(affected, [approved], expires))
  assert.throws(() => enforceRisks(affected, [approved], Date.parse(approved.approvedAt) - 1))
  for (const key of Object.keys(approved).filter((key) => key !== 'range')) {
    assert.throws(() => enforceRisks(affected, [{ ...approved, [key]: undefined }], expires - 1))
  }
  for (const change of [
    { id: 654 },
    { severity: 'critical' },
    { name: 'example-other' },
    { version: '1.0.2' },
  ]) {
    assert.throws(() => enforceRisks(affected, [{ ...approved, ...change }], expires - 1))
  }
})
test('未知组件、无效响应和无法判断版本范围的公告均阻断', () => {
  for (const response of [
    null,
    [],
    { other: [notice] },
    ...[
      [{}],
      [],
      [{ ...notice, severity: 'unknown' }],
      [{ ...notice, vulnerable_versions: 'invalid' }],
    ].map((list) => ({ [pkg.name]: list })),
  ]) {
    assert.throws(() => findings(versions, response))
  }
})
