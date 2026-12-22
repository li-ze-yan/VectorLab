import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
  readdirSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import tailwindcss from '@tailwindcss/vite'
import { build } from 'vite'
import { parse } from 'yaml'
import {
  consumerDependencies,
  consumerResolution,
  projectUiManifest,
  registry,
  sha256,
  verifyResolutions,
} from './package-consumer.mjs'
import { dependencyGraph, publicVersions, rebuildUi } from './supply.mjs'

const now = () => Math.floor(Date.now() / 1000)
const save = (path, value) =>
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
const scan = (archive) =>
  JSON.parse(
    execFileSync('python3', ['-B', '-m', 'ops.check_package', archive], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }),
  )
const run = (command, args, cwd, env = process.env) =>
  execFileSync(command, args, {
    cwd,
    env,
    timeout: 150000,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  })

const selectors = [
  '.inline-flex',
  '.rounded-xl',
  '.bg-slate-950',
  '.border-slate-500',
  '.hover\\:bg-slate-100',
  '.focus-visible\\:outline-2',
  '.disabled\\:bg-slate-200',
  '.aria-disabled\\:bg-slate-200',
  '.cursor-wait',
]

async function checkStyles(cwd) {
  const theme = fileURLToPath(import.meta.resolve('tailwindcss/index.css')).replaceAll('\\', '/')
  const entry = join(cwd, 'theme.css')
  mkdirSync(join(cwd, 'empty'))
  for (const source of ['node_modules/@vector-lab/ui/dist', null, 'empty']) {
    writeFileSync(
      entry,
      '@import "' + theme + '" source(none);\n' + (source ? '@source "./' + source + '";' : ''),
    )
    const result = await build({
      root: cwd,
      configFile: false,
      envFile: false,
      logLevel: 'silent',
      plugins: [tailwindcss()],
      build: { write: false, rolldownOptions: { input: entry } },
    })
    const css = result.output.find((item) => item.fileName.endsWith('.css')).source
    for (const selector of selectors) {
      assert.equal(css.includes(selector), source === 'node_modules/@vector-lab/ui/dist', selector)
    }
  }
}

async function checkInteraction(cwd) {
  const entry = join(cwd, 'buttons.js')
  writeFileSync(
    entry,
    `
    import { Button, usePrefersReducedMotion } from '@vector-lab/ui'
    import { createElement as h } from 'react'
    import { createRoot } from 'react-dom/client'
    function Example() {
      const reduced = usePrefersReducedMotion()
      return h('main', {'data-reduced': reduced}, [{},{disabled:true},{'aria-disabled':true},{busy:true}]
        .map((props, i) => h(Button, {...props,key:i,onClick(){document.title+='!'}},String(i))))
    }
    createRoot(document.body).render(h(Example))
  `,
  )
  const result = await build({
    root: cwd,
    configFile: false,
    envFile: false,
    logLevel: 'silent',
    build: { write: false, rolldownOptions: { input: entry, output: { codeSplitting: false } } },
  })
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ reducedMotion: 'reduce', hasTouch: true })
    await page.route('**/*', (route) => route.abort())
    await page.addScriptTag({
      content: result.output.find((item) => item.type === 'chunk').code,
      type: 'module',
    })
    await page.locator('main[data-reduced="true"]').waitFor({ timeout: 5000 })
    const buttons = page.locator('button')
    assert.equal(await buttons.count(), 4)
    await buttons.first().click()
    await buttons.first().press('Enter')
    await buttons.first().tap()
    assert.equal(await page.title(), '!!!')
    for (let i = 1; i < 4; i++) {
      const button = buttons.nth(i)
      await button.click({ force: true })
      await button.tap({ force: true })
      if (i > 1) {
        await button.press('Enter')
        await button.press('Space')
      }
    }
    assert.equal(await page.title(), '!!!')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.locator('main[data-reduced="false"]').waitFor({ timeout: 5000 })
  } finally {
    await browser.close()
  }
}

