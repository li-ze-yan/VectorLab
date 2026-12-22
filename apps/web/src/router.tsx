import { createRouter, createRoute } from '@tanstack/react-router'
import { createIsomorphicFn } from '@tanstack/react-start'
import { getRequest, getRequestHeader } from '@tanstack/react-start/server'
import { QueryClientProvider } from '@tanstack/react-query'
import { lazy, Suspense, useEffect, useState } from 'react'
import { MotionConfig } from 'motion/react'
import { spring } from '@vector-lab/ui'
import { restorationKey } from '@vector-lab/router'
import { createAppContext } from './app-context'
import { serverOptions } from './transport.server'
import { Route as root } from './routes/__root'
import { HealthPage, HealthPending, Problem } from './pages'
import { laboratory } from './lab'
import { docsRoutes } from './docs/routes'
import { parseThemeCookie } from './modules/theme'

const Diagnostics =
  import.meta.env.DEV && !import.meta.env.SSR && import.meta.env.VITE_VECTOR_DEVTOOLS === '1'
    ? lazy(() => import('./query-debug').catch(() => ({ default: () => <></> })))
    : null

function DebugSlot({ source }: { source: ReturnType<typeof createAppContext>['client'] }) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    setMounted(true)
  }, [])
  if (!mounted || !Diagnostics) return null
  return (
    <Suspense fallback={null}>
      <Diagnostics source={source} />
    </Suspense>
  )
}

const environment = createIsomorphicFn()
  .server(() => ({
    initialTheme: parseThemeCookie(getRequestHeader('cookie')),
    nonce: getRequestHeader('x-vector-nonce'),
    transport: serverOptions(),
    signal: getRequest().signal,
  }))
  .client(() => ({
    initialTheme: document.documentElement.dataset.theme,
    nonce: document.querySelector<HTMLScriptElement>('script[nonce]')?.nonce,
    transport: {},
    signal: undefined,
  }))

const indexRoute = createRoute({
  getParentRoute: () => root,
  path: '/',
  loader: ({ context, abortController }) => context.checkHealth(abortController.signal),
  component: HealthPage,
  pendingComponent: HealthPending,
  gcTime: 0,
  staleTime: 0,
  head: () => ({ meta: [{ title: '服务状态 · Vector Lab' }] }),
})

// The production Vite alias replaces this module before route and asset discovery.
const tree = root.addChildren([indexRoute, ...docsRoutes(root), ...laboratory(root)] as const)

export function getRouter() {
  const { nonce, transport, signal, initialTheme } = environment()
  const context = createAppContext(transport, signal)
  let firstPaint = true
  const router = createRouter({
    routeTree: tree,
    context: {
      checkHealth: context.checkHealth,
      navigation: context.navigation,
      ...(initialTheme === 'light' || initialTheme === 'dark' ? { initialTheme } : {}),
    },
    dehydrate: () => ({ queries: context.dehydrate() }),
    hydrate: (payload) => context.hydrate(payload?.queries),
    ssr: { nonce },
    scrollRestoration: ({ location }) => {
      if (import.meta.env.SSR || !firstPaint) return true
      firstPaint = false
      // SSR 文章在主分包到达前就可操作。不要把读者已定位的目录或段落推回页首。
      return !(
        (location.pathname === '/docs' || location.pathname.startsWith('/docs/')) &&
        (window.scrollY > 0 ||
          document.querySelector('[data-directory]')?.contains(document.activeElement))
      )
    },
    getScrollRestorationKey: restorationKey,
    defaultPreload: false,
    defaultPendingMinMs: 0,
    defaultPendingMs: 0,
    defaultNotFoundComponent: () => <Problem status={404} />,
    defaultErrorComponent: () => <Problem status={500} />,
    Wrap: ({ children }) => (
      <QueryClientProvider client={context.client}>
        <MotionConfig reducedMotion="user" transition={spring}>
          {children}
        </MotionConfig>
        {Diagnostics && <DebugSlot source={context.client} />}
      </QueryClientProvider>
    ),
  })
  if (import.meta.env.SSR) {
    // Start attaches serverSsr after the factory returns, before the first load.
    const stop = router.subscribe('onBeforeLoad', () => {
      stop()
      router.serverSsr?.onCleanup(context.dispose)
    })
  }
  return router
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
