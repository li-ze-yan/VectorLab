import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { useRouter } from '@tanstack/react-router'
import { spring, gestureFeedback } from '@vector-lab/motion/presets'
import { usePrefersReducedMotion } from '@vector-lab/motion/react'
import { cn } from '@vector-lab/ui'
import type { ParticleMode, useParticles } from '../modules/particles'
import type { useTheme } from '../modules/theme'
import { modes, Preview, SymbolIcon } from './Previews'

type Theme = ReturnType<typeof useTheme>
type Particles = ReturnType<typeof useParticles>
const subscribe = () => () => {}
const themes = { light: '浅色', dark: '深色' }

function Options<T extends string>({
  label,
  options,
  current,
  onChange,
  disabled,
  preview,
}: {
  label: string
  options: Record<T, string>
  current: T
  onChange: (value: T) => void
  disabled?: boolean
  preview?: (value: T) => ReactNode
}) {
  const reduced = usePrefersReducedMotion()
  const keys = Object.keys(options) as T[]
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return
    const index = keys.indexOf(current)
    const delta = ['ArrowUp', 'ArrowLeft'].includes(event.key)
      ? -1
      : ['ArrowDown', 'ArrowRight'].includes(event.key)
        ? 1
        : 0
    if (!delta) return
    event.preventDefault()
    const next = (index + delta + keys.length) % keys.length
    event.currentTarget.querySelectorAll('button')[next]?.focus()
    onChange(keys[next])
  }
  return (
    <div className={cn(!preview && 'flex flex-wrap items-center justify-between gap-2')}>
      <p className="text-sm font-medium">{label}</p>
      <div
        role="radiogroup"
        tabIndex={-1}
        aria-label={label}
        onKeyDown={move}
        className={cn(
          'grid gap-1 rounded-full border border-line p-1',
          preview ? 'mt-3 grid-cols-3 rounded-2xl' : 'grid-cols-2',
        )}
      >
        {keys.map((key) => (
          <motion.button
            key={key}
            type="button"
            role="radio"
            aria-checked={current === key}
            tabIndex={current === key ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(key)}
            {...gestureFeedback(!disabled, reduced)}
            className={cn(
              'flex min-h-10 items-center justify-center gap-1 border border-transparent text-sm text-muted enabled:hover:bg-selected enabled:hover:text-ink disabled:opacity-60 aria-checked:border-ink aria-checked:bg-selected aria-checked:font-medium aria-checked:text-ink',
              preview ? 'flex-col rounded-xl px-1 py-2' : 'rounded-full px-2.5',
            )}
          >
            {preview ? preview(key) : <SymbolIcon name={key === 'dark' ? 'dark' : 'light'} />}
            {options[key]}
          </motion.button>
        ))}
      </div>
    </div>
  )
}

