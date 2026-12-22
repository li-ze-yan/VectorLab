import { Link, useRouter } from '@tanstack/react-router'
import { restorationKey } from '@vector-lab/router'
import { cn } from '@vector-lab/ui'
import { motion } from 'motion/react'
import { spring } from '@vector-lab/motion/presets'
import { usePrefersReducedMotion } from '@vector-lab/motion/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Body } from './Body'
import type { Article, Summary } from './types'

type Props = { catalogue: Summary[]; article?: Article }

function Arrow({ back = false }: { back?: boolean }) {
  return (
    <svg
      className={cn('size-4 shrink-0', back && 'rotate-180')}
      fill="none"
      aria-hidden="true"
      viewBox="0 0 20 20"
      stroke="currentColor"
      strokeWidth={1.5}
    >
      <path d="M2 10h15m-6-6 6 6-6 6" />
    </svg>
  )
}

function Contents({ catalogue, article }: Props) {
  return (
    <nav aria-label="文章目录" className="text-sm">
      <Link
        to="/docs"
        className="flex min-h-11 items-center gap-2 rounded-lg px-2 font-semibold hover:underline"
      >
        <svg
          viewBox="0 0 20 20"
          className="size-4 shrink-0"
          fill="none"
          strokeWidth={1.6}
          stroke="currentColor"
          aria-hidden="true"
        >
          <path d="M3 3v14M7 3v14M11 3l5 14" />
        </svg>
        图形基础
      </Link>
      {catalogue.map((item) => (
        <Link
          key={item.slug}
          to="/docs/$slug"
          params={{ slug: item.slug }}
          activeOptions={{ exact: true }}
          className={cn(
            'flex min-h-11 items-center rounded-lg px-4 py-2 sm:pl-8',
            item.slug === article?.slug
              ? 'bg-selected font-semibold text-ink'
              : 'text-muted hover:bg-selected hover:text-ink',
          )}
        >
          {item.title}
        </Link>
      ))}
    </nav>
  )
}

function Chapters({ article, selected }: { article: Article; selected?: string }) {
  return (
    <nav aria-label="本页目录" className="text-sm">
      <p className="flex min-h-11 items-center gap-2 px-2 font-semibold">
        <svg
          viewBox="0 0 20 20"
          className="size-4 shrink-0"
          fill="none"
          strokeWidth={1.6}
          stroke="currentColor"
          aria-hidden="true"
        >
          <path d="M2 4h16M2 10h13M2 16h8" />
        </svg>
        本页目录
      </p>
      <div className="ml-4 border-l border-line">
        {article.chapters.slice(1).map(({ id, title, level }) => (
          <a
            key={id}
            href={'#' + id}
            aria-current={id === selected ? 'location' : undefined}
            className={cn(
              '-ml-px flex min-h-10 items-center border-l-2 px-4 py-2 hover:text-ink',
              level > 2 && 'pl-7',
              id === selected ? 'border-ink font-medium text-ink' : 'border-transparent text-muted',
            )}
          >
            {title}
          </a>
        ))}
      </div>
    </nav>
  )
}

function Pager({ catalogue, article }: Required<Props>) {
  const index = catalogue.findIndex((item) => item.slug === article.slug)
  return (
    <nav
      aria-label="相邻文章"
      className="mt-12 flex flex-wrap justify-between gap-4 border-t border-line pt-6"
    >
      {[catalogue[index - 1], catalogue[index + 1]].map(
        (item, i) =>
          item && (
            <Link
              key={item.slug}
              to="/docs/$slug"
              params={{ slug: item.slug }}
              className={cn(
                'group flex min-h-11 flex-col gap-1 rounded-lg py-2',
                i === 1 && 'ml-auto items-end',
              )}
            >
              <span className="text-xs text-muted">{i === 0 ? '上一篇' : '下一篇'}</span>
              <span className="flex items-center gap-2 font-medium underline-offset-4 group-hover:underline">
                {i === 0 && <Arrow back />}
                {item.title}
                {i === 1 && <Arrow />}
              </span>
            </Link>
          ),
      )}
    </nav>
  )
}

function Index({ catalogue }: Props) {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 pt-12 pb-20 sm:pt-20" data-reading="">
      <h1 className="text-3xl font-semibold tracking-tight text-ink sm:text-4xl">图形基础</h1>
      <p className="mt-4 text-lg leading-8 text-muted">
        从画布上的一个点出发，理解坐标变换、视口操作和像素密度。
      </p>
      <ol className="mt-10 divide-y divide-line border-y border-line">
        {catalogue.map((item, index) => (
          <li key={item.slug}>
            <Link
              to="/docs/$slug"
              params={{ slug: item.slug }}
              className="group flex items-start gap-3 py-7 text-muted sm:gap-6"
            >
              <span aria-hidden="true" className="mt-1 font-mono text-sm">
                {String(index + 1).padStart(2, '0')}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-xl font-semibold text-ink underline-offset-4 group-hover:underline">
                  {item.title}
                </span>
                <span className="mt-2 block leading-7">{item.description}</span>
              </span>
              <span className="mt-2 text-ink">
                <Arrow />
              </span>
            </Link>
          </li>
        ))}
      </ol>
    </main>
  )
}

