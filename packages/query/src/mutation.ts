import {
  hashKey,
  replaceEqualDeep,
  type QueryClient,
  type UseMutationOptions,
} from '@tanstack/react-query'
import { fields, invalid, protectOptions, QueryTaskError } from './task.js'
import { activeScope, requireKey, type ResourceKey } from './query.js'

type Change<T, V, C> = {
  key: ResourceKey
  request: {
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'
    execute: (variables: V) => Promise<T>
  } & (
    | {
        target: ResourceKey
        optimistic?: (current: C, variables: V) => C
        commit?: (result: T) => C
      }
    | { target?: never; optimistic?: never; commit?: never }
  )
  invalidate?: readonly ResourceKey[]
}
// 同一目标的并发操作共用一个已确认快照。后来的乐观投影不能充当回滚依据。
type TargetWrites = {
  issued: number
  confirmed: number
  pending: Set<number>
  snapshot?: unknown
  projected?: unknown
}
type Writes = {
  pending: Map<string, { task: Promise<unknown>; variables: unknown; method: string }>
  targets: Map<string, TargetWrites>
}
const writes = new WeakMap<QueryClient, Writes>()

export function defineMutation<T, V, C = T, E = Error>(
  change: Change<T, V, C>,
): UseMutationOptions<T, E, V> {
  fields(change, ['key', 'request', 'invalidate'])
  const { key, request, invalidate = [] } = change
  fields(request, ['method', 'execute', 'target', 'optimistic', 'commit'])
  requireKey(key)
  const { method, execute, target, optimistic, commit } = request
  if (
    !['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ||
    typeof execute !== 'function' ||
    !Array.isArray(invalidate)
  )
    invalid()
  if (target !== undefined) requireKey(target)
  if ((optimistic || commit) && !target) invalid()
  if (
    (optimistic !== undefined && typeof optimistic !== 'function') ||
    (commit !== undefined && typeof commit !== 'function')
  )
    invalid()
  invalidate.forEach(requireKey)
  const action = hashKey(key)
  const id = target ? hashKey(target) : action
  // 目标受写入版本约束。每个成功动作还须独立失效自己声明的其他键。
  const related = new Map(invalidate.map((resource) => [hashKey(resource), resource]))
  const invalidateTarget = target && (related.has(id) || !commit)
  if (target) related.delete(id)
  async function perform(client: QueryClient, variables: V, writes: TargetWrites, version: number) {
    const current = () =>
      activeScope(client) && version >= writes.confirmed && version === Math.max(...writes.pending)
    if (target && optimistic) {
      await client.cancelQueries({ queryKey: target, exact: true })
      const previous = client.getQueryData<C>(target)
      if (current() && previous !== undefined) {
        if (!Object.is(previous, writes.projected)) writes.snapshot = previous
        writes.projected = client.setQueryData<C>(target, () => optimistic(previous, variables))
      }
    }
    let result: T
    try {
      if (!activeScope(client)) invalid()
      result = await execute(variables)
    } catch (error) {
      if (target && (optimistic || writes.projected !== undefined) && current()) {
        await client.cancelQueries({ queryKey: target, exact: true })
        if (!current()) throw error
        if (
          writes.projected !== undefined &&
          Object.is(client.getQueryData(target), writes.projected)
        )
          client.setQueryData(target, () => writes.snapshot)
        writes.projected = undefined
        writes.pending.delete(version)
        await client.invalidateQueries({ queryKey: target, exact: true })
      }
      throw error
    }
    if (!activeScope(client)) return result
    // 写入期间仍可发生聚焦重验或 loader 读取。提交前的读结果不再代表当前版本。
    const refresh = [...related.values()]
    if (refresh.length)
      await Promise.all(refresh.map((queryKey) => client.cancelQueries({ queryKey, exact: true })))
    // 普通写没有待保护的乐观投影。较新的请求只要尚未成功，就不能吞掉已确认的写入。
    const canPublish = () => current() || writes.projected === undefined
    if (target && version > writes.confirmed && canPublish())
      await client.cancelQueries({ queryKey: target, exact: true })
    if (!activeScope(client)) return result
    if (target && version > writes.confirmed) {
      // 有较新的乐观投影时仅保存真实响应。若较新操作成功，迟到响应会被忽略。
      writes.confirmed = version
      if (commit) writes.snapshot = commit(result)
      if (canPublish()) {
        if (commit) client.setQueryData(target, () => writes.snapshot)
        writes.projected = undefined
        if (invalidateTarget) refresh.push(target)
      }
    }
    await Promise.all(
      refresh.map((queryKey) => client.invalidateQueries({ queryKey, exact: true })),
    )
    return result
  }
  return protectOptions('mutation', {
    mutationKey: key,
    networkMode: 'always' as const,
    retry: false,
    mutationFn(variables: V, { client }: { client: QueryClient }) {
      if (!activeScope(client)) invalid()
      let state = writes.get(client)
      if (!state) {
        state = { pending: new Map(), targets: new Map() }
        writes.set(client, state)
      }
      const running = state.pending.get(action)
      if (running) {
        if (
          running.method !== method ||
          !Object.is(replaceEqualDeep(running.variables, variables), running.variables)
        )
          throw new QueryTaskError('conflict')
        return running.task as Promise<T>
      }
      const targetWrites = state.targets.get(id) ?? {
        issued: 0,
        confirmed: 0,
        pending: new Set<number>(),
      }
      state.targets.set(id, targetWrites)
      const version = ++targetWrites.issued
      targetWrites.pending.add(version)
      const task = perform(client, variables, targetWrites, version).finally(() => {
        targetWrites.pending.delete(version)
        if (targetWrites.pending.size === 0 && state.targets.get(id) === targetWrites)
          state.targets.delete(id)
        state.pending.delete(action)
      })
      state.pending.set(action, { task, variables, method })
      return task
    },
  })
}
