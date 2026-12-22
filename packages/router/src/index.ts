export type NavigationTask = {
  readonly signal: AbortSignal
  readonly id: number
  isCurrent(): boolean
  finish(commit: () => void): boolean
}

// 页面任务只协调所有权，展示计时由宿主保留。取消旧任务不向接替任务发送完成事件。
export function createNavigation() {
  let sequence = 0
  let current: AbortController | undefined
  let disposed = false
  function cancel() {
    const old = current
    current = undefined
    old?.abort()
  }
  function begin(): NavigationTask {
    if (disposed) throw new Error('Navigation disposed')
    const previous = current
    const active = new AbortController()
    const id = ++sequence
    current = active
    previous?.abort()
    const isCurrent = () => current === active
    return Object.freeze({
      id,
      signal: active.signal,
      isCurrent,
      finish(commit: () => void) {
        if (!isCurrent()) return false
        current = undefined
        commit()
        return true
      },
    })
  }
  return {
    begin,
    cancel,
    get signal() {
      return current?.signal
    },
    dispose() {
      disposed = true
      cancel()
    },
  }
}

// 保留每个历史条目的独立位置。同页锚点和页内状态交给路由自身处理。
export function restorationKey(location: {
  state: { __TSR_key?: string; key?: string }
  href: string
}) {
  return location.state.__TSR_key ?? location.state.key ?? location.href
}

export class ChunkTimeout extends Error {
  constructor() {
    super('Chunk timeout')
  }
}

// import() 不可强行终止，超时或取消只解除当前等待。迟到的完成或拒绝都不得重新发布。
export async function waitForChunk<T>(
  load: () => Promise<T>,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<T> {
  signal.throwIfAborted()
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647)
    throw new RangeError('Invalid chunk timeout')
  const end = Date.now() + timeoutMs
  let cancel!: () => void
  let timer!: ReturnType<typeof setTimeout>
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    timer = setTimeout(() => reject(new ChunkTimeout()), timeoutMs)
  })
  try {
    const result = await Promise.race([load(), stopped])
    signal.throwIfAborted()
    if (Date.now() >= end) throw new ChunkTimeout()
    return result
  } finally {
    signal.removeEventListener('abort', cancel)
    clearTimeout(timer)
  }
}
