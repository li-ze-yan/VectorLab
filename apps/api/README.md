# Vector Lab API

NestJS 在本机回环地址提供服务。浏览器访问同源 `/api`，Web 的服务端渲染按配置直连 API。开发环境使用 PostgreSQL 17。所有真实连接、凭据及部署信息均只在本机维护，遵守[项目规则](../../proj-spec/PROJECT_RULES.md)。

## 启动

在根目录按锁文件安装依赖，执行 `pnpm generate`。选择一个独立的开发库。

- 使用 Compose 时，先在当前终端设置临时开发密码 `POSTGRES_PASSWORD`，再执行 `docker compose up -d --wait postgres`。服务仅绑定回环地址。默认用户和数据库均为 `vector_lab`，宿主端口默认 55432，可用 `POSTGRES_PORT` 指定。凭据仅在首次初始化数据卷时生效。`docker compose down` 保留数据卷。
- 使用已有本机 PostgreSQL 17 时，使用独立开发库及对应权限的本机账户。不要指向已有业务库或共享环境。

仅为 API 进程设置 `DATABASE_URL`，使用 PostgreSQL 连接 URI，密码中的保留字符按 URI 规则编码。数据库超时由 `DB_TIMEOUT_MS` 统一管理，连接串不得覆盖建连、查询、会话和池策略，包括 `connect_timeout`、`connectionTimeoutMillis`、`statement_timeout`、`idle_session_timeout`、`idle_in_transaction_session_timeout`、`query_timeout`、`max`、`application_name`、`replication`、`pipeline` 与 `options`。通过父进程传入配置时确保 Web 不继承数据库凭据。运行 `pnpm --filter @vector-lab/api db:migrate` 应用现有迁移，再执行 `pnpm --filter @vector-lab/api dev`。首版无业务表，也可用 `pnpm --filter @vector-lab/api build` 和 `pnpm --filter @vector-lab/api start` 验证编译结果。

## 运行参数

除数据库连接外，其余均有默认策略。参数不合规时拒绝启动，日志只报告字段和安全原因。

| 参数                                     | 默认值及用途                                                                                                      |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `PORT`                                   | 3001，API 本机监听端口                                                                                            |
| `REQUEST_TIMEOUT_MS`、`DRAIN_TIMEOUT_MS` | 2500、5000，读取请求体与控制器处理共用的期限、停机排空期限                                                        |
| `DB_TIMEOUT_MS`、`READY_QUEUE_MS`        | 750、100，数据库获取连接或查询的各阶段期限、就绪排队上限。两倍数据库期限加排队时间须小于请求期限                  |
| `DB_POOL_SIZE`                           | 5，至少 2 个连接。外部就绪探测至多占用池大小减一，队列同样有界                                                    |
| `BODY_LIMIT_BYTES`                       | 65536，JSON 请求体上限                                                                                            |
| `PUBLIC_LIMIT`、`SSR_LIMIT`              | 120、360，每分钟普通请求的单来源上限、可信 SSR 总上限。SSR 分访客另计单来源额度。未匹配路由或请求体无效也计入额度 |
| `SSR_TOKEN`、`MONITOR_TOKEN`             | 可选且必须不同，各为 16 至 256 个可打印非空白 ASCII 字符。未配置时不授予相应身份                                  |

仅本机可信调用可获得独立配额。SSR 需同时提供 `X-SSR-Token` 和由服务端确定的匿名 `X-Client-ID`，内部探测提供 `X-Monitor-Token`。外部入口必须清除内部标记，禁止把浏览器自报的标记或转发头视为可信来源。探测不共享普通访问额度。两种探测的 JSON 响应都须携带 `Cache-Control: no-store` 和格式有效的 `X-Request-ID`。客户端拒绝缺少这些头、媒体类型错误或状态与正文不匹配的响应。

- `GET /api/health/live` 仅检查进程响应。
- `GET /api/health/ready` 通过 Prisma 限时查询 PostgreSQL。配置有效但数据库晚启动时存活返回 200，就绪返回 503。数据库恢复后同进程可重新就绪。响应禁止缓存，诊断仅通过请求编号关联。

### 故障容量与诊断

