// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileDocs } from '../scripts/docs-build/compile'
import { sanitize } from '../scripts/docs-build/sanitize'

const temp = new Set<string>()

function fixture(source: string) {
  const directory = mkdtempSync(join(tmpdir(), 'docs-'))
  temp.add(directory)
  const content = join(directory, 'content')
  mkdirSync(content)
  mkdirSync(join(content, 'assets'))
  writeFileSync(join(directory, 'unpublished.md'), '未公开标记')
  writeFileSync(join(content, '01-first.md'), source)
  return content
}

afterEach(() => {
  for (const path of temp) rmSync(path, { recursive: true, force: true })
  temp.clear()
})

function read(dir: string) {
  return compileDocs(dir).get('01-first.md')!
}

it('公开内容可重复构建，路由顺序和摘要随内容变化', () => {
  const dir = fixture('# 起点\n\n## 终点')
  const before = read(dir)
  expect(read(dir)).toEqual(before)
  expect(JSON.stringify(before)).not.toContain('未公开标记')
  writeFileSync(join(dir, '02-next.md'), '# 第二篇\n\n[第一篇](./01-first.md#终点)')
  expect([...compileDocs(dir).keys()]).toEqual(['01-first.md', '02-next.md'])
  renameSync(join(dir, '02-next.md'), join(dir, '00-next.md'))
  const changed = compileDocs(dir)
  expect([...changed.keys()]).toEqual(['00-next.md', '01-first.md'])
  expect(changed.get('00-next.md')?.html).toContain('href="/docs/first#终点"')
  writeFileSync(join(dir, '01-first.md'), '# 新标题\n\n## 终点')
  expect(read(dir).digest).not.toBe(before.digest)
  rmSync(join(dir, '00-next.md'))
  expect([...compileDocs(dir).keys()]).toEqual(['01-first.md'])
})

it('同名消歧为显式固定标识让位，保留中文并提供确定性后缀', () => {
  const dir = fixture(
    '# 标题\n\n## 重名。\n\n## 重名\n\n## **新标题** {#重名}\n\n## !!!\n\n[固定](#重名)',
  )
  const page = read(dir)
  expect(page.chapters.map((chapter) => chapter.id)).toEqual([
    '标题',
    '重名-2',
    '重名-3',
    '重名',
    '章节',
  ])
  expect(page.html).toContain('href="#重名"')
  expect(page.html).not.toContain('{#重名}')
})

it.each([
  ['正文', '1 非空', /01-first.md:1 文章必须/],
  ['# 标题\n\n## 一 {#重复}\n\n## 二 {#重复}', '5 重复标识', /01-first.md:5 固定/],
  ['# 标题\n\n[坏链接](02-missing.md)', '3 文章', /01-first.md:3 无效的文章/],
  ['# 标题\n\n[坏链接](#不存在)', '3 章节', /01-first.md:3 无效的章节/],
  ['# 标题\n\n![越界](../unpublished.md)', '3 图片越界', /01-first.md:3 图片/],
  ['# 标题\n\n![远程](https://example.invalid/image.jpg)', '3 远程图片', /01-first.md:3 图片/],
  ['# 标题\n\n![越界](assets/%2e%2e%2foutside.png)', '3 编码路径', /01-first.md:3 图片/],
] as const)('阻止错误文档并定位到来源 %s %s', (source, _, error) => {
  expect(() => compileDocs(fixture(source))).toThrow(error)
})

it('拒绝同名文章及符号链接借用未公开文件', () => {
  const dir = fixture('# 文章')
  writeFileSync(join(dir, '02-first.md'), '# 同标识')
  expect(() => compileDocs(dir)).toThrow('02-first.md:1 文章标识重复')
  rmSync(join(dir, '02-first.md'))
  symlinkSync(join(dir, '../unpublished.md'), join(dir, '03-link.md'))
  expect(() => compileDocs(dir)).toThrow('03-link.md:1 文档必须')
  rmSync(join(dir, '03-link.md'))
  symlinkSync(join(dir, '../unpublished.md'), join(dir, 'assets/sample.png'))
  writeFileSync(join(dir, '01-first.md'), '# 图片\n\n![文字](./assets/sample.png)')
  expect(() => compileDocs(dir)).toThrow('01-first.md:3 图片')
})

