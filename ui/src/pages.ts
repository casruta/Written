// The printed pages on screen: a thin line where each one starts, the page
// number below the text, and a view of all pages to swipe through.
import { TextSelection } from '@tiptap/pm/state'
import type { Transaction } from '@tiptap/pm/state'
import { editor, refocus, revealAfterReflow } from './editor.ts'
import { drawPage, pageStarts, sheet } from './paper.ts'
import { byId } from './views.ts'

const marks = byId('marks')
const number = byId('number')
const view = byId<HTMLDialogElement>('pages')
const stage = byId('stage')
const caption = byId('page-label')

// The position in the document where every page after the first begins.
let starts: number[] = []
let timer = 0
let frame = 0
let cost = 0

function measure() {
  clearTimeout(timer)
  if (!editor || editor.isDestroyed) return
  const begin = performance.now()
  starts = pageStarts().map(({ node, offset }) => editor.view.posAtDOM(node, offset))
  cost = performance.now() - begin
  draw()
}

// Typing moves the marks with the text at once. The pages are worked out
// again after a pause, which is longer in a document that takes longer.
export function pagesChanged(change?: Transaction) {
  // A new document can paint before measure runs. Only a transaction
  // can carry the old page positions into the current text.
  starts = change ? starts.map((at) => change.mapping.map(at)) : []
  clearTimeout(timer)
  timer = window.setTimeout(measure, change ? Math.max(150, cost * 4) : 0)
  redrawMarks()
}
export function redrawMarks() {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(draw)
}

function draw() {
  if (!editor || editor.isDestroyed) return
  const text = editor.view.dom
  const box = text.getBoundingClientRect()
  const origin = byId('page').getBoundingClientRect()
  const style = getComputedStyle(text)
  const two = style.columnCount === '2'
  const width = two ? (box.width - parseFloat(style.columnGap)) / 2 : box.width
  marks.replaceChildren(
    ...starts.map((at, i) => {
      const caret = editor.view.coordsAtPos(at, 1)
      const right = two && caret.left > box.left + box.width / 2
      const left = right ? box.right - width : box.left
      const inside = editor.state.doc.resolve(at)
      const middle = (caret.top + caret.bottom) / 2
      const line = parseFloat(getComputedStyle(blockAt(at)).lineHeight) / 2
      let top = middle - line
      // The width of the text before the first word of the new page.
      let indent = caret.left - left
      if (!inside.parentOffset) {
        // Between two paragraphs, use the middle of the space.
        const above = blockAt(at).getBoundingClientRect()
        const before = inside.before() > 0 ? editor.view.coordsAtPos(inside.before() - 1, -1) : null
        const space = before ? above.top - before.bottom : 0
        if (space > 0 && space < 90) top = above.top - space / 2
        indent = 0
      } else if (indent < parseFloat(style.fontSize) || firstOnLine(at, caret.top)) indent = 0
      const mark = document.createElement('div')
      mark.className = 'mark-page' + (two && !right ? ' outer' : '')
      Object.assign(mark.style, {
        left: left - origin.left + 'px',
        top: top - origin.top + 'px',
        width: width + 'px',
        height: indent ? line * 2 + 'px' : '0',
      })
      mark.style.setProperty('--indent', indent + 'px')
      const name = document.createElement('span')
      name.textContent = String(i + 2)
      mark.append(name)
      return mark
    }),
  )
  label()
}
function blockAt(at: number) {
  const { node } = editor.view.domAtPos(at)
  return (node instanceof Element ? node : node.parentElement!).closest('p, h1, h2, h3') ?? editor.view.dom
}
const firstOnLine = (at: number, top: number) =>
  Math.abs(editor.view.coordsAtPos(at - 1, -1).top - top) > 4

const pageAt = (at: number) => starts.filter((start) => start <= at).length + 1
function currentPage() {
  // The page being written, or the one in view after scrolling away from it.
  const area = byId('scroll').getBoundingClientRect()
  const { head } = editor.state.selection
  const caret = editor.view.coordsAtPos(head)
  if (caret.bottom > area.top && caret.top < area.bottom) return pageAt(head)
  const box = editor.view.dom.getBoundingClientRect()
  const spot = { left: box.left + 4, top: Math.min(box.bottom - 4, area.top + area.height / 2) }
  return pageAt(editor.view.posAtCoords(spot)?.pos ?? head)
}
const describe = (page: number) => page + ' of ' + (starts.length + 1)
function label() {
  if (!editor || editor.isDestroyed) return
  const text = describe(currentPage())
  if (number.textContent === text) return
  number.textContent = text
  number.setAttribute('aria-label', 'Page ' + text + '. Show pages')
}

