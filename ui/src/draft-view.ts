import { fitColumnFlow } from './column-flow.ts'
import { redrawMarks } from './pages.ts'
import { byId, menuOpen } from './views.ts'

type DraftOptions = {
  versions: { text: string; name: string; locked: boolean }[]
  active: number
  selected: number
  changed: () => void
  place: (sheet: HTMLElement, mode: string) => void
  apply: (index: number) => boolean
  close: () => void
  warning?: string
}

let activeDraft: {
  focus: () => void
  apply: HTMLButtonElement
  close: () => void
} | undefined

export function closeDraft() {
  activeDraft?.close()
}

export function focusDraft() {
  if (!activeDraft) return false
  activeDraft.focus()
  return true
}

// Hand undo and redo to the text field. Only an explicit approval may replace
// the passage. F1 still opens Help when the menu is open.
export function draftShortcut(event: KeyboardEvent) {
  if (!activeDraft) return false
  const key = event.key.toLowerCase()
  const mod = event.ctrlKey || event.metaKey
  if (mod && (key === 'z' || key === 'y')) return true
  if (menuOpen()) return false
  if (key === 'escape') closeDraft()
  else if ((!mod && !event.shiftKey && !event.altKey && key === 'f1') ||
           (mod && !event.altKey && key === 'enter')) {
    if (!event.repeat) activeDraft.apply.click()
  } else return false
  event.preventDefault()
  event.stopPropagation()
  return true
}

