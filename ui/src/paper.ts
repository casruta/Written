// The printed pages, worked out in the browser. A copy of the document is laid
// out with the print rules, in columns the size of the paper's text area. The
// browser breaks columns and printed pages in the same way, so the two agree.
import { forPaper, type Node as Content } from './model.ts'
import { byId } from './views.ts'

// US Letter in CSS pixels, with the margins of the print rules.
export const sheet = { width: 816, height: 1056 }
const top = 144
const height = sheet.height - top - 48
const twoColumns = () => document.documentElement.dataset.columns === '2'
const sides = () => (twoColumns() ? 45 : 144)
const areaWidth = () => sheet.width - 2 * sides()
// From the left of one page's text to the next, with room between them.
const between = 200
const stride = () => areaWidth() + between
const blocks = 'p, h1, h2, h3'

export type Place = { node: Node; offset: number }
// Where a line starts in its paragraph, and the column of the document it is
// in. There are two columns to a page in the two-column layout.
type Line = [start: number, column: number]

let rules: CSSStyleSheet | undefined
function printRules() {
  if (rules) return rules
  const css: string[] = []
  function collect(list: CSSRuleList) {
    for (const rule of Array.from(list)) {
      // Rules for the screen or for one window size have no effect on paper.
      if (rule instanceof CSSMediaRule) {
        if (rule.conditionText === 'print') collect(rule.cssRules)
      } else if (
        rule instanceof CSSStyleRule &&
        /(?:^|,\s*)(?:\*|:root|#editor|\.tiptap)/.test(rule.selectorText)
      )
        css.push(rule.cssText.replaceAll(':root', '.document'))
    }
  }
  for (const source of Array.from(document.styleSheets)) collect(source.cssRules)
  css.push(
    `.document {
      height: ${height}px;
      columns: 1;
      column-gap: ${between}px;
      column-fill: auto;
      font-variant-ligatures: none;
      /* Measure letters as a printer does, not rounded to screen pixels. */
      text-rendering: geometricPrecision;
    }`,
  )
  rules = new CSSStyleSheet()
  rules.replaceSync(css.join('\n'))
  return rules
}

// A closed shadow root keeps the copy apart from the editor's own rules, and
// from anything that looks through the page for the document.
function copyInto(host: HTMLElement) {
  const root = host.attachShadow({ mode: 'closed' })
  root.adoptedStyleSheets = [printRules()]
  const paper = document.createElement('div')
  paper.className = 'document'
  Object.assign(paper.dataset, document.documentElement.dataset)
  paper.style.width = areaWidth() + 'px'
  const copy = byId('editor').cloneNode(true) as HTMLElement
  copy.querySelector('#section-draft')?.remove()
  copy.querySelector('.tiptap')?.removeAttribute('contenteditable')
  // Browsers give the wrong column for a <br> element, but not for a newline,
  // which breaks the line in the same way here.
  for (const br of copy.querySelectorAll('br:not(.ProseMirror-trailingBreak)')) br.replaceWith('\n')
  paper.append(copy)
  root.append(paper)
  return paper
}

// Visit every paragraph and heading in the printed layout, with a function
// that gives the printed box of any part of it.
function measure(visit: (original: Element, block: Element, left: number) => void) {
  const host = document.createElement('div')
  host.className = 'measure'
  document.body.append(host)
  try {
    const paper = copyInto(host)
    const left = paper.getBoundingClientRect().left
    const originals = byId('editor').querySelectorAll(blocks)
    paper.querySelectorAll(blocks).forEach((block, i) => visit(originals[i], block, left))
  } finally {
    host.remove()
  }
}
const pageOf = (box: DOMRect, left: number) => Math.floor((box.left - left + 50) / stride())

// The text and line breaks of a block, counted in the same units as the
// editor's model: one for each UTF-16 unit and one for each line break.
function letters(block: Element) {
  const parts: { node: Node; from: number; size: number }[] = []
  let size = 0
  const walk = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  while (walk.nextNode()) {
    const node = walk.currentNode
    const length = node instanceof Text ? node.length : node.nodeName === 'BR' ? 1 : 0
    if (length) parts.push({ node, from: size, size: length })
    size += length
  }
  const part = (at: number) => {
    let low = 0
    let high = parts.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (parts[middle].from <= at) low = middle
      else high = middle - 1
    }
    return low
  }
  const range = document.createRange()
  const box = (at: number): DOMRect | undefined => {
    const { node, from } = parts[part(at)]
    // A drop cap is taller than its line, so the letters after it stand for both.
    if (!(node instanceof Text) || node.parentElement?.closest('.drop-cap')) return
    range.setStart(node, at - from)
    range.setEnd(node, at - from + 1)
    return range.getClientRects()[0]
  }
  // The first position after the given one where a test holds. The positions
  // that pass it must all come after the ones that don't, or at least within
  // one step, for a test that can fail again further on.
  const next = (after: number, passes: (box: DOMRect) => boolean, step = size) => {
    let low = after + 1
    let high = Math.min(size, after + step)
    while (high < size) {
      const found = box(high)
      if (found && passes(found)) break
      if (found) low = high + 1
      high = Math.min(size, high + step)
    }
    while (low < high) {
      const middle = (low + high) >> 1
      // A character without a box, such as half of a pair, goes with the next.
      let probe = middle
      let found = box(probe)
      while (!found && ++probe < high) found = box(probe)
      if (!found || passes(found)) high = middle
      else low = probe + 1
    }
    return low
  }
  return { parts, part, size, box, next }
}

