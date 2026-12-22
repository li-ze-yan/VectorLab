import type { SpringOptions } from 'motion'

export const spring = Object.freeze({
  type: 'spring',
  stiffness: 390,
  damping: 37,
  mass: 0.9,
} as const satisfies SpringOptions & { type: 'spring' })
export function gestureFeedback(enabled: boolean, reduced: boolean) {
  return enabled && !reduced
    ? { whileHover: { y: -1 }, whileTap: { scale: 0.975 }, transition: spring }
    : { whileHover: undefined, whileTap: undefined, transition: { duration: 0 } }
}
