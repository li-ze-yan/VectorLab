import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'

const {
  PATH,
  HOME,
  TMPDIR,
  LANG,
  TERM,
  SystemRoot,
  USERPROFILE,
  APPDATA,
  LOCALAPPDATA,
  PNPM_HOME,
  SSR_TOKEN,
  MONITOR_TOKEN,
  DATABASE_URL,
  API_PORT = '3001',
  WEB_PORT = '3000',
  npm_execpath,
} = process.env
const base = {
  PATH,
  HOME,
  TMPDIR,
  LANG,
  TERM,
  SystemRoot,
  USERPROFILE,
  APPDATA,
  LOCALAPPDATA,
  PNPM_HOME,
}
const isolated = process.argv.includes('--temporary')
if (!isolated && !DATABASE_URL)
  throw new Error('请为开发库设置 DATABASE_URL，或使用 pnpm dev:isolated 临时启动 PostgreSQL 17。')
if (
  !npm_execpath ||
  [API_PORT, WEB_PORT].some((p) => !/^\d{1,5}$/.test(p) || Number(p) < 1 || Number(p) > 65535) ||
  Number(API_PORT) === Number(WEB_PORT)
)
  throw new Error('请使用 pnpm 及两个不同的有效端口。')

execFileSync(process.execPath, [npm_execpath, 'generate'], { env: base, stdio: 'inherit' })
const postgres = isolated
  ? await (
      await import('@vector-lab/test-postgres')
    ).temporaryPostgres({ bin: process.env.PG_BIN, path: PATH })
  : null
const { watchWorkspace } = await import('./watch-workspace.mjs')
const children = new Set()
const windows = process.platform === 'win32'
const done = Promise.withResolvers()
let watcher
let pendingWeb

function launch(name, script, args = [], env = {}) {
  const service = script === 'dev'
  const child = spawn(
    process.execPath,
    [npm_execpath, '--filter', '@vector-lab/' + name, '--fail-if-no-match', script, ...args],
    {
      env: { ...base, ...env },
      stdio: service ? 'inherit' : 'ignore',
      detached: !windows,
    },
  )
  const job = { name, child, stopping: false }
  children.add(job)
  job.closed = once(child, 'close')
    .then(
      ([status]) => status ?? 1,
      () => 1,
    )
    .then((status) => {
      children.delete(job)
      if (service && !job.stopping) done.resolve(status)
      return status
    })
  return job.closed
}

async function stop(names) {
  // 等待 API 时 Web 还没有子进程，暂停或停机仍须取消这次启动。
  if (!names || names.includes('web')) pendingWeb?.abort()
  const jobs = [...children].filter((job) => !names || names.includes(job.name))
  for (const job of jobs) {
    const { child } = job
    if (job.stopping || !child.pid || child.exitCode !== null || child.signalCode) continue
    job.stopping = true
    try {
      if (windows)
        execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
      else process.kill(-child.pid, 'SIGTERM')
    } catch {
      /* Worker exited concurrently. */
    }
  }
  await Promise.all(jobs.map((job) => job.closed))
}

function start(name, refresh = false) {
  if (name === 'api') {
    launch('api', 'dev', [], {
      PORT: API_PORT,
      DATABASE_URL: postgres?.url ?? DATABASE_URL,
      SSR_TOKEN,
      MONITOR_TOKEN,
    })
    return
  }
  pendingWeb?.abort()
  pendingWeb = new AbortController()
  void startWeb(pendingWeb.signal, refresh).catch(() => done.resolve(1))
}
// Nest 首次编译可能慢于 Vite。只等进程存活，数据库晚启动时仍可验证 Web 的 503。
async function startWeb(signal, refresh) {
  const stop = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
  while (!stop.aborted) {
    try {
      const response = await fetch('http://127.0.0.1:' + API_PORT + '/api/health/live', {
        signal: AbortSignal.any([stop, AbortSignal.timeout(500)]),
        redirect: 'error',
      })
      await response.body?.cancel()
      if (response.status === 200) break
    } catch {
      // 编译期间还未监听，下一轮重试。
    }
    await delay(100, undefined, { signal: stop }).catch(() => {})
  }
  if (signal.aborted) return
  pendingWeb = undefined
  launch('web', 'dev', refresh ? ['--strictPort', '--force'] : ['--strictPort'], {
    PORT: WEB_PORT,
    VITE_VECTOR_DEVTOOLS: process.env.VITE_VECTOR_DEVTOOLS === '1' ? '1' : '0',
    API_ORIGIN: 'http://127.0.0.1:' + API_PORT,
    SSR_TOKEN,
  })
}

process.on('SIGINT', () => done.resolve(0))
process.on('SIGTERM', () => done.resolve(0))
try {
  postgres?.start()
  watcher = watchWorkspace({
    pause: stop,
    run: async ({ key }, script) => {
      if ((await launch(key, script)) !== 0) throw new Error('增量构建失败')
    },
    resume: (name) => start(name, true),
  })
  start('api')
  start('web')
  process.exitCode = await done.promise
} finally {
  await Promise.all([watcher?.close(), stop()])
  await postgres?.dispose()
}
