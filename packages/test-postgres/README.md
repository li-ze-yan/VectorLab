# @vector-lab/test-postgres

仅供开发与测试。使用 temporaryPostgres 创建 PostgreSQL 17 临时实例，注入 bin、path 和可选 signal。应用只把返回的 url 交给本机测试进程，不打印连接串。显式调用 start 和 stop，在 finally 中始终等待 dispose。不能指定已有实例或数据目录。
