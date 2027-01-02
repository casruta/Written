// Package paper lays out the same ProseMirror document used for Word and
// Markdown. All coordinates are in points on US Letter paper.
package paper

import (
	"errors"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"
)

const (
	pageWidth    = 612
	pageHeight   = 792
	margin       = 108   // the top, and the sides of one column
	wideMargin   = 33.75 // the sides of two columns, 45 CSS pixels
	bottomMargin = 36
	gap          = 18
	bodySize     = 11
	// The two Fira Code faces have the same 1200/1950 em character advance.
	cell = 1200.0 / 1950
)

var errContent = errors.New("This document includes content Written cannot put in a PDF.")
var errLarge = errors.New("This document is too large for a direct PDF. Use Print to PDF instead.")
var ErrGlyph = errors.New("A character requires a system font.")

type node struct {
	Type  string
	Attrs struct {
		Columns, Level, Start         int
		Template                      string
		DropCap, Gothic, ArticleTitle bool
		// Where each line of a paragraph starts, counted in UTF-16 units as in
		// the editor, and the column of the document that it falls in. The editor
		// adds these so that the PDF breaks lines and pages where print does.
		Flow [][2]int
	}
	Text    string
	Marks   []struct{ Type string }
	Content []node
}
type glyph struct {
	ch                         rune
	bold, gothic, articleTitle bool
	tab                        bool // the first of the four spaces that stand for a tab
}

// dropCap is a large Gothic first letter beside the first three lines.
type dropCap struct {
	text              string
	size, width, drop float64
}

const capLines = 3

// The titles of written.css, in ems of the body text and of their own size.
const gothicSize, gothicStep = 2.5, 1.12
const articleSize, articleStep = 2.8, 1.1

type line struct {
	chars                             []glyph
	size, step, before, after, indent float64
	marker                            string
	quoted, keepNext                  bool
	cap                               *dropCap
	column                            int // set only when the editor sent the flow
}

// The spacing of the print rules in written.css, in ems of the text they
// apply to. Vertical margins that meet collapse into the larger of the two.
type style struct {
	step, titleSize, titleStep float64
	tracking, headTracking     float64
}

func styleFor(template string) style {
	switch template {
	case "essay":
		return style{1.54, 1.95, 1.12, 0, -.025}
	case "brief":
		return style{1.54, 2.25, 1.12, 0, -.015}
	}
	return style{1.45, 2.05, 1.12, .008, -.015}
}

func markerWidth(label string) float64 {
	return float64(utf8.RuneCountInString(label)+1) * cell * bodySize
}

// The same letters as in ui/src/model.ts, which explains the numbers below.
var opening = regexp.MustCompile(`^(["'“‘«]?[A-Za-zÀ-ÖØ-öø-ĥĨ-ňŌ-ťŨ-ſ])(?:\PM|$)`)

func words(n node) string {
	text := n.Text
	for _, c := range n.Content {
		text += words(c)
	}
	return text
}

// empty reports whether a block shows no words, by the rules of trim() in the
// editor.
func empty(n node) bool {
	return strings.TrimFunc(words(n), func(r rune) bool {
		return r == '\ufeff' || r != '\u0085' && unicode.IsSpace(r)
	}) == ""
}

// findCap returns the block that opens with a drop cap and its letter.
func findCap(doc node) (int, string) {
	if !doc.Attrs.DropCap {
		return -1, ""
	}
	for i, n := range doc.Content {
		if n.Type == "heading" || empty(n) {
			continue
		}
		if n.Type == "paragraph" && len(n.Content) > 0 && n.Content[0].Type == "text" {
			if found := opening.FindStringSubmatch(n.Content[0].Text); found != nil {
				return i, found[1]
			}
		}
		break
	}
	return -1, ""
}

// titleAbove returns the place of the title that has the full width, or -1. In
// two columns, only empty lines may come before a Gothic one. The same rule is
// in ui/src/model.ts.
func titleAbove(doc node) int {
	for i, n := range doc.Content {
		if n.Type == "heading" && empty(n) {
			continue
		}
		if n.Type == "heading" && n.Attrs.Level == 1 && (i == 0 || doc.Attrs.Columns == 2 && n.Attrs.Gothic) {
			return i
		}
		if n.Type != "paragraph" || !empty(n) {
			break
		}
	}
	return -1
}

