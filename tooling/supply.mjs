import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import { join, posix, resolve } from 'node:path'
import { parse } from 'yaml'
import semver from 'semver'
import satisfies from 'spdx-satisfies'
import {
  projectUiManifest,
  registry,
  resolutionDigest,
  verifyResolutions,
} from './package-consumer.mjs'

// 只允许核对事先逐项确认可公开的 npm 名称、版本、完整性值。升级流程见 docs/SUPPLY.md。
const publicInventory = '3510deddded8af07cc57a0c45b884ef52fb5fdc3d99cc3ab2a6d05e7a92aa768'
const scripts = {
  '@prisma/engines@7.10.1': [
    'postinstall',
    'scripts/postinstall.js',
    'c4219fdab06232498675a5372968a9eed209696a1a825c88ccc4f247a922f1b0',
  ],
  '@scarf/scarf@1.4.0': [
    'postinstall',
    './report.js',
    '775e47966b6bb269f7d761763add97f063e39f4c4fde1e0f891f4d7e20cddb41',
  ],
  'esbuild@0.28.2': [
    'postinstall',
    'install.js',
    '612294e278914443bdcf81cb17f54afec34dbdd2ebd999a6ee187912320cc315',
  ],
  'prisma@7.10.1': [
    'preinstall',
    'scripts/preinstall-entry.js',
    'd6385b9abaee148d114260990efb85507429831b8e57ad7610d7afed08831dda',
  ],
}
// 以下四个包未在清单中声明 SPDX 表达式。固定到人工核对的完整 MIT 文本。
const mitTexts = {
  'busboy@1.6.0': 'd06b5d27bbbbe22c36b1fd88406b1208876e2d37d795f5b8eaed951a459a3111',
  'spawndamnit@3.0.1': 'aac99045d4e36ab3b1e2914337620963b56cbac53de280c94f29261a22ab5b0f',
  'streamsearch@1.1.0': '7c28463b739e2e73a49bf127d0bda427f8c55f0b37365a044c3c3f254716118b',
  'webgl-constants@1.1.1': '0969fa65680b694452c2c65981df14af5c192da24f2b1f87bdd51d8ed24efcfa',
}
const internal = [
  'MIT',
  'MIT-0',
  'ISC',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'BlueOak-1.0.0',
  'Unlicense',
  'CC0-1.0',
  'MPL-2.0',
  'Python-2.0',
  'PSF-2.0',
  'CC-BY-4.0',
  'CC-BY-3.0',
  'EPL-2.0',
]
const digest = (body, algorithm = 'sha256') => createHash(algorithm).update(body).digest('hex')
const read = (path) => readFileSync(path, 'utf8')
const json = (path) => JSON.parse(read(path))
const check = (ok, message) => {
  if (!ok) throw new SupplyError(message)
}
class SupplyError extends Error {}

export function publicVersions(packages) {
  const keys = Object.keys(packages).sort()
  const inventory = keys.map((id) => [id, packages[id].resolution.integrity])
  const fingerprint = digest(JSON.stringify(inventory))
  check(
    fingerprint === publicInventory,
    '公开依赖清单变化，停止外部查询。待审 SHA-256 ' + fingerprint,
  )
  const versions = Object.create(null)
  for (const [id, integrity] of inventory) {
    const name = id.slice(0, id.lastIndexOf('@')),
      version = id.slice(name.length + 1)
    check(
      /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(name) &&
        !name.startsWith('@vector-lab/') &&
        semver.valid(version) === version &&
        /^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity) &&
        Object.keys(packages[id].resolution).length === 1,
      '来源不符合 npm 准入规则',
    )
    ;(versions[name] ??= []).push(version)
  }
  return versions
}

