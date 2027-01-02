package paper

import (
	"encoding/json"
	"errors"
	"strings"

	"github.com/signintech/gopdf"
)

type Fonts struct {
	Mono, MonoBold, Sans, SansBold, Serif, SerifBold, Gothic, Title []byte
	// The headings of each template.
	MonoHeading, EssayHeading, BriefHeading []byte
}

type face struct {
	name   string
	data   []byte
	widths map[rune]float64
}

type writer struct {
	pdf                         gopdf.GoPdf
	body, bold, heading, gothic *face
	title                       *face // Gothic title, distinct from the drop cap
	spare                       *face // for characters that the heading font lacks
	style                       style
	err                         error
}

func (w *writer) setup(template string, fonts Fonts) {
	w.pdf.Start(gopdf.Config{PageSize: gopdf.Rect{W: pageWidth, H: pageHeight}})
	makeFace := func(name string, data []byte) *face { return &face{name: name, data: data} }
	w.style = styleFor(template)
	w.gothic = makeFace("ManufacturingConsent-Regular", fonts.Gothic)
	w.title = makeFace("WrittenFraktur-Regular", fonts.Title)
	switch template {
	case "essay":
		w.body = makeFace("IBMPlexSerif-Regular", fonts.Serif)
		w.bold = makeFace("IBMPlexSerif-Bold", fonts.SerifBold)
		w.heading = makeFace("LibreFranklin-Bold", fonts.EssayHeading)
		w.spare = makeFace("IBMPlexSans-Bold", fonts.SansBold)
	case "brief":
		w.body = makeFace("IBMPlexSans-Regular", fonts.Sans)
		w.bold = makeFace("IBMPlexSans-Bold", fonts.SansBold)
		w.heading = makeFace("Newsreader-Bold", fonts.BriefHeading)
		w.spare = makeFace("IBMPlexSerif-Bold", fonts.SerifBold)
	default:
		w.body = makeFace("FiraCode-Regular", fonts.Mono)
		w.bold = makeFace("FiraCode-Bold", fonts.MonoBold)
		w.heading = makeFace("FiraSans-Bold", fonts.MonoHeading)
		w.spare = w.bold
	}
}

func (w *writer) font(g glyph, heading bool) *face {
	// As in written.css, a heading takes the characters that its font lacks
	// from the next one.
	if g.gothic {
		face := w.title
		if !heading || g.articleTitle {
			face = w.gothic
		}
		if !heading || w.has(face, g.ch) {
			return face
		}
	}
	if heading {
		// Libre Franklin has only four Greek letters, and a word gets one font.
		// Its loose accents would stand over the next letter here.
		other := g.ch >= 0x300 && g.ch < 0x400 && w.heading.name == "LibreFranklin-Bold"
		if !other && w.has(w.heading, g.ch) {
			return w.heading
		}
		return w.spare
	}
	if g.bold {
		return w.bold
	}
	return w.body
}

func (w *writer) tracking(g glyph, heading bool) float64 {
	if g.gothic {
		return 0
	}
	if heading {
		return w.style.headTracking
	}
	return w.style.tracking
}

// use selects a face, loading it the first time.
func (w *writer) use(f *face, size float64) bool {
	if w.err == nil && f.widths == nil {
		if len(f.data) == 0 {
			w.err = errContent
			return false
		}
		w.err = w.pdf.AddTTFFontData(f.name, f.data)
		f.widths = make(map[rune]float64)
	}
	if w.err == nil {
		w.err = w.pdf.SetFont(f.name, "", size)
	}
	return w.err == nil
}

// has reports whether a face can show a character.
func (w *writer) has(f *face, ch rune) bool {
	if _, ok := f.widths[ch]; ok {
		return true
	}
	if ch > 0xffff || !w.use(f, 1000) {
		return false
	}
	ok, err := w.pdf.IsCurrFontContainGlyph(ch)
	return err == nil && ok
}

