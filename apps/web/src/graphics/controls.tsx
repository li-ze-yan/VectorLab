import {
  Component,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type Dispatch,
  type KeyboardEvent,
  type ReactNode,
  type SetStateAction,
} from 'react'
import { AnimatePresence, useAnimate, usePresence } from 'motion/react'
import { Button, cn } from '@vector-lab/ui'
import { usePageVisibility } from '@vector-lab/hooks'
import { usePrefersReducedMotion } from '@vector-lab/motion/react'
import { spring } from '@vector-lab/motion/presets'
import { GridControls } from '../modules/grid/controls'
import { loadChunk } from '../loading/chunk'
import { GridProvider, useGrid } from './preferences'
import type { CanvasState } from './CanvasView'
import type { CameraState } from './ModelView'

export interface Engine<State> {
  View: ComponentType<{
    value: State
    change: Dispatch<SetStateAction<State>>
    grid: boolean
    onReady: (ready: boolean) => void
    onFailure: () => void
  }>
  step(state: State, x: number, y: number): State
  zoom(state: State, factor: number): State
  reset(state: State, initial: State): State
}

class SceneBoundary extends Component<
  { children: ReactNode; onFailure: () => void },
  { failed: boolean }
> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override componentDidCatch() {
    this.props.onFailure()
  }
  override render() {
    return this.state.failed ? null : this.props.children
  }
}

// SSR 只输出 Tailwind 初值。接管后由 Motion 写入透明度，避免被 CSP 拦截。
function useOpacity(show: boolean, immediate: boolean, remove?: (() => void) | null) {
  const [scope, animate] = useAnimate<HTMLDivElement>()
  useLayoutEffect(() => {
    let active = true
    const playback = animate(
      scope.current,
      { opacity: show ? 1 : 0 },
      immediate ? { duration: 0 } : spring,
    )
    if (!show && remove)
      void playback.then(() => {
        if (active) remove()
      })
    return () => {
      active = false
      playback.stop()
    }
  }, [scope, animate, show, immediate, remove])
  return scope
}

function Message({ children }: { children: ReactNode }) {
  const reduced = usePrefersReducedMotion()
  const visible = usePageVisibility()
  const [enter] = useState(!reduced && visible)
  const [present, remove] = usePresence()
  const scope = useOpacity(present, reduced || !visible, remove)
  return (
    <div
      ref={scope}
      className={cn(
        'absolute inset-0 flex flex-col items-center justify-center gap-4 p-4 text-center text-muted',
        enter && 'opacity-0',
      )}
      inert={!present}
      aria-hidden={!present}
    >
      {children}
    </div>
  )
}

const arrows = [
  ['左', '←', -1, 0],
  ['上', '↑', 0, -1],
  ['下', '↓', 0, 1],
  ['右', '→', 1, 0],
] as const

function navigate(event: KeyboardEvent<HTMLDivElement>) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
    return
  const buttons = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>(
      'button:enabled:not([aria-disabled="true"])',
    ),
  )
  const index = buttons.indexOf(event.target as HTMLButtonElement)
  if (index < 0) return
  const offset = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
  if (!offset) return
  event.preventDefault()
  buttons[(index + offset + buttons.length) % buttons.length].focus()
}

