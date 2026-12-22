import { useNavigate } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import type { Article } from './types'

// 只有构建期经过语法解析、资源检查及最终结构过滤的 HTML 可进入这里。
// 接管仅增强原有链接和复制按钮，保持原生文本选区、折叠状态和节点身份。
export function Body({ article }: { article: Article }) {
  const root = useRef<HTMLDivElement>(null)
  const status = useRef<HTMLSpanElement>(null)
  const navigate = useNavigate()
  useEffect(() => {
    const node = root.current!
    node.dataset.enhanced = ''
    let attempt = 0
    function click(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.altKey ||
        event.ctrlKey ||
        event.shiftKey
      )
        return
      const target =
        event.target instanceof Element && event.target.closest<HTMLElement>('button,a')
      if (!target) return
      if (target.dataset.copy) {
        event.preventDefault()
        const link = target instanceof HTMLAnchorElement
        const text = link
          ? target.href
          : target.closest('figure')?.querySelector('pre code')?.textContent
        if (!text) return
        const id = ++attempt
        const message = (value: string) => {
          if (id !== attempt || !status.current) return
          status.current.textContent = value
          target.textContent = value
        }
        const reset = () => {
          if (id === attempt) {
            attempt++
            if (status.current) status.current.textContent = ''
          }
          target.textContent = link ? '' : '复制代码'
        }
        target.addEventListener('blur', reset, { once: true })
        void Promise.resolve()
          .then(() => navigator.clipboard.writeText(text))
          .then(
            () => message('已复制'),
            () => message('请手动复制'),
          )
      } else if (target instanceof HTMLAnchorElement) {
        const slug = /^\/docs\/([\w-]+)$/.exec(target.pathname)?.[1]
        if (!slug || slug === article.slug || target.origin !== location.origin) return
        event.preventDefault()
        void navigate({
          to: '/docs/$slug',
          params: { slug },
          hash: decodeURIComponent(target.hash.slice(1)),
        })
      }
    }
    node.addEventListener('click', click)
    return () => {
      node.removeEventListener('click', click)
      attempt++
    }
  }, [article.slug, navigate])
  return (
    <>
      <div ref={root} data-article="" dangerouslySetInnerHTML={{ __html: article.html }} />
      <span ref={status} role="status" className="sr-only" />
    </>
  )
}
