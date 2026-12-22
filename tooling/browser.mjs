import { capture } from '../e2e/capture.ts'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { createHash, randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { globSync, readFileSync, mkdirSync, existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { temporaryPostgres } from '@vector-lab/test-postgres'
import { checkZoom } from './zoom.mjs'

const local = '127.0.0.1'
const dist = 'apps/web/dist'
const graphics =
  /Konva|react-three\/fiber|\.glb\b|lab\/(?:2d|3d|navigation|required|slow|fault-|deferred|local-render)|GLTFLoader|navigation-lab|RequiredPage|test-postgres|@vector-lab\/(?:three|konva)\b/
function inspectProduction() {
  if (!existsSync(dist + '/server/server.js') || !existsSync('apps/api/dist/main.js'))
    throw new Error('请先运行 pnpm build')
  for (const file of globSync('apps/api/dist/**/*.js')) {
    if (/@vector-lab\/test-postgres|temporaryPostgres/.test(readFileSync(file, 'utf8')))
      throw new Error('生产服务依赖临时数据库工具')
  }
  const { entry, files } = JSON.parse(
    readFileSync(dist + '/client/.vite/docs-particles.json', 'utf8'),
  )
  assert.ok(Object.hasOwn(files, entry))
  for (const [name, hash] of Object.entries(files)) {
    assert.match(name, /^assets\/[\w.-]+\.js$/)
    assert.equal(
      createHash('sha256')
        .update(readFileSync(dist + '/client/' + name))
        .digest('hex'),
      hash,
    )
  }
  for (const name of globSync('**/*', { cwd: dist, exclude: ['**/.vite/**'] }).filter((f) =>
    /\.(?:css|[cm]?js|glb|html|map)$/.test(f),
  )) {
    const content = readFileSync(dist + '/' + name, 'utf8')
    if (
      /query-debug|(?:react-)?query-devtools|@vector-lab\/(?:store|query)\/debug|VectorPreferencePreview|VectorQueryActivity|__REDUX_DEVTOOLS_EXTENSION__/.test(
        name + '\n' + content,
      )
    )
      throw new Error('生产产物残留开发调试入口或连接')
    if (graphics.test(name) || graphics.test(content)) throw new Error('生产产物残留图形代码或资源')
    if (
      /WebGLRenderer|PixiJS|__PIXI_APP__/.test(name + '\n' + content) &&
      !(name.startsWith('client/') && Object.hasOwn(files, name.slice('client/'.length)))
    )
      throw new Error('图形引擎超出文档按需清单')
    if (
      name.startsWith('client/') &&
      /@nestjs|@prisma|DATABASE_URL|SSR_TOKEN|API_ORIGIN/.test(content)
    )
      throw new Error('浏览器出现服务端专属依赖')
  }
}
async function port() {
  const listener = createServer().listen(0, local)
  await once(listener, 'listening')
  const port = listener.address().port
  listener.close()
  await once(listener, 'close')
  return String(port)
}
const children = new Set()
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode) return
  const exit = once(child, 'exit')
  child.kill()
  const force = setTimeout(() => child.kill('SIGKILL'), 8000)
  try {
    await exit
  } finally {
    clearTimeout(force)
    children.delete(child)
  }
}
async function serve(cwd, script, env, health, args = []) {
  const child = spawn(process.execPath, [script, ...args], {
    cwd,
    env: { NODE_ENV: 'production', PATH: process.env.PATH, ...env },
    stdio: 'ignore',
  })
  children.add(child)
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) break
    try {
      const response = await fetch('http://' + local + ':' + env.PORT + health, {
        signal: AbortSignal.timeout(1200),
      })
      await response.body?.cancel()
      if (response.ok) return child
    } catch {
      /* 服务尚未监听 */
    }
    await delay(100)
  }
  throw new Error(cwd + ' 启动失败')
}
async function playwright(mode, base) {
  const args = process.argv.slice(2)
  const run = spawn('pnpm', ['exec', 'playwright', 'test', ...args], {
    env: { ...process.env, WEB_MODE: mode, WEB_URL: base },
    stdio: 'inherit',
  })
  children.add(run)
  const [code] = await once(run, 'exit')
  children.delete(run)
  if (code !== 0) throw new Error(mode + ' 浏览器验收失败')
}
async function readiness(base, db) {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({
      reducedMotion: 'reduce',
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
      timezoneId: 'UTC',
      colorScheme: 'light',
      deviceScaleFactor: 1,
    })
    const status = async (code) => {
      const response = await page.goto(base)
      assert.equal(response.status(), code)
      await page.waitForFunction(() => performance.getEntriesByName('vector:hydrated').length === 1)
      await page
        .locator('h1')
        .getByText(code === 503 ? '服务暂不可用' : '服务运行正常')
        .waitFor()
      assert.match(response.headers()['cache-control'], /no-store/)
      assert.equal((await fetch(base + '/api/health/live')).status, 200)
      assert.equal((await fetch(base + '/api/health/ready')).status, code)
      if (code === 503) {
        await page.locator('#global-loading').waitFor({ state: 'hidden' })
        await capture(page, {
          path: 'reports/chromium-503.png',
          fullPage: true,
          mask: [page.locator('footer a'), page.getByText(/^请求编号/)],
        })
      }
    }
    await status(503)
    db.start()
    await status(200)
    db.stop()
    await status(503)
    db.start()
    await status(200)
    console.log('同一 API 进程和浏览器，数据库晚启动、中断、恢复通过')
  } finally {
    await browser.close()
  }
}

