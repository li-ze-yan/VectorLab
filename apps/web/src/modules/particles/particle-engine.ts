import { spring } from '@vector-lab/motion/presets'
import { animate, cancelFrame, frame, motionValue, springValue, type MotionValue } from 'motion'
import { frameBudget, type Viewport } from './budget'
import { createInput, soft, unit } from './input'
import { modes, type Preference } from './persistence'
import { createScene } from './scene'

export interface ParticleSettings extends Viewport, Preference {
  expanded: boolean
  reduced: boolean
  visible: boolean
}

export async function mountParticles(
  host: HTMLDivElement,
  progress: MotionValue<number>,
  signal: AbortSignal,
  ready: () => void,
  fail: () => void,
) {
  const canvas = document.createElement('canvas')
  canvas.className = 'pointer-events-none block size-full'
  canvas.setAttribute('aria-hidden', 'true')
  canvas.addEventListener('webglcontextlost', fail, { signal })
  const scene = await createScene(canvas)
  if (signal.aborted) {
    scene.destroy()
    return
  }
  const { uniforms } = scene
  const phase = motionValue(0)
  const reveal = motionValue(0)
  const scroll = springValue<number>(0, soft)
  const forms = modes.map(() => motionValue(0))
  const budget = frameBudget(1000 / (matchMedia('(pointer: coarse)').matches ? 30 : 60))
  let settings: ParticleSettings
  let rendered = false
  let tier = -1
  let suspended = false
  let clock: { stop: () => void } | undefined
  const visible = () => !signal.aborted && !document.hidden && !suspended && settings?.visible
  const running = () => visible() && !!clock
  const input = createInput(uniforms, running, signal)
  function requestDraw() {
    if (visible()) frame.render(draw)
  }
  function draw({ timestamp }: { timestamp: number }) {
    if (!visible()) return
    try {
      if (tier !== budget.tier) {
        tier = budget.tier
        scene.resize(settings, tier)
      }
      uniforms.uPhase = phase.get()
      uniforms.uDay = 1 - unit(progress.get())
      uniforms.uLayout[2] = unit(reveal.get())
      uniforms.uLayout[3] = unit(scroll.get() * 3)
      uniforms.uScroll = scroll.get()
      input.sample()
      let total = 0
      for (let i = 0; i < forms.length; i++) {
        uniforms.uForm[i] = unit(forms[i].get())
        total += uniforms.uForm[i]
      }
      for (let i = 0; i < forms.length; i++) uniforms.uForm[i] /= total || 1
      scene.draw()
      if (running()) budget.record(timestamp)
      if (!rendered) {
        rendered = true
        ready()
      }
    } catch {
      fail()
    }
  }
  let reading: Element | null = null
  function measure() {
    if (!settings || signal.aborted) return
    // 路由可只替换文章节点。旧节点移除时 ResizeObserver 会报告零尺寸，
    // 此时重新绑定。若新文章尚未挂载，仅在这个间隙监听子树。
    if (!reading?.isConnected) {
      observer.disconnect()
      reading = document.querySelector('[data-reading]')
      if (reading) {
        waiting.disconnect()
        observer.observe(reading)
      } else {
        waiting.observe(document.body, { childList: true, subtree: true })
      }
    }
    const box = reading?.getBoundingClientRect()
    uniforms.uLayout[0] = box ? box.left / settings.width : 0
    uniforms.uLayout[1] = box ? box.right / settings.width : 1
    requestDraw()
  }
  const observer = new ResizeObserver(measure)
  const waiting = new MutationObserver(measure)
  function followScroll() {
    if (running()) scroll.set(Math.min(2.25, window.scrollY / Math.max(600, settings.height)))
  }
  function stop() {
    clock?.stop()
    clock = undefined
    budget.reset()
    cancelFrame(draw)
    input.reset()
    scroll.jump(scroll.get())
  }
  function update(next: ParticleSettings) {
    const previous = settings
    settings = next
    const started = !!clock
    const live = visible() && !settings.reduced && !settings.paused
    if (!live) stop()
    if (
      previous?.width !== next.width ||
      previous.height !== next.height ||
      previous.dpr !== next.dpr
    ) {
      tier = -1
      budget.reset()
      measure()
    }
    if (!live || !started || previous?.mode !== next.mode) {
      forms.forEach((weight, index) => {
        const target = Number(modes[index] === settings.mode)
        if (live && started) animate(weight, target, soft)
        else weight.jump(target)
      })
    }
    if (!live || !started || previous?.expanded !== next.expanded) {
      input.release()
      const target = Number(settings.expanded)
      if (live && started) animate(reveal, target, spring)
      else reveal.jump(target)
    }
    if (live && !started) {
      // 停绘时彻底取消驱动；从上次的相位继续，不累计后台时间。
      clock = animate(phase, phase.get() + 86400, {
        type: 'tween',
        duration: 86400,
        ease: 'linear',
        repeat: Infinity,
      })
      followScroll()
    }
    requestDraw()
  }
  const watchTheme = progress.on('change', requestDraw)
  const watchTime = phase.on('change', requestDraw)
  window.addEventListener('scroll', followScroll, { passive: true, signal })
  window.addEventListener(
    'pagehide',
    () => {
      suspended = true
      update(settings)
    },
    { signal },
  )
  window.addEventListener(
    'pageshow',
    () => {
      suspended = false
      update(settings)
    },
    { signal },
  )
  signal.addEventListener(
    'abort',
    () => {
      clock?.stop()
      watchTime()
      watchTheme()
      cancelFrame(draw)
      observer.disconnect()
      waiting.disconnect()
      for (const value of [phase, scroll, reveal, ...forms]) value.destroy()
      canvas.remove()
      scene.destroy()
    },
    { once: true },
  )
  host.append(canvas)
  return { update, pulse: () => input.pulse(settings.expanded) }
}
