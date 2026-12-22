import { timingSafeEqual } from 'node:crypto'

import { HttpException } from '@nestjs/common'
import type { Request } from 'express'

import type { Settings } from './config.js'

export type Caller = {
  source: 'public' | 'ssr' | 'monitor'
  visitor: string
}

function matches(value: string | undefined, expected: string | undefined) {
  if (!value || !expected) return false
  const actual = Buffer.from(value)
  const target = Buffer.from(expected)
  return actual.length === target.length && timingSafeEqual(actual, target)
}

export function classify(request: Request, settings: Settings): Caller {
  const peer = request.socket.remoteAddress ?? 'unknown'
  // 仅接受与 main.ts 监听地址相同的 IPv4 回环来源。其他来源不解析转发头。
  if (peer === '127.0.0.1') {
    if (matches(request.get('x-monitor-token'), settings.monitorKey)) {
      return { source: 'monitor', visitor: peer }
    }
    const id = request.get('x-client-id')
    if (
      id &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(id) &&
      matches(request.get('x-ssr-token'), settings.ssrKey)
    ) {
      return { source: 'ssr', visitor: id }
    }
  }
  return { source: 'public', visitor: peer }
}

export class TrafficLimiter {
  private readonly publicCounts = new Map<string, number>()
  private readonly ssrCounts = new Map<string, number>()
  private windowStart = performance.now()
  private ssrTotal = 0

  constructor(private readonly settings: Settings) {}

  consume({ source, visitor }: Caller) {
    const now = performance.now()
    if (now - this.windowStart >= 60_000) {
      this.windowStart = now
      this.ssrTotal = 0
      this.publicCounts.clear()
      this.ssrCounts.clear()
    }
    const ssr = source === 'ssr'
    const counts = ssr ? this.ssrCounts : this.publicCounts
    const count = counts.get(visitor) ?? 0
    if (
      (ssr && this.ssrTotal >= this.settings.ssrLimit) ||
      count >= this.settings.publicLimit ||
      (count === 0 && counts.size >= 10_000)
    )
      throw new HttpException('访问频繁', 429)
    counts.set(visitor, count + 1)
    if (ssr) this.ssrTotal++
  }
}