// Measure in ems once per distinct character and face. Use the PDF library's
// actual advances for wrapping and positioning adjacent runs of bold text.
func (w *writer) advance(g glyph, heading bool) float64 {
	if w.err != nil {
		return cell
	}
	f := w.font(g, heading)
	tracking := w.tracking(g, heading)
	if val, ok := f.widths[g.ch]; ok {
		return val + tracking
	}
	if !w.has(f, g.ch) {
		if w.err == nil {
			w.err = ErrGlyph
		}
		return cell
	}
	if !w.use(f, 1000) {
		return cell
	}
	measured, err := w.pdf.MeasureTextWidth(string(g.ch))
	if err != nil {
		w.err = err
		return cell
	}
	f.widths[g.ch] = measured / 1000
	return measured/1000 + tracking
}

func (w *writer) draw(box region) error {
	y := box.y
	for i, l := range box.rows {
		y += between(box.rows, i)
		baseline := y + l.size
		x := box.x + l.indent
		if l.quoted {
			w.pdf.SetStrokeColor(140, 140, 140)
			w.pdf.SetLineWidth(1)
			w.pdf.Line(box.x+2, y, box.x+2, y+l.step)
		}
		if l.marker != "" {
			offset := markerWidth(l.marker)
			for _, r := range l.marker {
				w.advance(glyph{ch: r}, false)
			}
			if w.err != nil {
				return w.err
			}
			if err := w.pdf.SetFont(w.body.name, "", bodySize); err != nil {
				return err
			}
			w.pdf.SetXY(x-offset, baseline)
			if err := w.pdf.Text(l.marker); err != nil {
				return err
			}
		}
		if l.cap != nil {
			if err := w.pdf.SetFont(w.gothic.name, "", l.cap.size); err != nil {
				return err
			}
			// Line the ink up with the text below, as on screen.
			w.pdf.SetXY(x-l.cap.width-0.04*l.cap.size, baseline+l.cap.drop)
			if err := w.pdf.Text(l.cap.text); err != nil {
				return err
			}
		}
		for chars := l.chars; len(chars) > 0; {
			heading := l.size != bodySize
			face := w.font(chars[0], heading)
			var part strings.Builder
			width := 0.0
			n := 0
			for n < len(chars) && w.font(chars[n], heading) == face {
				part.WriteRune(chars[n].ch)
				width += w.advance(chars[n], heading)
				n++
			}
			if w.err != nil {
				return w.err
			}
			if err := w.pdf.SetFont(face.name, "", l.size); err != nil {
				return err
			}
			if err := w.pdf.SetCharSpacing(w.tracking(chars[0], heading) * l.size); err != nil {
				return err
			}
			w.pdf.SetXY(x, baseline)
			if err := w.pdf.Text(part.String()); err != nil {
				return err
			}
			if err := w.pdf.SetCharSpacing(0); err != nil {
				return err
			}
			x += width * l.size
			chars = chars[n:]
		}
		y += l.step
	}
	return nil
}

// Render embeds only the selected local fonts and the characters in use.
func Render(source string, fonts Fonts) ([]byte, error) {
	if len(source) > 32<<20 {
		return nil, errLarge
	}
	var doc node
	if err := json.Unmarshal([]byte(source), &doc); err != nil {
		return nil, errContent
	}
	var w writer
	w.setup(doc.Attrs.Template, fonts)
	pages, err := layoutDocument(doc, w.advance)
	if w.err != nil {
		return nil, w.err
	}
	if err != nil {
		return nil, err
	}
	for _, page := range pages {
		w.pdf.AddPage()
		for _, box := range page {
			if err = w.draw(box); err != nil {
				return nil, err
			}
		}
	}
	data, err := w.pdf.GetBytesPdfReturnErr()
	if err != nil || len(data) < 8 || string(data[:5]) != "%PDF-" {
		return nil, errors.New("Written could not prepare the PDF.")
	}
	return data, nil
}
