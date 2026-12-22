import { createStore } from 'zustand/vanilla'

interface Preview {
  enabled: boolean
}

interface Connection {
  init(state: Preview): void
  send(action: { type: 'preview/update' }, state: Preview): void
  unsubscribe(): void
}

interface DevtoolsWindow extends Window {
  __REDUX_DEVTOOLS_EXTENSION__?: {
    connect(options: { name: string; trace: false; features: false }): Connection
  }
}

// 只向 Redux DevTools 输出独立的 Zustand 镜像。双向中间件会订阅回放和导入
// 消息，可能转发未经筛选的内容或输出解析错误，因此此处只使用发送协议。
export function previewFlag(
  initial: boolean,
  subscribe: (notify: (enabled: boolean) => void) => () => void,
  signal: AbortSignal,
): void {
  if (signal.aborted || typeof initial !== 'boolean' || typeof window === 'undefined') return

  let connection: Connection | undefined
  let detach: (() => void) | undefined
  let closed = false
  function close() {
    if (closed) return
    closed = true
    signal.removeEventListener('abort', close)
    try {
      detach?.()
    } catch {
      // 仍要关闭连接，不将订阅错误送给调试端。
    }
    try {
      connection?.unsubscribe()
    } catch {
      // 扩展失效时不影响业务作用域的清理。
    }
  }

  try {
    const extension = (window as DevtoolsWindow).__REDUX_DEVTOOLS_EXTENSION__
    if (!extension || typeof extension.connect !== 'function') return
    connection = extension.connect({
      name: 'VectorPreferencePreview',
      trace: false,
      features: false,
    })
    if (
      signal.aborted ||
      typeof connection?.unsubscribe !== 'function' ||
      typeof connection.init !== 'function' ||
      typeof connection.send !== 'function'
    ) {
      close()
      return
    }
    signal.addEventListener('abort', close, { once: true })
    const mirror = createStore<Preview>(() => ({ enabled: initial }))
    connection.init({ ...mirror.getState() })
    if (closed) return
    const stop = subscribe((enabled) => {
      if (closed) return
      if (typeof enabled !== 'boolean') {
        close()
        return
      }
      if (mirror.getState().enabled === enabled) return
      mirror.setState({ enabled }, true)
      try {
        connection?.send({ type: 'preview/update' }, { ...mirror.getState() })
      } catch {
        close()
      }
    })
    if (closed) stop()
    else detach = stop
  } catch {
    close()
  }
}
