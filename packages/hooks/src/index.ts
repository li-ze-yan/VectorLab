import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

function watchVisibility(notify: () => void) {
  document.addEventListener('visibilitychange', notify)
  return () => document.removeEventListener('visibilitychange', notify)
}

export function usePageVisibility() {
  return useSyncExternalStore(
    watchVisibility,
    () => !document.hidden,
    () => true,
  )
}

const empty = { width: 0, height: 0, dpr: 1 }

export function useViewport<T extends HTMLElement = HTMLDivElement>() {
  const frame = useRef<T>(null)
  const [size, resize] = useState(empty)
  useEffect(() => {
    const element = frame.current
    if (!element) return
    let active = true
    let media: MediaQueryList | undefined
    let ratio = 0
    function update() {
      if (!active || !element) return
      const width = element.clientWidth
      const height = element.clientHeight
      const dpr = window.devicePixelRatio || 1
      resize((old) =>
        old.width === width && old.height === height && old.dpr === dpr
          ? old
          : { width, height, dpr },
      )
      if (ratio === dpr) return
      ratio = dpr
      media?.removeEventListener('change', update)
      media = window.matchMedia?.('(resolution: ' + dpr + 'dppx)')
      media?.addEventListener('change', update)
    }
    const observer = new ResizeObserver(update)
    observer.observe(element)
    // 跨屏时有的浏览器只报告 resize，模拟显示器则可能直到下次输入都不发事件。
    const viewport = window.visualViewport
    window.addEventListener('focus', update)
    window.addEventListener('resize', update)
    viewport?.addEventListener('resize', update)
    document.addEventListener('visibilitychange', update)
    element.addEventListener('pointerdown', update, true)
    update()
    return () => {
      active = false
      observer.disconnect()
      window.removeEventListener('focus', update)
      window.removeEventListener('resize', update)
      viewport?.removeEventListener('resize', update)
      document.removeEventListener('visibilitychange', update)
      element.removeEventListener('pointerdown', update, true)
      media?.removeEventListener('change', update)
    }
  }, [])
  return { frame, ...size }
}
