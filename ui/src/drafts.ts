import { closeHistory } from '@tiptap/pm/history'
import { editor, refocus } from './editor.ts'
import { showDraft, closeDraft } from './draft-view.ts'
import { byId, closeMenu, message, toast } from './views.ts'
import { checkpoint, current, replacement, sectionFor, type Layers, type Section } from './sections.ts'

export function dismissDrafts() {
  closeDraft()
  byId<HTMLDialogElement>('section-list').close()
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
    changed()
    showDraft({
      title: s.title,
      before: s.detached ? '' : doc.textBetween(Math.max(0, s.from - 160), s.from, ' ').trim(),
      after: s.detached ? '' : doc.textBetween(s.to, Math.min(s.to + 160, doc.content.size), ' ').trim(),
      versions, active, selected: versions.length - 1, changed,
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
      close: refocus,
    })
  }
  if (action !== 'sections') {
    try {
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
    title.textContent = s.title
    detail.textContent = (s.detached ? 'Copy only' : index < 0 ? 'Edited' : 'Draft ' + (index + 1)) +
      ' · ' + s.versions.length + ' versions · ' + s.last.trim().split(/\s+/).length + ' words'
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
