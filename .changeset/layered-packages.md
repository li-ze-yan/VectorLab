---
'@vector-lab/query': patch
'@vector-lab/storage': patch
'@vector-lab/three': patch
'@vector-lab/nest-http': patch
'@vector-lab/eslint-plugin': patch
'@vector-lab/eslint-config': patch
---

修复旧读取覆盖已提交结果和到期任务晚到的问题，隔离偏好字段异常，及时释放逾期模型。统一执行请求期限，补齐分层校验与跨格式检查。
