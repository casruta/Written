// Package window remembers where the main window was and keeps it on screen.
package window

import (
	"encoding/json"
	"errors"
	"io"
	"os"

	"written.local/written/internal/files"
)

const (
	maxFile = 4 << 10
	// Anything outside these limits is a damaged file, not a real window.
	minSide, maxSide = 100, 1 << 15
	maxOffset        = 1 << 17
	minDPI, maxDPI   = 48, 1920
)

// Rect holds screen pixels, with right and bottom just outside the area.
type Rect struct {
	Left, Top, Right, Bottom int32
}

func (r Rect) Width() int32  { return r.Right - r.Left }
func (r Rect) Height() int32 { return r.Bottom - r.Top }

// State is the window's normal size and position. A maximized window returns
// to it when it is restored.
type State struct {
	Rect
	Maximized bool
	// DPI is the display scale the size was measured at. 96 is 100%.
	DPI int32
}

func (s State) valid() bool {
	for _, edge := range []int32{s.Left, s.Top, s.Right, s.Bottom} {
		if edge < -maxOffset || edge > maxOffset {
			return false
		}
	}
	return s.DPI >= minDPI && s.DPI <= maxDPI && s.Width() >= minSide && s.Width() <= maxSide && s.Height() >= minSide && s.Height() <= maxSide
}

// Load reports false when there is no usable state, so the caller can open
// the window as it does the first time.
func Load(path string) (State, bool) {
	f, err := os.Open(path)
	if err != nil {
		return State{}, false
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxFile+1))
	if err != nil || len(data) > maxFile {
		return State{}, false
	}
	var state State
	if json.Unmarshal(data, &state) != nil || !state.valid() {
		return State{}, false
	}
	return state, true
}

func Save(path string, state State) error {
	if !state.valid() {
		return errors.New("unusable window position")
	}
	data, err := json.Marshal(state)
	if err != nil {
		return err
	}
	return files.Commit(path, data, nil)
}

// Scaled keeps the corner and gives the size that looks the same at dpi.
func (s State) Scaled(dpi int32) Rect {
	r := s.Rect
	if dpi != s.DPI && dpi >= minDPI && dpi <= maxDPI {
		r.Right = r.Left + int32(int64(r.Width())*int64(dpi)/int64(s.DPI))
		r.Bottom = r.Top + int32(int64(r.Height())*int64(dpi)/int64(s.DPI))
	}
	return r
}

// Fit moves a window fully inside area, and shrinks it only if it is larger.
func Fit(r, area Rect) Rect {
	width, height := min(r.Width(), area.Width()), min(r.Height(), area.Height())
	left := min(max(r.Left, area.Left), area.Right-width)
	top := min(max(r.Top, area.Top), area.Bottom-height)
	return Rect{left, top, left + width, top + height}
}
