import { renderMermaidSVG } from 'beautiful-mermaid'
import highlight from 'highlight.js'
import katex from 'katex'
import MarkdownIt, { type Token } from 'markdown-it'
import footnote from 'markdown-it-footnote'
import { diagram } from './sanitize.ts'

export const markdown = new MarkdownIt({ html: true, linkify: true }).use(footnote)
const escape = markdown.utils.escapeHtml
const rules = markdown.renderer.rules

function code(content: string, language = '') {
  let output = escape(content)
  if (language && highlight.getLanguage(language)) {
    output = highlight.highlight(content, { language, ignoreIllegals: true }).value
  }
  return (
    '<figure data-block="source-block"><figcaption><span>' +
    escape(language || '纯文本') +
    '</span><button type="button" data-copy="code">复制代码</button></figcaption>' +
    '<pre data-scroll-area="" tabindex="0" role="region" aria-label="代码"><code>' +
    output +
    '</code></pre></figure>'
  )
}

function formula(content: string, block: boolean) {
  try {
    const math = katex.renderToString(content, {
      output: 'mathml',
      displayMode: block,
      trust: false,
      throwOnError: true,
      maxExpand: 500,
    })
    return block
      ? '<div data-block="equation" tabindex="0" role="region" aria-label="公式">' + math + '</div>'
      : math
  } catch {
    const fallback = '<span>公式无法排版，原文为 <code>' + escape(content) + '</code></span>'
    return block ? '<p>' + fallback + '</p>' : fallback
  }
}

// 在 Markdown 解析器内部识别公式，避免替换围栏代码、转义字符或行内代码。
markdown.inline.ruler.after('backticks', 'formula', (state, silent) => {
  if (state.src[state.pos] !== '$') return false
  const match = /^\$(?![\s$])((?:\\.|[^$\n\\])+?)\$/.exec(state.src.slice(state.pos, state.posMax))
  if (!match) return false
  if (!silent) state.push('formula', 'math', 0).content = match[1]
  state.pos += match[0].length
  return true
})
markdown.block.ruler.before(
  'fence',
  'equation',
  (state, start, end, silent) => {
    const line = (i: number) =>
      state.src.slice(state.bMarks[i] + state.tShift[i], state.eMarks[i]).trim()
    const first = line(start)
    if (!first.startsWith('$$')) return false
    let last = start
    while (last < end && !(last === start ? first.slice(2) : line(last)).endsWith('$$')) last++
    if (last >= end) return false
    if (silent) return true
    const token = state.push('equation', 'math', 0)
    token.content = state
      .getLines(start, last + 1, state.blkIndent, false)
      .trim()
      .slice(2, -2)
      .trim()
    token.map = [start, last + 1]
    state.line = last + 1
    return true
  },
  { alt: ['paragraph', 'blockquote', 'list'] },
)
rules.formula = (tokens, index) => formula(tokens[index].content, false)
rules.equation = (tokens, index) => formula(tokens[index].content, true)
rules.code_block = (tokens, index) => code(tokens[index].content)
rules.fence = (tokens, index) => {
  const { info, content } = tokens[index]
  const language = info.trim().split(/\s+/)[0]
  if (language !== 'mermaid') return code(content, language)
  try {
    if (
      !/^(?:graph|flowchart|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|xychart(?:-beta)?)\b/.test(
        content.trim(),
      ) ||
      /%%\{|^\s*(?:click|link|style|classDef)\s|<\/?\w|(?:https?|javascript|data):/im.test(content)
    )
      throw new Error()
    const label = info.trim().slice(language.length).trim() || '流程图'
    const svg = diagram(renderMermaidSVG(content), label, index)
    return (
      '<figure data-block="diagram"><div role="region" aria-label="图表" tabindex="0">' +
      svg +
      '</div><details><summary>' +
      escape(label) +
      ' · 查看图表文本</summary>' +
      code(content, language) +
      '</details></figure>'
    )
  } catch {
    return '<p>图表无法绘制，已保留原文。</p>' + code(content, language)
  }
}

function displayMarkup(tokens: Token[], index: number) {
  // 仅放行不带任何属性的排版标记，正文链接与图片必须走 Markdown 语法及资源清单。
  return escape(tokens[index].content).replace(
    /&lt;(\/?(?:details|summary|kbd|small|mark|br|sup|sub|del|ins|u|b|i|samp))&gt;/gi,
    '<$1>',
  )
}
rules.html_block = displayMarkup
rules.html_inline = displayMarkup
rules.image = (tokens, index) => String(tokens[index].meta?.image)
rules.table_open = () =>
  '<div data-block="wide-table" tabindex="0" role="region" aria-label="表格"><table>'
rules.table_close = () => '</table></div>'
rules.heading_close = (tokens, index) => {
  const open = tokens[index - 2]
  const id = escape(String(open.attrGet('id')))
  const label = escape(String(open.meta?.title))
  return (
    '<a data-copy="link" aria-label="复制章节链接 ' +
    label +
    '" href="#' +
    id +
    '"></a></' +
    open.tag +
    '>'
  )
}
rules.task = (tokens, index) => {
  const done = tokens[index].content === 'x'
  return (
    '<input type="checkbox" disabled aria-label="' +
    (done ? '已完成' : '未完成') +
    '"' +
    (done ? ' checked' : '') +
    '> '
  )
}

const notices = new Map([
  ['TIP', '提示'],
  ['NOTE', '备注'],
  ['WARNING', '警告'],
  ['IMPORTANT', '重要'],
  ['CAUTION', '注意'],
])

export function decorate(tokens: Token[], index: number) {
  const block = tokens[index]
  const first = tokens[index + 2]?.children?.[0]
  if (block.type === 'blockquote_open' && first?.type === 'text') {
    const name = /^\[!(TIP|NOTE|WARNING|IMPORTANT|CAUTION)\]/.exec(first.content)?.[1]
    if (name) {
      block.attrSet('data-notice', name)
      first.content = first.content.replace('[!' + name + ']', notices.get(name)!)
    }
  }
  if (block.type === 'list_item_open' && first?.type === 'text') {
    const task = /^\[([ xX])\]\s+/.exec(first.content)
    if (task) {
      const token = new MarkdownIt.Token('task', 'input', 0)
      token.content = task[1].toLowerCase()
      first.content = first.content.slice(task[0].length)
      tokens[index + 2].children?.unshift(token)
    }
  }
  if (block.type === 'th_open' || block.type === 'td_open') {
    const alignment = /text-align:(left|center|right)/.exec(String(block.attrGet('style')))
    if (alignment) block.attrSet('data-align', alignment[1])
  }
}
