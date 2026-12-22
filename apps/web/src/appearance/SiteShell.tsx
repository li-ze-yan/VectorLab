import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useRouter, useRouterState } from '@tanstack/react-router'
import { cn } from '@vector-lab/ui'
import { Brand } from '../art'
import { useTheme } from '../modules/theme'
import { useParticles } from '../modules/particles'
import { Appearance } from './Appearance'

type Props = { children: ReactNode; theme: ReturnType<typeof useTheme> }
type Controls = {
  particles?: ReturnType<typeof useParticles>
  expanded: boolean
  onExpand?: (value: boolean) => void
}

function Chrome({ children, theme, particles, expanded, onExpand }: Props & Controls) {
  return (
    <div
      data-particle-view={expanded || undefined}
      className="isolate flex min-h-dvh w-full flex-col [overflow-wrap:anywhere]"
    >
      {particles && (
        <div
          ref={particles.hostRef}
          aria-hidden="true"
          data-particles
          className="pointer-events-none fixed inset-0 -z-10 overflow-hidden [&>canvas]:block [&>canvas]:size-full"
        />
      )}
      <header
        data-no-particles
        className={cn(
          expanded
            ? 'fixed inset-x-0 bottom-0 z-30 pb-[max(1rem,env(safe-area-inset-bottom))]'
            : 'relative top-0 z-30 border-b border-line pt-[env(safe-area-inset-top)] before:absolute before:inset-0 before:-z-10 before:bg-glass before:backdrop-blur-xl focus-within:sticky has-aria-expanded:sticky [@media(min-height:440px)]:sticky',
        )}
      >
        <div
          className={cn(
            'mx-auto flex w-full max-w-shell items-center pr-[max(var(--spacing-gutter),env(safe-area-inset-right))] pl-[max(var(--spacing-gutter),env(safe-area-inset-left))]',
            expanded ? 'justify-center' : 'min-h-18 flex-wrap justify-between gap-x-1 py-2',
          )}
        >
          <nav
            className={cn('flex items-center gap-2 sm:gap-5', expanded && 'hidden')}
            aria-label="主导航"
          >
            <Link
              to="/"
              className="inline-flex min-h-11 items-center gap-2 rounded-md text-xl font-bold tracking-tight"
              aria-label="Vector Lab 首页"
            >
              <Brand />
              <span
                className={cn(
                  particles ? 'hidden min-[450px]:inline' : 'hidden min-[375px]:inline',
                )}
              >
                Vector Lab
              </span>
            </Link>
            <Link
              to="/docs"
              className="inline-flex min-h-11 items-center gap-4 rounded-sm px-1 text-sm font-medium text-muted hover:text-ink aria-[current=page]:text-ink sm:before:h-5 sm:before:border-l sm:before:border-line"
            >
              文档
            </Link>
            {!particles && (
              <Link
                to="/docs/$slug"
                params={{ slug: 'coordinates' }}
                hash="坐标原点"
                className="hidden min-h-11 items-center rounded-sm text-sm text-muted hover:text-ink sm:inline-flex"
              >
                快速开始
              </Link>
            )}
          </nav>
          <Appearance theme={theme} particles={particles} expanded={expanded} onExpand={onExpand} />
        </div>
      </header>
      <div
        inert={expanded}
        aria-hidden={expanded}
        className={cn(
          'mx-auto flex w-full max-w-shell flex-1 flex-col pr-[max(var(--spacing-gutter),env(safe-area-inset-right))] pb-[env(safe-area-inset-bottom)] pl-[max(var(--spacing-gutter),env(safe-area-inset-left))]',
          expanded && 'invisible pt-[calc(4.5rem+1px+env(safe-area-inset-top))]',
        )}
      >
        {children}
        <footer
          data-no-particles
          className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t border-line py-6 font-mono text-xs text-muted"
        >
          <span className="tracking-widest">VECTOR LAB</span>
          <div className="flex flex-wrap items-center gap-4">
            <span>v{__VERSION__}</span>
            <a
              href="/version.txt"
              aria-label={'构建版本 ' + __REVISION__.slice(0, 12)}
              className="inline-flex min-h-8 items-center gap-2 rounded-sm hover:text-ink"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 20 20"
                className="size-4 fill-none stroke-current"
                strokeWidth="1.6"
              >
                <path d="M1 10H6M14 10H19" />
                <circle cx="10" cy="10" r="4" />
              </svg>
              {__REVISION__.slice(0, 12)}
            </a>
          </div>
        </footer>
      </div>
    </div>
  )
}

function Reader({ children, theme }: Props) {
  const router = useRouter()
  const [expanded, setExpanded] = useState(false)
  const readingTop = useRef<number | undefined>(undefined)
  // 只有手动返回同一篇文章才复用之前的阅读位置。跨篇和历史导航交给路由恢复。
  useLayoutEffect(
    () =>
      router.subscribe('onBeforeNavigate', ({ hrefChanged }) => {
        if (!hrefChanged) return
        readingTop.current = undefined
        setExpanded(false)
      }),
    [router],
  )
  useLayoutEffect(() => {
    if (!expanded && readingTop.current !== undefined) {
      window.scrollTo(0, readingTop.current)
      readingTop.current = undefined
    }
  }, [expanded])
  const particles = useParticles({ progress: theme.progress, expanded })
  return (
    <Chrome
      theme={theme}
      particles={particles}
      expanded={expanded}
      onExpand={(show) => {
        if (show) readingTop.current = window.scrollY
        setExpanded(show)
      }}
    >
      {children}
    </Chrome>
  )
}

export function SiteShell({
  children,
  initial,
}: {
  children: ReactNode
  initial: 'light' | 'dark' | undefined
}) {
  const theme = useTheme(initial)
  const reading = useRouterState({
    select: (state) => {
      const match = state.matches.at(-1)
      return (
        match?.status === 'success' &&
        (match.routeId === '/docs' || (match.routeId === '/docs/$slug' && !!match.loaderData))
      )
    },
  })
  return reading ? (
    <Reader theme={theme}>{children}</Reader>
  ) : (
    <Chrome theme={theme} expanded={false}>
      {children}
    </Chrome>
  )
}
