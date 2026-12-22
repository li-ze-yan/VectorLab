import { roleFor, roles, workspacePath } from './roles.mjs'
import { serverRoles } from './policy.mjs'
import { symbols } from './symbols.mjs'
import { diagnostics, meta } from './diagnostics.mjs'
import { moduleChecks } from './modules.mjs'
import { runtimeChecks } from './runtime.mjs'
import { serverChecks } from './server.mjs'
import { stateChecks } from './state.mjs'
import { optionChecks } from './options.mjs'

export { roleFor, roles }
export { forbiddenImport, checkLayeredExports } from './policy.mjs'
export { isLoader } from './modules.mjs'

function create(context) {
  const file = workspacePath(context.filename, context.cwd)
  const role = context.options[0]?.role ?? roleFor(file)
  const owner = role === 'package' ? file.split('/')[1] : undefined
  const tooling = role === 'tool' || role === 'test'
  const server = serverRoles.has(role)
  const scope = { file, role, owner, tooling, server }
  const { report, Program } = diagnostics(context, file, role)
  const table = symbols(context.sourceCode)
  const modules = moduleChecks(scope, table, report)
  const runtime = tooling ? null : runtimeChecks(scope, table, report)
  const api = server ? serverChecks(role, table, report) : null
  const state = tooling || owner === 'store' ? null : stateChecks(table, report)
  const inputs = tooling || owner === 'query' ? null : optionChecks(table, role, report)

  function reference(node) {
    const ref = table.resolve(node)
    modules.reference(node, ref)
    runtime?.(node, ref)
    inputs?.reference(node, ref)
    state?.reference(node, ref)
    api?.reference(node, ref)
  }
  function call(node) {
    const fn = table.callee(node)
    modules.call(node, fn)
    if (fn.global && fn.parts.join('.') === 'Reflect.get') reference(node)
    inputs?.call(node, fn)
    api?.call(node, fn)
    state?.call(node, fn)
  }
  return {
    Program,
    ...modules.visitors,
    Identifier(node) {
      if (table.isRead(node)) reference(node)
    },
    MemberExpression: reference,
    NewExpression: call,
    CallExpression: call,
    ...inputs?.visitors,
  }
}
export default {
  meta: { name: '@vector-lab/eslint-plugin' },
  rules: { 'layered-access': { meta, create } },
}
