# @vector-lab/logger

服务端入口用 `createLogger({ events, sources, routes, reasons, fields }, consoleSink)` 注册类别和输出目标。可将 `consoleSink` 换成接收 JSON 字符串与级别的同步函数。记录时只传事件类别及经核验的请求编号、来源、路由类别、状态、耗时、原因类别和配置项名称，每次只发送一个投影后的对象。未知事件整条丢弃，其他未登记值或字段逐项丢弃。

不传原始请求、路径、连接信息、SQL、令牌或异常。不要将外部输入用作白名单。变更类别时同步检查装配层和日志消费者，保留脱敏用例。
