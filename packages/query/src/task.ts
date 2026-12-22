import { focusManager, onlineManager } from '@tanstack/react-query'

export type TaskContext = { signal: AbortSignal; remainingMs: number }
export type Failure = { kind: string; status?: number; retryAt?: number }
export type Classifier = (error: unknown) => Failure
export class QueryTaskError extends Error {
  constructor(readonly kind: 'timeout' | 'cancelled' | 'conflict' | 'invalid') {
    super('Query ' + kind)
  }
}
export function invalid(): never {
  throw new QueryTaskError('invalid')
}
export function fields(input: unknown, allowed: readonly string[]) {
  if (
    !input ||
    typeof input !== 'object' ||
    ![null, Object.prototype].includes(Object.getPrototypeOf(input))
  )
    invalid()
  for (const name of Reflect.ownKeys(input)) {
    if (
      typeof name !== 'string' ||
      !allowed.includes(name) ||
      !('value' in Object.getOwnPropertyDescriptor(input, name)!)
    )
      invalid()
  }
}
export function duration(ms: number) {
  if (!Number.isFinite(ms) || ms <= 0) invalid()
  return ms
}

// 对象展开仍会携带工厂标记。保留原始选项，避免替换函数后绕开按函数查找的检查。
const policyKey = Symbol()
type Capability = 'query' | 'infinite' | 'mutation'
export function protectOptions<T extends object>(kind: Capability, options: T): Readonly<T> {
  const policy = Object.freeze({ kind, options: Object.freeze(options) })
  return Object.freeze({ ...options, [policyKey]: policy })
}

export function checkOptions(options: object, mutation: boolean) {
  const policy = Reflect.get(options, policyKey) as
    { kind: Capability; options: object } | undefined
  if (!policy) return
  if ((policy.kind === 'mutation') !== mutation) invalid()
  // TanStack 的 React 适配先补全选项，再由分页观察者标注 _type。
  if (
    policy.kind === 'infinite' &&
    Object.hasOwn(options, '_optimisticResults') &&
    Reflect.get(options, '_type') !== 'infinite'
  )
    invalid()
  for (const [name, original] of Object.entries(policy.options)) {
    const value = Reflect.get(options, name)
    if (value !== original && !(name === 'enabled' && value === false)) invalid()
  }
  for (const name of Object.keys(options)) {
    if (Object.hasOwn(policy.options, name) || name === '_defaulted') continue
    if (mutation) invalid()
    // 观察者构造期间 TanStack 会补全默认选项和分页标识。
    if (name === 'throwOnError' && Reflect.get(options, name) === false) continue
    if (name === 'subscribed' && typeof Reflect.get(options, name) === 'boolean') continue
    if (name === '_type' && policy.kind === 'infinite' && Reflect.get(options, name) === 'infinite')
      continue
    if (!['queryHash', '_optimisticResults', 'meta'].includes(name)) invalid()
  }
}

const requests = new WeakSet<object>()
declare const read: unique symbol
type RequestSpec<T, P> = {
  endpoint: string
  contract: string
  parser?: string
  execute: (task: TaskContext & { pageParam: P }) => Promise<T>
  budgetMs?: number
} & ({ method: 'GET'; replay?: boolean } | { method?: never; replay?: false })
export type ReadRequest<T, P = never> = Readonly<RequestSpec<T, P> & { [read]: true }>
export function defineRequest<T, P = never>(request: RequestSpec<T, P>): ReadRequest<T, P> {
  fields(request, ['endpoint', 'contract', 'parser', 'execute', 'method', 'replay', 'budgetMs'])
  if (
    ![request.endpoint, request.contract].every(
      (value) => typeof value === 'string' && value.trim(),
    ) ||
    (request.parser !== undefined &&
      (typeof request.parser !== 'string' || !request.parser.trim())) ||
    typeof request.execute !== 'function' ||
    (request.method !== undefined && request.method !== 'GET') ||
    (request.replay !== undefined && typeof request.replay !== 'boolean') ||
    (request.replay && request.method !== 'GET')
  )
    invalid()
  if (request.budgetMs !== undefined) duration(request.budgetMs)
  const output = Object.freeze({ ...request })
  requests.add(output)
  return output as ReadRequest<T, P>
}
export function checkRequest(input: object) {
  if (!requests.has(input)) invalid()
}