// Where each page after the first begins, as a place in the editor.
export function pageStarts(): Place[] {
  const starts: Place[] = []
  let page = 0
  measure((original, block, left) => {
    // A block has one box for every column that it runs through.
    const boxes = block.getClientRects()
    if (!boxes.length) return
    for (; page < pageOf(boxes[0], left); page++) starts.push({ node: original, offset: 0 })
    const last = pageOf(boxes[boxes.length - 1], left)
    if (page >= last) return
    const text = letters(block)
    const live = letters(original)
    let at = 0
    for (; page < last; page++) {
      at = text.next(at, (box) => pageOf(box, left) > page)
      if (at >= text.size) at = text.size - 1
      const { node, from } = live.parts[live.part(at)]
      starts.push(
        node instanceof Text
          ? { node, offset: at - from }
          : { node: node.parentNode!, offset: Array.from(node.parentNode!.childNodes).indexOf(node as ChildNode) },
      )
    }
  })
  return starts
}

// Add the printed lines to a document, so that the PDF breaks in the same places.
export function withLines(doc: Content): Content {
  const flows: Line[][] = []
  const two = twoColumns()
  measure((_, block, left) => {
    const lines: Line[] = []
    flows.push(lines)
    const boxes = block.getClientRects()
    if (!boxes.length) return
    const column = (box: DOMRect) => {
      const page = pageOf(box, left)
      if (!two) return page
      return page * 2 + (box.left - left - page * stride() > areaWidth() / 2 ? 1 : 0)
    }
    const text = letters(block)
    let at = 0
    while (at < text.size) {
      const line = text.box(at)
      if (!line) {
        at++
        continue
      }
      lines.push([at, column(line)])
      const { top, height } = line
      const page = pageOf(line, left)
      at = text.next(
        at,
        (box) => pageOf(box, left) !== page || Math.abs(box.top - top) > height / 2,
        // A line further on, in the next column, can be at the same height.
        8,
      )
    }
    // The empty line after a line break at the very end has no text to measure.
    const end = text.parts[text.parts.length - 1]
    if (lines.length && end.node.nodeName === 'BR')
      lines.push([end.from, column(boxes[boxes.length - 1])])
    if (!lines.length) lines.push([0, column(boxes[0])])
    lines[0][0] = 0
  })
  let index = 0
  const visit = (node: Content): Content => {
    if (node.type === 'paragraph' || node.type === 'heading')
      return { ...node, attrs: { ...node.attrs, flow: flows[index++] } }
    return node.content ? { ...node, content: node.content.map(visit) } : node
  }
  return visit(forPaper(doc))
}

// One printed page. The view sets --scale, the size it is shown at.
export function drawPage(index: number): HTMLElement {
  const host = document.createElement('div')
  host.className = 'printed'
  host.style.setProperty('--sides', sides() + 'px')
  const paper = copyInto(host)
  paper.style.transformOrigin = '0 0'
  paper.style.transform = `scale(var(--scale)) translateX(${-index * stride()}px)`
  return host
}
