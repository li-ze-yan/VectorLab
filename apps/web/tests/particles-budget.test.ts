import { expect, it } from 'vitest'
import { capacities, drawingSize, frameBudget } from '../src/modules/particles/budget'

const view = { width: 1440, height: 900, dpr: 2 }
it.each([60, 30])('%i FPS 帧预算按独立 30 帧窗口逐档调整实际像素数和提交量', (fps) => {
  let now = 0
  const B = 1000 / fps
  const budget = frameBudget(B)
  const size = () => drawingSize(view, budget.tier)
  const frame = (delta: number) => budget.record((now += delta))
  const slow = (n = 24) => {
    for (let i = 0; i < 30; i++) frame(1.25 * B + (i < n ? 0.01 : 0))
  }
  const stable = (n = 27) => {
    for (let i = 0; i < 30; i++) frame(1.1 * B + (i < n ? 0 : 0.01))
  }
  frame(B)
  const initial = size()
  slow(1)
  slow()
  stable()
  slow()
  slow(23)
  slow()
  expect(size()).toEqual(initial)
  for (let i = 0; i < 29; i++) frame(2 * B)
  expect(size()).toEqual(initial)
  frame(2 * B)
  const lower = size()
  expect(lower.pixelsX * lower.pixelsY).toBeLessThan(initial.pixelsX * initial.pixelsY)
  for (let i = 0; i < 3; i++) expect(lower.counts[i]).toBeLessThan(initial.counts[i])
  slow()
  expect(size()).toEqual(lower)
  slow()
  const minimum = size()
  expect(minimum.pixelsX).toBeLessThan(lower.pixelsX)
  slow()
  slow()
  expect(size()).toEqual(minimum)
  for (let i = 0; i < 3; i++) stable()
  stable(26)
  for (let i = 0; i < 3; i++) stable()
  expect(size()).toEqual(minimum)
  stable()
  expect(size()).toEqual(lower)
  for (let i = 0; i < 4; i++) stable()
  expect(size()).toEqual(initial)
  for (let i = 0; i < 4; i++) stable()
  expect(size()).toEqual(initial)
})

it.each([60, 30])('%i FPS 暂停清除残窗和连续计数，恢复第一帧不统计暂停间隔', (fps) => {
  let now = 0
  const B = 1000 / fps
  const budget = frameBudget(B)
  const frames = (n: number, delta: number) => {
    for (let i = 0; i < n; i++) budget.record((now += delta))
  }
  frames(60, 2 * B)
  budget.reset()
  frames(1, 100000)
  frames(59, 2 * B)
  expect(budget.tier).toBe(0)
  frames(1, 2 * B)
  expect(budget.tier).toBe(1)
  frames(119, B)
  budget.reset()
  frames(1, 100000)
  frames(119, B)
  expect(budget.tier).toBe(1)
  frames(1, B)
  expect(budget.tier).toBe(0)
})

it.each([
  [280, 320, 3],
  [390, 844, 2],
  [1280, 800, 1],
  [3840, 2160, 3],
])('视口 %i × %i DPR %i 保持预算上限', (width, height, dpr) => {
  const { pixelsX, pixelsY, counts } = drawingSize({ width, height, dpr }, 0)
  expect(pixelsX).toBeLessThanOrEqual(width * dpr)
  expect(pixelsY).toBeLessThanOrEqual(height * dpr)
  expect(pixelsX * pixelsY).toBeLessThanOrEqual(2600000 + Math.max(pixelsX, pixelsY))
  counts.forEach((count, i) => expect(count).toBeLessThanOrEqual(capacities[i]))
})