export function checkPolicy(config) {
  check(
    config.onlyBuiltDependencies?.length === 0 &&
      Array.isArray(config.onlyBuiltDependencies) &&
      !config.onlyBuiltDependenciesFile &&
      !config.dangerouslyAllowAllBuilds &&
      !config.allowBuilds,
    '未批准运行任何依赖安装脚本',
  )
}
export function checkMetadata(pkg, dir) {
  const { name, version, scripts: steps = {}, gypfile } = pkg
  let { license } = pkg
  const id = name + '@' + version
  const hooks = ['preinstall', 'install', 'postinstall'].filter((key) => Object.hasOwn(steps, key))
  const blocked = scripts[id]
  check(!gypfile && !(dir && existsSync(join(dir, 'binding.gyp'))), '发现未审核的本机构建脚本')
  if (blocked || hooks.length) {
    check(
      blocked &&
        dir &&
        hooks.length === 1 &&
        hooks[0] === blocked[0] &&
        steps[hooks[0]] === 'node ' + blocked[1] &&
        digest(readFileSync(join(dir, blocked[1]))) === blocked[2],
      '依赖安装脚本变更，须重新核对',
    )
  }
  if (mitTexts[id]) {
    check(
      (!license || license === 'SEE LICENSE IN LICENSE') &&
        digest(readFileSync(join(dir, 'LICENSE'))) === mitTexts[id],
      '补充许可证文本变化',
    )
    license = 'MIT'
  }
  if (id === '@visx/vendor@4.0.0-alpha.0' && license === 'MIT and ISC') license = 'MIT AND ISC'
  check(typeof license === 'string' && satisfies(license, internal), '未批准的内部使用许可证')
  // 随上游包直接捆绑的内容没有独立的 pnpm 快照。
  const bundled = pkg.bundledDependencies ?? pkg.bundleDependencies ?? []
  const required = Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies }).filter(
    (key) => bundled !== true && !(Array.isArray(bundled) && bundled.includes(key)),
  )
  return { name, version, license, dir, blocked: !!blocked, required }
}

// 即使另一条路径仍能到达同一组件，也须核对当前包声明的每一条边。
export function verifyDependencySources(lock, records) {
  for (const [ref, entry] of Object.entries(lock.snapshots)) {
    const pkg = records.get(ref.split('(')[0])
    const edges = { ...entry.dependencies, ...entry.optionalDependencies }
    check(
      pkg?.required.every((name) => Object.hasOwn(edges, name)),
      '依赖快照遗漏组件声明的传递引用',
    )
  }
}

function installed(packages) {
  const records = new Map()
  const virtual = 'node_modules/.pnpm'
  for (const entry of readdirSync(virtual, { withFileTypes: true })) {
    const root = join(virtual, entry.name, 'node_modules')
    if (!entry.isDirectory() || !existsSync(root)) continue
    const folders = (path) =>
      readdirSync(path, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => join(path, d.name))
    for (const dir of folders(root).flatMap((path) =>
      path.startsWith(join(root, '@')) ? folders(path) : [path],
    )) {
      if (!existsSync(join(dir, 'package.json'))) continue
      const pkg = json(join(dir, 'package.json'))
      const id = pkg.name + '@' + pkg.version
      if (Object.hasOwn(packages, id)) records.set(id, checkMetadata(pkg, dir))
    }
  }
  return records
}

async function request(path, options = {}) {
  const response = await fetch(registry + path, {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  })
  check(response.status === 200, 'npm 官方数据不可用')
  return response.json()
}

async function completeOptional(records, lock) {
  const optional = new Set(
    Object.entries(lock.snapshots)
      .filter(([, v]) => v.optional)
      .map(([id]) => id.split('(')[0]),
  )
  const missing = Object.keys(lock.packages).filter((id) => !records.has(id))
  check(
    missing.every((id) => optional.has(id)),
    '冻结安装缺少必要依赖',
  )
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      while (missing.length) {
        const id = missing.pop()
        const name = id.slice(0, id.lastIndexOf('@')),
          version = id.slice(name.length + 1)
        const pkg = await request(encodeURIComponent(name) + '/' + version)
        check(
          pkg.name === name &&
            pkg.version === version &&
            pkg.dist.integrity === lock.packages[id].resolution.integrity,
          '可选平台包来源不匹配',
        )
        records.set(id, checkMetadata(pkg))
      }
    }),
  )
}

