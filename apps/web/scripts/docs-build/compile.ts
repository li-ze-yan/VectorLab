import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Token } from 'markdown-it'
import type { Article, Chapter } from '../../src/docs/types'
import { decorate, markdown } from './render.ts'
import { resource } from './resources.ts'
import { sanitize } from './sanitize.ts'

function plain(token: Token) {
  return (
    token.children
      ?.filter((t) => t.type !== 'html_inline')
      .map((t) => t.content)
      .join('')
      .trim() ?? ''
  )
}

function parse(directory: string, file: string) {
  const slug = /^\d+-([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\.md$/.exec(file)?.[1]
  const path = join(directory, file)
  function issue(reason: string, token?: Token): never {
    throw new Error(file + ':' + ((token?.map?.[0] ?? 0) + 1) + ' ' + reason)
  }
  if (!slug || !lstatSync(path).isFile())
    return issue('文档必须是编号和标识组成的普通 Markdown 文件')
  const env = {}
  const tokens = markdown.parse(readFileSync(path, 'utf8'), env)
  const title = tokens[0]?.tag === 'h1' && plain(tokens[1])
  if (!title) return issue('文章必须以非空一级标题开始')
  const description = tokens[3]?.tag === 'p' ? plain(tokens[4]) : ''
  const headings = tokens.filter((token) => token.type === 'heading_open')
  const reserved = new Set(['global-loading', 'startup-failure'])
  const links: { token: Token; source: Token }[] = []
  const chapters: Chapter[] = []
  for (const [index, token] of tokens.entries()) {
    if (token.type === 'heading_open') {
      const text = tokens[index + 1]
      const tail = text.children?.at(-1)
      const explicit = tail?.type === 'text' && /\s+\{#([^}]*)\}\s*$/.exec(tail.content)
      if (explicit) {
        const id = explicit[1].normalize('NFC')
        if (!/^[\p{L}\p{N}_-]+$/u.test(id) || reserved.has(id) || /^fn(?:ref)?\d/.test(id))
          return issue('固定章节标识无效或重复', token)
        reserved.add(id)
        token.attrSet('id', id)
        tail.content = tail.content.slice(0, explicit.index)
      }
      const name = plain(text)
      if (!name) return issue('标题不能为空', token)
      token.meta = { title: name }
    }
    decorate(tokens, index)
    for (const child of token.children ?? []) {
      if (child.type === 'link_open') links.push({ token: child, source: token })
      if (child.type === 'image') {
        try {
          child.meta = {
            image: resource(
              directory,
              String(child.attrGet('src')),
              markdown.utils.escapeHtml(child.content),
            ),
          }
        } catch {
          return issue('图片须有替代文本且位于公开资源目录内', token)
        }
      }
    }
  }
  for (const token of headings) {
    const text = String(token.meta?.title)
    let id = String(token.attrGet('id') ?? '')
    if (!id) {
      const base =
        text
          .normalize('NFC')
          .toLowerCase()
          .replace(/[^\p{L}\p{N}_-]+/gu, '-')
          .replace(/^-+|-+$/g, '') || '章节'
      id = base
      for (let suffix = 2; reserved.has(id) || /^fn(?:ref)?\d+$/.test(id); suffix++)
        id = base + '-' + suffix
      reserved.add(id)
      token.attrSet('id', id)
    }
    token.attrSet('tabindex', -1)
    chapters.push({ level: Number(token.tag.slice(1)), id, title: text })
  }
  return {
    slug,
    file,
    title: String(headings[0].meta?.title),
    description,
    tokens,
    env,
    chapters,
    links,
    issue,
  }
}

export function compileDocs(directory: string) {
  if (!lstatSync(directory).isDirectory()) throw new Error('文档根目录不允许链接')
  const files = readdirSync(directory)
    .filter((file) => file.endsWith('.md'))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  const pages = files.map((file) => parse(directory, file))
  if (pages.length === 0) throw new Error('需要至少一篇公开文档')
  const bySlug = new Map<string, (typeof pages)[number]>()
  for (const page of pages) {
    if (bySlug.has(page.slug)) page.issue('文章标识重复')
    bySlug.set(page.slug, page)
  }
  const result = new Map<string, Article>()
  for (const page of pages) {
    for (const { token, source } of page.links) {
      const href = String(token.attrGet('href'))
      if (/^(?:https?:\/\/|mailto:)/i.test(href) || href === '/' || href === '/docs') continue
      const [path, hash, extra] = href.split('#')
      if (extra !== undefined) page.issue('无效的章节链接', source)
      const target =
        path === ''
          ? page
          : path.startsWith('/docs/')
            ? bySlug.get(path.slice(6))
            : pages.find((p) => p.file === path.replace(/^\.\//, ''))
      if (!target) return page.issue('无效的文章链接', source)
      let section = ''
      try {
        section = decodeURIComponent(hash ?? '').normalize('NFC')
      } catch {
        page.issue('无效的章节编码', source)
      }
      if (section && !target.chapters.some((chapter) => chapter.id === section))
        page.issue('无效的章节链接', source)
      token.attrSet(
        'href',
        (target === page && section ? '' : '/docs/' + target.slug) + (section ? '#' + section : ''),
      )
    }
    const html = sanitize(markdown.renderer.render(page.tokens, markdown.options, page.env))
    const digest = createHash('sha256').update(html).digest('hex')
    result.set(page.file, {
      slug: page.slug,
      title: page.title,
      description: page.description,
      chapters: page.chapters,
      html,
      digest,
    })
  }
  return result
}
