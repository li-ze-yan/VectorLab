// @vitest-environment jsdom
import { StrictMode } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { fireEvent, screen } from '@testing-library/dom'
import { GridProvider, useGrid } from '../src/graphics/preferences'
import { GridControls } from '../src/modules/grid/controls'
import { gridKey } from '../src/modules/grid/persistence'

function Preference() {
  return <GridControls {...useGrid()} />
}

const canvas = (
  <GridProvider>
    <Preference />
  </GridProvider>
)
const toggle = () => screen.getByRole('button', { name: '网格' })
const legacy = JSON.stringify({ state: { grid: false }, version: 1 })
const visible = JSON.stringify({ version: 2, data: { grid: true }, updatedAt: 20 })

beforeEach(() => {
  localStorage.removeItem(gridKey)
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('服务端和接管首帧保持默认，挂载后只读旧偏好，首屏和外部同步均不移焦', () => {
  localStorage.setItem(gridKey, legacy)
  const get = vi.spyOn(Storage.prototype, 'getItem')
  const remove = vi.spyOn(Storage.prototype, 'removeItem')
  const write = vi.spyOn(Storage.prototype, 'setItem')
  const container = document.createElement('div')
  document.body.append(container)
  container.innerHTML = renderToString(canvas)
  const button = toggle()
  expect(button.getAttribute('aria-pressed')).toBe('true')
  expect(get).not.toHaveBeenCalled()
  button.focus()
  render(canvas, { container, hydrate: true })
  expect(toggle()).toBe(button)
  expect(document.activeElement).toBe(button)
  expect(button.getAttribute('aria-pressed')).toBe('false')
  expect(get).toHaveBeenCalledTimes(1)
  expect(write).not.toHaveBeenCalled()
  expect(remove).not.toHaveBeenCalled()
  expect(localStorage.getItem(gridKey)).toBe(legacy)
  localStorage.removeItem(gridKey)
  act(() => {
    window.dispatchEvent(
      new StorageEvent('storage', { key: gridKey, storageArea: localStorage, newValue: null }),
    )
  })
  expect(document.activeElement).toBe(button)
  expect(button.getAttribute('aria-pressed')).toBe('true')
  expect(remove).toHaveBeenCalledTimes(1)
  expect(write).not.toHaveBeenCalled()
})

it('同一作用域复用监听与动作，独立作用域读取自己的选择结果，严格模式重挂载无残留', () => {
  const add = vi.spyOn(window, 'addEventListener')
  const remove = vi.spyOn(window, 'removeEventListener')
  const reads = vi.spyOn(Storage.prototype, 'getItem')
  const listeners = () =>
    add.mock.calls.filter(([name]) => name === 'storage').length -
    remove.mock.calls.filter(([name]) => name === 'storage').length
  const view = render(
    <StrictMode>
      <GridProvider>
        <Preference />
        <Preference />
      </GridProvider>
      <GridProvider>
        <Preference />
      </GridProvider>
    </StrictMode>,
  )
  expect(listeners()).toBe(2)
  expect(reads).toHaveBeenCalledTimes(2)
  const buttons = screen.getAllByRole('button', { name: '网格' })
  fireEvent.click(buttons[0])
  expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true'])
  view.unmount()
  expect(listeners()).toBe(0)
  expect(localStorage.getItem(gridKey)).not.toBeNull()
})

it('用户在恢复前抢先修改后，旧记录和接管动作都不能覆盖这次编辑', () => {
  function EarlyEdit() {
    const { grid, toggle } = useGrid()
    return (
      <button
        ref={(entry) => {
          if (entry && grid) toggle()
        }}
        aria-pressed={grid}
      >
        网格
      </button>
    )
  }
  localStorage.setItem(gridKey, visible)
  const write = vi.spyOn(Storage.prototype, 'setItem')
  render(
    <GridProvider>
      <EarlyEdit />
    </GridProvider>,
  )
  expect(toggle().getAttribute('aria-pressed')).toBe('false')
  expect(write).toHaveBeenCalledTimes(1)
  expect(JSON.parse(localStorage.getItem(gridKey)!)).toEqual({
    version: 2,
    data: { grid: false },
    updatedAt: expect.any(Number),
  })
})

it('冲突时保留未保存编辑，用户明确载入新值后焦点回到网格，后续切换重新复核', () => {
  render(canvas)
  const button = toggle()
  localStorage.setItem(gridKey, visible)
  const write = vi.spyOn(Storage.prototype, 'setItem')
  const remove = vi.spyOn(Storage.prototype, 'removeItem')
  button.focus()
  fireEvent.click(button)
  expect(button.getAttribute('aria-pressed')).toBe('false')
  expect(document.activeElement).toBe(button)
  expect(screen.getByRole('status').textContent).toContain('尚未保存')
  const reload = screen.getByRole('button', { name: '加载另一窗口的偏好' })
  reload.focus()
  fireEvent.click(reload)
  expect(document.activeElement).toBe(button)
  expect(button.getAttribute('aria-pressed')).toBe('true')
  expect(screen.queryByRole('button', { name: '加载另一窗口的偏好' })).toBeNull()
  expect(write).not.toHaveBeenCalled()
  expect(remove).not.toHaveBeenCalled()
  fireEvent.click(button)
  expect(write).toHaveBeenCalledTimes(1)
  fireEvent.click(button)
  expect(remove).toHaveBeenCalledTimes(1)
  expect(localStorage.getItem(gridKey)).toBeNull()
})
