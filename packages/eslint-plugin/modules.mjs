import {
  restrictedFunction,
  forbiddenImport,
  forbiddenSymbol,
  restrictedSource,
  apiClient,
  store,
} from './policy.mjs'
import { localAlias, unwrap } from './symbols.mjs'
import { globalPath } from './runtime.mjs'
const loaders = new Set(['require', 'module.require', 'require.resolve', 'import.meta.resolve'])
export function isLoader(name) {
  return loaders.has(name)
}

export function moduleChecks({ file, role, owner, tooling }, table, report) {
  const { resolve, literal } = table
  function checkLocalBinding(node, name) {
    if (tooling || owner || !restrictedSource(name)) return
    let value = node
    while (value.parent.type === 'AwaitExpression' || unwrap(value.parent) === value)
      value = value.parent
    const parent = value.parent
    if (parent.type === 'MemberExpression' && parent.object === value) return
    if (!localAlias(value)) report(node, 'reexport')
  }
  function checkSource(node, name) {
    const error = forbiddenImport(name, { role, file, owner })
    if (error) report(node, error)
    return error
  }
  function checkImport(node) {
    const name = node.source?.value
    if (!node.source) {
      for (const spec of node.specifiers) {
        if (restrictedSource(resolve(spec.local).source)) report(spec, 'reexport')
      }
      return
    }
    if (checkSource(node, name) || tooling || owner) return
    if (node.type !== 'ImportDeclaration') {
      if (restrictedSource(name)) report(node, 'reexport')
      return
    }
    for (const spec of node.specifiers) {
      if (
        node.importKind === 'type' ||
        spec.importKind === 'type' ||
        spec.type === 'ImportNamespaceSpecifier'
      )
        continue
      const symbol = spec.imported?.name ?? spec.imported?.value ?? 'default'
      report(spec, forbiddenSymbol(name, symbol, role))
    }
  }

  function reference(node, ref) {
    const { source, parts } = ref
    // 依赖图只解析明确的加载表达式。禁止先交出加载器再由别名或回调加载未声明依赖。
    if (ref.global || ref.node?.type === 'MetaProperty') {
      const loader = (ref.global ? globalPath(undefined, parts) : parts).join('.')
      const parent = node.parent
      if (isLoader(loader)) {
        const access =
          loader === 'require' &&
          parent.type === 'MemberExpression' &&
          parent.object === node &&
          table.key(parent) === 'resolve'
        const direct =
          parent.type === 'CallExpression' && parent.callee === node && table.text(node) === loader
        if (!access && !direct) report(node, 'dynamic')
      }
    }
    if (tooling) return
    const name = parts.at(-1)
    if (
      source === apiClient &&
      role === 'endpoint' &&
      name === 'ApiClient' &&
      node.parent.type === 'TSTypeReference'
    )
      return
    if (source && !owner && restrictedSource(source)) {
      if (parts.length === 1) report(node, forbiddenSymbol(source, name, role))
      if (
        source === store &&
        parts.length === 2 &&
        parts[0] === 'createScopedStore' &&
        name === '()'
      )
        checkLocalBinding(node, store)
      const parent = node.parent
      if (!parts.length && parent.type === 'MemberExpression' && table.key(parent) == null)
        report(parent, 'dynamic')
      // 未知成员不能证明属于可公开的接口。
      if (
        (parts.length === 1 && name == null) ||
        (source === store && parts.length === 3 && name == null)
      )
        report(node, 'dynamic')
      if (
        source === '@vector-lab/logger' &&
        name === 'consoleSink' &&
        parent.type === 'CallExpression' &&
        parent.arguments[1] === node
      ) {
        const factory = resolve(parent.callee)
        if (factory.source === source && factory.parts.join('.') === 'createLogger') return
      }
      const scopeMethod =
        source === store &&
        parts[0] === 'createScopedStore' &&
        parts[1] === '()' &&
        parts.length === 3 &&
        ['change', 'useSelector'].includes(name)
      if (
        !parts.length ||
        scopeMethod ||
        (parts.length === 1 && restrictedFunction(source, name))
      ) {
        const access = !parts.length && parent.type === 'MemberExpression' && parent.object === node
        const direct = parts.length && parent.type === 'CallExpression' && parent.callee === node
        if (!localAlias(node) && !access && !direct && !node.type.startsWith('TS'))
          report(node, 'reexport')
      }
    }
  }
  function call(node, fn) {
    const { parts } = fn
    if (fn.source === store && parts.at(-1) === 'createScopedStore') checkLocalBinding(node, store)
    if (fn.global && ['require', 'module.require'].includes(parts.join('.'))) {
      const specifier = literal(node.arguments[0])
      checkSource(node, specifier)
      checkLocalBinding(node, specifier)
    }
  }
  const visitors = {
    ImportDeclaration: checkImport,
    ExportNamedDeclaration: checkImport,
    ExportAllDeclaration: checkImport,
    ImportExpression(node) {
      const specifier = literal(node.source)
      checkSource(node, specifier)
      checkLocalBinding(node, specifier)
    },
    TSImportType(node) {
      checkSource(node, literal(node.source ?? node.argument?.literal))
    },
    TSExternalModuleReference(node) {
      checkSource(node, literal(node.expression))
    },
  }
  return { visitors, reference, call }
}