inspectProduction()
mkdirSync('reports', { recursive: true })
execFileSync('python3', ['-B', '-m', 'ops.check_visual', '--prepare'], { stdio: 'inherit' })
const db = await temporaryPostgres({ bin: process.env.PG_BIN, path: process.env.PATH })
try {
  const api = await port()
  const token = randomBytes(24).toString('hex')
  await serve(
    'apps/api',
    'dist/main.js',
    { DATABASE_URL: db.url, PORT: api, SSR_TOKEN: token },
    '/api/health/live',
  )
  const env = { PORT: await port(), API_ORIGIN: 'http://' + local + ':' + api, SSR_TOKEN: token }
  const base = 'http://' + local + ':' + env.PORT
  const web = await serve('apps/web', 'serve.mjs', env, '/version.txt')
  await readiness(base, db)
  const executable = process.env.PLAYWRIGHT_ZOOM_EXECUTABLE || chromium.executablePath()
  if (process.argv.length === 2) {
    if (process.env.CI || existsSync(executable)) await checkZoom(base, executable)
    else console.warn('仅安装了无头引擎，原生浏览器缩放未执行。')
  }
  for (const path of [
    '/lab/2d',
    '/lab/3d',
    '/lab/error',
    '/lab/navigation',
    '/lab/required',
    '/lab/slow',
    '/lab/fault-loader',
    '/lab/fault-render',
    '/lab/deferred',
    '/lab/local-render',
  ])
    assert.equal((await fetch(base + path)).status, 404)
  const version = await fetch(base + '/version.txt')
  assert.match(version.headers.get('cache-control'), /revalidate/)
  assert.equal(
    (await version.text()).trim(),
    execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  )
  await playwright('production', base)
  await stop(web)
  execFileSync('pnpm', ['build:lab'], { stdio: 'pipe', timeout: 120000 })
  inspectProduction()
  await serve('apps/web', 'serve.mjs', env, '/version.txt', ['--lab'])
  await playwright('lab', base)
  if (process.argv.length === 2)
    execFileSync('python3', ['-B', '-m', 'ops.check_visual'], { stdio: 'inherit' })
} finally {
  try {
    await Promise.all([...children].map(stop))
  } finally {
    await db.dispose()
  }
}
