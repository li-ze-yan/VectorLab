// 第三方类型包仍以 markdown-it 14 为宿主。插件只向当前解析器注册规则。
declare module 'markdown-it-footnote' {
  import type { MarkdownIt } from 'markdown-it'
  export default function footnote(md: MarkdownIt): void
}
