import { Link, useLoaderData, useRouteContext, useRouter } from '@tanstack/react-router'
import { Button, cn, spring, usePrefersReducedMotion } from '@vector-lab/ui'
import { motion, useAnimate } from 'motion/react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Health } from './health'
import { Sculpture } from './art'

type View = Health['state'] | 'pending' | 404 | 500

const messages = {
  ready: ['系统状态', '服务运行正常', '所有服务均已就绪。'],
  unavailable: ['503 · 服务异常', '服务暂不可用', '连接暂时中断，请稍后重试。'],
  offline: ['网络已断开', '暂时无法确认', '请检查网络连接后重试。'],
  pending: ['状态待确认', '正在检查服务', '正在获取最新的服务状态。'],
  404: ['404 · NOT FOUND', '页面未找到', '这个地址可能已更改，或页面已被移除。'],
  500: ['500 · SERVER ERROR', '页面发生错误', '暂时无法显示此页面，请刷新或返回首页。'],
}

function Status({
  state,
  children,
  requestId,
}: {
  state: View
  children: ReactNode
  requestId?: string
}) {
  const [label, title, detail] = messages[state]
  const reduced = usePrefersReducedMotion()
  const fault = state !== 'ready' && state !== 'pending'
  const [heading, animate] = useAnimate<HTMLHeadingElement>()
  const last = useRef(state)
  useEffect(() => {
    if (last.current === state) return
    last.current = state
    if (reduced) return
    const playback = animate(heading.current, { y: [3, 0] }, spring)
    return () => playback.complete()
  }, [state, reduced, heading, animate])
  return (
    <main className="@container flex w-full flex-1 items-center py-8 md:py-12">
      <div className="grid w-full items-center gap-6 @3xl:grid-cols-2 @3xl:gap-0">
        <section className="order-2 min-w-0 text-center @3xl:order-1 @3xl:pl-[5%] @3xl:text-left">
          <div role="status" aria-live="polite" aria-atomic="true">
            <span
              className={cn(
                'inline-flex items-center gap-2.5 text-sm font-medium tracking-wide',
                state === 'ready' ? 'text-positive' : fault ? 'text-negative' : 'text-muted',
              )}
            >
              <span
                aria-hidden="true"
                className="size-2 rounded-full bg-current ring-4 ring-current/10"
              />
              {label}
            </span>
            <h1
              ref={heading}
              className="mt-5 text-[clamp(1.875rem,5cqw,4rem)] leading-tight font-semibold tracking-tight text-balance text-ink"
            >
              {title}
            </h1>
            <p className="mt-4 leading-7 text-pretty text-muted md:text-lg">{detail}</p>
            {requestId && fault ? (
              <p className="mt-3 font-mono text-xs text-muted">请求编号 {requestId}</p>
            ) : null}
          </div>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-4 @3xl:justify-start">
            {children}
          </div>
        </section>
        <div className="order-1 mx-auto w-full max-w-[min(78%,35dvh)] @3xl:order-2 @3xl:max-w-none">
          <Sculpture fault={fault} />
        </div>
      </div>
    </main>
  )
}

function Retry({ busy, label, run }: { busy: boolean; label: string; run: () => void }) {
  const reduced = usePrefersReducedMotion()
  return (
    <Button
      busy={busy}
      onClick={run}
      className={cn(
        'rounded-full bg-accent px-5 py-3 text-on-accent focus-visible:outline-focus',
        !busy && 'hover:bg-accent-hover',
      )}
    >
      <motion.svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className="size-4 fill-none stroke-current"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        animate={{ rotate: busy && !reduced ? 360 : 0 }}
        transition={
          busy && !reduced ? { ease: 'linear', duration: 1, repeat: Infinity } : { duration: 0 }
        }
      >
        <path d="M20 11a8 8 0 1 0-.8 5M20 4v7h-7" />
      </motion.svg>
      {busy ? '正在检查' : label}
    </Button>
  )
}

export function Problem({ status }: { status: 404 | 500 }) {
  return (
    <Status state={status}>
      <Link
        to="/"
        className="inline-flex min-h-11 items-center rounded-full bg-accent px-6 text-sm font-semibold text-on-accent hover:bg-accent-hover"
      >
        返回首页
      </Link>
      {status === 500 && (
        <Button
          variant="outline"
          className="rounded-full border-control bg-surface text-ink hover:bg-selected focus-visible:outline-focus"
          onClick={() => location.reload()}
        >
          重新加载
        </Button>
      )}
    </Status>
  )
}

export function HealthPending() {
  return <Status state="pending">{null}</Status>
}

export function HealthPage() {
  const initial = useLoaderData({ from: '/' }) as Health
  return <HealthResult key={initial.requestId ?? initial.state} initial={initial} />
}

function HealthResult({ initial }: { initial: Health }) {
  const context = useRouteContext({ from: '/' })
  const router = useRouter()
  const [result, setResult] = useState<Health | { state: 'pending'; requestId?: undefined }>(
    initial,
  )
  const [busy, setBusy] = useState(false)
  const active = useRef<AbortController | null>(null)
  const refresh = useCallback(() => {
    if (active.current) return
    if (!navigator.onLine) {
      setResult({ state: 'offline' })
      return
    }
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    void context
      .checkHealth(controller.signal)
      .then((fresh) => {
        if (!controller.signal.aborted) setResult(fresh)
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ state: 'unavailable' })
      })
      .finally(() => {
        if (active.current === controller) {
          active.current = null
          setBusy(false)
        }
      })
  }, [context])
  useEffect(() => {
    const cancel = () => {
      active.current?.abort()
      active.current = null
      setBusy(false)
    }
    const offline = () => {
      cancel()
      setResult({ state: 'offline' })
    }
    const resume = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      setResult({ state: 'pending' })
      refresh()
    }
    const unsubscribe = router.subscribe('onBeforeNavigate', ({ pathChanged }) => {
      if (pathChanged) cancel()
    })
    if (!navigator.onLine) offline()
    window.addEventListener('offline', offline)
    window.addEventListener('pagehide', cancel)
    window.addEventListener('pageshow', resume)
    return () => {
      unsubscribe()
      active.current?.abort()
      active.current = null
      window.removeEventListener('offline', offline)
      window.removeEventListener('pagehide', cancel)
      window.removeEventListener('pageshow', resume)
    }
  }, [refresh, router])
  return (
    <Status state={result.state} requestId={result.requestId}>
      <Retry run={refresh} busy={busy} label={result.state === 'ready' ? '重新检查' : '重试'} />
    </Status>
  )
}
