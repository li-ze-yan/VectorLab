import {
  apiClient,
  consumers,
  factories,
  moduleRoles,
  official,
  query,
  reads,
  endpoints,
} from './policy.mjs'
import { forwardedMethod } from './symbols.mjs'
import { trackInputs } from './inputs.mjs'

const common = new Set(['key', 'request', 'preset', 'invalidate', 'select', 'enabled'])
const presets = new Set(['short', 'realtime', 'normal', 'long', 'static', 'manual', 'health'])
const requests = new Set(['defineRequest'])
const accepts = (opts, required, optional = []) =>
  !!opts &&
  required.every((name) => opts.has(name)) &&
  [...opts.keys()].every((name) => required.includes(name) || optional.includes(name))
const cacheWrites = new Set([
  'setQueryData',
  'setQueriesData',
  'invalidateQueries',
  'removeQueries',
  'cancelQueries',
  'resetQueries',
])
const direct = new Set([
  'fetchQuery',
  'prefetchQuery',
  'ensureQueryData',
  'refetch',
  'refetchQueries',
  'fetchInfiniteQuery',
  'prefetchInfiniteQuery',
  'ensureInfiniteQueryData',
  'getQueryCache',
  'getMutationCache',
  'setDefaultOptions',
  'setQueryDefaults',
  'setMutationDefaults',
])
const isCall = (origin, source, names) =>
  origin.source === source &&
  origin.parts.length === 2 &&
  origin.parts[1] === '()' &&
  names.has(origin.parts[0])

