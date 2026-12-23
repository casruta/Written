// The installed web version for iPhone and other touch screens. The Windows
// app never reaches this code.
import { byId, toast } from './views.ts'
import { touch } from './host.ts'

// iOS draws the keyboard over the page without resizing it. Track the part
// that stays visible, so the line being written never sits under the keys.
function followKeyboard() {
  const view = window.visualViewport
  if (!view) return
  let height = 0
  const fit = () => {
    // Pinching to zoom also changes the size, but not the space to write in.
    if (view.scale > 1.01) return
    if (window.scrollY) window.scrollTo(0, 0)
    const next = Math.round(view.height)
    if (next === height) return
    height = next
    document.documentElement.style.setProperty('--visible', height + 'px')
    window.dispatchEvent(new Event('written:reflow'))
  }
  view.addEventListener('resize', fit)
  view.addEventListener('scroll', fit)
  fit()
}

function keepOffline() {
  if (!('serviceWorker' in navigator) || !document.querySelector('link[rel="manifest"]')) return
  navigator.serviceWorker
    .register('sw.js')
    .then((registration) => {
      // iOS keeps the app suspended for days, so look again when it returns.
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) void registration.update().catch(() => {})
      })
    })
    .catch(() => {})
  // Ask the browser not to clear the draft when the device is short of space.
  void navigator.storage?.persist?.().catch(() => {})
}

function installHint() {
  const iPhone = /iPhone|iPad/.test(navigator.userAgent)
  if (!iPhone || matchMedia('(display-mode: standalone)').matches) return
  // Safari and the installed app keep separate drafts. Say so before writing.
  toast('To install Written, tap Share, then Add to Home Screen. Write in the installed app.', 12000)
}

export function setupPhone() {
  keepOffline()
  if (!touch) return
  document.documentElement.classList.add('touch')
  // Formatting is the most used group while the keyboard is open.
  byId('files').before(byId('history'), byId('styles'))
  byId('history').hidden = false
  followKeyboard()
  installHint()
}