每个实例按 `DB_POOL_SIZE + 1` 规划连接，默认 6 条。池内为内部探测保留一个名额，池外最多一个复核任务。按实例数预留数据库总容量，另计运维与测试观察连接。使用直连或保留物理会话身份的接入方式，复核与查询必须指向同一 PostgreSQL 实例。

客户端断开、驱动超时和语句终止分别记录。可疑连接先销毁并保留名额，独立复核从 `pg_stat_activity` 确认原后端已退出后再归还。PID 被复用时宁可推迟恢复。全池失联仍可响应存活，复核失败退避重试，停机取消。复核侧的空闲和语句期限均取数据库期限与 500 毫秒中的较小值。下一次复核至少间隔三倍该期限加 250 毫秒，并另计失败退避。探测连接在池内空闲 10 秒后回收，服务端再以 15 秒空闲上限回收半开会话。等待间隔不作为探测名额已释放的证据。生产环境还须在数据库或连接代理设置实际并发配额，不能仅依赖进程内计数保证网络分区期间的物理连接上限。

请求管线由 `@vector-lab/nest-http` 注册一次，API 注入来源、配额和失败映射。普通请求读取正文超限返回 408，控制器使用剩余时限，超限返回 504。带正文帧的探测在解析前按普通配额拒绝。空探测不解码正文。日志经 `@vector-lab/logger` 只保留受审事件、状态、请求编号及允许的诊断字段。

## 契约与验收

以下脚本使用 `pnpm --filter @vector-lab/api <脚本名>` 执行。

| 脚本                                     | 作用                                                                                                                         |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `generate`                               | 从 Prisma 模型生成客户端，独立导出 OpenAPI，重生成类型并逐文件核对受版本管理的快照和类型。无需常驻服务、个人数据库或私有配置 |
| `contract:update`                        | 有意修改接口后更新 `openapi.json` 和内部客户端类型，须评审差异后再接受                                                       |
| `contract:compat <已受审的完整提交编号>` | 从受审提交独立读取既有契约和迁移清单。保守比对既有操作、复用定义、全局安全要求和服务地址，允许新增路径及追加迁移             |
| `test`                                   | 执行隔离路由、配置、请求、限流、停机和兼容性测试。测试路由不进入应用                                                         |
| `test:integration`                       | 在隔离临时集群验证真实查询、容量、恢复、迁移升级、重放及漂移。设置 `REVIEWED_CONTRACT_SHA` 后额外验证指定旧提交的实际迁移    |
| `test:upgrade`                           | 单独验证指定旧提交到候选版本的迁移升级，未设置 `REVIEWED_CONTRACT_SHA` 时失败                                                |

【商业化方案】断网生成前，准备锁文件对应的 pnpm 缓存和受信来源的本平台 Prisma Schema Engine。仅使用 `pnpm install --offline --frozen-lockfile --ignore-scripts` 不能保证首次执行 `prisma generate` 时已有引擎。核对引擎的 `--version` 输出与锁文件中 `@prisma/engines-version` 的提交号一致，再由本机设置 `PRISMA_SCHEMA_ENGINE_BINARY` 指向该文件，执行根目录的 `pnpm generate`。无需设置数据库连接或启动服务。不要把引擎和本机路径提交到仓库。

首版 `openapi.json` 为候选基准。维护者评审快照及对应完整来源提交后，由独立流程提供 `REVIEWED_CONTRACT_SHA`。该提交必须是候选提交的严格祖先，要求完整历史、与本仓库对象格式一致的完整提交编号，以及常规文件形式的契约、模型和迁移。`contract:compat` 可以从此变量读取编号，若同时提供命令参数，两者必须一致。缺少基准时，仅有首版模拟结果，无法据此批准发布。

数据库测试需要非特权用户及 PostgreSQL 17 的 `initdb`、`pg_ctl`、`pg_dump`，可用 `PG_BIN` 指定工具目录。测试创建独立临时集群，结束后清理。首版分别用隔离 Git 夹具模拟空迁移和已有数据的旧版。升级前核对迁移顺序、摘要、数据库中的应用记录及旧版模型。升级后与另一空库重放结果核对 Prisma 模型、约束和完整结构，并用虚构数据检查升级效果。夹具不写入应用迁移或开发库。
