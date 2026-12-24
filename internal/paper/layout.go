// Package paper lays out the same ProseMirror document used for Word and
// Markdown. All coordinates are in points on US Letter paper.
package paper

import (
	"errors"
	"math"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	pageWidth    = 612
	pageHeight   = 792
	margin       = 108 // top, left and right
	bottomMargin = 36
	fullWidth    = pageWidth - 2*margin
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
		Columns, Level, Start int
		Template              string
		DropCap               bool
	}
	Text    string
	Marks   []struct{ Type string }
	Content []node
}
type glyph struct {
	ch        rune
	bold, cap bool
}

// dropCap is a large Gothic first letter beside the first three lines.
type dropCap struct {
	text              string
	size, width, drop float64
}

const capLines = 3

type line struct {
	chars                      []glyph
	size, step, before, indent float64
	marker                     string
	quoted, keepNext           bool
	cap                        *dropCap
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

// findCap returns the block that opens with a drop cap and its letter.
func findCap(doc node) (int, string) {
	if !doc.Attrs.DropCap {
		return -1, ""
	}
	for i, n := range doc.Content {
		if n.Type == "heading" || strings.TrimSpace(words(n)) == "" {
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
		c.width += f.advance(glyph{ch: ch, cap: true}, false) * c.size
	}
	c.width += 0.02 * c.size
	return c
}

// Fold consecutive styled runs into the same text flow before wrapping.
func inline(n node, strong bool) ([]glyph, error) {
	var out []glyph
	for _, c := range n.Content {
		if c.Type == "hardBreak" {
			out = append(out, glyph{ch: '\n'})
			continue
		}
		if c.Type != "text" {
			return nil, errContent
		}
		bold := strong
		for _, mark := range c.Marks {
			if mark.Type != "bold" {
				return nil, errContent
			}
			bold = true
		}
		for _, ch := range c.Text {
			if ch == '\t' {
				for range 4 {
					out = append(out, glyph{ch: ' ', bold: bold})
				}
				continue
			}
			if ch == '\r' {
				continue
			}
			out = append(out, glyph{ch: ch, bold: bold})
		}
	}
	return out, nil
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
	cap     string // opens the next paragraph
}

func (f *flow) block(n node, indent float64, quote bool, marker string, depth int) error {
	if depth > 30 || len(f.lines) > 150000 {
		return errLarge
	}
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
			for _, part := range item.Content {
				if err := f.block(part, indent+extra, quote, label, depth+1); err != nil {
					return err
				}
				label = ""
			}
		}
		return nil
	case "paragraph", "heading":
	default:
		return errContent
	}
	heading := n.Type == "heading"
	size, leading, before := float64(bodySize), 16.0, 8.0
	if marker != "" {
		before = 3
	}
	if heading {
		if n.Attrs.Level < 1 || n.Attrs.Level > 3 {
			return errContent
		}
		size = []float64{21, 15.5, 13}[n.Attrs.Level-1]
		leading = math.Ceil(1.34 * size)
		before = 13
	}
	text, err := inline(n, heading)
	if err != nil {
		return err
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
	if f.cap != "" {
		cap = f.measureCap(f.cap, leading)
		text = text[utf8.RuneCountInString(f.cap):]
		f.cap = ""
	}
	rows := wrap(text, func(row int) float64 { return room - inset(row)/size }, heading, f.advance)
	// A short paragraph still takes up the height of its drop cap.
	for cap != nil && len(rows) < capLines {
		rows = append(rows, nil)
	}
	for i, row := range rows {
		if i > 0 {
			marker = ""
			before = 0
		}
		// Avoid a heading alone or a single orphan line at a column boundary.
		keep := heading || len(rows) > 1 && (i == 0 || i == len(rows)-2)
		if cap != nil && i < capLines-1 {
			keep = true
		}
		next := line{row, size, leading, before, indent + inset(i), marker, quote, keep, nil}
		if i == 0 {
			next.cap = cap
		}
		f.lines = append(f.lines, next)
	}
	return nil
}

// fit chooses the latest clean break. If an unbroken heading or a sequence
// of headings exceeds one page, it still makes progress one line at a time.
func fit(lines []line, height float64) int {
	clean := 0
	for i, l := range lines {
		if i > 0 {
			height -= l.before
		}
		height -= l.step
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
		if i > 0 {
			h += l.before
		}
		h += l.step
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
	columns := 1
	if doc.Attrs.Columns == 2 {
		columns = 2
	}
	body := flow{width: fullWidth, advance: advance}
	if columns == 2 {
		body.width = (fullWidth - gap) / 2.0
	}
	title := flow{width: fullWidth, advance: advance}
	capBlock, capText := findCap(doc)
	for i, n := range doc.Content {
		target := &body
		if i == capBlock {
			body.cap = capText
		}
		if i == 0 && n.Type == "heading" && n.Attrs.Level == 1 {
			target = &title
		}
		if err := target.block(n, 0, false, "", 0); err != nil {
			return nil, err
		}
	}
	pages := []sheet{{}}
	top := float64(margin)
	for len(title.lines) > 0 {
		count := fit(title.lines, pageHeight-bottomMargin-top)
		if count == 0 {
			pages = append(pages, sheet{})
			top = margin
			continue
		}
		rows := title.lines[:count]
		last := len(pages) - 1
		pages[last] = append(pages[last], region{margin, top, rows})
		top += height(rows) + 12
		title.lines = title.lines[count:]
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
			pages[last] = append(pages[last], region{margin, top, lines[:first]})
			if end > first {
				pages[last] = append(pages[last], region{margin + body.width + gap, top, lines[first:end]})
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
