import {
  CatchBoundary,
  createRoute,
  Link,
  useNavigate,
  useLoaderData,
} from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { Button } from '@vector-lab/ui'
import { waitForChunk } from '@vector-lab/router'
import type { Route as Root } from './routes/__root'
import type { AppContext } from './health'

const requiredDeadline = 1200

async function required(context: AppContext, route: AbortSignal) {
  const task = context.navigation.signal
  const signal = task ? AbortSignal.any([task, route]) : route
  try {
    const page = await waitForChunk(() => import('./RequiredPage'), signal, requiredDeadline)
    if (page.revision !== __REVISION__) throw new Error('资源版本已更新')
    if (!import.meta.env.SSR) performance.mark('vector:required-chunk')
    return page.pageData()
  } catch {
    signal.throwIfAborted()
    throw new Error('页面资源不可用')
  }
}

function NavigationLab() {
  const navigate = useNavigate()
  return (
    <main className="flex min-h-[180dvh] flex-col items-start gap-6 py-8">
      <h1 className="text-2xl font-semibold">导航验证</h1>
      <nav aria-label="导航验证" className="flex flex-wrap items-center gap-5">
        <Link to="/lab/required" className="py-3 underline">
          进入目标页
        </Link>
        <Button onClick={() => void navigate({ to: '/lab/slow' })}>等待关键数据</Button>
        <Link to="/lab/fault-loader" className="py-3 underline">
          加载异常
        </Link>
        <Link to="/lab/fault-render" className="py-3 underline">
          渲染异常
        </Link>
        <Link to="/lab/deferred" className="py-3 underline">
          延迟数据
        </Link>
        <Link to="/lab/local-render" className="py-3 underline">
          局部渲染
        </Link>
        <Link to="/lab/navigation" hash="end" className="py-3 underline">
          跳到页尾
        </Link>
      </nav>
      <Link id="end" className="mt-auto py-3 underline" to="/lab/required">
        从页尾进入
      </Link>
    </main>
  )
}

function Required() {
  const { title, content } = useLoaderData({ strict: false }) as ReturnType<
    typeof import('./RequiredPage').pageData
  >
  return (
    <main className="flex flex-1 flex-col items-start gap-5 py-8">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p>{content}</p>
      <Link to="/lab/navigation" className="py-3 underline">
        返回导航验证
      </Link>
    </main>
  )
}

function FailedChunk() {
  return (
    <main className="flex flex-1 flex-col items-start gap-5 py-8">
      <h1 className="text-2xl font-semibold">页面资源未能加载</h1>
      <p role="alert">请检查网络连接，或刷新以获取最新版本。</p>
      <Button onClick={() => location.reload()}>重新加载此页</Button>
      <Link to="/lab/navigation" className="py-3 underline">
        返回导航验证
      </Link>
    </main>
  )
}

function throwRender(): never {
  throw new Error('private-render-fixture')
}
function deferred() {
  const details = new Promise<string>((_, reject) =>
    setTimeout(() => reject(new Error('private-deferred-fixture')), 450),
  ).catch(() => {
    throw new Error('详细内容不可用')
  })
  // 先安装拒绝处理器，避免流式接管之前出现未处理的拒绝。
  void details.catch(() => {})
  return { details }
}

function Detail({ data }: { data?: Promise<string> }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    if (!data) setFailed(true)
    else
      void data.catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
    }
  }, [data])
  if (failed) {
    if (!data) throwRender()
    throw new Error('详细内容不可用')
  }
  return <p role="status">正在准备详细内容…</p>
}

function Partial() {
  const { details } = (useLoaderData({ strict: false }) ?? {}) as { details?: Promise<string> }
  const [restored, setRestored] = useState(false)
  return (
    <main className="flex flex-1 flex-col items-start gap-6 py-8">
      <h1 className="text-2xl font-semibold">主要内容可用</h1>
      <Link to="/lab/navigation" className="py-3 underline">
        返回导航验证
      </Link>
      {restored ? (
        <p role="status">已恢复简要视图</p>
      ) : (
        <CatchBoundary
          getResetKey={() => 0}
          errorComponent={() => (
            <div role="alert" className="flex flex-wrap items-center gap-4">
              详细内容暂不可用
              <Button onClick={() => setRestored(true)}>恢复简要视图</Button>
            </div>
          )}
        >
          <Detail data={details} />
        </CatchBoundary>
      )}
    </main>
  )
}

export function navigationFixtures(parent: typeof Root) {
  const getParentRoute = () => parent
  return [
    createRoute({ getParentRoute, path: '/lab/navigation', component: NavigationLab }),
    createRoute({
      getParentRoute,
      path: '/lab/required',
      gcTime: 0,
      loader: ({ context, abortController }) => required(context, abortController.signal),
      component: Required,
      errorComponent: FailedChunk,
    }),
    createRoute({
      getParentRoute,
      path: '/lab/slow',
      gcTime: 0,
      loader: async ({ context, abortController }) => {
        const data = await required(context, abortController.signal)
        const verdict = await context.checkHealth(abortController.signal)
        if (verdict.state !== 'ready') throw new Error('关键数据未就绪')
        return data
      },
      component: Required,
    }),
    createRoute({
      getParentRoute,
      path: '/lab/fault-loader',
      loader: () => {
        throw new Error('private-loader-fixture')
      },
      onError: () => {
        throw new Error('页面加载异常')
      },
    }),
    createRoute({ getParentRoute, path: '/lab/fault-render', component: throwRender }),
    createRoute({ getParentRoute, path: '/lab/deferred', loader: deferred, component: Partial }),
    createRoute({ getParentRoute, path: '/lab/local-render', component: Partial }),
  ] as const
}