// Letters with a long tail, and letters with an accent on top.
const (
	tails   = "FSYgjpqyÇÝßçýþÿĄąĘęĝğġĢģĮįĳĵĶĻŅņŖŗŚŜŞşŠŢţŲųŶŷŸ"
	accents = "ÀÁÂÃÄÅÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝĀĂĆĈĊČĎĒĔĖĚĜĞĠĤĥĨĪĬİĴĹĺľŃŇŌŎŐŔŘŚŜŠŤŨŪŬŮŰŴŶŸŹŻŽ"
)

func (f *flow) measureCap(text string, leading float64) *dropCap {
	height := (capLines-1)*leading + 0.7*bodySize
	top := 0.64
	if strings.ContainsAny(text, accents) {
		top = 0.9
	}
	c := &dropCap{text: text, size: height / top, drop: (capLines - 1) * leading}
	if strings.ContainsAny(text, tails) {
		c.size = (height + 0.5*bodySize) / (top + 0.22)
		c.drop -= height - top*c.size
	}
	for _, ch := range text {
		c.width += f.advance(glyph{ch: ch, gothic: true}, false) * c.size
	}
	c.width += 0.02 * c.size
	return c
}

// Fold consecutive styled runs into the same text flow before wrapping. The
// second result gives the glyph at each UTF-16 position in the editor's text.
func inline(n node, strong bool) ([]glyph, []int, error) {
	var out []glyph
	var at []int
	for _, c := range n.Content {
		if c.Type == "hardBreak" {
			at = append(at, len(out))
			out = append(out, glyph{ch: '\n'})
			continue
		}
		if c.Type != "text" {
			return nil, nil, errContent
		}
		bold := strong
		for _, mark := range c.Marks {
			if mark.Type != "bold" {
				return nil, nil, errContent
			}
			bold = true
		}
		for _, ch := range c.Text {
			for range max(1, utf16.RuneLen(ch)) {
				at = append(at, len(out))
			}
			if ch == '\t' {
				for i := range 4 {
					out = append(out, glyph{ch: ' ', bold: bold, tab: i == 0})
				}
				continue
			}
			if ch == '\r' {
				continue
			}
			out = append(out, glyph{ch: ch, bold: bold})
		}
	}
	return out, append(at, len(out)), nil
}

// Shorten each tab in a measured line to end at the next multiple of four
// spaces, as it does in print.
func alignTabs(row []glyph, heading bool, advance advanceFunc) []glyph {
	var out []glyph
	width := 0.0
	for i := 0; i < len(row); i++ {
		g := row[i]
		if g.tab {
			space := advance(g, heading)
			keep := 4 - int(width/space+.5)%4
			if i+4 <= len(row) {
				i += 4 - keep
			}
		}
		width += advance(g, heading)
		out = append(out, g)
	}
	return out
}

// Cut the text at the lines that the editor measured. A flow that does not
// belong to this text is ignored, and the text is wrapped here instead.
func measured(text []glyph, at []int, flow [][2]int) [][]glyph {
	if len(flow) == 0 || flow[0][0] != 0 {
		return nil
	}
	rows := make([][]glyph, len(flow))
	for i, start := range flow {
		end := len(at) - 1
		if i+1 < len(flow) {
			end = flow[i+1][0]
		}
		if start[0] < 0 || start[0] > end || end >= len(at) || start[1] < 0 || start[1] > 200000 {
			return nil
		}
		row := text[at[start[0]]:at[end]]
		for len(row) > 0 && (row[len(row)-1].ch == '\n' || row[len(row)-1].ch == ' ' && i+1 < len(flow)) {
			row = row[:len(row)-1]
		}
		for _, g := range row {
			if g.ch == '\n' {
				return nil
			}
		}
		rows[i] = row
	}
	return rows
}

