import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join, relative, sep } from 'node:path'
import { parse } from 'yaml'
import semver from 'semver'

export const registry = 'https://registry.npmjs.org/'
export const sha256 = (value) => createHash('sha256').update(value).digest('hex')
// 解析证据字段限 ASCII，与独立 Python 审核的 fingerprint 采用同样的键排序。
export const resolutionDigest = (value) =>
  sha256(
    JSON.stringify(value, (_key, item) =>
      item && typeof item === 'object' && !Array.isArray(item)
        ? Object.fromEntries(
            Object.keys(item)
              .sort()
              .map((name) => [name, item[name]]),
          )
        : item,
    ),
  )
const read = (file) => readFileSync(file, 'utf8')
const id = (pkg) => pkg.name + '@' + pkg.version
const candidate = '@vector-lab/ui'
const peers = ['react', 'react-dom', 'motion']
const types = ['@types/react', '@types/react-dom']

// 审核源清单的全部字段。离线复扫在 Python 端独立重算，不能信任打包阶段的结论。
export function projectUiManifest(source) {
  const pkg = JSON.parse(source)
  assert.deepEqual(parse(source), pkg) // YAML 解析器另检查重复键，包括嵌套字段。
  assert.ok(semver.valid(pkg.version) && semver.valid(pkg.version) === pkg.version)
  const metadata = {
    name: candidate,
    version: pkg.version,
    description: 'Accessible React primitives and Tailwind class utilities',
    license: 'UNLICENSED',
    type: 'module',
    sideEffects: false,
    files: ['dist', 'README.md', 'CHANGELOG.md'],
    exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } },
    types: './dist/index.d.ts',
    publishConfig: { access: 'public' },
    dependencies: { clsx: '2.1.1', 'tailwind-merge': '3.7.3' },
    peerDependencies: { motion: '^15.0.3', react: '^19.0.0', 'react-dom': '^19.0.0' },
  }
  const devDependencies = {
    '@testing-library/dom': '10.4.2',
    '@testing-library/react': '16.3.3',
    '@types/react': '19.3.4',
    '@types/react-dom': '19.3.0',
    jsdom: '31.3.0',
    motion: '15.0.3',
    react: '19.3.1',
    'react-dom': '19.3.1',
    vite: '8.4.5',
  }
  if (Object.hasOwn(pkg.devDependencies, '@vector-lab/typescript-config')) {
    Object.assign(devDependencies, {
      '@vector-lab/typescript-config': 'workspace:*',
      '@types/node': '24.19.5',
      vitest: '4.1.12',
    })
  }
  if (
    Object.hasOwn(devDependencies, '@vector-lab/typescript-config') &&
    Object.hasOwn(pkg.devDependencies, '@vector-lab/motion')
  )
    devDependencies['@vector-lab/motion'] = 'workspace:*'
  assert.deepEqual(pkg, {
    ...metadata,
    devDependencies,
    scripts: {
      build: 'vite build && tsc -p tsconfig.build.json',
      typecheck: 'tsc --noEmit',
      test: 'vitest run',
    },
  })
  assert.deepEqual(Object.keys(pkg.exports['.']), ['types', 'import'])
  return { metadata, devDependencies }
}

export function consumerDependencies(devDependencies) {
  return {
    [candidate]: 'file:artifact.tgz',
    ...Object.fromEntries([...peers, ...types].map((name) => [name, devDependencies[name]])),
  }
}

function sourceIntegrity(tool, lock, path, pkg, archive) {
  const ui = pkg.name === candidate
  if (tool === 'npm') {
    const entry = lock.packages[path.split(sep).join('/')]
    assert.equal(entry.version, pkg.version)
    const url = registry + pkg.name + '/-/' + basename(pkg.name) + '-' + pkg.version + '.tgz'
    assert.equal(entry.resolved, ui ? 'file:artifact.tgz' : url)
    return entry.integrity
  }
  const key = ui ? candidate + '@file:artifact.tgz' : id(pkg)
  const { resolution } = lock.packages[key]
  if (ui) {
    assert.equal(resolution.tarball, 'file:artifact.tgz')
    assert.equal(lock.packages[key].version, archive.version)
  } else assert.deepEqual(Object.keys(resolution), ['integrity'])
  return resolution.integrity
}

function resolveInstalled(root, from, name) {
  assert.match(name, /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/)
  const paths = createRequire(join(from, 'package.json')).resolve.paths(name)
  for (const path of paths) {
    if (!path.startsWith(root + sep)) break
    const target = join(path, name)
    if (!existsSync(join(target, 'package.json'))) continue
    const dir = realpathSync(target)
    assert.ok(dir.startsWith(join(root, 'node_modules') + sep))
    return dir
  }
}

