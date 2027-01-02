// Only render the editor subtree. No desktop, camera, system clipboard or
// other application window is read, even when it overlaps Written.
import { byId } from './views.ts'
type Rect = { x: number; y: number; width: number; height: number }

function outputSize(box: Rect) {
  const factor = Math.min(
    2,
    8192 / Math.max(box.width, box.height),
    Math.sqrt(16_777_216 / (box.width * box.height)),
  )
  return {
    width: Math.max(1, Math.floor(box.width * factor)),
    height: Math.max(1, Math.floor(box.height * factor)),
  }
}

let cancel: (() => void) | undefined
export function cancelCapture() {
  cancel?.()
}

function selectRegion(): Promise<Rect | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div')
    overlay.id = 'grab'
    overlay.tabIndex = -1
    overlay.setAttribute('role', 'dialog')
    const frame = document.createElement('div')
    frame.hidden = true
    const hint = document.createElement('span')
    const instructions = 'Drag to capture  ·  Enter for window  ·  Esc to cancel'
    hint.textContent = instructions
    overlay.setAttribute('aria-label', instructions)
    overlay.append(frame, hint)
    const controller = new AbortController()
    const signal = controller.signal
    function finish(box: Rect | null) {
      if (signal.aborted) return
      controller.abort()
      cancel = undefined
      overlay.remove()
      document.body.classList.remove('capturing')
      resolve(box)
    }
    const stop = () => finish(null)
    cancel = stop
    document.body.classList.add('capturing')
    document.body.append(overlay)
    overlay.focus({ preventScroll: true })
    window.addEventListener('resize', stop, { signal })
    window.addEventListener('blur', stop, { signal })
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.altKey && e.key === 'F4') return
        e.preventDefault()
        e.stopImmediatePropagation()
        if (e.key === 'Escape') stop()
        if (e.key === 'Enter') finish({ x: 0, y: 0, width: innerWidth, height: innerHeight })
      },
      { capture: true, signal },
    )
    overlay.oncontextmenu = (e) => {
      e.preventDefault()
      stop()
    }
    overlay.onpointercancel = stop
    let anchor: { x: number; y: number; id: number } | undefined
    const point = (e: PointerEvent) => ({
      x: Math.max(0, Math.min(innerWidth, Math.round(e.clientX))),
      y: Math.max(0, Math.min(innerHeight, Math.round(e.clientY))),
      id: e.pointerId,
    })
    function region(e: PointerEvent) {
      const p = point(e)
      if (anchor?.id !== p.id) return
      return {
        x: Math.min(p.x, anchor.x),
        y: Math.min(p.y, anchor.y),
        width: Math.abs(p.x - anchor.x),
        height: Math.abs(p.y - anchor.y),
      }
    }
    overlay.onpointerdown = (e) => {
      if (e.button !== 0 || anchor) return
      overlay.setPointerCapture(e.pointerId)
      anchor = point(e)
    }
    overlay.onpointermove = (e) => {
      const r = region(e)
      if (!r) return
      Object.assign(frame.style, {
        left: r.x + 'px',
        top: r.y + 'px',
        width: r.width + 'px',
        height: r.height + 'px',
      })
      frame.hidden = !r.width || !r.height
      const pixels = outputSize(r)
      hint.textContent = frame.hidden ? instructions : pixels.width + ' × ' + pixels.height
      const nearTop = !frame.hidden && r.y < 46
      const nearBottom = r.y + r.height > innerHeight - 46
      hint.classList.toggle('bottom', nearTop && !nearBottom)
      // Keep dimensions visible even for a full-height portrait crop.
      hint.classList.toggle('side', nearTop && nearBottom)
    }
    overlay.onpointerup = (e) => {
      const r = region(e)
      if (!r) return
      if (r.width >= 4 && r.height >= 4) finish(r)
      else {
        frame.hidden = true
        hint.textContent = instructions
        hint.classList.remove('bottom', 'side')
        anchor = undefined
      }
    }
  })
}

