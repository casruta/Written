// Older WebView2 engines cannot wrap a column set into another row. Keep the
// editable document in one piece: fill the first screen from the left, then
// let the two columns grow vertically if the article outgrows that spread.
export function fitColumnFlow() {
  const host = document.getElementById('editor')
  const scroll = document.getElementById('scroll')
  const text = host?.querySelector<HTMLElement>('.tiptap')
  if (!host || !scroll || !text) return

  const style = getComputedStyle(text)
  if (style.columnCount !== '2' || style.getPropertyValue('column-wrap') === 'wrap') {
    host.removeAttribute('data-column-flow')
    return
  }

  const offset = scroll.scrollTop
  const top = text.getBoundingClientRect().top - scroll.getBoundingClientRect().top + offset
  const height = Math.max(260, Math.floor(scroll.clientHeight - top - 8))

  // A long article that already needs a taller pair can stay in its natural
  // balanced height. Otherwise try an explicit height so auto column fill
  // starts the right side only when the left is full. Do not rebalance a
  // short article on every keystroke.
  if (!host.hasAttribute('data-column-flow') && text.offsetHeight > height) return
  const size = height + 'px'
  if (host.style.getPropertyValue('--column-flow-height') !== size)
    host.style.setProperty('--column-flow-height', size)
  if (!host.hasAttribute('data-column-flow')) host.setAttribute('data-column-flow', '')
  // A long article, unbreakable block or spanning draft can force an extra
  // column. Never leave text off the right edge in that case.
  if (text.scrollWidth > text.clientWidth + 2) host.removeAttribute('data-column-flow')
  if (scroll.scrollTop !== offset) scroll.scrollTop = offset
}
