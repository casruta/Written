import { drafting, dismissDrafts } from './drafts.ts'
import { closeDraft, draftShortcut, focusDraft } from './draft-view.ts'
import { restoreLayers, track, type Layers } from './sections.ts'
import type { Transaction } from '@tiptap/pm/state'
import { captureDocument, cancelCapture } from './capture.ts'
import { toBase64, fromBase64, native, touch, host, runtime } from './host.ts'
import {
  type Draft,
  fresh,
  migrateDraft,
  fromPlainText,
  serialize,
  suggestedTitle,
} from './model.ts'
import { encodeWord } from './word.ts'
import { decodeWord, decodeText } from './read.ts'
import {
  editor,
  visibleRange,
  mount,
  format,
  refocus,
  setColumns,
  setTemplate,
  toggleDropCap,
  modelForFile,
} from './editor.ts'
import { hidePages, pagesChanged, setupPages, showPages } from './pages.ts'
import { withLines } from './paper.ts'
import { setupPhone } from './phone.ts'
import { dismissIntro, playIntro } from './intro.ts'
import {
  byId,
  buttons,
  ask,
  closeMenu,
  initAppearance,
  prefersDropCap,
  setupMenu,
  message,
  setupWindow,
  zoom,
  toast,
} from './views.ts'

let book: Layers = { sections: [] }
function loadDraft(draft: Draft) {
  mount(draft, changed, (tr: Transaction) => {
    track(book, tr)
    pagesChanged(tr)
  })
  book = restoreLayers(editor.state.doc, draft.layers)
}
let name = ''
let dirty = false
let detachBeforeRemember = false
let busy = false
let initialized = false
let pendingClose = false
let revision = 0
let persisted = 0
let timer = 0
let deadline = 0
let work: Promise<void> = Promise.resolve()
const status = byId('status')
const help = byId<HTMLDialogElement>('help')
function snapshot(): Draft {
  return { doc: editor.getJSON(), cursor: editor.state.selection.from, dirty,
    layers: book.sections.length ? book : undefined }
}
function label() {
  const filename = name.replace(/\.docx$/i, '') || 'Untitled'
  byId('filename').textContent = filename
  byId('wordCopy').hidden = !name || !native
  byId('filename').title = filename
  byId('filename').toggleAttribute('data-dirty', dirty && Boolean(name))
  const title = (dirty ? '• ' : '') + filename + ' — Written'
  if (document.title !== title) {
    document.title = title
    runtime?.WindowSetTitle(title)
  }
}
function setStatus(text: string, state = 'ok') {
  status.textContent = text
  byId('save').dataset.state = state
  if (state === 'error') toast(text, 7000)
}
function readyStatus() {
  byId('save').title =
    name && native ? 'Save changes to the Word file (Ctrl+S)' : 'Save a Word document (Ctrl+S)'
  if (!dirty && name) setStatus(native || touch ? 'Saved' : 'Downloaded')
  else if (!dirty && !name && !editor.getText().trim()) setStatus('New document', 'blank')
  else setStatus('Draft saved')
}
function changed(documentEdit = true) {
  if (documentEdit && !dirty) {
    dirty = true
    label()
  }
  revision++
  if (byId('save').dataset.state !== 'error') setStatus('Editing', 'pending')
  clearTimeout(timer)
  const write = () => {
    void remember().catch(() => {})
  }
  timer = window.setTimeout(write, 500)
  // Continuous typing still gets a recovery checkpoint every three seconds.
  if (!deadline) deadline = window.setTimeout(write, 3000)
}