// Retain the actual column width, screen position and scroll offset. The
// vector viewport crops at the requested bounds before allocating a bitmap.
async function renderRegion(box: Rect) {
  await document.fonts.ready
  const root = document.documentElement
  const editor = byId('editor')
  const bounds = editor.getBoundingClientRect()
  const visible = byId('scroll').getBoundingClientRect()
  const surface = document.createElement('div')
  surface.className = 'surface'
  Object.assign(surface.dataset, root.dataset)
  Object.assign(surface.style, {
    position: 'relative',
    overflow: 'hidden',
    width: innerWidth + 'px',
    height: innerHeight + 'px',
    color: 'var(--ink)',
    backgroundColor: 'var(--paper)',
    fontVariantLigatures: 'none',
  })
  surface.style.setProperty('--size', getComputedStyle(root).getPropertyValue('--size'))
  const styles = document.createElement('style')
  const css: string[] = []
  const look = getComputedStyle(root)
  const typefaces = look.getPropertyValue('--body') + look.getPropertyValue('--heading')
  for (const sheet of Array.from(document.styleSheets)) {
    for (const rule of Array.from(sheet.cssRules)) {
      if (rule instanceof CSSFontFaceRule) {
        const family = rule.style.fontFamily
        const used = family.includes('Manufacturing')
          ? editor.querySelector('.article-title, .drop-cap')
          : family.includes('Fraktur')
            ? editor.querySelector('.gothic:not(.article-title)')
            : typefaces.includes(family.replace(/["']/g, ''))
        if (used) css.push(rule.cssText)
      } else if (
        rule instanceof CSSStyleRule &&
        /^(?:\*|:root|#editor|\.tiptap)/.test(rule.selectorText)
      ) {
        css.push(rule.cssText.replaceAll(':root', '.surface'))
      }
    }
  }
  styles.textContent = css.join('\n')
  const copy = editor.cloneNode(true) as HTMLElement
  Object.assign(copy.style, {
    position: 'absolute',
    left: bounds.left + 'px',
    top: bounds.top + 'px',
    width: bounds.width + 'px',
    clipPath:
      'inset(' +
      Math.max(0, visible.top - bounds.top) +
      'px 0 ' +
      Math.max(0, bounds.bottom - visible.bottom) +
      'px)',
  })
  const original = getComputedStyle(editor.querySelector('.tiptap')!)
  const content = copy.querySelector<HTMLElement>('.tiptap')!
  content.removeAttribute('contenteditable')
  if (editor.hasAttribute('data-column-flow')) content.style.height = original.height
  for (const prop of ['column-height', 'column-wrap', 'column-fill', 'row-gap', 'column-gap']) {
    const value = original.getPropertyValue(prop)
    if (value) content.style.setProperty(prop, value)
  }
  surface.append(styles, copy)
  const xml = new XMLSerializer().serializeToString(surface)
  const pixels = outputSize(box)
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    pixels.width +
    '" height="' +
    pixels.height +
    '" viewBox="' +
    [box.x, box.y, box.width, box.height].join(' ') +
    '" preserveAspectRatio="none">' +
    '<foreignObject width="' +
    innerWidth +
    '" height="' +
    innerHeight +
    '">' +
    xml +
    '</foreignObject></svg>'
  const img = new Image()
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = pixels.width
  canvas.height = pixels.height
  const pen = canvas.getContext('2d', { alpha: false })
  if (!pen) throw Error('Couldn’t prepare the picture. Try a smaller area.')
  pen.drawImage(img, 0, 0)
  const png = canvas.toDataURL('image/png')
  if (!png.startsWith('data:image/png;base64,')) throw Error('The selected area is too large.')
  return png.slice(png.indexOf(',') + 1)
}

export async function captureDocument() {
  const rect = await selectRegion()
  if (!rect) return null
  try {
    return await renderRegion(rect)
  } catch {
    throw Error(
      'Couldn’t capture this area. Try a smaller selection or check for unsupported control characters.',
    )
  }
}
