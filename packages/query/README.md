# @vector-lab/query

应用装配层用 `createQueryClient({ classify })` 创建客户端。每个 SSR 请求使用独立实例并在结束时调用 `disposeQueryClient(client)`。浏览器在同一作用域内复用实例，切换身份前先销毁原实例。状态只存在内存中。分类器接收受控错误，返回 `kind`、可用的 `status` 和解析后的最早重试时间 `retryAt`（毫秒时间戳）。不提供分类器时不会自动重试。Web 通过装配层识别受控的 API 错误，仅普通、显式允许安全重放的请求可重试。健康探测仍为单次请求。

## 模块读取

```ts
const key = queryKey('catalog', 'item', 'detail', 'public', { slug })
const request = defineRequest({
  endpoint: 'itemDetail',
  contract: 'v1',
  parser: 'item-v1',
  execute: itemEndpoint(api, slug),
  method: 'GET',
  replay: true,
})
const detail = defineQuery({ key, request, select: (item) => item.title })
```

- 键包含所有影响结果的参数，使用非敏感的作用域名称。对象参数按字段名规范化。省略操作和作用域等价于 `read`、`public`。禁止传入凭据和可识别个人的信息。
- `endpoint` 标识端点，`contract` 标识数据契约，解析标识 `parser` 默认沿用 `contract`。改变解析或分页语义时同步更新对应标识。同一实例同一键只允许一组资源策略，首次登记即绑定读取实现。后续相同标识的函数引用变化不能替换原实现，选择器和等待期限独立。
- 业务 API 层提供 `execute`。向类型化端点原样传递任务的 `signal` 和 `remainingMs`。仅声明可安全重放的 GET 能按策略重试。普通任务上限 15 秒，`budgetMs` 只能缩短共享期限。
- 组件用 `useQuery(queryOptions(detail))`。独立等待可用 `useManagedQuery(detail, { signal, waitMs })`。路由用 `loadQuery(client, detail, { signal, waitMs })`，预取用 `prefetchQuery(client, detail, { signal })`。这些入口共用原始缓存，等待或选择只影响对应使用方。任务错误按 `QueryTaskError.kind` 区分取消、超时、定义冲突和参数无效。
- 默认预设 `short`，其余自动预设为 `realtime`、`normal`、`long`、`static`。`manual` 必填 `staleTime` 和 `gcTime`。`health` 最长 3 秒，零重试。后两者都只用 `loadQuery` 显式触发，禁止自动预取和 Suspense。
- 分页用 `defineInfiniteQuery` 声明 `initialPageParam` 和 `getNextPageParam`，由 `useInfiniteQuery` 消费。工厂生成独立分页键，读取函数通过 `pageParam` 得到当前页参数。

## 变更

`useMutation(defineMutation({ key, request, invalidate }))` 中的键标识业务动作，`request` 指定 `method`、`execute` 及可选的 `target`。同一实例的在途同键动作只执行一次，不同内容会报冲突。仅在绑定目标后才可提供 `optimistic` 和 `commit`。成功后只更新目标并精确失效指定键。同一目标允许不同动作并行。失败时只回滚到已确认的快照，再核实目标。较早的成功响应不能改写较新的成功，但仍须失效自己声明的其他键。结果未知时由业务核实，写操作不会自动重放。

## 公开数据交接

默认没有可交接记录。模块可用 `publicQuery(detail, { title: validateTitle })` 登记公开对象的必要字段。每个校验器从未知值重建允许的值，非法时返回 `undefined` 或抛错。嵌套对象同样须按字段投影。接管后的对象须满足原始数据契约，未交接字段应为可选项。

应用只向路由安全序列化器提供 `dehydratePublic(client, rules)` 的输出。浏览器在首次读取前以相同规则调用 `hydratePublic(client, payload, rules)`。两端都验证规范化键和字段，沿用原更新时间。健康查询、未登记资源、私有作用域、变更、在途与错误记录均不得进入载荷。禁止直接输出缓存或把 JSON 拼入脚本。

## 验证

开发适配器按需加载独立入口 `@vector-lab/query/debug`。用 `previewActivity(source)` 创建隔离副本，向面板只传副本的 `client` 和 `onlineManager`。通过 `watch(close)` 订阅，并在卸载时调用返回的清理函数。副本不含请求键、错误或原始结果，无法构造独立的联网管理器时不启用。升级 TanStack 时复测面板的离线开关和应用真实请求。

在仓库根目录运行 `pnpm --filter @vector-lab/query typecheck`、`pnpm --filter @vector-lab/query test`、`pnpm --filter @vector-lab/query build` 和 `node tooling/consume.mjs --package=query`。
