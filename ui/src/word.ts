// A small WordprocessingML writer for the formats exposed in Written. Each DOCX
// is a standard OOXML package. No editor-specific copy of the prose is hidden in it.
import { strToU8, zipSync } from 'fflate'
import {
  articleTitle,
  articleTitleAt,
  columnCount,
  dropCap,
  dropCapSize,
  forPaper,
  hasGothicTitle,
  looks,
  templateKey,
  templates,
  titleAbove,
  type Columns,
  type Look,
  type Node,
} from './model.ts'

export const wns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
// Use identical limits on save and open so a file we create is readable here.
export const wordLimits = { compressed: 24 << 20, expanded: 32 << 20, paragraphs: 100000 }
const oversize =
  'This Word file would be too large to reopen. Split the document or save a Markdown copy.'
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const rels = 'http://schemas.openxmlformats.org/package/2006/relationships'
const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const types = 'application/vnd.openxmlformats-officedocument.wordprocessingml.'
const contentTypes =
  xml +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  ['document', 'numbering', 'styles']
    .map(
      (name) =>
        '<Override PartName="/word/' +
        name +
        '.xml" ContentType="' +
        types +
        (name === 'document' ? 'document.main' : name) +
        '+xml"/>',
    )
    .join('') +
  '</Types>'