it('CommonMark 与 GFM 语义、脚注往返、嵌套和代码原文', () => {
  const source = [
    '# 样例',
    '',
    '## 二',
    '',
    '### 三',
    '',
    '#### 四',
    '',
    '##### 五',
    '',
    '###### 六',
    '',
    '段落与**强调** *斜体* \\* &amp; ~~删除~~  ',
    '硬换行与 `$x$` 代码，脚注[^test]。',
    '',
    '[引用文本][来源] https://example.invalid/article',
    '',
    '[来源]: https://example.invalid',
    '',
    '---',
    '',
    '> [!TIP]',
    '> 提示内容',
    '',
    '1. 列表',
    '   - [x] 完成',
    '   - [ ] 待办',
    '',
    '| 左 | 中 | 右 |',
    '| :-- | :-: | --: |',
    '| a | b | c |',
    '',
    '<details>',
    '<summary>展开</summary>',
    '',
    '按 <kbd>Tab</kbd> 键。',
    '',
    '</details>',
    '',
    '    缩进代码',
    '',
    '```ts',
    'const count = 2',
    '```',
    '',
    '```unknown-language',
    '<原文>&"$x$"',
    '```',
    '',
    '[^test]: 中文脚注',
  ].join('\n')
  const dom = document.createRange().createContextualFragment(read(fixture(source)).html)
  for (const tag of [
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'strong',
    'em',
    'br',
    's',
    'hr',
    'ol ul li',
    'details summary',
    'kbd',
    'blockquote[data-notice=TIP]',
    'sup a[href="#fn1"]',
    'a[href="#fnref1"]',
    'table th',
    '[data-token~="hljs-keyword"]',
  ]) {
    expect(dom.querySelector(tag), tag).not.toBeNull()
  }
  expect(dom.querySelectorAll('input[type=checkbox]:disabled')).toHaveLength(2)
  expect(dom.querySelectorAll('input:checked')).toHaveLength(1)
  expect(dom.querySelectorAll('a[href^="https:"]')).toHaveLength(2)
  expect(dom.querySelector('p')?.textContent).toContain('* &')
  expect([...dom.querySelectorAll('td')].map((el) => el.dataset.align)).toEqual([
    'left',
    'center',
    'right',
  ])
  expect([...dom.querySelectorAll('pre code')].map((el) => el.textContent)).toEqual([
    '缩进代码\n',
    'const count = 2\n',
    '<原文>&"$x$"\n',
  ])
  expect(dom.querySelector('math')).toBeNull()
})

it('纯静态公式与图表，失败时原文可读，其余内容保留', () => {
  const dir = fixture(
    [
      '# 图表',
      '',
      '公式 $s=2$ 和无效的 $\\badmacro$。',
      '',
      '$$',
      'x^2',
      '$$',
      '',
      '```mermaid 数据流',
      'flowchart LR',
      ' A[输入] --> B[输出]',
      '```',
      '',
      '```mermaid',
      '未知图表',
      '```',
      '',
      '## 后续章节',
    ].join('\n'),
  )
  const dom = document.createRange().createContextualFragment(read(dir).html)
  expect(dom.querySelectorAll('math')).toHaveLength(2)
  expect(dom.querySelector('math[display="block"] msup')).not.toBeNull()
  expect(dom.querySelector('svg[aria-label="数据流"] text')?.textContent).toBe('输入')
  expect(dom.querySelector('svg text')?.getAttribute('fill')).toBe('var(--color-ink)')
  expect(dom.querySelector('details pre code')?.textContent).toContain('A[输入] --> B[输出]')
  expect(dom.querySelectorAll('style,[style],script,link,foreignObject')).toHaveLength(0)
  expect(dom.textContent).toContain('公式无法排版')
  expect(dom.textContent).toContain('图表无法绘制')
  expect(dom.textContent).toContain('未知图表')
  expect(dom.querySelector('#后续章节')).not.toBeNull()
})

it('正文、SVG、资源链接与图表配置均不能引入可执行内容', () => {
  const dir = fixture(
    [
      '# 文章',
      '',
      '<script>window.private=1</script>',
      '',
      '[危险](javascript:alert(1))',
      '',
      '<span style="display:none" onclick="bad()">文本</span>',
      '',
      '![安全图片](./assets/sample.svg)',
      '',
      '```mermaid',
      '%%{init: {"script":"https://example.invalid"}}%%',
      'graph LR',
      'A --> B',
      '```',
    ].join('\n'),
  )
  writeFileSync(
    join(dir, 'assets/sample.svg'),
    '<svg viewBox="0 0 30 30" onload="bad()"><script>bad()</script><image href="https://example.invalid"/><path d="M0 0" fill="url(https://example.invalid)"/></svg>',
  )
  const dom = document.createRange().createContextualFragment(read(dir).html)
  expect(dom.querySelector('svg[aria-label="安全图片"]')).not.toBeNull()
  expect(
    dom.querySelectorAll(
      'script,image,style,[style],[onclick],[onload],path[fill],[href^="javascript:"]',
    ),
  ).toHaveLength(0)
  expect(dom.textContent).toContain('图表无法绘制')
  expect(sanitize('<a href="jav&#x61;script:alert(1)">链接</a>')).toBe('<a>链接</a>')
})

it('真实内容的图表、公式、脚注、代码和图片均独立编译', () => {
  const docs = compileDocs(join(import.meta.dirname, '../content'))
  expect(docs.get('01-coordinates.md')?.html).toContain('<svg role="img"')
  expect(docs.get('02-viewport.md')?.html).toContain('data-block="diagram"')
  expect(docs.get('03-resolution.md')?.html).toContain('href="#fn1"')
  for (const entry of docs.values()) {
    expect(entry.html).toContain('<math')
    expect(entry.html).toContain('data-copy="code"')
    expect(entry.html).not.toMatch(/无法排版|无法绘制|<style|<script| style="/)
  }
})
