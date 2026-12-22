# 分层迁移核对记录

【商业化方案】先验证现有交付行为，任何一批改变入口时同时复验直接和间接消费者。本记录和本地样例仅供复建，不授予发布、合并或豁免权限。

## 兼容样例

迁移起点包含尚未提交的底座。静态提交不含这批代码。第一次调整锁文件前已保留原输入、成品和本地压缩包，摘要及虚构偏好见 [兼容清单](../tooling/fixtures/layered-baseline.json)。取匹配清单的原始输入到隔离目录，按锁定的 Node 与 pnpm 冻结安装并禁用安装脚本，运行 `pnpm --filter @vector-lab/ui build`。核对 `dist/index.js`、`dist/index.d.ts` 的 SHA-256 和五项导出，路径或内容不符即停止比较。本地副本在已忽略的 `reports/layered-before/`。副本丢失且无匹配输入时不能从新成品反推受审基准。

| 迁移前依赖与位置                                                                                                                                 | 实际消费者、环境与不变量                                                                                                            | 复验入口                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Web 入口、路由与 health.ts 直接使用 QueryClient、QueryObserver，经 api-client 源入口调用 ready                                                   | SSR 与浏览器分开实例。同实例两个并发观察者加第二实例一个观察者合计 2 次传输。失败一次后显式重试合计 2 次。失败不作为成功缓存        | apps/web/tests/health.test.ts、transport.test.ts 与 e2e  |
| graphics/preferences.ts 直接使用 Zustand、Immer、localStorage                                                                                    | CanvasView 在浏览器接管后恢复。v0 visible、v1 grid 的 false 均覆盖默认 true。未来版本只读                                           | graphics.test.ts、grid-hook.test.tsx、e2e/recovery.ts    |
| Web 页面、Loading 和验证页消费 ui 的 Button、ButtonProps、cn、spring、usePrefersReducedMotion，UI 依赖 clsx、tailwind-merge 与宿主 Motion、React | SSR 和浏览器共用 UI，Tailwind 只跨包扫描 ui/dist。CanvasView 和 ModelView 各按需加载自己的渲染器                                    | UI 单测、成品消费、生产与验证构建                        |
| API 入口组装配置、HTTP 管线、健康控制器、数据库适配器                                                                                            | NestJS 进程使用 Prisma 和 pg。离线契约导出注入不联网的替身，PostgreSQL 测试单独启动。dev 和 browser 暂用 API 测试目录中的临时库工具 | API 单测、contract:check、test:integration、test:upgrade |
| 根 CLI 加载配置，ESLint 配置引入私有插件，包内测试声明自己的导入                                                                                 | Node 工程链使用现成 JS 或 JSON，业务库按依赖顺序构建。API 契约核对早于 api-client，应用最后构建                                     | pnpm generate、pnpm check:boundaries、pnpm verify        |

目标包、用途和方向以[全局包清单](../proj-spec/PACKAGES.md)为准。当前 UI 构建去除了模块路径注释，交付 JS 已有变化，必须保留 UI 的补丁变更记录。版本演练验证中文日志与最终交付物，禁止直接修改成品。

## 已切换的消费者

- Web 路由为每个请求装配独立客户端，模块 API 使用已绑定的端点，模块查询层持有 `health/readiness` 定义。路由只交接状态和安全编号。普通公开查询需显式登记投影，当前登记为空。浏览器和 SSR 均验证 3 秒上限，按层记录上游调用、禁用重试和迟到回写。
- 画布在作用域根部共享偏好实例。恢复 v0、v1、v2 或接收其他窗口更新均不写回。偏好只保存网格布尔值，显式恢复默认值仅删除原键。冲突需重新读取，无法观察到的跨窗口竞争仍可能发生。旧版回退用限制为 v1 的适配器夹具验证，未运行旧客户端二进制。
- UI 在构建时只内联 `@vector-lab/motion/presets` 与 `@vector-lab/motion/react` 的必要实现，保留五项公开导出。Web 直接复用私有动效入口。路由任务和滚动键由 `router` 协调，引导、首屏计时和渲染仍在 Web。
- 二维和三维各自加载 `konva`、`three` 中的引擎分包，共用 `hooks` 的容器、像素比和可见性订阅。Web 提供工具栏、偏好与内置 GLB。三个浏览器分别检查原始 HTML、禁脚本、分包延迟、交互和故障恢复。
- API 通过 `nest-http` 接入应用来源、额度、错误和期限策略，以 `logger` 输出白名单事件。Prisma、就绪调度、物理连接和失联复核留在应用。开发、浏览器和集成测试只通过 `test-postgres` 创建隔离实例。
- 迁移前 11 个文件的 41 项临时例外已全部移除。兼容清单保留初始摘要供比较，不能用于重新授权。