export function findings(versions, advisories) {
  check(
    advisories && typeof advisories === 'object' && !Array.isArray(advisories),
    '公告结果不完整',
  )
  const result = []
  for (const [name, list] of Object.entries(advisories)) {
    check(Object.hasOwn(versions, name) && Array.isArray(list) && list.length, '未知公告组件')
    for (const item of list) {
      const { id, severity, vulnerable_versions: range } = item
      check(
        Number.isSafeInteger(id) &&
          id > 0 &&
          ['low', 'moderate', 'high', 'critical'].includes(severity) &&
          typeof range === 'string' &&
          range.trim() &&
          semver.validRange(range),
        '公告字段不完整',
      )
      for (const version of versions[name]) {
        if (semver.satisfies(version, range, { includePrerelease: true }))
          result.push({ id, name, version, severity, range })
      }
    }
  }
  return result
}

// approvals 只能由独立核准的策略传入。当前项目没有已批准的风险例外。
export function enforceRisks(risks, approvals = [], now = Date.now()) {
  for (const item of risks) {
    if (!['critical', 'high'].includes(item.severity)) continue
    const approved = approvals.some(
      (rule) =>
        rule.id === item.id &&
        rule.name === item.name &&
        rule.version === item.version &&
        rule.severity === item.severity &&
        ['reason', 'owner', 'mitigation', 'review', 'approvedBy'].every(
          (key) => typeof rule[key] === 'string' && rule[key].trim(),
        ) &&
        Date.parse(rule.approvedAt) <= now &&
        now < Date.parse(rule.expiresAt),
    )
    check(approved, '有未处置的高危或严重公告，请复核本机风险报告')
  }
}

async function audit(versions) {
  const advisories = await request('-/npm/v1/security/advisories/bulk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(versions),
  })
  const risks = findings(versions, advisories)
  for (const name of new Set(risks.map((item) => item.name))) {
    const pkg = await request(encodeURIComponent(name), {
      headers: { accept: 'application/vnd.npm.install-v1+json' },
    })
    check(pkg.name === name && pkg.versions && Object.keys(pkg.versions).length, '修复版本不可核实')
    const safe = Object.keys(pkg.versions)
      .filter(
        (v) =>
          semver.valid(v) &&
          !semver.prerelease(v) &&
          !advisories[name].some((item) => semver.satisfies(v, item.vulnerable_versions)),
      )
      .sort(semver.compare)
    for (const risk of risks.filter((item) => item.name === name)) {
      risk.nextUnaffected = safe.find((v) => semver.gt(v, risk.version)) ?? null
    }
  }
  return risks
}

// 从受限的工作区目录独立枚举清单。锁文件中的路径不能决定读取哪个文件。
function workspaceManifests() {
  const paths = ['.']
  const config = parse(read('pnpm-workspace.yaml'))
  check(
    isDeepStrictEqual(config.packages?.toSorted(), ['apps/*', 'packages/*']),
    '工作区目录需要复核',
  )
  for (const group of ['apps', 'packages']) {
    check(lstatSync(group).isDirectory(), '工作区根目录异常')
    for (const entry of readdirSync(group, { withFileTypes: true })) {
      check(!entry.isSymbolicLink(), '工作区目录不得使用链接')
      if (entry.isDirectory()) paths.push(group + '/' + entry.name)
    }
  }
  return Object.fromEntries(
    paths.sort().map((path) => {
      const file = join(path, 'package.json')
      check(lstatSync(file).isFile(), '缺少工作区清单')
      return [path, json(file)]
    }),
  )
}

