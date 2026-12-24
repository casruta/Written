package window

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestFit(t *testing.T) {
	area := Rect{0, 0, 1920, 1032}
	left := Rect{-1920, 0, 0, 1080}
	for _, c := range []struct {
		name             string
		from, area, want Rect
	}{
		{"unchanged", Rect{100, 80, 900, 700}, area, Rect{100, 80, 900, 700}},
		{"half of the screen", Rect{960, 0, 1920, 1032}, area, Rect{960, 0, 1920, 1032}},
		{"monitor on the left", Rect{-1500, 50, -700, 650}, left, Rect{-1500, 50, -700, 650}},
		{"monitor removed", Rect{-1500, 50, -700, 650}, area, Rect{0, 50, 800, 650}},
		{"past the far corner", Rect{1800, 900, 2600, 1500}, area, Rect{1120, 432, 1920, 1032}},
		{"larger than the screen", Rect{-20, 40, 2540, 1400}, Rect{0, 0, 1280, 680}, Rect{0, 0, 1280, 680}},
	} {
		if got := Fit(c.from, c.area); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

func TestState(t *testing.T) {
	path := filepath.Join(t.TempDir(), "Window.json")
	if _, ok := Load(path); ok {
		t.Fatal("found a state before one was saved")
	}
	for _, want := range []State{{Rect{-900, 40, 100, 800}, false, 96}, {Rect{10, 20, 810, 620}, true, 144}} {
		if err := Save(path, want); err != nil {
			t.Fatal(err)
		}
		if got, ok := Load(path); !ok || got != want {
			t.Fatal(got, ok)
		}
	}
	if Save(path, State{Rect{0, 0, 0, 0}, false, 96}) == nil {
		t.Fatal("saved a window without a size")
	}
	if got, ok := Load(path); !ok || !got.Maximized {
		t.Fatal("a refused save changed the file")
	}
	for _, damaged := range []string{
		"", "null", "{", "[]", `{"Left":0}`,
		`{"Left":5,"Top":5,"Right":1,"Bottom":1,"DPI":96}`,
		`{"Left":-2147483648,"Top":0,"Right":2147483647,"Bottom":600,"DPI":96}`,
		`{"Left":0,"Top":0,"Right":800,"Bottom":600}`,
		`{"Left":0,"Top":0,"Right":800,"Bottom":600,"DPI":-96}`,
		`{"Left":0,"Top":0,"Right":99999999999,"Bottom":600,"DPI":96}`,
		`{"Left":0,"Top":0,"Right":800,"Bottom":600,"DPI":96}` + strings.Repeat(" ", maxFile),
	} {
		if err := os.WriteFile(path, []byte(damaged), 0600); err != nil {
			t.Fatal(err)
		}
		if got, ok := Load(path); ok {
			t.Fatalf("%.60q gave %v", damaged, got)
		}
	}
}

func TestScaled(t *testing.T) {
	state := State{Rect{-100, 40, 700, 640}, false, 96}
	for dpi, want := range map[int32]Rect{
		96:  state.Rect,
		192: {-100, 40, 1500, 1240},
		144: {-100, 40, 1100, 940},
		0:   state.Rect,
	} {
		if got := state.Scaled(dpi); got != want {
			t.Errorf("%d: %v, want %v", dpi, got, want)
		}
	}
}