export function showDraft(options: DraftOptions) {
  const { versions, active } = options
  const sheet = document.createElement('section')
  sheet.id = 'section-draft'
  sheet.setAttribute('aria-label', 'Redraft')
  // Document text and names enter through textContent/value only.
  sheet.innerHTML = `
    <div id="draft-warning" role="alert" hidden></div>
    <div id="draft-panes">
      <div id="draft-original" class="draft-prose" role="region" aria-label="Reference text" tabindex="0" hidden></div>
      <div id="draft-sheet">
        <div id="draft-trace" class="draft-prose" aria-hidden="true" hidden></div>
        <div id="draft-measure" class="draft-prose" aria-hidden="true"></div>
        <textarea id="draft-text" class="draft-prose" aria-label="Draft text" aria-describedby="draft-status"
          rows="1" spellcheck="false" autocorrect="off" autocomplete="off" autocapitalize="off" writingsuggestions="false"></textarea>
      </div>
    </div>
    <div id="draft-source" class="draft-tools" hidden>
      <label for="draft-reference">Reference</label>
      <select id="draft-reference"></select>
      <label id="draft-shade">Opacity
        <input id="draft-opacity" type="range" min="5" max="70" value="20" step="5">
      </label>
    </div>
    <div id="draft-status" role="status"></div>
    <div id="draft-controls" class="draft-tools">
      <select id="draft-version" aria-label="Draft version"></select>
      <select id="draft-mode" aria-label="Draft view">
        <option value="below">Write below</option>
        <option value="above">Write above</option>
        <option value="compare">Compare</option>
        <option value="overlay">Overlay</option>
        <option value="blank">Blank</option>
      </select>
      <button id="draft-options" aria-controls="draft-details" aria-expanded="false">Options</button>
      <div id="draft-actions">
        <button id="draft-close" title="Keep this draft and return to the article" aria-keyshortcuts="Escape">Close<kbd>Esc</kbd></button>
        <button class="primary" id="draft-apply" title="Use this draft (F1 or Ctrl + Enter)"
          aria-keyshortcuts="F1 Control+Enter">Use draft<kbd>F1</kbd></button>
      </div>
    </div>
    <div id="draft-details" class="draft-tools" hidden>
      <input id="draft-name" aria-label="Draft name" maxlength="80" placeholder="Name this draft">
      <button id="draft-new">New draft</button>
      <button id="draft-copy">Duplicate</button>
    </div>`
  const get = <T extends HTMLElement = HTMLElement>(id: string) =>
    sheet.querySelector<T>('#draft-' + id)!
  const mode = get<HTMLSelectElement>('mode')
  const version = get<HTMLSelectElement>('version')
  const reference = get<HTMLSelectElement>('reference')
  const text = get<HTMLTextAreaElement>('text')
  const name = get<HTMLInputElement>('name')
  const apply = get<HTMLButtonElement>('apply')
  const original = get('original')
  const trace = get('trace')
  const measure = get('measure')
  const opacity = get<HTMLInputElement>('opacity')
  const warning = get('warning')
  const details = get('details')
  const toggle = get('options')
  const scroll = byId('scroll')
  if (options.warning) {
    warning.textContent = options.warning
    warning.hidden = false
  }
  let index = options.selected
  let source = active >= 0 && active !== index ? active : Math.max(0, index - 1)
  if (source === index && versions.length > 1) source = 1

  // The hidden copy lets the field grow by a line at a time. Overlay also
  // uses its height to mask the reference as the writer finishes each line.
  function mask() {
    if (mode.value !== 'overlay') return
    trace.style.transform = 'translateY(' + -text.scrollTop + 'px)'
    trace.style.clipPath = 'inset(' + measure.offsetHeight + 'px 0 0)'
  }
  function size() {
    measure.textContent = text.value + (text.value.endsWith('\n') ? '\u200b' : '')
    mask()
  }
  // Prefer the entire draft, but keep the typing area in view even when
  // the controls take up several rows or a phone keyboard covers the page.
  function reveal() {
    const area = scroll.getBoundingClientRect()
    const full = sheet.getBoundingClientRect()
    const box = full.height < area.height - 16 ? full : text.getBoundingClientRect()
    const pad = Math.min(area.height * 0.1, Math.max(0, (area.height - box.height) / 2))
    if (box.top < area.top + pad) scroll.scrollTop += box.top - area.top - pad
    else if (box.bottom > area.bottom - pad) scroll.scrollTop += box.bottom - area.bottom + pad
  }
  const observer = new ResizeObserver(entries => {
    mask()
    if (entries.every(entry => entry.target === measure)) return
    fitColumnFlow()
    if (document.activeElement === text) reveal()
    redrawMarks()
  })
  observer.observe(scroll)
  observer.observe(sheet)
  observer.observe(measure)
  text.onscroll = mask
  function showReference() {
    const overlay = mode.value === 'overlay'
    const compare = mode.value === 'compare'
    const words = versions[source].text
    get('source').hidden = !(compare || overlay)
    get('shade').hidden = !overlay
    original.hidden = !compare
    original.textContent = compare ? words : ''
    original.scrollTop = 0
    trace.hidden = !overlay
    trace.textContent = overlay ? words : ''
    text.placeholder = overlay || text.readOnly ? '' : 'Write a new version…'
    mask()
  }
  function focus() {
    text.focus({ preventScroll: true })
    reveal()
  }
  function place() {
    const top = text.scrollTop
    options.place(sheet, mode.value)
    showReference()
    focus()
    text.scrollTop = text.selectionStart === text.value.length ? text.scrollHeight : top
  }
  mode.onchange = place
  opacity.oninput = () => (trace.style.opacity = String(opacity.valueAsNumber / 100))
  reference.onchange = () => {
    source = Number(reference.value)
    showReference()
  }
  function label(i: number) {
    const custom = versions[i].name.trim()
    let title = custom || 'Draft ' + (i + 1)
    if (custom && i > 0) title = i + 1 + ' · ' + custom
    return i === active ? title + ' · In document' : title
  }
  function allowApply() {
    apply.disabled = active < 0 || index === active || !text.value.trim()
  }
  function display() {
    version.replaceChildren()
    reference.replaceChildren()
    versions.forEach((_, i) => {
      const title = label(i)
      version.add(new Option(title, String(i)))
      if (i !== index) reference.add(new Option(title, String(i)))
    })
    version.value = String(index)
    version.title = label(index)
    reference.value = String(source)
    const draft = versions[index]
    name.value = draft.name
    name.readOnly = text.readOnly = active < 0 || draft.locked
    name.hidden = name.readOnly
    text.value = draft.text
    text.scrollTop = 0
    const at = text.readOnly ? 0 : text.value.length
    text.setSelectionRange(at, at)
    get('status').textContent = active < 0 ? 'Copy only' :
      index === active ? 'In document · Choose Duplicate in Options to edit' :
      draft.locked ? 'You can restore this version. To edit a copy, choose Duplicate in Options.' : ''
    allowApply()
    showReference()
    size()
  }
  function select(i: number) {
    if (source === i) source = index
    index = i
    display()
    focus()
    if (!text.readOnly) text.scrollTop = text.scrollHeight
  }
  version.onchange = () => select(Number(version.value))
  function add(value: string) {
    if (active < 0) return
    source = index
    versions.push({ name: '', text: value, locked: false })
    select(versions.length - 1)
    options.changed()
  }
  toggle.hidden = apply.hidden = mode.hidden = active < 0
  toggle.onclick = () => {
    details.hidden = !details.hidden
    toggle.setAttribute('aria-expanded', String(!details.hidden))
    if (!details.hidden) details.scrollIntoView({ block: 'nearest' })
  }
  get('new').onclick = () => add('')
  get('copy').onclick = () => add(text.value)
  text.oninput = () => {
    if (text.readOnly) return
    versions[index].text = text.value
    allowApply()
    size()
    options.changed()
  }
  name.oninput = () => {
    if (name.readOnly) return
    versions[index].name = name.value
    version.title = version.options[index].text = label(index)
    options.changed()
  }
  activeDraft = {
    focus, apply,
    close() {
      activeDraft = undefined
      observer.disconnect()
      options.close()
    },
  }
  get('close').onclick = closeDraft
  apply.onclick = () => {
    if (apply.disabled) return
    if (options.apply(index)) closeDraft()
    else {
      warning.textContent = 'This draft couldn’t be applied. Copy its text before closing.'
      warning.hidden = false
    }
  }
  display()
  place()
}
