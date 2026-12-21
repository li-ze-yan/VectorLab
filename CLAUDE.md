# Claude Code 规则入口

> 项目共用 OpenSpec 规范统一见 [PROJECT_RULES.md](./proj-spec/PROJECT_RULES.md)。本文件仅维护 Claude Code 专属入口。

@proj-spec/PROJECT_RULES.md

执行 OpenSpec 命令或 skill 时遵循上述导入的项目共用规范。OpenSpec 生成的命令或 skill 与该规范有差异时，以项目共用规范为准。

## Git 与生产发布

所有提交说明必须使用中文。服务器信息和敏感信息只在本地维护，禁止提交、推送或写入远端配置。

@proj-spec/GIT.md

## 项目服务器

涉及服务器的操作先读取本机未纳入版本管理的 `proj-spec/SERVER.local.md`。