function checkTypesAndSsr(cwd, env) {
  writeFileSync(
    join(cwd, 'check.tsx'),
    `
    import {Button,cn,spring,usePrefersReducedMotion,type ButtonProps} from '@vector-lab/ui'
    const options:ButtonProps={busy:true,className:cn('p-3','p-4'), variant:'outline'}
    const reduced: () => boolean = usePrefersReducedMotion
    const kind:'spring' = spring.type
    export const example=<Button {...options}>测试</Button>
    // @ts-expect-error 非公开变体
    const invalid:ButtonProps={variant:'missing'}
    // @ts-expect-error 减动偏好须为布尔值
    const unknown: () => string = usePrefersReducedMotion
  `,
  )
  for (const [module, resolution] of [
    ['NodeNext', 'NodeNext'],
    ['ESNext', 'Bundler'],
  ]) {
    run(
      process.execPath,
      [
        resolve('node_modules/typescript/bin/tsc'),
        '--noEmit',
        '--strict',
        '--skipLibCheck',
        'false',
        '--jsx',
        'react-jsx',
        '--module',
        module,
        '--moduleResolution',
        resolution,
        'check.tsx',
      ],
      cwd,
      env,
    )
  }
  const html = run(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import {Button,cn,spring,usePrefersReducedMotion} from '@vector-lab/ui'
      import {createElement as h} from 'react'
      import {renderToString} from 'react-dom/server'
      function Example() {
        return h(Button,{'aria-disabled':usePrefersReducedMotion()},'测试')
      }
      if(cn('p-2','p-6')!=='p-6'||spring.type!=='spring')process.exit(1)
      console.log(renderToString(h(Example)))`,
    ],
    cwd,
    env,
  )
  assert.match(html, /aria-disabled="true"/)
}

export async function consume(tool, archive, candidate, packages, devDependencies, offline) {
  const cwd = mkdtempSync(join(tmpdir(), 'consumer-'))
  try {
    const { PATH, HOME, TMPDIR } = process.env
    const env = { PATH, HOME, TMPDIR, CI: 'true', npm_config_userconfig: join(cwd, '.npmrc') }
    writeFileSync(env.npm_config_userconfig, 'registry=' + registry + '\nignore-scripts=true\n')
    copyFileSync(archive, join(cwd, 'artifact.tgz'))
    const dependencies = consumerDependencies(devDependencies)
    save(join(cwd, 'package.json'), {
      name: 'consumer',
      version: '1.0.0',
      type: 'module',
      private: true,
      dependencies,
    })
    run(
      tool,
      [
        'install',
        '--ignore-scripts',
        '--registry=' + registry,
        ...(offline ? ['--offline'] : []),
        ...(tool === 'npm' ? ['--no-audit', '--no-fund'] : ['--strict-peer-dependencies']),
      ],
      cwd,
      env,
    )
    const result = consumerResolution(tool, cwd, candidate, packages, dependencies)
    checkTypesAndSsr(cwd, env)
    await checkStyles(cwd)
    await checkInteraction(cwd)
    assert.deepEqual(consumerResolution(tool, cwd, candidate, packages, dependencies), result)
    return result
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

export function checkDelivery(candidate, rebuild) {
  for (const [file, expected] of [
    ['index.js', rebuild.jsSha256],
    ['index.d.ts', rebuild.typesSha256],
  ]) {
    const actual = candidate.files.find((item) => item.path === 'package/dist/' + file)
    assert.ok(actual && expected && actual.sha256 === expected, '压缩包与受审复建结果不符')
  }
}

export function packProjected(dest, metadata, rebuild) {
  const stage = join(dest, 'stage')
  mkdirSync(join(stage, 'dist'), { recursive: true })
  const files = ['dist/index.js', 'dist/index.d.ts', 'README.md', 'CHANGELOG.md']
  assert.ok(lstatSync('packages/ui/dist').isDirectory())
  assert.deepEqual(readdirSync('packages/ui/dist').sort(), ['index.d.ts', 'index.js'])
  for (const file of files) {
    const src = join('packages/ui', file)
    assert.ok(lstatSync(src).isFile())
    copyFileSync(src, join(stage, file))
  }
  save(join(stage, 'package.json'), metadata)
  run('pnpm', ['pack', '--config.ignore-scripts=true', '--pack-destination', dest], stage)
  const archives = readdirSync(dest).filter((name) => name !== 'stage')
  assert.equal(archives.length, 1)
  const archive = join(dest, archives[0])
  const candidate = scan(archive)
  assert.deepEqual(candidate.metadata, metadata)
  checkDelivery(candidate, rebuild)
  for (const file of candidate.files) {
    if (file.path === 'package/package.json') continue
    assert.equal(sha256(readFileSync(join('packages/ui', file.path.slice(8)))), file.sha256)
  }
  return { archive, candidate }
}

async function main() {
  const rescan = process.argv[2] === '--rescan'
  const report = rescan ? 'reports/rescan.json' : 'reports/npm.json'
  mkdirSync('reports', { recursive: true })
  rmSync(report, { force: true })
  if (rescan) {
    if (process.env.CI || process.argv.length !== 4) throw new Error()
    save(report, { package: scan(process.argv[3]), checkedAt: now(), passed: true })
    return
  }
  rmSync('reports/npm-evidence.json', { force: true })
  const lockSource = readFileSync('pnpm-lock.yaml', 'utf8')
  const lock = parse(lockSource)
  publicVersions(lock.packages)
  dependencyGraph(lock)
  const source = readFileSync('packages/ui/package.json', 'utf8')
  const { metadata, devDependencies } = projectUiManifest(source)
  const dest = mkdtempSync(join(tmpdir(), 'ui-pack-'))
  try {
    const { archive, candidate } = packProjected(dest, metadata, await rebuildUi())
    const consumers = ['npm', 'pnpm']
    const resolutions = {}
    for (const tool of consumers) {
      console.log('独立消费检查', tool)
      resolutions[tool] = await consume(
        tool,
        archive,
        candidate,
        lock.packages,
        devDependencies,
        process.argv[2] === '--offline',
      )
    }
    verifyResolutions(resolutions, candidate, lock.packages, devDependencies)
    assert.deepEqual(scan(archive), candidate)
    const {
      GITHUB_REPOSITORY: repository = 'local',
      GITHUB_RUN_ID: runId = 'local',
      GITHUB_RUN_ATTEMPT: attempt = 'local',
    } = process.env
    const sha = run('git', ['rev-parse', 'HEAD'], '.').trim()
    assert.match(sha, /^[a-f0-9]{40}$/)
    copyFileSync(archive, join('reports', 'vector-lab-ui-' + candidate.version + '.tgz'))
    save(report, {
      repository,
      sha,
      run: runId,
      attempt,
      package: candidate,
      consumers,
      resolutions,
      sourceSha256: sha256(source),
      lockSha256: sha256(lockSource),
      checkedAt: now(),
    })
  } finally {
    rmSync(dest, { recursive: true, force: true })
  }
  console.log('内容与消费证据仅用于验证。公开许可及独立批准前禁止发布。')
}

if (import.meta.main)
  main().catch((error) => {
    console.error(
      '公开候选包验证失败，阶段',
      error.syscall?.split(' ')[0] ?? error.code ?? error.name,
      '状态',
      error.status ?? '未知',
    )
    process.exitCode = 1
  })
