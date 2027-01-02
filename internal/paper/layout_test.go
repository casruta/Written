package paper

import (
	"encoding/json"
	"fmt"
	"os"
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

// paginate lays out a document with the fixed advance of the mono faces.
// The left margin and the width of a column in each layout.
var sides = map[int]float64{1: 108, 2: 33.75}
var columnWidths = map[int]float64{1: 396, 2: (544.5 - 18) / 2}

func paginate(doc node) ([]sheet, error) {
	return layoutDocument(doc, func(glyph, bool) float64 { return cell })
}

func TestPaginateAndReadBack(t *testing.T) {
	for _, columns := range []int{1, 2} {
		d := node{Type: "doc", Content: []node{block("heading", 1, "An academic title above both columns")}}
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
		if pages[0][0].x != sides[columns] || len(pages[0][0].rows) != 3-columns || len(pages[0]) != columns+1 {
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
				if box.y < 108 || box.y+height(box.rows) > pageHeight-36 {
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

func TestFillLeftColumnFirstAndLongToken(t *testing.T) {
	d := node{Type: "doc"}
	d.Attrs.Columns = 2
	for range 8 {
		d.Content = append(d.Content, block("paragraph", 0, "abc"))
	}
	pages, err := paginate(d)
	if err != nil || len(pages) != 1 || len(pages[0]) != 1 || len(pages[0][0].rows) != 8 {
		t.Fatal("short text should stay in the left column", err)
	}
	for range 32 {
		d.Content = append(d.Content, block("paragraph", 0, "abc"))
	}
	pages, err = paginate(d)
	if err != nil || len(pages) != 1 || len(pages[0]) != 2 || len(pages[0][0].rows) <= len(pages[0][1].rows) {
		t.Fatal("the left column should fill before the right", err)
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
				if width > columnWidths[2] {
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

func TestLeftAlignedPageAndColumns(t *testing.T) {
	// Exercise lines with mixed widths, soft wrapping and a hard break.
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
		if columns == 2 {
			// Continue past the bottom of the left column.
			for range 9 {
				d.Content = append(d.Content, paragraph)
			}
		}
		pages, err := layoutDocument(d, advance)
		if err != nil || len(pages) != 1 || len(pages[0]) != columns+1 {
			t.Fatalf("%d columns: %v, pages %d", columns, err, len(pages))
		}
		if pages[0][0].y != 108 || bottomMargin != 36 {
			t.Fatal("expected a 1.5 inch top margin and a half-inch bottom margin")
		}
		for i, box := range pages[0] {
			left, right := sides[columns], pageWidth-sides[columns]
			if columns == 2 && i == 1 {
				right = left + columnWidths[2]
			} else if i == 2 {
				left += columnWidths[2] + gap
			}
			for _, row := range box.rows {
				want := left
				if row.quoted {
					want += 14
				}
				x := box.x + row.indent
				if x != want {
					t.Fatalf("%q starts at %g, want %g", plain(row), x, want)
				}
				for _, g := range row.chars {
					x += advance(g, i == 0) * row.size
				}
				if x > right+.001 {
					t.Fatalf("%q extends past the right margin", plain(row))
				}
			}
		}
	}
}

func TestListStartsAtLeftInset(t *testing.T) {
	item := func(s string) node {
		return node{Type: "listItem", Content: []node{block("paragraph", 0, s)}}
	}
	list := node{Type: "bulletList", Content: []node{item("One"), item("The longer line")}}
	pages, err := paginate(node{Type: "doc", Content: []node{list}})
	if err != nil {
		t.Fatal(err)
	}
	rows := pages[0][0].rows
	if rows[0].indent != 18 || rows[1].indent != 18 {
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
}

func TestRejectInvalidBlocks(t *testing.T) {
	if _, err := paginate(node{Type: "doc", Content: []node{{Type: "unknown"}}}); err == nil {
		t.Fatal("silently dropped content")
	}
	if _, err := Render("bad data", Fonts{}); err == nil {
		t.Fatal("accepted invalid JSON")
	}
}

func TestMeasuredFlow(t *testing.T) {
	first := block("paragraph", 0, "One \U0001f6a2 two three")
	first.Content = append(first.Content, node{Type: "hardBreak"}, node{Type: "text", Text: "four"})
	first.Attrs.Flow = [][2]int{{0, 0}, {7, 1}, {17, 2}}
	// A line break at the very end is not a character to draw.
	second := block("paragraph", 0, "five")
	second.Content = append(second.Content, node{Type: "hardBreak"})
	second.Attrs.Flow = [][2]int{{0, 3}}
	d := node{Type: "doc", Content: []node{first, second}}
	d.Attrs.Columns = 2
	pages, err := paginate(d)
	if err != nil || len(pages) != 2 || len(pages[0]) != 2 || len(pages[1]) != 2 {
		t.Fatal(err, pages)
	}
	got := []string{}
	for _, page := range pages {
		for _, box := range page {
			for _, row := range box.rows {
				got = append(got, plain(row))
			}
		}
	}
	if strings.Join(got, "|") != "One \U0001f6a2|two three|four|five" {
		t.Fatalf("%q", got)
	}
	tabs := block("paragraph", 0, "a\tbcd\tefgh\ti")
	tabs.Attrs.Flow = [][2]int{{0, 0}}
	if pages, err := paginate(node{Type: "doc", Content: []node{tabs}}); err != nil || plain(pages[0][0].rows[0]) != "a   bcd efgh    i" {
		t.Fatal("tabs should end at every fourth space", err, pages)
	}
	// A flow for another text must never drop or repeat words.
	for _, flow := range [][][2]int{{{1, 0}}, {{0, 0}, {99, 0}}, {{0, 0}, {9, 0}, {4, 0}}, {{0, 0}}, {{0, -1}}, {{0, 1 << 30}}} {
		first.Attrs.Flow = flow
		d.Content = []node{first}
		pages, err := paginate(d)
		if err != nil || len(pages) != 1 || plain(pages[0][0].rows[0]) != "One \U0001f6a2 two three" {
			t.Fatal(flow, err, pages)
		}
	}
}

func TestDropCap(t *testing.T) {
	text := "“" + strings.Repeat("Wide words ", 30)
	for _, columns := range []int{1, 2} {
		d := node{Type: "doc", Content: []node{block("heading", 1, "Title"), {Type: "paragraph"}, block("paragraph", 0, text), block("paragraph", 0, "Next")}}
		d.Attrs.Columns = columns
		d.Attrs.DropCap = true
		pages, err := paginate(d)
		if err != nil {
			t.Fatal(err)
		}
		box := pages[0][1]
		rows := box.rows[1:]
		cap := rows[0].cap
		if cap == nil || cap.text != "“W" || rows[1].cap != nil || strings.HasPrefix(plain(rows[0]), "“") {
			t.Fatal("wrong drop cap", rows[0])
		}
		right := columnWidths[columns]
		for i, row := range rows {
			if want := map[bool]float64{true: cap.width}[i < 3]; row.indent != want {
				t.Fatalf("line %d starts at %g, want %g", i, row.indent, want)
			}
			if row.indent+float64(len(row.chars))*row.size*cell > right+.001 {
				t.Fatal("wide line", i)
			}
		}
	}
	// A short paragraph leaves room for the whole letter.
	d := node{Type: "doc", Content: []node{block("paragraph", 0, "Yes"), block("paragraph", 0, "Next")}}
	d.Attrs.DropCap = true
	pages, err := paginate(d)
	if err != nil || len(pages[0][0].rows) != 4 || plain(pages[0][0].rows[0]) != "es" {
		t.Fatal("short paragraph", err)
	}
	if fit(pages[0][0].rows, 40) != 2 || !pages[0][0].rows[1].keepNext {
		t.Fatal("the letter should keep its three lines together")
	}
	for _, start := range []string{"1984", " space", "e\u0301t", "字", ""} {
		d.Content[0] = block("paragraph", 0, start)
		d.Content = d.Content[:1]
		if i, _ := findCap(d); i != -1 {
			t.Fatalf("%q should have no drop cap", start)
		}
	}
	d.Content[0] = node{Type: "paragraph", Text: "No content"}
	if i, _ := findCap(d); i != -1 {
		t.Fatal("invalid paragraph")
	}
}

// The screen, Word and PDF must agree on how large each letter is.
func TestDropCapLettersMatchTheEditor(t *testing.T) {
	source, err := os.ReadFile("../../ui/src/model.ts")
	if err != nil {
		t.Fatal(err)
	}
	pattern := strings.TrimSuffix(strings.TrimPrefix(opening.String(), "^("), `)(?:\PM|$)`)
	for _, want := range []string{"tails = '" + tails + "'", "accents = '" + accents + "'", "/^" + pattern + "("} {
		if !strings.Contains(string(source), want) {
			t.Fatal("model.ts differs from", want)
		}
	}
}

func TestMeasuredListAndLongTitle(t *testing.T) {
	text := block("paragraph", 0, "Item")
	text.Attrs.Flow = [][2]int{{0, 0}}
	list := node{Type: "orderedList", Content: []node{{Type: "listItem", Content: []node{text}}}}
	list.Attrs.Start = 100
	pages, err := paginate(node{Type: "doc", Content: []node{list}})
	if err != nil || pages[0][0].rows[0].indent != 1.68*bodySize {
		t.Fatal("a wide number must not push the measured line to the right", err)
	}
	title := block("heading", 1, strings.Repeat("Long title ", 80))
	text.Attrs.Flow = [][2]int{{0, 1}}
	pages, err = paginate(node{Type: "doc", Content: []node{title, text}})
	if err != nil || len(pages) != 2 || len(pages[1]) != 2 {
		t.Fatal(err, len(pages))
	}
	if above := pages[1][0]; pages[1][1].y < above.y+height(above.rows) {
		t.Fatal("text over the end of a long title")
	}
}

func TestDropCapBelowLongTitle(t *testing.T) {
	for _, columns := range []int{1, 2} {
		for length := 60; length < 90; length++ {
			d := node{Type: "doc", Content: []node{block("heading", 1, strings.Repeat("A title ", length)), block("heading", 2, "Part"), block("paragraph", 0, strings.Repeat("Wide words ", 30))}}
			d.Attrs.Columns = columns
			d.Attrs.DropCap = true
			pages, err := paginate(d)
			if err != nil {
				t.Fatal(err)
			}
			found := false
			for _, page := range pages {
				for _, box := range page {
					if box.y+height(box.rows) > pageHeight-bottomMargin+.001 {
						t.Fatal("text below the margin")
					}
					for i, row := range box.rows {
						if row.cap != nil {
							found = true
							if len(box.rows) < i+capLines {
								t.Fatalf("title of %d words split the drop cap from its lines", 2*length)
							}
						}
					}
				}
			}
			if !found {
				t.Fatal("no drop cap")
			}
		}
	}
}

func TestGothicTitle(t *testing.T) {
	read := func(path string) []byte {
		data, err := os.ReadFile("../../ui/node_modules/" + path)
		if err != nil {
			t.Skip("the fonts are not installed")
		}
		return data
	}
	fonts := Fonts{
		Mono:        read("firacode/distr/ttf/FiraCode-Regular.ttf"),
		MonoBold:    read("firacode/distr/ttf/FiraCode-Bold.ttf"),
		MonoHeading: read("@expo-google-fonts/fira-sans/700Bold/FiraSans_700Bold.ttf"),
		Gothic:      read("@expo-google-fonts/manufacturing-consent/400Regular/ManufacturingConsent_400Regular.ttf"),
		Title:       read("../fonts/WrittenFraktur.ttf"),
	}
	title := block("heading", 1, "THE FERRY — Паром ∀")
	title.Attrs.Gothic = true
	d := node{Type: "doc", Content: []node{title, block("paragraph", 0, "Text")}}
	var w writer
	w.setup("mono", fonts)
	pages, err := layoutDocument(d, w.advance)
	if err != nil || w.err != nil {
		t.Fatal(err, w.err)
	}
	rows := pages[0][0].rows
	if rows[0].size != gothicSize*bodySize {
		t.Fatal("wrong size", rows[0].size)
	}
	// A character that the Gothic face lacks comes from the heading face, and
	// one that both lack from the spare face.
	for _, row := range rows {
		for _, g := range row.chars {
			want := w.title
			if g.ch > 0x3ff && g.ch < 0x500 {
				want = w.heading
			} else if g.ch == '∀' {
				want = w.spare
			}
			if w.font(g, true) != want {
				t.Fatalf("wrong face for %q", g.ch)
			}
		}
	}
	// The automatic title uses the drop cap's type, with the same fallback
	// as the other headings when a letter is missing.
	d.Content[0].Attrs.ArticleTitle = true
	pages, err = layoutDocument(d, w.advance)
	if err != nil || w.err != nil {
		t.Fatal(err, w.err)
	}
	rows = pages[0][0].rows
	if rows[0].size != articleSize*bodySize || w.font(rows[0].chars[0], true) != w.gothic {
		t.Fatal("article title does not use the drop cap face at the title size")
	}
	for _, row := range rows {
		for _, g := range row.chars {
			if g.ch == 'П' && w.font(g, true) != w.heading {
				t.Fatal("missing title letter did not fall back to the heading font")
			}
		}
	}
	d.Content[0].Attrs.ArticleTitle = false
	// Above two columns it stands in the middle.
	d.Attrs.Columns = 2
	pages, err = layoutDocument(d, w.advance)
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range pages[0][0].rows {
		right := pageWidth - 2*wideMargin - row.indent
		for _, g := range row.chars {
			right -= w.advance(g, true) * row.size
		}
		if row.indent < 1 || right-row.indent > .01 || row.indent-right > .01 {
			t.Fatal("not centered", row.indent, right)
		}
	}
	// Empty lines before it stand above the columns too. Text there does not.
	centered := pages[0][0].rows
	d.Content = append([]node{block("paragraph", 0, ""), block("paragraph", 0, " ")}, d.Content...)
	pages, err = layoutDocument(d, w.advance)
	if err != nil {
		t.Fatal(err)
	}
	if rows := pages[0][0].rows; len(rows) != len(centered)+2 || rows[2].indent != centered[0].indent || rows[0].indent != 0 {
		t.Fatal("not centered below empty lines")
	}
	d.Content[0] = block("paragraph", 0, "By me")
	if titleAbove(d) != -1 {
		t.Fatal("a title below text belongs in its column")
	}
	if d.Content[0] = block("paragraph", 0, "\ufeff"); titleAbove(d) != 2 {
		t.Fatal("the editor treats this mark as empty")
	}
	if d.Content[0] = block("heading", 1, ""); titleAbove(d) != 2 {
		t.Fatal("a blank heading placeholder should not take the title's place")
	}
	// Near the end of a page, the title moves on as a whole, or as print does.
	long := block("heading", 1, strings.Repeat("THE FERRY ", 6))
	long.Attrs.Gothic = true
	d.Content = []node{long, block("paragraph", 0, "Text")}
	for range 21 {
		d.Content = append([]node{block("paragraph", 0, "")}, d.Content...)
	}
	pages, err = layoutDocument(d, w.advance)
	if err != nil || len(pages) != 2 || len(pages[0][0].rows) != 21 || len(pages[1][0].rows) < 2 {
		t.Fatal("split title", err, len(pages))
	}
	// One that fits without its text goes with the text.
	d.Content[21] = title
	d.Content = append([]node{block("paragraph", 0, "")}, d.Content...)
	pages, err = layoutDocument(d, w.advance)
	if err != nil || len(pages) != 2 || len(pages[0][0].rows) != 22 || len(pages[1]) != 2 {
		t.Fatal("title without its text", err, len(pages))
	}
	d.Content = d.Content[1:]
	for i := range 21 {
		d.Content[i].Attrs.Flow = [][2]int{{0, 0}}
	}
	d.Content[20].Attrs.Flow = [][2]int{{0, 2}}
	d.Content[21] = title
	d.Content[21].Attrs.Flow = [][2]int{{0, 2}}
	d.Content[22].Attrs.Flow = [][2]int{{0, 2}}
	pages, err = layoutDocument(d, w.advance)
	if err != nil || len(pages) != 2 || len(pages[0][0].rows) != 20 || len(pages[1]) != 2 {
		t.Fatal("the title is not where print has it", err, len(pages))
	}
	source, _ := json.Marshal(map[string]any{"type": "doc", "content": []any{map[string]any{
		"type": "heading", "attrs": map[string]any{"level": 1, "gothic": true},
		"content": []any{map[string]any{"type": "text", "text": "THE FERRY — Паром ∀"}}}}})
	if _, err := Render(string(source), fonts); err != nil {
		t.Fatal(err)
	}
}

func TestGreekAndAccentsInEssayHeadings(t *testing.T) {
	read := func(path string) []byte {
		data, err := os.ReadFile("../../ui/node_modules/@expo-google-fonts/" + path)
		if err != nil {
			t.Skip("the fonts are not installed")
		}
		return data
	}
	var w writer
	w.setup("essay", Fonts{
		EssayHeading: read("libre-franklin/700Bold/LibreFranklin_700Bold.ttf"),
		SansBold:     read("ibm-plex-sans/700Bold/IBMPlexSans_700Bold.ttf"),
	})
	for text, want := range map[string]*face{"Μαθηματικά\u0301": w.spare, "Łódź — Паром": w.heading} {
		for _, ch := range text {
			if w.font(glyph{ch: ch}, true) != want {
				t.Fatalf("wrong face for %q", ch)
			}
		}
	}
}