function clearTimers() {
  clearTimeout(timer)
  clearTimeout(deadline)
  deadline = 0
}
// Serialize recovery writes so a slow write cannot replace a newer one.
async function remember(force = false) {
  clearTimers()
  if (!force && revision === persisted) return
  const rev = revision
  const data = JSON.stringify(snapshot())
  const current = work.then(async () => {
    // A legacy draft keeps its saved source intact when unsupported styling
    // was removed. Detach the recovery target before updating its snapshot.
    if (detachBeforeRemember) {
      await host.Begin(false, false, data)
      detachBeforeRemember = false
    } else await host.Remember(data)
  })
  work = current.catch(() => {})
  try {
    await current
    persisted = rev
    if (revision === rev) readyStatus()
  } catch (err) {
    setStatus('Draft not saved · Save a copy', 'error')
    throw err
  }
}
async function drain() {
  clearTimers()
  await work
}
async function save(saveAs = false) {
  await drain()
  const doc = modelForFile()
  const file = encodeWord(doc)
  const suggestion = name ? name.replace(/\.docx$/i, '') : suggestedTitle(doc)
  const written = await host.Save(toBase64(file), suggestion, saveAs || !name)
  if (!written) return false
  detachBeforeRemember = false
  // The first save includes the folder that Written just created.
  name = written.split(/[\\/]/).at(-1)!
  if (written !== name) toast('Saved ' + written)
  dirty = false
  revision++
  label()
  try {
    await remember(true)
  } catch {
    if (book.sections.length) {
      await ask('Section drafts couldn’t be saved', 'The Word file was saved. Keep this document open and try saving again to keep the alternatives.')
      return false
    }
    toast('The Word file was saved. Written couldn’t update its recovery copy.', 6000)
  }
  return true
}
async function unsaved() {
  if (!dirty) return true
  const choice = await ask(
    'Save your changes?',
    book.sections.length
      ? !native ? 'Save a Word copy of the chosen text. Section alternatives stay in the current browser draft only.'
      : 'Save Word to keep this document and its local section drafts. Discard loses unsaved alternatives too.'
      : 'The current draft will be replaced. Save a Word file to keep your work.',
    'Save',
    true,
    true,
  )
  if (choice === 'discard') return true
  if (choice === 'accept') return save()
  return false
}
async function replace(action: 'open' | 'launch' | 'new') {
  let next = fresh(prefersDropCap()),
    nextName = '',
    plainText = false,
    notice = ''
  if (action !== 'new') {
    const selection = await host.Choose(action === 'launch')
    if (!selection.name) return
    const bytes = fromBase64(selection.base64)
    if (/\.(txt|md)$/i.test(selection.name)) {
      plainText = true
      next.doc = fromPlainText(decodeText(bytes), prefersDropCap())
      next.dirty = true
      notice = 'Opened as plain text. Save a copy to keep your changes.'
    } else {
      const { doc, ours } = decodeWord(bytes)
      next.doc = doc
      if (ours) nextName = selection.name
      else {
        next.dirty = true
        doc.attrs!.dropCap ||= prefersDropCap()
        notice =
          'Opened as a copy. Written keeps text and basic formatting. Images and complex layouts are omitted.'
      }
    }
    // Validate against the same schema as the editor before replacing a draft.
    editor.schema.nodeFromJSON(next.doc).check()
  }
  if (!(await unsaved())) return
  if (!native && book.sections.length && await ask(
    'Leave these section drafts?',
    'Switching documents clears all alternatives in this browser. Word copies contain only the chosen text.',
    'Leave drafts', false, true) !== 'accept') return
  await drain()
  // A layer-only change leaves the Word file clean. Finish its pending write
  // before Begin replaces the single recovery slot.
  if (book.sections.length && !dirty && revision !== persisted) await remember(true)
  if (nextName && host.ChosenLayers) {
    try {
      const archive = await host.ChosenLayers()
      if (archive) next.layers = JSON.parse(archive)
    } catch {
      notice = 'The document opened but its local section drafts couldn’t be read.'
    }
  }
  await host.Begin(Boolean(nextName), plainText, JSON.stringify(next))
  detachBeforeRemember = false
  revision = persisted = 0
  name = nextName
  dirty = next.dirty
  loadDraft(next)
  pagesChanged()
  label()
  readyStatus()
  if (notice) toast(notice, 6800)
}
async function updateApp() {
  toast('Checking for updates…', 20000)
  const found = await host.CheckUpdate().finally(() => (byId('toast').hidden = true))
  if (!found.latest) {
    toast('Written ' + found.current + ' is the latest version.')
    return
  }
  const answer = await ask(
    'Update to Written ' + found.latest + '?',
    'You have ' + found.current + '. Written replaces itself, then reopens with your draft.',
    'Update',
    false,
    true,
  )
  if (answer !== 'accept') return
  toast('Downloading Written ' + found.latest + '…', 600000)
  await host.InstallUpdate().finally(() => (byId('toast').hidden = true))
  await finish(true)
}
async function finish(restart = false) {
  if (!native) return
  await drain()
  try {
    if (dirty || name || revision !== persisted) await remember(true)
  } catch {
    const answer = await ask(
      'Keep your changes?',
      'The recovery copy couldn’t be updated. Save a Word document before closing, or discard the latest changes.',
      'Save',
      true,
      true,
    )
    if (answer === 'cancel' || (answer === 'accept' && !(await save()))) return
  }
  if (restart) await host.Restart()
  else await host.Finish()
}
function focusWriting() {
  if (!focusDraft()) refocus()
}

