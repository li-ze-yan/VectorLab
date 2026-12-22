import { it, expect } from 'vitest'
import { connect } from 'node:net'
import { temporaryPostgres } from '../src/index.js'

const options = { bin: process.env.PG_BIN, path: process.env.PATH }
function available(url: string) {
  return new Promise<boolean>((resolve) => {
    const socket = connect(Number(new URL(url).port), '127.0.0.1')
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })
}
it('并发隔离、初始化失败、取消及重复清理均不影响另一实例', async () => {
  const cancel = new AbortController()
  const [a, b] = await Promise.allSettled([
    temporaryPostgres(options),
    temporaryPostgres({ ...options, signal: cancel.signal }),
  ])
  try {
    if (a.status !== 'fulfilled' || b.status !== 'fulfilled') throw new Error('未能初始化临时实例')
    const left = a.value,
      right = b.value
    expect(new URL(left.url).password === new URL(right.url).password).toBe(false)
    left.start()
    right.start()
    expect(await available(right.url)).toBe(true)
    await expect(temporaryPostgres({ ...options, bin: './missing-tools' })).rejects.toThrow(
      '初始化失败',
    )
    cancel.abort()
    await right.dispose()
    expect(() => right.start()).toThrow('不可启动')
    expect(await available(right.url)).toBe(false)
    expect(await available(left.url)).toBe(true)
    left.stop()
    left.start()
    expect(await available(left.url)).toBe(true)
  } finally {
    await Promise.all([a, b].map((item) => item.status === 'fulfilled' && item.value.dispose()))
  }
}, 60000)
