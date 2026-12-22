import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { motion } from 'motion/react'
import { spring as sharedSpring, gestureFeedback } from '@vector-lab/motion/presets'
import { usePrefersReducedMotion as useReduced } from '@vector-lab/motion/react'
import { type ComponentPropsWithRef, type ReactElement, type SyntheticEvent } from 'react'

export function cn(...values: ClassValue[]): string {
  return twMerge(clsx(values))
}

export const spring = sharedSpring
export function usePrefersReducedMotion(): boolean {
  return useReduced()
}

export type ButtonProps = Pick<
  ComponentPropsWithRef<'button'>,
  | 'children'
  | 'className'
  | 'id'
  | 'title'
  | 'type'
  | 'onClick'
  | 'disabled'
  | 'aria-label'
  | 'aria-pressed'
  | 'aria-expanded'
  | 'aria-controls'
  | 'aria-disabled'
  | 'aria-describedby'
  | 'ref'
  | 'name'
  | 'value'
  | 'form'
> & {
  variant?: 'solid' | 'outline'
  busy?: boolean
}

function stopActivation(event: SyntheticEvent) {
  event.preventDefault()
  event.stopPropagation()
}

/** Preserve native disabled focus behavior and keep aria-disabled buttons discoverable. */
export function Button({
  variant = 'solid',
  type = 'button',
  busy = false,
  disabled,
  'aria-disabled': ariaDisabled,
  className,
  onClick,
  ...props
}: ButtonProps): ReactElement {
  const reduced = usePrefersReducedMotion()
  const blocked = disabled || busy || ariaDisabled === true || ariaDisabled === 'true'
  const feedback = gestureFeedback(!blocked, reduced)
  return (
    <motion.button
      {...props}
      type={type}
      disabled={disabled}
      aria-disabled={busy || ariaDisabled}
      aria-busy={busy || undefined}
      onClick={blocked ? stopActivation : onClick}
      onKeyDown={(event) => {
        if (blocked && ['Enter', ' '].includes(event.key)) stopActivation(event)
      }}
      onKeyUp={(event) => {
        if (blocked && ['Enter', ' '].includes(event.key)) stopActivation(event)
      }}
      {...feedback}
      className={cn(
        'inline-flex min-h-11 max-w-full min-w-11 items-center justify-center gap-2 rounded-xl border px-4 py-2 text-sm font-medium wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-700',
        variant === 'solid'
          ? 'border-transparent bg-slate-950 text-white'
          : 'border-slate-500 bg-white text-slate-900',
        !blocked && (variant === 'solid' ? 'hover:bg-slate-800' : 'hover:bg-slate-100'),
        className,
        'disabled:border-slate-500 disabled:bg-slate-200 disabled:text-slate-700 aria-disabled:border-slate-500 aria-disabled:bg-slate-200 aria-disabled:text-slate-700',
        busy && 'cursor-wait',
      )}
    />
  )
}
