package paper

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"testing"
)

func block(kind string, level int, text string) node {
	n := node{Type: kind, Content: []node{{Type: "text", Text: text}}}
	n.Attrs.Level = level
	return n
}
func plain(row line) string {
	var s strings.Builder
	for _, g := range row.chars {
		s.WriteRune(g.ch)
	}
	return s.String()
}
func TestPaginateAndReadBack(t *testing.T) {
	for _, columns := range []int{1, 2} {
		d := node{Type: "doc", Content: []node{block("heading", 1, "An academic title that spans both columns")}}
		d.Attrs.Columns = columns
		var want strings.Builder
		for i := range 900 {
			text := fmt.Sprintf("section%03d", i)
			want.WriteString(text)
			if i%11 == 0 {
				d.Content = append(d.Content, block("heading", 2, text))
			} else {
				d.Content = append(d.Content, block("paragraph", 0, text))
			}
		}
		pages, err := paginate(d)
		if err != nil || len(pages) < 3 {
			t.Fatal(err, len(pages))
		}
		if pages[0][0].x != margin || len(pages[0][0].rows) != 1 || len(pages[0]) != columns+1 {
			t.Fatal("incorrect title or columns")
		}
		var got strings.Builder
		for i, page := range pages {
			if len(page) == 0 {
				t.Fatal("empty page")
			}
			for j, box := range page {
				if i == 0 && j == 0 {
					continue
				}
				if box.y+height(box.rows) > pageHeight-margin {
					t.Fatal("out of bounds", i, j)
				}
				if strings.HasPrefix(plain(box.rows[len(box.rows)-1]), "section") && box.rows[len(box.rows)-1].size > bodySize {
					t.Fatal("orphaned heading")
				}
				for _, row := range box.rows {
					got.WriteString(plain(row))
				}
			}
		}
		if got.String() != want.String() {
			t.Fatalf("lost words or reading order in %d-column layout", columns)
		}
	}
}

func TestBalanceAndLongToken(t *testing.T) {
	d := node{Type: "doc"}
	d.Attrs.Columns = 2
	for range 8 {
		d.Content = append(d.Content, block("paragraph", 0, "abc"))
	}
	pages, err := paginate(d)
	if err != nil || len(pages) != 1 || len(pages[0]) != 2 || len(pages[0][0].rows) != 4 {
		t.Fatal("unbalanced columns", err)
	}
	original := strings.Repeat("µ", 10000)
	d.Content = []node{block("paragraph", 0, original)}
	pages, err = paginate(d)
	if err != nil {
		t.Fatal(err)
	}
	var got strings.Builder
	for _, page := range pages {
		for _, box := range page {
			for _, row := range box.rows {
				width := float64(len(row.chars)) * row.size * cell
				if width > (fullWidth-gap)/2 {
					t.Fatal("wide line", width)
				}
				got.WriteString(plain(row))
			}
		}
	}
	if got.String() != original {
		t.Fatal("long word dropped characters")
	}
}

func TestCenteredLines(t *testing.T) {
	// Use different advances for body, bold and title glyphs. Counting
	// characters would put the short, mixed-weight lines off center.
	advance := func(g glyph, heading bool) float64 {
		switch {
		case heading:
			return .75
		case g.bold:
			return .65
		case g.ch == 'i':
			return .25
		}
		return .5
	}
	paragraph := block("paragraph", 0, strings.Repeat("Wii ", 22))
	paragraph.Content = append(paragraph.Content, node{Type: "hardBreak"},
		node{Type: "text", Text: "Wide", Marks: []struct{ Type string }{{"bold"}}})
	quote := node{Type: "blockquote", Content: []node{block("paragraph", 0, "Within.")}}
	d := node{Type: "doc", Content: []node{block("heading", 1, "Title"), paragraph, quote, paragraph}}
	for _, columns := range []int{1, 2} {
		d.Attrs.Columns = columns
		pages, err := layoutDocument(d, advance)
		if err != nil || len(pages) != 1 || len(pages[0]) != columns+1 {
			t.Fatalf("%d columns: %v, pages %d", columns, err, len(pages))
		}
		for i, box := range pages[0] {
			middle := float64(pageWidth) / 2
			if columns == 2 && i > 0 {
				middle = []float64{0, 166.5, 445.5}[i]
			}
			for _, row := range box.rows {
				x := box.x + row.indent
				for _, g := range row.chars {
					x += advance(g, i == 0) * row.size / 2
				}
				if math.Abs(x-middle) > .001 || row.quoted && row.indent < 14 {
					t.Fatalf("%q centered at %g, want %g", plain(row), x, middle)
				}
			}
		}
	}
}

func TestListCenteredAsAUnit(t *testing.T) {
	item := func(s string) node {
		return node{Type: "listItem", Content: []node{block("paragraph", 0, s)}}
	}
	list := node{Type: "bulletList", Content: []node{item("One"), item("The longer line")}}
	pages, err := paginate(node{Type: "doc", Content: []node{list}})
	if err != nil {
		t.Fatal(err)
	}
	rows := pages[0][0].rows
	left := rows[0].indent - 18 // includes marker space
	right := rows[1].indent + float64(len(rows[1].chars))*bodySize*cell
	if rows[0].indent != rows[1].indent || math.Abs(left+right-fullWidth) > .001 {
		t.Fatal("list markers or items misaligned", rows)
	}
}

func TestStylesListsAndUnicode(t *testing.T) {
	const src = `{"type":"doc","content":[{"type":"blockquote","content":[{"type":"paragraph","content":[{"type":"text","text":"Café "},{"type":"text","text":"β","marks":[{"type":"bold"}]},{"type":"hardBreak"},{"type":"text","text":"Next line."}]}]},{"type":"orderedList","attrs":{"start":7},"content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"Example."}]}]}]}]}`
	var doc node
	if err := json.Unmarshal([]byte(src), &doc); err != nil {
		t.Fatal(err)
	}
	pages, err := paginate(doc)
	if err != nil {
		t.Fatal(err)
	}
	rows := pages[0][0].rows
	if len(rows) != 3 || plain(rows[0]) != "Cafe\u0301 β" || !rows[0].quoted || !rows[0].chars[6].bold || rows[2].marker != "7." || !strings.HasPrefix(plain(rows[1]), "Next") {
		t.Fatal(rows)
	}
	if x := quoteRule(rows); x != rows[1].indent-12 {
		t.Fatalf("quote rule at %g does not follow its widest line", x)
	}
}

func TestRejectInvalidBlocks(t *testing.T) {
	if _, err := paginate(node{Type: "doc", Content: []node{{Type: "unknown"}}}); err == nil {
		t.Fatal("silently dropped content")
	}
	if _, err := Render("bad data", Fonts{}); err == nil {
		t.Fatal("accepted invalid JSON")
	}
}
