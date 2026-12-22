// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { it, expect, vi } from 'vitest'
import { spring, gestureFeedback } from '../src/presets'
import { usePrefersReducedMotion } from '../src/react'
it('物理弹簧和手势在禁用或减动时停止', () => {
  expect(spring).toStrictEqual({ type: 'spring', stiffness: 390, damping: 37, mass: 0.9 })
  expect(Object.isFrozen(spring)).toBe(true)
  expect(gestureFeedback(true, false)).toEqual({
    whileHover: { y: -1 },
    whileTap: { scale: 0.975 },
    transition: spring,
  })
  for (const [active, reduced] of [
    [false, false],
    [true, true],
    [false, true],
  ])
    expect(gestureFeedback(active, reduced)).toStrictEqual({
      whileHover: undefined,
      whileTap: undefined,
      transition: { duration: 0 },
    })
})
it('服务端静态，连续切换减动并清理事件', () => {
  const media = Object.assign(new EventTarget(), { matches: false })
  const off = vi.spyOn(media, 'removeEventListener')
  vi.stubGlobal('matchMedia', () => media)
  try {
    function Check() {
      return <i>{String(usePrefersReducedMotion())}</i>
    }
    expect(renderToString(<Check />)).toBe('<i>true</i>')
    const { result, unmount } = renderHook(usePrefersReducedMotion)
    for (const state of [true, false, true]) {
      act(() => {
        media.matches = state
        media.dispatchEvent(new Event('change'))
      })
      expect(result.current).toBe(state)
    }
    unmount()
    expect(off).toHaveBeenCalledOnce()
  } finally {
    vi.unstubAllGlobals()
  }
})