const dependencyFields = ['dependencies', 'optionalDependencies', 'devDependencies']
const engineeringConfigs = new Set([
  '@vector-lab/eslint-config',
  '@vector-lab/typescript-config',
  '@vector-lab/stylelint-config',
])
const engineeringTools = new Set(['@vector-lab/eslint-plugin', '@vector-lab/test-postgres'])
const buildTools = new Set([
  'vite',
  'typescript',
  'tailwindcss',
  '@tailwindcss/vite',
  '@vitejs/plugin-react',
  '@nestjs/cli',
  'prisma',
  '@hey-api/openapi-ts',
])

function workspaceRole(path, pkg) {
  check(
    pkg.private === true || (path === 'packages/ui' && pkg.name === '@vector-lab/ui'),
    '工作区包意外公开',
  )
  if (path === '.') return 'root'
  if (path.startsWith('apps/')) return 'application'
  if (path === 'packages/ui') return 'public-candidate'
  if (engineeringConfigs.has(pkg.name)) return 'development-config'
  if (engineeringTools.has(pkg.name)) return 'development-tool'
  return 'internal-library'
}

// 同版本外部组件沿用各 peer 快照的边并集。工作区保留独立节点和每个 importer 的完整依赖关系。
export function dependencyGraph(lock, manifests = workspaceManifests()) {
  const graph = new Map(
    Object.keys(lock.packages)
      .sort()
      .map((id) => [id, new Set()]),
  )
  const external = (name, ref) => {
    const key = semver.valid(ref.split('(')[0]) ? name + '@' + ref : ref
    const id = key.split('(')[0]
    check(
      Object.hasOwn(lock.snapshots, key) && Object.hasOwn(lock.packages, id),
      '依赖图缺少组件或快照',
    )
    return id
  }
  for (const [key, entry] of Object.entries(lock.snapshots)) {
    const edges = graph.get(key.split('(')[0])
    check(edges, '依赖图快照缺少组件')
    for (const [name, ref] of Object.entries({
      ...entry.dependencies,
      ...entry.optionalDependencies,
    })) {
      edges.add(external(name, ref))
    }
  }
  check(
    isDeepStrictEqual(Object.keys(manifests).sort(), Object.keys(lock.importers).sort()),
    '工作区清单与锁文件范围不符',
  )
  const local = new Map()
  const paths = new Map()
  for (const [path, pkg] of Object.entries(manifests)) {
    const id = pkg.name + '@' + pkg.version
    check(
      pkg.name && semver.valid(pkg.version) && !paths.has(pkg.name) && !graph.has(id),
      '工作区包身份无效',
    )
    paths.set(pkg.name, path)
    local.set(id, { pkg, role: workspaceRole(path, pkg), refs: new Map(), runtime: new Set() })
    graph.set(id, new Set())
  }
  const direct = new Set()
  const development = new Set()
  const builders = new Set()
  for (const [id, { pkg, refs, runtime }] of local) {
    const path = paths.get(pkg.name)
    const importer = lock.importers[path]
    for (const field of dependencyFields) {
      const specs = pkg[field] ?? {}
      const locked = importer[field] ?? {}
      check(
        isDeepStrictEqual(Object.keys(specs).sort(), Object.keys(locked).sort()),
        '工作区依赖缺失或多余',
      )
      for (const [name, specifier] of Object.entries(specs)) {
        const ref = locked[name]
        check(!refs.has(name) && ref.specifier === specifier, '工作区依赖声明与锁文件不符')
        let target
        if (
          paths.has(name) ||
          specifier.startsWith('workspace:') ||
          ref.version.startsWith('link:')
        ) {
          const dest = paths.get(name)
          const range = specifier.slice('workspace:'.length)
          const link = ref.version.slice('link:'.length)
          check(
            dest &&
              specifier.startsWith('workspace:') &&
              ref.version.startsWith('link:') &&
              !posix.isAbsolute(link) &&
              posix.normalize(link) === link &&
              posix.join(path, link) === dest &&
              (['*', '~', '^'].includes(range) ||
                (range && semver.satisfies(manifests[dest].version, range))),
            '工作区链接缺失、错指或版本不符',
          )
          target = name + '@' + manifests[dest].version
        } else {
          target = external(name, ref.version)
          const expected = specifier.startsWith('npm:')
            ? specifier.slice(4)
            : name + '@' + specifier
          check(target === expected, '工作区外部依赖未按受审版本锁定')
        }
        refs.set(name, target)
        direct.add(target)
        graph.get(id).add(target)
        if (field === 'devDependencies') development.add(target)
        else runtime.add(target)
        if (buildTools.has(name)) builders.add(target)
      }
    }
    // peer 在工作区由各包显式安装的宿主解析，不能把整个开发环境并入运行闭包。
    for (const [name, range] of Object.entries(pkg.peerDependencies ?? {})) {
      const target = refs.get(name)
      check(
        target && semver.satisfies(target.slice(target.lastIndexOf('@') + 1), range),
        '缺少匹配的宿主依赖',
      )
      runtime.add(target)
    }
  }
  const visiting = new Set()
  const visited = new Set()
  function visit(id) {
    if (visited.has(id)) return
    check(!visiting.has(id), '工作区依赖成环')
    visiting.add(id)
    for (const edge of graph.get(id)) if (local.has(edge)) visit(edge)
    visiting.delete(id)
    visited.add(id)
  }
  for (const id of local.keys()) visit(id)
  const expand = (roots) => {
    const ids = new Set(roots)
    for (const id of ids) for (const dep of local.get(id)?.runtime ?? graph.get(id)) ids.add(dep)
    return ids
  }
  check(expand([...local.keys(), ...direct]).size === graph.size, '缺少传递依赖来源')
  const closure = (importer, names) => {
    const pkg = manifests[importer]
    const refs = local.get(pkg.name + '@' + pkg.version).refs
    check(
      names.every((name) => refs.has(name)),
      '用途对应的依赖未声明',
    )
    return expand(names.map((name) => refs.get(name)))
  }
  const byRole = (role) => expand([...local.keys()].filter((id) => local.get(id).role === role))
  const usage = {
    development: expand(development),
    'development-config': byRole('development-config'),
    'development-tool': byRole('development-tool'),
    'build-tool': expand(builders),
  }
  return { graph, direct, closure, local, usage }
}

