import { parseFragment, serialize, type DefaultTreeAdapterTypes as Tree } from 'parse5'

function names(list: string) {
  return new Set(list.split(/\s+/))
}

// 原始 HTML 在解析 token 时已经收窄。这里对所有排版器合成后的树再按命名空间核对，
// 不允许来自图表的链接、外部字体、样式、嵌套文档或脚本进入响应。
const html = names(
  'p br hr ul ol li blockquote pre code h1 h2 h3 h4 h5 h6 strong b i em a img s del ins input button table thead tbody th tr td section figure figcaption span div sup sub summary details kbd mark small samp u abbr',
)
const math = names(
  'math semantics annotation mrow mo mi mtext mn mspace mfrac msqrt mroot mstyle merror mpadded mphantom mfenced menclose msub msup msubsup munder mover munderover mmultiscripts mtable mtr mtd mlongdiv mstack ms mlabelledtr',
)
const svg = names(
  'svg defs g path line rect circle ellipse polygon polyline marker text tspan title desc',
)
const geometry = names(
  'viewBox width height x y x1 y1 x2 y2 dx dy rx ry r cx cy points d transform text-anchor dominant-baseline font-size font-weight font-style font-family stroke-width stroke-linecap stroke-linejoin stroke-dasharray opacity markerWidth markerHeight refX refY orient',
)
const layout = names(
  'display mathvariant stretchy accent accentunder fence separator symmetric lspace rspace columnalign rowalign columnspacing rowspacing columnlines rowlines linethickness width height depth maxsize minsize scriptlevel displaystyle encoding notation',
)
const attributes = names(
  'aria-label role tabindex id title alt start checked disabled type data-copy data-block data-token data-align data-notice data-scroll-area',
)

function allowed(node: Tree.Element, name: string, value: string) {
  if (name === 'aria-label' || name === 'role') return true
  if (node.namespaceURI.endsWith('/svg')) {
    if (name === 'id' && node.tagName === 'marker') return /^diagram-\d+-[\w-]+$/.test(value)
    if (name === 'marker-start' || name === 'marker-end')
      return /^url\(#diagram-\d+-[\w-]+\)$/.test(value)
    if (name === 'fill' || name === 'stroke')
      return /^(?:none|currentColor|var\(--color-(?:surface|ink|line|muted)\))$/.test(value)
    return geometry.has(name)
  }
  if (node.namespaceURI.endsWith('/MathML')) return layout.has(name)

  if (name === 'href')
    return (
      node.tagName === 'a' &&
      /^(?:https?:\/\/[^\s\\]+|mailto:[^\s]+|#.+|\/(?:docs(?:\/[\w-]+(?:#.+)?)?)?)$/i.test(value)
    )
  if (name === 'src')
    return (
      node.tagName === 'img' &&
      /^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/]+=*$/.test(value)
    )
  return attributes.has(name)
}

export function sanitize(source: string) {
  const tree = parseFragment(source)
  function clean(parent: Tree.ParentNode) {
    parent.childNodes = parent.childNodes.filter((node) => {
      if (!('tagName' in node)) return node.nodeName === '#text'
      const tags = node.namespaceURI.endsWith('/svg')
        ? svg
        : node.namespaceURI.endsWith('/MathML')
          ? math
          : html
      if (!tags.has(node.tagName)) return false
      node.attrs = node.attrs.filter((attr) => {
        if (attr.name === 'class' && /^(?:hljs-|footnote)/.test(attr.value))
          attr.name = 'data-token'
        return !attr.namespace && allowed(node, attr.name, attr.value)
      })
      clean(node)
      return true
    })
  }
  clean(tree)
  return serialize(tree)
}

export function diagram(source: string, label: string, sequence: number) {
  const tree = parseFragment(source)
  const root = tree.childNodes.find((node) => 'tagName' in node && node.tagName === 'svg')
  if (!root || !('tagName' in root)) throw new Error('图表无可用内容')
  root.attrs.push({ name: 'role', value: 'img' }, { name: 'aria-label', value: label })
  function colors(node: Tree.Element) {
    for (const attr of node.attrs) {
      if (attr.name === 'id') attr.value = 'diagram-' + sequence + '-' + attr.value
      if (attr.name === 'marker-end' || attr.name === 'marker-start')
        attr.value = attr.value.replace('url(#', 'url(#diagram-' + sequence + '-')
      if ((attr.name === 'fill' || attr.name === 'stroke') && attr.value !== 'none') {
        attr.value =
          attr.name === 'stroke' ||
          node.tagName === 'polygon' ||
          node.tagName === 'text' ||
          node.tagName === 'tspan'
            ? 'var(--color-ink)'
            : 'var(--color-surface)'
      }
    }
    for (const child of node.childNodes) if ('tagName' in child) colors(child)
  }
  colors(root)
  tree.childNodes = [root]
  return sanitize(serialize(tree))
}
