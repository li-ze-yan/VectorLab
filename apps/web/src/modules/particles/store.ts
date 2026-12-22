import { createScopedStore, type PersistenceIssue } from '@vector-lab/store'
import { defaults, particleStorage, type ParticleMode, type Preference } from './persistence'

const notices: Record<PersistenceIssue, string> = {
  invalid: '部分背景偏好已损坏，已用默认值替代。',
  unavailable: '无法读取背景偏好，修改仅在本页生效。',
  write: '无法保存背景偏好，修改仅在本页生效。',
  future: '背景偏好来自较新版本，修改仅在本页生效。',
  conflict: '其他窗口已更改背景偏好，本页修改尚未保存。',
}
const selectMode = (state: Preference) => state.mode
const selectPaused = (state: Preference) => state.paused

export function particlePreferences(persistence = particleStorage()) {
  const scope = createScopedStore<Preference>({ initial: defaults, persistence })
  function refresh() {
    if (!document.hidden && !scope.status().dirty) scope.reload()
  }
  function mount() {
    const release = scope.mount()
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('pageshow', refresh)
    return () => {
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('pageshow', refresh)
      release()
    }
  }
  function setMode(mode: ParticleMode) {
    if (scope.getState().mode === mode) return
    scope.change((state) => {
      state.mode = mode
    })
  }
  function togglePause() {
    scope.change((state) => {
      state.paused = !state.paused
    })
  }
  function usePreference() {
    const mode = scope.useSelector(selectMode)
    const paused = scope.useSelector(selectPaused)
    const { issue } = scope.useStatus()
    return { mode, paused, notice: issue && notices[issue] }
  }
  return { mount, setMode, togglePause, usePreference, reset: scope.reset }
}
