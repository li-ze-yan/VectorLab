import type { ComponentType, Dispatch, SetStateAction } from 'react'

export interface Pose {
  yaw: number
  pitch: number
  zoom: number
}

export interface ModelState {
  pose: Pose
  selected: boolean
}

export interface ModelProps {
  value: ModelState
  change: Dispatch<SetStateAction<ModelState>>
  read: (signal: AbortSignal) => Promise<ArrayBuffer>
  frameClass: string
  highlight: number
  onReady: (ready: boolean) => void
  onFailure: () => void
}

export function rotate(state: ModelState, yaw: number, pitch: number): ModelState {
  const limit = Math.PI / 2 - 0.02
  return {
    ...state,
    pose: {
      ...state.pose,
      yaw: state.pose.yaw + yaw,
      pitch: Math.max(-limit, Math.min(limit, state.pose.pitch + pitch)),
    },
  }
}

export function zoom(state: ModelState, factor: number): ModelState {
  return {
    ...state,
    pose: { ...state.pose, zoom: Math.max(0.5, Math.min(1.7, state.pose.zoom * factor)) },
  }
}

export async function loadModel(): Promise<ComponentType<ModelProps>> {
  if (typeof document === 'undefined') throw new Error('三维渲染需要浏览器环境')
  return (await import('./ModelEngine.js')).ModelEngine
}
