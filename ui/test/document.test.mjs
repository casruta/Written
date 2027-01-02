import test from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync, strFromU8 } from 'fflate'
import {
  articleTitle,
  articleTitleAt,
  dropCap,
  forPaper,
  fromPlainText,
  fresh,
  gothicTitle,
  looks,
  serialize,
  suggestedTitle,
  titleAbove,
  migrateDraft,
} from '../src/model.ts'
import { parts, encodeWord, wordLimits } from '../src/word.ts'
import { readFileSync } from 'node:fs'
import { decodeText, decodeWord } from '../src/read.ts'

const text = (text, ...marks) => ({ type: 'text', text, marks: marks.map((type) => ({ type })) })
const paragraph = (...content) => ({ type: 'paragraph', content })
const item = (...content) => ({ type: 'listItem', content })
const doc = (...content) => ({ type: 'doc', content })
const example = doc(
  { type: 'heading', attrs: { level: 1 }, content: [text('Down by the sea')] },
  paragraph(
    text('Café <3 & '),
    text('spring', 'bold'),
    text(' air'),
    { type: 'hardBreak' },
    text('Après'),
  ),
  { type: 'blockquote', content: [paragraph(text('Every year.'))] },
  { type: 'bulletList', content: [item(paragraph(text('One'))), item(paragraph(text('Two')))] },
  { type: 'orderedList', attrs: { start: 4 }, content: [item(paragraph(text('The fourth')))] },
)

