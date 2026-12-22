import { hashKey, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { normalize, registered, register, resourceFor, type QueryDefinition } from './query.js'
import { fields, invalid } from './task.js'

type Projection<T> = { [K in keyof T]: (value: unknown) => T[K] | undefined }
type Parameter = ReturnType<typeof normalize>
type Snapshot = {
  queryKey: readonly Parameter[]
  queryHash: string
  dataUpdatedAt: number
  data: Parameter
}
type Rule = {
  key: QueryKey
  resource: ReturnType<typeof resourceFor>
  project: (input: unknown) => Parameter
  restore: (client: QueryClient, value: unknown, updatedAt: number) => void
}
const ruleBrand = Symbol()
export type PublicRule = { readonly [ruleBrand]: true }
const rules = new WeakMap<PublicRule, Rule>()

// Both directions reconstruct a new object from exactly the same named fields.
// A validator must return undefined (or throw) on a contract mismatch.
export function publicQuery<T extends object, S, E>(
  definition: QueryDefinition<T, S, E>,
  projection: Projection<T>,
): PublicRule {
  const resource = resourceFor(definition)
  const key = definition.queryKey
  if (resource.health || (key.length > 2 && key[3] !== 'public')) invalid()
  fields(projection, Object.keys(projection))
  const entries = Object.entries<(value: unknown) => unknown>(projection)
  if (!entries.length || entries.some(([, validate]) => typeof validate !== 'function')) invalid()
  function project(input: unknown) {
    if (
      !input ||
      typeof input !== 'object' ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(input))
    )
      invalid()
    const selected = entries.map(([name, validate]) => {
      const prop = Object.getOwnPropertyDescriptor(input, name)
      if (!prop?.enumerable || !('value' in prop)) invalid()
      return [name, validate(prop.value)]
    })
    return normalize(Object.fromEntries(selected))
  }
  const rule = Object.freeze({ [ruleBrand]: true as const })
  rules.set(rule, {
    resource,
    key,
    project,
    restore(client, value, updatedAt) {
      register(client, key, resource)
      const query = client.getQueryCache().build(client, client.defaultQueryOptions(definition))
      query.setData(value as T, { updatedAt, manual: true })
    },
  })
  return rule
}

function allowed(registry: readonly PublicRule[]) {
  const permitted = new Map<string, Rule>()
  for (const item of registry) {
    const rule = rules.get(item)
    if (!rule || permitted.has(rule.resource.hash)) invalid()
    permitted.set(rule.resource.hash, rule)
  }
  return permitted
}

function validTimestamp(value: number) {
  return Number.isSafeInteger(value) && value > 0 && value <= Date.now()
}

export function dehydratePublic(
  client: QueryClient,
  registry: readonly PublicRule[] = [],
): Snapshot[] {
  const snapshots: Snapshot[] = []
  for (const [hash, rule] of allowed(registry)) {
    if (registered(client, hash)?.signature !== rule.resource.signature) continue
    const query = client.getQueryCache().get(hash)
    if (
      !query ||
      query.queryHash !== hash ||
      query.state.status !== 'success' ||
      query.state.fetchStatus !== 'idle' ||
      !validTimestamp(query.state.dataUpdatedAt) ||
      query.state.isInvalidated
    )
      continue
    try {
      const queryKey = normalize(query.queryKey)
      if (!Array.isArray(queryKey) || hashKey(queryKey) !== hash) continue
      const data = rule.project(query.state.data)
      snapshots.push({ queryKey, queryHash: hash, dataUpdatedAt: query.state.dataUpdatedAt, data })
    } catch {
      // Validation failures are private to this record. Do not serialize the error.
    }
  }
  return snapshots
}

export function hydratePublic(
  client: QueryClient,
  payload: unknown,
  registry: readonly PublicRule[] = [],
) {
  const permitted = allowed(registry)
  if (!Array.isArray(payload)) return
  for (const item of payload) {
    try {
      fields(item, ['queryKey', 'queryHash', 'dataUpdatedAt', 'data'])
      const { queryKey, queryHash, dataUpdatedAt, data } = item as Snapshot
      const rule = permitted.get(queryHash)
      if (
        !rule ||
        !Array.isArray(queryKey) ||
        hashKey(normalize(queryKey) as QueryKey) !== queryHash ||
        !validTimestamp(dataUpdatedAt)
      )
        continue
      const existing = client.getQueryState(rule.key)
      if (existing && (existing.fetchStatus !== 'idle' || existing.dataUpdatedAt >= dataUpdatedAt))
        continue
      rule.restore(client, rule.project(data), dataUpdatedAt)
    } catch {
      // Malformed, stale or conflicting data cannot override this client's scope.
    }
  }
}
