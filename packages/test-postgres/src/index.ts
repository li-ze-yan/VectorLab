import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export interface ClusterOptions {
  bin?: string
  path?: string
  signal?: AbortSignal
}
async function freePort() {
  const server = createServer()
  return new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => {
        if (!address || typeof address === 'string')
          return reject(new Error('临时数据库端口不可用'))
        resolve(address.port)
      })
    })
  })
}

export async function temporaryPostgres({ bin = '', path, signal }: ClusterOptions) {
  const env = { PATH: path, LC_ALL: 'C' }
  const init = join(bin, 'initdb')
  signal?.throwIfAborted()
  const options = { env, stdio: 'ignore' as const, timeout: 30000 }
  const port = await freePort()
  const root = await mkdtemp(join(tmpdir(), 'vector-pg-'))
  const data = join(root, 'cluster')
  const pass = join(root, 'auth')
  const url = new URL('postgresql://127.0.0.1/postgres')
  url.port = String(port)
  url.username = 'vector_test'
  url.password = randomBytes(24).toString('hex')
  try {
    signal?.throwIfAborted()
    const version = execFileSync(init, ['--version'], {
      env,
      stdio: 'pipe',
      timeout: 5000,
      encoding: 'utf8',
    })
    if (!/PostgreSQL\) 17\./.test(version)) throw new Error()
    await writeFile(pass, url.password + '\n', { mode: 0o600 })
    execFileSync(
      init,
      [
        '-D',
        data,
        '--no-locale',
        '-E',
        'UTF8',
        '-A',
        'scram-sha-256',
        '-U',
        url.username,
        '--pwfile',
        pass,
        '-N',
      ],
      options,
    )
    await rm(pass)
    signal?.throwIfAborted()
  } catch {
    await rm(root, { recursive: true, force: true })
    signal?.throwIfAborted()
    throw new Error('临时 PostgreSQL 17 初始化失败，请检查工具目录')
  }

  const control = (...args: string[]) =>
    execFileSync(join(bin, 'pg_ctl'), ['-D', data, '-t', '15', '-w', ...args], options)
  let running = false
  let disposal: Promise<void> | undefined
  function stop() {
    if (!running) return
    try {
      control('stop', '-m', 'fast')
    } catch {
      try {
        control('stop', '-m', 'immediate')
      } catch {
        throw new Error('临时数据库停止失败，保留隔离目录')
      }
    }
    running = false
  }
  function dispose() {
    signal?.removeEventListener('abort', abort)
    return (disposal ??= (async () => {
      stop()
      await rm(root, { recursive: true, force: true })
    })())
  }
  function abort() {
    void dispose().catch(() => {
      /* 由调用者在 finally 等待同一清理结果 */
    })
  }
  signal?.addEventListener('abort', abort, { once: true })
  return {
    url: url.href,
    start() {
      if (disposal || running) throw new Error('当前临时数据库不可启动')
      try {
        control('start', '-l', join(root, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port} -k ''`)
        running = true
      } catch {
        // pg_ctl 可能在数据库进程实际启动之后才超时。
        try {
          control('status')
          running = true
        } catch {
          /* 未运行 */
        }
        throw new Error('临时数据库启动失败')
      }
    },
    stop,
    dispose,
  }
}
