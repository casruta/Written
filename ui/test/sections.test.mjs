import test from 'node:test'
import assert from 'node:assert/strict'
import { getSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { AllSelection, EditorState, TextSelection } from '@tiptap/pm/state'
import { history, undo, redo } from '@tiptap/pm/history'
import { checkpoint, current, replacement, restoreLayers, sectionFor, track, words } from '../src/sections.ts'

const schema = getSchema([StarterKit])
const para = (text, bold = false) => schema.node('paragraph', null,
  schema.text(text, bold ? [schema.marks.bold.create()] : []))
const heading = text => schema.node('heading', { level: 2 }, schema.text(text))
function fixture(...blocks) {
  const book = { sections: [] }
  let state = EditorState.create({ doc: schema.node('doc', null, blocks), plugins: [history()] })
  function dispatch(tr) {
    track(book, tr)
    state = state.apply(tr)
  }
  function create(from, to = from, underHeading = false) {
    dispatch(state.tr.setSelection(TextSelection.create(state.doc, from, to)))
    const section = sectionFor(state, book, underHeading)
    checkpoint(state.doc, section)
    return section
  }
  function use(s, value) {
    const i = typeof value === 'number' ? value :
      s.versions.push({text: value, name: '', locked: false}) - 1
    dispatch(replacement(state, s, i))
    Object.assign(s.versions[i], {locked: true, slice: state.doc.slice(s.from, s.to).toJSON()})
  }
  return { get state() { return state }, create, dispatch, use, book }
}

test('Select All redrafts the text and restores the original paragraphs and marks', () => {
  for (const blocks of [[para('First', true)], [para('First', true), para('Second')]]) {
    const f = fixture(...blocks)
    const original = f.state.doc
    f.dispatch(f.state.tr.setSelection(new AllSelection(original)))
    const s = sectionFor(f.state, f.book, false)
    assert.equal(s.from, 1)
    assert.equal(s.to, original.content.size - 1)
    checkpoint(original, s)
    f.use(s, 'Changed')
    assert.equal(f.state.doc.textContent, 'Changed')
    f.use(s, 0)
    assert.ok(f.state.doc.eq(original))
  }
})

test('independent sections, exact restoration, undo, redo and recovery', () => {
  const f = fixture(para('Before'), para('Old', true), para('After'))
  const a = f.create(10), b = f.create(14)
  f.use(a, 'A much longer\nreplacement')
  assert.equal(words(f.state.doc, b), 'After')
  f.use(b, 'Third')
  undo(f.state, f.dispatch)
  assert.equal(current(f.state.doc, b), 0)
  assert.equal(current(f.state.doc, a), 1)
  redo(f.state, f.dispatch)
  f.use(a, 0)
  assert.equal(f.state.doc.child(1).eq(para('Old', true)), true)
  assert.equal(words(f.state.doc, b), 'Third')
  const book = restoreLayers(f.state.doc, JSON.parse(JSON.stringify(f.book)))
  assert.equal(book.sections.length, 2)
  assert.equal(current(f.state.doc, book.sections[1]), 1)
})

test('mid-paragraph selection excludes its neighbours, maps edits and blocks overlaps', () => {
  const f = fixture(para('First middle last.'))
  const s = f.create(7, 13)
  assert.throws(() => f.create(6, 10), /overlaps/)
  f.dispatch(f.state.tr.insertText('Start. ', 1))
  f.use(s, 'revised')
  assert.equal(f.state.doc.textContent, 'Start. First revised last.')
  f.use(s, 0)
  assert.equal(f.state.doc.textContent, 'Start. First middle last.')
  f.dispatch(f.state.tr.delete(s.from, s.to).setMeta('uiEvent', 'cut'))
  assert.ok(s.detached)
  assert.throws(() => f.use(s, 0))
  f.dispatch(f.state.tr.insertText('middle', 1).setMeta('uiEvent', 'paste'))
  assert.equal(s.detached, false)
  assert.equal(s.from, 1)
})

test('heading rewrites stop at next heading and do not touch its words', () => {
  const f = fixture(heading('First'), para('One'), para('Two'), heading('Next'), para('Three'))
  const s = f.create(1, 1, true)
  assert.equal(s.last, 'One\nTwo')
  f.use(s, 'New')
  assert.equal(f.state.doc.textBetween(0, f.state.doc.content.size, '|'), 'First|New|Next|Three')
  f.use(s, 0)
  assert.equal(s.last, 'One\nTwo')
  const saved = structuredClone(f.book)
  saved.sections[0].last = 'no match'
  assert.ok(restoreLayers(f.state.doc, saved).sections[0].detached)
})

test('a detached passage never binds to an unrelated later occurrence', () => {
  const f = fixture(para('and more'))
  const s = f.create(1, 4)
  f.dispatch(f.state.tr.delete(1, 4))
  f.dispatch(f.state.tr.insertText('and', 3))
  assert.equal(s.detached, true)
  assert.throws(() => f.use(s, 0))
})


test('redraft preserves exact intentional paragraph breaks without extra empty blocks', () => {
  for (const [draft, expected] of [
    ['First', ['First']],
    ['First\nSecond', ['First', 'Second']],
    ['First\n\nSecond', ['First', '', 'Second']],
  ]) {
    const f = fixture(para('Before'), para('Original'), para('After'))
    const s = f.create(10)
    f.use(s, draft)
    const texts = []
    f.state.doc.forEach(node => texts.push(node.textContent))
    assert.deepEqual(texts, ['Before', ...expected, 'After'])
    assert.equal(words(f.state.doc, s), draft)
    undo(f.state, f.dispatch)
    assert.equal(f.state.doc.textBetween(0, f.state.doc.content.size, '\n'), 'Before\nOriginal\nAfter')
    redo(f.state, f.dispatch)
    assert.equal(words(f.state.doc, s), draft)
  }
})
