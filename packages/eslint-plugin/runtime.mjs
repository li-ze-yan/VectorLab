const globals = new Set(['window', 'globalThis', 'self', 'global'])
export function globalPath(source, parts) {
  if (source) return [source.replace('node:', ''), ...parts.filter((part) => part !== 'default')]
  let index = 0
  while (index < parts.length) {
    if (globals.has(parts[index])) index++
    else if (parts[index] === 'document' && parts[index + 1] === 'defaultView') index += 2
    else break
  }
  return parts.slice(index)
}

export function runtimeChecks({ owner, role, server }, { resolve }, report) {
  return function reference(node, ref) {
    const { source, parts } = ref
    if (
      (owner || (server && role !== 'api-config')) &&
      ref.node?.type === 'MetaProperty' &&
      parts[0] === 'import' &&
      parts[1] === 'meta' &&
      parts.length >= 3 &&
      (parts[2] === 'env' || parts[2] == null)
    )
      report(node, 'environment')
    if (ref.global || ['node:process', 'process', 'node:console', 'console'].includes(source)) {
      const path = globalPath(source, parts)
      if (path[0] === 'process' && path[1] === 'getBuiltinModule') report(node, 'loader')
      if (
        path.length === 1 ||
        (node.type === 'Identifier' && path.length > 1 && !path.includes('()'))
      ) {
        if (path[0] == null) report(node, 'dynamic')
        if (
          ['fetch', 'XMLHttpRequest'].includes(path[0]) &&
          role !== 'transport' &&
          owner !== 'http'
        ) {
          const asset =
            role === 'graphics-3d' &&
            node.parent.type === 'CallExpression' &&
            node.parent.callee === node &&
            /\.glb\?url(?:&no-inline)?$/.test(resolve(node.parent.arguments[0]).source)
          if (!asset) report(node, 'fetch')
        }
        if (['localStorage', 'sessionStorage'].includes(path[0]) && owner !== 'storage')
          report(node, 'storage')
        if (server && path[0] === 'console') report(node, 'logging')
      }
      if (
        (path.length === 2 || (node.type === 'Identifier' && path.length > 2)) &&
        path[0] === 'process' &&
        (path[1] === 'env' || path[1] == null) &&
        role !== 'api-config' &&
        role !== 'transport'
      )
        report(node, 'environment')
    }
  }
}
