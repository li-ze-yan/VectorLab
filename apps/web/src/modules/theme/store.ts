import { createScopedStore, type PersistenceIssue } from '@vector-lab/store'
import { themeStorage, type Theme, type ThemeSelection } from './persistence'

const messages: Record<PersistenceIssue, string> = {
  invalid: '主题偏好损坏，已忽略此记录',
  unavailable: '无法访问主题偏好，本页修改仅在内存保留',
  write: '无法保存主题，本次选择仍然有效',
  future: '主题偏好来自较新版本，已保留原记录',
  conflict: '另一窗口已更改主题，本页选择尚未保存',
}

export function themePreferences(initial?: Theme) {
  const storage = themeStorage()
  const scope = createScopedStore<ThemeSelection>({
    initial: { theme: initial ?? null },
    persistence: storage,
  })
  let media: MediaQueryList | undefined
  const system = () => (media?.matches ? 'dark' : 'light')
  const current = () => scope.getState().theme ?? system()

  function mount(updateSystem: (theme: Theme) => void) {
    let active = true
    function refresh() {
      if (!active) return
      if (!scope.status().dirty) scope.reload()
      updateSystem(system())
    }
    // SSR 快照与接管之间的变更不会再次通知。先监听两种来源，再同步复核。
    media = window.matchMedia?.('(prefers-color-scheme: dark)')
    media?.addEventListener('change', refresh)
    const stop = storage.listen(refresh)
    refresh()
    return () => {
      active = false
      media?.removeEventListener('change', refresh)
      stop()
    }
  }

  function selectTheme(theme: Theme) {
    scope.change((draft) => {
      draft.theme = theme
    })
  }
  function usePreference() {
    const theme = scope.useSelector((state) => state.theme)
    const { issue } = scope.useStatus()
    return { theme, notice: issue ? messages[issue] : undefined }
  }
  return { mount, current, usePreference, selectTheme }
}
