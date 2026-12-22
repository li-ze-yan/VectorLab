import { useCallback, useMemo, useSyncExternalStore } from 'react'

// Motion 15's hook reads the initial setting. Keep the live preference available
// to gestures, repeating indicators and imperative Motion controls as well.
export function usePrefersReducedMotion(): boolean {
  const media = useMemo(
    () =>
      typeof window === 'undefined'
        ? undefined
        : window.matchMedia?.('(prefers-reduced-motion: reduce)'),
    [],
  )
  const subscribe = useCallback(
    (change: () => void) => {
      media?.addEventListener('change', change)
      return () => media?.removeEventListener('change', change)
    },
    [media],
  )
  return useSyncExternalStore(
    subscribe,
    () => media?.matches ?? false,
    () => true,
  )
}