// 与路由实例同寿命的阅读状态，只记住最近的历史条目。首屏目录由原生 details 持有，
// 接管不设置 open，保留引导期间已经展开、收起或聚焦的节点。
const snapshots = new WeakMap<object, Map<string, boolean>>()

function Reader({ catalogue, article }: Required<Props>) {
  const menu = useRef<HTMLDetailsElement>(null)
  const router = useRouter()
  const [selected, setSelected] = useState<string>()
  const reduced = usePrefersReducedMotion()

  useLayoutEffect(() => {
    const details = menu.current!
    const entries = snapshots.get(router) ?? new Map<string, boolean>()
    snapshots.set(router, entries)
    const key = restorationKey(router.state.location)
    if (entries.has(key)) details.open = entries.get(key)!
    function close(event: KeyboardEvent) {
      if (event.key === 'Escape' && details.open) {
        details.open = false
        details.querySelector('summary')?.focus()
      }
    }
    details.addEventListener('keydown', close)
    const stop = router.subscribe('onBeforeNavigate', ({ fromLocation }) => {
      if (!fromLocation) return
      const last = restorationKey(fromLocation)
      entries.set(last, details.open)
      if (entries.size > 50) entries.delete(entries.keys().next().value!)
    })
    return () => {
      details.removeEventListener('keydown', close)
      stop()
    }
  }, [router])

  useEffect(() => {
    const headings = article.chapters
      .slice(1)
      .map((ch) => document.getElementById(ch.id))
      .filter((el) => el !== null)
      .reverse()
    function update() {
      if (!headings.length) return
      const edge = Number.parseFloat(getComputedStyle(headings[0]).scrollMarginTop) + 1
      const atEnd = scrollY + innerHeight >= document.documentElement.scrollHeight - 1
      const active = atEnd
        ? headings[0]
        : headings.find((el) => el.getBoundingClientRect().top <= edge)
      setSelected(active?.id)
    }
    update()
    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [article.chapters])

  return (
    <main className="mx-auto grid w-full max-w-[82rem] flex-1 content-start items-start gap-6 pt-6 pb-14 lg:grid-cols-[minmax(11rem,1fr)_minmax(0,3.15fr)_minmax(10rem,0.92fr)] lg:gap-[4vw] lg:pt-13">
      <aside
        data-no-particles=""
        className="hidden rounded-2xl border border-line bg-glass p-3 backdrop-blur-lg lg:block [@media(min-height:440px)]:sticky [@media(min-height:440px)]:top-28 [@media(min-height:440px)]:max-h-[calc(100dvh-9rem)] [@media(min-height:440px)]:overflow-y-auto"
      >
        <Contents catalogue={catalogue} article={article} />
      </aside>
      <details
        ref={menu}
        suppressHydrationWarning
        data-no-particles=""
        data-directory=""
        className="min-w-0 rounded-xl border border-line bg-glass px-3 text-sm backdrop-blur-lg lg:hidden"
      >
        <motion.summary
          className="cursor-pointer py-3.5 font-semibold"
          whileTap={reduced ? undefined : { scale: 0.99 }}
          transition={spring}
        >
          文档目录
        </motion.summary>
        <div className="divide-y divide-line border-t border-line pb-3">
          <Contents catalogue={catalogue} article={article} />
          <Chapters article={article} selected={selected} />
        </div>
      </details>
      <article data-reading="" className="min-w-0">
        <Body article={article} />
        <Pager catalogue={catalogue} article={article} />
      </article>
      <aside
        data-no-particles=""
        className="hidden rounded-2xl border border-line bg-glass p-3 backdrop-blur-lg lg:block [@media(min-height:440px)]:sticky [@media(min-height:440px)]:top-28 [@media(min-height:440px)]:max-h-[calc(100dvh-9rem)] [@media(min-height:440px)]:overflow-y-auto"
      >
        <Chapters article={article} selected={selected} />
      </aside>
    </main>
  )
}

export function Reading({ catalogue, article }: Props) {
  return article ? (
    <Reader catalogue={catalogue} article={article} />
  ) : (
    <Index catalogue={catalogue} />
  )
}