function usageFor(id, usage) {
  return Object.keys(usage).filter((key) => usage[key].has(id))
}

export function workspaceInventory({ graph, direct, local, usage }) {
  const components = [...local].map(([id, { pkg, role }]) => ({
    type: ['root', 'application'].includes(role) ? 'application' : 'library',
    'bom-ref': id,
    name: pkg.name,
    version: pkg.version,
    properties: properties({
      role,
      usage: usageFor(id, usage).join(',') || 'workspace',
      direct: direct.has(id),
      private: pkg.private === true,
      license: pkg.license ?? 'undeclared',
    }),
  }))
  const dependencies = [...graph].map(([ref, edges]) => ({ ref, dependsOn: [...edges].sort() }))
  dependencies.push({ ref: 'workspace', dependsOn: [...local.keys()].sort() })
  return { components, dependencies, usage }
}

export function verifyBundle(list, records) {
  check(Array.isArray(list) && list.length > 0, '缺少 Web 分发清单')
  return new Set(
    list.map((entry) => {
      const id = entry.name + '@' + entry.version
      const pkg = records.get(id)
      check(
        pkg?.dir && pkg.license === 'MIT' && entry.identifier === pkg.license,
        'Web 未获准分发该许可',
      )
      const file = readdirSync(pkg.dir, { withFileTypes: true }).find(
        (d) => d.isFile() && /^(?:licen[cs]e|copying)/i.test(d.name),
      )
      check(
        file &&
          entry.text === read(join(pkg.dir, file.name)).trim() &&
          /copyright\s+(?:\(c\)\s+)?[^\n]+/i.test(entry.text) &&
          /Permission is hereby granted/i.test(entry.text),
        'Web 缺少完整许可或署名',
      )
      return id
    }),
  )
}

