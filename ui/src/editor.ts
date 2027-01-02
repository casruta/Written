import { Editor, Extension } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Slice, Fragment } from '@tiptap/pm/model'
import {
  AllSelection,
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Transaction,
} from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { closeHistory } from '@tiptap/pm/history'
import {
  type Columns,
  type Draft,
  type Node,
  type Template,
  articleTitleAt,
  dropCapShape,
  openingLetter,
  templateKey,
} from './model.ts'
import { touch } from './host.ts'
import { fitColumnFlow } from './column-flow.ts'
import { byId, buttons, closeMenu, menuOpen, pressed, rememberDropCap } from './views.ts'

const composed = new PluginKey<DecorationSet>('opening')
// Both decorations are visual. The first paragraph stays editable as typed,
// including when we restore an old draft or move the title with Enter.
function openingIn({ doc }: EditorState) {
  const title = articleTitleAt(doc.children)
  const above = doc.attrs.columns === 2
  const marks: Decoration[] = []
  let pos = 0
  for (const [i, block] of doc.children.entries()) {
    const end = pos + block.nodeSize
    if (i === title) {
      marks.push(Decoration.node(pos, end, {
        class: above ? 'article-title above' : 'article-title',
        role: 'heading',
        'aria-level': '1',
      }))
    } else if (i < title) {
      if (above) marks.push(Decoration.node(pos, end, { class: 'above' }))
    } else {
      if (!doc.attrs.dropCap) break
      if (block.type.name !== 'heading' && block.textContent.trim()) {
        const text = openingLetter(block.toJSON())
        if (!text) break
        const { tail, tall } = dropCapShape(text)
        const style = { class: 'drop-cap' + (tail ? ' tail' : '') + (tall ? ' tall' : '') }
        marks.push(Decoration.inline(pos + 1, pos + 1 + text.length, style))
        // Without enough lines beside it, the letter could land in the next column.
        if (block.textContent.length < 200)
          marks.push(Decoration.node(pos, end, { class: 'short' }))
        break
      }
    }
    pos = end
  }
  return DecorationSet.create(doc, marks)
}
const openingPlugin = () =>
  new Plugin<DecorationSet>({
    key: composed,
    state: {
      init: (_, state) => openingIn(state),
      apply: (tr, shown, _, state) =>
        // Redrawing a letter that an input method is composing would end it.
        tr.getMeta('composition') !== undefined
          ? shown.map(tr.mapping, tr.doc)
          : tr.docChanged || tr.getMeta(composed)
            ? openingIn(state)
            : shown,
    },
    props: {
      decorations(state) {
        return this.getState(state)
      },
      handleDOMEvents: {
        // The editor reads the composed text shortly after this event.
        compositionend(view) {
          window.setTimeout(() => {
            if (!view.isDestroyed && !view.composing)
              view.dispatch(view.state.tr.setMeta(composed, true))
          }, 60)
          return false
        },
      },
    },
  })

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
          dropCap: { default: false, rendered: false },
        },
      },
    ]
  },
  addProseMirrorPlugins: () => [openingPlugin()],
})
function setLayout(key: 'columns' | 'template' | 'dropCap', value: Columns | Template | boolean) {
  const { state, view } = editor
  if (state.doc.attrs[key] !== value) {
    view.dispatch(closeHistory(state.tr.setDocAttribute(key, value)))
  }
  refocus()
  revealAfterReflow()
}
export const setColumns = (columns: Columns) => setLayout('columns', columns)
// Returns false if the document has text but no letter to enlarge.
export function toggleDropCap() {
  const on = !editor.state.doc.attrs.dropCap
  setLayout('dropCap', on)
  rememberDropCap(on)
  return !on || !editor.getText().trim() || Boolean(editor.view.dom.querySelector('.drop-cap'))
}
export const setTemplate = (value: string) => setLayout('template', templateKey(value))
// Typing ## and a space at the start of a paragraph makes it a Gothic title.
// This is the only formatting that typing causes. EmDash is the only other
// change to what is typed. Pasted text stays as it is.
const GothicTitle = Extension.create({
  name: 'gothicTitle',
  addGlobalAttributes() {
    return [
      {
        types: ['heading'],
        attributes: {
          gothic: {
            default: false,
            parseHTML: (element) => element.classList.contains('gothic'),
            renderHTML: ({ gothic }) => (gothic ? { class: 'gothic' } : {}),
          },
        },
      },
    ]
  },
  // Tiptap's own heading shortcuts would keep the attribute.
  priority: 1000,
  addKeyboardShortcuts() {
    const plain = (level: number) => () =>
      this.editor.isActive('heading', { gothic: true }) &&
      this.editor.commands.setNode('heading', { level, gothic: false })
    return { 'Mod-Alt-1': plain(1), 'Mod-Alt-2': plain(2), 'Mod-Alt-3': plain(3) }
  },
  addProseMirrorPlugins: () => [
    new Plugin({
      props: {
        handleTextInput(view, from, to, text) {
          const { doc, schema, tr } = view.state
          const place = doc.resolve(from)
          if (view.composing || place.depth !== 1 || place.parent.type.name !== 'paragraph')
            return false
          // A line that began with the signs already was left that way by undo.
          const before = place.parent.textBetween(0, place.parentOffset, '', '\n')
          if (before.length > 2 || !(before + text).startsWith('## ')) return false
          const start = place.start()
          view.dispatch(tr.insertText(text, from, to).scrollIntoView())
          // Undo first brings back the signs, exactly as typed.
          view.dispatch(
            closeHistory(view.state.tr)
              .delete(start, start + 3)
              .setBlockType(start, start, schema.nodes.heading, { level: 1, gothic: true })
              .scrollIntoView(),
          )
          view.dispatch(closeHistory(view.state.tr))
          return true
        },
      },
    }),
  ],
})
// Typing -- gives an em dash. Pasted and opened text stays as it is.
// The plugin remembers where a dash was just made, until anything else happens.
const freshDash = new PluginKey<number | null>('emDash')
const EmDash = Extension.create({
  name: 'emDash',
  addProseMirrorPlugins: () => [
    new Plugin<number | null>({
      key: freshDash,
      state: {
        init: () => null,
        apply: (tr, end) =>
          tr.getMeta(freshDash) ?? (tr.docChanged || tr.selectionSet || tr.storedMarksSet ? null : end),
      },
      props: {
        handleTextInput(view, from, to, text) {
          if (view.composing || text !== '-') return false
          const place = view.state.doc.resolve(from)
          // A third hyphen means a row of them, such as ---, so the first two return.
          if (from === to && freshDash.getState(view.state) === from) {
            const row = view.state.schema.text('---', place.marks())
            view.dispatch(view.state.tr.replaceWith(from - 1, from, row).scrollIntoView())
            return true
          }
          const { parent, parentOffset } = place
          const before = parent.textBetween(0, parentOffset, '', '\n')
          const next = place.doc.textBetween(to, Math.min(to + 1, place.doc.resolve(to).end()))
          if (!/(^|[^-])-$/.test(before) || next === '-') return false
          view.dispatch(view.state.tr.insertText(text, from, to).scrollIntoView())
          // Undo first brings back the hyphens, exactly as typed.
          const { schema, doc, tr } = view.state
          const dash = schema.text('—', doc.resolve(from + 1).marks())
          view.dispatch(
            closeHistory(tr)
              .replaceWith(from - 1, from + 1, dash)
              .setMeta(freshDash, from)
              .scrollIntoView(),
          )
          view.dispatch(closeHistory(view.state.tr))
          return true
        },
      },
    }),
  ],
})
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
    const wrapped = getComputedStyle(editor.view.dom).columnCount === '2'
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
    fitColumnFlow()
    if (!editor.isEditable) return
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
function layout() {
  const two = editor.state.doc.attrs.columns === 2
  const root = document.documentElement
  const next = two ? '2' : '1'
  const template = templateKey(editor.state.doc.attrs.template)
  const cap = String(editor.state.doc.attrs.dropCap)
  if (
    root.dataset.columns === next &&
    root.dataset.template === template &&
    root.dataset.dropCap === cap
  )
    return false
  root.dataset.dropCap = cap
  pressed(byId('dropCap'), cap === 'true')
  root.dataset.template = template
  buttons('button[data-template]').forEach((b) => pressed(b, b.dataset.template === template))
  pressed(byId('one'), !two)
  pressed(byId('two'), two)
  root.dataset.columns = next
  revealAfterReflow()
  return true
}

