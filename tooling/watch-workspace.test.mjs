import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { validateEntry, workspaceGraph } from './workspace.mjs'
import { watchWorkspace } from './watch-workspace.mjs'

const tsc = resolve('node_modules/typescript/bin/tsc')
const dev = resolve('tooling/dev.mjs')
const read = (path) => readFileSync(path, 'utf8')
const save = (path, object) => writeFileSync(path, JSON.stringify(object))
const ui = 'packages/ui/src/index.ts'
const motion = 'packages/motion/src/index.ts'
const web = 'apps/web/src/index.ts'
const source = (value, extra = '') => 'export const current: number = ' + value + ';' + extra
const useValue = 'import {current} from "@vector-lab/motion"; export const value=current'
const useUi = 'import {value} from "@vector-lab/ui"; export const seen:number=value;'
async function fixture(action) {
  const original = process.cwd()
  const root = mkdtempSync(join(tmpdir(), 'workspace-dev-'))
  process.chdir(root)
  let watcher
  try {
    const dirs = ['packages/motion', 'packages/ui', 'apps/web', 'apps/api']
    for (const dir of dirs) {
      mkdirSync(dir + '/src', { recursive: true })
      const pkg = {
        name: '@vector-lab/' + dir.split('/')[1],
        version: '1.0.0',
        private: true,
        type: 'module',
      }
      if (dir.startsWith('packages/')) {
        pkg.exports = { '.': { types: './dist/index.d.ts', import: './dist/index.js' } }
        pkg.scripts = { build: 'tsc' }
      }
      if (dir === 'packages/ui') pkg.devDependencies = { '@vector-lab/motion': 'workspace:*' }
      if (dir === 'apps/web') pkg.dependencies = { '@vector-lab/ui': 'workspace:*' }
      save(dir + '/package.json', pkg)
      save(dir + '/tsconfig.json', {
        compilerOptions: {
          module: 'NodeNext',
          target: 'ES2022',
          types: [],
          strict: true,
          skipLibCheck: false,
          lib: ['ES2022'],
          rootDir: 'src',
          outDir: 'dist',
          declaration: true,
        },
        include: ['src'],
      })
    }
    mkdirSync('node_modules/@vector-lab', { recursive: true })
    for (const name of ['ui', 'motion'])
      symlinkSync(resolve('packages', name), 'node_modules/@vector-lab/' + name, 'junction')
    writeFileSync(motion, source(1))
    writeFileSync(ui, useValue)
    writeFileSync(web, useUi)
    function load() {
      return workspaceGraph(
        Object.fromEntries(dirs.map((dir) => [dir, JSON.parse(read(dir + '/package.json'))])),
      )
    }
    const events = []
    const statuses = []
    const controls = {
      pause: (keys) => events.push('pause ' + keys.join(',')),
      run: ({ key, dir }, script) => {
        events.push(key + ' ' + script)
        execFileSync(
          process.execPath,
          [tsc, '--project', dir, ...(script === 'typecheck' ? ['--noEmit'] : [])],
          { stdio: 'ignore' },
        )
      },
      resume: (name) => {
        events.push('resume ' + name)
        const actual = execFileSync(
          process.execPath,
          ['--input-type=module', '-e', 'import {value} from "@vector-lab/ui"; console.log(value)'],
          { encoding: 'utf8' },
        )
        statuses.push(Number(actual.trim()))
      },
      onFailure: (key) => events.push('failed ' + key),
    }
    function start(options = {}) {
      watcher = watchWorkspace({ load, interval: 60000, ...controls, ...options })
      return watcher
    }
    await action({ start, events, statuses, controls, load })
  } finally {
    await watcher?.close()
    process.chdir(original)
    rmSync(root, { recursive: true, force: true })
  }
}