test('clean new documents have independent undo inputs', () => {
  const a = fresh(),
    b = fresh()
  a.doc.content.length = 0
  assert.deepEqual(b.doc.content, [{ type: 'paragraph' }])
  assert.equal(b.dirty, false)
})
test('plain text preserves international text, line breaks, paragraphs and ordering', () => {
  const expected =
    'Down by the sea\nCafé <3 & spring air\nAprès\nEvery year.\n• One\n• Two\n4. The fourth'
  assert.equal(serialize(example), expected)
  assert.equal(serialize(fromPlainText('﻿One\r\n\r\n二\nThree')), 'One\n\n二\nThree')
})
test('Markdown preserves raw punctuation and only adds explicit formatting', () => {
  const md = serialize(example, true)
  assert.ok(md.includes('# Down by the sea'))
  assert.ok(md.includes('Café <3 & **spring** air\nAprès'))
  assert.ok(md.includes('> Every year.'))
  assert.ok(md.includes('- One\n- Two'))
  assert.ok(md.endsWith('4. The fourth'))
  const literal = '  {{ example }} <span> & ... -- !?! *x*  \n\n# title\n- task\n1. raw\n> x\n'
  assert.equal(serialize(fromPlainText(literal), true), literal)
  const lineBreak = doc(paragraph(text('... '), { type: 'hardBreak' }, text('i -- e\u0301')))
  assert.equal(serialize(lineBreak, true), '... \ni -- e\u0301')
})
test('Word preserves Unicode and signals unrepresentable characters before saving', () => {
  const raw = 'i  am 😄 ... e\u0301 / “字” --\r?!'
  const word = parts(doc(paragraph(text(raw))))
  assert.ok(word['word/document.xml'].includes(raw.replace('\r', '&#13;')))
  assert.ok(word['word/styles.xml'].includes('<w:noProof/>'))
  for (const ch of ['\u0001', '\u000c', '\uffff', '\ufffe']) {
    const input = doc(paragraph(text('first' + ch + 'last')))
    assert.throws(() => encodeWord(input), /Word can’t store.*Markdown/)
    assert.equal(serialize(input, true), 'first' + ch + 'last')
  }
})
test('Word package has ordinary styles and no hidden text, external resources or macros', () => {
  const bytes = encodeWord(example)
  const files = unzipSync(bytes)
  const canonical = parts(example)
  assert.deepEqual(Object.keys(files).sort(), Object.keys(canonical).sort())
  for (const [key, bytes] of Object.entries(files)) {
    assert.equal(strFromU8(bytes), canonical[key])
    assert.ok(!canonical[key].includes('TargetMode="External"'))
    if (key !== 'word/document.xml') assert.ok(!canonical[key].includes('Down by the sea'))
  }
  assert.match(parts(example)['word/styles.xml'], /w:ascii="Fira Code"/)
  assert.doesNotMatch(canonical['word/styles.xml'], /Georgia|Calibri|<w:i\/|<w:u /)
  assert.match(canonical['word/document.xml'], /<w:cols w:num="1"/)
  assert.match(
    canonical['word/document.xml'],
    /<w:pgMar w:top="2160" w:right="2160" w:bottom="720" w:left="2160"/,
  )
  assert.match(canonical['word/document.xml'], /Café &lt;3 &amp;/)
  assert.match(canonical['word/numbering.xml'], /w:start w:val="4"/)
})
test('Word aligns at the left margin and preserves content from both previous layouts', () => {
  const current = parts(example)
  const legacy = parts(example, 'legacy')
  const centered = parts(example, 'center')
  const styles = current['word/styles.xml']
  assert.match(styles.split('</w:style>')[0], /<w:jc w:val="left"\/>/)
  assert.equal(styles.match(/<w:basedOn w:val="Normal"\/>/g).length, 4)
  assert.doesNotMatch(styles, /w:val="center"/)
  assert.doesNotMatch(legacy['word/styles.xml'], /<w:jc /)
  assert.match(centered['word/styles.xml'], /<w:jc w:val="center"\/>/)
  for (const previous of [legacy, centered]) {
    assert.equal(
      current['word/document.xml'].replaceAll('="2160"', '="720"'),
      previous['word/document.xml'],
    )
    assert.equal(current['word/numbering.xml'], previous['word/numbering.xml'])
  }
})
test('templates affect only Word styles and leave every typed character intact', () => {
  const plain = serialize(example)
  const markdown = serialize(example, true)
  const mono = parts(example)
  for (const [template, heading, body] of [
    ['mono', 'Fira Sans', 'Fira Code'],
    ['essay', 'Libre Franklin', 'IBM Plex Serif'],
    ['brief', 'Newsreader', 'IBM Plex Sans'],
    ['unrecognized', 'Fira Sans', 'Fira Code'],
  ]) {
    const sample = { ...example, attrs: { template } }
    const pkg = parts(sample)
    assert.equal(serialize(sample), plain)
    assert.equal(serialize(sample, true), markdown)
    for (const file of Object.keys(mono)) {
      if (file !== 'word/styles.xml') assert.equal(pkg[file], mono[file])
    }
    const styles = pkg['word/styles.xml']
    const fonts = [...styles.matchAll(/w:ascii="([^"]+)"/g)].map(([, face]) => face)
    assert.deepEqual(fonts, [body, heading, heading, heading, articleTitle.font])
  }
})
test('nested list indentation survives Word and Markdown export', () => {
  const inner = { type: 'orderedList', content: [item(paragraph(text('Two')))] }
  const nested = doc({ type: 'bulletList', content: [item(paragraph(text('One')), inner)] })
  assert.match(parts(nested)['word/document.xml'], /w:ilvl w:val="1"/)
  assert.match(serialize(nested, true), /  1\. Two/)
})
test('unsupported blocks are never silently dropped', () => {
  assert.throws(() => encodeWord(doc({ type: 'unknown' })), /unsupported/)
  assert.throws(() => encodeWord(doc(paragraph(text('note', 'unknown')))), /unsupported/)
})
test('Word export cannot silently exceed the reader’s paragraph limit', () => {
  const long = { type: 'doc', content: Array(wordLimits.paragraphs + 1).fill(paragraph()) }
  assert.throws(() => encodeWord(long), /too large to reopen/)
})
test('unreadable files, overlarge archives, and invalid encodings fail clearly', () => {
  assert.throws(() => decodeWord(new Uint8Array([12, 34])), /readable/)
  assert.throws(() => decodeWord(new Uint8Array(24 * 1024 * 1024 + 1)), /large/)
  assert.equal(decodeText(new Uint8Array([255, 254, 65, 0])), 'A')
  assert.throws(() => decodeText(new Uint8Array([0, 253, 0])), /UTF-8/)
})
test('suggestions use the first text and a safe fallback', () => {
  assert.equal(suggestedTitle(fresh().doc), 'Untitled')
  assert.equal(suggestedTitle(example), 'Down by the sea')
  assert.equal(suggestedTitle(fromPlainText('How: why?')), 'How why')
})

