import {
  HeadContent,
  Link,
  Outlet,
  Scripts,
  createRootRouteWithContext,
  useRouter,
} from '@tanstack/react-router'
import type { ReactNode } from 'react'
import type { AppContext } from '../health'
import { GlobalLoading } from '../loading/GlobalLoading'
import { Problem } from '../pages'
import { Brand } from '../art'
import css from '../styles.css?url'

export const Route = createRootRouteWithContext<AppContext>()({
  head: ({ matches }) => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
      { name: 'revision', content: __REVISION__ },
      {
        title: matches.some((match) => match.status === 'notFound')
          ? '页面未找到 · Vector Lab'
          : 'Vector Lab',
      },
    ],
    links: [
      { rel: 'stylesheet', href: css },
      {
        rel: 'icon',
        href:
          'data:image/svg+xml,' +
          encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 44 40"><path fill="#244cde" d="M1 4h10l12 24-5 10zM16 4h9l5 10-5 10zM33 4h10L26 38h-6z"/></svg>',
          ),
      },
    ],
  }),
  shellComponent: Document,
  component: Outlet,
  notFoundComponent: () => <Problem status={404} />,
  errorComponent: () => <Problem status={500} />,
})

function Document({ children }: { children: ReactNode }) {
  const router = useRouter()
  return (
    <html lang="zh-CN">
      <head>
        <HeadContent />
      </head>
      <body>
        <GlobalLoading nonce={router.options.ssr?.nonce} />
        <div className="mx-auto flex min-h-dvh w-full max-w-shell flex-col pt-[env(safe-area-inset-top)] pr-[max(var(--spacing-gutter),env(safe-area-inset-right))] pb-[env(safe-area-inset-bottom)] pl-[max(var(--spacing-gutter),env(safe-area-inset-left))] [overflow-wrap:anywhere]">
          <header className="flex min-h-20 flex-wrap items-center justify-between gap-3 border-b border-line py-4 sm:min-h-24">
            <Link
              to="/"
              aria-label="Vector Lab 首页"
              className="flex items-center gap-2.5 rounded-md text-xl font-bold tracking-tight"
            >
              <Brand /> Vector Lab
            </Link>
            <span className="font-mono text-xs tracking-wide text-muted">v{__VERSION__}</span>
          </header>
          {children}
          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-6 font-mono text-xs text-muted">
            <span className="tracking-widest">VECTOR LAB</span>
            <a
              href="/version.txt"
              aria-label={'构建版本 ' + __REVISION__.slice(0, 12)}
              className="inline-flex min-h-8 items-center gap-2 rounded-sm hover:text-accent"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 20 20"
                className="size-5 fill-none stroke-current"
                strokeWidth="1.6"
              >
                <path d="M1 10H6M14 10H19" />
                <circle cx="10" cy="10" r="3.75" />
              </svg>
              {__REVISION__.slice(0, 12)}
            </a>
          </footer>
        </div>
        <Scripts />
      </body>
    </html>
  )
}
