import type { JSONContent } from '@tiptap/core'
import type { Node as EditorNode } from '@tiptap/pm/model'

export type Node = JSONContent
export type Columns = 1 | 2
export const columnCount = (doc: Node): Columns => (doc.attrs?.columns === 2 ? 2 : 1)
export const templates = {
  mono: { heading: 'Fira Sans', body: 'Fira Code' },
  essay: { heading: 'Libre Franklin', body: 'IBM Plex Serif' },
  brief: { heading: 'Newsreader', body: 'IBM Plex Sans' },
} as const
// The heading typed with ##. Its typeface is also named in written.css and
// internal/paper/render.go, and its size in written.css and internal/paper.
export const gothicTitle = { font: 'Written Fraktur', size: 2.5 }
export const articleTitle = { font: 'Manufacturing Consent', size: 2.8 }
// The heading fonts of 1.2.18 and earlier. They still show the characters that
// the new ones lack.
const earlier = { mono: 'Fira Code', essay: 'IBM Plex Sans', brief: 'IBM Plex Serif' }
// What each version wrote in its Word files, newest first. Before 1.3.4 only
// explicit titles had a style of their own. 1.2.17 and 1.3.3 used Written
// Fraktur, 1.2.18–1.3.2 used Manufacturing Consent. Until 1.2.19 a title
// below empty lines stayed in the left of two columns.
export type Look = {
  headings: Record<Template, string>
  title: typeof gothicTitle
  belowEmpty: boolean
  automatic?: boolean
}
const current = {
  mono: templates.mono.heading,
  essay: templates.essay.heading,
  brief: templates.brief.heading,
}
export const looks: Look[] = [
  { headings: current, title: gothicTitle, belowEmpty: true, automatic: true },
  { headings: current, title: gothicTitle, belowEmpty: true },
  { headings: current, title: articleTitle, belowEmpty: true },
  { headings: current, title: articleTitle, belowEmpty: false },
  { headings: earlier, title: articleTitle, belowEmpty: false },
  { headings: earlier, title: gothicTitle, belowEmpty: false },
]
export const hasGothicTitle = (n: Node): boolean =>
  Boolean(n.attrs?.gothic || n.content?.some(hasGothicTitle))
export type Template = keyof typeof templates
export function templateKey(value: unknown): Template {
  return value === 'essay' || value === 'brief' ? value : 'mono'
}

// Old snapshots may contain styles the reduced schema no longer accepts.
// Removing only these marks leaves text positions and the cursor unchanged.
export function migrateDraft(doc: Node): boolean {
  let migrated = ![1, 2].includes(doc.attrs?.columns)
  doc.attrs = {
    ...doc.attrs,
    columns: columnCount(doc),
    template: templateKey(doc.attrs?.template),
    dropCap: doc.attrs?.dropCap === true,
  }
  function visit(n: Node) {
    if (n.marks?.some((m) => m.type === 'italic' || m.type === 'underline')) {
      n.marks = n.marks.filter((m) => m.type !== 'italic' && m.type !== 'underline')
      if (!n.marks.length) delete n.marks
      migrated = true
    }
    n.content?.forEach(visit)
  }
  visit(doc)
  // A still-empty, older title placeholder is not part of anyone's text.
  if (
    migrated &&
    doc.content?.length === 2 &&
    doc.content[0].type === 'heading' &&
    doc.content[1].type === 'paragraph' &&
    doc.content.every((n) => !n.content?.length)
  ) {
    doc.content = [{ type: 'paragraph' }]
  }
  return migrated
}

// Enter ends the title. Wrapping a line doesn't. Leave lists, quotes and
// section headings alone. Inspect just the opening blocks in the live editor.
export function articleTitleAt(blocks: readonly (Node | EditorNode)[]): number {
  for (const [i, block] of blocks.entries()) {
    const type = typeof block.type === 'string' ? block.type : block.type?.name
    if (type !== 'paragraph' && type !== 'heading') break
    const text = 'textContent' in block ? block.textContent : wordsInLine(block, false)
    if (text.trim()) return type === 'paragraph' || block.attrs?.level === 1 ? i : -1
  }
  return -1
}

// Give Word and PDF the same heading the editor draws. Never change a draft's
// block types, section ranges, undo history or Markdown to get this layout.
export function forPaper(doc: Node, at = articleTitleAt(doc.content ?? [])): Node {
  if (at < 0 || !doc.content) return doc
  const content = doc.content.slice()
  content[at] = {
    ...content[at],
    type: 'heading',
    attrs: { ...content[at].attrs, level: 1, gothic: true, articleTitle: true },
  }
  return { ...doc, content }
}