const fileActions = ['save', 'saveAs', 'open', 'new', 'md', 'pdf', 'capture', 'update', 'close']
async function fileAction(action: string) {
  if (busy) {
    if (action === 'close') {
      pendingClose = true
      cancelCapture()
    }
    return
  }
  if (!initialized) return
  // Save writes only the accepted article. Keep the alternative open so
  // the writer can carry on, including after a cancelled Save As.
  if (action !== 'save' && action !== 'saveAs') dismissDrafts()
  closeMenu()
  hidePages()
  busy = true
  // Native file pickers block the window. Also prevent edits during async work.
  byId('scroll').inert = true
  byId('controls').inert = true
  byId('number').inert = true
  try {
    if (action === 'new' || action === 'open' || action === 'launch') await replace(action)
    else if (action === 'save' || action === 'saveAs') await save(action === 'saveAs')
    else if (action === 'capture') {
      const png = await captureDocument()
      if (!png || pendingClose) return
      let filename = await host.Capture(png)
      if (!filename) {
        const answer = await ask(
          'Save the document first?',
          'Written saves the picture beside your document in a matching folder. To use Markdown instead, cancel and save with Ctrl + Shift + M.',
          'Save Word',
          false,
          true,
        )
        if (answer !== 'accept' || !(await save())) return
        filename = await host.Capture(png)
      }
      if (!filename) throw Error('Save a document before taking a screenshot.')
      toast((native ? 'Saved beside your document · ' : 'Downloaded ') + filename)
    } else if (action === 'md' || action === 'pdf') {
      await drain()
      const doc = modelForFile()
      const suggestion = name ? name.replace(/\.docx$/i, '') : suggestedTitle(doc)
      const source = action === 'pdf' ? JSON.stringify(withLines(doc)) : serialize(doc, true)
      try {
        const saved = await host.Export(source, suggestion, action)
        if (saved && native && action === 'md' && !name) {
          await remember(true).catch(() => {})
        }
        if (saved) toast('Saved ' + saved)
      } catch (err) {
        if (action !== 'pdf' || !message(err).includes('WRITTEN_SYSTEM_FONTS')) throw err
        const answer = await ask(
          'Use system fonts for this PDF?',
          'Some characters need another typeface. Choose Microsoft Print to PDF in the next window to keep them.',
          'Print…',
          false,
          true,
        )
        if (answer === 'accept') window.print()
      }
    } else if (action === 'update') await updateApp()
    else if (action === 'close') await finish()
  } catch (err) {
    await ask('Couldn’t finish that action', message(err))
  } finally {
    busy = false
    byId('scroll').inert = byId('controls').inert = byId('number').inert = false
    if (persisted !== revision) void remember().catch(() => {})
    focusWriting()
    if (pendingClose && action !== 'close') {
      pendingClose = false
      void fileAction('close')
    } else pendingClose = false
  }
}
function activate(action: string) {
  if (!initialized || busy) return
  if (fileActions.includes(action)) {
    void fileAction(action)
    return
  }
  if (action === 'redraft' && focusDraft()) {
    closeMenu()
    return
  }
  if (!['min', 'max', 'smaller', 'larger', 'resetZoom'].includes(action)) closeDraft()
  // Choices that change the page leave the menu open, to try several in a row.
  switch (action) {
    case 'redraft':
    case 'redraftHeading':
    case 'sections':
      drafting(action, book, () => changed(false))
      break
    case 'one':
    case 'two':
      setColumns(action === 'one' ? 1 : 2)
      break
    case 'dropCap':
      if (!toggleDropCap())
        toast('The drop cap shows when the first paragraph below the title starts with a letter.', 5000)
      break
    case 'smaller':
    case 'larger':
    case 'resetZoom':
      zoom(action === 'resetZoom' ? 0 : action === 'larger' ? 1 : -1)
      focusWriting()
      break
    case 'min':
      focusWriting()
      // Windows doesn't tell where a minimized window was snapped.
      void host
        .RememberWindow()
        .catch(() => {})
        .finally(() => runtime?.WindowMinimise())
      break
    case 'max':
      focusWriting()
      runtime?.WindowToggleMaximise()
      break
    case 'print':
      closeMenu()
      refocus()
      window.print()
      break
    case 'pages':
      closeMenu()
      showPages()
      break
    case 'help':
      closeMenu()
      help.showModal()
      break
    default:
      format(action)
  }
}

