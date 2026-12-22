import { spring } from '@vector-lab/motion/presets'
import { animate, motionValue, springValue } from 'motion'
import type { createScene } from './scene'

type Uniforms = Awaited<ReturnType<typeof createScene>>['uniforms']
const controls =
  'a,button,input,textarea,select,label,summary,dialog,pre,video,audio,iframe,[contenteditable],[draggable=true],[role=button],[role=slider],[data-no-particles]'
const blocked = (event: PointerEvent) =>
  event.composedPath().some((target) => target instanceof Element && target.matches(controls))
const selecting = () => window.getSelection()?.isCollapsed === false

// 保留共享弹簧的阻尼比，放慢尾随与释放。
export const soft = {
  ...spring,
  stiffness: spring.stiffness / 5,
  damping: spring.damping / Math.sqrt(5),
}
const settle = {
  ...spring,
  stiffness: spring.stiffness / 14,
  damping: spring.damping / Math.sqrt(14),
}
export const unit = (value: number) => Math.max(0, Math.min(1, value))

export function createInput(uniforms: Uniforms, running: () => boolean, signal: AbortSignal) {
  const cursor = [springValue<number>(0.5, spring), springValue<number>(0.5, spring)]
  const lag = [springValue<number>(0.5, soft), springValue<number>(0.5, soft)]
  const force = motionValue(0),
    pressure = motionValue(0)
  let held: number | undefined
  let active = false
  let lastMovement = 0
  let tap: { id: number; x: number; y: number } | undefined
  function burst(x: number, y: number) {
    uniforms.uEcho.set(uniforms.uPulse)
    uniforms.uPulse.set([x, 1 - y, uniforms.uPhase, 1])
  }
  function point(x: number, y: number, press = false) {
    const [width, height] = uniforms.uSize
    const distance =
      Math.hypot((x - cursor[0].get()) * width, (1 - y - cursor[1].get()) * height) /
      Math.min(width, height)
    if ((!active && force.get() < 0.05) || distance > 1.25) {
      cursor[0].jump(x)
      cursor[1].jump(1 - y)
      lag[0].jump(x)
      lag[1].jump(1 - y)
    }
    cursor[0].set(x)
    cursor[1].set(1 - y)
    lag[0].set(x)
    lag[1].set(1 - y)
    if (!active) animate(force, 1, spring)
    if (press) {
      uniforms.uDown = uniforms.uPhase
      animate(pressure, 1, soft)
    }
    active = true
    lastMovement = uniforms.uPhase
  }
  function release() {
    tap = undefined
    held = undefined
    if (!active) return
    active = false
    animate(force, 0, settle)
    animate(pressure, 0, soft)
  }
  function reset() {
    tap = held = undefined
    active = false
    for (const value of [...cursor, ...lag]) value.jump(value.get())
    force.jump(0)
    pressure.jump(0)
    uniforms.uPulse.fill(0)
    uniforms.uEcho.fill(0)
  }
  function sample() {
    if (active && held === undefined && uniforms.uPhase - lastMovement > 0.13) release()
    const size = uniforms.uSize
    for (let i = 0; i < 2; i++) {
      const p = cursor[i].get()
      uniforms.uTouch[i] = p
      uniforms.uSlip[i] =
        Math.tanh((((p - lag[i].get()) * size[i]) / Math.min(size[0], size[1])) * 6) * 0.145
    }
    uniforms.uTouch[2] = unit(force.get())
    uniforms.uTouch[3] = unit(pressure.get())
  }
  function overArticle(event: PointerEvent) {
    return event.target instanceof Element && event.target.closest('[data-reading]')
  }
  // 画布不可命中。只被动观察文档，不捕获指针或取消原生选择、缩放、滚动。
  const options = { passive: true, signal }
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!running()) return
      if (!event.isPrimary || event.button !== 0 || blocked(event) || selecting()) return release()
      if (overArticle(event)) {
        release()
        if (event.pointerType === 'touch')
          tap = { id: event.pointerId, x: event.clientX, y: event.clientY }
        return
      }
      held = event.pointerId
      point(event.clientX / uniforms.uSize[0], event.clientY / uniforms.uSize[1], true)
    },
    options,
  )
  document.addEventListener(
    'pointermove',
    (event) => {
      if (!running() || !event.isPrimary) return
      if (tap && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 8) tap = undefined
      if (blocked(event) || selecting()) return release()
      if (overArticle(event)) {
        if (active) release()
        return
      }
      if (
        (event.buttons && held !== event.pointerId) ||
        (!event.buttons && event.pointerType === 'touch')
      )
        return
      if (held !== undefined && !event.buttons) return release()
      point(event.clientX / uniforms.uSize[0], event.clientY / uniforms.uSize[1])
    },
    options,
  )
  document.addEventListener(
    'pointerup',
    (event) => {
      if (held !== event.pointerId && tap?.id !== event.pointerId) return
      if (running() && !blocked(event) && !selecting()) {
        burst(event.clientX / uniforms.uSize[0], event.clientY / uniforms.uSize[1])
      }
      release()
    },
    options,
  )
  document.addEventListener('pointercancel', release, options)
  document.addEventListener('lostpointercapture', release, options)
  document.addEventListener('pointerleave', release, options)
  document.addEventListener('contextmenu', release, options)
  window.addEventListener('blur', release, options)
  signal.addEventListener(
    'abort',
    () => {
      for (const value of [...cursor, ...lag, force, pressure]) value.destroy()
    },
    { once: true },
  )
  return {
    sample,
    reset,
    release,
    pulse(expanded: boolean) {
      if (running()) burst(expanded ? 0.29 : Math.max(0.02, uniforms.uLayout[0] * 0.32), 0.31)
    },
  }
}