// The view of all pages, in the manner of Apple's Cover Flow: the page in the
// middle faces the reader and the others turn away on either side of it.
let leaves: HTMLElement[] = []
let position = 0
let target = 0
let running = 0
let settle = 0
let filling = 0
// The page a turn of the wheel began on.
let rolling = false
let rolled = 0
const still = matchMedia('(prefers-reduced-motion: reduce)')
const within = (page: number) => Math.max(0, Math.min(leaves.length - 1, page))

export function showPages() {
  if (view.open) return
  measure()
  position = target = currentPage() - 1
  leaves = Array.from({ length: starts.length + 1 }, (_, i) => {
    const leaf = document.createElement('div')
    leaf.className = 'leaf'
    leaf.setAttribute('role', 'img')
    leaf.setAttribute('aria-label', 'Page ' + (i + 1))
    return leaf
  })
  stage.replaceChildren(...leaves)
  // Not modal, so that the window buttons keep working above the pages.
  cover(true)
  view.show()
  stage.focus()
  arrange()
}
export function hidePages() {
  if (!view.open) return
  clearTimeout(settle)
  rolling = false
  cancelAnimationFrame(filling)
  drag = undefined
  leaves = []
  stage.replaceChildren()
  view.close()
  cover(false)
  refocus()
}
function cover(on: boolean) {
  for (const id of ['scroll', 'controls', 'number']) byId(id).inert = on
}

function arrange() {
  if (!view.open) return
  const room = stage.getBoundingClientRect()
  const height = Math.min(room.height * 0.8, (room.width * 0.74 * sheet.height) / sheet.width)
  const scale = height / sheet.height
  const width = sheet.width * scale
  stage.style.setProperty('--scale', String(scale))
  const front = Math.round(position)
  // Only the pages in sight hold a copy of the text. Each copy lays out the
  // whole document, so add one at a time, and in a long document only once
  // the pages have come to rest.
  const resting = !drag && position === target
  if (resting || (cost < 30 && Math.abs(target - position) < 2)) {
    const empty = leaves
      .map((leaf, i) => ({ leaf, i, away: Math.abs(i - position) }))
      .filter(({ leaf, away }) => away < 5 && !leaf.firstChild)
      .sort((a, b) => a.away - b.away)
    if (empty.length) empty[0].leaf.append(drawPage(empty[0].i))
    cancelAnimationFrame(filling)
    if (empty.length > 1) filling = requestAnimationFrame(arrange)
  }
  leaves.forEach((leaf, i) => {
    const away = i - position
    const near = Math.abs(away) < 5
    leaf.hidden = !near
    if (Math.abs(away) > 7 && leaf.firstChild) leaf.replaceChildren()
    if (!near) return
    const turn = Math.max(-1, Math.min(1, away))
    const x = turn * width * 0.62 + (away - turn) * width * 0.3
    leaf.style.transform = `translate(-50%, -50%) translate3d(${x}px, 0, ${-Math.abs(turn) * width * 0.6}px) rotateY(${turn * -58}deg)`
    leaf.style.zIndex = String(100 - Math.round(Math.abs(away) * 10))
    leaf.classList.toggle('front', i === front)
  })
  const text = describe(front + 1)
  if (caption.textContent !== text) caption.textContent = text
}
function glide() {
  if (running) return
  let last = performance.now()
  const step = (now: number) => {
    running = 0
    if (!view.open) return
    const rest = Math.abs(target - position) < 0.002
    position = rest || still.matches ? target : position + (target - position) * (1 - Math.exp((last - now) / 85))
    last = now
    arrange()
    if (position !== target) running = requestAnimationFrame(step)
  }
  running = requestAnimationFrame(step)
}
function turnTo(page: number) {
  clearTimeout(settle)
  rolling = false
  target = within(page)
  glide()
}

// Close the view and continue writing at the start of the chosen page.
function choose(page: number) {
  hidePages()
  if (page === pageAt(editor.state.selection.head) - 1) {
    revealAfterReflow()
    return
  }
  const at = page ? starts[page - 1] : 1
  const { state, view: text } = editor
  text.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(at))))
  const area = byId('scroll')
  const { top } = text.coordsAtPos(editor.state.selection.from)
  area.scrollTop += top - area.getBoundingClientRect().top - area.clientHeight * 0.2
  if (!page) area.scrollTop = 0
}

