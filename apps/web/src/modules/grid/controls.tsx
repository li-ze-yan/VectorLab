import { useRef } from 'react'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { Button, spring, usePrefersReducedMotion } from '@vector-lab/ui'
import type { gridPreferences } from './store'

type GridSelection = ReturnType<ReturnType<typeof gridPreferences>['usePreference']>

function GridNotice({
  message,
  reloadLabel,
  reload,
}: Pick<GridSelection, 'message' | 'reloadLabel' | 'reload'>) {
  const present = useIsPresent()
  const reduced = usePrefersReducedMotion()
  return (
    <motion.div
      initial={reduced ? false : { opacity: 0, y: 2 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      transition={reduced ? { duration: 0 } : spring}
      inert={!present}
      aria-hidden={!present}
      className="flex w-full min-w-0 flex-wrap items-center gap-2 rounded-xl bg-canvas p-3"
    >
      <p role="status" className="min-w-0 flex-1 basis-56 text-sm wrap-anywhere text-warning">
        {message}
      </p>
      {reloadLabel && (
        <Button
          disabled={!present}
          className="max-w-full wrap-anywhere"
          variant="outline"
          onClick={reload}
        >
          {reloadLabel}
        </Button>
      )}
    </motion.div>
  )
}

export function GridControls({
  grid,
  toggle,
  message,
  reloadLabel,
  reload,
  disabled,
}: GridSelection & { disabled?: boolean }) {
  const toggleButton = useRef<HTMLButtonElement>(null)
  function applyPreference() {
    toggleButton.current?.focus()
    reload()
  }
  return (
    <>
      <Button
        ref={toggleButton}
        disabled={disabled}
        variant={grid ? 'solid' : 'outline'}
        aria-pressed={grid}
        onClick={toggle}
      >
        网格
      </Button>
      <AnimatePresence initial={false}>
        {message && (
          <GridNotice
            key={message}
            message={message}
            reloadLabel={reloadLabel}
            reload={applyPreference}
          />
        )}
      </AnimatePresence>
    </>
  )
}
