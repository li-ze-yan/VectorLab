# 分层调用检查

工作区私有 ESLint 插件，直接加载 ESM 文件。运行时只使用 Node 内建模块和 ESLint 提供的语法树及词法作用域。无需编译或加载应用构建成品。开发测试依赖由本包声明。

共享配置注册 `layered/layered-access` 为错误。插件的 `roles` 和 `roleFor(file)` 以工作区相对路径识别文件职责，后匹配的具体位置优先。路径只决定可用能力，规则还要核对导入来源、调用位置和实际参数。跨文件的路径映射、依赖声明、重导出链与产物另由图检查和独立消费验收覆盖。

## 规则入口

`index.mjs` 只为每个文件组装一次检查和分派节点。各模块共用 `symbols.mjs` 的词法绑定和引用缓存，跨文件不保留待检输入、诊断或管线安装记录。

| 模块                 | 负责内容                                               |
| -------------------- | ------------------------------------------------------ |
| `roles`、`policy`    | 文件职责、包与符号授权、诊断文案                       |
| `diagnostics`        | 规则元数据、局部关闭、精确例外与诊断去重               |
| `modules`、`runtime` | 加载、导入、转交受限能力，以及网络、存储和环境访问     |
| `inputs`、`options`  | 对象和数组来源、间接修改，以及工厂参数、端点和缓存范围 |
| `state`、`server`    | 写入和整库订阅，以及服务端数据库、日志与管线           |

修改受控包入口时同步复核符号授权和调用方。独立消费检查比对已安装成品的运行时值、两种解析模式下的声明和 `checkLayeredExports` 的受控根入口清单。纯类型与独立调试子入口按各自的声明和路径检查，不混入根入口值集合。

## 查询与传输

以下片段是规则测试使用的接口约定。查询包迁移时须同时核对实际导出和所有调用方。

```ts
import { defineQuery, defineRequest, queryKey } from '@vector-lab/query'
import { useQuery } from '@tanstack/react-query'

const key = queryKey('system', 'status')
const request = defineRequest({ endpoint: 'status', contract: 'v1', execute: load })
const status = defineQuery({ key, request, preset: 'short', select: pickStatus })
const result = useQuery(status)
```

- 普通读取、无限分页和变更分别使用 `defineQuery`、`defineInfiniteQuery` 和 `defineMutation`。手动查询须同时给出 `staleTime` 与 `gcTime`。健康和手动查询不能自动启用。当前未授权 Suspense 查询。
- `useQuery({ ...status, retry: 2 })`、`client.prefetchQuery(status)`、任意选项透传以及修改定义均失败。路由和预取使用共享协调器。只有变更层可按工厂生成的键精确更新缓存。批量方法的过滤器只接受 `{ queryKey: key, exact: true }`。
- 传输装配层绑定目标、请求器和可信头。业务 API 层只调用获准端点，健康端点可转交任务的取消信号及剩余时间。注入 `baseUrl`、`headers`、`fetch` 或 `timeoutMs` 均失败。静态检查不能替代工厂和端点对动态输入的运行时校验。

## 验证

在工作区根运行 `node --test packages/eslint-plugin/*.test.mjs`，再执行 `pnpm exec eslint . --max-warnings 0`。测试逐项核对错误标识与位置，也覆盖合法调用和同名局部变量。

现有例外清单必须保持为空。历史迁移机制由共享配置逐条传入。必须同时匹配路径、诊断、起止行和完整调用所在行的 SHA-256，注明维护者、原因、到期日期及移除条件。日期按 UTC 零时失效。迁移时删除对应记录并补测旧入口确实被阻断。禁止批量放宽路径或自动刷新摘要。
