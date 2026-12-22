import { mix } from 'motion'

const surfaces = ['canvas', 'surface', 'selected', 'line'] as const
const foregrounds = [
  'ink',
  'muted',
  'accent',
  'accent-hover',
  'control',
  'focus',
  'positive',
  'warning',
  'negative',
] as const
const names = [...surfaces, ...foregrounds]
type Token = (typeof names)[number]

// 遮罩和磨砂层叠加后，中灰区没有同时满足 4.5:1 的连续混色路径。
// 先提高字色对比，在中点同步切换整对安全色，反向时沿同一条路径返回。
export function themePalette(read: (token: string) => string) {
  const colors = names.map((name, index) => {
    const surface = index < surfaces.length
    const light = mix(read('--light-' + name), surface ? '#989898' : '#000')
    const dark = mix(surface ? '#505050' : '#fff', read('--dark-' + name))
    return {
      name,
      sample: (value: number) => (value < 0.5 ? light(2 * value) : dark(2 * value - 1)),
    }
  })
  return (progress: number, paint: (token: Token, value: string) => void) => {
    for (const { name, sample } of colors) paint(name, sample(progress))
  }
}

export function clearPalette(root: HTMLElement) {
  for (const name of names) root.style.removeProperty('--color-' + name)
  root.style.removeProperty('--theme-progress')
}

export function paintPalette(root: HTMLElement) {
  const style = getComputedStyle(root)
  const sample = themePalette((token) => style.getPropertyValue(token).trim())
  const paint = (name: Token, color: string) => root.style.setProperty('--color-' + name, color)
  return (value: number) => {
    const progress = Math.min(1, Math.max(0, value))
    sample(progress, paint)
    root.style.setProperty('--theme-progress', String(progress))
  }
}
