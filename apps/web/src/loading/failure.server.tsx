import { renderToStaticMarkup } from 'react-dom/server'
import css from '../styles.css?url'

// 首屏渲染本身已损坏，恢复界面不再执行失败的路由树或接管脚本。
export function failureDocument(theme?: 'light' | 'dark') {
  const html = renderToStaticMarkup(
    <html lang="zh-CN" data-theme={theme}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <title>页面发生错误 · Vector Lab</title>
        <link rel="stylesheet" href={css} />
      </head>
      <body>
        <main className="mx-auto flex min-h-dvh max-w-shell flex-col items-start justify-center gap-5 px-(--spacing-gutter) py-10">
          <p className="font-medium text-negative">500 · SERVER ERROR</p>
          <h1 className="text-3xl font-semibold text-ink">页面发生错误</h1>
          <p className="text-muted">暂时无法显示此页面，请刷新或返回首页。</p>
          <nav className="flex flex-wrap gap-5" aria-label="页面恢复">
            <a className="inline-flex min-h-11 items-center py-2 text-accent underline" href="/">
              返回首页
            </a>
            <form method="get">
              <button
                type="submit"
                className="inline-flex min-h-11 items-center py-2 text-accent underline"
              >
                重新加载此页
              </button>
            </form>
          </nav>
        </main>
      </body>
    </html>,
  )
  return new Response('<!doctype html>' + html, {
    status: 500,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  })
}