function relationships(items: [string, string][]): string {
  return (
    xml +
    '<Relationships xmlns="' +
    rels +
    '">' +
    items
      .map(
        ([kind, part], i) =>
          '<Relationship Id="rId' +
          (i + 1) +
          '" Type="' +
          rel +
          '/' +
          kind +
          '" Target="' +
          part +
          '"/>',
      )
      .join('') +
    '</Relationships>'
  )
}
function escape(s: string) {
  // WordprocessingML uses XML 1.0. Never silently discard characters that
  // cannot be stored in its text nodes, even when they came from a paste.
  const invalid = /[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]/u.exec(s)
  if (invalid) {
    const code = invalid[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')
    throw Error(
      'Word can’t store the character U+' +
        code +
        '. Your draft is unchanged. Save a Markdown copy to keep the text.',
    )
  }
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\r', '&#13;')
}

// The two half-inch layouts are only used to recognize older Written files.
// Two-column files saved before 1.2.16 have 1.5-inch sides ('narrow'), and those
// from before 1.2.11 also split the last page evenly between the columns
// ('balanced'). Keep their exact format so that they still open in place.
export type WordLayout = 'left' | 'narrow' | 'balanced' | 'center' | 'legacy'
const fonts = (face: string) =>
  '<w:rFonts w:ascii="' + face + '" w:hAnsi="' + face + '" w:cs="' + face + '"/>'
function styles(doc: Node, layout: WordLayout, look: Look, opening?: Node) {
  const template = templateKey(doc.attrs?.template)
  const heading = look.headings[template]
  const body = templates[template].body
  const font = fonts(body)
  // Earlier mono documents name their one font once.
  const headingFont = body === heading ? '' : fonts(heading)
  const base =
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/>' +
    '<w:pPr><w:spacing w:after="160" w:line="288" w:lineRule="auto"/>' +
    (layout === 'legacy' ? '' : '<w:jc w:val="' + (layout === 'center' ? 'center' : 'left') + '"/>') +
    '</w:pPr><w:rPr>' +
    font +
    '<w:noProof/><w:sz w:val="22"/></w:rPr></w:style>'
  const headings = ['Title', 'Heading1', 'Heading2']
    .map(
      (id, i) =>
        '<w:style w:type="paragraph" w:styleId="' +
        id +
        '"><w:name w:val="' +
        ['Title', 'heading 1', 'heading 2'][i] +
        '"/>' +
        '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/>' +
        '<w:spacing w:before="' +
        (i ? 240 : 80) +
        '" w:after="160"/>' +
        (i ? '<w:outlineLvl w:val="' + (i - 1) + '"/>' : '') +
        '</w:pPr><w:rPr>' +
        headingFont +
        '<w:b/><w:sz w:val="' +
        [42, 31, 26][i] +
        '"/></w:rPr></w:style>',
    )
    .join('')
  const quote =
    '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/>' +
    '<w:next w:val="Normal"/><w:qFormat/><w:pPr>' +
    (layout === 'center'
      ? '<w:ind w:left="240" w:right="240"/>'
      : '<w:ind w:left="360" w:right="120"/>') +
    '</w:pPr></w:style>'
  // Records the setting even while the text has no letter to enlarge.
  const cap = doc.attrs?.dropCap
    ? '<w:style w:type="paragraph" w:styleId="DropCap"><w:name w:val="Drop Cap"/>' +
      '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/></w:style>'
    : ''
  // Only in files that use it, so that others keep their exact format.
  const gothic = hasGothicTitle(doc)
    ? '<w:style w:type="paragraph" w:styleId="GothicTitle"><w:name w:val="Gothic Title"/>' +
      '<w:basedOn w:val="Title"/><w:next w:val="Normal"/><w:qFormat/>' +
      '<w:pPr><w:spacing w:line="240" w:lineRule="auto"/></w:pPr><w:rPr>' +
      fonts(look.title.font) +
      `<w:b w:val="0"/><w:sz w:val="${Math.round(22 * look.title.size)}"/></w:rPr></w:style>`
    : ''
  // Use the original paragraph style as the base so that opening a Word
  // file restores the writer's exact choice, including a plain first line.
  const parent = opening?.type !== 'heading' ? 'Normal' : opening.attrs?.gothic ? 'GothicTitle' : 'Title'
  const article = opening
    ? '<w:style w:type="paragraph" w:styleId="ArticleTitle"><w:name w:val="Article Title"/>' +
      `<w:basedOn w:val="${parent}"/><w:next w:val="Normal"/><w:qFormat/>` +
      '<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="80" w:after="160" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr>' +
      fonts(articleTitle.font) +
      `<w:b w:val="0"/><w:sz w:val="${Math.round(22 * articleTitle.size)}"/></w:rPr></w:style>`
    : ''
  return (
    xml + '<w:styles xmlns:w="' + wns + '">' + base + headings + quote + cap + gothic + article + '</w:styles>'
  )
}

// The typeface of a Gothic title has one weight, which Word would smear to make
// it bold. There, bold is stored as the kind for Arabic and Hebrew letters only.
function run(n: Node, face = '', size = '', bold = '<w:b/>'): string {
  if (n.type === 'hardBreak') return '<w:r><w:br/></w:r>'
  if (n.type !== 'text') throw Error('This document contains unsupported inline formatting.')
  const attrs = (n.marks ?? [])
    .map((m) => {
      if (m.type === 'bold') return bold
      throw Error('This document contains an unsupported text style.')
    })
    .join('')
  const parts = escape(n.text ?? '')
    .split(/(\t|\n)/)
    .map((s) =>
      s === '\t'
        ? '<w:tab/>'
        : s === '\n'
          ? '<w:br/>'
          : s
            ? '<w:t xml:space="preserve">' + s + '</w:t>'
            : '',
    )
  const props = face + attrs + size
  return '<w:r>' + (props ? '<w:rPr>' + props + '</w:rPr>' : '') + parts.join('') + '</w:r>'
}

// Word keeps a drop cap in a small frame of its own, just before the rest of
// the paragraph. read.ts joins the two again.
function dropCapFrame(letter: Node, doc: Node) {
  const mono = templateKey(doc.attrs?.template) === 'mono'
  // The text is 11 points. Its lines are 1.2 times the height of the font.
  const ascent = mono ? 0.923 : 1.025
  const leading = 1.2 * (mono ? 1.231 : 1.3)
  const { size, raise } = dropCapSize(letter.text!, leading)
  // Word puts the baseline of an exact line four fifths of the way down.
  const position = Math.round(22 * (0.4 * leading - ascent + raise))
  return (
    '<w:p><w:pPr><w:pStyle w:val="DropCap"/><w:keepNext/>' +
    '<w:framePr w:dropCap="drop" w:lines="3" w:hSpace="60" w:wrap="around" w:vAnchor="text" w:hAnchor="text"/>' +
    `<w:spacing w:after="0" w:line="${Math.round(660 * leading)}" w:lineRule="exact"/>` +
    '<w:textAlignment w:val="baseline"/></w:pPr>' +
    run(
      letter,
      fonts(articleTitle.font),
      `<w:position w:val="${position}"/><w:sz w:val="${Math.round(22 * size)}"/>`,
    ) +
    '</w:p>'
  )
}

type List = { ordered: boolean; start: number; depth: number }
function numbering(lists: List[]) {
  const ids = lists
    .map((list, index) => {
      const indent = (list.depth + 1) * 500
      const value = list.ordered ? '%' + (list.depth + 1) + '.' : '•'
      return (
        '<w:abstractNum w:abstractNumId="' +
        index +
        '"><w:multiLevelType w:val="multilevel"/>' +
        '<w:lvl w:ilvl="' +
        list.depth +
        '"><w:start w:val="' +
        list.start +
        '"/><w:numFmt w:val="' +
        (list.ordered ? 'decimal' : 'bullet') +
        '"/>' +
        '<w:lvlText w:val="' +
        value +
        '"/><w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="' +
        indent +
        '"/></w:tabs>' +
        '<w:ind w:left="' +
        indent +
        '" w:hanging="320"/></w:pPr></w:lvl></w:abstractNum>'
      )
    })
    .join('')
  const nums = lists
    .map((_, i) => '<w:num w:numId="' + (i + 1) + '"><w:abstractNumId w:val="' + i + '"/></w:num>')
    .join('')
  return xml + '<w:numbering xmlns:w="' + wns + '">' + ids + nums + '</w:numbering>'
}

// A continuous section below the title allows Word to flow the body into
// real newspaper columns. The document remains a single stream of text.
function section(columns: Columns, continuous: boolean, layout: WordLayout, wide: boolean) {
  const margin = layout === 'center' || layout === 'legacy' ? 720 : 2160 // twips
  const side = wide ? 675 : margin // 45 CSS pixels
  return (
    '<w:sectPr>' +
    (continuous ? '<w:type w:val="continuous"/>' : '') +
    '<w:pgSz w:w="12240" w:h="15840"/>' +
    `<w:pgMar w:top="${margin}" w:right="${side}" w:bottom="720" w:left="${side}" w:header="360" w:footer="360" w:gutter="0"/>` +
    '<w:cols w:num="' +
    columns +
    '" w:space="360" w:equalWidth="1"/></w:sectPr>'
  )
}
function documentBody(doc: Node, layout: WordLayout, look: Look) {
  const columns = columnCount(doc)
  const above = titleAbove(doc, look.belowEmpty)
  const title = doc.content?.[above]
  const spanTitle = Boolean(title && doc.content!.length > above + 1)
  // The title above two columns has the same sides as they do.
  const wide = columns === 2 && layout === 'left'
  const cap = dropCap(doc)
  const lists: List[] = []
  let paragraphs = ''
  let paragraphCount = 0
  function emit(n: Node, quote = false, depth = 0, num = 0, continuation = false) {
    let children = n.content ?? []
    switch (n.type) {
      case 'doc':
        for (const child of children) emit(child)
        return
      case 'blockquote':
        for (const child of children) emit(child, true, depth, num, continuation)
        return
      case 'bulletList':
      case 'orderedList': {
        if (depth > 8)
          throw Error('Word supports nine list levels. Reduce the list indentation before saving.')
        const id = lists.push({
          ordered: n.type === 'orderedList',
          start: Math.max(1, Math.trunc(Number(n.attrs?.start) || 1)),
          depth,
        })
        for (const item of children) {
          for (const [i, part] of (item.content ?? []).entries()) {
            const sub = part.type === 'orderedList' || part.type === 'bulletList'
            emit(part, quote, sub ? depth + 1 : depth, id, i > 0 && !sub)
          }
        }
        return
      }
      case 'paragraph':
      case 'heading':
        break
      default:
        throw Error('An unsupported block was found. Copy your text before closing.')
    }
    if (cap && n === doc.content![cap.block]) {
      const [first, ...rest] = children
      paragraphs += dropCapFrame({ ...first, text: cap.text }, doc)
      paragraphCount++
      const text = first.text!.slice(cap.text.length)
      children = text ? [{ ...first, text }, ...rest] : rest
    }
    if (++paragraphCount > wordLimits.paragraphs) throw Error(oversize)
    const style = n.attrs?.articleTitle
      ? 'ArticleTitle'
      : n.type === 'heading'
        ? n.attrs?.gothic
          ? 'GothicTitle'
          : ['Title', 'Heading1', 'Heading2'][Number(n.attrs?.level) - 1]
        : quote
          ? 'Quote'
          : 'Normal'
    let props = '<w:pStyle w:val="' + style + '"/>'
    if (num && !continuation)
      props += '<w:numPr><w:ilvl w:val="' + depth + '"/><w:numId w:val="' + num + '"/></w:numPr>'
    if (continuation) props += '<w:ind w:left="' + (depth + 1) * 500 + '"/>'
    // Above two columns, a Gothic title stands in the middle. Alone in the
    // document it has no section of its own, only the left column.
    if (spanTitle && n === title && n.attrs?.gothic) props += '<w:jc w:val="center"/>'
    if (spanTitle && n === title) props += section(1, false, layout, wide)
    paragraphs += '<w:p><w:pPr>' + props + '</w:pPr>' + children.map((child) => run(child, '', '', n.attrs?.gothic ? '<w:bCs/>' : '<w:b/>')).join('') + '</w:p>'
  }
  emit(doc)
  // A continuous break after the last paragraph makes Word even out the two
  // columns. Without one, the text fills the left column before the right.
  const balanced = columns === 2 && layout !== 'left' && layout !== 'narrow'
  if (balanced) {
    const end = paragraphs.lastIndexOf('</w:pPr>')
    if (end >= 0)
      paragraphs = paragraphs.slice(0, end) + section(2, spanTitle, layout, wide) + paragraphs.slice(end)
  }
  const body =
    xml +
    '<w:document xmlns:w="' +
    wns +
    '"><w:body>' +
    paragraphs +
    section(columns, balanced || spanTitle, layout, wide) +
    '</w:body></w:document>'
  return { body, nums: numbering(lists) }
}

export function parts(
  doc: Node,
  layout: WordLayout = 'left',
  look = looks[0],
): Record<string, string> {
  const at = look.automatic ? articleTitleAt(doc.content ?? []) : -1
  const { body, nums } = documentBody(forPaper(doc, at), layout, look)
  return {
    '[Content_Types].xml': contentTypes,
    '_rels/.rels': relationships([['officeDocument', 'word/document.xml']]),
    'word/_rels/document.xml.rels': relationships([
      ['styles', 'styles.xml'],
      ['numbering', 'numbering.xml'],
    ]),
    'word/document.xml': body,
    'word/numbering.xml': nums,
    'word/styles.xml': styles(doc, layout, look, doc.content?.[at]),
  }
}
export function encodeWord(doc: Node): Uint8Array {
  const files = Object.entries(parts(doc)).map(([name, contents]) => [name, strToU8(contents)])
  if (files.reduce((n, [, data]) => n + data.length, 0) > wordLimits.expanded) throw Error(oversize)
  const output = zipSync(Object.fromEntries(files), { level: 5 })
  if (output.length > wordLimits.compressed) throw Error(oversize)
  return output
}