let drag: { id: number; x: number; from: number; moved: boolean; speed: number; at: number } | undefined
function startDrag(e: PointerEvent, moved = false) {
  drag = { id: e.pointerId, x: e.clientX, from: position, moved, speed: 0, at: e.timeStamp }
  if (moved) stage.setPointerCapture(e.pointerId)
}
const pixels = () => sheet.width * parseFloat(stage.style.getPropertyValue('--scale')) * 0.5

export function setupPages() {
  number.addEventListener('mousedown', (e) => e.preventDefault())
  // A swipe on the number opens the pages and carries on turning them.
  let pressed: PointerEvent | undefined
  number.addEventListener('pointerdown', (e) => (pressed = e))
  number.addEventListener('pointermove', (e) => {
    if (!pressed || !e.buttons || Math.abs(e.clientX - pressed.clientX) < 8) return
    pressed = undefined
    number.click()
    if (view.open) startDrag(e, true)
  })
  for (const name of ['pointerup', 'pointercancel'])
    number.addEventListener(name, () => (pressed = undefined))

  stage.addEventListener('pointerdown', (e) => {
    if (e.button || drag) return
    clearTimeout(settle)
    rolling = false
    target = position
    startDrag(e)
  })
  stage.addEventListener('pointermove', (e) => {
    if (drag?.id !== e.pointerId) return
    // The button was released outside the view.
    if (!e.buttons) {
      drag = undefined
      turnTo(Math.round(position))
      return
    }
    if (!drag.moved) {
      if (Math.abs(e.clientX - drag.x) < 6) return
      drag.moved = true
      stage.setPointerCapture(e.pointerId)
    }
    const next = Math.max(-0.4, Math.min(leaves.length - 0.6, drag.from - (e.clientX - drag.x) / pixels()))
    drag.speed = (next - position) / Math.max(8, e.timeStamp - drag.at)
    drag.at = e.timeStamp
    position = target = next
    arrange()
  })
  const release = (e: PointerEvent) => {
    if (drag?.id !== e.pointerId) return
    const { moved, speed, at } = drag
    drag = undefined
    // A quick swipe carries on for a few pages.
    const carry = e.timeStamp - at < 80 ? Math.max(-4, Math.min(4, speed * 220)) : 0
    if (moved) turnTo(Math.round(position + carry))
    else if (e.type === 'pointerup') {
      const leaf = (e.target as Element).closest<HTMLElement>('.leaf')
      const page = leaf ? leaves.indexOf(leaf) : -1
      if (page < 0) hidePages()
      else if (page === Math.round(position)) choose(page)
      else turnTo(page)
    } else turnTo(Math.round(position))
  }
  stage.addEventListener('pointerup', release)
  stage.addEventListener('pointercancel', release)
  view.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      if (!rolling) rolled = Math.round(target)
      rolling = true
      const amount = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      target = within(target + amount / (e.deltaMode ? 3 : 140))
      glide()
      clearTimeout(settle)
      settle = window.setTimeout(() => {
        // One notch turns a page, however small a step the mouse reports.
        const moved = target - rolled
        const least = Math.abs(moved) > 0.1 ? rolled + Math.sign(moved) : rolled
        turnTo(moved > 0 ? Math.max(least, Math.round(target)) : Math.min(least, Math.round(target)))
      }, 130)
    },
    { passive: false },
  )
  // Moving the window by the empty strip keeps the keys on the pages.
  view.addEventListener('mousedown', (e) => {
    if (!stage.contains(e.target as Node)) e.preventDefault()
  })
  stage.addEventListener('keydown', (e) => {
    const page = Math.round(target)
    const moves: Record<string, number> = {
      ArrowRight: page + 1,
      ArrowDown: page + 1,
      PageDown: page + 1,
      ArrowLeft: page - 1,
      ArrowUp: page - 1,
      PageUp: page - 1,
      Home: 0,
      End: leaves.length - 1,
    }
    if (e.key in moves) turnTo(moves[e.key])
    else if (e.key === 'Enter' || e.key === ' ') choose(page)
    else return
    e.preventDefault()
  })
  byId('close-pages').onclick = hidePages
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !view.open || document.querySelector('dialog:modal')) return
    e.preventDefault()
    hidePages()
  })
  window.addEventListener('resize', () => {
    redrawMarks()
    arrange()
  })
  window.addEventListener('written:reflow', redrawMarks)
  document.fonts.addEventListener('loadingdone', () => pagesChanged())
  let scrolled = 0
  const follow = () => {
    cancelAnimationFrame(scrolled)
    scrolled = requestAnimationFrame(label)
  }
  byId('scroll').addEventListener('scroll', follow)
  document.addEventListener('selectionchange', follow)
}
