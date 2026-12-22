import { runtime } from './host.ts'

export const byId = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T
export const buttons = (selector: string) => document.querySelectorAll<HTMLButtonElement>(selector)
export function pressed(button: HTMLElement, on: boolean) {
  if (button.getAttribute('aria-pressed') !== String(on))
    button.setAttribute('aria-pressed', String(on))
}
let toastTimer = 0
export function toast(text: string, ms = 3100) {
  const box = byId('toast')
  box.textContent = text
  box.hidden = false
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => (box.hidden = true), ms)
}
export function ask(
  title: string,
  description: string,
  yes = 'OK',
  discard = false,
  cancel = false,
): Promise<string> {
  const panel = byId<HTMLDialogElement>('confirm')
  byId('heading').textContent = title
  byId('description').textContent = description
  byId('accept').textContent = yes
  byId('discard').hidden = !discard
  byId('cancel').hidden = !cancel
  panel.returnValue = 'cancel'
  return new Promise((resolve) => {
    // The native close event runs in a later task. Complete on the action so
    // an immediate keyboard shortcut can reach the editor after a dialog.
    const controller = new AbortController()
    const finish = (event: Event) => {
      event.preventDefault()
      const button = (event as SubmitEvent).submitter as HTMLButtonElement | null
      const value = button?.value ?? 'cancel'
      controller.abort()
      panel.close(value)
      resolve(value)
    }
    panel.addEventListener('submit', finish, { signal: controller.signal })
    panel.addEventListener('cancel', finish, { signal: controller.signal })
    panel.showModal()
  })
}
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

const appearanceStorage = 'written.appearance.v1'
type Mode = 'light' | 'dark' | 'auto'
const prefs: { mode: Mode; zoom: number } = { mode: 'dark', zoom: 100 }
const system = matchMedia('(prefers-color-scheme: dark)')
function apply() {
  const root = document.documentElement
  root.dataset.mode = prefs.mode === 'auto' ? (system.matches ? 'dark' : 'light') : prefs.mode
  root.style.setProperty('--size', (16 * prefs.zoom) / 100 + 'px')
  buttons('[data-theme]').forEach((b) => pressed(b, b.dataset.theme === prefs.mode))
  try {
    localStorage.setItem(appearanceStorage, JSON.stringify(prefs))
  } catch {}
  window.dispatchEvent(new Event('written:reflow'))
}

// Magnification is local to this display. It never modifies text or the file.
export function zoom(delta: number) {
  prefs.zoom = delta === 0 ? 100 : Math.min(180, Math.max(80, prefs.zoom + 10 * delta))
  apply()
  toast(prefs.zoom + '%', 950)
}
export function initAppearance(refocus: () => void) {
  try {
    const p = JSON.parse(localStorage.getItem(appearanceStorage) ?? '{}')
    if (Number.isInteger(p.zoom) && p.zoom >= 80 && p.zoom <= 180) prefs.zoom = p.zoom
    if (p.mode === 'light' || p.mode === 'dark' || p.mode === 'auto') prefs.mode = p.mode
  } catch {}
  buttons('[data-theme]').forEach((b) => {
    b.onclick = () => {
      prefs.mode = b.dataset.theme as Mode
      apply()
      closeMenu()
      refocus()
    }
  })
  system.addEventListener('change', apply)
  apply()
}

let openButton: HTMLButtonElement | undefined
export function closeMenu() {
  if (!openButton) return false
  openButton.setAttribute('aria-expanded', 'false')
  byId(openButton.dataset.menu!).hidden = true
  openButton = undefined
  return true
}
export function menus(refocus: () => void) {
  for (const btn of buttons('[data-menu]')) {
    const id = btn.dataset.menu!
    btn.setAttribute('aria-controls', id)
    btn.onclick = (event) => {
      showControls()
      const wasOpen = btn === openButton
      closeMenu()
      if (wasOpen) {
        refocus()
        return
      }
      openButton = btn
      btn.setAttribute('aria-expanded', 'true')
      const menu = byId(id)
      menu.hidden = false
      const box = btn.getBoundingClientRect()
      const left = id === 'files' ? box.left : box.right - menu.offsetWidth
      menu.style.left = Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, left)) + 'px'
      if (!event.detail) menu.querySelector('button')?.focus()
    }
  }
  document.addEventListener('pointerdown', (event) => {
    if (!(event.target as Element).closest('[data-menu],.popover')) closeMenu()
  })
  window.addEventListener('resize', closeMenu)
  document.addEventListener(
    'keydown',
    (e) => {
      if (!openButton) return
      const menu = byId(openButton.dataset.menu!)
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        closeMenu()
        refocus()
      } else if (['ArrowDown', 'ArrowUp', 'Tab'].includes(e.key)) {
        e.preventDefault()
        const items = Array.from(
          menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled):not([hidden])'),
        )
        const current = items.indexOf(document.activeElement as HTMLButtonElement)
        const dir = e.key === 'ArrowUp' || e.shiftKey ? -1 : 1
        items[((current < 0 && dir < 0 ? 0 : current) + dir + items.length) % items.length].focus()
      }
    },
    true,
  )
}

// The controls float above the canvas. Revealing them never reflows a line.
let hideTimer = 0
export function hideControls() {
  clearTimeout(hideTimer)
  hideTimer = 0
  if (openButton || byId('bar').matches(':focus-within') || byId('save').dataset.state === 'error')
    return
  document.body.classList.add('writing')
}
export function showControls() {
  clearTimeout(hideTimer)
  hideTimer = 0
  document.body.classList.remove('writing')
}

export function dismissIntro() {
  document.getElementById('intro')?.remove()
}

function introduction() {
  const intro = byId('intro')
  const events = new AbortController()
  function finish() {
    events.abort()
    dismissIntro()
  }
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    finish()
    return
  }
  // The animation never gates startup. The same event also reaches the editor.
  for (const name of ['keydown', 'pointerdown', 'wheel', 'beforeinput']) {
    window.addEventListener(name, finish, { capture: true, passive: true, signal: events.signal })
  }
  intro.addEventListener('animationend', (e) => {
    if (e.target === intro) finish()
  })
  window.setTimeout(finish, 3000)
}

export function setupWindow() {
  introduction()
  if (runtime) {
    document.body.classList.add('desktop')
    byId('caption').hidden = false
    const maximised = async () => {
      const full = await runtime!.WindowIsMaximised()
      const label = full ? 'Restore' : 'Maximize'
      byId('max').title = label
      byId('max').setAttribute('aria-label', label)
      byId('max').classList.toggle('full', full)
    }
    window.addEventListener('resize', maximised)
    void maximised()
  }
  byId('bar').addEventListener('focusin', showControls)
  const reveal = (e: PointerEvent) => {
    if (e.clientY <= byId('bar').offsetHeight && !e.buttons) {
      showControls()
    } else if (!hideTimer && !document.body.classList.contains('writing') && !openButton) {
      hideTimer = window.setTimeout(() => {
        hideTimer = 0
        if (document.querySelector('.tiptap')?.textContent) hideControls()
      }, 1450)
    }
  }
  document.addEventListener('pointermove', reveal, { passive: true })
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (e.clientY <= byId('bar').offsetHeight) showControls()
    },
    { passive: true },
  )
}
