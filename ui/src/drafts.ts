import { closeHistory } from '@tiptap/pm/history'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { atVisibleSelection, editor, refocus, revealAfterReflow } from './editor.ts'
import { showDraft, closeDraft } from './draft-view.ts'
import { redrawMarks } from './pages.ts'
import { byId, closeMenu, message, toast } from './views.ts'
import { checkpoint, current, replacement, sectionFor, type Layers, type Section } from './sections.ts'

export function dismissDrafts() {
  closeDraft()
  byId<HTMLDialogElement>('section-list').close()
}

// Keep the actual article on screen. The writing area sits between blocks, so it
// never becomes part of a paragraph, the saved document or the undo history.
function inlineDraft(s: Section) {
  const { view } = editor
  const { doc } = view.state
  const { editable, decorations, attributes } = view.props
  const reading = { ...(typeof attributes === 'function' ? attributes(view.state) : attributes) }
  reading.role = 'article'
  delete reading['aria-multiline']
  return {
    place(sheet: HTMLElement, mode: string) {
      const marks: Decoration[] = []
      let at = doc.content.size
      if (!s.detached) {
        const above = mode === 'above'
        at = above ? doc.resolve(s.from).before() : doc.resolve(s.to).after()
        marks.push(Decoration.inline(s.from, s.to, { class: 'draft-passage' }))
        // Compare and Overlay supply their own reference. Only hide whole
        // paragraphs, so the rest of a partially selected sentence stays put.
        if (!above && mode !== 'below') {
          doc.nodesBetween(s.from, s.to, (node, pos) => {
            if (!node.isTextblock) return
            if (s.from <= pos + 1 && s.to >= pos + node.nodeSize - 1)
              marks.push(Decoration.node(pos, pos + node.nodeSize, { class: 'draft-replaced' }))
            return false
          })
        }
      }
      marks.push(Decoration.widget(at, sheet, { stopEvent: () => true, ignoreSelection: true }))
      const set = DecorationSet.create(doc, marks)
      view.setProps({
        editable: () => false,
        attributes: reading,
        decorations: state => state.doc === doc ? set : null,
      })
      redrawMarks()
    },
    close() {
      view.setProps({ editable, decorations, attributes })
      redrawMarks()
      refocus()
      revealAfterReflow()
    },
  }
}

export function drafting(action: string, book: Layers, changed: () => void) {
  closeMenu()
  const list = byId<HTMLDialogElement>('section-list')
  const { doc } = editor.state
  function edit(s: Section, create: boolean) {
    const active = checkpoint(doc, s)
    const versions = s.versions
    if (create && (versions.at(-1)?.text || versions.at(-1)?.locked))
      versions.push({ text: '', name: '', locked: false })
    // Sections opens the newest alternative. Showing the active version
    // would repeat the faded passage and leave Use draft disabled.
    const last = versions.length - 1
    const selected = last === active && last > 0 ? last - 1 : last
    changed()
    showDraft({
      ...inlineDraft(s),
      versions, active, selected, changed,
      warning: s.detached ? 'The original passage moved or changed. You can still copy these drafts.' : undefined,
      apply(index) {
        if (editor.state.doc !== doc) return false
        try {
          const tr = replacement(editor.state, s, index)
          editor.view.dispatch(tr)
          editor.view.dispatch(closeHistory(editor.state.tr))
          const v = versions[index]
          v.slice = editor.state.doc.slice(s.from, s.to).toJSON()
          v.locked = true
          changed()
          return true
        } catch {
          return false
        }
      },
    })
  }
  if (action !== 'sections') {
    try {
      if (editor.view.hasFocus()) {
        const tr = atVisibleSelection(editor.view)
        if (tr.selectionSet) editor.view.dispatch(tr)
      }
      edit(sectionFor(editor.state, book, action === 'redraftHeading'), true)
    } catch (e) {
      toast(message(e), 5500)
      refocus()
    }
    return
  }
  const rows = byId('section-rows')
  rows.replaceChildren()
  const sections = book.sections.slice().sort((a, b) => a.from - b.from)
  for (const s of sections) {
    const button = document.createElement('button')
    const title = document.createElement('strong')
    const detail = document.createElement('span')
    const index = current(doc, s)
    const count = s.last.trim().split(/\s+/).length
    title.textContent = s.title
    detail.textContent = (s.detached ? 'Copy only' : index < 0 ? 'Edited' : 'Draft ' + (index + 1)) +
      ' · ' + s.versions.length + ' versions · ' + count + (count === 1 ? ' word' : ' words')
    button.append(title, detail)
    button.onclick = () => {
      list.close()
      if (!s.detached) editor.commands.setTextSelection({ from: s.from, to: s.to })
      edit(s, false)
    }
    rows.append(button)
  }
  byId('section-tip').hidden = !!sections.length
  byId('section-done').onclick = () => { list.close(); refocus() }
  list.oncancel = () => { list.close(); refocus() }
  list.showModal()
}
