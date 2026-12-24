package paper

import (
	"encoding/json"
	"errors"
	"strings"

	"github.com/signintech/gopdf"
)

type Fonts struct {
	Mono, MonoBold, Sans, SansBold, Serif, SerifBold, Gothic []byte
}

type face struct {
	name   string
	data   []byte
	widths map[rune]float64
}

type writer struct {
	pdf                         gopdf.GoPdf
	body, bold, heading, gothic *face
	style                       style
	err                         error
}

func (w *writer) setup(template string, fonts Fonts) {
	w.pdf.Start(gopdf.Config{PageSize: gopdf.Rect{W: pageWidth, H: pageHeight}})
	makeFace := func(name string, data []byte) *face { return &face{name: name, data: data} }
	w.style = styleFor(template)
	w.gothic = makeFace("ManufacturingConsent-Regular", fonts.Gothic)
	switch template {
	case "essay":
		w.body = makeFace("IBMPlexSerif-Regular", fonts.Serif)
		w.bold = makeFace("IBMPlexSerif-Bold", fonts.SerifBold)
		w.heading = makeFace("IBMPlexSans-Bold", fonts.SansBold)
	case "brief":
		w.body = makeFace("IBMPlexSans-Regular", fonts.Sans)
		w.bold = makeFace("IBMPlexSans-Bold", fonts.SansBold)
		w.heading = makeFace("IBMPlexSerif-Bold", fonts.SerifBold)
	default:
		w.body = makeFace("FiraCode-Regular", fonts.Mono)
		w.bold = makeFace("FiraCode-Bold", fonts.MonoBold)
		w.heading = w.bold
	}
}

func (w *writer) font(g glyph, heading bool) *face {
	if g.cap {
		return w.gothic
	}
	if heading {
		return w.heading
	}
	if g.bold {
		return w.bold
	}
	return w.body
}

func (w *writer) tracking(heading bool) float64 {
	if heading {
		return w.style.headTracking
	}
	return w.style.tracking
}

// Measure in ems once per distinct character and face. Use the PDF library's
// actual advances for wrapping and positioning adjacent runs of bold text.
func (w *writer) advance(g glyph, heading bool) float64 {
	if w.err != nil {
		return cell
	}
	f := w.font(g, heading)
	tracking := w.tracking(heading)
	if g.cap {
		tracking = 0
	}
	if val, ok := f.widths[g.ch]; ok {
		return val + tracking
	}
	if f.widths == nil {
		if len(f.data) == 0 {
			w.err = errContent
			return cell
		}
		if err := w.pdf.AddTTFFontData(f.name, f.data); err != nil {
			w.err = err
			return cell
		}
		f.widths = make(map[rune]float64)
	}
	if err := w.pdf.SetFont(f.name, "", 1000); err != nil {
		w.err = err
		return cell
	}
	if g.ch > 0xffff {
		w.err = ErrGlyph
		return cell
	}
	if ok, err := w.pdf.IsCurrFontContainGlyph(g.ch); err != nil || !ok {
		w.err = ErrGlyph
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
			bold := chars[0].bold
			heading := l.size != bodySize
			var part strings.Builder
			width := 0.0
			n := 0
			for n < len(chars) && chars[n].bold == bold {
				part.WriteRune(chars[n].ch)
				width += w.advance(chars[n], heading)
				n++
			}
			if w.err != nil {
				return w.err
			}
			if err := w.pdf.SetFont(w.font(chars[0], heading).name, "", l.size); err != nil {
				return err
			}
			if err := w.pdf.SetCharSpacing(w.tracking(heading) * l.size); err != nil {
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