// Wrap at spaces and hyphens, falling back to a character boundary for long
// tokens. Explicit line breaks, empty paragraphs and leading spaces survive.
func wrap(text []glyph, room func(row int) float64, heading bool, advance advanceFunc) [][]glyph {
	var result [][]glyph
	for {
		capacity := room(len(result))
		end, last := 0, 0
		width := 0.0
		for end < len(text) && text[end].ch != '\n' {
			amount := advance(text[end], heading)
			if end > 0 && width+amount > capacity+0.000001 {
				break
			}
			width += amount
			switch text[end].ch {
			case ' ', '-', '‐':
				last = end + 1
			}
			end++
		}
		next := end
		if end == len(text) {
			result = append(result, text)
			return result
		}
		if text[end].ch == '\n' {
			next++
		} else {
			if text[end].ch != ' ' && last > 0 {
				end = last
				next = last
			}
			for next < len(text) && text[next].ch == ' ' {
				next++
			}
			for end > 0 && text[end-1].ch == ' ' {
				end--
			}
		}
		result = append(result, text[:end])
		if next == len(text) && text[next-1].ch != '\n' {
			return result
		}
		text = text[next:]
	}
}

type advanceFunc func(glyph, bool) float64

type flow struct {
	width   float64
	lines   []line
	advance advanceFunc
	style   style
	// The editor sent the lines, so indent as print does.
	measured bool
	cap      string // opens the next paragraph
}

// Give a group of blocks its own space above and below.
func (f *flow) space(first int, before, after float64) {
	if first < len(f.lines) {
		f.lines[first].before = max(f.lines[first].before, before)
		last := &f.lines[len(f.lines)-1]
		last.after = max(last.after, after)
	}
}

func (f *flow) block(n node, indent float64, quote bool, marker string, depth int) error {
	if depth > 30 || len(f.lines) > 150000 {
		return errLarge
	}
	first := len(f.lines)
	switch n.Type {
	case "blockquote":
		for i, child := range n.Content {
			if i > 0 {
				marker = ""
			}
			if err := f.block(child, indent+14, true, marker, depth+1); err != nil {
				return err
			}
		}
		f.space(first, 1.1*bodySize, 1.1*bodySize)
		return nil
	case "bulletList", "orderedList":
		start := max(1, n.Attrs.Start)
		for i, item := range n.Content {
			if item.Type != "listItem" {
				return errContent
			}
			label := "•"
			if n.Type == "orderedList" {
				label = strconv.Itoa(start+i) + "."
			}
			extra := max(18.0, markerWidth(label))
			if f.measured {
				// The lines were cut at the indent of the print rules, where a wide
				// number hangs out to the left.
				extra = 1.68 * bodySize
			}
			for _, part := range item.Content {
				from := len(f.lines)
				if err := f.block(part, indent+extra, quote, label, depth+1); err != nil {
					return err
				}
				if part.Type == "paragraph" {
					f.lines[len(f.lines)-1].after = .23 * bodySize
				} else if part.Type == "bulletList" || part.Type == "orderedList" {
					// A list inside an item sits closer to it.
					f.lines[from].before = .1 * bodySize
					f.lines[len(f.lines)-1].after = .23 * bodySize
				}
				label = ""
			}
		}
		f.space(first, .45*bodySize, bodySize)
		return nil
	case "paragraph", "heading":
	default:
		return errContent
	}
	heading := n.Type == "heading"
	gothic := heading && n.Attrs.Gothic
	size, step, before, after := float64(bodySize), f.style.step, 0.0, 1.05
	if heading {
		if n.Attrs.Level < 1 || n.Attrs.Level > 3 {
			return errContent
		}
		size *= []float64{f.style.titleSize, 1.4, 1.16}[n.Attrs.Level-1]
		step, before, after = f.style.titleStep, 1.15, []float64{.8, .55, .55}[n.Attrs.Level-1]
	}
	if gothic {
		size, step, before, after = gothicSize*bodySize, gothicStep, .5, .5
		if n.Attrs.ArticleTitle {
			size, step = articleSize*bodySize, articleStep
		}
	}
	text, at, err := inline(n, heading)
	if err != nil {
		return err
	}
	for i := range text {
		text[i].gothic = gothic
		text[i].articleTitle = gothic && n.Attrs.ArticleTitle
	}
	room := (f.width - indent) / size
	if room < 2 {
		return errContent
	}
	var cap *dropCap
	inset := func(row int) float64 {
		if cap != nil && row < capLines {
			return cap.width
		}
		return 0
	}
	letters := 0
	if f.cap != "" {
		cap = f.measureCap(f.cap, step*size)
		letters = utf8.RuneCountInString(f.cap)
		f.cap = ""
	}
	rows := measured(text, at, n.Attrs.Flow)
	if rows == nil || len(rows[0]) < letters {
		n.Attrs.Flow = nil
		rows = wrap(text[letters:], func(row int) float64 { return room - inset(row)/size }, heading, f.advance)
	} else {
		rows[0] = rows[0][letters:]
		for i, row := range rows {
			if slices.ContainsFunc(row, func(g glyph) bool { return g.tab }) {
				rows[i] = alignTabs(row, heading, f.advance)
			}
		}
	}
	// A short paragraph still takes up the height of its drop cap.
	for cap != nil && len(rows) < capLines {
		rows = append(rows, nil)
	}
	for i, row := range rows {
		// Avoid a heading alone or a single orphan line at a column boundary.
		keep := heading || len(rows) > 1 && (i == 0 || i == len(rows)-2)
		if cap != nil && i < capLines-1 {
			keep = true
		}
		l := line{chars: row, size: size, step: step * size, indent: indent + inset(i), quoted: quote, keepNext: keep, column: -1}
		if i == 0 {
			l.before, l.marker, l.cap = before*size, marker, cap
		}
		if i == len(rows)-1 {
			l.after = after * size
		}
		if n.Attrs.Flow != nil {
			l.column = n.Attrs.Flow[min(i, len(n.Attrs.Flow)-1)][1]
		}
		f.lines = append(f.lines, l)
	}
	return nil
}