test('two-column Word files span only the leading title, then flow continuously', () => {
  const paper = { ...example, attrs: { columns: 2 } }
  const body = parts(paper)['word/document.xml']
  assert.deepEqual(
    [...body.matchAll(/<w:cols w:num="(\d+)"/g)].map((m) => m[1]),
    ['1', '2'],
  )
  assert.equal(body.split('<w:type w:val="continuous"/>').length - 1, 1)
  // The title and the columns below it share the 45-pixel sides.
  const margins = '<w:pgMar w:top="2160" w:right="675" w:bottom="720" w:left="675"'
  assert.equal(body.split(margins).length - 1, 2)
  const single = parts(example)['word/document.xml']
  assert.match(single, /<w:pgMar w:top="2160" w:right="2160" w:bottom="720" w:left="2160"/)
  // Files from before 1.2.16 differ only in their sides.
  assert.equal(body.replaceAll('="675"', '="2160"'), parts(paper, 'narrow')['word/document.xml'])
  assert.equal(serialize(paper, true), serialize(example, true))
  const noTitle = { ...fromPlainText('First paragraph'), attrs: { columns: 2 } }
  const simple = parts(noTitle)['word/document.xml']
  assert.match(simple, /<w:cols w:num="2"/)
  assert.doesNotMatch(simple, /<w:cols w:num="1"/)
  // A continuous break would make Word split the text evenly.
  assert.doesNotMatch(simple, /continuous/)
})
test('earlier drafts preserve words, bold and cursor positions without obsolete marks', () => {
  const old = doc(paragraph(text('First', 'italic', 'bold'), text(' second.', 'underline')))
  const plain = serialize(old)
  assert.ok(migrateDraft(old))
  assert.equal(serialize(old), plain)
  assert.equal(serialize(old, true), '**First** second.')
  assert.equal(old.attrs.columns, 1)
  assert.equal(migrateDraft(old), false)
  assert.doesNotMatch(parts(old)['word/document.xml'], /<w:i\/|<w:u /)
})
test('the first line shares the drop cap face and leaves the words and block types alone', () => {
  const draft = fromPlainText('\n   \nWinter ferry\nSilver water.\nLast paragraph.', true)
  draft.attrs.columns = 2
  const before = structuredClone(draft)
  assert.equal(articleTitleAt(draft.content), 2)
  const paper = forPaper(draft)
  assert.equal(titleAbove(paper), 2)
  assert.equal(paper.content[2].attrs.articleTitle, true)
  assert.deepEqual(dropCap(paper), { block: 3, text: 'S' })
  const word = parts(draft)
  assert.match(word['word/styles.xml'], /w:styleId="ArticleTitle".*w:basedOn w:val="Normal".*w:ascii="Manufacturing Consent".*w:sz w:val="62"/)
  assert.match(word['word/document.xml'], /w:val="ArticleTitle".*w:jc w:val="center".*Winter ferry.*w:dropCap="drop".*>S<.*>ilver water\.</)
  assert.deepEqual(draft, before)
  assert.equal(serialize(draft, true), '\n   \nWinter ferry\nSilver water.\nLast paragraph.')
  for (const look of looks.slice(1)) {
    const old = parts(draft, 'left', look)
    assert.doesNotMatch(old['word/styles.xml'], /ArticleTitle/)
    assert.match(old['word/document.xml'], /w:dropCap="drop".*>W<.*>inter ferry</)
  }
  for (const block of [example.content[2], example.content[3], example.content[4]]) {
    const structured = doc(block, paragraph(text('Later')))
    assert.equal(forPaper(structured), structured)
  }
  assert.equal(articleTitleAt(fresh().doc.content), -1)
  assert.equal(dropCap(forPaper(fromPlainText('Title only', true))), undefined)
  const placeholder = { type: 'heading', attrs: { level: 1 } }
  const older = { ...draft, content: [placeholder, ...draft.content] }
  assert.equal(titleAbove(older), 0)
  assert.equal(titleAbove(forPaper(older)), 3)
  assert.deepEqual(dropCap(forPaper(older)), { block: 4, text: 'S' })
})
test('a Gothic title has its own Word style and keeps the typed signs in Markdown', () => {
  const title = (gothic) => ({ type: 'heading', attrs: { level: 1, gothic }, content: [text('MY ESSAY')] })
  const essay = doc(title(true), paragraph(text('Text')))
  assert.equal(serialize(essay, true), '## MY ESSAY\nText')
  assert.equal(serialize(essay), 'MY ESSAY\nText')
  const word = parts(essay)
  assert.match(word['word/document.xml'], /<w:pStyle w:val="ArticleTitle"\/>.*MY ESSAY/)
  assert.match(word['word/styles.xml'], /w:styleId="ArticleTitle".*w:basedOn w:val="GothicTitle"/)
  const later = parts(doc(paragraph(text('First')), title(true)))
  assert.match(later['word/document.xml'], /<w:pStyle w:val="GothicTitle"\/>.*MY ESSAY/)
  assert.ok(word['word/styles.xml'].includes('w:ascii="' + gothicTitle.font + '"'))
  // A regular title retains its original style underneath the article title.
  const ordinary = doc(title(false), paragraph(text('Text')))
  assert.doesNotMatch(parts(ordinary)['word/styles.xml'], /Gothic/)
  assert.match(parts(ordinary)['word/styles.xml'], /w:styleId="ArticleTitle".*w:basedOn w:val="Title"/)
  assert.equal(serialize(ordinary, true), '# MY ESSAY\nText')
  // Above two columns it is centered.
  const centered = (doc) => parts({ ...doc, attrs: { columns: 2 } })['word/document.xml'].includes('<w:jc w:val="center"/><w:sectPr>')
  assert.ok(centered(essay) && centered(ordinary))
  assert.doesNotMatch(parts({ ...doc(title(true)), attrs: { columns: 2 } })['word/document.xml'], /<w:jc /)
  assert.doesNotMatch(word['word/document.xml'], /<w:jc /)
  // Empty lines may come before it. Older files only spanned a Gothic title there.
  const below = (...before) => ({ ...doc(...before, ...essay.content), attrs: { columns: 2 } })
  assert.equal(titleAbove(below(paragraph(), paragraph(text(' ')))), 2)
  assert.ok(centered(below(paragraph())))
  assert.equal(titleAbove(below(paragraph(text('By me')))), -1)
  assert.equal(titleAbove({ ...doc(paragraph(), title(false)), attrs: { columns: 2 } }), -1)
  assert.ok(centered(doc(paragraph(), title(false), paragraph(text('Text')))))
  assert.equal(titleAbove(doc(title(true))), -1)
  // In a quote, its style is still defined. Bold is kept without thickening it.
  const quoted = doc({ type: 'blockquote', content: [title(true)] })
  assert.match(parts(quoted)['word/styles.xml'], /GothicTitle/)
  const bold = doc({ ...title(true), content: [text('MY', 'bold'), text(' ESSAY')] })
  assert.match(parts(bold)['word/document.xml'], /<w:bCs\/>/)
  assert.doesNotMatch(parts(bold)['word/document.xml'], /<w:b\/>/)
  // The screen, PDF and Word name the same typeface and size.
  const source = (path) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
  const rule = /h1\.gothic \{([^}]*)\}/.exec(source('ui/src/written.css'))[1]
  assert.ok(rule.includes(`font-family: '${gothicTitle.font}'`))
  assert.ok(rule.includes(`font-size: ${gothicTitle.size}em`))
  assert.ok(source('internal/paper/layout.go').includes(`gothicSize, gothicStep = ${gothicTitle.size}, `))
  const article = /\.article-title \{([^}]*Manufacturing[^}]*)\}/.exec(source('ui/src/written.css'))[1]
  assert.ok(article.includes(`font-family: '${articleTitle.font}'`))
  assert.ok(article.includes(`font-size: ${articleTitle.size}em`))
  assert.ok(source('internal/paper/layout.go').includes(`articleSize, articleStep = ${articleTitle.size}, `))
})
test('the drop cap opens the first text below the headings, if it starts with a letter', () => {
  const find = (...content) => dropCap({ ...doc(...content), attrs: { dropCap: true } })
  const title = { type: 'heading', attrs: { level: 1 }, content: [text('Title')] }
  assert.equal(dropCap(doc(paragraph(text('Off')))), undefined)
  assert.deepEqual(find(paragraph(text('One'))), { block: 0, text: 'O' })
  assert.deepEqual(find(title, paragraph(), paragraph(text('“Łódź”'))), { block: 2, text: '“Ł' })
  assert.deepEqual(find(paragraph(text('I’m here'))), { block: 0, text: 'I' })
  for (const start of ['1984', '\tTab', ' space', 'e\u0301t', '字', '-- dash', 'Ŋ'])
    assert.equal(find(paragraph(text(start))), undefined, start)
  assert.equal(find(paragraph(), example.content[3], paragraph(text('After'))), undefined)
  assert.equal(find(title), undefined)
})
test('Word stores the drop cap in one standard frame and keeps every character', () => {
  const capped = { ...example, attrs: { dropCap: true } }
  const body = parts(capped)['word/document.xml']
  assert.equal(body.split('<w:framePr w:dropCap="drop" w:lines="3"').length - 1, 1)
  assert.match(body, /w:ascii="Manufacturing Consent"[^>]*\/><w:position [^>]*\/><w:sz [^>]*\/><\/w:rPr><w:t xml:space="preserve">C<\/w:t>/)
  const letters = (xml) => [...xml.matchAll(/<w:t [^>]*>([^<]*)/g)].map((m) => m[1]).join('')
  assert.equal(letters(body), letters(parts(example)['word/document.xml']))
  assert.equal(serialize(capped, true), serialize(example, true))
  assert.equal(parts(capped)['word/numbering.xml'], parts(example)['word/numbering.xml'])
  // The setting is saved even when there is no letter to enlarge.
  const number = { ...doc(paragraph(text('1984'))), attrs: { dropCap: true } }
  assert.doesNotMatch(parts(number)['word/document.xml'], /framePr/)
  assert.match(parts(number)['word/styles.xml'], /w:styleId="DropCap"/)
  assert.doesNotMatch(parts(example)['word/styles.xml'], /DropCap/)
})
