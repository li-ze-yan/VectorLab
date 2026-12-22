import assert from 'node:assert/strict'
import test from 'node:test'
import { consumeArchive, isolated, privateArchive } from './consume.mjs'

const name = '@fixture/typed'
const manifest = {
  name,
  version: '1.0.0',
  private: true,
  type: 'module',
  exports: {
    '.': { types: './dist/index.d.ts', import: './dist/index.js' },
    './detail': { types: './dist/detail.d.ts', import: './dist/detail.js' },
  },
}
const original = {
  'dist/index.js': 'export function probe() {return {status:"ok"}}',
  'dist/index.d.ts':
    'import type { Result } from "./detail.js"; export declare function probe():Result',
  'dist/detail.js': 'export const count=3',
  'dist/detail.d.ts':
    'export type { Result } from "./generated/data.js"; export declare const count:3',
  'dist/generated/data.d.ts': 'export interface Result { status: "ok"; version?:string }',
}
const types = `
const result:entry1.Result=entry0.probe()
const status:"ok"=result.status
const version:string|undefined=result.version
const count:3=entry1.count
// @ts-expect-error 状态不能是任意字符串
const invalid:entry1.Result["status"]="fail"
// @ts-expect-error 版本只能是可选字符串
const wrong:entry1.Result["version"]=123
// @ts-expect-error 函数不接受参数
entry0.probe(true)`
const runtime = `assert.equal(entry0.probe().status,"ok")
assert.equal(entry1.count,3)`

function check(change = () => {}) {
  return isolated((root) => {
    const files = { ...original }
    change(files)
    return consumeArchive(privateArchive(root, manifest, files), { name, types, runtime })
  })
}

test('独立安装真实私有压缩包，逐入口检查双模式声明与运行值', () => {
  assert.deepEqual(check(), { entries: [name, name + '/detail'], errors: [] })
})
for (const file of ['dist/index.js', 'dist/detail.d.ts']) {
  test('拒绝缺件 ' + file, () => {
    assert.throws(() => check((files) => delete files[file]), /成品入口缺件/)
  })
}
for (const [file, from, to] of [
  ['dist/index.d.ts', './detail.js', './detail'],
  ['dist/detail.d.ts', './generated/data.js', './generated/data'],
]) {
  test('NodeNext 独立拒绝声明缺少 ESM 后缀 ' + file, () => {
    assert.throws(
      () =>
        check((files) => {
          files[file] = files[file].replace(from, to)
        }),
      (error) =>
        error.message.includes('NodeNext') &&
        /TS283[45]/.test(error.message) &&
        !error.message.includes('Bundler'),
    )
  })
}
for (const [file, from, to] of [
  ['dist/index.d.ts', './detail.js', './missing.js'],
  ['dist/detail.d.ts', './generated/data.js', './generated/missing.js'],
  ['dist/detail.d.ts', './generated/data.js', '@fixture/typed/dist/generated/data.js'],
]) {
  test('双模式拒绝缺失或越过 exports 的声明 ' + to, () => {
    assert.throws(
      () =>
        check((files) => {
          files[file] = files[file].replace(from, to)
        }),
      /NodeNext .*TS2307.*Bundler .*TS2307/,
    )
  })
}
test('根入口可用时仍拒绝间接生成类型退化为 any', () => {
  assert.throws(
    () =>
      check((files) => {
        files['dist/generated/data.d.ts'] = 'export type Result=any'
      }),
    /NodeNext .*TS2578.*Bundler .*TS2578/,
  )
})
test('拒绝子路径运行值与声明不一致', () => {
  assert.throws(
    () =>
      check((files) => {
        files['dist/detail.js'] = 'export const removed=3'
      }),
    /Node ESM 值导出/,
  )
})

test('运行值与类型同步增加未经授权的入口时，独立安装仍须拒绝', () => {
  const name = '@vector-lab/http'
  const files = {
    'dist/index.js': 'export const HttpError=0,createTransport=1,extra=2',
    'dist/index.d.ts': 'export declare const HttpError:0,createTransport:1,extra:2',
  }
  const pkg = { ...manifest, name, exports: { '.': manifest.exports['.'] } }
  assert.throws(
    () =>
      isolated((root) =>
        consumeArchive(privateArchive(root, pkg, files), { name, types: '', runtime: '' }),
      ),
    /分层策略/,
  )
})
