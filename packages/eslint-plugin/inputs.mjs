import { factories, official, query } from './policy.mjs'
import { unwrap } from './symbols.mjs'

const arrayMutations = new Set([
  'copyWithin',
  'fill',
  'pop',
  'push',
  'reverse',
  'shift',
  'sort',
  'splice',
  'unshift',
])

// 调用之前和之后的修改同样有效。收齐当前文件的全部受控输入后再判定。
export function trackInputs({ resolve, key }, report) {
  const protectedInputs = new Map()
  const edits = []
  function fields(node, id, seen = new Set()) {
    const ref = resolve(node)
    if (
      ref.changed ||
      ref.parts.length ||
      ref.node?.type !== 'ObjectExpression' ||
      seen.has(ref.node)
    )
      return
    seen.add(ref.node)
    protectedInputs.set(ref.node, id)
    const result = new Map()
    for (const prop of ref.node.properties) {
      if (prop.type === 'SpreadElement') {
        const spread = fields(prop.argument, id, seen)
        if (!spread) return
        for (const [k, v] of spread) {
          if (result.has(k)) return
          result.set(k, v)
        }
      } else {
        const name = key(prop)
        if (!name || prop.kind !== 'init' || result.has(name)) return
        result.set(name, prop.value)
      }
    }
    return result
  }

  function array(node) {
    const ref = resolve(node)
    if (ref.changed || ref.parts.length || ref.node?.type !== 'ArrayExpression') return
    protectedInputs.set(ref.node, 'options')
    return ref.node
  }

  function observeCall(node, fn) {
    const { parts, source } = fn
    if (arrayMutations.has(parts.at(-1))) {
      if (fn.node?.type === 'ArrayExpression') edits.push([node, fn.node])
      if (source === query && (parts[0] === 'queryKey' || parts.at(-2) === 'queryKey'))
        report(node, 'options')
    }
    if (
      fn.global &&
      [
        'Object.assign',
        'Object.defineProperty',
        'Object.defineProperties',
        'Reflect.set',
        'Reflect.defineProperty',
        'Reflect.deleteProperty',
      ].includes(parts.join('.'))
    )
      edits.push([node, node.arguments[0]])
  }

  function edit(node, target) {
    target = unwrap(target)
    if (target?.type === 'MemberExpression') edits.push([node, target.object])
  }

  function finish() {
    for (const [node, target] of edits) {
      const ref = resolve(target)
      const id = protectedInputs.get(ref.node)
      if (id) report(node, id)
      else if (
        (ref.source === query &&
          (factories.has(ref.parts[0]) || ['defineRequest', 'queryKey'].includes(ref.parts[0]))) ||
        (official.has(ref.source) && ref.parts[0] === 'queryOptions')
      )
        report(node, 'options')
    }
  }
  return {
    fields,
    array,
    observeCall,
    visitors: {
      AssignmentExpression(node) {
        edit(node, node.left)
      },
      UpdateExpression(node) {
        edit(node, node.argument)
      },
      'UnaryExpression[operator="delete"]'(node) {
        edit(node, node.argument)
      },
      'Program:exit': finish,
    },
  }
}