type Controls = {
  theme: Theme
  particles?: Particles
  expanded: boolean
  onExpand?: (value: boolean) => void
}
function Panel({ id, theme, particles, expanded }: Controls & { id: string }) {
  const present = useIsPresent()
  const panel = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const node = panel.current
    if (!present || !node) return
    const observer = new ResizeObserver(() => {
      const current = document.activeElement
      if (!(current instanceof HTMLElement) || !node.contains(current)) return
      const frame = node.getBoundingClientRect()
      const option = current.getBoundingClientRect()
      if (option.bottom > frame.bottom - 6) node.scrollTop += option.bottom - frame.bottom + 6
      else if (option.top < frame.top + 6) node.scrollTop -= frame.top - option.top + 6
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [present])
  const reduced = usePrefersReducedMotion()
  const displaced = { y: expanded ? 5 : -5, scale: 0.985 }
  return (
    <motion.section
      ref={panel}
      id={id}
      aria-label="外观设置"
      inert={!present}
      aria-hidden={!present}
      data-appearance-panel
      initial={reduced ? false : displaced}
      animate={{ y: 0, scale: 1 }}
      exit={reduced ? { y: 0, scale: 1 } : displaced}
      transition={reduced ? { duration: 0 } : spring}
      className={cn(
        'absolute z-40 w-80 max-w-[calc(100dvw-2*var(--spacing-gutter)-env(safe-area-inset-right)-env(safe-area-inset-left))] overflow-y-auto overscroll-contain rounded-3xl border border-line bg-glass p-4 text-ink shadow-xl shadow-black/10 backdrop-blur-2xl',
        expanded
          ? 'right-1/2 bottom-full mb-3 origin-bottom translate-x-1/2'
          : 'top-full right-0 mt-2 origin-top-right',
        'max-h-[calc(100dvh-7rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))]',
      )}
    >
      {particles && (
        <div className="mb-4 border-b border-line pb-4">
          <Options<ParticleMode>
            label="粒子背景"
            options={modes}
            current={particles.mode}
            onChange={particles.setMode}
            disabled={!particles.ready}
            preview={(mode) => <Preview mode={mode} />}
          />
          {particles.reduced && (
            <p className="mt-2 text-xs text-muted">系统已开启减弱动态，当前为静态背景。</p>
          )}
        </div>
      )}
      <Options
        label="阅读主题"
        options={themes}
        current={theme.theme}
        onChange={theme.selectTheme}
      />
      {(theme.notice || particles?.notice || particles?.error) && (
        <div role="status" className="mt-2 text-sm text-muted">
          {theme.notice && <p>{theme.notice}</p>}
          {particles?.notice && <p>{particles.notice}</p>}
          {particles?.error && (
            <>
              <p>{particles.error}</p>
              <button type="button" onClick={particles.retry} className="min-h-11 underline">
                重试粒子
              </button>
            </>
          )}
        </div>
      )}
    </motion.section>
  )
}

export function Appearance({ theme, particles, expanded, onExpand }: Controls) {
  const router = useRouter()
  const hydrated = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  )
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (open)
      return router.subscribe('onBeforeNavigate', ({ hrefChanged }) => {
        if (hrefChanged) setOpen(false)
      })
  }, [open, router])
  const [dismissed, dismiss] = useState<string>()
  const notice = [theme.notice, particles?.notice, particles?.error].filter(Boolean).join(' ')
  const reduced = usePrefersReducedMotion()
  const shell = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const view = useRef<HTMLButtonElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const panelId = useId()
  const canPause = !!particles?.ready && !particles.reduced
  const previousView = useRef(expanded)
  const wasOpen = useRef(false)
  const focus = (button?: HTMLElement | null) => button?.focus({ preventScroll: true })

  useLayoutEffect(() => {
    const selected = shell.current?.querySelector<HTMLButtonElement>(
      '[role="radio"][aria-checked="true"]:enabled',
    )
    if (previousView.current !== expanded) {
      focus(view.current?.disabled ? trigger.current : view.current)
    } else if (open && !wasOpen.current) {
      selected?.focus()
    } else {
      const previous = previousFocus.current
      if (
        previous &&
        (!previous.isConnected || previous.matches(':disabled')) &&
        (document.activeElement === document.body || document.activeElement === previous)
      ) {
        if (open && previous.getAttribute('role') === 'radio') selected?.focus()
        else focus(trigger.current)
      }
    }
    previousView.current = expanded
    wasOpen.current = open
  }, [expanded, open, particles?.ready, particles?.error, canPause])

  useEffect(() => {
    const outside = (event: Event) => {
      if (!(event.target instanceof HTMLElement || event.target instanceof SVGElement)) return
      if (event.type === 'focusin')
        previousFocus.current =
          event.target instanceof HTMLElement && shell.current?.contains(event.target)
            ? event.target
            : null
      if (!shell.current?.contains(event.target)) setOpen(false)
    }
    const keyboard = (event: globalThis.KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.key !== 'Escape' ||
        event.repeat ||
        document.querySelector('dialog[open]') ||
        (event.target instanceof Element && event.target.closest('[role="menu"]'))
      )
        return
      if (open) {
        event.preventDefault()
        setOpen(false)
        focus(trigger.current)
      } else if (expanded) {
        event.preventDefault()
        onExpand?.(false)
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', keyboard)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', keyboard)
    }
  }, [open, expanded, onExpand])

  const button =
    'inline-flex shrink-0 min-h-11 min-w-11 items-center justify-center gap-2 rounded-full px-2 text-sm text-ink enabled:hover:bg-selected disabled:text-muted'
  return (
    <div
      ref={shell}
      data-no-particles
      className={cn(
        'relative flex items-center text-sm',
        expanded
          ? 'rounded-full border border-line bg-glass p-1 shadow-sm backdrop-blur-xl'
          : 'ml-auto',
      )}
    >
      {particles && (
        <>
          <motion.button
            type="button"
            disabled={!canPause}
            aria-label={particles.paused ? '继续播放' : '暂停粒子'}
            title={particles.paused ? '继续播放' : '暂停粒子'}
            onClick={particles.togglePause}
            className={button}
            {...gestureFeedback(canPause, reduced)}
          >
            <SymbolIcon name={particles.paused ? 'resume' : 'pause'} />
          </motion.button>
          {expanded && (
            <motion.button
              type="button"
              className={button}
              disabled={!canPause || particles.paused}
              aria-label="扰动粒子"
              title="扰动粒子"
              onClick={particles.pulse}
              {...gestureFeedback(canPause && !particles.paused, reduced)}
            >
              <SymbolIcon name="pulse" />
            </motion.button>
          )}
          <motion.button
            type="button"
            ref={view}
            className={button}
            disabled={!expanded && !particles.ready}
            onClick={() => {
              setOpen(false)
              onExpand?.(!expanded)
            }}
            aria-label={expanded ? '返回阅读' : '查看粒子'}
            title={expanded ? '返回阅读' : '查看粒子'}
            {...gestureFeedback(expanded || particles.ready, reduced)}
          >
            <SymbolIcon name={expanded ? 'return' : 'view'} />
            <span className="hidden md:inline">{expanded ? '返回阅读' : '查看粒子'}</span>
          </motion.button>
        </>
      )}
      <motion.button
        ref={trigger}
        type="button"
        disabled={!hydrated}
        aria-label={['外观', particles && modes[particles.mode], hydrated && themes[theme.theme]]
          .filter(Boolean)
          .join('，')}
        aria-controls={open ? panelId : undefined}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        {...gestureFeedback(hydrated, reduced)}
        className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1 rounded-full border border-line bg-selected px-2 font-medium text-ink enabled:hover:border-control sm:ml-2 sm:px-3.5"
      >
        <SymbolIcon name={hydrated ? theme.theme : 'appearance'} />
        <span className={cn(particles && 'hidden md:inline')}>外观</span>
        {particles && (
          <span className="inline md:ml-1 md:border-l md:border-control md:pl-2.5">
            {modes[particles.mode]}
          </span>
        )}
        <motion.span
          className="hidden min-[320px]:inline-flex"
          animate={{ rotate: open !== expanded ? 180 : 0 }}
          transition={reduced ? { duration: 0 } : spring}
        >
          <SymbolIcon name="chevron" />
        </motion.span>
      </motion.button>
      <AnimatePresence initial={false}>
        {open && <Panel id={panelId} theme={theme} particles={particles} expanded={expanded} />}
      </AnimatePresence>
      {!open && notice && notice !== dismissed && (
        <div
          role="status"
          className={cn(
            'absolute max-h-[28dvh] w-64 max-w-[80dvw] overflow-auto rounded-2xl border border-line bg-surface p-3 text-sm shadow-md',
            expanded ? 'right-1/2 bottom-full mb-3 translate-x-1/2' : 'top-full right-0 mt-2',
          )}
        >
          <p>{notice}</p>
          {particles?.error && (
            <>
              <button type="button" className="min-h-11 underline" onClick={particles.retry}>
                重试粒子
              </button>
            </>
          )}
          <button
            type="button"
            className="float-right min-h-11 min-w-11 text-muted hover:text-ink"
            onClick={() => {
              dismiss(notice)
              focus(trigger.current)
            }}
          >
            收起提示
          </button>
        </div>
      )}
    </div>
  )
}
