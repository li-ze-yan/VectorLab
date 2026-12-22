// Exercise only packed, installed ESM and declarations. The compiler is a
// verification tool. Resolution of application imports stays in the consumer.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import ts from 'typescript'
import { checkLayeredExports } from '@vector-lab/eslint-config'
import { packProjected } from './package-check.mjs'
import { rebuildUi } from './supply.mjs'
import { consumerDependencies, projectUiManifest, registry } from './package-consumer.mjs'

const read = (file) => readFileSync(file, 'utf8')
const json = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2))
function inside(base, path) {
  return path === base || path.startsWith(base + sep)
}
export function isolated(action) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'vl-consume-')))
  try {
    assert(!inside(realpathSync(process.cwd()), root), '消费目录必须位于工作区之外')
    return action(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
function run(command, args, cwd, label) {
  const { PATH, HOME, TMPDIR, SystemRoot } = process.env
  try {
    return execFileSync(command, args, {
      cwd,
      encoding: 'utf8',
      timeout: 90000,
      env: {
        PATH,
        HOME,
        TMPDIR,
        SystemRoot,
        CI: 'true',
        npm_config_userconfig: join(cwd, '.npmrc'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    // Never print a subprocess command, an absolute path or a private manifest.
    throw new Error(label + '失败，退出状态 ' + (error.status ?? '未知'))
  }
}

export function privateArchive(root, manifest, files) {
  assert.equal(manifest.private, true)
  assert.equal(manifest.type, 'module')
  const stage = join(root, 'package')
  mkdirSync(stage)
  if (typeof files === 'string') cpSync(files, join(stage, 'dist'), { recursive: true })
  else
    for (const [path, content] of Object.entries(files)) {
      assert(inside(join(stage, 'dist'), resolve(stage, path)))
      mkdirSync(dirname(join(stage, path)), { recursive: true })
      writeFileSync(join(stage, path), content)
    }
  json(join(stage, 'package.json'), manifest)
  const info = JSON.parse(
    run(
      'npm',
      ['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', root],
      stage,
      '私包打包',
    ),
  )
  return join(root, info[0].filename)
}

function install(archive, name, hosts, offline) {
  const cwd = join(dirname(archive), 'consumer')
  mkdirSync(cwd)
  copyFileSync(archive, join(cwd, 'artifact.tgz'))
  const dependencies = { ...hosts, [name]: 'file:artifact.tgz' }
  json(join(cwd, 'package.json'), {
    name: 'isolated-consumer',
    version: '1.0.0',
    type: 'module',
    private: true,
    dependencies,
  })
  writeFileSync(join(cwd, '.npmrc'), 'registry=' + registry + '\nignore-scripts=true\n')
  run(
    'npm',
    [
      'install',
      '--ignore-scripts',
      '--no-fund',
      '--no-audit',
      '--strict-peer-deps',
      ...(offline ? ['--offline'] : []),
    ],
    cwd,
    '独立安装',
  )
  const packageDir = join(cwd, 'node_modules', name)
  assert.equal(realpathSync(packageDir), packageDir, '禁止安装源码链接')
  const manifest = JSON.parse(read(join(packageDir, 'package.json')))
  assert.equal(manifest.name, name)
  const entries = Object.entries(manifest.exports)
  assert(entries.length, '缺少公开入口')
  return {
    cwd,
    entries: entries.map(([subpath, entry]) => {
      assert.match(subpath, /^\.(?:\/[\w-]+)*$/)
      assert.match(entry.types, /^\.\/dist\/[\w./-]+\.d\.(?:ts|mts)$/)
      assert.match(entry.import, /^\.\/dist\/[\w./-]+\.(?:js|mjs)$/)
      for (const path of [entry.types, entry.import]) {
        const file = join(packageDir, path)
        assert(
          inside(join(packageDir, 'dist'), file) &&
            existsSync(file) &&
            lstatSync(file).isFile() &&
            realpathSync(file) === file,
          '成品入口缺件或越界',
        )
      }
      return name + subpath.slice(1)
    }),
  }
}

function inspectTypes(cwd, mode, entries) {
  const settings = {
    strict: true,
    skipLibCheck: false,
    noEmit: true,
    target: 'ES2022',
    types: [],
    module: mode === 'NodeNext' ? 'NodeNext' : 'ESNext',
    moduleResolution: mode,
    lib: ['ES2022', 'DOM', 'DOM.Iterable'],
    jsx: 'react-jsx',
  }
  const config = join(cwd, 'tsconfig.' + mode + '.json')
  json(config, { compilerOptions: settings, files: ['check.tsx'] })
  const { options, fileNames, errors } = ts.parseJsonConfigFileContent(
    JSON.parse(read(config)),
    ts.sys,
    cwd,
  )
  assert.equal(errors.length, 0, '独立类型配置无效')
  assert.equal(options.strict, true)
  assert.equal(options.skipLibCheck, false)
  const host = ts.createCompilerHost(options)
  const lib = dirname(ts.getDefaultLibFilePath(options))
  const allow = (file) => inside(cwd, resolve(file)) || inside(lib, resolve(file))
  for (const method of ['fileExists', 'directoryExists', 'readFile']) {
    const original = host[method]
    host[method] = (file) =>
      allow(file) ? original(file) : method === 'readFile' ? undefined : false
  }
  const program = ts.createProgram(fileNames, options, host)
  const diagnostics = ts.getPreEmitDiagnostics(program)
  if (diagnostics.length)
    return { mode, errors: [...new Set(diagnostics.map((d) => 'TS' + d.code))] }
  for (const source of program.getSourceFiles()) {
    assert(allow(realpathSync(source.fileName)), '类型解析越出消费目录')
  }
  const checker = program.getTypeChecker()
  const entry = program.getSourceFile(fileNames[0])
  const values = entries.map((_, index) => {
    const symbol = checker.getSymbolAtLocation(entry.statements[index].moduleSpecifier)
    assert(symbol, '缺少公开模块声明')
    return checker
      .getExportsOfModule(symbol)
      .filter((field) => {
        if (
          field.declarations?.some(
            (d) => ts.isExportSpecifier(d) && (d.isTypeOnly || d.parent.parent.isTypeOnly),
          )
        )
          return false
        const target = field.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(field) : field
        return Boolean(target.flags & ts.SymbolFlags.Value)
      })
      .map((field) => field.name)
      .sort()
  })
  return { mode, errors: [], values }
}

// The probe supplies executable examples and type assertions, including calls
// that must remain invalid. Always exercise every listed export in both modes.
export function consumeArchive(
  archive,
  { name, hosts = {}, offline = true, types, runtime, diagnose = false },
) {
  const { cwd, entries } = install(archive, name, hosts, offline)
  const imports = entries
    .map((path, i) => 'import * as entry' + i + ' from ' + JSON.stringify(path))
    .join('\n')
  writeFileSync(join(cwd, 'check.tsx'), imports + '\n' + types)
  const results = ['NodeNext', 'Bundler'].map((mode) => inspectTypes(cwd, mode, entries))
  const errors = results
    .filter((item) => item.errors.length)
    .map(({ mode, errors }) => mode + ' ' + errors.join(','))
  if (errors.length && !diagnose) throw new Error('声明检查失败 ' + errors.join(' / '))
  if (!errors.length) {
    assert.deepEqual(results[0].values, results[1].values, '两种模式解析出的值导出不一致')
    entries.forEach((entry, i) => checkLayeredExports(entry, results[0].values[i]))
    const checks = entries
      .map(
        (_, i) =>
          'assert.deepEqual(Object.keys(entry' +
          i +
          ').sort(),' +
          JSON.stringify(results[0].values[i]) +
          ')',
      )
      .join('\n')
    writeFileSync(
      join(cwd, 'check.mjs'),
      [`import assert from 'node:assert/strict'`, imports, checks, runtime].join('\n'),
    )
    run(
      process.execPath,
      ['--no-global-search-paths', 'check.mjs'],
      cwd,
      'Node ESM 值导出或运行检查',
    )
  }
  return { entries, errors }
}

function checkUi(root, rebuild) {
  const { metadata, devDependencies } = projectUiManifest(read('packages/ui/package.json'))
  const { archive } = packProjected(root, metadata, rebuild)
  return consumeArchive(archive, {
    name: metadata.name,
    hosts: consumerDependencies(devDependencies),
    offline: process.argv.includes('--offline'),
    types: `
    import type { ButtonProps } from '@vector-lab/ui'
    const props: ButtonProps = { variant:'outline', busy:true }
    const example = <entry0.Button {...props}>验证</entry0.Button>
    const motion: () => boolean = entry0.usePrefersReducedMotion
    const kind:'spring'=entry0.spring.type
    const className:string=entry0.cn('p-1','p-2')
    // @ts-expect-error 变体不能变成任意字符串
    const invalid:ButtonProps = { variant:'missing' }
    // @ts-expect-error 合并结果不能退化为 any
    const wrong:number=entry0.cn('p-1')`,
    runtime: `
    import {createElement} from 'react'
    import {renderToString} from 'react-dom/server'
    assert.equal(entry0.cn('p-1','p-2'),'p-2')
    assert.equal(entry0.spring.type,'spring')
    assert.match(renderToString(createElement(entry0.Button,{busy:true},'验证')),/aria-busy="true"/)`,
  })
}

const internalChecks = {
  motion: {
    types:
      'const stiffness:390=entry0.spring.stiffness;const reduced:()=>boolean=entry1.usePrefersReducedMotion',
    runtime:
      'assert.equal(entry0.spring, entry2.spring);assert.equal(entry0.gestureFeedback(true,true).transition.duration,0)',
  },
  hooks: {
    types: 'const visible:()=>boolean=entry0.usePageVisibility',
    runtime: "assert.equal(typeof entry0.useViewport,'function')",
  },
  router: {
    types: 'const abort:AbortSignal=entry0.createNavigation().begin().signal',
    runtime:
      'const controller=entry0.createNavigation();const task=controller.begin();controller.dispose();assert(task.signal.aborted)',
  },
  konva: {
    types: 'const load:typeof entry0.loadCanvas=entry0.loadCanvas',
    runtime: "assert.equal(typeof entry0.loadCanvas,'function')",
  },
  three: {
    types: 'const load:typeof entry0.loadModel=entry0.loadModel',
    runtime: "assert.equal(typeof entry0.loadModel,'function')",
  },
  logger: {
    types: 'const write:entry0.LogSink=entry0.consoleSink',
    runtime:
      "const lines=[];entry0.createLogger({events:['e']},line=>lines.push(line))({event:'e',private:'fixture'});assert.deepEqual(JSON.parse(lines[0]),{event:'e'})",
  },
  'nest-http': {
    types: 'const fn:typeof entry0.installHttp=entry0.installHttp',
    runtime: "assert.equal(typeof entry0.installHttp,'function')",
  },
  'test-postgres': {
    types: "const options:entry0.ClusterOptions={bin:'fixture'}",
    runtime: "assert.equal(typeof entry0.temporaryPostgres,'function')",
  },
  http: {
    types: 'const bind: typeof entry0.createTransport=entry0.createTransport',
    runtime: "assert.equal(typeof entry0.createTransport,'function')",
  },
  storage: {
    types: "const value: string|null=entry0.memoryStorage().getItem('check')",
    runtime: "assert.equal(entry0.memoryStorage().getItem('key'),null)",
  },
  store: {
    types: 'const value:boolean=entry0.createScopedStore({initial:{grid:true}}).getState().grid',
    runtime:
      'const store=entry0.createScopedStore({initial:{grid:true}});assert.equal(store.getState().grid,true);store.destroy()',
  },
  query: {
    types: 'const client:entry0.ManagedQueryClient=entry0.createQueryClient()',
    runtime: 'const client=entry0.createQueryClient();entry0.disposeQueryClient(client)',
  },
  'api-client': {
    types: `
    type ResponseData = Awaited<ReturnType<typeof entry0.getReadiness>>
    declare const value:ResponseData
    const status:'ok'=value.status
    const version:string|undefined=value.version
    // @ts-expect-error 不能放宽状态
    const invalid:ResponseData['status']='other'
    // @ts-expect-error 版本不能变成任意类型
    const wrong:ResponseData['version']=false`,
    runtime: 'assert.equal(typeof entry0.getReadiness,"function")',
  },
}

function checkInternal(root, key) {
  const { scripts, devDependencies, ...manifest } = JSON.parse(
    read('packages/' + key + '/package.json'),
  )
  assert.ok(scripts.build && manifest.private)
  const hosts = {}
  for (const peer of Object.keys(manifest.peerDependencies ?? {})) {
    hosts[peer] = devDependencies[peer]
    if (devDependencies['@types/' + peer])
      hosts['@types/' + peer] = devDependencies['@types/' + peer]
  }
  if (key === 'nest-http')
    for (const type of ['@types/express', '@types/node']) hosts[type] = devDependencies[type]
  for (const dep of Object.keys(manifest.dependencies ?? {})) {
    if (!dep.startsWith('@vector-lab/')) continue
    const folder = 'packages/' + dep.slice(12)
    const {
      name,
      type,
      version,
      private: internal,
      exports: entries,
      dependencies,
      peerDependencies,
    } = JSON.parse(read(folder + '/package.json'))
    assert.equal(name, dep)
    assert.ok(!Object.keys(dependencies ?? {}).some((k) => k.startsWith('@vector-lab/')))
    const dir = join(root, dep.slice(12))
    mkdirSync(dir)
    const tar = privateArchive(
      dir,
      { name, type, version, private: internal, exports: entries, dependencies, peerDependencies },
      folder + '/dist',
    )
    hosts[dep] = 'file:' + tar
    manifest.dependencies[dep] = version
  }
  return consumeArchive(privateArchive(root, manifest, 'packages/' + key + '/dist'), {
    ...internalChecks[key],
    name: manifest.name,
    hosts,
    diagnose: true,
    offline: process.argv.includes('--offline'),
  })
}

if (import.meta.main) {
  const only = process.argv.find((a) => a.startsWith('--package='))?.slice(10)
  const targets = only ? [only] : ['ui', ...Object.keys(internalChecks)]
  for (const key of targets) {
    assert.ok(key === 'ui' || Object.hasOwn(internalChecks, key))
    const rebuild = key === 'ui' ? await rebuildUi() : undefined
    const { errors, entries } = isolated((root) =>
      key === 'ui' ? checkUi(root, rebuild) : checkInternal(root, key),
    )
    if (errors.length) {
      console.error(key, '当前成品不能切换导出', errors.join(' / '))
      process.exitCode = 1
    } else console.log('NodeNext、Bundler、Node ESM 检查通过', entries.join(', '))
  }
}