function controls() {
  const { doc, selection } = editor.state
  const head = selection.$from.index(0) === articleTitleAt(doc.children)
    ? 1
    : editor.getAttributes('heading').level ?? 0
  buttons('#styles button[data-act]').forEach((b) => {
    const cmd = b.dataset.act!
    if (cmd === 'clear') return
    if (styleActions.includes(cmd)) pressed(b, styleActions[head] === cmd)
    else pressed(b, editor.isActive(cmd))
  })
  window.clearTimeout(statTimer)
  statTimer = window.setTimeout(renderCount, 100)
}
// While the menu is open, an item chosen by key keeps the focus, and a phone
// keeps its on-screen keyboard as it was.
export function refocus() {
  if (menuOpen() && (touch || byId('menu').contains(document.activeElement))) return
  if (!editor.isDestroyed && editor.isEditable) editor.view.focus()
}

// Paste and Redraft can arrive before the browser's selectionchange event.
export function visibleRange(view: EditorView) {
  const selection = view.dom.ownerDocument.getSelection()
  if (view.composing || selection?.rangeCount !== 1) return
  const range = selection.getRangeAt(0)
  if (view.dom.contains(range.commonAncestorContainer)) return range
}

export function atVisibleSelection(view: EditorView) {
  const { tr } = view.state
  const range = visibleRange(view)
  // The writer may have narrowed Select All to just a few words.
  if (range && (tr.selection instanceof TextSelection || tr.selection instanceof AllSelection)) {
    const from = view.posAtDOM(range.startContainer, range.startOffset)
    const to = view.posAtDOM(range.endContainer, range.endOffset)
    if (from !== tr.selection.from || to !== tr.selection.to)
      tr.setSelection(TextSelection.between(tr.doc.resolve(from), tr.doc.resolve(to)))
  }
  return tr
}

