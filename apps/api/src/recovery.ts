// 每个对象只代表一次占用。即使系统复用了进程号，旧批次也只能归还自己的名额。
interface Occupation {
  pid: number
  release: () => void
}

export type DatabaseEvent =
  'db.pool.error' | 'db.probe.unknown' | 'db.recovery.failed' | 'db.recovery.complete'

type Review = (pids: number[], signal: AbortSignal) => Promise<Set<number>>

export class Recovery {
  private readonly held = new Set<Occupation>()
  private timer?: NodeJS.Timeout
  private reviewing?: Promise<void>
  private readonly lifetime = new AbortController()
  private backoff = 25
  private reconnectAt = 0

  constructor(
    private readonly review: Review,
    private readonly report: (event: DatabaseEvent) => void,
    private readonly reconnectDelay = 0,
  ) {}

  get size() {
    return this.held.size
  }

  hold(pid: number): Promise<void> {
    return new Promise<void>((release) => {
      this.held.add({ pid, release })
      this.report('db.probe.unknown')
      this.schedule()
    })
  }

  private schedule() {
    if (this.lifetime.signal.aborted || !this.size || this.reviewing || this.timer) return
    const remaining = Math.max(0, Math.ceil(this.reconnectAt - performance.now()))
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.reviewing = this.check().finally(() => {
        // 即使上一批已成功，复核连接的退出报文也可能丢失，下一批仍受间隔约束。
        this.reconnectAt = performance.now() + this.reconnectDelay
        this.reviewing = undefined
        this.schedule()
      })
    }, remaining + this.backoff)
    this.timer.unref()
  }

  private async check() {
    const { signal } = this.lifetime
    const batch = [...this.held]
    let released = 0
    try {
      const present = await this.review(
        batch.map(({ pid }) => pid),
        signal,
      )
      if (signal.aborted) return
      for (const item of batch) {
        if (!present.has(item.pid) && this.held.delete(item)) {
          item.release()
          released++
        }
      }
      if (released) this.report('db.recovery.complete')
    } catch {
      if (!signal.aborted) this.report('db.recovery.failed')
    }
    this.backoff = released ? 25 : Math.min(1000, this.backoff * 2)
  }

  stop() {
    this.lifetime.abort()
    clearTimeout(this.timer)
    this.held.clear()
    return this.reviewing
  }
}