// 每次从安装位置解析实际依赖边，核对各自的锁和完整性，再丢弃所有本机路径。
export function consumerResolution(tool, cwd, archive, packages, dependencies) {
  const root = realpathSync(cwd)
  const raw = read(join(root, tool === 'npm' ? 'package-lock.json' : 'pnpm-lock.yaml'))
  const lock = parse(raw)
  const declared =
    tool === 'npm'
      ? lock.packages[''].dependencies
      : Object.fromEntries(
          Object.entries(lock.importers['.'].dependencies).map(([name, entry]) => [
            name,
            entry.specifier,
          ]),
        )
  assert.deepEqual(declared, dependencies)
  const records = new Map()
  const visit = (from, name, range, optional = false) => {
    const dir = resolveInstalled(root, from, name)
    if (!dir && optional) return
    assert.ok(dir, '消费端缺少声明依赖')
    const pkg = JSON.parse(read(join(dir, 'package.json')))
    assert.equal(pkg.name, name)
    if (name === candidate) assert.deepEqual(pkg, archive.metadata)
    else assert.ok(semver.satisfies(pkg.version, range))
    if (records.has(dir)) return id(pkg)
    const integrity = sourceIntegrity(tool, lock, relative(root, dir), pkg, archive)
    const entry = {
      id: id(pkg),
      integrity,
      source: name === candidate ? 'archive' : 'npm',
      role: name === candidate ? 'candidate' : peers.includes(name) ? 'host' : 'external',
      dependsOn: [],
    }
    records.set(dir, entry)
    if (name !== candidate) {
      assert.ok(
        integrity && packages[entry.id]?.resolution.integrity === integrity,
        '消费端出现未审核增量',
      )
      assert.equal(pkg.license, 'MIT')
      for (const hook of ['preinstall', 'install', 'postinstall']) assert.ok(!pkg.scripts?.[hook])
      assert.ok(!pkg.gypfile && !existsSync(join(dir, 'binding.gyp')))
    } else {
      for (const { path, sha256: expected } of archive.files) {
        assert.equal(sha256(readFileSync(join(dir, path.slice('package/'.length)))), expected)
      }
    }
    const refs = { ...pkg.peerDependencies, ...pkg.dependencies, ...pkg.optionalDependencies }
    for (const [dep, spec] of Object.entries(refs)) {
      const optional = !!(
        pkg.peerDependenciesMeta?.[dep]?.optional || pkg.optionalDependencies?.[dep]
      )
      const ref = visit(dir, dep, spec, optional)
      if (ref) entry.dependsOn.push(ref)
    }
    entry.dependsOn.sort()
    if (tool === 'npm') {
      const locked = lock.packages[relative(root, dir).split(sep).join('/')]
      for (const key of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
        assert.deepEqual(locked[key] ?? {}, pkg[key] ?? {})
      }
    } else {
      const key = name === candidate ? candidate + '@file:artifact.tgz' : id(pkg)
      const snapshots = Object.entries(lock.snapshots).filter(([ref]) => ref.split('(')[0] === key)
      assert.equal(snapshots.length, 1)
      const snapshot = snapshots[0][1]
      const locked = Object.entries({ ...snapshot.dependencies, ...snapshot.optionalDependencies })
        .map(([dep, value]) => dep + '@' + value.split('(')[0])
        .sort()
      assert.deepEqual(locked, entry.dependsOn)
    }
    return entry.id
  }
  const roots = Object.entries(dependencies)
    .map(([name, range]) => visit(root, name, range))
    .sort()
  const components = [...records.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'))
  assert.equal(components.length, Object.keys(lock.packages).length - Number(tool === 'npm'))
  const verification = new Set(
    roots.filter((ref) => types.some((name) => ref.startsWith(name + '@'))),
  )
  for (const entry of verification) {
    const component = components.find((item) => item.id === entry)
    if (component.role === 'external') component.role = 'verification'
    for (const ref of component.dependsOn) verification.add(ref)
  }
  const result = { tool, archiveSha512: archive.sha512, lockSha256: sha256(raw), roots, components }
  return { ...result, sha256: resolutionDigest(result) }
}

export function verifyResolutions(resolutions, archive, packages, devDependencies) {
  assert.deepEqual(Object.keys(resolutions).sort(), ['npm', 'pnpm'])
  const roots = Object.entries(consumerDependencies(devDependencies))
    .map(([name, version]) => (name === candidate ? id(archive) : name + '@' + version))
    .sort()
  const external = new Set()
  for (const tool of ['npm', 'pnpm']) {
    const { sha256: expected, ...result } = resolutions[tool]
    assert.equal(expected, resolutionDigest(result))
    assert.equal(result.tool, tool)
    assert.equal(result.archiveSha512, archive.sha512)
    assert.match(result.lockSha256, /^[0-9a-f]{64}$/)
    assert.deepEqual(result.roots, roots)
    const entries = new Map(result.components.map((item) => [item.id, item]))
    assert.equal(entries.size, result.components.length)
    const reached = new Set(roots)
    const verification = new Set(
      roots.filter((ref) => types.some((name) => ref.startsWith(name + '@'))),
    )
    for (const ref of verification)
      for (const dep of entries.get(ref).dependsOn) verification.add(dep)
    for (const ref of reached) {
      const entry = entries.get(ref)
      assert.ok(entry, '消费端组件缺失')
      const name = ref.slice(0, ref.lastIndexOf('@'))
      assert.equal(entry.source, ref === id(archive) ? 'archive' : 'npm')
      assert.equal(
        entry.role,
        ref === id(archive)
          ? 'candidate'
          : peers.includes(name)
            ? 'host'
            : verification.has(ref)
              ? 'verification'
              : 'external',
      )
      if (ref === id(archive)) {
        const required = { ...archive.metadata.dependencies, ...archive.metadata.peerDependencies }
        assert.deepEqual(
          entry.dependsOn,
          Object.entries(required)
            .map(([dep, range]) => {
              const value = [...entries.keys()].find(
                (key) =>
                  key.startsWith(dep + '@') && semver.satisfies(key.slice(dep.length + 1), range),
              )
              assert.ok(value)
              return value
            })
            .sort(),
        )
      }
      const wanted =
        ref === id(archive)
          ? 'sha512-' + Buffer.from(archive.sha512, 'hex').toString('base64')
          : packages[ref]?.resolution.integrity
      assert.ok(wanted && entry.integrity === wanted, '消费端依赖未审核或完整性不符')
      if (entry.role === 'external' || entry.role === 'host') external.add(ref)
      for (const dep of entry.dependsOn) reached.add(dep)
    }
    assert.equal(reached.size, entries.size)
  }
  return external
}
