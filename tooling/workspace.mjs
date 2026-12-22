import { execFileSync } from 'node:child_process'
import { globSync, lstatSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import semver from 'semver'
import { parse } from 'yaml'
import { dependencyGraph } from './supply.mjs'

const configs = ['eslint-config', 'typescript-config', 'stylelint-config']
const tools = [...configs, 'eslint-plugin']
// 子入口名称与成品一一对应，不能把调试入口或 React 适配器重绑到纯入口。
const subpaths = { query: ['./debug'], store: ['./debug'], motion: ['./presets', './react'] }
// 运行库必须与应用共用这些宿主，普通依赖不能代替 peer 声明。
const hosts = new Set([
  'react',
  'react-dom',
  'motion',
  '@tanstack/react-query',
  'konva',
  'react-konva',
  'three',
  '@react-three/fiber',
  '@react-three/drei',
  '@nestjs/common',
  '@nestjs/core',
  '@nestjs/platform-express',
  'rxjs',
  'class-transformer',
  'class-validator',
  'reflect-metadata',
])
const prefix = '@vector-lab/'
const allowed = {
  root: [],
  web: [
    'http',
    'api-client',
    'query',
    'store',
    'storage',
    'motion',
    'ui',
    'hooks',
    'router',
    'konva',
    'three',
  ],
  api: ['nest-http', 'logger'],
  'api-client': ['http'],
  konva: ['hooks', 'motion'],
  three: ['hooks', 'motion'],
  'eslint-config': ['eslint-plugin'],
  ...Object.fromEntries(
    [
      'http',
      'query',
      'storage',
      'store',
      'motion',
      'ui',
      'hooks',
      'router',
      'nest-http',
      'logger',
      'test-postgres',
      'eslint-plugin',
      'typescript-config',
      'stylelint-config',
    ].map((name) => [name, []]),
  ),
}
const development = { root: ['test-postgres'], api: ['test-postgres'], ui: ['motion'] }
export const fields = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
]
export function readWorkspace() {
  const manifests = {}
  for (const folder of ['apps', 'packages'])
    if (!lstatSync(folder).isDirectory()) throw new Error('工作区根目录不得重定向')
  for (const path of ['.', ...globSync(['packages/*', 'apps/*']).sort()]) {
    if (!lstatSync(path).isDirectory()) throw new Error('工作区目录必须为真实目录')
    const manifest = join(path, 'package.json')
    if (!lstatSync(manifest).isFile()) throw new Error('工作区清单不得重定向')
    manifests[path] = JSON.parse(readFileSync(manifest, 'utf8'))
  }
  if (
    JSON.stringify(parse(readFileSync('pnpm-workspace.yaml', 'utf8')).packages?.sort()) !==
    JSON.stringify(['apps/*', 'packages/*'])
  )
    throw new Error('工作区范围需要复核')
  dependencyGraph(parse(readFileSync('pnpm-lock.yaml', 'utf8')), manifests)
  return manifests
}
export function topologicalOrder(edges, targets = Object.keys(edges)) {
  const seen = new Set(),
    stack = new Set()
  function visit(key) {
    if (stack.has(key)) throw new Error('工作区依赖循环 ' + [...stack, key].join(' → '))
    if (seen.has(key)) return
    if (!Object.hasOwn(edges, key)) throw new Error('工作区缺少依赖 ' + key)
    stack.add(key)
    for (const dep of edges[key]) visit(dep)
    stack.delete(key)
    seen.add(key)
  }
  targets.forEach(visit)
  return [...seen]
}

export function workspaceGraph(manifests) {
  const units = new Map()
  for (const [dir, pkg] of Object.entries(manifests)) {
    const key = dir === '.' ? 'root' : posix.basename(dir)
    const folder = ['api', 'web'].includes(key) ? 'apps' : 'packages'
    if (
      !Object.hasOwn(allowed, key) ||
      units.has(key) ||
      (key === 'root'
        ? dir !== '.' || pkg.name !== 'vector-lab'
        : dir !== folder + '/' + key || pkg.name !== prefix + key) ||
      (key !== 'ui' && pkg.private !== true) ||
      pkg.type !== 'module' ||
      pkg.imports
    )
      throw new Error(dir + ' 未登记的工作区名称、入口别名或公开范围')
    units.set(key, { dir, pkg, key })
  }
  const edges = {}
  for (const { key, dir, pkg } of units.values()) {
    const deps = (edges[key] = [])
    for (const field of fields) {
      for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
        if (!name.startsWith(prefix)) {
          if (/^(?:link|workspace|file|npm):/.test(spec))
            throw new Error(dir + ' 禁止未登记的本地依赖或别名')
          if (
            dir.startsWith('packages/') &&
            hosts.has(name) &&
            ['dependencies', 'optionalDependencies'].includes(field)
          )
            throw new Error(dir + ' 运行宿主必须由 peer 提供 ' + name)
          continue
        }
        const dep = name.slice(prefix.length)
        const permitted =
          field === 'devDependencies'
            ? (configs.includes(dep) && (key !== 'ui' || dep === 'typescript-config')) ||
              development[key]?.includes(dep)
            : field === 'dependencies' && allowed[key].includes(dep)
        if (!permitted || spec !== 'workspace:*')
          throw new Error(dir + ' → ' + name + ' 方向、范围或声明类型不符')
        deps.push(dep)
      }
    }
    for (const [peer, range] of Object.entries(pkg.peerDependencies ?? {})) {
      if (
        !semver.satisfies(pkg.devDependencies?.[peer], range) ||
        pkg.dependencies?.[peer] ||
        pkg.optionalDependencies?.[peer]
      )
        throw new Error(dir + ' 缺少符合 peer 范围的验证宿主 ' + peer)
    }
  }
  const order = topologicalOrder(edges)
  for (const key of order) {
    const { dir, pkg } = units.get(key)
    for (const dep of Object.keys(pkg.dependencies ?? {}).filter((name) =>
      name.startsWith(prefix),
    )) {
      for (const [peer, range] of Object.entries(
        units.get(dep.slice(prefix.length)).pkg.peerDependencies ?? {},
      )) {
        // 应用必须实际安装运行宿主。下游库还要保证其公开范围不会接受上游不支持的版本。
        const compatible = dir.startsWith('packages/')
          ? pkg.peerDependencies?.[peer] && semver.subset(pkg.peerDependencies[peer], range)
          : semver.satisfies(pkg.dependencies[peer], range)
        if (!compatible) throw new Error(dir + ' → ' + dep + ' 缺少兼容宿主 ' + peer)
      }
    }
  }
  return { edges, units, order }
}

