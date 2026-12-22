import { forwardedMethod } from './symbols.mjs'
import { store } from './policy.mjs'

export function stateChecks(table, report) {
  // 比较绑定本身，避免把同名局部变量或返回某个字段的选择器判成整库订阅。
  function selectsWholeStore(selector) {
    if (!selector) return true
    const target = table.resolve(selector)
    let fn = target.node
    if (fn?.type === 'Identifier' && fn.parent.type === 'FunctionDeclaration') fn = fn.parent
    const parameter = fn?.params?.[0]
    if (parameter?.type !== 'Identifier') return false
    const whole = (node) =>
      table.containsValue(node, (ref) => ref.node === parameter && ref.parts.length === 1)
    return fn.body.type === 'BlockStatement' ? table.someReturn(fn.body, whole) : whole(fn.body)
  }
  function unsafeWrite(ref) {
    return (
      ref.parts.length > 1 &&
      ref.parts.at(-1) === 'setState' &&
      ref.parts[0] !== 'this' &&
      !table.localMethod(ref)
    )
  }
  function reference(node, ref) {
    if (unsafeWrite(ref) && forwardedMethod(node)) report(node, 'state')
  }
  function call(node, fn) {
    const { source, parts } = fn
    const name = parts.at(-1)
    if (unsafeWrite(fn)) report(node, 'state')
    if ((source === store && name === 'useSelector') || (source && /^use\w*Store$/.test(name))) {
      const selector = node.arguments[source === store && name === 'useStore' ? 1 : 0]
      if (selectsWholeStore(selector)) report(node, 'selector')
    }
  }
  return { call, reference }
}
