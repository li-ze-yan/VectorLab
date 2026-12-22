export const SETTINGS = Symbol('settings')
export const settingNames = [
  'DATABASE_URL',
  'SSR_TOKEN',
  'MONITOR_TOKEN',
  'REQUEST_TIMEOUT_MS',
  'READY_QUEUE_MS',
  'DB_TIMEOUT_MS',
  'PORT',
  'DB_POOL_SIZE',
  'DRAIN_TIMEOUT_MS',
  'BODY_LIMIT_BYTES',
  'PUBLIC_LIMIT',
  'SSR_LIMIT',
] as const

export class ConfigurationError extends Error {
  constructor(readonly field: string) {
    super(`配置项 ${field} 缺失或格式错误`)
  }
}

// URL.parse 保留无效的百分号编码。pg 延迟解析连接串，不能把配置错误留到首次探测。
function validEncoding(value: string) {
  try {
    return !decodeURIComponent(value).includes('\0')
  } catch {
    return false
  }
}

export function readSettings(env: NodeJS.ProcessEnv = process.env) {
  const invalid = (name: string): never => {
    throw new ConfigurationError(name)
  }
  function number(name: string, fallback: number, min = 1, max = 60_000) {
    const raw = env[name]
    if (raw === undefined) return fallback
    const value = Number(raw)
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max)
      invalid(name)
    return value
  }
  function credential(name: string) {
    const value = env[name]
    if (value !== undefined && !/^[\x21-\x7e]{16,256}$/.test(value)) invalid(name)
    return value
  }
  const databaseUrl = env.DATABASE_URL || invalid('DATABASE_URL')
  const url = URL.parse(databaseUrl)
  if (
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !url.hostname ||
    url.port === '0' ||
    /\s/.test(databaseUrl) ||
    !validEncoding(databaseUrl) ||
    // pg 允许通过查询参数覆盖主机后的端口，须与直接声明的端口同样校验。
    url.searchParams
      .getAll('port')
      .some((port) => !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) ||
    url.searchParams
      .getAll('sslnegotiation')
      .some((mode) => mode !== 'postgres' && mode !== 'direct') ||
    // 连接串优先于 pg 的配置对象，不允许覆盖超时、池容量及复核标识。
    [...url.searchParams.keys()].some((key) =>
      [
        'statement_timeout',
        'idle_session_timeout',
        'idle_in_transaction_session_timeout',
        'query_timeout',
        'connect_timeout',
        'connectiontimeoutmillis',
        'application_name',
        'replication',
        'options',
        'max',
        'pipeline',
      ].includes(key.toLowerCase()),
    ) ||
    url.pathname.length < 2 ||
    url.hash
  )
    invalid('DATABASE_URL')
  const ssrKey = credential('SSR_TOKEN')
  const monitorKey = credential('MONITOR_TOKEN')
  if (monitorKey && monitorKey === ssrKey) invalid('MONITOR_TOKEN')
  const deadline = number('REQUEST_TIMEOUT_MS', 2500, 100)
  const waitMs = number('READY_QUEUE_MS', 100, 0)
  const queryMs = number('DB_TIMEOUT_MS', 750)
  const poolSize = number('DB_POOL_SIZE', 5, 2, 100)
  if (2 * queryMs + waitMs >= deadline) invalid('REQUEST_TIMEOUT_MS')
  return {
    databaseUrl,
    ssrKey,
    monitorKey,
    deadline,
    waitMs,
    queryMs,
    port: number('PORT', 3001, 1, 65535),
    poolSize,
    // 故障复核独占一个预算，不能依赖探测池还有空位。
    connectionBudget: poolSize + 1,
    drainMs: number('DRAIN_TIMEOUT_MS', 5000),
    bodyBytes: number('BODY_LIMIT_BYTES', 65536, 1, 1048576),
    publicLimit: number('PUBLIC_LIMIT', 120),
    ssrLimit: number('SSR_LIMIT', 360),
  }
}

export type Settings = ReturnType<typeof readSettings>
