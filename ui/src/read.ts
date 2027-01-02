import { unzipSync, strFromU8 } from 'fflate'
import {
  dropCap,
  forPaper,
  looks,
  templates,
  type Node,
} from './model.ts'
import { parts, wns, wordLimits, type WordLayout } from './word.ts'

const keep = new Set([
  '[Content_Types].xml',
  '_rels/.rels',
  'word/_rels/document.xml.rels',
  'word/document.xml',
  'word/styles.xml',
  'word/numbering.xml',
])
const invalid = 'This isn’t a readable Word document. Choose an unencrypted .docx file.'
const limit = 'This document is too large or complex for Written.'
const get = (e: Element | undefined, name: string) => e?.getAttributeNS(wns, name) ?? ''
const value = (e: Element | undefined) => get(e, 'val')
const child = (e: Element | undefined, name: string) =>
  e && Array.from(e.children).find((c) => c.localName === name)
const all = (e: Element | Document | undefined, name: string): Element[] =>
  e ? Array.from(e.getElementsByTagNameNS(wns, name)) : []
function xml(source?: string): Document | undefined {
  if (!source) return
  if (/<!doctype|<!entity/i.test(source)) throw Error(invalid)
  const doc = new DOMParser().parseFromString(source, 'application/xml')
  if (doc.querySelector('parsererror')) throw Error(invalid)
  return doc
}

function inline(p: Element, gothic: boolean): Node[] {
  const content: Node[] = []
  for (const r of all(p, 'r')) {
    // Leave out the text of a box anchored here, which has paragraphs of its
    // own, and words that a tracked move has taken elsewhere.
    if (r.closest('p, moveFrom') !== p) continue
    const props = child(r, 'rPr')
    const bold = child(props, 'b') ?? (gothic ? child(props, 'bCs') : undefined)
    const marks =
      bold && !['0', 'false', 'off', 'none'].includes(value(bold)) ? [{ type: 'bold' }] : []
    // Tabs are separate XML elements inside a single run. Rejoin them
    // before checking whether this file can be saved back to its own path.
    let text = ''
    const flush = () => {
      if (text) content.push(marks.length ? { type: 'text', text, marks } : { type: 'text', text })
      text = ''
    }
    for (const node of r.children) {
      if (node.localName === 'br' || node.localName === 'cr') {
        flush()
        content.push({ type: 'hardBreak' })
        continue
      }
      if (node.localName === 'tab') text += '\t'
      else if (node.localName === 'noBreakHyphen') text += '-'
      else if (node.localName === 't') text += node.textContent || ''
    }
    flush()
  }
  return content
}

// Put a drop cap from its own frame back in front of the rest of its paragraph.
function joined(cap: Node[], rest: Node[]): Node[] {
  const last = cap.at(-1),
    next = rest[0]
  if (
    last?.type === 'text' &&
    next?.type === 'text' &&
    JSON.stringify(last.marks) === JSON.stringify(next.marks)
  )
    return [...cap.slice(0, -1), { ...next, text: last.text! + next.text! }, ...rest.slice(1)]
  return [...cap, ...rest]
}

type Numbering = { ordered: boolean; start: number }
function readNumbers(doc?: Document) {
  const templates = new Map<string, Element>()
  for (const el of all(doc, 'abstractNum')) templates.set(get(el, 'abstractNumId'), el)
  const refs = new Map<string, Numbering>()
  for (const el of all(doc, 'num')) {
    const key = get(el, 'numId')
    const spec = templates.get(value(child(el, 'abstractNumId')))
    for (const level of all(spec, 'lvl')) {
      const indent = get(level, 'ilvl')
      const override = all(el, 'lvlOverride').find((o) => get(o, 'ilvl') === indent)
      refs.set(key + '/' + indent, {
        ordered: value(child(level, 'numFmt')) !== 'bullet',
        start: Number(value(child(override, 'startOverride')) || value(child(level, 'start'))) || 1,
      })
    }
  }
  return refs
}

