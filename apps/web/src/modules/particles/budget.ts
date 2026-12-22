export interface Viewport {
  width: number
  height: number
  dpr: number
}
export const capacities = [10240, 16800, 1800] as const
const scales = [1, 0.79, 0.61]

export function drawingSize({ width, height, dpr }: Viewport, tier: number) {
  const area = width * height
  const compact = Math.min(width, height) < 560
  const quality = scales[tier]
  const scale =
    Math.min(
      dpr,
      2,
      Math.sqrt((compact ? 1000000 : 2600000) / area),
      4096 / Math.max(width, height),
    ) * Math.sqrt(quality)
  const density = (area / 1296000) ** 0.78
  const pitch = Math.max(compact ? 10 : 12.3, Math.sqrt(area / 14100)) / Math.sqrt(quality)
  let columns = Math.ceil(width / pitch) + 4
  let rows = Math.ceil(height / pitch) + 4
  if (columns * rows > capacities[1]) {
    const factor = Math.sqrt(capacities[1] / (columns * rows))
    columns = Math.max(5, Math.floor(columns * factor))
    rows = Math.min(Math.floor(capacities[1] / columns), Math.max(5, Math.floor(rows * factor)))
  }
  return {
    pixelsX: Math.max(1, Math.round(width * scale)),
    pixelsY: Math.max(1, Math.round(height * scale)),
    columns,
    rows,
    counts: [
      Math.round(Math.min(capacities[0], Math.max(1340, 5200 * density)) * quality),
      columns * rows,
      Math.round(Math.min(capacities[2], Math.max(215, 738 * density)) * quality),
    ],
  }
}

// 只在实际绘制后统计。某窗口确定的新档位从下一次绘制开始生效。
export function frameBudget(budget: number) {
  let tier = 0
  let last: number | undefined
  let intervals = 0,
    slow = 0,
    stable = 0,
    slowWindows = 0,
    stableWindows = 0
  function reset() {
    last = undefined
    intervals = slow = stable = slowWindows = stableWindows = 0
  }
  function record(timestamp: number) {
    const previous = last
    last = timestamp
    if (previous === undefined) return
    const delta = timestamp - previous
    // 相减后的亚微秒舍入误差不改变恰好位于阈值上的判定。
    const rounding = Number.EPSILON * Math.max(timestamp, 1) * 2
    if (delta > 1.25 * budget + rounding) slow++
    if (delta <= 1.1 * budget + rounding) stable++
    if (++intervals < 30) return
    slowWindows = slow >= 24 ? slowWindows + 1 : 0
    stableWindows = stable >= 27 ? stableWindows + 1 : 0
    intervals = slow = stable = 0
    if (slowWindows === 2 || stableWindows === 4) {
      tier = Math.max(0, Math.min(scales.length - 1, tier + (slowWindows ? 1 : -1)))
      slowWindows = stableWindows = 0
    }
  }
  return {
    record,
    reset,
    get tier() {
      return tier
    },
  }
}
