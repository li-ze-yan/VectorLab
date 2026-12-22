import type { ComponentType, Dispatch, SetStateAction } from 'react'
import type { Drawing } from './geometry.js'

export { center, local, move, pinch, zoom, zoomAt } from './geometry.js'
export type { Drawing, Point, View } from './geometry.js'

export interface CanvasProps {
  value: Drawing
  change: Dispatch<SetStateAction<Drawing>>
  grid: boolean
  polygons: readonly { points: number[]; fill: string }[]
  accent: string
  gridColor: string
  frameClass: string
  draggingClass: string
  onReady: (ready: boolean) => void
  onFailure: () => void
}

export async function loadCanvas(): Promise<ComponentType<CanvasProps>> {
  if (typeof document === 'undefined') throw new Error('画布需要浏览器环境')
  return (await import('./CanvasEngine.js')).CanvasEngine
}