export function optionChecks(table, role, report) {
  const { resolve, literal, localMethod } = table
  const { fields, array, observeCall, visitors } = trackInputs(table, report)

  // clear 等方法也属于普通容器。只在接收者能追溯到工厂或已导入类型时限制。
  function clientMember(ref) {
    const { parts, source, node } = ref
    if (
      source === query &&
      parts.length === 3 &&
      parts[0] === 'createQueryClient' &&
      parts[1] === '()'
    )
      return true
    if (parts.length !== 2) return false
    const type = node?.typeAnnotation?.typeAnnotation
    if (type?.type !== 'TSTypeReference') return false
    const binding = resolve(type.typeName)
    return binding.source === query && binding.parts[0] === 'ManagedQueryClient'
  }
  function blockedMethod(ref) {
    const name = ref.parts.at(-1)
    return direct.has(name) || (['clear', 'getDefaultOptions'].includes(name) && clientMember(ref))
  }

  function definition(value, seen = new Set()) {
    const ref = resolve(value)
    if (!ref.node || ref.changed || seen.has(ref.node)) return
    seen.add(ref.node)
    if (isCall(ref, query, factories)) return factories.get(ref.parts[0])
    if (official.has(ref.source) && ref.parts.join('.') === 'queryOptions.()')
      return definition(ref.node.arguments[0], seen)
  }

  function controlledKey(node) {
    const ref = resolve(node)
    if (ref.changed) return false
    return (
      ref.source === query &&
      (ref.parts.join('.') === 'queryKey.()' ||
        (ref.parts.length === 3 &&
          ref.parts[0] === 'defineQuery' &&
          ref.parts[1] === '()' &&
          ref.parts[2] === 'queryKey'))
    )
  }

  function controlledKeys(node, seen = new Set()) {
    const start = array(node)
    if (!start || seen.has(start)) return false
    seen.add(start)
    return start.elements.every((item) =>
      item?.type === 'SpreadElement' ? controlledKeys(item.argument, seen) : controlledKey(item),
    )
  }

  function validFactory(args, kind) {
    if (args.length !== 1) return false
    const opts = fields(args[0], 'options')
    if (!opts || !controlledKey(opts.get('key'))) return false
    if (opts.has('invalidate') && !controlledKeys(opts.get('invalidate'))) return false
    if (kind === 'mutation') {
      const request = fields(opts.get('request'), 'options')
      if (!accepts(request, ['method', 'execute'], ['target', 'optimistic', 'commit'])) return false
      if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(literal(request.get('method')))) return false
      if (
        ['target', 'optimistic', 'commit'].some((n) => request.has(n)) &&
        !controlledKey(request.get('target'))
      )
        return false
      return accepts(opts, ['key', 'request'], ['invalidate'])
    }
    const request = resolve(opts.get('request'))
    if (request.changed || !isCall(request, query, requests)) return false
    const preset = opts.has('preset') ? literal(opts.get('preset')) : 'short'
    if (!presets.has(preset)) return false
    if (
      (preset === 'health' || preset === 'manual') &&
      opts.has('enabled') &&
      literal(opts.get('enabled')) !== false
    )
      return false
    const allowed = new Set(common)
    if (kind === 'infinite') {
      if (!opts.has('initialPageParam') || !opts.has('getNextPageParam')) return false
      allowed.add('initialPageParam')
      allowed.add('getNextPageParam')
    }
    if (preset === 'manual') {
      for (const time of ['gcTime', 'staleTime']) {
        if (!opts.has(time)) return false
        allowed.add(time)
      }
    }
    return [...opts.keys()].every((name) => allowed.has(name))
  }

  function validRead(args, name) {
    const index = name === 'useManagedQuery' || name === 'publicQuery' ? 0 : 1
    const ref = resolve(args[index])
    if (ref.changed || !isCall(ref, query, factories) || ref.parts[0] !== 'defineQuery')
      return false
    const opts = fields(ref.node.arguments[0], 'options')
    if (!opts) return false
    const preset = literal(opts.get('preset'))
    if (name === 'prefetchQuery' && ['manual', 'health'].includes(preset)) return false
    if (name === 'publicQuery')
      return preset !== 'health' && args.length === 2 && fields(args[1], 'options')?.size > 0
    return (
      args.length === index + 1 ||
      (args.length === index + 2 &&
        accepts(fields(args[index + 1], 'options'), [], ['signal', 'waitMs']))
    )
  }

  function validEndpoint(args) {
    if (args.length === 0) return true
    if (args.length !== 1) return false
    const opts = fields(args[0], 'transport')
    if (!opts) return false
    // The caller may convey its signal. A deadline belongs to the task, never
    // to the business options bag. Only accept forwarding the original budget.
    for (const [name, node] of opts) {
      if (name === 'signal') continue
      if (name !== 'remainingMs' || resolve(node).parts.at(-1) !== 'remainingMs') return false
    }
    return true
  }

  function call(node, fn) {
    const { parts, source } = fn
    const name = parts.at(-1)
    const args = node.arguments
    observeCall(node, fn)
    if (source === query && parts.length === 1) {
      if (
        name === 'queryKey' &&
        (args.length < 2 || args.length > 5 || args.some((a) => a.type === 'SpreadElement'))
      )
        report(node, 'options')
      if (name === 'defineRequest') {
        const spec = fields(args[0], 'options')
        if (
          args.length !== 1 ||
          !accepts(
            spec,
            ['endpoint', 'contract', 'execute'],
            ['method', 'replay', 'budgetMs', 'parser'],
          ) ||
          ((spec.has('method') || (spec.has('replay') && literal(spec.get('replay')) !== false)) &&
            literal(spec.get('method')) !== 'GET')
        )
          report(node, 'options')
      }
      if (reads.has(name) && !validRead(args, name)) report(node, 'options')
      if (
        name === 'createQueryClient' &&
        args.length &&
        (args.length !== 1 || !accepts(fields(args[0], 'options'), [], ['classify']))
      )
        report(node, 'client')
    }
    if (source === query && parts.length === 1 && factories.has(name)) {
      if (!moduleRoles.has(role) || !validFactory(args, factories.get(name)))
        report(node, 'options')
    }
    if (official.has(source) && parts.length === 1 && consumers.has(name)) {
      if (args.length !== 1 || consumers.get(name) !== definition(args[0])) report(node, 'options')
    }
    if (
      role === 'endpoint' &&
      (source === apiClient || parts.length > 1) &&
      endpoints.has(name) &&
      !validEndpoint(args)
    )
      report(node, 'transport')
    if (parts.length > 1 && blockedMethod(fn) && !localMethod(fn)) report(node, 'cache')
    if (parts.length > 1 && cacheWrites.has(name) && !localMethod(fn)) {
      let input = args[0]
      if (name !== 'setQueryData') {
        const filter = fields(input, 'cache')
        input = filter?.get('queryKey')
        if (filter?.size !== 2 || literal(filter.get('exact')) !== true)
          return report(node, 'cache')
      }
      if (role !== 'mutation' || !controlledKey(input)) report(node, 'cache')
    }
  }
  function reference(node, ref) {
    const name = ref.parts.at(-1)
    if (name == null && clientMember(ref)) report(node, 'dynamic')
    if (
      ref.parts.length > 1 &&
      (cacheWrites.has(name) || blockedMethod(ref)) &&
      !localMethod(ref) &&
      forwardedMethod(node)
    )
      report(node, 'cache')
  }
  return { call, reference, visitors }
}
