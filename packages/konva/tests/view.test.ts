import { expect, it } from 'vitest'
import { center, loadCanvas, local, move, pinch, zoom, zoomAt, type Drawing } from '../src/index.js'

it('在浏览器挂载前不导入引擎，服务端显式加载被拒绝', async () => {
  await expect(loadCanvas()).rejects.toThrow('浏览器')
  expect('Konva' in globalThis).toBe(false)
})

it('缩放中心不漂移，双指同时平移缩放后指向原局部点', () => {
  const a = pinch([
    { x: 20, y: 12 },
    { x: 90, y: 32 },
  ])
  const b = pinch([
    { x: -10, y: 13 },
    { x: 150, y: 70 },
  ])
  const view = { offset: { x: 12, y: -18 }, scale: 1.5 }
  const next = zoomAt(view, a.center, b.center, b.distance / a.distance)
  const source = local(a.center, view)
  expect(local(b.center, next).x).toBeCloseTo(source.x)
  expect(local(b.center, next).y).toBeCloseTo(source.y)
  expect(
    pinch([
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ]).distance,
  ).toBe(1)
})

it('移动后取景复位保持选择和坐标，视角不能超过上下限', () => {
  const initial: Drawing = {
    selected: false,
    location: { x: 0, y: 0 },
    view: { offset: { x: 3, y: 10 }, scale: 1.2 },
  }
  const moved = move(initial, 12, -24)
  expect(moved.selected).toBe(true)
  const reset = center(zoom(moved, 2))
  expect(reset.location).toEqual({ x: 12, y: -24 })
  expect(reset.view).toEqual({ offset: { x: -12, y: 24 }, scale: 1 })
  expect(zoom(moved, Infinity).view.scale).toBe(4)
  expect(zoom(moved, 0).view.scale).toBe(0.35)
  expect(initial.selected).toBe(false)
})
