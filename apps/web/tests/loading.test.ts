import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import source from '../src/loading/bootstrap.js?raw'
import { chunkDeadline, loadChunk } from '../src/loading/chunk'

type Controller = NonNullable<Window['vectorLoading']>
type Animation = Parameters<Controller['takeOver']>[0]
type Run = {
  from: number
  to: number
  apply: (v: number) => void
  finish: () => void
  stop: () => void
}
const tick = (time: number) => vi.advanceTimersByTime(time)

// Run the actual classic script without React. It must survive a blocked application bundle.
function mount({ arrival = 0, hidden = false } = {}) {
  tick(arrival)
  const shade = { style: { opacity: '' } }
  const frame = { style: { visibility: '' }, dataset: {} }
  const overlay = {
    hidden: true,
    style: { opacity: '' },
    firstElementChild: frame,
    lastElementChild: shade,
  }
  const notice = { hidden: true }
  const media = Object.assign(new EventTarget(), { matches: false })
  const document = Object.assign(new EventTarget(), {
    hidden,
    getElementById: (id: string) => (id === 'global-loading' ? overlay : notice),
  })
  const window = Object.assign(new EventTarget(), {
    matchMedia: () => media,
    vectorLoading: undefined as Controller | undefined,
  })
  const marks: string[] = []
  class KeyboardEvent extends Event {
    constructor(
      readonly key: string,
      type: string,
      readonly repeat: boolean,
    ) {
      super(type, { cancelable: true })
    }
  }
  runInNewContext(source, {
    window,
    document,
    KeyboardEvent,
    setTimeout,
    clearTimeout,
    performance: { now: () => performance.now(), mark: (name: string) => marks.push(name) },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
  })
  const control = window.vectorLoading!
  const runs: Run[] = []
  const animate: Animation = (from, to, apply, finish) => {
    const stop = vi.fn()
    runs.push({ from, to, apply, finish, stop })
    return stop
  }
  return {
    overlay,
    shade,
    frame,
    notice,
    control,
    runs,
    marks,
    takeover: () => control.takeOver(animate),
    hidden(value: boolean) {
      document.hidden = value
      document.dispatchEvent(new Event('visibilitychange'))
    },
    reduce() {
      media.matches = true
      media.dispatchEvent(new Event('change'))
    },
    key(value: string, type = 'keydown', repeat = false) {
      return window.dispatchEvent(new KeyboardEvent(value, type, repeat))
    },
    pointer(type: string) {
      return window.dispatchEvent(
        Object.assign(new Event(type, { cancelable: true }), { pointerId: 1, detail: 1 }),
      )
    },
    click() {
      return window.dispatchEvent(new Event('click', { cancelable: true }))
    },
    reject() {
      window.dispatchEvent(new Event('unhandledrejection'))
    },
  }
}
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('首字节等待算入 200 毫秒，接管沿用预渲染节点与计时，只交接一次', () => {
  const app = mount({ arrival: 168 })
  app.takeover()
  app.takeover()
  tick(31)
  expect(app.overlay.hidden).toBe(true)
  tick(1)
  expect(app.overlay.hidden).toBe(false)
  expect(app.marks.filter((name) => name === 'vector:hydrated')).toHaveLength(1)
  expect(app.shade.style.opacity).toBe('0')
  expect(app.frame.style.visibility).toBe('hidden')
  tick(300)
  expect(app.marks).not.toContain('vector:shown')
  app.control.finish(1)
  app.runs[0].apply(0.2)
  expect(app.frame.style.visibility).toBe('visible')
  expect(app.overlay.style.opacity).toBe('')
  expect(app.marks).toContain('vector:shown')
  tick(599)
  expect(app.runs).toHaveLength(1)
  tick(1)
  expect(app.runs[1].to).toBe(0)
  app.runs[1].finish()
  expect(app.overlay.hidden).toBe(true)
})

it('提前完成与提前故障均不补闪，过期回调无效', () => {
  const early = mount()
  tick(199)
  early.control.finish(early.control.id)
  early.takeover()
  tick(1)
  expect(early.overlay.hidden).toBe(true)
  const failed = mount()
  failed.reject()
  tick(20000)
  expect(failed.notice.hidden).toBe(false)
  expect(failed.marks).not.toContain('vector:shown')
  expect(early.notice.hidden).toBe(true)
})

it('后台启动，反复切换后在后台完成，累计 600 毫秒可见才退出', () => {
  const app = mount({ arrival: 350, hidden: true })
  tick(0)
  expect(app.overlay.hidden).toBe(false)
  tick(900)
  expect(app.marks).not.toContain('vector:shown')
  for (const time of [240, 130]) {
    app.hidden(false)
    tick(time)
    app.hidden(true)
    tick(1000)
  }
  app.reject()
  app.takeover()
  tick(1500)
  expect(app.overlay.hidden).toBe(false)
  app.hidden(false)
  tick(229)
  expect(app.overlay.hidden).toBe(false)
  tick(1)
  expect(app.overlay.hidden).toBe(true)
  expect(app.marks.filter((mark) => mark === 'vector:shown')).toHaveLength(1)
  expect(app.marks).not.toContain('vector:hydrated')
})

