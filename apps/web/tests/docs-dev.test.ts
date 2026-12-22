import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'
import { expect, it, onTestFinished } from 'vitest'
import { docsMarkdown } from '../scripts/docs-build/plugin'

async function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'docs-dev-')))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const image = join(root, 'content/assets/figure.svg')
  mkdirSync(join(root, 'content/assets'), { recursive: true })
  writeFileSync(image, '<svg viewBox="0 0 16 16"><title>旧图</title></svg>')
  writeFileSync(
    join(root, 'content/01-first.md'),
    '# 第一篇\n\n介绍\n\n正文内容\n\n![图](assets/figure.svg)',
  )
  const server = await createServer({
    root,
    configFile: false,
    plugins: [docsMarkdown()],
    logLevel: 'silent',
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  onTestFinished(() => server.close())
  return { server, image }
}

it('Vite 开发客户端能分别加载文档目录项和按需正文', async () => {
  const { server } = await fixture()
  const client = server.environments.client
  const outline = await client.transformRequest('/content/01-first.md?outline')
  expect(outline?.code).toContain('第一篇')
  expect(outline?.code).not.toContain('正文内容')
  const article = await client.transformRequest('/content/01-first.md')
  expect(article?.code).toContain('<p>正文内容</p>')
})

it('开发中替换内联图片会同步刷新客户端和 SSR 的文章摘要与正文', async () => {
  const { server, image } = await fixture()
  const environments = [server.environments.client, server.environments.ssr]
  async function read() {
    return Promise.all(
      environments.map(async (env) => {
        const outline = await env.transformRequest('/content/01-first.md?outline')
        const article = await env.transformRequest('/content/01-first.md')
        return { outline: outline?.code, article: article?.code }
      }),
    )
  }
  const before = await read()
  for (const page of before) expect(page.article).toContain('旧图')
  writeFileSync(image, '<svg viewBox="0 0 16 16"><title>新图</title></svg>')
  server.watcher.emit('change', image)
  await expect
    .poll(async () => (await read()).every((page) => page.article?.includes('新图')))
    .toBe(true)
  for (const [index, page] of (await read()).entries()) {
    expect(page.outline).not.toBe(before[index].outline)
  }
})
