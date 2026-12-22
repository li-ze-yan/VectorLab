# 分层封装复验与 ESLint 职责拆分

【商业化方案】本轮对照[原提案](../openspec/changes/archive/2026-12-22-standardize-layered-packages/proposal.md)、[设计](../openspec/changes/archive/2026-12-22-standardize-layered-packages/design.md)、[实施任务](../openspec/changes/archive/2026-12-22-standardize-layered-packages/tasks.md)和[全局规则](../proj-spec/PROJECT_RULES.md)。检查范围包括 dev 上相对 `f44aba5a726bb8277002524019894b154de92c91` 的已跟踪修改及新增文件。该基点只标识原有历史，工作区复验不能代替发布审批。

## Standards

1. **维护性判断，已处理。** [上轮第 6 项](./LAYERED_REVIEW.md#standards)指出同一文件同时负责多类策略。[入口](../packages/eslint-plugin/index.mjs)由 357 行缩至 61 行，只创建文件上下文和分派语法节点。各检查共享一次词法解析，按文件隔离诊断、待检输入和管线记录。[职责表](../packages/eslint-plugin/README.md#规则入口)列出模块与扩展位置。保留 `layered/layered-access`、既有诊断标识和配置方式。新增模块纳入[独立检查策略](../ops/workflow_gate.py)，[清单测试](../tests/test_workflow_gate.py)检查遗漏。
2. **高，受限能力外传与整库订阅，已修复。** 按[包职责 §3](../proj-spec/PACKAGES.md#3-谁可以直接调用底层库)，[模块检查](../packages/eslint-plugin/modules.mjs)追踪装配工厂、作用域和方法的转交。[状态检查](../packages/eslint-plugin/state.mjs)识别别名、条件分支、对象展开和嵌套返回中的整库值。保留业务动作、字段选择器和同名本地方法。
3. **高，缓存和参数越权，已修复。** 按[强制检查第 2、3 项](../proj-spec/QUALITY.md#分层封装的强制检查)，[输入追踪](../packages/eslint-plugin/inputs.mjs)收集调用前后的数组和对象改写。[调用检查](../packages/eslint-plugin/options.mjs)拦截转交底层写方法、取得原始缓存和清空可识别的查询客户端。批量过滤器要求工厂键及 `exact: true`，补上原来放行前缀匹配、反而拒绝精确匹配的缺口。普通容器不受影响。
4. **高，服务端日志与管线，已修复。** 按[服务端边界](../openspec/changes/archive/2026-12-22-standardize-layered-packages/specs/server-package-boundaries/spec.md)，[服务端检查](../packages/eslint-plugin/server.mjs)拦截将可追踪的原始请求、请求头或异常嵌入对象及数组写入日志。合法日志接收器只在对应工厂参数放行。局部同名函数与实际全局管线安装分别判断。运行时仍执行日志白名单。
5. **高，入口与授权可能失配，已修复。** [包规则 §4](../proj-spec/PACKAGES.md#4-入口构建与独立消费)要求声明与成品匹配。[工作区检查](../tooling/workspace.mjs)核对类型、运行时目标、调试子路径和工程入口。[独立消费](../tooling/consume.mjs)对照七个受控根入口的值授权、NodeNext 与 Bundler 声明和实际 Node ESM 导出。即使新增导出在声明和运行时完全一致，[未登记用例](../tooling/consume.test.mjs)仍会失败。
6. **高，编译器隐式依赖漏检，已修复。** 按[强制检查第 4 项](../proj-spec/QUALITY.md#分层封装的强制检查)，[依赖图](../tooling/boundaries.mjs)核对类型引用、JSX 隐式运行库及配置引入的跨包编译输入。见[正反例](../tooling/boundaries.test.mjs)。
7. **中，增量开发不能自行恢复，已修复。** 按[包规则 §4](../proj-spec/PACKAGES.md#4-入口构建与独立消费)，[监听器](../tooling/watch-workspace.mjs)读取输入失败后使比较依据失效。即使删除非法输入后内容与成功时完全相同，也要重新验证，再恢复受影响的应用。见[恢复测试](../tooling/watch-workspace.test.mjs)。

## Spec

1. **高，取消后会重发，已修复。** [类型化访问第 67–69、89 行](../openspec/changes/archive/2026-12-22-standardize-layered-packages/specs/typed-data-access/spec.md)要求等待者独立退出。[组件订阅](../packages/query/src/hook.ts)在新鲜命中与成功后的空闲期仍响应取消，等待时限只覆盖在途读取。订阅前拒绝非法取消信号。见[真实 Hook 验证](../packages/query/tests/query.test.tsx)。
2. **高，普通并发写入吞掉已确认结果，已修复。** [类型化访问第 110 行](../openspec/changes/archive/2026-12-22-standardize-layered-packages/specs/typed-data-access/spec.md)要求成功更新或精确失效。[变更协调](../packages/query/src/mutation.ts)保留先成功的普通写入及其失效操作，继续保护较新的乐观投影和已确认版本。见[并发时序测试](../packages/query/tests/tasks.test.ts)。
3. **高，未保存偏好可能被覆盖，已修复。** [状态持久化第 62、84 行](../openspec/changes/archive/2026-12-22-standardize-layered-packages/specs/state-persistence/spec.md)要求保留本地编辑。[状态工厂](../packages/store/src/index.ts)冻结初始及更新后的持久化状态快照，外部不能篡改脏标记。
4. **中，退订异常中断清理，已修复。** [状态持久化第 11、84 行](../openspec/changes/archive/2026-12-22-standardize-layered-packages/specs/state-persistence/spec.md)要求销毁隔离。外部退订失败时仍清理其余监听，并使残留回调失效。两项状态修复见[状态测试](../packages/store/test/store.test.ts)。
5. **高，断开或响应已提交后重复回写，已修复。** [服务端边界第 16 行](../openspec/changes/archive/2026-12-22-standardize-layered-packages/specs/server-package-boundaries/spec.md)要求迟到响应不能二次写入。[Nest 管线](../packages/nest-http/src/index.ts)在发值、异常和结束时核对响应是否仍可写。[真实请求测试](../packages/nest-http/test/http.test.ts)覆盖已有中间值时断开与主动结束。
6. **中，无效数据库配置延迟到首个探测才失败，已修复。** [服务端边界第 44 行](../openspec/changes/archive/2026-12-22-standardize-layered-packages/specs/server-package-boundaries/spec.md)要求启动时失败且不回显原值。[配置入口](../apps/api/src/config.ts)检查非法编码、空字符、覆盖端口和协商模式。见[诊断测试](../apps/api/test/diagnostics.test.ts)。

## 复验范围

- [规则测试](../packages/eslint-plugin/index.test.mjs)共 24 组，调用 ESLint 350 次。单独拆分时原有 270 次的诊断编号、级别和起止位置均一致。强化策略后将原允许样例中的前缀失效改为精确失效，再比对 270 次仍一致。新增反例单独验证原写法会失败。未新增分层例外。
- 在独立临时仓库将 359 个变更文件作为输入运行真实 `.husky/pre-commit`，通过且索引树不变。另在临时索引中加入转交 `setQueryData` 的反例，只在未暂存工作文件修正。钩子以 `layered/layered-access` 报错并返回 1，原索引和未暂存修复均保留。未操作主工作区索引。
- 冻结锁文件、离线安装、独立目录的 `pnpm verify` 通过 445 项。随后增加查询客户端旁路和未经授权的真实包导出两组回归，工作区 `pnpm verify` 通过 447 项，含工具 47、ESLint 插件 24、共享库与 UI 171、Web 88、API 31、Python 77、隔离 PostgreSQL 17 集成 9。两次全量检查均覆盖 14 个库的独立消费。UI 候选包通过 npm 与 pnpm 消费、复建与本机复扫。本轮核对 1,283 项公开依赖，待跟进公告为零。
- 三套浏览器通过生产构建 54 项和专用构建 97 项。22 张截图及全部 41 份报告通过本地隐私检查。相同环境下 8 张核心图与上轮候选摘要一致，工作区复建与隔离 Web 构建摘要一致。原生缩放 100%、125%、150%、200%、400% 及还原均无横向溢出。二维和三维各 20 轮卸载采样均无活动上下文、观察者和纹理残留。候选目录为 `reports/rules-e2e`。
- 两个变更严格校验通过。分层提案六份规格共 42 项要求、112 个场景，两个设计复核表均对应到实施任务，任务保持 53/53。原底座保持 62/66，[四项独立验收](./LAYERED_REVIEW.md#底座剩余四项)仍缺受审契约与迁移依据、真实设备、读屏人工复核和独立视觉批准。
- [本轮变更记录](../.changeset/layered-enforcement.md)已在临时副本演练版本更新和中文日志。工作区未升版、提交、发包或部署。静态检查只能判断可追踪的绑定和参数，运行时仍须保留授权、输入校验和脱敏。新增受控导出时同步复核清单与合法调用。

规范侧 7 组，其中 1 组为维护性判断，主要风险是越权访问底层能力。提案侧 6 组，主要风险是并发写入丢失已确认结果。上述问题均已处理。