export function mount(
  snapshot: Draft,
  changed: () => void,
  edited: (change: Transaction) => void,
) {
  // A fresh editor state gives every document an independent undo history.
  editor?.destroy()
  const root = byId('editor')
  root.replaceChildren()
  editor = new Editor({
    element: root,
    injectCSS: false,
    enableContentCheck: true,
    enableInputRules: false,
    enablePasteRules: false,
    extensions: [
      Layout,
      GothicTitle,
      EmDash,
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
          if (!view.editable) return false
          const data = event.clipboardData
          if (!data) return false
          event.preventDefault()
          const raw = data.getData('text/plain')
          if (!raw) return true
          const { schema } = view.state
          const tr = atVisibleSelection(view)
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
    onUpdate: ({ transaction }) => {
      changed()
      edited(transaction)
      controls()
      const reflowed = layout()
      fitColumnFlow()
      if (!reflowed) {
        // Typing puts the menu away. Formatting chosen from it does not.
        if (!formatting) closeMenu()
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
  fitColumnFlow()
  controls()
  renderCount()
  byId('scroll').scrollTop = 0
  refocus()
  revealAfterReflow()
}

export function modelForFile(): Node {
  return editor.getJSON()
}

let formatting = false
export function format(command: string) {
  formatting = true
  try {
    return run(command)
  } finally {
    formatting = false
    // Bold at a bare cursor changes no text, but its button should show it.
    controls()
  }
}
function run(command: string) {
  // Return focus in this event, before the next character or shortcut. Bold at
  // a bare cursor is for the next words, and a later tap would clear it.
  const byKey = byId('menu').contains(document.activeElement)
  if (touch && !byKey && command === 'bold' && editor.state.selection.empty) editor.view.focus()
  else refocus()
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
      return c.setNode('heading', { level: 1, gothic: false }).run()
    case 'heading':
      return c.setNode('heading', { level: 2, gothic: false }).run()
    case 'subheading':
      return c.setNode('heading', { level: 3, gothic: false }).run()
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
