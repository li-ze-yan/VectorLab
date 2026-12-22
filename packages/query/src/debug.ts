import { QueryClient, onlineManager } from '@tanstack/react-query'

// 唯一出站数据是是否存在进行中的读取，面板命令只能修改临时副本。
export function previewActivity(source: QueryClient) {
  // 开发面板的模拟离线按钮不能修改全局读取调度。只支持可独立构造的版本。
  const Manager = onlineManager.constructor as new () => typeof onlineManager
  const isolated = new Manager()
  if (isolated === onlineManager || !(isolated instanceof Manager))
    throw new Error('无法隔离调试网络')
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  })
  const key = ['VectorQueryActivity']
  let stop: (() => void) | undefined
  function sync() {
    const count = source.isFetching()
    if (!Number.isSafeInteger(count) || count < 0) throw new TypeError('无效调试状态')
    client.setQueryData(key, { busy: count > 0 })
  }
  function dispose() {
    stop?.()
    stop = undefined
    client.clear()
  }
  function watch(close: () => void) {
    if (stop) throw new Error('不能重复订阅')
    function update() {
      try {
        sync()
      } catch {
        dispose()
        close()
      }
    }
    stop = source.getQueryCache().subscribe(update)
    update()
    return dispose
  }
  return { client, watch, onlineManager: isolated }
}
