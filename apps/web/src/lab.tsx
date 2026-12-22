import { createRoute, Link } from '@tanstack/react-router'
import type { ComponentType } from 'react'
import { CanvasWorkspace, ModelWorkspace } from './graphics/controls'
import type { Route as Root } from './routes/__root'
import { Problem } from './pages'
import { navigationFixtures } from './navigation-lab'

function canvasPage(title: string, View: ComponentType) {
  return function Lab() {
    return (
      <main className="mx-auto w-full max-w-7xl flex-1 py-8">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold text-ink">{title}</h1>
          <nav aria-label="视图" className="flex flex-wrap gap-5 text-sm font-medium text-muted">
            <Link to="/" className="py-3 hover:text-accent">
              首页
            </Link>
            <Link
              to="/lab/2d"
              className="py-3 underline-offset-4 hover:text-accent aria-[current=page]:text-accent aria-[current=page]:underline"
            >
              二维画布
            </Link>
            <Link
              to="/lab/3d"
              className="py-3 underline-offset-4 hover:text-accent aria-[current=page]:text-accent aria-[current=page]:underline"
            >
              三维模型
            </Link>
          </nav>
        </div>
        <View />
      </main>
    )
  }
}

export function laboratory(parent: typeof Root) {
  return [
    ...navigationFixtures(parent),
    createRoute({
      getParentRoute: () => parent,
      path: '/lab/2d',
      head: () => ({ meta: [{ title: '二维画布 · Vector Lab' }] }),
      component: canvasPage('二维画布', CanvasWorkspace),
    }),
    createRoute({
      getParentRoute: () => parent,
      path: '/lab/3d',
      head: () => ({ meta: [{ title: '三维模型 · Vector Lab' }] }),
      component: canvasPage('三维模型', ModelWorkspace),
    }),
    createRoute({
      getParentRoute: () => parent,
      path: '/lab/error',
      loader: () => ({ state: 'error' }),
      head: () => ({ meta: [{ title: '页面发生错误 · Vector Lab' }] }),
      component: () => <Problem status={500} />,
    }),
  ] as const
}
