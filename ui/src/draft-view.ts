type DraftOptions = {
  title: string
  before: string
  after: string
  versions: { text: string; name: string; locked: boolean }[]
  active: number
  selected: number
  changed: () => void
  apply: (index: number) => boolean
  close: () => void
  warning?: string
}

let dismiss: (() => void) | undefined

export function closeDraft() {
  dismiss?.()
}

// Keep alternatives outside the document and its print, layout and undo trees.
export function showDraft(options: DraftOptions) {
  closeDraft()
  const { versions, active } = options
  const previous = document.activeElement
  const dialog = document.createElement('dialog')
  dialog.id = 'section-draft'
  dialog.setAttribute('aria-labelledby', 'draft-title')
  // Document text and names enter through textContent/value only.
  dialog.innerHTML = `
    <header>
      <h2 id="draft-title"></h2>
      <button id="draft-new">New draft</button>
      <button id="draft-copy">Duplicate</button>
      <button id="draft-close" title="Keep alternatives and return to the document (Esc)">Close</button>
    </header>
    <div id="draft-warning" role="alert" hidden></div>
    <div id="draft-before" class="draft-context"></div>
    <div id="draft-panes">
      <section id="draft-source">
        <div class="draft-tools">
          <label for="draft-reference">Reference</label>
          <select id="draft-reference"></select>
        </div>
        <div id="draft-original" class="draft-prose" role="region" aria-label="Reference text" tabindex="0"></div>
      </section>
      <section id="draft-work">
        <div class="draft-tools">
          <select id="draft-version" aria-label="Draft version"></select>
          <input id="draft-name" aria-label="Draft name" maxlength="80" placeholder="Name this draft">
        </div>
        <div id="draft-sheet">
          <div id="draft-trace" class="draft-prose" aria-hidden="true"></div>
          <div id="draft-measure" class="draft-prose" aria-hidden="true"></div>
          <textarea id="draft-text" class="draft-prose" aria-label="Draft text" aria-describedby="draft-status"
            spellcheck="false" autocorrect="off" autocomplete="off" autocapitalize="off" writingsuggestions="false"></textarea>
        </div>
      </section>
    </div>
    <div id="draft-after" class="draft-context"></div>
    <footer>
      <select id="draft-mode" aria-label="Draft view">
        <option value="compare">Compare</option>
        <option value="overlay">Overlay</option>
        <option value="blank">Blank</option>
      </select>
      <label id="draft-shade" hidden>Opacity
        <input id="draft-opacity" type="range" min="5" max="70" value="20" step="5">
      </label>
      <span id="draft-status" role="status"></span>
      <button class="primary" id="draft-apply" title="Use this version in the document (Ctrl + Enter)">Use draft</button>
    </footer>`
  const get = <T extends HTMLElement = HTMLElement>(id: string) =>
    dialog.querySelector<T>('#draft-' + id)!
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
  get('title').textContent = options.title
  get('before').textContent = options.before
  get('after').textContent = options.after
  if (options.warning) {
    warning.textContent = options.warning
    warning.hidden = false
  }
  document.body.append(dialog)
  let index = options.selected
  let source = active >= 0 && active !== index ? active : Math.max(0, index - 1)
  if (source === index && versions.length > 1) source = 1

  // Measure wrapped lines in the same type and width as the editable sheet.
  // Mask completed lines instead of letting the two texts overprint each other.
  function mask() {
    if (mode.value !== 'overlay') return
    measure.style.width = text.clientWidth + 'px'
    measure.textContent = text.value + (text.value.endsWith('\n') ? '\u200b' : '')
    trace.style.transform = 'translateY(' + -text.scrollTop + 'px)'
    trace.style.clipPath = 'inset(' + measure.offsetHeight + 'px 0 0)'
  }
  const observer = new ResizeObserver(mask)
  observer.observe(text)
  observer.observe(measure)
  text.onscroll = mask
  function showReference() {
    const single = mode.value === 'blank' || versions.length < 2
    dialog.dataset.view = single ? 'blank' : mode.value
    get('source').hidden = single
    const overlay = dialog.dataset.view === 'overlay'
    original.hidden = overlay
    trace.hidden = get('shade').hidden = !overlay
    const words = single ? '' : versions[source].text
    original.textContent = words
    original.scrollTop = 0
    trace.textContent = overlay ? words : ''
    mask()
  }
  mode.onchange = showReference
  opacity.oninput = () => (trace.style.opacity = String(opacity.valueAsNumber / 100))
  reference.onchange = () => {
    source = Number(reference.value)
    showReference()
  }
  function label(i: number) {
    const custom = versions[i].name.trim()
    const title = custom ? i + 1 + ' · ' + custom : 'Draft ' + (i + 1)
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
    reference.value = String(source)
    const draft = versions[index]
    name.value = draft.name
    name.readOnly = text.readOnly = active < 0 || draft.locked
    name.hidden = name.readOnly
    text.value = draft.text
    text.scrollTop = 0
    text.setSelectionRange(text.value.length, text.value.length)
    get('status').textContent = active < 0 ? 'Copy only' :
      draft.locked ? 'Read only · Duplicate to edit' : 'Close keeps this draft'
    allowApply()
    showReference()
  }
  function select(i: number) {
    if (source === i) source = index
    index = i
    options.selected = i
    display()
    text.focus()
  }
  version.onchange = () => select(Number(version.value))
  function add(value: string) {
    if (active < 0) return
    source = index
    versions.push({ name: '', text: value, locked: false })
    select(versions.length - 1)
    options.changed()
  }
  get<HTMLButtonElement>('new').disabled = get<HTMLButtonElement>('copy').disabled = active < 0
  get('new').onclick = () => add('')
  get('copy').onclick = () => add(text.value)
  text.oninput = () => {
    if (text.readOnly) return
    versions[index].text = text.value
    allowApply()
    mask()
    options.changed()
  }
  name.oninput = () => {
    if (name.readOnly) return
    versions[index].name = name.value
    version.options[index].text = label(index)
    options.changed()
  }
  dismiss = () => {
    dismiss = undefined
    observer.disconnect()
    dialog.close()
    dialog.remove()
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    options.close()
  }
  dialog.oncancel = (event) => {
    event.preventDefault()
    closeDraft()
  }
  get('close').onclick = closeDraft
  apply.onclick = () => {
    if (apply.disabled) return
    if (options.apply(index)) closeDraft()
    else {
      warning.textContent = 'This draft couldn’t be applied. Copy your text before closing.'
      warning.hidden = false
    }
  }
  dialog.onkeydown = (event) => {
    event.stopPropagation()
    if (event.isComposing || !(event.ctrlKey || event.metaKey)) return
    if (event.key === 'Enter') {
      event.preventDefault()
      apply.click()
    } else if (['s', 'p', 'o', 'r', 'n', 'd'].includes(event.key.toLowerCase())) event.preventDefault()
  }
  display()
  dialog.showModal()
  text.focus()
  mask()
}
