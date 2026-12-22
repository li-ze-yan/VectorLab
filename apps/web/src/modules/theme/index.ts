import { useLayoutEffect, useState } from 'react'
import { animate, useMotionValue } from 'motion/react'
import { spring } from '@vector-lab/motion/presets'
import { usePrefersReducedMotion } from '@vector-lab/motion/react'
import { clearPalette, paintPalette } from './palette'
import type { Theme } from './persistence'
import { themePreferences } from './store'

export { parseThemeCookie, type Theme } from './persistence'

const target = (theme: Theme) => (theme === 'dark' ? 1 : 0)

export function useTheme(initial: Theme | undefined) {
  const [preferences] = useState(() => themePreferences(initial))
  const [system, setSystem] = useState<Theme>('light')
  const { theme: selection, notice } = preferences.usePreference()
  const theme = selection ?? system
  const progress = useMotionValue<number>(target(initial ?? 'light'))
  const reduced = usePrefersReducedMotion()

  useLayoutEffect(() => {
    const stop = preferences.mount(setSystem)
    const root = document.documentElement
    const current = preferences.current()
    root.dataset.theme = current
    progress.jump(target(current))
    return () => {
      stop()
      clearPalette(root)
    }
  }, [preferences, progress])

  useLayoutEffect(() => {
    // 首次复核触发的 React 更新尚未提交时，不把水合快照写回文档。
    if (theme !== preferences.current()) return
    const root = document.documentElement
    root.dataset.theme = theme
    const end = target(theme)
    if (reduced || progress.get() === end) {
      progress.jump(end)
      clearPalette(root)
      return
    }
    const paint = paintPalette(root)
    paint(progress.get())
    const unsubscribe = progress.on('change', paint)
    const animation = animate(progress, end, { ...spring, onComplete: () => clearPalette(root) })
    return () => {
      unsubscribe()
      animation.stop()
    }
  }, [preferences, progress, reduced, theme])

  return { theme, progress, notice, selectTheme: preferences.selectTheme }
}
