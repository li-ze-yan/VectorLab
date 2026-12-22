# @vector-lab/api-client

内部客户端以生成的 OpenAPI 类型约束手写健康探测端点。受信装配层用 `createApiClient()` 创建同源代理客户端。服务端每个请求独立创建实例并传入受信 `baseUrl`。只允许直连实例携带装配层给出的 SSR 身份与客户端标识，公开代理不传入身份头。

```ts
import { createApiClient } from '@vector-lab/api-client'

const client = createApiClient()
const result = await client.getReadiness({ signal, remainingMs: 2500 })
```

业务模块只接收已绑定的 `getLiveness` 和 `getReadiness`。调用时仅接受任务信号和剩余时间，探测最多 3 秒且不重试。顶层同名导出固定走同源代理。HTTP 200 必须为 `ok`，直连只允许就绪探测返回合约内的 503。代理两端点均可返回 503。所有结果都校验请求编号、JSON 类型、缓存策略和正文。错误使用 `ApiError.kind` 和安全字段，原始正文、响应头与异常不进入页面。

在 API 中维护 OpenAPI 声明。执行 `pnpm --filter @vector-lab/api contract:update` 重新生成快照和类型，禁止手改生成物。`pnpm generate` 按依赖顺序构建并核对一致性。运行 `pnpm --filter @vector-lab/api-client test` 验证探测、普通接口错误、装配隔离和状态分类。
