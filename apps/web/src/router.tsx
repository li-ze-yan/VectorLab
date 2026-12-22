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
    nonce: getRequestHeader('x-vector-nonce'),
    transport: serverOptions(),
    signal: getRequest().signal,
  }))
  .client(() => ({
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
const tree = root.addChildren([indexRoute, ...laboratory(root)] as const)

export function getRouter() {
  const { nonce, transport, signal } = environment()
  const context = createAppContext(transport, signal)
  const router = createRouter({
    routeTree: tree,
    context: { checkHealth: context.checkHealth, navigation: context.navigation },
    dehydrate: () => ({ queries: context.dehydrate() }),
    hydrate: (payload) => context.hydrate(payload?.queries),
    ssr: { nonce },
    scrollRestoration: true,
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
