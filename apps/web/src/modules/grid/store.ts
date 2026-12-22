import { createScopedStore, type PersistenceIssue } from '@vector-lab/store'
import { defaults, gridStorage, type GridPreference } from './persistence'

const notices: Record<PersistenceIssue, string> = {
  invalid: '网格偏好损坏，使用默认设置',
  unavailable: '无法访问网格偏好，本页修改仅在内存保留',
  write: '无法保存网格偏好，本次操作仍然有效',
  future: '偏好来自较新版本，本页修改仅在内存保留',
  conflict: '另一窗口已更改网格偏好，本页修改尚未保存',
}
const message = (issue?: PersistenceIssue) => (issue ? notices[issue] : '')
const selectGrid = (value: GridPreference) => value.grid

export function gridPreferences() {
  const scope = createScopedStore<GridPreference>({ initial: defaults, persistence: gridStorage() })
  const current = () => selectGrid(scope.getState())
  let mount = scope.mount
  if (import.meta.env.DEV && !import.meta.env.SSR && import.meta.env.VITE_VECTOR_DEVTOOLS === '1') {
    let mounts = 0
    let session: AbortController | undefined
    scope.signal.addEventListener('abort', () => session?.abort(), { once: true })
    mount = () => {
      const release = scope.mount()
      if (scope.signal.aborted) return release
      if (++mounts === 1) {
        session = new AbortController()
        const { signal } = session
        void import('./debug')
          .then(({ debugGrid }) => {
            if (!signal.aborted) debugGrid(current(), scope.subscribe, signal)
          })
          .catch(() => {
            // 开发工具不可用时继续使用原作用域，不记录加载异常。
          })
      }
      let active = true
      return () => {
        if (!active) return
        active = false
        if (--mounts === 0) session?.abort()
        release()
      }
    }
  }
  function change(grid: boolean) {
    scope.change((state) => {
      state.grid = grid
    })
  }
  function usePreference() {
    const grid = scope.useSelector(selectGrid)
    const { issue, dirty } = scope.useStatus()
    return {
      grid,
      dirty,
      message: message(issue),
      toggle: () => change(!scope.getState().grid),
      reloadLabel:
        issue === 'conflict'
          ? '加载另一窗口的偏好'
          : issue === 'unavailable'
            ? '重新读取网格偏好'
            : undefined,
      reload: scope.reload,
    }
  }
  return {
    current,
    dirty: () => scope.status().dirty,
    message: () => message(scope.status().issue),
    change,
    usePreference,
    mount,
    restore: scope.restore,
    receive: scope.receive,
    reset: scope.reset,
    destroy: scope.destroy,
    reload: scope.reload,
  }
}
