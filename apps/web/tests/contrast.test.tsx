// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { polygons } from '../src/graphics/CanvasView'
import { GlobalLoading } from '../src/loading/GlobalLoading'

vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({}) }))
const theme = readFileSync(join(import.meta.dirname, '../src/styles.css'), 'utf8')

// Exercise the actual Tailwind tokens and SSR overlay. Measurements of rendered
// controls, fonts and focus order still belong in browser and manual reviews.
function color(name: string) {
  const match = /^#[0-9a-f]{6}$/i.test(name)
    ? [name, name.slice(1)]
    : theme.match(new RegExp('--color-' + name + ': #([a-f0-9]{3,6});', 'i'))
  if (!match) throw new Error('缺少颜色令牌 ' + name)
  const hex = match[1].length === 3 ? match[1].replace(/./g, '$&$&') : match[1]
  return [0, 2, 4].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255)
}

function contrast(foreground: string, background: string, opacity = 0) {
  const overlay = color('ink')
  function luminance(token: string) {
    const [r, g, b] = color(token).map((channel, index) => {
      const value = channel * (1 - opacity) + overlay[index] * opacity
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const a = luminance(foreground),
    b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

it('状态文字、画布图形和焦点色在普通页面与加载层下仍满足对比度下限', () => {
  const markup = renderToStaticMarkup(<GlobalLoading />)
  const document = new DOMParser().parseFromString(markup, 'text/html')
  const overlay = document.getElementById('global-loading')!
  const opacity = Number(overlay.className.match(/\bbg-ink\/(\d+)\b/)?.[1]) / 100
  expect(opacity).toBeGreaterThan(0)
  expect(contrast('surface', 'ink')).toBeGreaterThanOrEqual(4.5)
  for (const alpha of [0, opacity]) {
    // 场景底色和网格线均可能紧贴图形及选择框。
    for (const nextTo of ['surface', 'line']) {
      for (const fill of ['accent', ...polygons.map((polygon) => polygon.fill)]) {
        expect(contrast(fill, nextTo, alpha), fill + ' / ' + nextTo).toBeGreaterThanOrEqual(3)
      }
    }
    for (const surface of ['canvas', 'surface']) {
      for (const text of ['ink', 'muted', 'positive', 'negative', 'warning', 'accent']) {
        expect(contrast(text, surface, alpha), text + ' / ' + surface).toBeGreaterThanOrEqual(4.5)
      }
      expect(contrast('focus', surface, alpha)).toBeGreaterThanOrEqual(3)
    }
  }
})
