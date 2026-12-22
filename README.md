# Vector Lab

本仓库提供可在本机运行的全栈健康页、二维画布和三维模型验证页。当前线上仍使用 `site/` 中的静态站点。工作区的构建、测试和版本管理均不会切换生产服务。

## 本机启动

使用 Node.js 24.19.0、pnpm 10.26.2、Python 3.11 或更高版本。临时数据库及自动验收需要普通用户可运行的 PostgreSQL 17 工具，包括 `initdb` 和 `pg_ctl`。可通过 `PG_BIN` 指定工具目录。开发者在仓库根目录执行以下命令。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm prepare
pnpm dev:isolated
```

临时模式按依赖顺序构建共享包和隔离数据库工具，生成客户端，在本机回环地址启动独立数据库、NestJS 和 TanStack Start，停止后清理临时库。它不读取现有数据库连接。首次开发启动先等 API 存活，最长 10 秒，不等待数据库就绪。超过时限仍启动 Web，便于查看不可用状态。打开 [健康页](http://127.0.0.1:3000/)、[二维画布](http://127.0.0.1:3000/lab/2d) 或 [三维模型](http://127.0.0.1:3000/lab/3d)。用 `WEB_PORT` 和 `API_PORT` 分别调整本机端口。

使用已有本机开发库或 Docker Compose 时，按照 [API 说明](apps/api/README.md) 准备数据库和 `DATABASE_URL`，在根目录执行 `pnpm dev`。启动器只向 API 传递数据库连接信息。正式配置与凭据遵守[敏感信息维护策略](proj-spec/PROJECT_RULES.md#13-敏感信息维护策略)。

## 工作区

| 目录                                                                                                        | 职责                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| [apps/web](apps/web/README.md)                                                                              | TanStack Start、React、Query、Tailwind 和 Motion。SSR 直连 API，浏览器走同源探测。Konva、Three.js 和网格偏好只在验证视图加载。 |
| [apps/api](apps/api/README.md)                                                                              | NestJS、Prisma 和 PostgreSQL。存活不访问数据库，就绪执行真实查询。                                                             |
| [packages/api-client](packages/api-client/src/index.ts)                                                     | 内部类型化 Fetch 客户端。提交契约变化时一同更新生成结果。                                                                      |
| [http](packages/http/README.md) 和 [query](packages/query/README.md)                                        | 单次传输、请求期限与查询共享策略。两个包均为内部使用。                                                                         |
| [storage](packages/storage/README.md) 和 [store](packages/store/README.md)                                  | 独立存储适配与按作用域创建的全局状态。两个包均为内部使用。                                                                     |
| [packages/ui](packages/ui/README.md)                                                                        | 唯一候选公开包，提供 Button、cn 和 Motion 弹簧参数。                                                                           |
| [motion](packages/motion/README.md)、[hooks](packages/hooks/README.md)、[router](packages/router/README.md) | 动效参数、浏览器订阅、导航与分包生命周期。                                                                                     |
| [konva](packages/konva/README.md)、[three](packages/three/README.md)                                        | 隔离加载的二维画布与三维渲染器。                                                                                               |
| [nest-http](packages/nest-http/README.md)、[logger](packages/logger/README.md)                              | NestJS 请求管线与结构化脱敏日志。                                                                                              |
| [test-postgres](packages/test-postgres/README.md)                                                           | 仅用于开发和验收的临时 PostgreSQL 17。                                                                                         |
| `packages/eslint-plugin`、`packages/*-config`                                                               | 工作区内部 TypeScript、ESLint 和 Stylelint 基线。                                                                              |
| [ops](ops/README.md)                                                                                        | Git 检查、静态双文件产物、独立审批及回滚验证。                                                                                 |

## 验证

```sh
pnpm verify
pnpm exec playwright install chromium firefox webkit
pnpm test:e2e
```

- `pnpm generate` 检查工作区依赖图，先准备 API 依赖和工程工具，生成 Prisma Client，离线核对 OpenAPI 和客户端类型，再构建客户端库和 UI。契约有意变更时运行 `pnpm --filter @vector-lab/api contract:update`，审阅快照、生成文件与兼容性报告。
- `pnpm check:boundaries` 检查完整工作区、准备必要成品并执行零警告 ESLint。`pnpm check:consume` 在仓库外验证成品消费。[迁移记录](docs/LAYERED.md)列出当前兼容样例和批次边界，[集成前验证](ops/README.md#集成前验证)另按实际候选 SHA 执行。
- `pnpm build` 创建 Web 和 API 生产构建，不部署。`pnpm build:lab` 仅写入独立验证目录。Web 的首页显示产品版本和短提交号，`/version.txt` 返回完整提交号。尚未提交时，提交号只代表工作区的 Git 基点。
- `pnpm verify` 包含构建、类型、静态检查、格式、单元测试、真实数据库集成、Python 回归、包消费和[供应链审计](docs/SUPPLY.md)。独立消费与公告核对需要访问 npm 官方服务。中途失败需重新验证。
- `pnpm test:e2e` 在已构建的工作区启动独立数据库、API 和 Web，检查生产页面，再独立构建并验证图形视图、导航分包和真实错误恢复。截图和报告在受忽略的 `reports/`，不作为自动批准的基准或发布材料。覆盖条件见[验收记录](docs/ACCEPTANCE.md)。
- 原生缩放检查使用 Playwright 完整的 Chromium 和隔离的临时配置，不接触个人浏览器。只安装无头引擎时本地提示缺测，可通过 `PLAYWRIGHT_ZOOM_EXECUTABLE` 指定本机 Chrome for Testing。CI 缺少完整浏览器会失败。只有不带过滤参数的完整回归才生成本机 `reports/visual-review.md` 和对应候选摘要。

## 版本、提交与发布

`pnpm prepare` 安装 Husky。可用 `pnpm commit` 选择中文类型和范围，标题示例为“修复(画布)：恢复缩放位置”。每个暂存文件须小于 5,000,000 字节。提交前审阅暂存内容，推送前按实际引用复查历史和目标版本。详见 [Git 规则](proj-spec/GIT.md)。

使用 `pnpm changeset` 记录中文变更，`pnpm version:plan` 预览。经版本评审后运行 `pnpm version:apply` 更新 Web、API 的固定版本组及独立包版本，核对各自的中文更新日志和锁文件。升级、发包与生产发布分别授权。

仅 `dev` 用于开发。`main` 自动、手动和定时补发共用静态站验证条件，只允许交接 `index.html` 和 `version.txt`。受审基准缺失时发布停止。手动回滚必须明确预期在服版本、固定备份和操作标识，详见[发布演练](ops/README.md)。全栈生产切换、仓库远端规则和实际 npm 发布均另行处理。
