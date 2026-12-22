import { useEffect, useState } from 'react'
import { useRouter } from '@tanstack/react-router'
import { animate } from 'motion'
import { spring } from '@vector-lab/ui'
import bootstrap from './bootstrap.js?raw'

type Effect = (
  from: number,
  to: number,
  update: (opacity: number) => void,
  finish: () => void,
) => () => void
type Coordinator = {
  id: number
  takeOver: (effect: Effect) => void
  begin: () => number
  finish: (id: number) => void
  fail: () => void
}
declare global {
  interface Window {
    vectorLoading?: Coordinator
  }
}

function firstFrame(run: () => void) {
  if (document.hidden) {
    run()
    return
  }
  const frame = requestAnimationFrame(done)
  function cancel() {
    cancelAnimationFrame(frame)
    document.removeEventListener('visibilitychange', done)
  }
  function done() {
    cancel()
    run()
  }
  document.addEventListener('visibilitychange', done, { once: true })
  return cancel
}

export function GlobalLoading({ nonce }: { nonce?: string }) {
  const router = useRouter()
  const [failure, setFailure] = useState(false)
  useEffect(() => {
    const control = window.vectorLoading
    const navigation = router.options.context.navigation
    let task = navigation.begin()
    control?.takeOver((from, to, update, finish) => {
      const animation = animate(from, to, { ...spring, onUpdate: update, onComplete: finish })
      return () => animation.stop()
    })
    let cancelFrame: (() => void) | undefined
    function ready() {
      const frameTask = task
      const id = control?.id
      const location = router.state.location

      cancelFrame?.()
      cancelFrame = firstFrame(() => {
        if (id !== control?.id || router.state.isLoading || router.state.location !== location)
          return
        frameTask.finish(() => {
          performance.mark('vector:first-frame')
          if (id !== undefined) control?.finish(id)
        })
      })
    }
    ready()
    // TanStack compares with the last resolved URL. Back while loading may
    // return to that URL and still replace the pending destination.
    let destination = router.state.location.pathname
    const begin = router.subscribe('onBeforeNavigate', (event) => {
      if (destination !== event.toLocation.pathname) {
        destination = event.toLocation.pathname
        cancelFrame?.()
        if (task.isCurrent()) performance.mark('vector:cancelled')
        task = navigation.begin()
        control?.begin()
      }
    })
    const end = router.subscribe('onResolved', ready)
    const unexpected = (event: ErrorEvent | PromiseRejectionEvent) => {
      if (event.target !== window) return
      event.preventDefault()
      const cause: unknown = 'reason' in event ? event.reason : event.error
      if ((cause instanceof Error || cause instanceof DOMException) && cause.name === 'AbortError')
        return
      console.error('页面异常', { category: event.type })
      setFailure(true)
    }
    window.addEventListener('error', unexpected)
    window.addEventListener('unhandledrejection', unexpected)
    return () => {
      cancelFrame?.()
      navigation.cancel()
      begin()
      end()
      window.removeEventListener('error', unexpected)
      window.removeEventListener('unhandledrejection', unexpected)
    }
  }, [router])
  return (
    <>
      <div
        hidden
        suppressHydrationWarning
        id="global-loading"
        popover="manual"
        role="status"
        className="fixed inset-0 z-(--layer-loading) m-0 h-dvh w-full border-0 bg-transparent p-0 text-ink"
      >
        <div
          suppressHydrationWarning
          className="relative top-[var(--visible-y,0px)] left-[var(--visible-x,0px)] z-10 flex h-[var(--visible-h,100%)] w-[var(--visible-w,100%)] items-center justify-center pt-[max(1rem,env(safe-area-inset-top))] pr-[env(safe-area-inset-right)] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[env(safe-area-inset-left)] data-[placement=bottom]:items-end data-[placement=top]:items-start"
        >
          <span className="rounded-full bg-ink px-5 py-3 text-center text-sm wrap-anywhere text-canvas shadow-md">
            正在加载…
          </span>
        </div>
        <div
          suppressHydrationWarning
          data-loading-shade
          aria-hidden="true"
          className="absolute inset-0 bg-ink/10"
        />
      </div>
      <div
        hidden={!failure}
        suppressHydrationWarning
        id="startup-failure"
        role="alert"
        className="bg-ink pt-[max(1rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-4 pl-[max(1rem,env(safe-area-inset-left))] text-center text-sm wrap-anywhere text-canvas"
      >
        页面未能完整加载。
        <a
          href="/"
          className="inline-flex min-h-11 items-center underline underline-offset-4 focus-visible:outline-canvas"
        >
          重新加载首页
        </a>
      </div>
      <script nonce={nonce} dangerouslySetInnerHTML={{ __html: bootstrap }} />
    </>
  )
}
