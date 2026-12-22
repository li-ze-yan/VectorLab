---
'@vector-lab/web': patch
'@vector-lab/api': patch
'@vector-lab/query': patch
'@vector-lab/store': patch
'@vector-lab/nest-http': patch
'@vector-lab/eslint-plugin': patch
'@vector-lab/eslint-config': patch
---

拆分分层检查职责，补齐工厂转交、精确缓存操作、整库订阅和原始日志检查。修复取消后的重验、并发写入与偏好状态清理问题。加强数据库配置预检，避免响应结束后重复回写。
