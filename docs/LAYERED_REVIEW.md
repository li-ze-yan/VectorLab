# 分层封装实现复核

【商业化方案】本次对照[原提案](../openspec/changes/archive/2026-12-22-standardize-layered-packages/proposal.md)、[设计和两轮评审表](../openspec/changes/archive/2026-12-22-standardize-layered-packages/design.md)、[53 项实施任务](../openspec/changes/archive/2026-12-22-standardize-layered-packages/tasks.md)及[全局规则](../proj-spec/PROJECT_RULES.md)，覆盖 dev 工作区中已跟踪的修改和新增源码、配置、钩子、测试及文档。原[底座复核](./REVIEW.md)单独保留。

## Standards

1. **高，分层限制存在绕行路径，已修复。** 按[包规则](../proj-spec/PACKAGES.md)和[强制检查](../proj-spec/QUALITY.md#分层封装的强制检查)，追踪作用域 Store 的整库订阅、可写实例外泄、解构别名和失效键后续改写。拦截通过浏览器视图、环境入口、裸日志模块和间接加载器绕行的访问。见[符号检查](../packages/eslint-plugin/index.mjs)和[正反用例](../packages/eslint-plugin/index.test.mjs)。
2. **高，运行依赖检查不足，已修复。** [工作区规则](../proj-spec/ENGINEERING.md)要求消费者显式提供运行宿主。原检查会接受仅开发期依赖、丢失的传递 peer 和重定向的成品入口。现在[依赖图](../tooling/boundaries.mjs)与[工作区检查](../tooling/workspace.mjs)共同核验声明、入口、解析结果和实际产物。
3. **高，提交检查范围不完整，已修复。** [Git 规则](../proj-spec/GIT.md)覆盖实际暂存的受管脚本。修正 JSX 解析，将 Changesets 日志配置纳入校验。[隔离钩子测试](../tests/test_git_guards.py)区分临时缓存与真实配置，后者出现违规时阻断提交，保留部分暂存与索引保护。
4. **中，图形操作与对比度，已修复。** [全尺寸规则](../proj-spec/RESPONSIVE.md)要求保留浏览器操作。[工具栏](../apps/web/src/graphics/controls.tsx)只处理无修饰方向键，跳过 ARIA 禁用按钮，网格关闭后同步更新替代说明。按[设计系统](../proj-spec/DESIGN_SYSTEM.md)加深二维图形的浅色块，白底对比度从 2.70∶1 提高到 4.31∶1。四块实色及选择框在白底、网格线上和遮罩叠加后的最低值约 3.10∶1。见[颜色计算](../apps/web/tests/contrast.test.tsx)。
5. **高，截图证据可能误判，已修复。** 按[视觉验收](../proj-spec/DESIGN_SYSTEM.md)与[敏感信息规则](../proj-spec/PROJECT_RULES.md)，[截图入口](../e2e/capture.ts)先在内存检查可见文字，不记录原文。每轮清理已知的旧图与指标。逐图记录 Chromium 实测环境、尺寸和摘要，记录受测 Web 构建摘要。[验证程序](../ops/check_visual.py)限制解压大小、检查像素行、过滤器和校验和，拒绝缺图、异常来源和重复字段。原生缩放另等遮罩实际退出才测点击命中。自动检查不能取代人工检查图片中的文字和内容。
6. **维护性判断，后续已处理。** 当时 ESLint 入口同时负责多类检查，工厂接口与静态符号清单依赖人工同步。后续已拆分入口并接入真实成品导出比对，详见[分层封装复验](./LAYERED_ENFORCEMENT_REVIEW.md)。

## Spec

1. **高，受控工厂的选项可被替换，已修复。** [类型化数据访问](../openspec/changes/archive/2026-12-22-standardize-layered-packages/specs/typed-data-access/spec.md)要求越权组合在执行前拒绝。对展开后的查询、分页、写操作重新核验函数、能力和选项，拒绝错配 Hook。当前分页校验依赖 TanStack 的 `_type` 与 `_optimisticResults`，升级时复跑[真实 Hook 测试](../packages/query/tests/query.test.tsx)。
2. **中，Web 未接入重试分类，已修复。** [装配层](../apps/web/src/app-context.ts)注入受控错误分类器，显式可安全重放的普通 GET 才采用重试策略。健康探测和未知异常不自动重试。见[实际装配回归](../apps/web/tests/health.test.ts)。
3. **高，后台到期仍可补发，已修复。** [组件等待](../packages/query/src/hook.ts)在恢复时重新判断期限。组件退出仅结束自己的等待，最后一位有效等待者离开才取消底层请求。
4. **高，迟到读取与并发写回滚错误，已修复。** 原实现中初值为 1，两次编辑预览为 2、3，两次都失败仍可能留下 2。现在[写策略](../packages/query/src/mutation.ts)分开记录已确认值和临时值，提交前取消冲突读取。双失败回到 1，先写确认 20 而后写失败则保留 20，后写确认 30 则不被先写覆盖。每个成功动作独立失效所声明的列表。[测试](../packages/query/tests/tasks.test.ts)覆盖两种返回顺序及无活跃观察者的状态。
5. **中，单字段异常拖累其他偏好，已修复。** 按[持久化规格](../openspec/changes/archive/2026-12-22-standardize-layered-packages/specs/state-persistence/spec.md)逐字段隔离校验器异常。保留其他合法偏好，不因读取损坏数据而回写。见[存储测试](../packages/storage/test/storage.test.ts)。
6. **中，开发冷启动与增量刷新竞争，已修复。** 按[包架构](../openspec/changes/archive/2026-12-22-standardize-layered-packages/specs/package-architecture/spec.md)和[强制检查](../openspec/changes/archive/2026-12-22-standardize-layered-packages/specs/package-enforcement/spec.md)扩大根清单变化的检查范围。首次启动与刷新共用可取消的存活探测，旧等待不能重新启动 Web，保留 10 秒降级。见[真实环回端口测试](../tooling/watch-workspace.test.mjs)。
7. **中，三维加载晚到，已修复。** 按[图形资源生命周期](../openspec/changes/archive/2026-12-22-standardize-layered-packages/specs/web-package-boundaries/spec.md)，[加载器](../packages/three/src/resource.ts)在读取和解析结束时另查截止时间。模拟定时器被推迟，超时结果不提交，已解析的独占资源只释放一次。
8. **中，可视区域收缩时 Loading 可能移出屏幕，已修复。** [根级引导](../apps/web/src/loading/bootstrap.js)让提示跟随可视视口的缩放与平移，背景仍覆盖页面。活动模态中的输入焦点和焦点环保留。沿用接管前节点和 200/600 毫秒计时。[浏览器测试](../e2e/loading.ts)验证模拟键盘、视口平移、模态和可访问状态。
9. **高，服务端总期限可被延长，已修复。** 按[服务端规格](../openspec/changes/archive/2026-12-22-standardize-layered-packages/specs/server-package-boundaries/spec.md)，[请求管线](../packages/nest-http/src/index.ts)覆盖异步正文解码、控制器多次发值和最终完成。进程能响应时，合法空体存活探测维持 200，就绪超期为 503，普通接口按阶段返回 408 或 504。畸形探测仍在前置检查中拒绝。
10. **高，直接运行契约检查时来源约束不全，已修复。** [基准读取](../apps/api/scripts/history.ts)拒绝浅历史、与对象格式不符的缩写、候选自身、非祖先和异常文件类型。错误信息不回显异常 JSON。见[契约兼容测试](../apps/api/test/contract.test.ts)。

## 底座剩余四项

[原任务清单](../openspec/changes/archive/2026-12-22-establish-fullstack-foundation/tasks.md)保留四个未勾选项。临时仓库、自动化模拟和候选截图都不能独立批准交付。

- **3.11 首版契约。** 在无常驻服务、个人库与私有配置的空目录中断网冻结安装并生成。复建的 OpenAPI 与类型逐字节一致，快照 SHA-256 为 `ccc1ed7eb4f5abfb6b56734b96625ebeacfd15b3d7af44d40dbde1ab02cb8a91`。仅含存活和就绪探测，复核了状态、禁存、请求编号和可选版本字段。破坏生成类型、删字段或收紧参数均被拒绝。断网首装须备有[匹配的 Prisma 引擎](../apps/api/README.md)。仍缺独立复核的真实来源提交，届时须用同一严格祖先的契约、模型和迁移重跑兼容与升级。
- **4.5 全尺寸。** 自动覆盖 23 档宽度、短视口、旋转、长文案、触控、笔、键盘、DPR 及原生页面缩放。窄屏标题改用均衡换行，说明文字优先避免末行孤字。仍须记录 iOS Safari 和 Android Chrome 实机的系统键盘、浏览器栏、安全区及横竖屏切换，并在桌面 Chrome、Edge、Firefox 和 Safari 核对缩放与跨屏焦点。记录系统及浏览器版本、视口、DPR、方向、操作和实测溢出量，目标为零。
- **4.12 WCAG 2.2 AA。** 结合 [Web 验收范围](../apps/web/README.md)、axe、可访问树、键盘、焦点与对比度检查。已测可见目标至少 24 × 24 CSS 像素，未使用小目标例外。未对图形页整体豁免。仍须以真实读屏工具按首次打开、断网重试、错误返回、模态中加载、二维选择与网格、三维选择和降级的顺序核对名称、角色、状态、焦点归还与播报次数，并核查三维光照和重叠状态。记录读屏工具与版本、预期、实际、例外依据和复测结论。
- **8.4 视觉。** 八张核心图覆盖首页、移动首屏、404、500、503、Loading、长文案及忙碌按钮。遮盖构建号和请求编号，内容另测。候选记录只供本机复核。需由独立维护者在对应平台检查布局、字体、焦点、脱敏及预期差异，在受审策略版本提供批准记录后重新比对。不得从当前候选直接生成批准。

## 验证记录

- 工作区与冻结安装的独立副本各运行一次 `pnpm verify`，分别通过 423 项。工具 43、ESLint 插件 16、共享库与 UI 161、Web 88、API 30、Python 76、隔离 PostgreSQL 17 集成 9。14 个库通过工作区外的 Node ESM、NodeNext 与 Bundler 消费验证。UI 成品通过 npm、pnpm 独立消费、复建与本机复扫。供应链检查覆盖 1,283 个公开依赖，本次待跟进公告为零，弃用项按[依赖记录](./SUPPLY.md)单列。
- 在隔离临时仓库用整组 351 个变更文件运行实际 `.husky/pre-commit` 入口，检查成功且前后树一致。独立目录执行 `pnpm dev:isolated`，首页返回 200，调试面板的模拟离线没有阻断真实探测，网格关闭后刷新保留偏好，三维放大至 120%，浏览器未记录接管异常。
- 最新隔离浏览器回归共 151 项，生产构建 54 项，专用构建 97 项。原生缩放 100%、125%、150%、200%、400% 及还原均无横向溢出，点击与键盘检查通过。三引擎共 22 张图，41 份本地报告文件通过本机隐私规则。独立构建与当前工作区复建的 Web 摘要一致。与调整长标题前同环境的候选比较，8 张核心图只有 320 像素长文案的换行改变，复核可见“工作区”完整落在第二行。复核索引为 `reports/layered-review-browser/visual-review.md`。其余 7 张核心图摘要一致，仍待独立批准。
- 图形测试分别预热 10 轮、测量 20 轮卸载。全量运行时，二维和三维的绘制调用均约 56.84 Hz，间隔 p95 分别为 16.70 和 33.24 毫秒。停止并行构建，用同一专用构建和本机健康响应夹具复测，二维为 56.84 Hz、16.70 毫秒，三维为 58.38 Hz、16.67 毫秒。两次均通过静止不重绘和回收检查。卸载采样中三维最多保留一个可达画布，活动上下文、纹理与观察者均为零。无头浏览器的绘制调用不能代表屏幕实际呈现帧率，桌面二维 60 FPS 与移动复杂场景 30 FPS 仍需按[性能规则](../proj-spec/PERFORMANCE.md)在真实设备测量。
- 两个 OpenSpec 变更均通过严格校验。分层提案 6 份规格合计 42 项要求、112 个场景，任务为 53/53。底座为 62/66。

本地证据仅对应未提交工作区。集成演练使用隔离的临时历史，验证同一来源的契约与迁移、带数据升级、空库重放和目标漂移。版本演练在独立副本中检查待消费与已消费的 Changesets、中文日志和 UI 交付物。未操作主仓库索引、提交、远端、发布或部署。

规范侧共 6 组，最重要的是分层检查可被绕过。提案侧共 10 组，最重要的是并发写入可能留下错误数据。
