import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common'

import { SETTINGS, type Settings } from '../config.js'
import { DATABASE, type ProbeDatabase } from '../database.js'

export class NotReady extends ServiceUnavailableException {
  constructor(readonly reason: 'capacity' | 'dependency' | 'shutdown' | 'timeout') {
    super()
  }
}

interface Waiter {
  resume(): void
  cancel(): void
}

@Injectable()
export class HealthService {
  private stopping = false
  private readonly active = new Set<symbol>()
  private readonly external = new Set<symbol>()
  private readonly queue = new Set<Waiter>()

  constructor(
    @Inject(DATABASE) private readonly database: ProbeDatabase,
    @Inject(SETTINGS) private readonly settings: Settings,
  ) {}

  get draining() {
    return this.stopping
  }

  set draining(value: boolean) {
    if (!value || this.stopping) return
    this.stopping = true
    for (const entry of this.queue) entry.cancel()
    this.database.stopRecovery?.()
  }

  private available(internal: boolean) {
    return (
      this.active.size < this.settings.poolSize &&
      (internal || this.external.size < this.settings.poolSize - 1)
    )
  }

  private acquire(internal: boolean, signal: AbortSignal | undefined, deadlineAt: number) {
    const grant = () => {
      const id = Symbol()
      this.active.add(id)
      if (!internal) this.external.add(id)
      return id
    }
    if (this.available(internal)) return grant()
    if (internal || this.queue.size >= this.settings.poolSize - 1 || this.settings.waitMs === 0)
      throw new NotReady('capacity')
    const expiresAt = Math.min(deadlineAt, performance.now() + this.settings.waitMs)
    return new Promise<symbol>((resolve, reject) => {
      const finish = (granted: boolean) => {
        if (!this.queue.delete(entry)) return
        clearTimeout(timer)
        signal?.removeEventListener('abort', entry.cancel)
        if (this.stopping) reject(new NotReady('shutdown'))
        else if (!granted || signal?.aborted || performance.now() >= expiresAt)
          reject(new NotReady('capacity'))
        else resolve(grant())
      }
      const entry = { resume: () => finish(true), cancel: () => finish(false) }
      const timer = setTimeout(entry.cancel, expiresAt - performance.now())
      this.queue.add(entry)
      signal?.addEventListener('abort', entry.cancel, { once: true })
    })
  }

  private release(id: symbol) {
    if (!this.active.delete(id)) return
    this.external.delete(id)
    while (this.available(false) && this.queue.size) this.queue.values().next().value!.resume()
  }

  async verify(
    internal: boolean,
    signal?: AbortSignal,
    deadlineAt = performance.now() + this.settings.deadline,
  ) {
    const check = () => {
      if (this.stopping) throw new NotReady('shutdown')
      if (signal?.aborted || performance.now() >= deadlineAt) throw new NotReady('timeout')
    }
    check()
    const id = await this.acquire(internal, signal, deadlineAt)
    let evidence: Promise<void> | undefined
    try {
      check()
      await this.database.ping({
        signal,
        deadlineAt,
        retain: (pending) => {
          evidence = pending
        },
      })
      check()
    } catch (error) {
      if (error instanceof NotReady) throw error
      throw new NotReady('dependency')
    } finally {
      if (evidence) void evidence.then(() => this.release(id))
      else this.release(id)
    }
  }
}
