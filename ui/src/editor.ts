import { Editor, Extension } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Slice, Fragment } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { closeHistory } from '@tiptap/pm/history'
import { type Columns, type Draft, type Node, type Template, templateKey } from './model.ts'
import { touch } from './host.ts'
import { byId, buttons, closeMenu, pressed } from './views.ts'

// Make columns part of the document so that undo, autosave and recovery all
// use the same value. Changing it never splits text into separate editors.
const Layout = Extension.create({
  name: 'writtenLayout',
  addGlobalAttributes() {
    return [
      {
        types: ['doc'],
        attributes: {
          columns: { default: 1, rendered: false },
          template: { default: 'mono', rendered: false },
        },
      },
    ]
  },
})
function setLayout(key: 'columns' | 'template', value: Columns | Template) {
  const { state, view } = editor
  if (state.doc.attrs[key] !== value) {
    view.dispatch(closeHistory(state.tr.setDocAttribute(key, value)))
  }
  refocus()
  revealAfterReflow()
}
export const setColumns = (columns: Columns) => setLayout('columns', columns)
export const setTemplate = (value: string) => setLayout('template', templateKey(value))
const styleActions = ['paragraph', 'title', 'heading', 'subheading']
export let editor: Editor
let statTimer = 0
let scrolling = 0

export function centreCaret() {
  cancelAnimationFrame(scrolling)
  scrolling = requestAnimationFrame(() => {
    if (
      editor.isDestroyed ||
      !editor.isFocused ||
      !editor.state.selection.empty ||
      editor.view.composing
    )
      return
    const box = editor.view.coordsAtPos(editor.state.selection.from)
    const rect = byId('scroll').getBoundingClientRect()
    const y = box.top - rect.top
    // Continuing into the next column can move the caret a full screen up.
    const wrapped =
      document.documentElement.classList.contains('long-paper') &&
      getComputedStyle(editor.view.dom).columnCount === '2'
    if (y > rect.height * 0.59 || (wrapped && y < rect.height * 0.4))
      byId('scroll').scrollTop += y - rect.height * 0.53
    else if (y < rect.height * 0.17) byId('scroll').scrollTop += y - rect.height * 0.28
  })
}
// Reflow can move the insertion point by several screens when a long article
// is snapped into a narrow window or the author changes type size.
let layoutFrame = 0
export function revealAfterReflow() {
  cancelAnimationFrame(layoutFrame)
  layoutFrame = requestAnimationFrame(() => {
    if (!editor || editor.isDestroyed || editor.view.composing) return
    const area = byId('scroll')
    const rect = area.getBoundingClientRect()
    if (rect.height < 1) return
    const bounds = editor.view.dom.getBoundingClientRect()
    if (bounds.bottom - rect.top + area.scrollTop < rect.height - 10) {
      area.scrollTop = 0
      return
    }
    const caret = editor.view.coordsAtPos(editor.state.selection.head)
    if (caret.top < rect.top + 8 || caret.bottom > rect.bottom - 12) {
      area.scrollTop += caret.top - rect.top - rect.height * 0.53
    }
  })
}
window.addEventListener('resize', revealAfterReflow)
window.addEventListener('written:reflow', revealAfterReflow)
document.fonts.addEventListener('loadingdone', revealAfterReflow)

