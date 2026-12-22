import test from 'node:test'
import assert from 'node:assert/strict'
import { ESLint } from 'eslint'
import stylelint from 'stylelint'
import { globSync } from 'node:fs'
const eslint = new ESLint()
async function check(source) {
  const [result] = await eslint.lintText(source, { filePath: 'apps/web/src/fixture.tsx' })
  return result.messages.map((x) => x.ruleId)
}
test('JSX、各种模块格式与真实配置入口采用同一分层校验', async () => {
  for (const ext of ['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts']) {
    const filePath = 'apps/web/src/fixture.' + ext
    const [result] = await eslint.lintText('function action(){useState(1);fetch("/api")}action()', {
      filePath,
    })
    const ids = result.messages.map(({ ruleId }) => ruleId)
    assert.ok(ids.includes('react-hooks/rules-of-hooks'), filePath)
    assert.ok(ids.includes('layered/layered-access'), filePath)
    if (ext.endsWith('x')) {
      const [valid] = await eslint.lintText('export const View=()=> <div className="p-4" />', {
        filePath,
      })
      assert.deepEqual(valid.messages, [])
    }
  }
  const [config] = await eslint.lintText('require("missing-package")', {
    filePath: '.changeset/changelog.cjs',
  })
  assert.ok(config.messages.some(({ ruleId }) => ruleId === 'import-x/no-unresolved'))
})
test('Web 启动器只接受尚未生成的两个固定服务入口', async () => {
  const lint = async (path) => {
    const [result] = await eslint.lintText('await import(' + JSON.stringify(path) + ')', {
      filePath: 'apps/web/serve.mjs',
    })
    return result.messages.map((x) => x.ruleId)
  }
  for (const root of ['./dist/server/', './.tanstack/lab-dist/server/']) {
    assert.deepEqual(await lint(root + 'server.js'), [])
    assert.ok((await lint(root + 'unreviewed.js')).includes('import-x/no-unresolved'))
  }
})

test('允许主题、工具类与 Motion，拒绝任意绕过', async () => {
  const pass = await check(
    'export const View=()=> <motion.div className={cn("bg-accent","p-4")} style={{opacity}} />',
  )
  assert.deepEqual(pass, [])
  for (const [source, id] of [
    ['export const foo:any=1', '@typescript-eslint/no-explicit-any'],
    ['import "@nestjs/core"', 'no-restricted-imports'],
    ['import "./nested/styles.css"', 'no-restricted-imports'],
    ['import "./component.css?inline"', 'no-restricted-imports'],
    ['import "../../api/src/main"', 'boundaries/dependencies'],
    ['function notAHook(){useState(1)}', 'react-hooks/rules-of-hooks'],
    ['export const V=()=> <img src="/x" />', 'jsx-a11y/alt-text'],
    ['export const V=()=> <div style={{color:"red"}}/>', 'no-restricted-syntax'],
    [
      'export const V=()=> <div className={cn("bogus-class")}/>',
      'better-tailwindcss/no-unknown-classes',
    ],
    [
      'export const V=()=> <div className="p-2 p-4" />',
      'better-tailwindcss/no-conflicting-classes',
    ],
    [
      'export const V=()=> <div className="hover:animate-spin" />',
      'better-tailwindcss/no-restricted-classes',
    ],
    [
      'export const V=()=> <div className={"text-"+color} />',
      'better-tailwindcss/no-concatenated-classes',
    ],
    [
      'import {QueryClient} from "@tanstack/react-query";export function View(){const c=new QueryClient();return <div>{c}</div>}',
      '@tanstack/query/stable-query-client',
    ],
  ]) {
    const ids = await check(source)
    assert.ok(ids.includes(id), id + ' 未命中，实际 ' + ids)
  }
})
test('仅有全局 Tailwind 入口，组件样式、关键帧和 CSS 过渡均拒绝', async () => {
  const css = globSync([
    'apps/*/src/**/*.{css,scss,less,sass}',
    'packages/*/src/**/*.{css,scss,less,sass}',
  ])
  assert.deepEqual(css, ['apps/web/src/styles.css'])
  const result = await stylelint.lint({
    code: '.component { transition: opacity 1s; } @keyframes pulse {}',
  })
  const rules = result.results.flatMap((r) => r.warnings.map((w) => w.rule))
  for (const id of [
    'property-disallowed-list',
    'at-rule-disallowed-list',
    'selector-class-pattern',
  ])
    assert.ok(rules.includes(id))
})