export function plan(graph, mode) {
  if (!['build', 'generate'].includes(mode)) throw new Error('未知工作区目标')
  const { units, edges, order } = graph
  const steps = []
  function compile(key) {
    if (tools.includes(key) || key === 'root' || !units.get(key).dir.startsWith('packages/')) return
    if (!units.get(key).pkg.scripts?.build) throw new Error(key + ' 缺少构建命令')
    steps.push([key, 'build'])
  }
  const before = topologicalOrder(edges, ['api', 'root'])
  before.forEach(compile)
  steps.push(['api', 'generate'])
  for (const key of order) if (!before.includes(key)) compile(key)
  if (mode === 'build') steps.push(['api', 'build'], ['web', 'build'])
  return steps
}
function outputs(entry) {
  if (typeof entry === 'string') return [entry]
  if (!entry || Array.isArray(entry)) throw new Error('包缺少明确入口')
  return Object.values(entry).flatMap(outputs)
}
function entryExists(dir, entry) {
  // 冷启动可暂缺成品，但检查必须覆盖 dist 等父目录，不能只看最终文件。
  let path = dir
  let stat
  for (const part of entry.slice(2).split('/')) {
    path = join(path, part)
    stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) return false
    if (stat.isSymbolicLink()) throw new Error(dir + ' 导出路径不得重定向')
  }
  return stat.isFile()
}
export function validateEntry({ dir, key, pkg }, built = false) {
  if (!dir.startsWith('packages/')) return
  const tool = tools.includes(key)
  const targets = outputs(pkg.exports)
  if (!targets.length) throw new Error(dir + ' 缺少导出')
  for (const entry of targets) {
    if (
      !entry.startsWith('./') ||
      posix.normalize(entry) !== entry.slice(2) ||
      entry.includes('..') ||
      !(tool ? /\.(?:m?js|json)$/.test(entry) : /^\.\/dist\/.+\.(?:js|mjs|d\.ts)$/.test(entry))
    )
      throw new Error(dir + ' 导出越界或依赖源码')
    if (!entryExists(dir, entry) && (built || tool)) throw new Error(dir + ' 导出目标缺失')
  }
  if (tool) {
    const entry = key === 'typescript-config' ? { './base.json': './base.json' } : './index.mjs'
    if (JSON.stringify(pkg.exports) !== JSON.stringify(entry))
      throw new Error(dir + ' 未登记的工程入口')
    return
  }
  if (!pkg.exports['.']) throw new Error(dir + ' 缺少包根导出')
  for (const [name, conditions] of Object.entries(pkg.exports)) {
    const stem = './dist/' + (name === '.' ? 'index' : name.slice(2))
    if (
      (name !== '.' && !subpaths[key]?.includes(name)) ||
      !['types,import', 'types,import,default'].includes(Object.keys(conditions).join()) ||
      conditions.types !== stem + '.d.ts' ||
      ![stem + '.js', stem + '.mjs'].includes(conditions.import) ||
      ('default' in conditions && conditions.default !== conditions.import) ||
      (name === '.' && pkg.types && pkg.types !== conditions.types)
    )
      throw new Error(dir + ' 导出须包含匹配的类型和 ESM 入口')
  }
}
export function execute(graph, mode, run) {
  const steps = plan(graph, mode)
  for (const unit of graph.units.values()) validateEntry(unit)
  for (const [key, script] of steps) {
    const unit = graph.units.get(key)
    run(unit, script)
    if (script === 'build') validateEntry(unit, true)
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.env.npm_execpath) throw new Error('请使用 pnpm 运行工作区命令')
  execute(workspaceGraph(readWorkspace()), process.argv[2], ({ pkg }, script) => {
    execFileSync(
      process.execPath,
      [process.env.npm_execpath, '--filter', pkg.name, '--fail-if-no-match', script],
      { stdio: 'inherit' },
    )
  })
}