## 批次撤回

在工作区外按本批前的同一份输入恢复包、调用方、清单、锁文件、质量检查和 Changesets。丢弃现有依赖目录、缓存、生成物与构建成品，核对每个输入摘要及迁移目录，再冻结安装，运行 `pnpm build`、`pnpm check:boundaries`、`pnpm check:consume`、Web 和 storage 单测、`pnpm test:integration`、`pnpm check:packages`。不能删除用户偏好、降低缓存版本或改写已应用的迁移。

本轮将第 6、7 组连同治理改动作为一个工作区批次。在已构建新包的隔离副本恢复第 5 组的 245 个文件，复验后摘要全部保持原值。原输入目录为本机忽略的 `reports/layered-phase5-inputs/`，清单 SHA-256 为 `0f82eaab5a18de099d3b577382c5a28317342ea7cf0d76ba8d72c4f4b9ef87a3`。这次演练涵盖撤回到第 5 组的实际偏好消费者。更早的 v1 客户端只使用兼容夹具。

## 从干净目录复验

冻结安装并禁用依赖脚本后，先运行 `pnpm check:boundaries`。该命令读取工作区的真实清单、锁和所有消费者，按拓扑准备解析所需的生成物和成品，再执行 ESLint。预提交的格式化目录及最终索引目录会各自安装、生成和检查，首次运行较慢。Knip 对根依赖仅特列由 Python 索引检查直接调用的 lint-staged。

- 私有插件按角色、符号和调用参数拦截违规。[例外表](../packages/eslint-config/exceptions.mjs)必须为空。图检查同时拒绝未登记的 Vite 别名、相对跨包引用、未声明依赖及工具进入运行时。
- Web、API、内部客户端和 UI 通过声明的配置入口继承类型配置。Vitest 由实际使用的包声明。UI 的类型配置、测试依赖、脚本不进入公开清单。开发期间修改共享库后，受影响的应用暂停并按依赖关系重建。失败时修正源文件，监听器会重试。
- `pnpm check:consume` 在工作区外验证 UI、http、api-client、query、storage、store、motion、router、hooks、konva、three、logger、nest-http 和 test-postgres 的成品。可用 `node tooling/consume.mjs --offline --package=api-client` 单独复验内部客户端。旧生成声明的相对路径曾导致 NodeNext 无法解析，现由契约生成器显式保留 JS 扩展名。NodeNext 和 Bundler 均开启声明检查，Node ESM 另外执行运行时验证。
- 查看[依赖审核](./SUPPLY.md)中的分发范围。真实 UI 归档由 npm 和 pnpm 分别安装，分别记录两端的实际组件和摘要。打包前从源码独立复建两个动效入口及 UI，对照成品与归档的实现和声明，消费后供应链检查重新复建。

## 两轮复核对照