test('实际编译上游和间接消费者，刷新实现与声明，删除输出，失败后自动恢复', async () => {
  await fixture(async ({ start, events, statuses }) => {
    const watcher = start()
    await watcher.check()
    assert.deepEqual(events, [])
    writeFileSync(motion, source(2))
    writeFileSync('packages/motion/src/obsolete.ts', 'export const obsolete=true')
    await watcher.check()
    const first = ['pause web', 'motion build', 'ui build', 'web typecheck', 'resume web']
    assert.deepEqual(events.splice(0), first)
    assert.deepEqual(statuses, [2])
    const js = read('packages/motion/dist/index.js')
    rmSync('packages/motion/src/obsolete.ts')
    writeFileSync(motion, source(2, 'export type Token = "current"'))
    await watcher.check()
    assert.deepEqual(events.splice(0), first)
    assert.equal(read('packages/motion/dist/index.js'), js)
    assert.match(read('packages/motion/dist/index.d.ts'), /Token/)
    assert(!existsSync('packages/motion/dist/obsolete.js'))
    assert(!existsSync('packages/motion/dist/obsolete.d.ts'))

    // The app still needs this symbol. A leftover declaration must not hide its removal.
    writeFileSync(ui, 'export const replacement=3')
    await watcher.check()
    assert.deepEqual(events.splice(0), ['pause web', 'ui build', 'web typecheck', 'failed web'])
    assert(!existsSync('packages/ui/dist/index.js'))
    await watcher.check()
    assert.deepEqual(events, [])
    writeFileSync(ui, useValue)
    await watcher.check()
    assert.deepEqual(events.splice(0), ['pause web', 'ui build', 'web typecheck', 'resume web'])

    writeFileSync(motion, 'export const current = ;')
    await watcher.check()
    assert.deepEqual(events.splice(0), ['pause web', 'motion build', 'failed motion'])
    assert(!existsSync('packages/ui/dist/index.js'))
    assert(!existsSync('packages/motion/dist/index.d.ts'))
    writeFileSync(motion, source(4))
    await watcher.check()
    assert.deepEqual(events, first)
    assert.deepEqual(statuses, [2, 2, 2, 4])
  })
})

test('UI 的 Tailwind 扫描目标和导出文件不能通过 dist 重定向到外部目录', async () => {
  await fixture(({ load }) => {
    const unit = load().units.get('ui')
    validateEntry(unit)
    mkdirSync('other')
    writeFileSync('other/index.js', 'export {}')
    writeFileSync('other/index.d.ts', 'export {}')
    symlinkSync(resolve('other'), 'packages/ui/dist', 'junction')
    for (const built of [false, true]) assert.throws(() => validateEntry(unit, built), /重定向/)
  })
})

test('根清单或工作区范围变化同样触发依赖图复核，校验失败时暂停服务', async () => {
  await fixture(async ({ start, events, load }) => {
    let valid = true
    const watcher = start({
      load: () => {
        if (!valid) throw new Error('工作区范围不合法')
        return load()
      },
    })
    valid = false
    for (const path of ['package.json', 'pnpm-workspace.yaml']) {
      save(path, { changed: true })
      await watcher.check()
      assert.deepEqual(events.splice(0), ['pause api,web', 'failed 依赖图'])
    }
  })
})

test('无效输入移除后即使与上次成功快照相同也应恢复受影响应用', async () => {
  await fixture(async ({ start, events }) => {
    const watcher = start({
      run: ({ dir }, script) => {
        if (script !== 'build') return
        mkdirSync(dir + '/dist', { recursive: true })
        for (const file of ['index.js', 'index.d.ts'])
          writeFileSync(dir + '/dist/' + file, 'export {}')
      },
      resume: (name) => events.push('resume ' + name),
    })
    save('package.json', { version: '1.0.0' })
    await watcher.check()
    const success = ['pause api,web', 'resume api', 'resume web']
    assert.deepEqual(events.splice(0), success)
    const link = 'packages/ui/src/redirect'
    symlinkSync(resolve('packages/motion/src'), link, 'junction')
    await watcher.check()
    assert.deepEqual(events.splice(0), ['pause api,web', 'failed 工作区输入'])
    await watcher.check()
    assert.deepEqual(events, [])
    rmSync(link)
    await watcher.check()
    assert.deepEqual(events.splice(0), success)
    await watcher.check()
    assert.deepEqual(events, [])
  })
})

test('快速编辑只刷新最后一次，入口缺失阻断，关闭后停止监听', async () => {
  await fixture(async ({ start, events }) => {
    let supersede = true
    const watcher = start({
      interval: 20,
      run: ({ dir, key }, script) => {
        events.push(key + ' ' + script)
        if (script !== 'build') return
        mkdirSync(dir + '/dist', { recursive: true })
        writeFileSync(dir + '/dist/index.js', 'export {}')
        writeFileSync(dir + '/dist/index.d.ts', 'export {}')
        if (supersede) {
          supersede = false
          writeFileSync(motion, source(3))
        }
      },
      resume: (name) => events.push('resume ' + name),
    })
    writeFileSync(motion, source(2))
    for (let i = 0; i < 100 && !events.includes('resume web'); i++) await delay(20)
    assert.equal(events.filter((e) => e === 'motion build').length, 2)
    assert.equal(events.filter((e) => e === 'resume web').length, 1)
    events.length = 0
    const path = 'packages/ui/package.json'
    const pkg = JSON.parse(read(path))
    pkg.exports['.'].types = './dist/missing.d.ts'
    save(path, pkg)
    await watcher.check()
    // 声明发生重定向时，依赖图应在执行构建前阻断。
    assert.equal(events.at(-1), 'failed 依赖图')
    assert(!events.includes('resume web'))
    pkg.exports['.'].types = './dist/index.d.ts'
    save(path, pkg)
    await watcher.check()
    assert.equal(events.at(-1), 'resume web')
    await watcher.close()
    const count = events.length
    writeFileSync(motion, source(5))
    await delay(60)
    assert.equal(events.length, count)
  })
})

