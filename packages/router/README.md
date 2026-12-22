# @vector-lab/router

每个应用实例创建一个 `createNavigation()`。页面跳转用 `begin()` 取得任务，接替时自动取消上一任务。只允许当前任务在首帧调用一次 `finish(commit)`。卸载时调用 `cancel()`，实例永久释放时调用 `dispose()`。同页参数变更由应用自行处理。

`waitForChunk(importer, signal, timeoutMs)` 只限定导入等待，拒绝、取消和超时后清理监听。浏览器仍可能完成下载，模块初始化须无业务副作用。完成导入后再按独立预算读取数据。将 `restorationKey` 交给路由的历史滚动恢复适配器，保留同地址的不同历史位置。包不管理展示时间或访问浏览器存储。

运行 `pnpm --filter @vector-lab/router test`、`pnpm --filter @vector-lab/router typecheck` 和 `pnpm --filter @vector-lab/router build` 验证。