以下编号分别对应设计中的[首轮 14 项](../openspec/changes/archive/2026-12-22-standardize-layered-packages/design.md#评审项与验收对应表)和[实施前 12 项](../openspec/changes/archive/2026-12-22-standardize-layered-packages/design.md#实施前复审与验收)。共六份规格、42 项要求、112 个场景。表中列出主要复验入口，外部证据按下文单独判断。

| 规格                      | 首轮       | 实施前     | 复验入口                                                                                                                                                                                             |
| ------------------------- | ---------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| package-architecture      | 1、4、6、7 | 1、3、4、5 | 工作区依赖顺序、隔离成品消费、UI 清单、双端安装、复建和[独立升版重放](../ops/check_ui_version.py)                                                                                                    |
| package-enforcement       | 2、3、5    | 2、8       | [ESLint 正反例](../packages/eslint-plugin/index.test.mjs)、[图检查](../tooling/boundaries.test.mjs)、索引、混合推送、完整父历史及[受保护输入](../tests/test_workflow_gate.py)                        |
| typed-data-access         | 8、9、10   | 6、9、10   | http、api-client、query 单测和 [Web 传输](../apps/web/tests/transport.test.ts)、[真实上游故障](../e2e/recovery.ts)                                                                                   |
| state-persistence         | 11         | 12         | storage、store 单测以及 [网格偏好](../apps/web/tests/grid-hook.test.tsx) 的恢复、跨窗口冲突与未来版本保护                                                                                            |
| web-package-boundaries    | 12         | 11         | [导航与发头前后异常](../e2e/navigation.ts)、[原始页面和分包](../e2e/chunks.ts)、[不同输入](../e2e/interaction.ts)、[资源回收](../e2e/resources.ts)                                                   |
| server-package-boundaries | 13、14     | 7          | [真实 HTTP](../apps/api/test/api.test.ts)、[数据库观察](../apps/api/test/probes.integration.test.ts)、[迟到通知和归还](../apps/api/test/recovery.test.ts)、[迁移对照](../apps/api/test/migration.ts) |

## 各批次独立判据

待消费记录包括[产品修复](../.changeset/application-probes.md)、[内部客户端迁移](../.changeset/internal-client.md)、[UI 制品修复](../.changeset/ui-build-metadata.md)、[上轮复核](./LAYERED_REVIEW.md)新增的[应用修正](../.changeset/layered-corrections.md)、[内部包修正](../.changeset/layered-packages.md)和[本轮复验](./LAYERED_ENFORCEMENT_REVIEW.md)新增的[分层检查与运行时修正](../.changeset/layered-enforcement.md)。在隔离副本演练，应用同升至 0.1.1，内部客户端升至 0.2.0，UI 独立升至 0.1.1，查询、状态、存储、三维、Nest HTTP 和两项 ESLint 包升至 0.1.1。演练验证待消费记录、消费后的重放、产物和中文日志。真实工作区的版本号不变。

- 标题、纯静态、封装检查分别按 LEGACY_TITLES、STATIC_BASE、LAYERED_BASE 的完整提交可达性判定。三者初始均指向 `f44aba5a726bb8277002524019894b154de92c91`，互不推导。它们不提供契约或迁移基准。
- 对实际集成目标执行[独立验证](../ops/README.md#集成前验证)。候选、任一父系或引用目标变化均重新计算。仅允许没有相关历史的 dev 首候选做无旧版演练。后续需要同源、严格祖先、同时具备契约和迁移的独立受审版本。
- 静态工作流的 workspace、compatibility、static-build 由独立策略核对。保护三个工作流、根入口和锁、配置、依赖清单、规则与例外、钩子、ops、tooling、契约生成器、临时数据库工具、验证脚本、测试和夹具。迁移验证和探测容量验证都必须出现在本次集成测试报告，缺少或跳过任意一组均拒绝。以独立检出的核验器与经审查的执行链摘要为准。检查被替换、输入变化、新增入口、来源错配、未完成、超期或换次重跑均要求复核。视觉基准另按同一平台与环境匹配，变动须人工核准。
- UI 升版影响由独立受审版本与评审结果决定，使用 `pnpm check:ui-version` 验证待消费与已消费两种阶段。根 `pnpm verify` 不提供独立基准或版本审批。演练时使用第 5 组 UI 输入、临时版本历史和本轮记录。
- 公开候选按独立本机策略复核来源、双端实际解析、最终压缩包摘要、内容和有效期。CI 成功不授权发包。未取得要求的独立依据时仅可本地演练，停止相应集成或交接。

原底座的 3.11 仍需独立契约与真实升级基准，4.5 仍需实机布局及输入证据，4.12 仍需辅助技术与人工可访问性复核，8.4 仍需固定平台的视觉批准。本次不得用模拟数据补签。
