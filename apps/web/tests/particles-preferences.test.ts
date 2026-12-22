// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { particlePreferences } from '../src/modules/particles/store'
import { defaults, particleKey, particleStorage } from '../src/modules/particles/persistence'

const grid = JSON.stringify({ version: 1, data: { mode: 'grid', paused: true }, updatedAt: 5 })
const future = JSON.stringify({
  version: 2,
  data: { mode: 'paper', paused: false },
  updatedAt: 4,
  expiresAt: 6,
})

beforeEach(() => {
  localStorage.removeItem(particleKey)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function watch(storage = particleStorage()) {
  const scope = particlePreferences(storage)
  const { result, unmount } = renderHook(scope.usePreference)
  const write = vi.spyOn(Storage.prototype, 'setItem')
  const remove = vi.spyOn(Storage.prototype, 'removeItem')
  let release: () => void
  act(() => {
    release = scope.mount()
  })
  return {
    scope,
    write,
    remove,
    current: () => result.current,
    close() {
      release()
      unmount()
    },
  }
}

it('纸雪、暂停、切回星尘、继续各自只写或删一次，跨文章与重置不重复保存', () => {
  const a = watch()
  act(() => a.scope.reset())
  act(() => a.scope.setMode('paper'))
  act(() => a.scope.setMode('paper'))
  act(() => a.scope.togglePause())
  act(() => a.scope.setMode('stardust'))
  expect(a.write.mock.calls.map(([key, raw]) => [key, JSON.parse(raw)])).toEqual(
    [
      { mode: 'paper', paused: false },
      { mode: 'paper', paused: true },
      { mode: 'stardust', paused: true },
    ].map((data) => [particleKey, { version: 1, data, updatedAt: expect.any(Number) }]),
  )
  a.close()
  const b = watch()
  expect(b.current()).toMatchObject({ mode: 'stardust', paused: true })
  act(() => b.scope.togglePause())
  expect(b.current()).toMatchObject(defaults)
  expect(b.write).toHaveBeenCalledTimes(3)
  expect(b.remove.mock.calls).toEqual([[particleKey]])
  act(() => b.scope.setMode('grid'))
  act(() => b.scope.reset())
  act(() => b.scope.reset())
  expect(b.remove.mock.calls).toEqual([[particleKey], [particleKey]])
  b.close()
})

it.each([
  ['错误', 'stardust', false],
  [JSON.stringify({ version: 0, data: { mode: 'grid', paused: true } }), 'stardust', false],
  [
    JSON.stringify({ version: 1, data: { mode: 'unsupported', paused: true }, updatedAt: 1 }),
    'stardust',
    true,
  ],
  [
    JSON.stringify({ version: 1, data: { mode: 'paper', paused: 1 }, updatedAt: 1 }),
    'paper',
    false,
  ],
] as const)('无效偏好仅重置损坏字段 %s', (raw, mode, paused) => {
  localStorage.setItem(particleKey, raw)
  const app = watch()
  expect(app.current()).toMatchObject({ mode, paused })
  expect(app.current().notice).toBeTruthy()
  expect(app.write).not.toHaveBeenCalled()
  expect(app.remove).not.toHaveBeenCalled()
  app.close()
})

function notify(storageArea: Storage, key: string, newValue: string | null) {
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { storageArea, key, newValue }))
  })
}

it('迟到删除以存储实值为准，拒绝其他键和存储区，恢复前台及历史仅复读', () => {
  const app = watch()
  localStorage.setItem(particleKey, grid)
  notify(sessionStorage, particleKey, grid)
  notify(localStorage, 'vector-lab:canvas:shared:grid', grid)
  expect(app.current()).toMatchObject(defaults)
  notify(localStorage, particleKey, null)
  expect(app.current()).toMatchObject({ mode: 'grid', paused: true })
  localStorage.removeItem(particleKey)
  notify(localStorage, particleKey, grid)
  expect(app.current()).toMatchObject(defaults)
  localStorage.setItem(particleKey, grid)
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(app.current()).toMatchObject({ mode: 'grid', paused: true })
  localStorage.removeItem(particleKey)
  act(() => {
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })
  expect(app.current()).toMatchObject(defaults)
  expect(app.write).toHaveBeenCalledTimes(2)
  expect(app.remove).toHaveBeenCalledTimes(2)
  app.close()
})

it.each([grid, future])('写前复核发现冲突或高版本后保护未保存的修改 %s', (raw) => {
  const app = watch()
  localStorage.setItem(particleKey, raw)
  act(() => app.scope.setMode('paper'))
  notify(localStorage, particleKey, null)
  act(() => {
    window.dispatchEvent(new Event('pageshow'))
  })
  expect(app.current()).toMatchObject({ mode: 'paper', paused: false })
  expect(app.current().notice).toBeTruthy()
  expect(app.write).toHaveBeenCalledTimes(1)
  expect(app.remove).not.toHaveBeenCalled()
  expect(localStorage.getItem(particleKey)).toBe(raw)
  app.close()
})

it('高版本已过期仍受保护，启用与重置不写删', () => {
  localStorage.setItem(particleKey, future)
  const app = watch()
  act(() => app.scope.togglePause())
  act(() => app.scope.reset())
  expect(app.current().notice).toContain('较新版本')
  expect(app.write).not.toHaveBeenCalled()
  expect(app.remove).not.toHaveBeenCalled()
  app.close()
})

it('读取受阻或空间不足时保留未保存值', () => {
  for (const denied of [true, false]) {
    const app = watch(
      particleStorage(() => {
        if (denied) throw new Error()
        return localStorage
      }),
    )
    if (!denied)
      app.write.mockImplementationOnce(() => {
        throw new Error()
      })
    act(() => app.scope.setMode('paper'))
    notify(localStorage, particleKey, null)
    expect(app.current().mode).toBe('paper')
    expect(app.current().notice).toBeTruthy()
    expect(localStorage.getItem(particleKey)).toBeNull()
    app.close()
  }
})
