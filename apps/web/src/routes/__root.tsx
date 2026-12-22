import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRouteWithContext,
  useRouter,
} from '@tanstack/react-router'
import type { ReactNode } from 'react'
import type { AppContext } from '../health'
import { GlobalLoading } from '../loading/GlobalLoading'
import { Problem } from '../pages'
import { SiteShell } from '../appearance/SiteShell'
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
    <html lang="zh-CN" data-theme={router.options.context.initialTheme}>
      <head>
        <HeadContent />
      </head>
      <body>
        <GlobalLoading nonce={router.options.ssr?.nonce} />
        <SiteShell initial={router.options.context.initialTheme}>{children}</SiteShell>
        <Scripts />
      </body>
    </html>
  )
}
