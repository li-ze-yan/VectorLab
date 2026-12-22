import { loadModel, rotate, zoom, type ModelState } from '@vector-lab/three'
import type { Engine } from './controls'
import ribbon from './ribbon.glb?url&no-inline'

export type CameraState = ModelState

async function read(signal: AbortSignal) {
  const response = await fetch(ribbon, { signal })
  if (!response.ok) throw new Error('模型不可用')
  return response.arrayBuffer()
}

export async function openModel(): Promise<Engine<CameraState>> {
  const Model = await loadModel()
  return {
    View: ({ value, change, onReady, onFailure }) => (
      <Model
        value={value}
        change={change}
        onReady={onReady}
        onFailure={onFailure}
        read={read}
        frameClass="h-full bg-linear-to-b from-white to-blue-50"
        highlight={0x254695}
      />
    ),
    step: (state, x, y) => rotate(state, (x * Math.PI) / 12, (y * Math.PI) / 12),
    zoom,
    reset: (state, initial) => ({ ...state, pose: { ...initial.pose } }),
  }
}
