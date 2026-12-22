import { previewFlag } from '@vector-lab/store/debug'
import type { GridPreference } from './persistence'

export function debugGrid(
  initial: boolean,
  subscribe: (listener: (state: GridPreference) => void) => () => void,
  signal: AbortSignal,
) {
  previewFlag(initial, (notify) => subscribe(({ grid }) => notify(grid)), signal)
}
