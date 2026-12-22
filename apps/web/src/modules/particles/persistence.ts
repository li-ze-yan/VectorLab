import {
  createStorage,
  localStorageArea,
  type StorageChange,
  type SyncStorage,
} from '@vector-lab/storage'

export const particleKey = 'vector-lab:web:docs:particles'
export const modes = ['stardust', 'grid', 'paper'] as const
export type ParticleMode = (typeof modes)[number]
export interface Preference {
  mode: ParticleMode
  paused: boolean
}
export const defaults: Preference = { mode: 'stardust', paused: false }

export function particleStorage(port?: () => SyncStorage) {
  const area = () => (port ? port() : localStorageArea())
  const storage = createStorage<Preference>({
    area,
    key: particleKey,
    version: 1,
    defaults,
    clearOn: 'reset',
    sync: true,
    fields: {
      mode: (value) => modes.some((mode) => mode === value),
      paused: (value) => typeof value === 'boolean',
    },
  })
  return {
    ...storage,
    // 迟到的删除通知也要复核当前记录。只信任目标存储区，忽略事件中的旧值和新值。
    receive(event: StorageChange, dirty = false) {
      if (dirty || (event.key !== particleKey && event.key !== null)) return
      if (event.storageArea === area()) return storage.read()
    },
  }
}
