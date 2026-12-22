import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { Stage, Layer, Group, Line, Rect, Shape } from 'react-konva'
import type Konva from 'konva'
import { useViewport } from '@vector-lab/hooks'
import { local, move, pinch, zoomAt, type Point } from './geometry.js'
import type { CanvasProps } from './index.js'

export function CanvasEngine({
  value: { view, location, selected },
  change,
  grid,
  polygons,
  accent,
  gridColor,
  frameClass,
  draggingClass,
  onReady,
  onFailure,
}: CanvasProps) {
  const { frame, width, height, dpr } = useViewport()
  const stage = useRef<Konva.Stage>(null)
  const [dragging, drag] = useState(false)
  const pointers = useRef(new Map<number, Point>())
  const object = useRef(false)
  const input = useRef('')
  const bounds = useMemo(() => {
    const points = polygons.flatMap(({ points }) => points)
    const xs = points.filter((_, i) => i % 2 === 0)
    const ys = points.filter((_, i) => i % 2 === 1)
    return {
      left: Math.min(...xs) - 12,
      right: Math.max(...xs) + 12,
      top: Math.min(...ys) - 12,
      bottom: Math.max(...ys) + 12,
    }
  }, [polygons])
  const unit = Math.max(
    0.2,
    Math.min(
      1,
      width / ((bounds.right - bounds.left) * 1.54),
      height / ((bounds.bottom - bounds.top) * 1.7),
    ),
  )
  const pixel = view.scale * unit
  const dx = width / 2 + view.offset.x * unit
  const dy = height / 2 + view.offset.y * unit
  const step = Math.max(12, Math.min(80, 26 * pixel))
  const [supported] = useState(() => !!document.createElement('canvas').getContext('2d'))
  const available = supported && width > 0 && height > 0
  useEffect(() => {
    if (!supported) onFailure()
  }, [supported, onFailure])

  useLayoutEffect(() => {
    const current = stage.current
    if (!current) return
    const layers = current.getLayers()
    // 场景和命中层分开计费，命中始终使用 CSS 像素。
    const ratio = Math.min(
      dpr,
      2,
      Math.sqrt(4_800_000 / Math.max(1, width * height * layers.length)),
    )
    for (const layer of layers) {
      const canvas = layer.getCanvas()
      if (canvas.getPixelRatio() !== ratio) canvas.setPixelRatio(ratio)
    }
    current.batchDraw()
  }, [width, height, dpr])

  useEffect(() => {
    if (!available || !stage.current) return
    onReady(true)
    return () => onReady(false)
  }, [available, onReady])

  function point(element: HTMLDivElement, event: Pick<MouseEvent, 'clientX' | 'clientY'>) {
    const rect = element.getBoundingClientRect()
    return {
      x: (event.clientX - rect.left - width / 2) / unit,
      y: (event.clientY - rect.top - height / 2) / unit,
    }
  }
  useEffect(() => {
    const element = frame.current!
    const points = pointers.current
    function reset() {
      for (const id of points.keys()) {
        if (element.hasPointerCapture(id)) element.releasePointerCapture(id)
      }
      points.clear()
      object.current = false
      drag(false)
    }
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || event.metaKey) return
      event.preventDefault()
      const position = point(element, event)
      const factor = Math.exp(-event.deltaY * 0.001)
      change((state) => ({ ...state, view: zoomAt(state.view, position, position, factor) }))
    }
    element.addEventListener('wheel', wheel, { passive: false })
    element.addEventListener('contextlost', onFailure, true)
    window.addEventListener('blur', reset)
    document.addEventListener('visibilitychange', reset)
    return () => {
      element.removeEventListener('wheel', wheel)
      element.removeEventListener('contextlost', onFailure, true)
      window.removeEventListener('blur', reset)
      document.removeEventListener('visibilitychange', reset)
      reset()
    }
  }, [frame, width, height, unit, change, onFailure])
  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    const element = event.currentTarget
    const points = pointers.current
    if (input.current !== event.pointerType) {
      for (const id of points.keys()) {
        if (element.hasPointerCapture(id)) element.releasePointerCapture(id)
      }
      points.clear()
      input.current = event.pointerType
    }
    if (points.size >= 2) return
    element.setPointerCapture(event.pointerId)
    const p = point(element, event)
    points.set(event.pointerId, p)
    const hit =
      points.size === 1 &&
      !!stage.current?.getIntersection({
        x: width / 2 + p.x * unit,
        y: height / 2 + p.y * unit,
      })
    object.current = hit
    if (points.size === 1) change((state) => ({ ...state, selected: hit }))
    drag(true)
  }
  function update(event: PointerEvent<HTMLDivElement>) {
    const points = pointers.current
    const old = points.get(event.pointerId)
    if (!old) return
    const next = point(event.currentTarget, event)
    const previous = [...points.values()]
    points.set(event.pointerId, next)
    if (points.size === 2) {
      const a = pinch(previous),
        b = pinch([...points.values()])
      change((state) => ({
        ...state,
        view: zoomAt(state.view, a.center, b.center, b.distance / a.distance),
      }))
    } else if (object.current) {
      change((state) => {
        const a = local(old, state.view),
          b = local(next, state.view)
        return move(state, b.x - a.x, b.y - a.y)
      })
    } else {
      change((state) => ({ ...state, view: zoomAt(state.view, old, next, 1) }))
    }
  }
  function end(event: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.delete(event.pointerId)) return
    if (!pointers.current.size) drag(false)
    object.current = false
  }

  return (
    <div
      ref={frame}
      className={dragging ? draggingClass : frameClass}
      onPointerDown={start}
      onPointerMove={update}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onPointerUp={end}
    >
      {available && (
        <Stage ref={stage} width={width} height={height}>
          <Layer listening={false}>
            {grid && (
              <Shape
                sceneFunc={(ctx, shape) => {
                  ctx.beginPath()
                  for (let x = dx % step; x < width; x += step) {
                    ctx.moveTo(x, 0)
                    ctx.lineTo(x, height)
                  }
                  for (let y = dy % step; y < height; y += step) {
                    ctx.moveTo(0, y)
                    ctx.lineTo(width, y)
                  }
                  ctx.strokeShape(shape)
                }}
                stroke={gridColor}
                strokeWidth={1}
              />
            )}
          </Layer>
          <Layer>
            <Group
              x={dx + location.x * pixel}
              y={dy + location.y * pixel}
              scaleX={pixel}
              scaleY={pixel}
            >
              {polygons.map(({ points, fill }, index) => (
                <Line key={index} points={points} fill={fill} closed />
              ))}
              {selected && (
                <Group listening={false}>
                  <Rect
                    x={bounds.left}
                    y={bounds.top}
                    width={bounds.right - bounds.left}
                    height={bounds.bottom - bounds.top}
                    stroke={accent}
                    strokeScaleEnabled={false}
                  />
                  {[bounds.left, bounds.right].flatMap((x) =>
                    [bounds.top, bounds.bottom].map((y) => (
                      <Rect
                        key={x + ':' + y}
                        x={x - 4 / pixel}
                        y={y - 4 / pixel}
                        width={8 / pixel}
                        height={8 / pixel}
                        fill="white"
                        stroke={accent}
                        strokeScaleEnabled={false}
                      />
                    )),
                  )}
                </Group>
              )}
            </Group>
          </Layer>
        </Stage>
      )}
    </div>
  )
}
