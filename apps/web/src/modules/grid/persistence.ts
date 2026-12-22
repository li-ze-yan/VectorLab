import { createStorage } from '@vector-lab/storage'

export const gridKey = 'vector-lab:canvas:shared:grid'
export type GridPreference = { grid: boolean }
export const defaults: GridPreference = { grid: true }

export function gridStorage() {
  return createStorage<GridPreference>({
    key: gridKey,
    version: 2,
    defaults,
    sync: true,
    clearOn: 'reset',
    fields: { grid: (value) => typeof value === 'boolean' },
    migrate(version, record) {
      const state = record.state as { visible?: unknown; grid?: unknown } | undefined
      if (version === 0) return { grid: state?.visible }
      if (version === 1) return { grid: state?.grid }
      throw new Error('未知网格偏好版本')
    },
  })
}
