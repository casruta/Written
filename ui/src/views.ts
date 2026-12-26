import { host, runtime } from './host.ts'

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
const prefs: { mode: Mode; zoom: number; dropCap: boolean } = {
  mode: 'dark',
  zoom: 100,
  dropCap: false,
}
const system = matchMedia('(prefers-color-scheme: dark)')
function apply() {
  const root = document.documentElement
  root.dataset.mode = prefs.mode === 'auto' ? (system.matches ? 'dark' : 'light') : prefs.mode
  // Phones color the area around the clock to match the page.
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', root.dataset.mode === 'dark' ? '#161616' : '#ffffff')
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
// The last choice also applies to new documents and to files from other apps,
// which have no setting of their own.
export const prefersDropCap = () => prefs.dropCap
export function rememberDropCap(on: boolean) {
  prefs.dropCap = on
  apply()
}
export function initAppearance(refocus: () => void) {
  try {
    const p = JSON.parse(localStorage.getItem(appearanceStorage) ?? '{}')
    if (Number.isInteger(p.zoom) && p.zoom >= 80 && p.zoom <= 180) prefs.zoom = p.zoom
    if (p.mode === 'light' || p.mode === 'dark' || p.mode === 'auto') prefs.mode = p.mode
    prefs.dropCap = p.dropCap === true
  } catch {}
  buttons('[data-theme]').forEach((b) => {
    b.onclick = () => {
      prefs.mode = b.dataset.theme as Mode
      apply()
      refocus()
    }
  })
  system.addEventListener('change', apply)
  apply()
}

const toggle = byId<HTMLButtonElement>('menu-button')
const panel = byId('menu')
const controls = byId('controls')
// Set once a pointer has chosen something, when the next key is for the text.
let chosen = false
// What places the menu and its button. Keep window units out of --menu-lowest:
// Chromium can bring back its value from an earlier window size.
const held = ['--measure', '--menu-lowest', '--panel']

export const menuOpen = () => toggle.getAttribute('aria-expanded') === 'true'

function openMenu() {
  // A template or column choice can change the margin that the menu is centered
  // in. Hold its place while it is open, so nothing slides under the pointer.
  const style = getComputedStyle(document.documentElement)
  for (const name of held) controls.style.setProperty(name, style.getPropertyValue(name))
  toggle.setAttribute('aria-expanded', 'true')
  panel.hidden = false
  panel.inert = false
  panel.scrollTop = 0
  chosen = false
  // Lay out the closed state first, so there is something to unroll from.
  void panel.offsetHeight
  panel.classList.add('open')
}

export function closeMenu() {
  if (!menuOpen()) return
  toggle.setAttribute('aria-expanded', 'false')
  // The page takes clicks and keys at once, while the menu is still rolling up.
  panel.inert = true
  panel.classList.remove('open')
  const closing = panel.getAnimations({ subtree: true }).map((a) => a.finished)
  if (!closing.length) putAway()
  // Printing or opening the menu again cancels the animation.
  else void Promise.allSettled(closing).then(() => menuOpen() || putAway())
}

function putAway() {
  panel.hidden = true
  const { offsetLeft, offsetTop } = toggle
  for (const name of held) controls.style.removeProperty(name)
  const x = offsetLeft - toggle.offsetLeft
  const y = offsetTop - toggle.offsetTop
  if ((x || y) && !matchMedia('(prefers-reduced-motion: reduce)').matches)
    toggle.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }], {
      duration: 260,
      easing: 'ease-in-out',
    })
}

export function setupMenu(refocus: () => void) {
  // Leave the document selection intact for pointer-driven formatting, even
  // when a click lands between two buttons. The panel itself has a scrollbar.
  controls.addEventListener('mousedown', (event) => {
    if (event.target === panel) return
    event.preventDefault()
    if (!menuOpen()) return
    // A menu opened with F10 has the focus on an item. Give it back to the text.
    const item = document.activeElement as HTMLElement
    if (panel.contains(item)) item.blur()
    refocus()
  })
  panel.addEventListener('click', (event) => {
    if (event.detail && (event.target as Element).closest('button')) chosen = true
  })
  toggle.onclick = (event) => {
    if (menuOpen()) {
      closeMenu()
      refocus()
      return
    }
    openMenu()
    if (!event.detail) panel.querySelector('button')?.focus({ preventScroll: true })
  }
  document.addEventListener('pointerdown', (event) => {
    if (!controls.contains(event.target as Node)) closeMenu()
  })
  document.addEventListener(
    'keydown',
    (event) => {
      if (!menuOpen() || event.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        closeMenu()
        refocus()
      } else if (['ArrowDown', 'ArrowUp', 'Tab'].includes(event.key)) {
        if (chosen && !panel.contains(document.activeElement)) {
          closeMenu()
          return
        }
        event.preventDefault()
        event.stopImmediatePropagation()
        const items = Array.from(buttons('#menu button:enabled')).filter((b) => b.offsetHeight)
        const current = items.indexOf(document.activeElement as HTMLButtonElement)
        const dir = event.key === 'ArrowUp' || event.shiftKey ? -1 : 1
        const index = current < 0 && dir < 0 ? 0 : current
        items[(index + dir + items.length) % items.length].focus()
      } else if (
        event.key.length === 1 &&
        event.key !== ' ' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        // Typing on a menu item goes to the text. Space presses the item.
        closeMenu()
        refocus()
      }
    },
    true,
  )
}

export function setupWindow() {
  if (runtime) {
    document.body.classList.add('desktop')
    const caption = byId('caption')
    const edges = byId('edges')
    const max = byId('max')
    caption.hidden = false
    byId('update').hidden = false
    // Keep the document selection when a window button is clicked.
    caption.addEventListener('mousedown', (event) => event.preventDefault())
    // Wails has thin borders of its own, whose cursor the page covers and
    // which stay active over the Close button of a maximized window.
    if (window.wails) window.wails.flags.borderThickness = -Infinity
    edges.addEventListener('mousedown', (event) => {
      const edge = (event.target as HTMLElement).dataset.edge
      if (event.button !== 0 || !edge) return
      event.preventDefault()
      window.WailsInvoke?.('resize:' + edge + '-resize')
    })
    const maximised = async () => {
      const full = await runtime!.WindowIsMaximised()
      caption.classList.toggle('full', full)
      max.title = full ? 'Restore' : 'Maximize'
      max.setAttribute('aria-label', max.title)
      edges.hidden = full
    }
    window.addEventListener('resize', maximised)
    let resized = 0
    window.addEventListener('resize', () => {
      clearTimeout(resized)
      resized = window.setTimeout(() => void host.RememberWindow().catch(() => {}), 500)
    })
    void maximised()
  }
}
