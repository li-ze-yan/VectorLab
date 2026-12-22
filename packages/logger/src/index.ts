interface Categories {
  events: readonly string[]
  sources?: readonly string[]
  routes?: readonly string[]
  reasons?: readonly string[]
  fields?: readonly string[]
}

type Level = 'info' | 'warn' | 'error'
export type LogSink = (line: string, level: Level) => void

export interface LogEvent {
  event: string
  requestId?: string
  source?: string
  route?: string
  reason?: string
  field?: string
  status?: number
  durationMs?: number
}

export const consoleSink: LogSink = (line, level) => {
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.info(line)
}

// 类别由装配层登记，运行时只从输入中投影原始标量，不序列化传入对象。
export function createLogger(categories: Categories, write: LogSink) {
  const events = new Set(categories.events)
  const allowed = {
    source: new Set(categories.sources),
    route: new Set(categories.routes),
    reason: new Set(categories.reasons),
    field: new Set(categories.fields),
  }
  return (input: LogEvent, level: Level = 'info') => {
    try {
      const read = (key: keyof LogEvent): unknown =>
        Object.getOwnPropertyDescriptor(input, key)?.value
      const event = read('event')
      if (typeof event !== 'string' || !events.has(event)) return
      const line: LogEvent = { event }
      for (const field of ['source', 'route', 'reason', 'field'] as const) {
        const value = read(field)
        if (typeof value === 'string' && allowed[field].has(value)) line[field] = value
      }
      const id = read('requestId')
      if (typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id)) line.requestId = id
      const status = read('status')
      if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599)
        line.status = status
      const ms = read('durationMs')
      if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 && ms <= Number.MAX_SAFE_INTEGER)
        line.durationMs = Math.round(ms)
      write(JSON.stringify(line), level === 'warn' || level === 'error' ? level : 'info')
    } catch {
      // 输出故障不能改写请求结果，也不能把原始事件或异常交给备用日志。
    }
  }
}
