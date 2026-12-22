function rawLogValue({ parts }) {
  const name = parts.at(-1)
  return (
    /^(?:req|request|err|error|exception)$/i.test(name) ||
    (/^(?:req|request)$/i.test(parts.at(-2)) &&
      ['headers', 'body', 'cookies', 'rawHeaders'].includes(name))
  )
}

export function serverChecks(role, { containsValue, localMethod }, report) {
  const pipeline = new Set()
  function reference(node, ref) {
    const name = ref.parts.at(-1)
    if (
      role !== 'database' &&
      /^(?:prisma|prismaClient)$/i.test(name) &&
      (node.type === 'MemberExpression' ||
        ref.global ||
        ref.node?.parent?.type === 'TSParameterProperty')
    )
      report(node, 'database')
  }
  function call(node, fn) {
    const { source, parts } = fn
    const name = parts.at(-1)
    if (
      /^useGlobal(?:Pipes|Guards|Interceptors|Filters)$/.test(name) &&
      (parts.length > 1 || fn.global) &&
      !localMethod(fn)
    )
      report(node, 'pipeline')
    if (source === '@vector-lab/nest-http' && parts.length === 1) {
      if (pipeline.has(name)) report(node, 'pipeline')
      pipeline.add(name)
    }
    if (parts.length > 1 && /^(log|warn|error|debug|info|fatal)$/.test(name)) {
      for (const arg of node.arguments) {
        if (containsValue(arg, rawLogValue)) report(node, 'logging')
      }
    }
    if (
      role !== 'database' &&
      parts.some((part) => /^(prisma|prismaClient|\$queryRaw|\$executeRaw)$/i.test(part))
    )
      report(node, 'database')
  }
  return { call, reference }
}
