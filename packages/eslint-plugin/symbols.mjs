// Resolve lexical bindings, never just the spelling of the identifier being called.
// The graph checker is responsible for paths and re-exports across files.
const transparent = new Set([
  'ChainExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSTypeAssertion',
  'TSNonNullExpression',
  'TSInstantiationExpression',
  'ParenthesizedExpression',
])

export function unwrap(node) {
  while (transparent.has(node?.type)) node = node.expression
  return node
}

export function localAlias(node) {
  const parent = node.parent
  return (
    parent.type === 'VariableDeclarator' &&
    parent.init === node &&
    parent.parent.kind === 'const' &&
    parent.parent.parent.type !== 'ExportNamedDeclaration'
  )
}

export function forwardedMethod(node) {
  const parent = node.parent
  if (localAlias(node) || (parent.type === 'CallExpression' && parent.callee === node)) return false
  // .bind/.call/.apply 的接收者由调用检查统一判定。
  return !(
    parent.type === 'MemberExpression' &&
    parent.object === node &&
    ['bind', 'call', 'apply'].includes(parent.property.name) &&
    parent.parent.type === 'CallExpression' &&
    parent.parent.callee === parent
  )
}

export function symbols(sourceCode) {
  const references = new WeakMap()
  for (const scope of sourceCode.scopeManager.scopes) {
    for (const ref of scope.references) references.set(ref.identifier, ref)
  }
  const cache = new WeakMap()
  function resolve(node) {
    node = unwrap(node)
    if (!node) return { parts: [] }
    if (cache.has(node)) return cache.get(node)
    // Circular assignments and other expressions with no provable origin are opaque.
    const unknown = { node, parts: [] }
    cache.set(node, unknown)
    const result = trace(node) ?? unknown
    cache.set(node, result)
    return result
  }
  function literal(node) {
    const target = resolve(node)
    if (target.parts.length) return
    const value = target.node
    if (value?.type === 'Literal') return value.value
    if (value?.type === 'TemplateLiteral' && !value.expressions.length)
      return value.quasis[0].value.cooked
  }
  function key(node) {
    const name = node.key ?? node.property
    return node.computed ? literal(name) : (name.name ?? name.value)
  }
  function declaration(node) {
    const defs = references.get(node)?.resolved?.defs
    return defs?.length === 1 ? defs[0].node : undefined
  }
  // 仅识别当前文件内独立声明的方法。无法溯源的类型、继承和外部实例仍须检查。
  function localMethod({ node, parts, source, global, changed }) {
    if (!node || global || source || changed) return false
    const name = parts.at(-1)
    if (node.type === 'NewExpression' && parts.length === 3 && parts[1] === 'new') {
      const cls = declaration(node.callee)
      return (
        cls?.type === 'ClassDeclaration' &&
        !cls.superClass &&
        !cls.implements?.length &&
        cls.body.body.some((m) => m.type === 'MethodDefinition' && !m.static && key(m) === name)
      )
    }
    if (parts.length !== 2) return false
    let type = node.typeAnnotation?.typeAnnotation
    if (type?.type === 'TSTypeReference') {
      const ref = declaration(type.typeName)
      if (ref?.type === 'TSTypeAliasDeclaration') type = ref.typeAnnotation
      if (ref?.type === 'TSInterfaceDeclaration' && !ref.extends.length) type = ref.body
    }
    const methods =
      type?.type === 'TSTypeLiteral'
        ? type.members
        : type?.type === 'TSInterfaceBody'
          ? type.body
          : []
    return methods.some((m) => m.type === 'TSMethodSignature' && key(m) === name)
  }
  function binding(node) {
    const variable = references.get(node)?.resolved
    const def = variable?.defs[0]
    if (!def) return { node, global: true, parts: [node.name] }
    const declaration = def.node
    if (def.type === 'Parameter' && def.name.parent.type === 'AssignmentPattern') {
      const fallback = resolve(def.name.parent.right)
      if (fallback.global || fallback.source) return fallback
    }
    if (def.type === 'ImportBinding') {
      if (declaration.type === 'TSImportEqualsDeclaration') {
        return {
          node: declaration,
          source: declaration.moduleReference.expression?.value,
          parts: [],
        }
      }
      const name =
        declaration.type === 'ImportDefaultSpecifier'
          ? 'default'
          : (declaration.imported?.name ?? declaration.imported?.value)
      return {
        node: declaration,
        source: declaration.parent.source.value,
        parts: name ? [name] : [],
      }
    }
    const path = []
    let pattern
    for (let part = def.name; part && part !== declaration; part = part.parent) {
      if (part.type === 'Property') path.unshift(key(part))
      if (part.type === 'ObjectPattern') pattern = part
    }
    // 解构形参没有 VariableDeclarator，仍保留其宿主及类型，避免把方法别名当成本地函数。
    if (def.type === 'Parameter' && pattern && path.length)
      return { node: pattern, parts: ['{}', ...path] }
    if (declaration.type === 'VariableDeclarator' && declaration.init) {
      const base = resolve(declaration.init)
      const changed = variable.references.some((r) => r.isWrite() && !r.init)
      return { ...base, changed: changed || base.changed, parts: [...base.parts, ...path] }
    }
    return { node: def.name, parts: path.length ? path : [node.name] }
  }
  function trace(node) {
    switch (node.type) {
      case 'Identifier':
        return binding(node)
      case 'ThisExpression':
        return { node, parts: ['this'] }
      case 'MetaProperty':
        return { node, parts: [node.meta.name, node.property.name] }
      case 'AwaitExpression':
        return resolve(node.argument)
      case 'MemberExpression': {
        const owner = resolve(node.object)
        const name = key(node)
        if (owner.node?.type === 'ObjectExpression' && !owner.parts.length) {
          const field = owner.node.properties.findLast(
            (p) => p.type === 'Property' && key(p) === name,
          )
          if (field) return resolve(field.value)
        }
        return { ...owner, parts: [...owner.parts, name] }
      }
      case 'ImportExpression':
        return { source: literal(node.source), node, parts: [] }
      case 'NewExpression': {
        const ctor = resolve(node.callee)
        return { node, parts: [...ctor.parts, 'new'] }
      }
      case 'CallExpression': {
        const fn = resolve(node.callee)
        if (fn.global && ['require', 'module.require'].includes(fn.parts.join('.')))
          return { source: literal(node.arguments[0]), node, parts: [] }
        if (fn.global && fn.parts.join('.') === 'Reflect.get') {
          const owner = resolve(node.arguments[0])
          return { ...owner, parts: [...owner.parts, literal(node.arguments[1])] }
        }
        return { ...fn, node, parts: [...fn.parts, '()'] }
      }
      case 'SequenceExpression':
        return resolve(node.expressions.at(-1))
    }
  }
  // 只追踪直接传递的值，字段读取和函数调用不等同于交出原始对象。
  function containsValue(node, matches, seen = new Set()) {
    if (!node) return false
    const ref = resolve(node)
    if (matches(ref)) return true
    const target = ref.node
    if (!target || ref.parts.length || seen.has(target)) return false
    seen.add(target)
    const check = (child) => containsValue(child, matches, seen)
    switch (target.type) {
      case 'ObjectExpression':
        return target.properties.some((p) =>
          check(p.type === 'SpreadElement' ? p.argument : p.value),
        )
      case 'ArrayExpression':
        return target.elements.some(check)
      case 'SpreadElement':
        return check(target.argument)
      case 'ConditionalExpression':
        return check(target.consequent) || check(target.alternate)
      case 'LogicalExpression':
        return check(target.left) || check(target.right)
      default:
        return false
    }
  }

  function someReturn(node, matches) {
    if (!node) return false
    if (node.type === 'ReturnStatement') return matches(node.argument)
    if (/Function|Class/.test(node.type)) return false
    const visit = (child) => someReturn(child, matches)
    return (sourceCode.visitorKeys[node.type] ?? []).some((key) =>
      Array.isArray(node[key]) ? node[key].some(visit) : visit(node[key]),
    )
  }
  return {
    containsValue,
    someReturn,
    resolve,
    key,
    literal,
    localMethod,
    text: (node) => sourceCode.getText(node),
    callee(node) {
      const fn = resolve(node.callee)
      return ['bind', 'call', 'apply'].includes(fn.parts.at(-1))
        ? { ...fn, parts: fn.parts.slice(0, -1) }
        : fn
    },
    isRead: (node) => references.get(node)?.isRead(),
  }
}
