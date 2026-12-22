// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { Button, cn, usePrefersReducedMotion } from '../src/index'

afterEach(cleanup)

it('merges consumer classes and removes conflicting utilities', () => {
  expect(cn('px-1', { 'text-sm': true }, null, ['px-3'])).toBe('text-sm px-3')
})

it.each([
  { disabled: true },
  { 'aria-disabled': true },
  { 'aria-disabled': 'true' as const },
  { busy: true },
])('blocks activation while %o', (disabled) => {
  const execute = vi.fn()
  const request = vi.fn()
  const submit = vi.fn()
  const form = (blocked: boolean) => (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <Button
        type="submit"
        onClick={() => {
          execute()
          request()
        }}
        {...(blocked ? disabled : {})}
      >
        保存
      </Button>
    </form>
  )
  const { rerender } = render(form(true))
  const button = screen.getByRole('button', { name: '保存' })
  expect(button.className).not.toContain('hover:')
  expect(button.className).not.toContain('opacity-')
  button.focus()
  expect(document.activeElement === button).toBe(!('disabled' in disabled))
  fireEvent.click(button)
  fireEvent.touchStart(button)
  fireEvent.touchEnd(button)
  fireEvent.click(button)
  for (const key of ['Enter', ' ']) {
    fireEvent.keyDown(button, { key })
    fireEvent.keyUp(button, { key })
  }
  for (const fn of [execute, request, submit]) expect(fn).not.toHaveBeenCalled()
  rerender(form(false))
  fireEvent.click(button)
  for (const fn of [execute, request, submit]) expect(fn).toHaveBeenCalledOnce()
})

it('SSR defaults to static feedback and mounted consumers track system motion changes', () => {
  const media = Object.assign(new EventTarget(), { matches: false })
  const remove = vi.spyOn(media, 'removeEventListener')
  vi.stubGlobal('matchMedia', () => media)
  try {
    function Preference() {
      return <span>{String(usePrefersReducedMotion())}</span>
    }
    expect(renderToString(<Preference />)).toBe('<span>true</span>')
    const { result, unmount } = renderHook(usePrefersReducedMotion)
    expect(result.current).toBe(false)
    act(() => {
      media.matches = true
      media.dispatchEvent(new Event('change'))
    })
    expect(result.current).toBe(true)
    unmount()
    expect(remove).toHaveBeenCalledWith('change', expect.any(Function))
  } finally {
    vi.unstubAllGlobals()
  }
})
