import { posix } from 'node:path'

export const official = new Set(['@tanstack/react-query', '@tanstack/query-core'])
export const query = '@vector-lab/query'
export const apiClient = '@vector-lab/api-client'
export const store = '@vector-lab/store'
export const factories = new Map([
  ['defineQuery', 'query'],
  ['defineInfiniteQuery', 'infinite'],
  ['defineMutation', 'mutation'],
])
export const consumers = new Map([
  ['queryOptions', 'query'],
  ['useQuery', 'query'],
  ['useInfiniteQuery', 'infinite'],
  ['useMutation', 'mutation'],
])
export const serverRoles = new Set(['api', 'api-entry', 'api-config', 'database'])
export const moduleRoles = new Set(['query', 'mutation'])
const assembly = new Set([
  'createQueryClient',
  'disposeQueryClient',
  'dehydratePublic',
  'hydratePublic',
])
export const reads = new Set(['loadQuery', 'useManagedQuery', 'prefetchQuery', 'publicQuery'])
export const endpoints = new Set(['getReadiness', 'getLiveness'])
const queryCalls = new Set([
  ...factories.keys(),
  ...assembly,
  'queryKey',
  'defineRequest',
  ...reads,
])

export const messages = {
  role: '无法识别文件职责。请先在分层策略中登记具体位置。',
  dynamic: '无法静态确定受限模块或成员。请改用明确的公开入口。',
  boundary: '不能跨包深引源码、成品或应用测试。请使用已声明的包入口。',
  reexport: '禁止转出受限符号。请只导出业务 Hook、动作或受控接口。',
  tool: '运行时代码不能依赖测试工具。请移至隔离测试或开发脚本。',
  loader: '运行时代码禁止借用 Node 模块加载器。请从声明的公开入口静态导入。',
  fetch: '禁止直接发请求。请使用模块 API 的已绑定端点。',
  transport: '禁止获取通用请求器或覆盖传输。请由装配层绑定目标、凭据和预算。',
  api: '业务端点仅供模块 API 和传输装配调用。请通过业务 Hook 访问数据。',
  client: '禁止自行创建或重配查询客户端。请在应用入口调用 @vector-lab/query 工厂。',
  query: '请在模块查询层使用与 @vector-lab/query 定义及预设匹配的官方接口。',
  options: '查询键、请求与资源策略必须来自受控工厂。请只传入预设允许的选项。',
  cache: '请通过共享任务协调读取和重验，仅在变更层按已声明的键更新缓存。',
  state: '禁止直用状态库或修改全局实例。请通过 @vector-lab/store 定义选择器和动作。',
  selector: '禁止订阅整个 Store。请传入精确选择器。',
  storage: '禁止访问原始存储。请在持久化适配器中使用 @vector-lab/storage。',
  style: '请复用 @vector-lab/ui 的 cn 组合类名。',
  graphics: '渲染器仅供对应的图形包使用。请按需加载受控场景入口。',
  database: '数据库驱动和 Prisma 仅供数据库适配器使用。请通过注入的服务访问数据。',
  environment: '禁止直接读取环境。请通过配置入口校验并注入必要参数。',
  pipeline: '全局管线由 API 入口统一装配一次。请使用 @vector-lab/nest-http。',
  logging: '禁止输出原始请求、异常或直接写日志。请通过受控 logger 记录白名单字段。',
  disable: '禁止局部关闭分层检查。请修正调用或登记受审的限期例外。',
}

function restrictedPackage(name, role, owner) {
  switch (name) {
    case 'http':
      if (owner !== 'api-client' && role !== 'transport') return 'transport'
      break
    case 'api-client':
      if (!['endpoint', 'transport'].includes(role)) return 'api'
      break
    case 'query':
      if (!moduleRoles.has(role) && role !== 'web-entry') return 'query'
      break
    case 'store':
      if (role !== 'state') return 'state'
      break
    case 'storage':
      if (role !== 'persistence') return 'storage'
      break
    case 'konva':
    case 'three':
      if (role !== (name === 'konva' ? 'graphics-2d' : 'graphics-3d')) return 'graphics'
      break
    case 'test-postgres':
      return 'tool'
    case 'nest-http':
      if (role !== 'api-entry') return 'pipeline'
      break
    case 'logger':
      if (role !== 'api-entry') return 'logging'
      break
  }
}

