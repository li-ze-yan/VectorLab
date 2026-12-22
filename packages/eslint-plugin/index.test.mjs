import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Linter } from 'eslint'
import ts from 'typescript-eslint'
import plugin, { roleFor, checkLayeredExports } from './index.mjs'

const lint = new Linter()
const web = 'apps/web/src/pages/Home.tsx'
const api = 'apps/api/src/health/controller.ts'
const query = 'apps/web/src/modules/health/queries.ts'
const mutation = 'apps/web/src/modules/health/mutations.ts'
const endpoint = 'apps/web/src/modules/health/api.ts'
const queryImports = `
import { defineQuery, defineMutation, defineInfiniteQuery, queryKey, defineRequest, useManagedQuery, loadQuery, prefetchQuery, publicQuery } from '@vector-lab/query'
import { queryOptions, useQuery, useInfiniteQuery, useMutation } from '@tanstack/react-query'
const key = queryKey('system','status')
const request = defineRequest({endpoint: 'list', contract: 'v1', execute: load})
const result = defineQuery({key, request, preset: 'short'})`

function verify(filename, source, options = {}) {
  const results = lint.verify(
    source,
    {
      files: ['**/*.{ts,tsx,js,mjs,cjs,mts,cts,jsx}'],
      languageOptions: { parser: ts.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
      plugins: { layered: plugin },
      rules: { 'layered/layered-access': ['error', options] },
    },
    { filename },
  )
  for (const result of results) {
    assert.equal(result.ruleId, 'layered/layered-access', result.message)
    assert.equal(result.severity, 2)
    assert.ok(result.line && result.column)
    assert.ok(!result.message.includes('fixture-private'))
  }
  return results.map((result) => result.messageId)
}

function allow(file, ...cases) {
  for (const source of cases) assert.deepEqual(verify(file, source), [], source)
}
function deny(file, examples) {
  for (const [source, id] of examples) {
    const errors = verify(file, source)
    assert.ok(errors.includes(id), source + ' → expected ' + id + ', got ' + errors)
  }
}

test('UI 只允许引用两个受审动效子入口，动态加载也不能绕过', () => {
  const ui = 'packages/ui/src/index.tsx'
  allow(
    ui,
    "import {spring} from '@vector-lab/motion/presets'",
    "import '@vector-lab/motion/react'",
  )
  deny(ui, [
    ["export * from '@vector-lab/motion'", 'boundary'],
    ["import('@vector-lab/motion/future')", 'boundary'],
  ])
})

test('按实际文件路径分配职责，不接受文件名伪装', () => {
  for (const ext of ['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts']) {
    assert.equal(roleFor('apps/web/src/fake.test.' + ext), 'web')
    assert.equal(roleFor('apps/web/tests/sample.' + ext), 'test')
    deny('apps/web/src/fake.test.' + ext, [['fetch("/api")', 'fetch']])
  }
  assert.equal(roleFor('apps/web/src/modules/catalog/api.ts'), 'endpoint')
  assert.equal(roleFor('apps/web/src/modules/catalog/queries/items.ts'), 'query')
  assert.equal(roleFor('apps/api/src/health/controller.ts'), 'api')
  assert.equal(roleFor('apps/api/src/database.ts'), 'database')
  assert.equal(roleFor('apps/api/src/fake/../health/controller.ts'), 'api')
  deny('unclassified/private.ts', [['const x = 1', 'role']])
})

test('解析真实全局、别名、解构、字符串属性和同名局部变量', () => {
  allow(
    web,
    'function load(fetch,localStorage){fetch(); localStorage.getItem("x")}',
    'const window={fetch(){}}; window.fetch()',
    'function useQuery(){}; useQuery({queryKey:[]})',
    'class Local { change(){this.setState({})} }',
    'import {motion} from "motion/react"; import {useGrid} from "./grid"; const V=()=> <motion.div>{useGrid()}</motion.div>',
    'const load=()=>import("./panel")',
  )
  deny(web, [
    ['fetch("/api/fixture-private")', 'fetch'],
    ['const x = globalThis; const { fetch: get } = x; get("/api")', 'fetch'],
    ['const key="fetch"; self[key]("/api")', 'fetch'],
    ['window?.fetch?.("/api")', 'fetch'],
    ['const read = localStorage.getItem.bind(localStorage)', 'storage'],
    ['const {sessionStorage:s} = globalThis; s.setItem("a","b")', 'storage'],
    ['globalThis[lookup()]()', 'dynamic'],
    ['import {clsx as cx} from "clsx"; cx("a")', 'style'],
    ['const {twMerge:cx}=require("tailwind-merge"); cx("a")', 'style'],
    ['import {create} from "zustand"; create()', 'state'],
    ['const {setState:write}=appStore; write({})', 'state'],
    ['import { useAppStore } from "./store";useAppStore()', 'selector'],
    ['import { useAppStore } from "./store";useAppStore(x=>x)', 'selector'],
    ['const scene=await import("three")', 'graphics'],
    ['import type { Stage } from "konva"', 'graphics'],
    ['import { useQuery as run } from "@tanstack/react-query";run({})', 'query'],
    ['const {setQueryData:write}=client; write(["x"], 5)', 'cache'],
  ])
})

test('类型、动态加载、CommonJS、转出和源码深引使用同一限制', () => {
  deny(web, [
    ['import type {Foo} from "@vector-lab/api-client/src/internal"', 'boundary'],
    ['export * from "@vector-lab/ui/dist/index.js"', 'boundary'],
    ['import "../../../api/test/fixture"', 'boundary'],
    ['const x = import(packageName)', 'dynamic'],
    ['const r = require; r(target)', 'dynamic'],
    ['export {create as make} from "zustand"', 'state'],
    ['const x=require("zustand/middleware")', 'state'],
    ['import store = require("zustand")', 'state'],
    ['type X = import("three").Mesh', 'graphics'],
    ['export {useQuery as usePublic} from "@tanstack/react-query"', 'query'],
    ['import "@vector-lab/test-postgres"', 'tool'],
  ])
  deny('tooling/setup.mjs', [['import "../apps/api/test/private.js"', 'boundary']])
  allow('apps/api/test/acceptance.ts', 'import "@vector-lab/test-postgres"')
  allow('packages/three/src/view.ts', 'import * as THREE from "three"')
  allow(
    'apps/web/src/graphics/ModelView.tsx',
    'import scene from "./model.glb?url"; fetch(scene,{signal})',
    'import scene from "./model.glb?url"; const response=await fetch(scene);response.arrayBuffer()',
  )
  deny('apps/web/src/graphics/ModelView.tsx', [['fetch("/api")', 'fetch']])
})

test('工厂产物按查询类型消费，保留合法回调和推断', () => {
  allow(
    query,
    queryImports +
      ';const selected=defineQuery({key, request, select:data=>data.id,enabled:enabled});useQuery(queryOptions(selected))',
    queryImports + ';useQuery(defineQuery({key, request,preset:"manual",staleTime:1,gcTime:100}))',
    queryImports +
      ';useInfiniteQuery(defineInfiniteQuery({key,request, initialPageParam:1,getNextPageParam:p=>p.next}))',
    queryImports + ';useMutation(defineMutation({key, request:{method:"POST", execute:save}}))',
    queryImports +
      ';const scope=[key];defineQuery({key,request,invalidate:[...scope,result.queryKey]})',
    queryImports + ';defineMutation({key,request:{method:"POST",execute:save},invalidate:[key]})',
    queryImports +
      ';useManagedQuery(result,{waitMs:50});loadQuery(client,result,{signal});prefetchQuery(client,result);publicQuery(result,{title:isTitle})',
    queryImports + ';const alias=useQuery; alias(result)',
    queryImports + ';const {useQuery: read}=await import("@tanstack/react-query");read(result)',
    queryImports +
      ';import * as tq from "@tanstack/react-query"; const {useQuery:read}=tq;read(result)',
    queryImports +
      ';const opts={preset:"short" as const}; useQuery(defineQuery({key,request,...opts}))',
  )
  allow(
    'apps/web/src/router.tsx',
    'import {createQueryClient} from "@vector-lab/query"; const client=createQueryClient()',
  )
  allow(
    mutation,
    queryImports +
      '; client.setQueryData(result.queryKey,next);client.invalidateQueries({queryKey:key,exact:true})',
  )
})

test('合法目录内禁止策略覆盖、任意透传、越权调用与缓存旁路', () => {
  deny(query, [
    ['import {QueryClient as Client} from "@tanstack/react-query";new Client()', 'client'],
    ['import * as q from "@tanstack/react-query";const {QueryClient:C}=q;new C()', 'client'],
    ['const {QueryClient:C}=require("@tanstack/react-query");new C()', 'client'],
    ['import {createQueryClient} from "@vector-lab/query";createQueryClient()', 'client'],
    ['export * from "@tanstack/react-query"', 'reexport'],
    ['import {useQuery} from "@tanstack/react-query"; export const raw=useQuery', 'reexport'],
    [
      'import {useQuery} from "@tanstack/react-query"; function run(opts){return useQuery(opts)}',
      'options',
    ],
    ['import {useQuery} from "@tanstack/react-query"; someWrapper(useQuery)', 'reexport'],
    ...[
      'useQuery({queryKey:["x"]})',
      'queryOptions({queryFn:load})',
      'useQuery(result,client)',
      'queryKey("raw")',
      'defineQuery({key, request:load})',
      'defineQuery({key, request, module:"other"})',
      'defineRequest({endpoint:"foo",contract:"v2",execute:load,replay:true})',
      'defineMutation({key,request:{method:"POST",execute:save,retry:1}})',
      'defineMutation({key,request:{method:"POST",execute:save},invalidate:[["raw"]]})',
      'defineQuery({key,request,invalidate:[["raw"]]})',
      'defineQuery({key,request,invalidate:external})',
      'const invalid=[key];invalid.push(["raw"]);defineQuery({key,request,invalidate:invalid})',
      'const invalid=[key];invalid[0]=["raw"];defineQuery({key,request,invalidate:invalid})',
      'defineInfiniteQuery({key,request})',
      'prefetchQuery(client,defineQuery({key,request,preset:"manual",staleTime:1,gcTime:3}))',
      'const send=prefetchQuery;send(client,defineQuery({key,request,preset:"health"}))',
      'publicQuery(defineQuery({key,request,preset:"health"}),{id:validate})',
      'useManagedQuery({...result})',
      'useManagedQuery(result,{retry:3})',
      'const options={signal};loadQuery(client,result,options);options.retry=true',
      'loadQuery(client,unknown)',
      'loadQuery(client,result,{...unknown})',
      'useInfiniteQuery(result)',
      'useMutation(result)',
      'useQuery({...result,retry:5})',
      'const x=result; x.retry=9',
      'delete result.gcTime',
      'Object.assign(result,{staleTime:0})',
      'const x={...result,persist:true}; useQuery(x)',
      'const wrapper=x=>useQuery({...x})',
      'const opts={key,request}; const alias=opts;alias.retry=1; defineQuery(opts)',
      'useQuery(defineQuery({key:["temporary"],request:load}))',
      'defineQuery({key,request,preset:"health",enabled:true})',
      'defineQuery({key,request,preset:"manual",enabled:true,staleTime:5,gcTime:9})',
      'defineQuery({key,request,preset:"manual"})',
      'defineQuery({key,request,preset:"manual",staleTime:0})',
      'defineQuery({key,...untrusted})',
      'defineQuery(unknown)',
      'const props={retryDelay:5}; defineQuery({key,request,...props})',
      ...[
        'queryKey',
        'queryFn',
        'retry',
        'retryDelay',
        'cacheTime',
        'staleTime',
        'gcTime',
        'networkMode',
        'refetchInterval',
        'refetchOnWindowFocus',
        'timeoutMs',
        'refetchOnReconnect',
        'refetchOnMount',
        'persist',
      ].map((k) => 'defineQuery({key,request,' + k + ':0})'),
    ].map((expr) => [queryImports + ';' + expr, 'options']),
    ...[
      'useSuspenseQuery',
      'useSuspenseQueries',
      'useSuspenseInfiniteQuery',
      'usePrefetchQuery',
    ].map((name) => [
      queryImports +
        ';import {' +
        name +
        ' as run} from "@tanstack/react-query";run(defineQuery({key,preset:"health"}))',
      'query',
    ]),
    ['client.prefetchQuery(options)', 'cache'],
    ['const {fetchQuery:f}=client;f(options)', 'cache'],
    ['client.setQueryData(key,next)', 'cache'],
    ['function update({setQueryData:write}){write(key,next)}', 'cache'],
  ])
  deny(mutation, [
    ['client.setQueryData(["raw"],newValue)', 'cache'],
    ['client.invalidateQueries({})', 'cache'],
  ])
  deny('apps/web/src/router.tsx', [
    ['import {HydrationBoundary} from "@tanstack/react-query"', 'query'],
    ['import {createQueryClient} from "@vector-lab/query";createQueryClient({retry:2})', 'client'],
  ])
})

test('只允许开发诊断适配器连接独立调试入口', () => {
  const queryDebug = 'import {previewActivity} from "@vector-lab/query/debug"'
  const panel = 'import {TanstackQueryDevtools} from "@tanstack/query-devtools"'
  const storeDebug = 'import {previewFlag} from "@vector-lab/store/debug"'
  allow('apps/web/src/query-debug.tsx', queryDebug, panel)
  allow('apps/web/src/modules/grid/debug.ts', storeDebug)
  deny('apps/web/src/router.tsx', [
    [queryDebug, 'query'],
    [panel, 'query'],
  ])
  deny('apps/web/src/modules/grid/store.ts', [[storeDebug, 'state']])
})

test('业务端点只接受受控任务参数，传输配置只在装配层可用', () => {
  const head = 'import {getReadiness as probe} from "@vector-lab/api-client";'
  allow(endpoint, head + 'probe({signal,remainingMs:task.remainingMs})', head + 'probe()')
  allow(
    'apps/web/src/transport.server.ts',
    'import {createTransport} from "@vector-lab/http";createTransport({fetch,baseUrl:target})',
  )
  deny(endpoint, [
    ['import {requestJson as send} from "@vector-lab/api-client";send(path)', 'transport'],
    ['import {createTransport} from "@vector-lab/http";createTransport({})', 'transport'],
    [head + 'const invoke=probe;invoke(options)', 'transport'],
    [head + 'probe({...opts})', 'transport'],
    [head + 'probe({remainingMs:999})', 'transport'],
    ['function load({getReadiness:read}){return read({timeoutMs:10})}', 'transport'],
    [head + 'const opts={signal};opts.timeoutMs=55;probe(opts)', 'transport'],
    ...['baseUrl', 'fetch', 'headers', 'timeoutMs', 'credentials', 'redirect'].map((k) => [
      head + 'const opts={' + k + ':bad};probe({...opts})',
      'transport',
    ]),
  ])
})

test('状态层只导出业务接口，受控 Store 实例及其别名均须精确订阅', () => {
  const state = 'apps/web/src/modules/grid/store.ts'
  const setup = 'import {createScopedStore as create} from "@vector-lab/store";'
  const scoped = setup + 'const scope=create({initial:{grid:true}});'
  allow(
    state,
    scoped + 'const select=s=>s.grid;export function useGrid(){return scope.useSelector(select)}',
    scoped + 'const {useSelector:use}=scope;use(s=>{return s.grid})',
    scoped + 'export function useGrid(){return create({initial:defaults}).useSelector(s=>s.grid)}',
    'const local={ useSelector(){} }; local.useSelector()',
  )
  deny(state, [
    [setup + 'export const instance=create({initial:defaults})', 'reexport'],
    [setup + 'export function instance(){return create({initial:defaults})}', 'reexport'],
    [scoped + 'const alias=scope;export default { alias }', 'reexport'],
    [scoped + 'export const useGrid=()=>scope.useSelector(s=>s)', 'selector'],
    [scoped + 'const {useSelector:read}=scope;read()', 'selector'],
    [scoped + 'const get=s=>{return s}; const alias=get; scope.useSelector(alias)', 'selector'],
    [scoped + 'function all(s){return s};scope.useSelector(all)', 'selector'],
  ])
  deny(web, [['import {useAppStore} from "./store";const all=x=>x;useAppStore(all)', 'selector']])
})

test('共享包禁止从 import.meta 读取应用环境，合法的资源 URL 仍可使用', () => {
  const ui = 'packages/ui/src/index.tsx'
  allow(ui, 'export const url=import.meta.url', 'function read(meta){return meta.env}')
  allow(web, 'export const dev=import.meta.env.DEV')
  deny(ui, [
    ['export const value=import.meta.env.VITE_FIELD', 'environment'],
    ['const {env}=import.meta;read(env.FIELD)', 'environment'],
    ['const meta=import.meta;read(meta["env"])', 'environment'],
  ])
})

test('允许 API 装饰器和受控装配，禁止控制器直连、读环境、日志和管线重装', () => {
  allow(
    api,
    'import {Controller,Get} from "@nestjs/common"; @Controller() class Api { @Get() status(){return this.service.status()} }',
    'function run(process,console){ console.log(process.env) }',
  )
  allow('apps/api/src/config.ts', 'export const value=process.env.FIELD')
  allow(
    'apps/api/src/database.ts',
    'import {PrismaClient} from "./generated/prisma/client.js";new PrismaClient()',
  )
  allow(
    'apps/api/src/app.ts',
    'import {installHttp} from "@vector-lab/nest-http";installHttp(app,policy)',
  )
  deny(api, [
    ['import {PrismaClient as db} from "@prisma/client";new db()', 'database'],
    ['import {PrismaClient} from "../generated/prisma/client.js"', 'database'],
    ['class C {read(){return this.prisma.user.findMany()}}', 'database'],
    ['const {env}=process; env.FIELD', 'environment'],
    ['import {env} from "node:process";env.FIELD', 'environment'],
    ['const p=globalThis.process; p["env"].FIELD', 'environment'],
    ['console.log(req)', 'logging'],
    ['import {log as write} from "console";write(req)', 'logging'],
    ['const {error:write}=require("node:console");write(err)', 'logging'],
    ['const requestAlias=req;logger.info(requestAlias)', 'logging'],
    ['app.useGlobalPipes(pipe)', 'pipeline'],
    ['import "@vector-lab/test-postgres"', 'tool'],
  ])
  deny('apps/api/src/app.ts', [
    [
      'import { installHttp as mount } from "@vector-lab/nest-http";mount(app);mount(app)',
      'pipeline',
    ],
  ])
})

test('精确例外绑定路径、诊断、行号、原文和期限，局部关闭仍失败', () => {
  const source = 'fetch(url)'
  const exception = {
    file: web,
    line: 1,
    id: 'fetch',
    owner: '测试',
    reason: '模拟',
    removeWhen: '测试结束',
    expires: '2099-01-01',
    digest: createHash('sha256').update(source).digest('hex'),
  }
  assert.deepEqual(verify(web, source, { exceptions: [exception] }), [])
  for (const change of [
    { file: api },
    { line: 2 },
    { id: 'state' },
    { expires: '2000-01-01' },
    { digest: '0'.repeat(64) },
  ])
    assert.deepEqual(verify(web, source, { exceptions: [{ ...exception, ...change }] }), ['fetch'])
  assert.deepEqual(verify(web, source + '; fetch(url)', { exceptions: [exception] }), [
    'fetch',
    'fetch',
  ])
  const multiline = 'fetch(\n  url,\n  opts,\n)'
  const record = {
    ...exception,
    endLine: 4,
    digest: createHash('sha256').update(multiline).digest('hex'),
  }
  assert.deepEqual(verify(web, multiline, { exceptions: [record] }), [])
  assert.deepEqual(verify(web, multiline.replace('opts', 'other'), { exceptions: [record] }), [
    'fetch',
  ])
  assert.deepEqual(verify(web, multiline, { exceptions: [{ ...record, endLine: 5 }] }), ['fetch'])
  deny(web, [['// eslint-disable-next-line layered/layered-access\nfetch(url)', 'disable']])
})

test('动态入口、间接调用与嵌套解构不能改变授权', () => {
  deny(query, [
    ['import q = require("@tanstack/react-query");q.useQuery({})', 'options'],
    ['import * as q from "@tanstack/react-query";q[choice](opts)', 'dynamic'],
    ['const {useSuspenseQuery:run}=await import("@tanstack/react-query");run({})', 'query'],
    ['import {useQuery as read} from "@tanstack/react-query";read.call(null,opts)', 'reexport'],
    ['const {prefetchQuery:w}=client; w.bind(client)(opts)', 'cache'],
  ])
  deny(web, [
    ['const bound = appStore.setState.bind(appStore);bound(next)', 'state'],
    ['import {useStore} from "./store";useStore()', 'selector'],
  ])
  deny(api, [['const {env:{VALUE}}=process; use(VALUE)', 'environment']])
})

test('工程加载器不能绕过生产入口，受限命名空间不能经异步结果转出', () => {
  for (const file of ['apps/api/src/fixture.cjs', 'tooling/fixture.mjs']) {
    deny(file, [
      ['const load=require;load("semver")', 'dynamic'],
      ['const {require:load}=module;load("semver")', 'dynamic'],
      ['module["require"]("semver")', 'dynamic'],
      ['const lookup=require.resolve;lookup("semver")', 'dynamic'],
      ['const lookup=import.meta.resolve;lookup("semver")', 'dynamic'],
      ['function read(callback){callback("semver")}read(require)', 'dynamic'],
    ])
    allow(
      file,
      'require("node:path")',
      'module.require("node:path")',
      'require.resolve("node:path")',
      'import.meta.resolve("node:path")',
      'function read(require){const custom=require; custom("semver")}',
    )
  }
  deny(api, [
    [
      'import {createRequire} from "node:module"; const load=createRequire(import.meta.url); new (load("pg").Pool)()',
      'loader',
    ],
    ['import tools from "module";tools.createRequire(import.meta.url)("pg")', 'loader'],
    ['process.getBuiltinModule("module").createRequire(import.meta.url)("pg")', 'loader'],
    ['const load=module.require; load("pg")', 'database'],
    ['module["require"]("pg")', 'database'],
  ])
  allow(
    'tooling/package-consumer.mjs',
    'import {createRequire} from "node:module";createRequire(url)',
  )
  deny(query, [
    ['export const raw = import("@tanstack/react-query")', 'reexport'],
    ['export const load = () => import("@tanstack/react-query")', 'reexport'],
    ['async function load(){ return await import("@tanstack/react-query") }', 'reexport'],
    ['forward(import("@tanstack/react-query"))', 'reexport'],
    ['export const raw=require("@tanstack/react-query")', 'reexport'],
  ])
  allow(query, queryImports + '; const q=await import("@tanstack/react-query"); q.useQuery(result)')
})

test('全局对象的默认参数、反射和嵌套解构仍须按实际能力检查', () => {
  deny(web, [
    ['function read(runtime=globalThis){return runtime.fetch("/api")}', 'fetch'],
    ['const read=Reflect.get(window,"fetch");read("/api")', 'fetch'],
    ['Reflect.get(window,unknown)("/api")', 'dynamic'],
    ['const {localStorage:{length}}=window;show(length)', 'storage'],
    ['const {sessionStorage:{getItem:read}}=globalThis;read("value")', 'storage'],
    ['document.defaultView?.fetch("/api")', 'fetch'],
    ['const {defaultView:view}=window.document;view?.localStorage.clear()', 'storage'],
  ])
  allow(web, 'function read(document){ return document.defaultView.fetch() }')
  allow(web, 'function read(runtime={fetch(){}}){ return Reflect.get(runtime,"fetch")() }')
})

test('可以确认本地声明的同名方法不等于 Query 或 Store 方法', () => {
  allow(
    web,
    'function refresh(widget:{refetch():void}){widget.refetch()}',
    'interface Local {setState(value:number):void}; function change(local:Local){local.setState(1)}',
    'function change({setState:write}:{setState(value:number):void}){write(1)}',
    'type Widget={refetch():void}; function run(widget:Widget){ const {refetch}=widget; refetch() }',
    'class View { setState(){} }; const view=new View();view.setState()',
  )
  deny(web, [
    ['function run(widget){widget.refetch()}', 'cache'],
    ['function run(client:QueryClient){client.fetchQuery(opts)}', 'cache'],
    [
      'interface Child extends Store {setState():void}; function run(child:Child){child.setState()}',
      'state',
    ],
    ['class Child extends Store {setState(){} }; new Child().setState()', 'state'],
    ['import {view} from "./store";view.setState(1)', 'state'],
    ['function update({setState:write}){ write(1) }', 'state'],
  ])
})

test('查询键与受控定义的间接修改必须拦截，普通数组不受影响', () => {
  deny(
    query,
    [
      'key[0]="other"',
      'const keys=key; keys.push("raw")',
      'Object.assign(key, replacement)',
      'Reflect.defineProperty(result,"gcTime",{value:100})',
      'const draft={key,request};Reflect.defineProperty(draft,"retry",{value:2});defineQuery(draft)',
      'const alias=result.queryKey;alias.splice(0,1)',
    ].map((source) => [queryImports + ';' + source, 'options']),
  )
  allow(
    query,
    queryImports + ';const copy=[...key];copy.push(1); const opts={};Object.assign(opts,data)',
  )
})

test('变更层的批量过滤器必须限定精确键，不得对前缀或动态范围操作', () => {
  for (const name of [
    'invalidateQueries',
    'removeQueries',
    'setQueriesData',
    'cancelQueries',
    'resetQueries',
  ]) {
    const op = queryImports + ';client.' + name
    allow(mutation, op + '({queryKey:key, exact:true})')
    deny(
      mutation,
      [
        '{queryKey:key}',
        '{queryKey:key,exact:false}',
        '{queryKey:key,exact:unknown}',
        '{queryKey:key,exact:true,predicate:all}',
        '{queryKey:["x"],exact:true}',
      ].map((filter) => [op + '(' + filter + ')', 'cache']),
    )
  }
})

test('不可把受控依赖或可写实例方法转交给其他模块', () => {
  deny('apps/web/src/transport.ts', [
    [
      'import {createTransport} from "@vector-lab/http";export const send=createTransport',
      'reexport',
    ],
    [
      'import {createApiClient} from "@vector-lab/api-client";export default createApiClient',
      'reexport',
    ],
  ])
  const state = 'apps/web/src/modules/grid/store.ts'
  const root =
    'import {createScopedStore} from "@vector-lab/store"; const scope=createScopedStore({initial:{grid:true}});'
  deny(state, [
    [root + 'export const mutate=scope.change', 'reexport'],
    [root + 'const {change:write}=scope; export default {write}', 'reexport'],
    [root + 'scope[method](input)', 'dynamic'],
    [root + 'scope.useSelector(s=>({...s}))', 'selector'],
    [root + 'scope.useSelector(s=>{if (ok) return s;return s.grid})', 'selector'],
    [root + 'scope.useSelector(s=>ok ? s : s.grid)', 'selector'],
    [root + 'scope.useSelector(s=>({data:s}))', 'selector'],
  ])
  allow(
    state,
    root + 'const update=scope.change; export function toggle(){update(s=>{s.grid=!s.grid})}',
    root + 'scope.useSelector(s=>{function local(s){return s};return {grid:s.grid}})',
    root + 'scope.useSelector(s=>ok ? s.grid : s.text)',
  )
})

test('服务端日志检查追踪嵌套原始对象，保留同名局部声明和允许的诊断字段', () => {
  deny(api, [
    ['function run(logger,req){ const data={req}; logger.info(data) }', 'logging'],
    ['function run(logger,request){ logger.info({detail:request.headers}) }', 'logging'],
    [
      'function run(logger,exception){ const copy={...exception}; logger.warn({context:[copy]}) }',
      'logging',
    ],
  ])
  allow(
    api,
    'function useGlobalGuards(){};useGlobalGuards()',
    'function run(logger,req){ logger.info({requestId:req.id,status:200}) }',
    'class Local {useGlobalGuards(){}};new Local().useGlobalGuards()',
  )
  deny(api, [['function setup(app){app.useGlobalGuards(guard)}', 'pipeline']])
})

test('相同文件多次检查不共享管线、待检写入与诊断状态', () => {
  const file = 'apps/api/src/app.ts'
  const logger = 'import {createLogger, consoleSink} from "@vector-lab/logger";'
  allow(file, logger + 'createLogger(policy,consoleSink)')
  deny(file, [[logger + 'forward(policy,consoleSink)', 'reexport']])
  const one = 'import {installHttp} from "@vector-lab/nest-http"; installHttp(app,policy)'
  allow(file, one, one)
  assert.deepEqual(verify(file, one + ';installHttp(other,policy)'), ['pipeline'])
  allow(file, one)
  assert.deepEqual(verify(web, 'fetch(url);fetch(url)'), ['fetch', 'fetch'])
  assert.deepEqual(verify(web, 'fetch(url);fetch(url)'), ['fetch', 'fetch'])
})

test('以真实包入口的完整运行时值集合复核分层策略，错误不输出未知符号', () => {
  const entry = '@vector-lab/http'
  checkLayeredExports(entry, ['HttpError', 'createTransport'])
  for (const values of [
    ['HttpError'],
    ['HttpError', 'createTransport', 'unknownExport'],
    ['HttpError', 'unknownExport'],
    ['HttpError', 'HttpError'],
  ]) {
    assert.throws(
      () => checkLayeredExports(entry, values),
      (error) => error.message.includes('分层策略') && !error.message.includes('unknownExport'),
    )
  }
})

test('缓存方法与底层写入口不能作为回调传出，允许局部别名和数据字段', () => {
  deny(web, [
    ['forward(client.setQueryData)', 'cache'],
    ['const update = client.setQueryData; forward(update)', 'cache'],
    ['const {invalidateQueries:invalidate}=client;export const proxy={invalidate}', 'cache'],
    ['forward(store.setState)', 'state'],
  ])
  allow(mutation, queryImports + ';const update=client.setQueryData;update(key,1)')
  allow(
    query,
    queryImports + ';const values=useManagedQuery(result).data;const selected=values[field]',
  )
  allow(
    web,
    'interface Widget { setState(x:number):void };function local(w:Widget){forward(w.setState)}',
  )
})

test('查询客户端不能取出底层缓存修改、清空或经别名转交，其他容器不受影响', () => {
  const entry = 'apps/web/src/router.tsx'
  const factory =
    'import {createQueryClient} from "@vector-lab/query";const client=createQueryClient();'
  deny(entry, [
    [factory + 'client.getQueryCache().clear()', 'cache'],
    [factory + 'const getter=client.getMutationCache;forward(getter)', 'cache'],
    [factory + 'client.getDefaultOptions().queries.retry=true', 'cache'],
    [factory + 'const reset=client.clear;reset()', 'cache'],
    [factory + 'client[field](input)', 'dynamic'],
    [
      'import type { ManagedQueryClient as Client } from "@vector-lab/query";function drop(c:Client){c.clear()}',
      'cache',
    ],
  ])
  allow(
    entry,
    'const client=new Map(); client.clear()',
    'interface Widget { getQueryCache(): Map<number,string> };function local(w:Widget){w.getQueryCache().clear()}',
    'function local(c:Map<string,unknown>){c.clear()}',
  )
})
