// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { polygons } from '../src/graphics/CanvasView'
import { GlobalLoading } from '../src/loading/GlobalLoading'
import { themePalette } from '../src/modules/theme/palette'

vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({}) }))
const stylesheet = readFileSync(join(import.meta.dirname, '../src/styles.css'), 'utf8')
const document = new DOMParser().parseFromString(
  renderToStaticMarkup(<GlobalLoading />),
  'text/html',
)
const overlay = document.querySelector('#global-loading [data-loading-shade]')!
const shade = Number(overlay.className.match(/\bbg-ink\/(\d+)\b/)?.[1]) / 100
const glass = Number(stylesheet.match(/--color-glass:.*? (\d+)%/)?.[1]) / 100

function endpoint(token: string) {
  const color = stylesheet.match(new RegExp(token + ': (#[a-f0-9]{3,6});', 'i'))?.[1]
  if (!color) throw new Error('缺少颜色令牌 ' + token)
  return color
}

function rgb(color: string) {
  if (color.startsWith('rgba(')) return color.match(/\d+/g)!.slice(0, 3).map(Number)
  const hex = color.length === 4 ? color.slice(1).replace(/./g, '$&$&') : color.slice(1)
  return [0, 2, 4].map((start) => parseInt(hex.slice(start, start + 2), 16))
}

function composite(source: number[], background: number[], opacity: number) {
  return source.map((channel, i) => Math.round(channel * opacity + background[i] * (1 - opacity)))
}

function contrast(foreground: number[], background: number[]) {
  function luminance(channels: number[]) {
    const [r, g, b] = channels.map((channel) => {
      const value = channel / 255
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const a = luminance(foreground),
    b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

it('P1 反例可检出原型的两种失读程度和随整层淡出的 Loading 文字', () => {
  // 用固定中灰样本复现原型测得的两个比值，不把样本当成实测原色。
  const background = rgb('#7a7a7a')
  for (const [color, expected] of [
    ['#b4b4b4', 2.07],
    ['#cdcdcd', 2.7],
  ] as const) {
    const ratio = contrast(rgb(color), background)
    expect(ratio).toBeCloseTo(expected, 2)
    expect(ratio).toBeLessThan(4.5)
  }
  const faded = (name: string) => composite(rgb(endpoint('--light-' + name)), background, 0.1)
  expect(contrast(faded('ink'), faded('canvas'))).toBeLessThan(4.5)
})

it('加载文字和衬底不在淡出的装饰遮罩内，验证图形在原始浅色场景与遮罩下可辨', () => {
  expect(shade).toBeGreaterThan(0)
  expect(glass).toBeGreaterThan(0)
  const badge = document.querySelector('#global-loading span')!
  expect(overlay.contains(badge)).toBe(false)
  expect(badge.classList.contains('bg-ink') && badge.classList.contains('text-canvas')).toBe(true)
  for (const alpha of [0, shade]) {
    const under = (color: string) => composite(rgb(endpoint('--light-ink')), rgb(color), alpha)
    for (const nextTo of ['surface', 'line']) {
      for (const fill of [endpoint('--light-accent'), ...polygons.map((polygon) => polygon.fill)]) {
        expect(
          contrast(under(fill), under(endpoint('--light-' + nextTo))),
          fill + ' / ' + nextTo,
        ).toBeGreaterThanOrEqual(3)
      }
    }
  }
})

const forward = Array.from({ length: 501 }, (_, i) => i / 500)
forward.splice(250, 1, 0.499999, 0.5, 0.500001)
const reverse = [...forward].reverse()
const routes = {
  浅转深: forward,
  深转浅: reverse,
  中途折返: [...forward.slice(0, 300), ...reverse.slice(204, 300), ...forward.slice(204)],
}
const palette = themePalette(endpoint)
for (const [direction, path] of Object.entries(routes)) {
  it('P1 ' + direction + '，文字、语法色、焦点、磨砂和加载层每步均达到对应下限', () => {
    const worst = new Map<
      string,
      { ratio: number; progress: number; limit: number; foreground: number[]; background: number[] }
    >()
    for (const progress of path) {
      const colors: Record<string, number[]> = {}
      palette(progress, (name, value) => {
        colors[name] = rgb(value)
        if (progress === 0 || progress === 1) {
          const mode = progress === 0 ? 'light' : 'dark'
          expect(colors[name]).toEqual(rgb(endpoint('--' + mode + '-' + name)))
          expect(stylesheet).toContain('--color-' + name + ': var(--' + mode + '-' + name + ')')
        }
      })
      function measure(item: string, foreground: number[], background: number[], limit = 4.5) {
        const ratio = contrast(foreground, background)
        if (ratio < (worst.get(item)?.ratio ?? Infinity))
          worst.set(item, { ratio, progress, limit, foreground, background })
      }
      measure('Loading', colors.canvas, colors.ink)
      colors.frosted = composite(
        colors.surface,
        progress < 0.5 ? [0, 0, 0] : [255, 255, 255],
        glass,
      )
      for (const alpha of [0, shade / 2, shade]) {
        const under = (color: number[]) => composite(colors.ink, color, alpha)
        for (const surface of ['canvas', 'surface', 'selected', 'frosted']) {
          const background = under(colors[surface])
          for (const name of [
            'ink',
            'muted',
            'positive',
            'negative',
            'warning',
            'accent',
            'focus',
            'control',
          ]) {
            measure(
              name + '/' + surface,
              under(colors[name]),
              background,
              name === 'focus' || name === 'control' ? 3 : 4.5,
            )
          }
        }
        for (const name of ['accent', 'accent-hover', 'ink'])
          measure('反色/' + name, under(colors.surface), under(colors[name]))
      }
    }
    expect(worst.size).toBe(36)
    for (const [name, sample] of worst) {
      expect(sample.ratio, name + ' ' + JSON.stringify(sample)).toBeGreaterThanOrEqual(sample.limit)
    }
  })
}