async function supervise(editDuringStartup) {
  await fixture(async () => {
    save('package.json', { name: 'vector-lab', type: 'module', private: true, version: '1.0.0' })
    save('pnpm-workspace.yaml', { packages: ['apps/*', 'packages/*'] })
    const link = (path) => ({ specifier: 'workspace:*', version: 'link:' + path })
    save('pnpm-lock.yaml', {
      packages: {},
      snapshots: {},
      importers: {
        '.': {},
        'apps/api': {},
        'packages/motion': {},
        'apps/web': { dependencies: { '@vector-lab/ui': link('../../packages/ui') } },
        'packages/ui': { devDependencies: { '@vector-lab/motion': link('../motion') } },
      },
    })
    // 用回环临时端口控制存活响应，无需启动数据库或安装第二套工作区。
    const command = resolve('command.mjs')
    writeFileSync(
      command,
      `
      import {appendFileSync,mkdirSync,writeFileSync} from 'node:fs'
      const [,,operation,name,,task,...flags]=process.argv
      function mark(event){appendFileSync('events',event+'\\n')}
      if(operation==='generate') mark('generate')
      else {
        const key=name.split('/')[1]
        if(task==='dev'){
          mark(key+(flags.includes('--force')?' refresh':' ready'))
          if(key==='web'&&flags.includes('--force'))process.exit(0)
          setTimeout(()=>process.exit(1),12000)
        }else{
          if(process.env.DATABASE_URL)process.exit(2)
          mark(key+' '+task)
          if(task==='build'){
            const dist='packages/'+key+'/dist/'
            mkdirSync(dist,{recursive:true})
            writeFileSync(dist+'index.js','export {}')
            writeFileSync(dist+'index.d.ts','export {}')
          }
        }
      }
    `,
    )
    let live = false
    let probes = 0
    const server = createServer((req, res) => {
      if (req.url === '/api/health/live') probes++
      res.writeHead(live && req.url === '/api/health/live' ? 200 : 503).end()
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const API_PORT = String(server.address().port)
    const { PATH, SystemRoot } = process.env
    const child = spawn(process.execPath, [dev], {
      env: { PATH, SystemRoot, API_PORT, npm_execpath: command, DATABASE_URL: 'fixture-only' },
      stdio: 'ignore',
    })
    const closed = once(child, 'close')
    async function until(condition) {
      for (let i = 0; i < 200; i++) {
        if (existsSync('events') && condition(read('events'))) return
        if (child.exitCode !== null) break
        await delay(25)
      }
      assert.fail(existsSync('events') ? read('events') : '开发入口没有启动')
    }
    try {
      await until((events) => probes > 0 && events.includes('api ready'))
      if (!editDuringStartup) {
        live = true
        await until((events) => events.includes('web ready'))
      }
      writeFileSync(ui, useValue + '\n')
      if (editDuringStartup) {
        await until((events) => events.includes('web typecheck'))
        const count = probes
        await until(() => probes > count + 1)
        assert.doesNotMatch(read('events'), /web (ready|refresh)/)
        live = true
      }
      const [code] = await closed
      assert.equal(code, 0)
      const records = read('events').trim().split('\n')
      assert.deepEqual(records, [
        'generate',
        'api ready',
        ...(editDuringStartup ? [] : ['web ready']),
        'ui build',
        'web typecheck',
        'web refresh',
      ])
    } finally {
      if (child.exitCode === null) child.kill()
      await closed
      await new Promise((resolve) => server.close(resolve))
    }
  })
}

test('开发入口仅重启已完成检查的 Web，重启时刷新 Vite 缓存', async () => {
  await supervise(false)
})
test('首次存活探测与增量构建重叠时，只在就绪后启动一次最新 Web', async () => {
  await supervise(true)
})