function Workspace<State extends { selected: boolean }>({
  initial,
  load,
  status,
  preference,
}: {
  initial: State
  load: () => Promise<Engine<State>>
  status: (state: State) => ReactNode
  preference?: ReturnType<typeof useGrid>
}) {
  const model = !preference
  const label = model ? '三维' : '二维'
  const [value, change] = useState(initial)
  const [engine, setEngine] = useState<Engine<State>>()
  const [failure, fail] = useState<'chunk' | 'scene'>()
  const [ready, setReady] = useState(false)
  const [attempt, retry] = useState(0)
  const visible = usePageVisibility()
  const reduced = usePrefersReducedMotion()
  const surface = useOpacity(ready && !failure, reduced || !visible || !ready)
  const instructions = useRef<HTMLParagraphElement>(null)
  const onFailure = useCallback(() => {
    setReady(false)
    fail('scene')
  }, [])
  useEffect(() => {
    const task = new AbortController()
    void loadChunk(load, task.signal).then(
      (result) => {
        if (!task.signal.aborted) setEngine(result)
      },
      () => {
        if (!task.signal.aborted) fail('chunk')
      },
    )
    return () => task.abort()
  }, [load])
  const disabled = !ready || !!failure || !engine
  function run(action: (engine: Engine<State>, state: State) => State) {
    if (!disabled) change((state) => action(engine, state))
  }
  const scene = model
    ? '立体蓝色折带，正面呈 V 形，侧面有厚度。'
    : '四块蓝色多边形组成 V 形折带。' + (preference.grid ? '背景为方格。' : '')
  return (
    <section
      className="rounded-2xl border border-line bg-surface text-ink"
      aria-label={label + '工作区'}
    >
      <div
        className="relative h-scene overflow-hidden rounded-t-2xl"
        aria-busy={!ready && !failure}
      >
        <div
          ref={surface}
          role={model ? 'group' : 'img'}
          aria-label={scene}
          className="h-full opacity-0"
        >
          {engine && !failure && (
            <SceneBoundary key={attempt} onFailure={onFailure}>
              <engine.View
                value={value}
                change={change}
                grid={preference?.grid ?? false}
                onReady={setReady}
                onFailure={onFailure}
              />
            </SceneBoundary>
          )}
        </div>
        <AnimatePresence>
          {failure ? (
            <Message key="failed">
              <p role="alert">
                {failure === 'chunk'
                  ? '视图资源未能加载，请检查网络或刷新页面。'
                  : model
                    ? '无法显示三维模型，请检查 WebGL 2 支持或重试。'
                    : '画布暂不可用，请重试。'}
              </p>
              <Button
                onClick={() => {
                  if (failure === 'chunk') {
                    location.reload()
                    return
                  }
                  instructions.current?.focus({ preventScroll: true })
                  fail(undefined)
                  retry((i) => i + 1)
                }}
              >
                重新加载
              </Button>
            </Message>
          ) : !ready ? (
            <Message key="pending">
              <div role="status">{engine && model ? '正在加载内置模型…' : '正在准备视图…'}</div>
            </Message>
          ) : null}
        </AnimatePresence>
      </div>
      <div
        role="toolbar"
        aria-label={label + '工具栏'}
        onKeyDown={navigate}
        className="flex flex-wrap items-center gap-2 border-t border-line p-3 sm:p-4"
      >
        <Button
          disabled={disabled}
          variant={value.selected ? 'solid' : 'outline'}
          aria-pressed={value.selected}
          onClick={() => run((_, state) => ({ ...state, selected: !state.selected }))}
        >
          {model ? '选择模型' : '选择图形'}
        </Button>
        {arrows.map(([name, glyph, x, y]) => (
          <Button
            key={name}
            disabled={disabled}
            variant="outline"
            className="min-w-11 px-2 text-lg"
            aria-label={'向' + name + (model ? '旋转' : '移动')}
            onClick={() => run((api, state) => api.step(state, x, y))}
          >
            {glyph}
          </Button>
        ))}
        <Button
          disabled={disabled}
          variant="outline"
          aria-label="缩小"
          onClick={() => run((api, state) => api.zoom(state, 1 / 1.2))}
        >
          −
        </Button>
        <Button
          disabled={disabled}
          variant="outline"
          aria-label="放大"
          onClick={() => run((api, state) => api.zoom(state, 1.2))}
        >
          ＋
        </Button>
        <Button
          disabled={disabled}
          variant="outline"
          onClick={() => run((api, state) => api.reset(state, initial))}
        >
          恢复视图
        </Button>
        {preference && <GridControls {...preference} disabled={disabled} />}
      </div>
      <p role="status" className="px-4 pb-2 text-sm wrap-anywhere text-muted tabular-nums">
        {status(value)}
      </p>
      <p ref={instructions} tabIndex={-1} className="px-4 pb-4 text-sm wrap-anywhere text-muted">
        {scene}
        {model
          ? '拖动旋转，滚轮或双指缩放。也可用工具栏选择、旋转模型或恢复视图。'
          : '拖动图形可移动，拖动背景可平移，滚轮或双指缩放。也可用工具栏移动图形、切换网格或恢复视图。'}
      </p>
    </section>
  )
}

const loadCanvas = async () => (await import('./CanvasView')).openCanvas()
const loadModel = async () => (await import('./ModelView')).openModel()
const degrees = (angle: number) => Math.round((angle * 180) / Math.PI)

function Drawing() {
  const preference = useGrid()
  return (
    <Workspace<CanvasState>
      preference={preference}
      initial={{
        selected: false,
        location: { x: 0, y: 0 },
        view: { offset: { x: 0, y: 0 }, scale: 1 },
      }}
      load={loadCanvas}
      status={({ selected, location, view }) => (
        <>
          {selected ? '已选中折带' : '未选择图形'} · X {Math.round(location.x)} · Y{' '}
          {Math.round(location.y)} · {Math.round(view.scale * 100)}%
        </>
      )}
    />
  )
}

export function CanvasWorkspace() {
  return (
    <GridProvider>
      <Drawing />
    </GridProvider>
  )
}

export function ModelWorkspace() {
  return (
    <Workspace<CameraState>
      initial={{ selected: false, pose: { yaw: -0.42, pitch: 0.25, zoom: 1 } }}
      load={loadModel}
      status={({ selected, pose }) => (
        <>
          {selected ? '已选中折带模型' : '未选择模型'} · 水平 {degrees(pose.yaw)}° · 垂直{' '}
          {degrees(pose.pitch)}° · {Math.round(pose.zoom * 100)}%
        </>
      )}
    />
  )
}
