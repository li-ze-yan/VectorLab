# @vector-lab/http

工作区私有 ESM 包。受信装配层使用 `createTransport` 绑定 Fetch、可选 HTTP(S) 来源、请求头及允许的头名称，得到只执行一次 GET 的 JSON 传输。省略来源时使用同源模式和同源凭据。指定来源时不带浏览器凭据。两种模式都禁止重定向、禁用缓存。导入模块不会访问环境或发送请求。

```ts
import { createTransport } from '@vector-lab/http'

const read = createTransport({ fetch: injectedFetch })
const reply = await read('/resource', { signal, remainingMs: 800 })
```

调用只传绝对路径、取消信号及剩余毫秒数。缺省期限为 15 秒，覆盖等待响应头和读取正文。拒绝地址越界，取消或超时时中断请求与读体。超时、主动取消、网络和解析故障通过 `HttpError.kind` 区分，不传递原始异常。实现不重试，也不依据具体端点解释业务结果。

传输返回解码后的未知数据、HTTP 状态、安全编号、必要头的判定和按毫秒计算的最早重试时间。由内部客户端核验响应契约。业务模块使用已绑定的端点，不读取该传输。

运行 `pnpm --filter @vector-lab/http test` 验证可信目标、凭据、允许头、重定向、超时、取消、迟到响应和资源清理。
