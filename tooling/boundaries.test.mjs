import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { exceptions } from '@vector-lab/eslint-config'
import { readWorkspace } from './workspace.mjs'
import { scanConfig, scanSource, scanCss, reviewExceptions } from './boundaries.mjs'

const manifests = readWorkspace()
const file = 'apps/web/src/pages.tsx'
test('类型引用、隐式 JSX 运行库和编译输入不能经声明或配置越界', () => {
  const config = 'apps/web/tsconfig.json'
  for (const value of [
    { files: ['../../packages/ui/src/index.tsx'] },
    { files: ['C:/src/other/index.ts'] },
    { include: ['../api/src/*'] },
    { include: ['../../packages/*/src/**/*'] },
    { include: ['../../node_modules/react/**/*.ts'] },
    { compilerOptions: { jsxImportSource: '../../packages/ui/src' } },
    { compilerOptions: { jsxImportSource: 'undeclared' } },
  ])
    assert.throws(() => scanConfig(config, JSON.stringify(value), manifests))
  for (const input of ['..', 'apps', 'packages', '**/src/**/*.ts', 'pack*/**/*'])
    assert.throws(() =>
      scanConfig('tsconfig.json', JSON.stringify({ include: [input] }), manifests),
    )
  for (const body of [
    '/// <reference types="undeclared" />',
    '/// <reference types="@vector-lab/ui/src" />',
    '/** @jsxImportSource @vector-lab/ui/src */ export const A = <div />',
    '/** @jsxImportSource undeclared */ export const A = <div />',
  ])
    assert.throws(() => scanSource(file, body, manifests), undefined, body)
  scanConfig(
    config,
    '{"files":["src/pages.tsx"],"include":["src/**/*"],"compilerOptions":{"jsxImportSource":"react"}}',
    manifests,
  )
  scanSource(
    file,
    '/// <reference types="vite/client" />\n/** @jsxImportSource react */ export const A = <div />',
    manifests,
  )
})

test('类型、重导出、require、动态加载和目录回退均解析到声明入口', () => {
  for (const code of [
    'import type { ButtonProps } from "@vector-lab/ui/src/index"',
    'export * from "@vector-lab/ui/dist/index.js"',
    'type A = import("@vector-lab/ui/dist").A',
    'import q = require("@vector-lab/ui/src")',
    'require("@vector-lab/ui/../ui")',
    'require.resolve("undeclared")',
    '(require)("undeclared")',
    '((module.require))("undeclared")',
    '(import.meta.resolve)("undeclared")',
    'import("@vector-lab/ui/dist")',
    'export * from "../../../packages/ui/src/index"',
    'import "../tests/pages.test"',
    'import("./unknown-module")',
    'import(moduleName)',
    'import "vitest"',
  ])
    assert.throws(() => scanSource(file, code, manifests), undefined, code)
  scanSource(
    file,
    'import type {ButtonProps} from "@vector-lab/ui"; import("./graphics/CanvasView")',
    manifests,
  )
  const broken = structuredClone(manifests)
  delete broken['packages/ui'].exports['.']
  assert.throws(() => scanSource(file, 'import "@vector-lab/ui"', broken), /导出/)
  delete broken['apps/web'].dependencies['@vector-lab/ui']
  assert.throws(() => scanSource(file, 'import "@vector-lab/ui"', broken), /未声明/)
})
test('直接测试依赖与类型独立，根 CLI 不能充当包内隐式依赖', () => {
  assert.throws(() =>
    scanConfig(
      'packages/ui/tsconfig.json',
      '{"extends":"../typescript-config/base.json"}',
      manifests,
    ),
  )
  const ui = structuredClone(manifests)
  delete ui['packages/ui'].devDependencies.vitest
  assert.throws(
    () => scanSource('packages/ui/tests/button.test.tsx', 'import "vitest"', ui),
    /未声明/,
  )
  const api = 'apps/api/src/http.ts'
  scanSource(api, 'import type { Request } from "express"', manifests)
  assert.throws(() => scanSource(api, 'import { Request } from "express"', manifests), /未声明/)
  const own = structuredClone(manifests)
  delete own['apps/api'].devDependencies.vitest
  delete own['apps/api'].devDependencies['@types/node']
  assert.throws(() => scanSource('apps/api/test/api.test.ts', 'import "vitest"', own), /未声明/)
  assert.throws(
    () => scanConfig('apps/api/tsconfig.json', '{"compilerOptions":{"types":["node"]}}', own),
    /未声明/,
  )
})

test('路径、别名和 Tailwind 文件扫描均不能替代包导出', () => {
  for (const change of [
    'const alias = {};export default {resolve:{alias}}',
    'export default {resolve:{["ali"+"as"]:{}}}',
    'export default {resolve:{...other}}',
  ])
    assert.throws(() => scanSource('apps/web/vite.config.ts', change, manifests), /别名/)
  assert.throws(
    () =>
      scanConfig(
        'packages/typescript-config/base.json',
        '{"compilerOptions":{"paths":{"x":["../../../apps/*"]}}}',
        manifests,
      ),
    /别名/,
  )
  assert.throws(() => scanSource(file, 'import "./routeTree.gen"', manifests))
  assert.throws(
    () =>
      scanConfig(
        'apps/web/tsconfig.json',
        '{"compilerOptions":{"paths":{"ui":["../../packages/ui/src"]}}}',
        manifests,
      ),
    /别名/,
  )
  assert.throws(
    () =>
      scanSource(
        'apps/web/vite.config.ts',
        'export default {resolve:{alias:{ui:"../../packages/ui/src"}}}',
        manifests,
      ),
    /别名/,
  )
  const css = 'apps/web/src/styles.css'
  const text = readFileSync(css, 'utf8')
  scanCss(css, text)
  for (const changed of [
    text.replace('ui/dist', 'ui/src'),
    text.replace('ui/dist', 'api-client/dist'),
    text + '@import "../../../packages/ui/dist";',
  ])
    assert.throws(() => scanCss(css, changed))
  assert.throws(() => scanCss('apps/web/src/other.css', text))
})
test('未分类脚本、旧调用例外和跨应用引用均不能放行', () => {
  assert.deepEqual(exceptions, [])
  reviewExceptions(exceptions)
  const retired = { file: 'apps/web/src/graphics/CanvasView.tsx', line: 2, id: 'graphics' }
  for (const rows of [[retired], [{ ...retired, file: '**/*.tsx' }], [retired, retired]])
    assert.throws(() => reviewExceptions(rows), /禁止添加或复用/)
  assert.throws(() =>
    scanSource('apps/web/serve.mjs', 'import("./dist/server/private.js")', manifests),
  )
  assert.throws(() => scanSource('misc/fake.ts', '', manifests))
  assert.throws(
    () => scanSource('tooling/browser.mjs', 'import "../apps/api/test/migration.ts"', manifests),
    /跨包/,
  )
})