// between is the space above a line that is not the first in its column.
func between(lines []line, i int) float64 {
	if i == 0 {
		return 0
	}
	return max(lines[i-1].after, lines[i].before)
}

// fit chooses the latest clean break. If an unbroken heading or a sequence
// of headings exceeds one page, it still makes progress one line at a time.
func fit(lines []line, height float64) int {
	clean := 0
	for i, l := range lines {
		height -= between(lines, i) + l.step
		if height < 0 {
			if clean > 0 {
				return clean
			}
			return i
		}
		if !l.keepNext {
			clean = i + 1
		}
	}
	return len(lines)
}

// fitBelow is fit for a region under a title. If the drop cap's lines would be
// split there, everything waits for the next page.
func fitBelow(lines []line, height float64) int {
	n := fit(lines, height)
	for i := max(0, n-capLines+1); i < n; i++ {
		if lines[i].cap != nil {
			return 0
		}
	}
	return n
}
func height(lines []line) float64 {
	h := 0.0
	for i, l := range lines {
		h += between(lines, i) + l.step
	}
	return h
}

type region struct {
	x, y float64
	rows []line
}
type sheet []region

func layoutDocument(doc node, advance advanceFunc) ([]sheet, error) {
	if doc.Type != "doc" || len(doc.Content) == 0 {
		return nil, errContent
	}
	columns, side := 1, float64(margin)
	if doc.Attrs.Columns == 2 {
		columns, side = 2, wideMargin
	}
	fullWidth := pageWidth - 2*side
	look := styleFor(doc.Attrs.Template)
	body := flow{width: fullWidth, advance: advance, style: look, measured: hasFlow(doc)}
	if columns == 2 {
		body.width = (fullWidth - gap) / 2
	}
	title := flow{width: fullWidth, advance: advance, style: look}
	capBlock, capText := findCap(doc)
	above := titleAbove(doc)
	for i, n := range doc.Content {
		target := &body
		if i == capBlock {
			body.cap = capText
		}
		if i <= above {
			// An empty title on the first line takes no space, as in print.
			if i == 0 && n.Type == "heading" && len(n.Content) == 0 && len(doc.Content) > 1 {
				continue
			}
			target = &title
		}
		from := len(target.lines)
		if err := target.block(n, 0, false, "", 0); err != nil {
			return nil, err
		}
		// Above two columns, a Gothic title stands in the middle.
		if target == &title && columns == 2 && n.Attrs.Gothic {
			for i := range title.lines[from:] {
				l := &title.lines[from+i]
				l.indent = fullWidth
				for _, g := range l.chars {
					l.indent -= advance(g, true) * l.size
				}
				l.indent = max(0, l.indent/2)
			}
		}
	}
	pages := []sheet{{}}
	top := float64(margin)
	columnGap := 0.0
	if len(title.lines) > 0 {
		columnGap = title.lines[len(title.lines)-1].after
		if columns == 1 && len(body.lines) > 0 {
			columnGap = max(columnGap, body.lines[0].before)
		}
	}
	placed := measuredFlow(title.lines)
	for len(title.lines) > 0 {
		count := 0
		if placed {
			page := title.lines[0].column / columns
			for len(pages) <= page {
				pages = append(pages, sheet{})
				top = margin
			}
			for count < len(title.lines) && title.lines[count].column/columns == page {
				count++
			}
		} else if count = fit(title.lines, pageHeight-bottomMargin-top); count == len(title.lines) && fit(
			slices.Concat(title.lines, body.lines[:min(capLines, len(body.lines))]), pageHeight-bottomMargin-top) < count {
			// Keep the title with the text below it, as print does.
			for count > 0 && title.lines[count-1].keepNext {
				count--
			}
			if count == 0 && top == margin {
				count = len(title.lines)
			}
		}
		if count == 0 {
			pages = append(pages, sheet{})
			top = margin
			continue
		}
		rows := title.lines[:count]
		last := len(pages) - 1
		pages[last] = append(pages[last], region{side, top, rows})
		top += height(rows) + columnGap
		title.lines = title.lines[count:]
		if len(title.lines) > 0 {
			pages = append(pages, sheet{})
			top = margin
		}
	}
	if measuredFlow(body.lines) {
		return placeMeasured(pages, body, columns, side, top), nil
	}
	// Read down the whole left column, then continue at the top of the right.
	for lines := body.lines; len(lines) > 0; {
		available := pageHeight - bottomMargin - top
		last := len(pages) - 1
		place := fit
		if top > margin {
			place = fitBelow
		}
		first := place(lines, available)
		end := first
		if columns == 2 && first > 0 {
			end += place(lines[first:], available)
		}
		if first > 0 {
			pages[last] = append(pages[last], region{side, top, lines[:first]})
			if end > first {
				pages[last] = append(pages[last], region{side + body.width + gap, top, lines[first:end]})
			}
		}
		lines = lines[end:]
		if len(lines) > 0 {
			pages = append(pages, sheet{})
			top = margin
		}
	}
	return pages, nil
}

func hasFlow(n node) bool {
	if n.Type == "paragraph" || n.Type == "heading" {
		return len(n.Attrs.Flow) > 0
	}
	return slices.ContainsFunc(n.Content, hasFlow)
}

func measuredFlow(lines []line) bool {
	last := 0
	for _, l := range lines {
		if l.column < last {
			return false
		}
		last = l.column
	}
	return len(lines) > 0
}

// placeMeasured puts each line in the column that the editor measured. A
// column number counts from the first page, two to a page in two columns.
func placeMeasured(pages []sheet, body flow, columns int, side, top float64) []sheet {
	// A long title can end on a later page, with the text below it.
	titlePage := len(pages) - 1
	for lines := body.lines; len(lines) > 0; {
		column := lines[0].column
		end := 1
		for end < len(lines) && lines[end].column == column {
			end++
		}
		page := column / columns
		for len(pages) <= page {
			pages = append(pages, sheet{})
		}
		if page > titlePage {
			top = margin
		}
		x := side + float64(column%columns)*(body.width+gap)
		pages[page] = append(pages[page], region{x, top, lines[:end]})
		lines = lines[end:]
	}
	return pages
}
