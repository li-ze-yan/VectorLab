import { createHash } from 'node:crypto'
import { existsSync, globSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { posix, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { exceptions, isLoader, roleFor } from '@vector-lab/eslint-config'
import ts from 'typescript'
import { fields, readWorkspace, validateEntry, workspaceGraph } from './workspace.mjs'

const read = (path) => readFileSync(path, 'utf8')
const digest = (text) => createHash('sha256').update(text).digest('hex')
const rootOf = (file) => file.match(/^(?:apps|packages)\/[^/]+/)?.[0] ?? '.'
const source = /\.[cm]?[jt]sx?$/
const temporaryUi = 'packages/ui'
const register = (file, line) => file + ':' + line
function refuse(file, message) {
  throw new Error(file + ' · ' + message)
}

export function reviewExceptions(rows) {
  if (!Array.isArray(rows) || rows.length !== 0)
    throw new Error('分层迁移已经完成，禁止添加或复用调用例外')
}

export function scanCss(file, body) {
  const normalized = body.replace(/\/\*[\s\S]*?\*\//g, '').trim()
  const directives = normalized.match(/@(?:import|source|reference|config|plugin)\b[^;]*;/gi) ?? []
  if (
    file !== 'apps/web/src/styles.css' ||
    JSON.stringify(directives) !==
      JSON.stringify([
        "@import 'tailwindcss' source(none);",
        "@source './';",
        "@source '../../../packages/ui/dist';",
      ]) ||
    /@(source|import|reference|config|plugin)\b/i.test(
      normalized.replace(/@(?:import|source)\b[^;]*;/g, ''),
    )
  )
    refuse(file, '只允许已登记的 Tailwind 基础层扫描 UI 成品')
}
function dependencyName(name) {
  return name
    .split('/')
    .slice(0, name.startsWith('@') ? 2 : 1)
    .join('/')
}
function locate(file, specifier) {
  const raw = specifier.split('?')[0]
  const path = posix.join(posix.dirname(file), raw)
  if (path.startsWith('../') || posix.isAbsolute(raw) || raw.includes('\\'))
    refuse(file, '禁止路径越界')
  const candidates = [
    path,
    path.replace(/\.js$/, '.ts'),
    path.replace(/\.js$/, '.tsx'),
    path.replace(/\.mjs$/, '.mts'),
    ...['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'].flatMap((ext) => [
      path + ext,
      path + '/index' + ext,
    ]),
  ]
  const target = candidates.find((p) => existsSync(p) && lstatSync(p).isFile())
  if (!target) {
    if (file === 'apps/api/src/database.ts' && raw === './generated/prisma/client.js') return path
    refuse(file, '相对导入指向缺失的入口')
  }
  if (relative(process.cwd(), realpathSync(target)).replaceAll('\\', '/') !== target)
    refuse(file, '禁止链接替代入口')
  return target
}
function dependency(unit, specifier, role, file, typeOnly = false) {
  const name = dependencyName(specifier)
  const local = name.startsWith('@vector-lab/')
  const declared = fields.filter((field) => Object.hasOwn(unit[field] ?? {}, name))
  const test = ['tool', 'test'].includes(role)
  if (
    typeOnly &&
    !local &&
    unit.devDependencies?.['@types/' + name.replace(/^@/, '').replace('/', '__')]
  )
    return
  if (
    !declared.length ||
    (!test &&
      declared.every((field) => field === 'devDependencies') &&
      !(file.startsWith('packages/ui/src/') && name === '@vector-lab/motion') &&
      !(file === 'apps/web/src/query-debug.tsx' && name === '@tanstack/query-devtools'))
  )
    refuse(file, '未声明当前用途的依赖 ' + name)
  if (local && specifier !== name) {
    if (
      specifier === '@vector-lab/store/debug' &&
      (file === 'apps/web/src/modules/grid/debug.ts' || role === 'test')
    )
      return
    if (
      specifier === '@vector-lab/query/debug' &&
      (file === 'apps/web/src/query-debug.tsx' || role === 'test')
    )
      return
    if (
      name === '@vector-lab/typescript-config' &&
      specifier === name + '/base.json' &&
      file.endsWith('.json')
    )
      return
    if (
      name === '@vector-lab/motion' &&
      ['/react', '/presets'].includes(specifier.slice(name.length))
    )
      return
    refuse(file, '工作区不得深引，请使用登记的公开入口')
  }
}

function checkImport(file, role, specifier, line, manifests, typeOnly = false) {
  const location = register(file, line)
  if (typeof specifier !== 'string') refuse(location, '无法静态解析依赖目标')
  if (
    file === 'apps/web/serve.mjs' &&
    ['./dist/server/server.js', './.tanstack/lab-dist/server/server.js'].includes(specifier)
  )
    return
  if (isBuiltin(specifier)) return
  const root = rootOf(file)
  if (['.', '..'].includes(specifier)) refuse(location, '禁止模糊目录入口')
  if (!specifier.startsWith('.')) {
    if (
      !/^(?:@[\w.-]+\/)?[\w.-]+(?:\/[\w.-]+)*$/.test(specifier) ||
      specifier.split('/').includes('..')
    )
      refuse(location, '禁止未登记的别名和动态目标')
    dependency(manifests[root], specifier, role, file, typeOnly)
    if (specifier.startsWith('@vector-lab/')) {
      const pkg = manifests['packages/' + dependencyName(specifier).slice(12)]
      const key = '.' + specifier.slice(dependencyName(specifier).length)
      if (
        !pkg ||
        !(typeof pkg.exports === 'string' ? key === '.' : Object.hasOwn(pkg.exports ?? {}, key))
      )
        refuse(location, '没有匹配的工作区导出')
    }
    return
  }
  const target = locate(file, specifier)
  if (rootOf(target) !== root) {
    refuse(location, '跨包引用只能通过已声明的公开入口')
  }
  if (
    /(?:^|\/)(?:dist|node_modules|coverage|\.[^/]+)\//.test(target) ||
    target === 'apps/web/src/routeTree.gen.ts' ||
    (source.test(target) && (!roleFor(target) || target.endsWith('.min.js'))) ||
    (!['test', 'tool'].includes(role) && ['tool', 'test'].includes(roleFor(target)))
  )
    refuse(location, '禁止借用工具、测试或成品目录')
}

function typeDependency(file, name, manifests) {
  const pkg = manifests[rootOf(file)]
  dependency(pkg, name.includes('/') ? name : '@types/' + name, 'tool', file)
}

function jsxRuntime(file, role, name, manifests) {
  checkImport(file, role, name + '/jsx-runtime', 1, manifests)
}

export function scanSource(file, body, manifests) {
  const role = roleFor(file)
  if (!role || file.endsWith('.min.js') || /^(apps|packages)\/.*\/\.[^/]+\//.test(file))
    refuse(file, '脚本没有受审角色')
  const tree = ts.createSourceFile(file, body, ts.ScriptTarget.Latest, true)
  if (tree.parseDiagnostics.length) refuse(file, '无法解析受管脚本')
  function visit(node) {
    const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1
    let ref
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) ref = node.moduleSpecifier
    else if (ts.isExternalModuleReference(node)) ref = node.expression
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      ref = node.argument.literal
    else if (ts.isCallExpression(node)) {
      let callee = node.expression
      while (ts.isParenthesizedExpression(callee)) callee = callee.expression
      if (callee.kind === ts.SyntaxKind.ImportKeyword || isLoader(callee.getText(tree))) {
        ref = node.arguments[0]
        if (!ref) refuse(file, '加载目标缺失')
      }
    }
    if (ref)
      checkImport(
        file,
        role,
        ts.isStringLiteralLike(ref) ? ref.text : undefined,
        line,
        manifests,
        node.importClause?.isTypeOnly || node.isTypeOnly || ts.isImportTypeNode(node),
      )
    const vite = /(?:^|\/)vite(?:st)?\.config\.[cm]?[jt]s$/.test(file)
    if (
      vite &&
      (ts.isSpreadAssignment(node) || (node.name && ts.isComputedPropertyName(node.name)))
    )
      refuse(file, '构建配置不得通过动态属性或展开引入别名')
    if (vite && node.name?.text === 'alias') {
      if (
        !ts.isPropertyAssignment(node) ||
        file !== 'apps/web/vite.config.ts' ||
        digest(node.initializer.getText(tree).replaceAll('\r\n', '\n')) !==
          'b2d504392371d8c7b5abee6e87bdf628fc96409f7080654dde4008e4f5d63b88'
      )
        refuse(file, '未登记的构建别名')
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  for (const { fileName } of tree.referencedFiles) checkImport(file, role, fileName, 1, manifests)
  for (const { fileName } of tree.typeReferenceDirectives) typeDependency(file, fileName, manifests)
  const sources = tree.pragmas.get('jsximportsource')
  for (const pragma of [sources ?? []].flat())
    jsxRuntime(file, role, pragma.arguments.factory, manifests)
}

export function scanConfig(file, body, manifests) {
  const { config, error } = ts.parseConfigFileTextToJson(file, body)
  if (error) refuse(file, '无法解析 TypeScript 配置')
  const options = config.compilerOptions ?? {}
  if (
    ['baseUrl', 'paths', 'rootDirs', 'typeRoots', 'moduleSuffixes'].some((key) => key in options) ||
    config.references
  )
    refuse(file, '未登记的类型别名或跨项目引用')
  const owner = rootOf(file)
  for (const input of [...(config.files ?? []), ...(config.include ?? [])]) {
    const path = posix.join(posix.dirname(file), input)
    const first = path.split('/')[0]
    const crossesWorkspace =
      owner === '.' &&
      ['apps', 'packages', 'node_modules'].some((dir) => posix.matchesGlob(dir, first))
    if (
      posix.isAbsolute(input) ||
      /^[a-z]:/i.test(input) ||
      input.includes('\\') ||
      first === '..' ||
      first === '.' ||
      crossesWorkspace ||
      rootOf(path) !== owner ||
      path.split('/').includes('node_modules')
    )
      refuse(file, '编译输入不得越过当前工作区包')
  }
  if (options.jsxImportSource) jsxRuntime(file, 'package', options.jsxImportSource, manifests)
  const pkg = manifests[rootOf(file)]
  if (config.extends) {
    if (config.extends === './tsconfig.json') locate(file, config.extends)
    else if (config.extends === '@vector-lab/typescript-config/base.json')
      dependency(pkg, config.extends, 'tool', file)
    else refuse(file, '必须通过声明的配置包继承共享配置')
  }
  for (const name of options.types ?? []) typeDependency(file, name, manifests)
}

export function checkBoundaries() {
  const manifests = readWorkspace()
  const { units } = workspaceGraph(manifests)
  for (const unit of units.values()) validateEntry(unit)
  reviewExceptions(exceptions)
  const files = globSync(
    [
      '*',
      '.cz-config.cjs',
      '.changeset/*.cjs',
      'apps/**/*',
      'packages/**/*',
      'tooling/**/*',
      'e2e/**/*',
    ],
    {
      exclude: [
        '**/node_modules/**',
        '**/dist/**',
        '**/coverage/**',
        'apps/api/src/generated/prisma/**',
      ],
    },
  ).sort()
  if (!files.includes('apps/web/src/styles.css') || !manifests[temporaryUi])
    refuse('Web', '缺少 Tailwind 扫描入口或 UI')
  for (const file of files) {
    if (
      !source.test(file) &&
      !file.endsWith('.css') &&
      !/^(.*\/)?tsconfig[^/]*\.json$/.test(file) &&
      file !== 'packages/typescript-config/base.json'
    )
      continue
    if (!lstatSync(file).isFile()) refuse(file, '工作区文件不得重定向')
    const body = read(file)
    if (file.endsWith('.css')) scanCss(file, body)
    else if (file.endsWith('.json')) scanConfig(file, body, manifests)
    else scanSource(file, body, manifests)
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) checkBoundaries()
