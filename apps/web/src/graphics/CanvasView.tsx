import { center, loadCanvas, move, zoom, type Drawing } from '@vector-lab/konva'
import type { Engine } from './controls'

export type CanvasState = Drawing

export const polygons = [
  { points: [-121, -78, -54, -78, 34, 78, -33, 78], fill: '#1638b8' },
  { points: [-33, 78, 55, -78, 121, -78, 33, 78], fill: '#4268f7' },
  { points: [-33, 78, 0, 19, 33, 78], fill: '#213ec5' },
  { points: [-30, -78, 31, -78, 0, -25], fill: '#5972dd' },
]

export async function openCanvas(): Promise<Engine<CanvasState>> {
  const Canvas = await loadCanvas()
  const style = getComputedStyle(document.documentElement)
  const accent = style.getPropertyValue('--color-accent').trim()
  const gridColor = style.getPropertyValue('--color-line').trim()
  return {
    View: (props) => (
      <Canvas
        {...props}
        polygons={polygons}
        accent={accent}
        gridColor={gridColor}
        frameClass="h-full cursor-grab touch-none"
        draggingClass="h-full cursor-grabbing touch-none"
      />
    ),
    step: (state, x, y) => move(state, x * 12, y * 12),
    zoom,
    reset: center,
  }
}
