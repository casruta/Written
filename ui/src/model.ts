import type { JSONContent } from '@tiptap/core'

export type Node = JSONContent
export type Columns = 1 | 2
export const columnCount = (doc: Node): Columns => (doc.attrs?.columns === 2 ? 2 : 1)
export const templates = {
  mono: { heading: 'Fira Code', body: 'Fira Code' },
  essay: { heading: 'IBM Plex Sans', body: 'IBM Plex Serif' },
  brief: { heading: 'IBM Plex Serif', body: 'IBM Plex Sans' },
} as const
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

export type Draft = { doc: Node; dirty: boolean; cursor: number }
export const blank = (): Node => ({
  type: 'doc',
  attrs: { columns: 1 },
  content: [{ type: 'paragraph' }],
})
export const fresh = (): Draft => ({ doc: blank(), dirty: false, cursor: 1 })

export function fromPlainText(text: string): Node {
  return {
    type: 'doc',
    attrs: { columns: 1 },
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
        (markdown ? '#'.repeat(node.attrs?.level ?? 2) + ' ' : '') + wordsInLine(node, markdown)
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