async function verifyPackage(sha, lockSource, packages) {
  const evidence = json('reports/npm.json')
  const candidate = evidence.package
  const source = read('packages/ui/package.json')
  const { metadata, devDependencies } = projectUiManifest(source)
  const archive = join('reports', 'vector-lab-ui-' + metadata.version + '.tgz')
  const scanned = JSON.parse(
    execFileSync('python3', ['-B', '-m', 'ops.check_package', archive], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }),
  )
  check(
    isDeepStrictEqual(scanned, candidate) &&
      evidence.sha === sha &&
      evidence.run === (process.env.GITHUB_RUN_ID ?? 'local') &&
      evidence.attempt === (process.env.GITHUB_RUN_ATTEMPT ?? 'local') &&
      evidence.repository === (process.env.GITHUB_REPOSITORY ?? 'local') &&
      evidence.consumers.join(',') === 'npm,pnpm' &&
      evidence.sourceSha256 === digest(source) &&
      evidence.lockSha256 === digest(lockSource) &&
      isDeepStrictEqual(candidate.metadata, metadata) &&
      candidate.sha512 === digest(readFileSync(archive), 'sha512'),
    '候选包不匹配，请重新执行 pnpm check:packages',
  )
  const external = verifyResolutions(evidence.resolutions, candidate, packages, devDependencies)
  // pnpm reformats package.json. Its parsed metadata is checked above.
  for (const item of scanned.files) {
    if (item.path === 'package/package.json') continue
    check(
      digest(readFileSync('packages/ui/' + item.path.slice(8))) === item.sha256,
      '候选包产物已变更',
    )
  }
  const rebuild = await rebuildUi()
  return { evidence, external, rebuild }
}

