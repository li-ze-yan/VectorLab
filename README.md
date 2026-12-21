# Vector Lab

项目目前提供静态健康检查页。首页显示提交短号，`/version.txt` 返回线上版本的完整提交编号。

## 提交与检查

所有提交说明均使用中文，包括标题、正文和合并说明。服务器信息、凭据和其他敏感配置仅在本地维护，不得上传。详见 [Git 与生产发布规则](proj-spec/GIT.md)。

首次克隆后，在仓库根目录启用本地钩子。以下检查需要 Python 3.11 或更高版本。

```sh
git config --local core.hooksPath .githooks
python3 -B ops/check_commit.py --all
python3 -B ops/check_privacy.py --all
python3 -B -m unittest discover -s tests -v
```

提交和推送时会检查提交说明与敏感信息。自动检查只能识别部分模式，提交前仍需审阅暂存内容。

## 生产发布

在 `dev` 开发测试，通过后合入 `main`。[生产发布](https://github.com/li-ze-yan/VectorLab/actions/workflows/production.yml) 在主分支更新后执行完整历史检查、测试和构建。只允许打包公开的首页和版本文件。工作流在同一个预发布附件中更新公开生产包或回滚请求，不保存目标主机信息及访问凭据。定时检查只补发没有生产运行记录的主分支版本。

工作流成功表示请求已发布。目标主机独立拉取请求，核对最新提交、包摘要和文件清单，备份当前版本后切换，并复查首页及版本文件。发布结果以实际访问结果和本地运行日志为准。验证失败会自动回退，首次部署失败时撤下该版本。

手动回滚时，在生产发布工作流中选择 `main` 并运行 `rollback`。重新发布当前主分支时选择 `deploy`。回滚无需重新构建或改写提交历史。
