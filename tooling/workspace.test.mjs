import test from 'node:test'
import assert from 'node:assert/strict'
import {
  readWorkspace,
  workspaceGraph,
  plan,
  execute,
  validateEntry,
  topologicalOrder,
} from './workspace.mjs'

const base = readWorkspace()
test('仅改导出元数据也不能将包根、声明、调试入口或工程入口相互替换', () => {
  for (const [key, edit] of [
    ['query', (map) => (map['.'].types = map['./debug'].types)],
    ['store', (map) => (map['.'].import = map['./debug'].import)],
    ['query', (map) => (map['.'] = map['./debug'])],
    ['motion', (map) => (map['./presets'] = map['./react'])],
    ['store', (map) => (map['./extra'] = map['./debug'])],
    ['eslint-config', (_, pkg) => (pkg.exports = './exceptions.mjs')],
  ]) {
    const dir = 'packages/' + key
    const pkg = structuredClone(base[dir])
    validateEntry({ dir, key, pkg })
    edit(pkg.exports, pkg)
    assert.throws(() => validateEntry({ dir, key, pkg }), /入口/, key)
  }
})

test('准备顺序先服务端与工具，再离线生成、依赖库和应用', () => {
  const manifests = structuredClone(base)
  for (const name of ['logger', 'test-postgres', 'http']) {
    manifests['packages/' + name] = {
      name: '@vector-lab/' + name,
      type: 'module',
      private: true,
      exports: { '.': { import: './dist/index.js', types: './dist/index.d.ts' } },
      scripts: { build: 'tsc' },
    }
  }
  manifests['apps/api'].dependencies['@vector-lab/logger'] = 'workspace:*'
  manifests['.'].devDependencies['@vector-lab/test-postgres'] = 'workspace:*'
  manifests['packages/api-client'].dependencies = { '@vector-lab/http': 'workspace:*' }
  const graph = workspaceGraph(manifests)
  const sequence = plan(graph, 'build').map((row) => row.join('/'))
  const ordered = (a, b) =>
    assert.ok(sequence.indexOf(a) >= 0 && sequence.indexOf(a) < sequence.indexOf(b))
  ordered('logger/build', 'api/generate')
  ordered('test-postgres/build', 'api/generate')
  ordered('api/generate', 'api-client/build')
  ordered('http/build', 'api-client/build')
  ordered('motion/build', 'ui/build')
  ordered('hooks/build', 'konva/build')
  ordered('hooks/build', 'three/build')
  ordered('nest-http/build', 'api/generate')
  ordered('ui/build', 'web/build')
  ordered('api-client/build', 'web/build')
  assert.deepEqual(sequence.slice(-2), ['api/build', 'web/build'])
  assert.equal(plan(graph, 'generate').length, sequence.length - 2)
  assert.equal(sequence.length, new Set(sequence).size)
})

test('安装后无成品可加载工具，生成漂移立即阻止后续构建', () => {
  const graph = workspaceGraph(base)
  const calls = []
  assert.throws(
    () =>
      execute(graph, 'build', (unit, script) => {
        calls.push([unit.key, script])
        if (script === 'generate') throw new Error('契约漂移')
      }),
    /契约漂移/,
  )
  assert.equal(calls.at(-1)[1], 'generate')
  assert.ok(!calls.some(([name]) => name === 'web' || name === 'api-client'))
  assert.throws(
    () =>
      validateEntry(
        { key: 'ui', dir: 'packages/ui', pkg: { exports: './dist/nonexistent.js' } },
        true,
      ),
    /缺失/,
  )
  assert.throws(
    () => validateEntry({ key: 'ui', dir: 'packages/ui', pkg: { exports: './src/index.tsx' } }),
    /源码/,
  )
  assert.throws(() => topologicalOrder({ web: ['ui'], ui: ['web'] }), /循环/)
  assert.throws(() => topologicalOrder({ web: ['missing'] }), /缺少依赖/)
  for (const conditions of [
    { types: './dist/index.d.ts' },
    { types: './dist/index.js', import: './dist/index.d.ts' },
    { types: './dist/index.d.ts', import: './dist/index.js', default: './dist/index.d.ts' },
  ])
    assert.throws(
      () => validateEntry({ key: 'ui', dir: 'packages/ui', pkg: { exports: { '.': conditions } } }),
      /ESM/,
    )
})

test('新增包、反向边、运行时测试工具及不兼容宿主在执行构建前失败', () => {
  for (const change of [
    (m) => (m['packages/unknown'] = { type: 'module', private: true }),
    (m) => (m['packages/ui'].dependencies['@vector-lab/web'] = 'workspace:*'),
    (m) => (m['apps/api'].dependencies['@vector-lab/test-postgres'] = 'workspace:*'),
    (m) => (m['apps/web'].dependencies.react = '18.0.0'),
    (m) => {
      const app = m['apps/web']
      app.devDependencies.react = app.dependencies.react
      delete app.dependencies.react
    },
    (m) => delete m['packages/konva'].peerDependencies.react,
    (m) => (m['packages/three'].peerDependencies.react = '>=18'),
    (m) => {
      const ui = m['packages/ui']
      delete ui.peerDependencies.react
      ui.dependencies.react = ui.devDependencies.react
    },
    (m) => (m['packages/ui'].devDependencies.react = '18.0.0'),
    (m) => (m['packages/ui'].optionalDependencies = { react: '19.3.1' }),
    (m) => (m['packages/eslint-plugin'].private = false),
    (m) => (m['apps/web'].dependencies['@vector-lab/ui'] = 'file:../../packages/ui'),
  ]) {
    const invalid = structuredClone(base)
    change(invalid)
    assert.throws(() => workspaceGraph(invalid))
  }
})
