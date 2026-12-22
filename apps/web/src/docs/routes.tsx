import { createRoute, Link, notFound, useLoaderData } from '@tanstack/react-router'
import { waitForChunk } from '@vector-lab/router'
import { Button } from '@vector-lab/ui'
import type { Route as Root } from '../routes/__root'
import type { AppContext } from '../health'
import { Reading } from './Reading'
import type { Article, Summary } from './types'

const outlines = import.meta.glob<Summary>('../../content/*.md', {
  eager: true,
  query: '?outline',
  import: 'default',
})
const sources = import.meta.glob<{ revision: string; default: Article }>('../../content/*.md')
const entries = Object.entries(outlines).sort(([a], [b]) =>
  a.localeCompare(b, 'en', { numeric: true }),
)
const catalogue = entries.map(([, item]) => item)
const deadline = 10000

async function load(slug: string, context: AppContext, route: AbortSignal) {
  const entry = entries.find(([, item]) => item.slug === slug)
  if (!entry) throw notFound()
  const task = context.navigation.signal
  const signal = task ? AbortSignal.any([task, route]) : route
  try {
    const [path, outline] = entry
    const result = await waitForChunk(sources[path], signal, deadline)
    if (
      result.revision !== __REVISION__ ||
      result.default?.slug !== slug ||
      result.default.digest !== outline.digest
    )
      throw new Error('文章版本不匹配')
    return result.default
  } catch {
    signal.throwIfAborted()
    throw new Error('未能取得当前版本的文章')
  }
}

function Page() {
  const article = useLoaderData({ strict: false }) as Article
  return <Reading key={article.slug} catalogue={catalogue} article={article} />
}

function Unavailable() {
  return (
    <main
      className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-start gap-5 py-12"
      data-reading=""
    >
      <h1 className="text-2xl font-semibold">文章暂时无法加载</h1>
      <p role="alert" className="text-muted">
        请检查网络连接，或重新加载以获取当前版本。
      </p>
      <Button
        className="bg-accent text-on-accent hover:bg-accent-hover focus-visible:outline-focus"
        onClick={() => location.reload()}
      >
        重新加载文章
      </Button>
      <Link to="/docs" className="inline-flex min-h-11 items-center underline underline-offset-4">
        返回文档目录
      </Link>
    </main>
  )
}

export function docsRoutes(parent: typeof Root) {
  const getParentRoute = () => parent
  return [
    createRoute({
      getParentRoute,
      path: '/docs',
      head: () => ({ meta: [{ title: '文档 · Vector Lab' }] }),
      component: () => <Reading catalogue={catalogue} />,
    }),
    createRoute({
      getParentRoute,
      path: '/docs/$slug',
      loader: ({ params, context, abortController }) =>
        load(params.slug, context, abortController.signal),
      head: ({ loaderData }) => ({
        meta: loaderData
          ? [
              { title: loaderData.title + ' · Vector Lab' },
              { name: 'description', content: loaderData.description },
            ]
          : [],
      }),
      staleTime: Infinity,
      component: Page,
      errorComponent: Unavailable,
    }),
  ] as const
}
