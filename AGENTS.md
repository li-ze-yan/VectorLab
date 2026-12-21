# Codex 规则入口

> 项目共用 OpenSpec 规范统一见 [PROJECT_RULES.md](./proj-spec/PROJECT_RULES.md)。本文件仅维护 Codex 专属规则。

在处理任何 OpenSpec 指令或调用 OpenSpec skill 前，先完整读取并遵循项目共用规范。OpenSpec 生成的 skill 与该规范有差异时，以项目共用规范为准。

## Git 与生产发布

所有提交说明必须使用中文。服务器信息和敏感信息只在本地维护，禁止提交、推送或写入远端配置。

处理 Git、分支、生产构建、部署或回滚前，先读取并遵循 [Git 与生产发布规则](./proj-spec/GIT.md)。更新主分支后，按该规则继续执行发布流程。

## 项目服务器

涉及服务器连接、部署或运维时，先读取 本地连接信息 `proj-spec/SERVER.local.md`，按其中的默认目标和 SSH 配置连接。

## OpenSpec 指令映射

> Codex 不原生执行 Claude Code 的 `/` 指令；在本项目中，当用户输入下列指令文本时，按对应 skill 执行。

| 用户输入                             | 执行方式                                |
| ------------------------------------ | --------------------------------------- |
| `/openspec-explore`、`/opsx:explore` | 按 `openspec-explore` skill 执行        |
| `/openspec-propose`、`/opsx:propose` | 按 `openspec-propose` skill 执行        |
| `/openspec-apply`、`/opsx:apply`     | 按 `openspec-apply-change` skill 执行   |
| `/openspec-archive`、`/opsx:archive` | 按 `openspec-archive-change` skill 执行 |
| `/openspec-sync`、`/opsx:sync`       | 按 `openspec-sync-specs` skill 执行     |

- 指令后的参数原样作为对应 skill 的用户输入，例如 `/opsx:apply add-learning-roadmap` 等价于“使用 `openspec-apply-change` 处理 `add-learning-roadmap`”。
- 若当前会话没有自动暴露对应 skill，则读取 `.codex/skills/<skill-name>/SKILL.md` 并严格遵循其流程。
- 上述映射只影响用户明确输入这些 OpenSpec 指令文本的情况；普通功能开发请求不自动触发 OpenSpec。
