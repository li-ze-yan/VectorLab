import { randomUUID } from 'node:crypto'
import { Socket } from 'node:net'
import type { OnModuleDestroy } from '@nestjs/common'
import { PrismaPg } from '@prisma/adapter-pg'
import { Client, Pool, type QueryArrayConfig } from 'pg'

import type { Settings } from './config.js'
import { PrismaClient } from './generated/prisma/client.js'
import { Recovery, type DatabaseEvent } from './recovery.js'

export const DATABASE = Symbol('database')

interface ProbeTask {
  signal?: AbortSignal
  deadlineAt: number
  retain: (evidence: Promise<void>) => void
}

export interface ProbeDatabase {
  ping(task?: ProbeTask): Promise<void>
  stopRecovery?(): void
}

type Lease = { task?: ProbeTask; dispatched: boolean }

function check(task?: ProbeTask) {
  if (task && (task.signal?.aborted || performance.now() >= task.deadlineAt))
    throw new Error('探测已结束')
}

// PrismaPg 对普通查询调用 pool.query，默认实现会在驱动超时报错时立即丢弃连接。
// 通过参数中的单次编号把实际借出的物理连接绑定到发起请求，不依赖异步上下文传播。
class ProbePool extends Pool {
  readonly leases = new Map<string, Lease>()
  readonly recovery: Recovery
  private stopping = false
  private readonly reviewMs: number

  constructor(
    private readonly settings: Settings,
    private readonly report: (event: DatabaseEvent) => void,
  ) {
    super({
      connectionString: settings.databaseUrl,
      application_name: 'vector-probe',
      max: settings.poolSize,
      connectionTimeoutMillis: settings.queryMs,
      statement_timeout: settings.queryMs,
      query_timeout: settings.queryMs,
      idleTimeoutMillis: 10_000,
      // 池先正常淘汰空闲连接。半开导致关闭报文丢失时由服务端终止闲置会话。
      options: '-c idle_session_timeout=15000',
    })
    this.reviewMs = Math.min(500, settings.queryMs)
    // 一次复核只发一条查询。预留服务端查询前空闲、执行、查询后空闲及调度余量。
    // 间隔只约束下次建连，不证明旧探测已退出。服务端停顿仍需部署侧限额兜底。
    this.recovery = new Recovery(
      (pids, signal) => this.review(pids, signal),
      report,
      3 * this.reviewMs + 250,
    )
  }

  // 仅 PrismaPg 使用此池；保留 pg 的完整重载供其事务和普通操作使用。
  override query = ((config: QueryArrayConfig, ...args: unknown[]) => {
    const marker = config.values?.[0]
    if (typeof marker !== 'string' || !marker.startsWith('probe:'))
      return Reflect.apply(super.query, this, [config, ...args])
    const lease = this.leases.get(marker)
    if (!lease || lease.dispatched) return Promise.reject(new Error('探测已结束'))
    lease.dispatched = true
    return this.execute(config, lease.task)
  }) as Pool['query']

  private async execute(config: QueryArrayConfig, task?: ProbeTask) {
    check(task)
    const connection = await this.connect()
    const failure = () => this.report('db.pool.error')
    connection.on('error', failure)
    let pid: number | undefined
    try {
      check(task)
      if (this.stopping) throw new Error('服务正在停止')
      // PostgreSQL 在握手时提供后端进程号。取不到身份时禁止下发查询。
      const id: unknown = Reflect.get(connection, 'processID')
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
        throw new Error('无法确认探测连接')
      pid = id
      const result = await connection.query(config)
      // pg 的成功回调发生在服务端 ReadyForQuery 之后，连接可以安全复用。
      pid = undefined
      return result
    } finally {
      connection.removeListener('error', failure)
      // 驱动报错后先销毁可疑连接，只有独立确认旧会话已退出才可补位。
      connection.release(pid !== undefined)
      if (pid !== undefined && !this.stopping) {
        const evidence = this.recovery.hold(pid)
        task?.retain(evidence)
      }
    }
  }

  private async review(pids: number[], signal: AbortSignal) {
    const socket = new Socket()
    const client = new Client({
      stream: () => socket,
      connectionString: this.settings.databaseUrl,
      application_name: 'vector-recovery',
      connectionTimeoutMillis: this.settings.queryMs,
      query_timeout: this.settings.queryMs,
      statement_timeout: this.reviewMs,
      options: `-c idle_session_timeout=${this.reviewMs} -c idle_in_transaction_session_timeout=${this.reviewMs}`,
    })
    client.on('error', () => this.report('db.pool.error'))
    // 从建立连接到退出共用一个上限，复核卡在握手或关闭阶段也不能拖住停机。
    const deadline = performance.now() + this.settings.queryMs
    const terminate = () => socket.destroy()
    const timer = setTimeout(terminate, this.settings.queryMs)
    signal.addEventListener('abort', terminate, { once: true })
    try {
      await client.connect()
      signal.throwIfAborted()
      // 只查旧后端是否仍存在。即使 PID 已被复用也保守保留，不能凭时间或本地断连归还。
      const { rows } = await client.query<{ pid: number }>(
        'SELECT pid FROM pg_catalog.pg_stat_activity WHERE pid = ANY($1::int[])',
        [pids],
      )
      if (performance.now() >= deadline) throw new Error('复核超时')
      if (rows.some(({ pid }) => !Number.isInteger(pid) || !pids.includes(pid)))
        throw new Error('复核结果不可用')
      return new Set(rows.map(({ pid }) => pid))
    } finally {
      await client.end().catch(terminate)
      clearTimeout(timer)
      signal.removeEventListener('abort', terminate)
    }
  }

  stop() {
    this.stopping = true
    return this.recovery.stop()
  }
}

export class Database implements ProbeDatabase, OnModuleDestroy {
  protected readonly client: PrismaClient
  private readonly pool: ProbePool

  constructor(
    private readonly settings: Settings,
    report: (event: DatabaseEvent) => void = () => {},
  ) {
    this.pool = new ProbePool(settings, report)
    const adapter = new PrismaPg(this.pool, { onPoolError: () => report('db.pool.error') })
    this.client = new PrismaClient({
      adapter,
      transactionOptions: { maxWait: settings.queryMs, timeout: settings.deadline },
    })
  }

  protected executeProbe(marker: string) {
    return this.client.$queryRaw`SELECT ${marker}::text`
  }

  async ping(task?: ProbeTask) {
    const { leases, recovery } = this.pool
    if (leases.size + recovery.size >= this.settings.connectionBudget - 1)
      throw new Error('探测容量不足')
    check(task)
    const marker = 'probe:' + randomUUID()
    const lease = { task, dispatched: false }
    leases.set(marker, lease)
    try {
      await this.executeProbe(marker)
      if (!lease.dispatched) throw new Error('探测连接未核验')
    } finally {
      leases.delete(marker)
    }
  }

  stopRecovery() {
    void this.pool.stop()
  }

  async onModuleDestroy() {
    await this.pool.stop()
    try {
      await this.client.$disconnect()
    } finally {
      await this.pool.end()
    }
  }
}