function shortcut(e: KeyboardEvent) {
  if (!initialized || busy || e.isComposing || document.querySelector('dialog[open]')) return
  const key = e.key.toLowerCase()
  const mod = e.ctrlKey || e.metaKey
  // Holding F1 to use a draft must not then open Help.
  if (key === 'f1' && e.repeat) {
    e.preventDefault()
    return
  }
  if (draftShortcut(e)) return
  let command = ''
  if (key === 'escape') {
    refocus()
    return
  }
  if ((key === 'f10' && !e.shiftKey) || (e.altKey && !mod && key === 'f')) {
    e.preventDefault()
    byId('menu-button').click()
    return
  }
  if (mod && !e.altKey && ['i', 'u'].includes(key)) {
    e.preventDefault()
    e.stopPropagation()
    return
  }
  // Some keyboard layouts send a non-Latin letter for D. Respect remapped
  // Latin letters and leave AltGr combinations available for typing.
  const d = key === 'd' || (e.code === 'KeyD' && (key === 'unidentified' || /^[^a-z]$/u.test(key)))
  if (mod && d && !e.getModifierState('AltGraph')) {
    if (e.altKey) command = 'sections'
    else if (e.shiftKey) command = 'redraft'
    else if (e.ctrlKey && editor.isEditable && editor.view.hasFocus() &&
             visibleRange(editor.view)?.collapsed === false) command = 'redraft'
  }
  if (mod && e.shiftKey && !e.altKey) {
    if (e.code === 'Digit1' || key === '1') command = 'one'
    if (e.code === 'Digit2' || key === '2') command = 'two'
    if (e.code === 'Digit4' || key === '4') command = 'capture'
    if (e.code === 'Digit5' || key === '5') command = 'pages'
  }
  if (key === 'f1') command = 'help'
  if (mod && !e.altKey && !command) {
    if (key === 's') command = e.shiftKey ? 'saveAs' : 'save'
    if (key === 'z') command = e.shiftKey ? 'redo' : 'undo'
    if (key === 'y') command = 'redo'
    if (key === 'n') command = 'new'
    if (key === 'o') command = 'open'
    if (key === 'p') command = e.shiftKey ? 'pdf' : 'print'
    if (e.shiftKey && key === 'm') command = 'md'
    if (key === '\\') command = 'clear'
    if (key === '=' || key === '+') command = 'larger'
    if (key === '-' || key === '_') command = 'smaller'
    if (key === '0') command = 'resetZoom'
    if (key === 'w' && native) command = 'close'
    if (key === 'r' && native) {
      e.preventDefault()
      e.stopPropagation()
    }
  }
  if (key === 'f5' && native) {
    e.preventDefault()
    e.stopPropagation()
  }
  if (command) {
    e.preventDefault()
    e.stopPropagation()
    closeMenu()
    activate(command)
  }
}
async function init() {
  initAppearance(refocus)
  try {
    playIntro()
  } catch {
    // The opening is only decoration. The editor must start without it.
    dismissIntro()
  }
  setupWindow()
  setupMenu(focusWriting)
  setupPages()
  if (!native) setupPhone()
  buttons('button[data-template]').forEach((button) => {
    button.onclick = () => {
      if (!initialized || busy) return
      closeDraft()
      setTemplate(button.dataset.template!)
    }
  })
  let current = fresh(prefersDropCap())
  try {
    const start = await host.Restore()
    if (start.snapshot) {
      const draft = JSON.parse(start.snapshot) as Draft
      if (draft?.doc?.type !== 'doc') throw Error('Invalid recovery draft.')
      const legacy = migrateDraft(draft.doc)
      current = draft
      name = start.filename
      if (legacy && name) {
        detachBeforeRemember = true
        name = ''
        current.dirty = true
        start.warning ||=
          'Earlier draft opened as a copy. Save to keep the new layout in a separate file.'
      }
      if (start.warning) current.dirty = true
    }
    if (start.warning || start.hasLaunch || start.updated) dismissIntro()
    if (start.warning) toast(start.warning, 7800)
    else if (start.updated) toast('Updated to Written ' + start.updated)
    dirty = current.dirty
    loadDraft(current)
    if (start.hasLaunch) window.setTimeout(() => void fileAction('launch'), 150)
  } catch {
    name = ''
    dirty = false
    dismissIntro()
    loadDraft(fresh(prefersDropCap()))
    toast('The last draft couldn’t be restored. Save your work as a Word file.', 7000)
  }
  initialized = true
  pagesChanged()
  label()
  readyStatus()
  document.addEventListener('keydown', shortcut, true)
  // Windows opens the hidden system menu when F10 is released, which would
  // take the next keys away from Written's own menu.
  document.addEventListener(
    'keyup',
    (e) => {
      if (e.key === 'F10' && !e.shiftKey) e.preventDefault()
    },
    true,
  )
  buttons('[data-act]').forEach((b) => {
    b.addEventListener('click', () => activate(b.dataset.act!))
  })
  byId('closeHelp').onclick = () => help.close()
  help.onclose = refocus
  byId('page').addEventListener('click', (e) => {
    if (!editor.isEditable) return
    if (e.target === byId('page') || e.target === byId('editor')) {
      const rect = editor.view.dom.getBoundingClientRect()
      if (e.clientY > rect.bottom) editor.commands.focus('end')
      else if (e.clientY < rect.top) editor.commands.focus('start')
      else refocus()
    }
  })
  function flush() {
    if (!busy && revision !== persisted) void remember().catch(() => {})
  }
  window.addEventListener('blur', () => {
    flush()
    void host.RememberWindow().catch(() => {})
  })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flush()
  })
  if (!native)
    window.addEventListener('pagehide', () => {
      if (initialized && !busy)
        try {
          localStorage.setItem('written.preview.v1', JSON.stringify(snapshot()))
        } catch {}
    })
  runtime?.EventsOn('written:close', () => {
    if (help.open) help.close()
    closeMenu()
    void fileAction('close')
  })
  runtime?.EventsOn('written:open', () => void fileAction('launch'))
  await host.Ready()
}
init().catch((error) => void ask('Written couldn’t start', message(error)))
