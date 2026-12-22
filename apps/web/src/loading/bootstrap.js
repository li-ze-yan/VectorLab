// Embedded verbatim in the SSR document. Keep this independent of the application bundle.
;(() => {
  const element = document.getElementById('global-loading')
  const notice = document.getElementById('startup-failure')
  if (!element || !notice || window.vectorLoading) return
  const frame = element.firstElementChild
  const shade = element.lastElementChild
  if (!frame || !shade || frame === shade) return
  const media = window.matchMedia('(prefers-reduced-motion: reduce)')
  const now = () => performance.now()
  const mark = (name) => performance.mark('vector:' + name)
  const delay = 200
  const minimum = 600
  let generation = 1
  let waiting = true
  let phase = 'waiting'
  let elapsed = 0
  let since = null
  let timer
  let effect
  let stop
  let booting = true
  let opacity = 0
  let transition = 0
  let modalStatus
  let announced = false
  let displayAt = delay

  function updateClock() {
    const time = now()
    if (since !== null) elapsed += time - since
    since = phase === 'visible' && !document.hidden && opacity > 0 ? time : null
    if (since !== null && !announced) {
      announced = true
      mark('shown')
    }
  }

  // Keep the backdrop over the entire layout viewport. Only the badge
  // follows the part left visible by pinch zoom or the on-screen keyboard.
  function positionBadge() {
    const viewport = window.visualViewport
    if (viewport) {
      element.style.setProperty('--visible-x', viewport.offsetLeft + 'px')
      element.style.setProperty('--visible-y', viewport.offsetTop + 'px')
      element.style.setProperty('--visible-w', viewport.width + 'px')
      element.style.setProperty('--visible-h', viewport.height + 'px')
    }
    protectFocus()
  }

  // A native modal makes the rest of the document inert, even a popover
  // painted above it. Keep a live region inside the focused dialog.
  function protectFocus() {
    const badge = frame.firstElementChild
    if (element.hidden || !badge) return
    const active = document.activeElement
    const modal = active?.closest('dialog[open]')
    if (modalStatus && modalStatus.parentElement !== modal) {
      modalStatus.remove()
      modalStatus = null
    }
    if (modal && !modalStatus) {
      modalStatus = document.createElement('span')
      modalStatus.dataset.loadingStatus = ''
      modalStatus.className = 'sr-only'
      modalStatus.setAttribute('role', 'status')
      modal.append(modalStatus)
      modalStatus.textContent = badge.textContent
    }
    if (!active || active === document.body) {
      delete frame.dataset.placement
      return
    }
    const focus = active.getBoundingClientRect()
    const box = badge.getBoundingClientRect()
    // Leave room for the 2px focus ring and its 4px offset.
    if (
      box.top < focus.bottom + 6 &&
      box.bottom > focus.top - 6 &&
      box.left < focus.right + 6 &&
      box.right > focus.left - 6
    ) {
      const viewport = frame.getBoundingClientRect()
      frame.dataset.placement =
        focus.top - viewport.top > viewport.bottom - focus.bottom ? 'top' : 'bottom'
    }
  }

  function raise() {
    if (element.hidden || !element.showPopover) return
    if (element.matches(':popover-open')) element.hidePopover()
    element.showPopover()
  }

  const dialogs = new MutationObserver((changes) => {
    if (changes.some((change) => change.target instanceof HTMLDialogElement && change.target.open))
      raise()
    protectFocus()
  })

  function close() {
    if (phase !== 'exiting') return
    phase = 'idle'
    dialogs.disconnect()
    document.removeEventListener('focusin', protectFocus)
    document.removeEventListener('scroll', protectFocus, true)
    window.removeEventListener('resize', positionBadge)
    window.visualViewport?.removeEventListener('resize', positionBadge)
    window.visualViewport?.removeEventListener('scroll', positionBadge)
    modalStatus?.remove()
    modalStatus = null
    delete frame.dataset.placement
    element.hidePopover?.()
    element.hidden = true
    mark('hidden')
  }

  // Keep both the label and its backing opaque, even during a reversal.
  function paint(value) {
    opacity = Math.max(0, Math.min(1, value))
    shade.style.opacity = String(opacity)
    frame.style.visibility = opacity > 0 ? 'visible' : 'hidden'
  }

  function fade(to) {
    const id = ++transition
    stop?.()
    const apply = (value) => {
      if (id !== transition) return
      paint(value)
      if (to && since === null && value > 0) {
        updateClock()
        if (!waiting) settle()
      }
    }
    const done = () => {
      if (id !== transition) return
      apply(to)
      if (!to) close()
    }
    if (!effect || media.matches || opacity === to) done()
    else stop = effect(opacity, to, apply, done)
  }

  function show() {
    if (phase !== 'waiting' || !waiting) return
    const remaining = displayAt - now()
    if (remaining > 0) {
      timer = setTimeout(show, Math.ceil(remaining))
      return
    }
    phase = 'visible'
    announced = false
    paint(opacity)
    element.hidden = false
    raise()
    positionBadge()
    document.addEventListener('focusin', protectFocus)
    document.addEventListener('scroll', protectFocus, true)
    window.addEventListener('resize', positionBadge)
    window.visualViewport?.addEventListener('resize', positionBadge)
    window.visualViewport?.addEventListener('scroll', positionBadge)
    dialogs.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] })
    fade(1)
  }

  function settle() {
    clearTimeout(timer)
    if (phase === 'waiting') {
      phase = 'idle'
      return
    }
    if (phase !== 'visible' || waiting) return
    updateClock()
    if (since === null) return
    if (elapsed < minimum) {
      timer = setTimeout(settle, Math.ceil(minimum - elapsed))
      return
    }
    phase = 'exiting'
    since = null
    fade(0)
  }

  function finish(id) {
    if (id !== generation || !waiting) return
    waiting = false
    mark('complete')
    settle()
  }

  function begin() {
    generation++
    mark('navigation')
    waiting = true
    if (phase === 'waiting') return generation
    clearTimeout(timer)
    if (phase === 'idle') {
      phase = 'waiting'
      elapsed = 0
      displayAt = now() + delay
      timer = setTimeout(show, delay)
    } else if (phase === 'exiting') {
      phase = 'visible'
      fade(1)
    }
    return generation
  }

  const deadline = setTimeout(fail, 12000)
  function release() {
    booting = false
    clearTimeout(deadline)
    window.removeEventListener('error', failureEvent, true)
    window.removeEventListener('unhandledrejection', fail)
  }
  function fail(event) {
    if (!booting) return
    event?.preventDefault()
    release()
    mark('startup-failed')
    // Hydration may have already removed the server-rendered shell.
    if (notice.isConnected === false) {
      const body =
        document.body || document.documentElement.appendChild(document.createElement('body'))
      body.prepend(notice)
      if (!element.hidden && !element.isConnected) {
        body.prepend(element)
        raise()
      }
    }
    notice.hidden = false
    finish(generation)
  }
  function failureEvent(event) {
    if (event.target instanceof HTMLScriptElement || event instanceof ErrorEvent) fail(event)
  }
  window.addEventListener('error', failureEvent, true)
  window.addEventListener('unhandledrejection', fail)
  document.addEventListener('visibilitychange', () => {
    if (phase === 'waiting' && waiting && now() >= displayAt) {
      clearTimeout(timer)
      show()
    }
    updateClock()
    if (!waiting) settle()
  })
  media.addEventListener('change', () => {
    if (!media.matches) return
    if (phase === 'visible') fade(1)
    if (phase === 'exiting') fade(0)
  })
  // A held key can repeat, or a touch can synthesize a click, after the
  // overlay disappears. Only release those inputs on a fresh press.
  const held = new Set()
  let blockedPointer = false
  const block = (event) => {
    let blocked = !element.hidden
    if (event instanceof KeyboardEvent) {
      if (!['Enter', ' '].includes(event.key)) return
      if (event.type === 'keyup') blocked = held.delete(event.key) || blocked
      else {
        if (!event.repeat) held.delete(event.key)
        if (blocked) held.add(event.key)
        blocked = held.has(event.key)
      }
    } else if (event.type === 'pointerdown') {
      blockedPointer = blocked
    } else if (event.type === 'click' && event.detail > 0) {
      blocked = blockedPointer || blocked
      blockedPointer = false
    }
    if (!blocked) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  for (const type of ['click', 'pointerdown', 'keydown', 'keyup', 'submit'])
    window.addEventListener(type, block, true)
  window.vectorLoading = {
    begin,
    finish,
    fail,
    get id() {
      return generation
    },
    takeOver(animate) {
      if (!booting) return
      release()
      mark('hydrated')
      effect = animate
    },
  }
  timer = setTimeout(show, Math.max(0, Math.ceil(displayAt - now())))
})()
