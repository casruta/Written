import { Fragment, Slice, type Node } from '@tiptap/pm/model'
import { closeHistory, isHistoryTransaction } from '@tiptap/pm/history'
import { AllSelection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'

type Range = { from: number; to: number }
type Version = { text: string; name: string; locked: boolean; slice?: ReturnType<Slice['toJSON']> }
export type Section = Range & {
  title: string
  versions: Version[]
  detached?: boolean
  last: string
}
export type Layers = { sections: Section[] }

export function words(doc: Node, r: Range) {
  return doc.textBetween(r.from, r.to, '\n', '\n')
}

// An open slice preserves the text on either side, even midway through a sentence.
function capture(doc: Node, r: Range) {
  return doc.slice(r.from, r.to).toJSON()
}
export function current(doc: Node, s: Section) {
  if (s.detached) return -1
  const value = JSON.stringify(capture(doc, s))
  return s.versions.findIndex(v => v.locked && JSON.stringify(v.slice) === value)
}

function usable(doc: Node, r: Range) {
  if (!Number.isInteger(r.from) || !Number.isInteger(r.to) || r.from < 1 ||
      r.to >= doc.content.size || r.to <= r.from) return false
  const a = doc.resolve(r.from), b = doc.resolve(r.to)
  if (!a.parent.isTextblock || !b.parent.isTextblock) return false
  if (a.sameParent(b)) return true
  if (a.depth !== 1 || b.depth !== 1) return false
  for (let i = a.index(0); i <= b.index(0); i++)
    if (!doc.child(i).isTextblock) return false
  return true
}

const overlaps = (a: Range, b: Range) => a.from < b.to && a.to > b.from
export function restoreLayers(doc: Node, data?: Layers): Layers {
  const sections: Section[] = []
  if (!Array.isArray(data?.sections)) return { sections }
  for (const s of data.sections) {
    if (!s || typeof s.title !== 'string' || typeof s.last !== 'string' ||
        !Array.isArray(s.versions) || !s.versions.length ||
        !s.versions.every(v => v && typeof v.text === 'string' &&
          typeof v.locked === 'boolean' && typeof v.name === 'string')) continue
    if (!usable(doc, s) || words(doc, s) !== s.last ||
        sections.some(other => !other.detached && overlaps(other, s))) s.detached = true
    sections.push(s)
  }
  return { sections }
}

// Select the body after a heading, stopping at the very next heading.
function headingBody(state: EditorState) {
  const { doc, selection: { from } } = state
  let title = '', start = -1, end = doc.content.size - 1
  doc.forEach((node, pos) => {
    if (node.type.name !== 'heading') return
    if (pos <= from) {
      title = node.textContent
      start = pos + node.nodeSize + 1
    } else end = Math.min(end, pos - 1)
  })
  if (start < 1 || start >= end) throw Error('Place the cursor under a heading with text to rewrite.')
  return { from: start, to: end, title }
}

export function sectionFor(state: EditorState, book: Layers, heading: boolean) {
  const { selection, doc } = state
  // Ctrl+A includes the document boundaries. Use the same text range as a drag.
  const sel = selection instanceof AllSelection
    ? TextSelection.between(selection.$from, selection.$to)
    : selection
  if (!heading && sel.empty) {
    const found = book.sections.find(s => !s.detached && s.from <= sel.from && sel.from <= s.to)
    if (found) return found
  }
  const r = heading || (sel.empty && sel.$from.parent.type.name === 'heading')
    ? headingBody(state)
    : sel.empty ? { from: sel.$from.start(), to: sel.$from.end(), title: '' }
    : { from: sel.from, to: sel.to, title: '' }
  if (!usable(doc, r) || !words(doc, r).trim())
    throw Error('Choose text in a paragraph or a run of ordinary paragraphs.')
  for (const s of book.sections) {
    if (s.detached || !overlaps(r, s)) continue
    if (s.from === r.from && s.to === r.to) return s
    throw Error('This overlaps an existing section. Open Sections to continue that draft.')
  }
  const last = words(doc, r)
  const title = r.title || last.trim().split('\n')[0].slice(0, 60)
  const section: Section = { ...r, title, last, versions: [] }
  book.sections.push(section)
  return section
}

// Ordinary edits belong to Undo. Only take an additional snapshot when the
// writer opens the section again after changing the accepted words by hand.
export function checkpoint(doc: Node, s: Section) {
  const active = current(doc, s)
  if (active >= 0 || s.detached) return active
  return s.versions.push({ text: words(doc, s), slice: capture(doc, s),
    name: s.versions.length ? '' : 'Original', locked: true }) - 1
}

export function replacement(state: EditorState, s: Section, index: number) {
  const { doc, schema } = state
  const v = s.versions[index]
  if (!v || !v.text.trim() || s.detached || !usable(doc, s) || words(doc, s) !== s.last)
    throw Error('The passage has changed. Reopen the section to check it.')
  let slice: Slice
  if (v.locked) slice = Slice.fromJSON(schema, v.slice)
  else {
    const lines = v.text.split('\n')
    const marks = doc.resolve(s.from).marksAcross(doc.resolve(s.to)) ?? []
    const content = (line: string) => line ? schema.text(line, marks) : null
    slice = lines.length === 1
      ? new Slice(Fragment.from(content(lines[0])), 0, 0)
      : new Slice(Fragment.fromArray(lines.map(line =>
          schema.nodes.paragraph.create(null, content(line)))), 1, 1)
  }
  const tr = closeHistory(state.tr).replace(s.from, s.to, slice)
  const range = { from: s.from, to: s.from + slice.size }
  // Reject schema fitting that would remove a neighbouring list or heading.
  if (tr.doc.content.size !== doc.content.size - s.to + range.to ||
      !usable(tr.doc, range) || words(tr.doc, range) !== v.text)
    throw Error('This draft does not fit the formatting here. Copy its text before closing.')
  tr.doc.check()
  return tr.setSelection(TextSelection.create(tr.doc, range.to)).scrollIntoView()
}

// Only reattach a cut passage to an exact, unambiguous insertion. Never
// search the whole document for the first instance of a repeated sentence.
function moved(tr: Transaction, s: Section) {
  const matches: Range[] = []
  if (tr.mapping.maps.length !== 1) return
  tr.mapping.maps[0].forEach((_a, _b, from, to) => {
    if (to <= from) return
    const a = TextSelection.findFrom(tr.doc.resolve(from), 1, true)?.from
    const b = TextSelection.findFrom(tr.doc.resolve(to), -1, true)?.to
    if (a !== undefined && b !== undefined && usable(tr.doc, {from:a,to:b}) &&
        words(tr.doc,{from:a,to:b}) === s.last) matches.push({ from: a, to: b })
  })
  if (matches.length === 1) return matches[0]
}

// Pending moves last for exactly one document change, never across reloads.
const removed = new WeakMap<Layers, { candidates: Section[]; cut: boolean }>()

export function track(book: Layers, tr: Transaction) {
  if (!tr.docChanged || !book.sections.length) return
  const last = removed.get(book)
  const ui = tr.getMeta('uiEvent')
  const pending = { candidates: [] as Section[], cut: ui === 'cut' }
  removed.set(book, pending)
  for (const s of book.sections) {
    if (s.detached) continue
    const a = tr.mapping.mapResult(s.from, 1), b = tr.mapping.mapResult(s.to, -1)
    const r = { from: a.pos, to: b.pos }
    if (a.deletedAcross || b.deletedAcross || !usable(tr.doc, r)) {
      pending.candidates.push(s)
      s.detached = true
      continue
    }
    Object.assign(s, r)
    s.last = words(tr.doc, s)
  }
  if (!last || (!(last.cut && ui === 'paste') && !isHistoryTransaction(tr))) return
  for (const s of last.candidates) {
    const r = moved(tr, s)
    if (r && !book.sections.some(other => other !== s &&
        (other.detached ? other.last === s.last : overlaps(r, other))))
      Object.assign(s, r, { detached: false })
  }
}