it('连续导航只接受最新结果，退出途中原地反向，完全退出后重计', () => {
  const app = mount()
  tick(120)
  const next = app.control.begin()
  app.control.finish(1)
  tick(80)
  expect(app.overlay.hidden).toBe(false)
  app.takeover()
  app.control.finish(next)
  tick(600)
  app.runs[0].apply(0.35)
  const last = app.control.begin()
  expect(app.runs[0].stop).toHaveBeenCalledOnce()
  expect(app.runs[1]).toMatchObject({ from: 0.35, to: 1 })
  app.runs[0].finish()
  expect(app.overlay.hidden).toBe(false)
  app.reduce()
  expect(app.runs[1].stop).toHaveBeenCalledOnce()
  expect(app.shade.style.opacity).toBe('1')
  app.control.finish(last)
  expect(app.overlay.hidden).toBe(true)
  app.control.begin()
  tick(199)
  expect(app.overlay.hidden).toBe(true)
  tick(1)
  expect(app.overlay.hidden).toBe(false)
})

it.each(['enter', 'exit'])('减动中止 %s，停止动效并清除迟到更新', (stage) => {
  const app = mount()
  app.takeover()
  tick(200)
  app.runs[0].apply(0.5)
  if (stage === 'exit') {
    app.control.finish(1)
    tick(600)
  }
  const interrupted = app.runs.at(-1)!
  app.reduce()
  expect(interrupted.stop).toHaveBeenCalled()
  interrupted.apply(0.4)
  expect(app.shade.style.opacity).toBe(stage === 'exit' ? '0' : '1')
  expect(app.frame.style.visibility).toBe(stage === 'exit' ? 'hidden' : 'visible')
  expect(app.overlay.hidden).toBe(stage === 'exit')
})

it('遮罩期间只拦截被遮挡的操作，保留中断和焦点移动', () => {
  const app = mount()
  tick(200)
  expect(app.click()).toBe(false)
  for (const key of ['Enter', ' ']) expect(app.key(key)).toBe(false)
  for (const key of ['Escape', 'Tab', 'ArrowLeft']) expect(app.key(key)).toBe(true)
  app.control.finish(1)
  tick(600)
  expect(app.click()).toBe(true)
  expect(app.key('Enter')).toBe(true)
})

it('遮罩期间按下的按键和指针不在退出后补发操作，新一轮输入正常', () => {
  const app = mount()
  tick(200)
  expect(app.key('Enter')).toBe(false)
  expect(app.key(' ')).toBe(false)
  expect(app.pointer('pointerdown')).toBe(false)
  app.control.finish(1)
  tick(600)
  expect(app.key('Enter', 'keydown', true)).toBe(false)
  expect(app.key('Enter', 'keyup')).toBe(false)
  expect(app.key(' ', 'keyup')).toBe(false)
  expect(app.pointer('click')).toBe(false)
  expect(app.key('Enter')).toBe(true)
  expect(app.key(' ')).toBe(true)
  expect(app.pointer('pointerdown')).toBe(true)
  expect(app.pointer('click')).toBe(true)
})

it('启动 12 秒无响应可独立恢复，不循环刷新，不把期限应用于接管后的正常任务', () => {
  const failed = mount()
  tick(11999)
  expect(failed.notice.hidden).toBe(true)
  tick(1)
  failed.takeover()
  failed.reject()
  expect(failed.marks.filter((name) => name === 'vector:startup-failed')).toHaveLength(1)
  expect(failed.notice.hidden).toBe(false)
  expect(failed.overlay.hidden).toBe(true)
  const healthy = mount()
  healthy.takeover()
  tick(18000)
  expect(healthy.notice.hidden).toBe(true)
  expect(healthy.overlay.hidden).toBe(false)
})

it('分包独立超时，取消和迟到结果不覆盖重试', async () => {
  const task = new AbortController()
  let complete!: (v: string) => void
  const stalled = new Promise<string>((resolve) => {
    complete = resolve
  })
  const timeout = loadChunk(() => stalled, task.signal)
  tick(chunkDeadline)
  await expect(timeout).rejects.toThrow('视图加载超时')
  const abandoned = loadChunk(() => stalled, task.signal)
  task.abort()
  await expect(abandoned).rejects.toMatchObject({ name: 'AbortError' })
  const current = loadChunk(async () => 'new', new AbortController().signal)
  complete('old')
  await expect(current).resolves.toBe('new')
  expect(vi.getTimerCount()).toBe(0)
})

it('动态资源版本不匹配可立即报告，不等分包超时', async () => {
  await expect(
    loadChunk(async () => {
      throw new Error('version')
    }, new AbortController().signal),
  ).rejects.toThrow('version')
  expect(vi.getTimerCount()).toBe(0)
})
