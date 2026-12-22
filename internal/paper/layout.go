// Package paper lays out the same ProseMirror document used for Word and
// Markdown. All coordinates are in points on US Letter paper.
package paper

import (
	"errors"
	"math"
	"strconv"
	"unicode/utf8"
)

const (
	pageWidth  = 612
	pageHeight = 792
	margin     = 36
	fullWidth  = pageWidth - 2*margin
	gap        = 18
	bodySize   = 11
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
	}
	Text    string
	Marks   []struct{ Type string }
	Content []node
}
type glyph struct {
	ch   rune
	bold bool
}

type line struct {
	chars                      []glyph
	size, step, before, indent float64
	marker                     string
	quoted, keepNext           bool
}

func markerWidth(label string) float64 {
	return float64(utf8.RuneCountInString(label)+1) * cell * bodySize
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
					out = append(out, glyph{' ', bold})
				}
				continue
			}
			if ch == '\r' {
				continue
			}
			out = append(out, glyph{ch, bold})
		}
	}
	return out, nil
}

// Wrap at spaces and hyphens, falling back to a character boundary for long
// tokens. Explicit line breaks, empty paragraphs and leading spaces survive.
func wrap(text []glyph, capacity float64, heading bool, advance advanceFunc) [][]glyph {
	var result [][]glyph
	for {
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
}

func (f *flow) lineWidth(l line) float64 {
	width := 0.0
	for _, g := range l.chars {
		width += f.advance(g, l.size != bodySize)
	}
	return width * l.size
}

func (f *flow) block(n node, listIndent, quoteInset float64, marker string, depth int) error {
	if depth > 30 || len(f.lines) > 150000 {
		return errLarge
	}
	switch n.Type {
	case "blockquote":
		for i, child := range n.Content {
			if i > 0 {
				marker = ""
			}
			if err := f.block(child, listIndent, quoteInset+14, marker, depth+1); err != nil {
				return err
			}
		}
		return nil
	case "bulletList", "orderedList":
		first := len(f.lines)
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
				if err := f.block(part, listIndent+extra, quoteInset, label, depth+1); err != nil {
					return err
				}
				label = ""
			}
		}
		// Move the whole list together so markers and continuation lines
		// stay aligned, including nested lists.
		if listIndent == 0 {
			rows := f.lines[first:]
			right := 0.0
			for _, row := range rows {
				right = max(right, row.indent+f.lineWidth(row))
			}
			offset := max(0, (f.width-quoteInset-right)/2)
			for i := range rows {
				rows[i].indent += offset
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
	room := (f.width - listIndent - 2*quoteInset) / size
	if room < 2 {
		return errContent
	}
	rows := wrap(text, room, heading, f.advance)
	for i, row := range rows {
		if i > 0 {
			marker = ""
			before = 0
		}
		// Avoid a heading alone or a single orphan line at a column boundary.
		keep := heading || len(rows) > 1 && (i == 0 || i == len(rows)-2)
		l := line{row, size, leading, before, listIndent + quoteInset, marker, quoteInset > 0, keep}
		if listIndent == 0 {
			l.indent = max(quoteInset, (f.width-f.lineWidth(l))/2)
		}
		f.lines = append(f.lines, l)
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

// Balance only the last pair of columns. Earlier pages read down the entire
// left column and continue at the top of the right.
func balance(lines []line, limit float64, first int) int {
	best := math.Abs(height(lines[:first]) - height(lines[first:]))
	limitCut := first
	for cut := 1; cut < limitCut; cut++ {
		if lines[cut-1].keepNext {
			continue
		}
		a, b := height(lines[:cut]), height(lines[cut:])
		if b <= limit && math.Abs(a-b) < best {
			first = cut
			best = math.Abs(a - b)
		}
	}
	return first
}

type region struct {
	x, y float64
	rows []line
}
type sheet []region

func paginate(doc node) ([]sheet, error) {
	return layoutDocument(doc, func(glyph, bool) float64 { return cell })
}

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
	for i, n := range doc.Content {
		target := &body
		if i == 0 && n.Type == "heading" && n.Attrs.Level == 1 {
			target = &title
		}
		if err := target.block(n, 0, 0, "", 0); err != nil {
			return nil, err
		}
	}
	pages := []sheet{{}}
	top := float64(margin)
	for len(title.lines) > 0 {
		count := fit(title.lines, pageHeight-margin-top)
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
	for lines := body.lines; len(lines) > 0; {
		available := pageHeight - margin - top
		last := len(pages) - 1
		first := fit(lines, available)
		end := first
		if columns == 2 && first > 0 {
			end += fit(lines[first:], available)
			if end == len(lines) {
				first = balance(lines, available, first)
			}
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