let counted: typeof editor.state.doc | undefined
let allWords = 0
function renderCount() {
  const { from, to } = editor.state.selection
  const portion = from !== to
  let count = allWords
  if (portion || counted !== editor.state.doc) {
    const text = portion
      ? editor.state.doc.textBetween(from, to, ' ')
      : editor.state.doc.textBetween(0, editor.state.doc.content.size, ' ', ' ')
    count = text.match(/[\p{Letter}\p{Number}]+(?:[’'‑-][\p{Letter}\p{Number}]+)*/gu)?.length ?? 0
    if (!portion) {
      counted = editor.state.doc
      allWords = count
    }
  }
  const label = count.toLocaleString('en') + (count === 1 ? ' word' : ' words')
  byId('count').textContent = portion ? label + ' selected' : label
}
// Rebalancing every pair of columns on each keystroke is expensive. Once
// the paper extends beyond a screen, fill successive left/right pairs in
// order. A short article and the print stylesheet can still balance.
const pageFlow = new ResizeObserver(([entry]) => {
  const root = document.documentElement
  if (root.dataset.columns !== '2') return
  const active = root.classList.contains('long-paper')
  const height = entry.contentRect.height
  const next = height > innerHeight * (active ? 1.05 : 1.28)
  if (active !== next) {
    root.classList.toggle('long-paper', next)
    revealAfterReflow()
  }
})
function layout() {
  const two = editor.state.doc.attrs.columns === 2
  const root = document.documentElement
  const next = two ? '2' : '1'
  const template = templateKey(editor.state.doc.attrs.template)
  if (root.dataset.columns === next && root.dataset.template === template) return false
  root.dataset.template = template
  buttons('button[data-template]').forEach((b) => pressed(b, b.dataset.template === template))
  pressed(byId('one'), !two)
  pressed(byId('two'), two)
  root.classList.toggle('long-paper', two && editor.state.doc.content.size > 18000)
  root.dataset.columns = next
  revealAfterReflow()
  return true
}

function controls() {
  const head = editor.getAttributes('heading').level ?? 0
  buttons('#styles button[data-act]').forEach((b) => {
    const cmd = b.dataset.act!
    if (cmd === 'clear') return
    if (styleActions.includes(cmd)) pressed(b, styleActions[head] === cmd)
    else pressed(b, editor.isActive(cmd))
  })
  window.clearTimeout(statTimer)
  statTimer = window.setTimeout(renderCount, 100)
}
export function refocus() {
  if (!editor.isDestroyed) editor.view.focus()
}

export function mount(snapshot: Draft, changed: () => void) {
  // A fresh editor state gives every document an independent undo history.
  editor?.destroy()
  const root = byId('editor')
  root.replaceChildren()
  pageFlow.disconnect()
  pageFlow.observe(root)
  document.documentElement.classList.toggle(
    'long-paper',
    snapshot.doc.attrs?.columns === 2 && (snapshot.doc.content?.length ?? 0) > 40,
  )
  editor = new Editor({
    element: root,
    injectCSS: false,
    enableContentCheck: true,
    enableInputRules: false,
    enablePasteRules: false,
    extensions: [
      Layout,
      StarterKit.configure({
        italic: false,
        underline: false,
        heading: { levels: [1, 2, 3] },
        trailingNode: false,
        code: false,
        codeBlock: false,
        horizontalRule: false,
        link: false,
        strike: false,
      }),
    ],
    content: snapshot.doc,
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-label': 'Document',
        'aria-multiline': 'true',
        spellcheck: 'false',
        // A keyboard on glass needs its own corrections. Real keys do not.
        autocorrect: touch ? 'on' : 'off',
        autocomplete: 'off',
        autocapitalize: touch ? 'sentences' : 'off',
        writingsuggestions: 'false',
        translate: 'no',
        'data-gramm': 'false',
        'data-gramm_editor': 'false',
        'data-enable-grammarly': 'false',
      },
      clipboardTextSerializer: (slice) =>
        slice.content.textBetween(0, slice.content.size, '\n', '\n'),
      handleKeyDown(view, event) {
        if (
          event.key !== 'Tab' ||
          event.ctrlKey ||
          event.shiftKey ||
          event.metaKey ||
          event.altKey ||
          event.isComposing ||
          editor.isActive('listItem')
        )
          return false
        view.dispatch(view.state.tr.insertText('\t').scrollIntoView())
        return true
      },
      handleDOMEvents: {
        // Read the plain-text flavor first, before HTML clipboard parsing.
        // A separate paragraph per line preserves leading/trailing blank lines.
        paste: (view, event) => {
          const data = event.clipboardData
          if (!data) return false
          event.preventDefault()
          const raw = data.getData('text/plain')
          if (!raw) return true
          const { schema, tr } = view.state
          // Paste where the browser shows the selection, even if the editor
          // state has not caught up with it yet.
          const selection = view.dom.ownerDocument.getSelection()
          const range = selection?.rangeCount === 1 && selection.getRangeAt(0)
          if (
            range &&
            !view.composing &&
            tr.selection instanceof TextSelection &&
            view.dom.contains(range.commonAncestorContainer)
          ) {
            const from = view.posAtDOM(range.startContainer, range.startOffset)
            const to = view.posAtDOM(range.endContainer, range.endOffset)
            if (from !== tr.selection.from || to !== tr.selection.to)
              tr.setSelection(TextSelection.between(tr.doc.resolve(from), tr.doc.resolve(to)))
          }
          const lines = raw.split(/\r\n?|\n/)
          if (lines.length === 1) tr.insertText(raw)
          else {
            const blocks = lines.map((l) =>
              schema.nodes.paragraph.create(null, l ? schema.text(l) : null),
            )
            tr.replaceSelection(new Slice(Fragment.fromArray(blocks), 1, 1))
          }
          view.dispatch(tr.setMeta('paste', true).setMeta('uiEvent', 'paste').scrollIntoView())
          return true
        },
        beforeinput: (_view, event) => {
          if (
            (touch && event.inputType === 'insertReplacementText') ||
            ![
              'formatItalic',
              'formatUnderline',
              'formatFontName',
              'insertReplacementText',
            ].includes(event.inputType)
          )
            return false
          event.preventDefault()
          return true
        },
      },
    },
    onContentError: () => {
      throw Error('Written couldn’t read the structure of this document.')
    },
    onUpdate: () => {
      changed()
      controls()
      if (!layout()) {
        closeMenu()
        centreCaret()
      }
    },
    onSelectionUpdate: ({ transaction }) => {
      if (editor && !transaction.docChanged) controls()
    },
  })
  const end = editor.state.doc.content.size - 1
  editor.commands.setTextSelection(Math.max(1, Math.min(end, snapshot.cursor || 1)))
  layout()
  controls()
  renderCount()
  byId('scroll').scrollTop = 0
  refocus()
  revealAfterReflow()
}

export function modelForFile(): Node {
  return editor.getJSON()
}

export function format(command: string) {
  // Return focus in this event, before the next character or shortcut.
  refocus()
  const c = editor.chain()
  if (command !== 'undo' && command !== 'redo') {
    c.command(({ tr }) => {
      closeHistory(tr)
      return true
    })
  }
  switch (command) {
    case 'bold':
      return c.toggleBold().run()
    case 'blockquote':
      return c.toggleBlockquote().run()
    case 'bulletList':
      return c.toggleBulletList().run()
    case 'orderedList':
      return c.toggleOrderedList().run()
    case 'title':
      return c.setHeading({ level: 1 }).run()
    case 'heading':
      return c.setHeading({ level: 2 }).run()
    case 'subheading':
      return c.setHeading({ level: 3 }).run()
    case 'paragraph':
      return c.setParagraph().run()
    case 'clear':
      return c.clearNodes().unsetAllMarks().run()
    case 'undo':
      return c.undo().run()
    case 'redo':
      return c.redo().run()
    default:
      return false
  }
}