// Keep import classification independent of ESLint, so the graph pass can also
// check the final target after resolving a path alias or following a barrel.
export function forbiddenImport(specifier, { role, file, owner }) {
  if (typeof specifier !== 'string') return 'dynamic'
  const name = specifier.replaceAll('\\', '/').split('?')[0]
  const relative = name.startsWith('.') || name.startsWith('/')
  if (relative) {
    const target = posix.normalize(posix.join(posix.dirname(file), name))
    const home = file.match(/^(?:apps|packages)\/[^/]+\//)?.[0]
    if ((home && !target.startsWith(home)) || (!home && /^(?:apps|packages)\//.test(target)))
      return 'boundary'
    if (
      (!['tool', 'test'].includes(role) && /^apps\/[^/]+\/(?:tests?|scripts)\//.test(target)) ||
      /\b(?:src|dist)\/\.\.\//.test(name)
    )
      return 'boundary'
    if (
      /(?:^|\/)generated\/prisma(?:\/|$)/.test(name) &&
      !['tool', 'test', 'database'].includes(role)
    )
      return 'database'
    return
  }
  const [scope, pkg, access] = name.split('/')
  if (scope === '@vector-lab' && (access === 'src' || access === 'dist')) return 'boundary'
  if (['test', 'tool'].includes(role)) return
  if (
    owner === 'ui' &&
    pkg === 'motion' &&
    scope === '@vector-lab' &&
    !['@vector-lab/motion/presets', '@vector-lab/motion/react'].includes(name)
  )
    return 'boundary'
  if (name === '@vector-lab/store/debug')
    return file === 'apps/web/src/modules/grid/debug.ts' ? undefined : 'state'
  if (['@vector-lab/query/debug', '@tanstack/query-devtools'].includes(name))
    return file === 'apps/web/src/query-debug.tsx' ? undefined : 'query'
  if (['module', 'node:module'].includes(name)) return 'loader'
  if (scope === '@vector-lab') return restrictedPackage(pkg, role, owner)
  if (['zustand', 'immer'].includes(scope) && owner !== 'store') return 'state'
  if (['clsx', 'tailwind-merge'].includes(scope) && owner !== 'ui') return 'style'
  if (['konva', 'react-konva'].includes(scope) && owner !== 'konva') return 'graphics'
  if (['three', '@react-three'].includes(scope) && owner !== 'three') return 'graphics'
  if (['pg', '@prisma', 'prisma'].includes(scope) && role !== 'database') return 'database'
  if (['axios', 'node-fetch', 'undici', 'cross-fetch', 'ky', 'superagent'].includes(scope))
    return 'fetch'
  if (
    ['node:http', 'node:https', 'http', 'https'].includes(scope) &&
    !serverRoles.has(role) &&
    owner !== 'nest-http'
  )
    return 'fetch'
  if (scope === '@tanstack' && /^(?:react-query|query-core)/.test(pkg) && owner !== 'query') {
    if (!moduleRoles.has(role) && role !== 'web-entry') return 'query'
    if (!official.has(name)) return 'query'
  }
}

// 受控包根入口的运行时值。独立消费检查从实际安装包和声明反向校验。
const restrictedExports = new Map([
  [query, new Set([...queryCalls, 'presets', 'QueryTaskError'])],
  [apiClient, new Set(['ApiError', 'createApiClient', ...endpoints])],
  [store, new Set(['createScopedStore'])],
  ['@vector-lab/http', new Set(['createTransport', 'HttpError'])],
  [
    '@vector-lab/storage',
    new Set(['createStorage', 'memoryStorage', 'localStorageArea', 'sessionStorageArea']),
  ],
  ['@vector-lab/nest-http', new Set(['installHttp'])],
  ['@vector-lab/logger', new Set(['createLogger', 'consoleSink'])],
])

export function checkLayeredExports(entry, names) {
  const expected = restrictedExports.get(entry)
  if (
    expected &&
    (expected.size !== names.length ||
      new Set(names).size !== names.length ||
      names.some((name) => !expected.has(name)))
  )
    throw new Error(entry + ' 运行时导出与 ESLint 分层策略不一致，请复核入口授权及测试')
}

export function restrictedSource(name) {
  return official.has(name) || restrictedExports.has(name)
}

export function restrictedFunction(source, name) {
  if (official.has(source)) return consumers.has(name)
  if (source === query) return queryCalls.has(name)
  return restrictedExports.get(source)?.has(name) && !['ApiError', 'HttpError'].includes(name)
}

export function forbiddenSymbol(source, name, role) {
  if (official.has(source)) {
    if (name === 'QueryClient') return 'client'
    if (role === 'web-entry' && name === 'QueryClientProvider') return
    if (!moduleRoles.has(role) || !consumers.has(name)) return 'query'
  }
  if (source === query && queryCalls.has(name)) {
    if (assembly.has(name) && role !== 'web-entry') return 'client'
    if (!assembly.has(name) && !moduleRoles.has(role)) return 'query'
  }
  if (source === apiClient && role === 'endpoint' && name !== 'ApiError' && !endpoints.has(name))
    return 'transport'
}