function wait(signal: AbortSignal, ms?: number) {
  return new Promise<void>((resolve, reject) => {
    const handles: Array<() => void> = []
    function clear() {
      for (const dispose of handles) dispose()
    }
    function aborted() {
      clear()
      reject(signal.reason)
    }
    function ready() {
      clear()
      resolve()
    }
    if (signal.aborted) return aborted()
    signal.addEventListener('abort', aborted, { once: true })
    handles.push(() => signal.removeEventListener('abort', aborted))
    if (ms !== undefined) {
      const timer = setTimeout(ready, ms)
      handles.push(() => clearTimeout(timer))
    } else {
      handles.push(onlineManager.subscribe(ready), focusManager.subscribe(ready))
    }
  })
}

function retryTime(failure: Failure, attempt: number, timeouts: number, now: number) {
  if (attempt >= 2) return
  const earliest = now + Math.round((100 + Math.random() * 100) * 2 ** attempt)
  if (failure.kind === 'network' || (failure.kind === 'timeout' && timeouts === 0)) return earliest
  if (failure.kind !== 'http') return
  if ([502, 503, 504].includes(failure.status ?? 0)) return earliest
  if (
    failure.status === 429 &&
    failure.retryAt !== undefined &&
    Number.isFinite(failure.retryAt) &&
    failure.retryAt >= 0
  )
    return Math.max(failure.retryAt, earliest)
}

// The lifetime of the underlying read is the TanStack fetch signal, not
// the first subscriber’s signal. No nested framework retryer owns a budget.
export async function executeTask<T, P>(
  request: ReadRequest<T, P>,
  parent: AbortSignal,
  health: boolean,
  pageParam: P,
  classify: Classifier | undefined,
  checkWaits: () => void,
): Promise<T> {
  const controller = new AbortController()
  const { signal } = controller
  const budget = Math.min(health ? 3000 : 15000, request.budgetMs ?? Infinity)
  const end = Date.now() + budget
  const cancel = () => controller.abort(new QueryTaskError('cancelled'))
  const expire = () => controller.abort(new QueryTaskError('timeout'))
  const timer = setTimeout(expire, budget)
  let rejectAbort!: (error: unknown) => void
  const stopped = new Promise<never>((_, reject) => {
    rejectAbort = reject
  })
  const abort = () => rejectAbort(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  parent.addEventListener('abort', cancel, { once: true })
  function remaining() {
    if (Date.now() >= end) expire()
    else if (!signal.aborted) checkWaits()
    signal.throwIfAborted()
    return end - Date.now()
  }
  async function run() {
    if (parent.aborted) cancel()
    let timeouts = 0
    for (let attempt = 0; ; attempt++) {
      remaining()
      while (!health && (!onlineManager.isOnline() || (attempt > 0 && !focusManager.isFocused()))) {
        await wait(signal)
        remaining()
      }
      try {
        const result = await request.execute({ signal, remainingMs: remaining(), pageParam })
        remaining()
        return result
      } catch (error) {
        remaining()
        if (health || !request.replay || !classify) throw error
        const failure = classify(error)
        const at = retryTime(failure, attempt, timeouts, Date.now())
        if (at === undefined || at >= end) throw error
        if (failure.kind === 'timeout') timeouts++
        while (Date.now() < at) await wait(signal, at - Date.now())
      }
    }
  }
  try {
    return await Promise.race([run(), stopped])
  } finally {
    clearTimeout(timer)
    parent.removeEventListener('abort', cancel)
    signal.removeEventListener('abort', abort)
  }
}