// The letters the drop cap can show: every Latin letter its typeface has.
const opening = /^["'“‘«]?[A-Za-zÀ-ÖØ-öø-ĥĨ-ňŌ-ťŨ-ſ](?!\p{Mark})/u
export function openingLetter(block: Node): string {
  const first = block.type === 'paragraph' ? block.content?.[0] : undefined
  return (first?.type === 'text' && opening.exec(first.text ?? '')?.[0]) || ''
}
// The drop cap opens the first text below any headings. There is none when
// that text is a list or quote, or doesn't start with a letter.
export function dropCap(doc: Node): { block: number; text: string } | undefined {
  if (!doc.attrs?.dropCap) return
  const blocks = doc.content ?? []
  const block = blocks.findIndex((n) => n.type !== 'heading' && wordsInLine(n, false).trim())
  const text = block < 0 ? '' : openingLetter(blocks[block])
  return text ? { block, text } : undefined
}
// The title that stands above two columns, as its place in the document, or -1.
// It is on the first line, or it is a Gothic title with only empty lines above
// it, which then stand there too. internal/paper repeats this rule.
export function titleAbove(doc: Node, belowEmpty = true): number {
  if (columnCount(doc) !== 2) return -1
  const blocks = doc.content ?? []
  // An older draft can begin with an empty heading placeholder. Only the
  // new layout looks past it. Older Word files must still match exactly.
  const opening = articleTitleAt(blocks)
  if (blocks[opening]?.attrs?.articleTitle) return opening
  const at = belowEmpty
    ? blocks.findIndex((n) => n.type !== 'paragraph' || wordsInLine(n, false).trim())
    : 0
  const block = blocks[at]
  const title = block?.type === 'heading' && block.attrs?.level === 1
  return title && (at === 0 || block.attrs?.gothic) ? at : -1
}
// Sizes in ems of the body text. The letter reaches from the top of the first
// line's capitals to the third baseline. Letters with a long tail or an accent
// are smaller, so that neither runs into the lines around them, and a tail also
// lifts its letter. written.css and internal/paper use the same numbers.
const tails = 'FSYgjpqyÇÝßçýþÿĄąĘęĝğġĢģĮįĳĵĶĻŅņŖŗŚŜŞşŠŢţŲųŶŷŸ'
const accents = 'ÀÁÂÃÄÅÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝĀĂĆĈĊČĎĒĔĖĚĜĞĠĤĥĨĪĬİĴĹĺľŃŇŌŎŐŔŘŚŜŠŤŨŪŬŮŰŴŶŸŹŻŽ'
export function dropCapShape(text: string) {
  return { tail: tails.includes(text.at(-1)!), tall: accents.includes(text.at(-1)!) }
}
export function dropCapSize(text: string, leading: number) {
  const { tail, tall } = dropCapShape(text)
  const height = 2 * leading + 0.7
  const top = tall ? 0.9 : 0.64
  const size = tail ? (height + 0.5) / (top + 0.22) : height / top
  return { size, raise: height - top * size }
}

export type Draft = { layers?: import('./sections.ts').Layers; doc: Node; dirty: boolean; cursor: number }
export const blank = (dropCap = false): Node => ({
  type: 'doc',
  attrs: { columns: 1, dropCap },
  content: [{ type: 'paragraph' }],
})
export const fresh = (dropCap = false): Draft => ({ doc: blank(dropCap), dirty: false, cursor: 1 })

export function fromPlainText(text: string, dropCap = false): Node {
  return {
    type: 'doc',
    attrs: { columns: 1, dropCap },
    content: text
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) =>
        line
          ? { type: 'paragraph', content: [{ type: 'text', text: line }] }
          : { type: 'paragraph' },
      ),
  }
}

function wordsInLine(node: Node, markdown: boolean): string {
  // Keep an explicit line break literal. Markdown hard-break syntax would
  // add two trailing spaces the author never typed.
  if (node.type === 'hardBreak') return '\n'
  if (node.type !== 'text')
    return (node.content ?? []).map((child) => wordsInLine(child, markdown)).join('')
  const raw = node.text ?? ''
  if (!markdown) return raw
  // Keep literal Markdown, HTML, punctuation and spaces exactly as entered.
  // Only a user-applied mark adds delimiters to the exported text.
  if (!node.marks?.some((m) => m.type === 'bold') || !raw.trim()) return raw
  return raw.replace(/^(\s*)([\s\S]*?)(\s*)$/, '$1**$2**$3')
}

export function serialize(node: Node, markdown = false): string {
  const children = node.content || []
  switch (node.type) {
    case 'doc':
    case 'listItem':
      return children.map((n) => serialize(n, markdown)).join('\n')
    case 'blockquote': {
      const text = children.map((n) => serialize(n, markdown)).join('\n')
      return markdown
        ? text
            .split('\n')
            .map((line) => '> ' + line)
            .join('\n')
        : text
    }
    case 'bulletList':
    case 'orderedList':
      return children
        .map((item, i) => {
          const leader =
            node.type === 'bulletList'
              ? markdown
                ? '- '
                : '• '
              : Number(node.attrs?.start ?? 1) + i + '. '
          return leader + serialize(item, markdown).replace(/\n/g, '\n' + ' '.repeat(leader.length))
        })
        .join('\n')
    case 'heading':
      return (
        // A Gothic title keeps the two signs that its writer typed.
        (markdown ? '#'.repeat(node.attrs?.gothic ? 2 : (node.attrs?.level ?? 2)) + ' ' : '') +
        wordsInLine(node, markdown)
      )
    default:
      return wordsInLine(node, markdown)
  }
}

export function suggestedTitle(doc: Node): string {
  for (const block of doc.content ?? []) {
    const line = wordsInLine(block, false).trim().split('\n')[0]
    if (line) {
      const shortened = Array.from(line).slice(0, 72).join('')
      const name =
        shortened.length < line.length && shortened.includes(' ')
          ? shortened.slice(0, shortened.lastIndexOf(' '))
          : shortened
      return (
        name
          .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
          .replace(/\s+/g, ' ')
          .replace(/[. ]+$/, '')
          .trim() || 'Untitled'
      )
    }
  }
  return 'Untitled'
}
