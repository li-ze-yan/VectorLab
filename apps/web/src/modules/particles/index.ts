import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { usePageVisibility, useViewport } from '@vector-lab/hooks'
import { usePrefersReducedMotion } from '@vector-lab/motion/react'
import type { MotionValue } from 'motion/react'
import type { mountParticles, ParticleSettings } from './particle-engine'
import { particlePreferences } from './store'
import type { ParticleMode } from './persistence'

export type { ParticleMode }
type Engine = Awaited<ReturnType<typeof mountParticles>>

export function useParticles({
  progress,
  expanded,
}: {
  progress: MotionValue<number>
  expanded: boolean
}) {
  const [scope] = useState(particlePreferences)
  useEffect(() => scope.mount(), [scope])
  const { mode, paused, notice } = scope.usePreference()
  const reduced = usePrefersReducedMotion()
  const visible = usePageVisibility()
  const { frame: hostRef, width, height, dpr } = useViewport()
  const settings = useRef<ParticleSettings | null>(null)
  const engine = useRef<Engine>(undefined)
  const [status, setStatus] = useState<'pending' | 'ready' | 'error'>('pending')
  const [attempt, retryAttempt] = useState(0)
  const canMount = width > 0 && height > 0
  useLayoutEffect(() => {
    if (!canMount) return
    settings.current = {
      width,
      height,
      dpr,
      visible,
      paused,
      reduced,
      expanded,
      mode,
    }
    engine.current?.update(settings.current)
  }, [width, height, dpr, canMount, visible, paused, reduced, expanded, mode])
  useEffect(() => {
    const host = hostRef.current
    if (import.meta.env.SSR || !canMount || !host) return
    const controller = new AbortController()
    const { signal } = controller
    // 只给装饰分包设置局部期限。正文和全局 Loading 无需等待 GPU。
    const deadline = window.setTimeout(fail, 12000)
    function fail() {
      if (signal.aborted) return
      window.clearTimeout(deadline)
      engine.current = undefined
      controller.abort()
      setStatus('error')
    }
    function ready() {
      if (!signal.aborted) setStatus('ready')
    }
    void import('./particle-engine')
      .then(async ({ mountParticles }) => {
        if (signal.aborted) return
        const mounted = await mountParticles(host, progress, signal, ready, fail)
        if (signal.aborted || !mounted || !settings.current) return
        window.clearTimeout(deadline)
        engine.current = mounted
        mounted.update(settings.current)
      })
      .catch(fail)
    return () => {
      window.clearTimeout(deadline)
      engine.current = undefined
      controller.abort()
    }
  }, [hostRef, progress, attempt, canMount])
  const ready = canMount && status === 'ready'
  return {
    hostRef,
    mode,
    paused,
    reduced,
    ready,
    notice,
    error: status === 'error' ? '粒子背景暂不可用，已保留静态背景。' : undefined,
    retry() {
      if (status !== 'error') return
      setStatus('pending')
      retryAttempt((value) => value + 1)
    },
    setMode(mode: ParticleMode) {
      if (ready && engine.current) scope.setMode(mode)
    },
    togglePause() {
      if (ready && !reduced && engine.current) scope.togglePause()
    },
    pulse() {
      if (ready && !reduced && !paused) engine.current?.pulse()
    },
  }
}
