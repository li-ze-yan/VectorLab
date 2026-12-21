# Vector Lab

当前站点是静态健康检查页。访问首页可查看提交短号，`/version.txt` 返回当前生产版本的完整提交 SHA。正式应用接入前，构建内容仅来自 `site/`。

## 开发与发布

在 `dev` 开发和测试，通过后合入 `main`。只有更新远端 `main` 才会自动发布。可在 [Production 工作流](https://github.com/li-ze-yan/VectorLab/actions/workflows/production.yml) 查看测试、构建和发布结果。

`push` 是主触发器。[漏发检查](https://github.com/li-ze-yan/VectorLab/actions/workflows/check-production.yml) 每 15 分钟检查一次最新的主分支提交。仅当该提交完全没有 Production 运行记录时，才请求补发。已有排队、失败、成功或手动回滚记录时均跳过。可通过漏发检查的 **Run workflow** 立即核对。检查任务不检出代码，也不读取生产环境密钥。

使用 Python 3.11 或更高版本运行本地检查和构建。构建输出目录必须为空或尚不存在。

```sh
python3 -B -m unittest discover -s tests -v
python3 ops/build.py "$(git rev-parse HEAD)" dist
```

构建任务使用对应提交的干净检出。发布任务单独下载生产包，核对 SHA256 和远端主分支版本后交付产物。服务器在独立目录解包，再核对提交、文件清单和当前主分支。静态站点使用 Nginx 和原子链接切换，无需在每次发布后重启服务。

## 恢复上一个版本

在工作流页面选择 **Run workflow**，分支选 `main`，操作选 `rollback`。回滚直接使用服务器上验证过的上一版，不重新构建。选择 `deploy` 可重新发布当前主分支。

每次切换前，服务端为当前完整站点创建独立备份并校验内容。切换后检查首页和版本文件，如有失败则恢复旧版、再次检查，并将本次发布标记为失败。首次发布失败时撤下新版本。详细约定见 [Git 与生产发布规则](proj-spec/GIT.md)。