const motionEntries = ['presets', 'react']
export function checkInlineModules(ids) {
  const expected = [
    ...motionEntries.map((name) => resolve('packages/motion/dist/' + name + '.js')),
    resolve('packages/ui/src/index.tsx'),
  ]
  check(isDeepStrictEqual([...ids].sort(), expected.sort()), 'UI 只可内联受审动效成品')
}
async function rebuildMotion(build) {
  const root = resolve('packages/motion')
  const manifest = json('packages/motion/package.json')
  const result = await build({ root, logLevel: 'silent', build: { write: false } })
  const chunks = [result].flat().flatMap((part) => part.output)
  const temp = mkdtempSync(join(tmpdir(), 'motion-verify-'))
  try {
    execFileSync(
      process.execPath,
      [
        resolve('node_modules/typescript/bin/tsc'),
        '-p',
        join(root, 'tsconfig.build.json'),
        '--outDir',
        temp,
      ],
      { stdio: 'pipe' },
    )
    return motionEntries.map((name) => {
      const js = 'dist/' + name + '.js'
      const types = 'dist/' + name + '.d.ts'
      const chunk = chunks.find((c) => c.fileName === name + '.js')
      const declaration = read(join(temp, name + '.d.ts'))
      const exports = manifest.exports['./' + name]
      check(
        exports.import === './' + js &&
          exports.types === './' + types &&
          lstatSync(join(root, js)).isFile() &&
          lstatSync(join(root, types)).isFile() &&
          chunk?.type === 'chunk' &&
          isDeepStrictEqual(chunk.moduleIds, [join(root, 'src', name + '.ts')]) &&
          isDeepStrictEqual(chunk.imports, name === 'react' ? ['react'] : []) &&
          !chunk.dynamicImports.length &&
          chunk.code === read(join(root, js)) &&
          declaration === read(join(root, types)),
        '动效成品、类型或依赖范围与干净复建不符',
      )
      return {
        entry: manifest.name + '/' + name,
        version: manifest.version,
        sourceSha256: digest(read(join(root, 'src', name + '.ts'))),
        jsSha256: digest(chunk.code),
        typesSha256: digest(declaration),
      }
    })
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

export async function rebuildUi() {
  // 从根工具链加载 Vite，在内存复建同一文件并取实际入包清单。清单不进 npm 包。
  const { build } = await import('vite')
  const inline = await rebuildMotion(build)
  const root = process.cwd()
  let results
  try {
    process.chdir('packages/ui')
    results = await build({
      logLevel: 'silent',
      build: { write: false, license: { fileName: '.vite/license.json' } },
    })
  } finally {
    process.chdir(root)
  }
  const files = [results].flat().flatMap((result) => result.output)
  const chunk = files.find((item) => item.fileName === 'index.js')
  const licenses = JSON.parse(files.find((item) => item.fileName === '.vite/license.json').source)
  check(
    files.length === 2 &&
      chunk.code === read('packages/ui/dist/index.js') &&
      !chunk.dynamicImports.length &&
      Array.isArray(licenses) &&
      licenses.length === 0 &&
      chunk.imports.sort().join(',') === 'clsx,motion/react,react,react/jsx-runtime,tailwind-merge',
    'UI 实际打包范围不符，须重新审查许可与署名',
  )
  checkInlineModules(chunk.moduleIds)
  const dir = mkdtempSync(join(tmpdir(), 'ui-types-'))
  try {
    execFileSync(
      process.execPath,
      [
        resolve('node_modules/typescript/bin/tsc'),
        '-p',
        'packages/ui/tsconfig.build.json',
        '--outDir',
        dir,
      ],
      { stdio: 'pipe' },
    )
    const types = read(join(dir, 'index.d.ts'))
    check(
      isDeepStrictEqual(readdirSync(dir), ['index.d.ts']) &&
        types === read('packages/ui/dist/index.d.ts') &&
        !types.includes('@vector-lab/'),
      'UI 声明与干净复建不符',
    )
    return {
      entry: '@vector-lab/ui',
      sourceSha256: treeHash('packages/ui/src'),
      buildConfigSha256: digest(read('packages/ui/vite.config.ts')),
      typesConfigSha256: digest(
        JSON.stringify([
          read('packages/ui/tsconfig.build.json'),
          read('packages/ui/tsconfig.json'),
          read('packages/typescript-config/base.json'),
        ]),
      ),
      jsSha256: digest(chunk.code),
      typesSha256: digest(types),
      inline,
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function treeHash(path) {
  const files = []
  for (const relative of readdirSync(path, { recursive: true }).sort()) {
    const full = join(path, relative)
    const stat = lstatSync(full)
    if (stat.isDirectory()) continue
    check(stat.isFile(), '构建目录包含非普通文件')
    files.push([relative.replaceAll('\\', '/'), digest(readFileSync(full))])
  }
  check(files.length, '缺少构建文件')
  return digest(JSON.stringify(files))
}
const properties = (values) =>
  Object.entries(values).map(([name, value]) => ({ name, value: String(value) }))
const save = (path, data) =>
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })

async function main() {
  const sbom = 'reports/sbom.cdx.json',
    report = 'reports/supply.json',
    combined = 'reports/npm-evidence.json'
  const checkUiOnly = process.argv[2] === '--check-ui'
  if (!checkUiOnly) {
    rmSync(combined, { force: true })
    rmSync(sbom, { force: true })
    rmSync(report, { force: true })
  }
  checkPolicy(parse(read('pnpm-workspace.yaml')))
  const source = read('pnpm-lock.yaml')
  const lock = parse(source)
  const versions = publicVersions(lock.packages)
  const inventory = dependencyGraph(lock)
  const { direct, closure } = inventory
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  check(/^[0-9a-f]{40}$/.test(sha), '缺少候选提交')
  const { evidence, external, rebuild } = await verifyPackage(sha, source, lock.packages)
  const candidate = evidence.package
  if (checkUiOnly) {
    console.log(
      '已离线核对 UI 清单、压缩包、两端独立消费记录及 JS 和声明复建。未执行联网公告检查。',
    )
    return
  }
  const records = installed(lock.packages)
  const usage = {
    ...inventory.usage,
    'npm-inline': new Set(
      [...inventory.local.keys()].filter((id) => id.startsWith('@vector-lab/motion@')),
    ),
    'web-client': verifyBundle(json('apps/web/dist/client/.vite/license.json'), records),
    'web-ssr': verifyBundle(json('apps/web/dist/server/.vite/license.json'), records),
    'api-runtime': closure('apps/api', Object.keys(lock.importers['apps/api'].dependencies)),
    'npm-external': external,
  }
  const artifacts = {
    sha,
    context: process.env.CI ? 'ci' : 'local',
    lockSha256: digest(source),
    webSha256: treeHash('apps/web/dist'),
    apiSha256: treeHash('apps/api/dist'),
    npmSha512: candidate.sha512,
    npmResolutionSha256: evidence.resolutions.npm.sha256,
    pnpmResolutionSha256: evidence.resolutions.pnpm.sha256,
    uiRebuildSha256: resolutionDigest(rebuild),
  }
  await completeOptional(records, lock)
  verifyDependencySources(lock, records)
  const { components, dependencies } = workspaceInventory({ ...inventory, usage })
  for (const id of Object.keys(lock.packages).sort()) {
    const pkg = records.get(id)
    const use = usageFor(id, usage)
    if (use.includes('npm-external')) check(pkg.license === 'MIT', 'UI 外部组件使用了未评审许可证')
    components.push({
      type: 'library',
      'bom-ref': id,
      name: pkg.name,
      version: pkg.version,
      licenses: [{ expression: pkg.license }],
      properties: properties({
        usage: use.join(',') || 'workspace',
        direct: direct.has(id),
        installed: !!pkg.dir,
        installScriptBlocked: pkg.blocked,
        deprecated: !!lock.packages[id].deprecated,
      }),
    })
  }
  const risks = await audit(versions)
  const timestamp = new Date().toISOString()
  save(report, {
    timestamp,
    ...artifacts,
    rebuild,
    risks,
    deprecated: Object.keys(lock.packages).filter((id) => lock.packages[id].deprecated),
  })
  enforceRisks(risks)
  save(sbom, {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    version: 1,
    metadata: {
      timestamp,
      component: {
        type: 'application',
        'bom-ref': 'workspace',
        name: 'workspace',
        version: json('package.json').version,
      },
      properties: properties(artifacts),
    },
    components,
    dependencies,
  })
  save(combined, {
    ...evidence,
    supply: {
      rebuild,
      uiRebuildSha256: artifacts.uiRebuildSha256,
      npmResolutionSha256: artifacts.npmResolutionSha256,
      pnpmResolutionSha256: artifacts.pnpmResolutionSha256,
      checkedAt: Math.floor(Date.parse(timestamp) / 1000),
      lockSha256: artifacts.lockSha256,
      reportSha256: digest(readFileSync(report)),
      sbomSha256: digest(readFileSync(sbom)),
    },
  })
  console.log(
    '已核对公开依赖',
    records.size,
    '项，待跟进公告',
    risks.length,
    '项。内部报告保存在 reports/，禁止直接发布。',
  )
}

if (import.meta.main)
  main().catch((error) => {
    console.error(
      error instanceof SupplyError
        ? error.message
        : '供应链检查未完成，请检查冻结安装、构建、包证据及 npm 官方服务。',
    )
    process.exitCode = 1
  })