// Import ordinary Word text and basic formatting, never resources, macro parts,
// paths, remote image targets or embedded HTML. Only our exact six-part package
// can be updated in place. Other files are opened as independent copies.
export function decodeWord(input: Uint8Array): { doc: Node; ours: boolean } {
  if (input.length > wordLimits.compressed) throw Error(limit)
  let entries = 0,
    budget = wordLimits.expanded
  const strings: Record<string, string> = Object.create(null)
  try {
    const files = unzipSync(input, {
      filter(file) {
        if (++entries > 4096) throw Error(limit)
        if (!keep.has(file.name)) return false
        budget -= file.originalSize
        if (budget < 0 || !Number.isSafeInteger(budget)) throw Error(limit)
        return true
      },
    })
    for (const [path, bytes] of Object.entries(files)) strings[path] = strFromU8(bytes)
  } catch (err) {
    throw Error(err instanceof Error && err.message === limit ? limit : invalid)
  }
  const main = xml(strings['word/document.xml'])
  const body = all(main, 'body')[0]
  if (!body) throw Error(invalid)
  const refs = readNumbers(xml(strings['word/numbering.xml']))
  const styles = all(xml(strings['word/styles.xml']), 'style')
  const style = (id: string) => styles.find((s) => get(s, 'styleId') === id)
  const articleStyle = style('ArticleTitle')
  const base = value(child(articleStyle, 'basedOn')).toLowerCase()
  const blocks: Node[] = []
  const lists: { id: string; list: Node }[] = []
  // Word stores a text box twice, with a fallback for older programs, and once
  // more where a tracked move took it from.
  const paras = all(body, 'p').filter((p) => !p.closest('Fallback, moveFrom'))
  if (paras.length > wordLimits.paragraphs) throw Error(limit)
  let cap: Node[] = []
  let capText = ''
  for (const [i, p] of paras.entries()) {
    const props = child(p, 'pPr')
    const name = value(child(props, 'pStyle')).toLowerCase()
    const article = name === 'articletitle'
    const style = article && (base === 'title' || base === 'gothictitle') ? base : name
    const number = child(props, 'numPr')
    const id = value(child(number, 'numId'))
    const depth = Math.min(8, Math.max(0, Math.trunc(Number(value(child(number, 'ilvl'))) || 0)))
    const gothic = style === 'gothictitle'
    const level = gothic
      ? 1
      : ({ title: 1, heading1: 2, heading2: 3, heading3: 3 } as Record<string, number>)[style]
    const content = joined(cap, inline(p, gothic || article))
    cap = []
    // A tracked move of a whole paragraph leaves only its empty shell behind.
    if (!content.length && child(child(props, 'rPr'), 'moveFrom')) continue
    const frame = get(child(props, 'framePr'), 'dropCap')
    if ((frame === 'drop' || frame === 'margin') && content.length && i < paras.length - 1) {
      cap = content
      capText ||= content.map((n) => n.text ?? '').join('')
      continue
    }
    const para: Node = level
      ? { type: 'heading', attrs: gothic ? { level, gothic } : { level } }
      : { type: 'paragraph' }
    if (content.length) para.content = content
    const quote = style === 'quote' || style === 'intensequote'
    if (id && id !== '0') {
      const index = Math.min(depth, lists.length)
      lists.length = Math.min(lists.length, index + 1)
      if (lists[index]?.id !== id) {
        const definition = refs.get(id + '/' + depth)
        const list: Node = definition?.ordered
          ? { type: 'orderedList', attrs: { start: definition.start }, content: [] }
          : { type: 'bulletList', content: [] }
        const container = index > 0 ? lists[index - 1].list.content!.at(-1)!.content! : blocks
        if (quote) container.push({ type: 'blockquote', content: [list] })
        else container.push(list)
        lists[index] = { id, list }
      }
      lists[index].list.content!.push({
        type: 'listItem',
        content: [content.length ? { type: 'paragraph', content } : { type: 'paragraph' }],
      })
      continue
    }
    const extra = Math.trunc(Number(get(child(props, 'ind'), 'left')) / 500) - 1
    if (extra >= 0 && extra < lists.length) {
      lists.length = extra + 1
      lists[extra].list
        .content!.at(-1)!
        .content!.push(quote ? { type: 'blockquote', content: [para] } : para)
      continue
    }
    lists.length = 0
    if (quote) {
      const previous = blocks.at(-1)
      if (previous?.type === 'blockquote') previous.content!.push(para)
      else blocks.push({ type: 'blockquote', content: [para] })
    } else blocks.push(para)
  }
  if (!blocks.length) throw Error('This file doesn’t contain editable text.')
  const cols = child(child(body, 'sectPr'), 'cols')
  const columns = Number(get(cols, 'num') || all(cols, 'col').length) === 2 ? 2 : 1
  const face = (id: string) => get(child(child(style(id), 'rPr'), 'rFonts'), 'ascii')
  const bodyFace = face('Normal'),
    titleFace = face('Title')
  const template =
    (['essay', 'brief'] as const).find(
      (key) => 
        templates[key].body === bodyFace &&
        looks.some((look) => look.headings[key] === titleFace),
    ) ?? 'mono'
  const doc: Node = {
    type: 'doc',
    attrs: { columns, template, dropCap: Boolean(capText || style('DropCap')) },
    content: blocks,
  }
  // Before automatic titles, a plain first line could itself carry the cap.
  const layoutDoc = articleStyle ? forPaper(doc) : doc
  if (capText && dropCap(layoutDoc)?.text !== capText) doc.attrs!.dropCap = false
  // Try only formats that could have written this style. Applying the new
  // layout to an old file could add a frame at the paragraph limit.
  // With no title, 1.3.4 writes the same parts as 1.3.3.
  const candidates = looks.filter((look) => Boolean(look.automatic) === Boolean(articleStyle))
  const alignment = value(child(child(style('Normal'), 'pPr'), 'jc'))
  const layouts: WordLayout[] =
    alignment === 'left'
      ? columns === 2
        ? ['left', 'narrow', 'balanced']
        : ['left']
      : [alignment === 'center' ? 'center' : 'legacy']
  const ours =
    entries === keep.size &&
    layouts.some((layout) =>
      candidates.some((look) =>
        Object.entries(parts(doc, layout, look)).every(([name, text]) => strings[name] === text),
      ),
    )
  // Word keeps the style after someone removes the drop cap there.
  if (!ours && !capText) doc.attrs!.dropCap = false
  return { doc, ours }
}

export function decodeText(input: Uint8Array) {
  const encoding =
    input[0] === 255 && input[1] === 254
      ? 'utf-16le'
      : input[0] === 254 && input[1] === 255
        ? 'utf-16be'
        : 'utf-8'
  try {
    const s = new TextDecoder(encoding, { fatal: true }).decode(input)
    if (s.includes('\0')) throw Error()
    return s
  } catch {
    throw Error('Save the text as UTF-8 or UTF-16 before opening it here.')
  }
}
