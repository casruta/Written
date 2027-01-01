package files

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestLayersAreBoundToSavedWordPathAndContents(t *testing.T) {
	dir := t.TempDir()
	identity := func(data []byte) ([]byte, error) { return data, nil }
	r := Recovery{Path: filepath.Join(dir, "Resume.dat"), Seal: identity, Open: identity}
	target, err := WriteDocument(filepath.Join(dir, "Frühling.docx"), original, nil)
	if err != nil {
		t.Fatal(err)
	}
	check := func(file *Target, want string) {
		t.Helper()
		if got, err := r.LoadLayers(file); err != nil || got != want {
			t.Fatalf("got %q, %v, want %q", got, err, want)
		}
	}
	const layers = `{"drafts":["Вчера","<today> & tomorrow"]}`
	const snapshot = `{"dirty":false,"layers":` + layers + `}`
	if err := r.SaveLayers(nil, snapshot); err != nil {
		t.Fatal(err)
	}
	check(nil, "")
	check(target, "")
	if err := r.SaveLayers(target, snapshot); err != nil {
		t.Fatal(err)
	}
	for _, draft := range []string{`{}`, `{"dirty":false}`, `{"dirty":false,"layers":null}`, `{"dirty":true,"layers":{"new":1}}`} {
		if err := r.SaveLayers(target, draft); err != nil {
			t.Fatal(err)
		}
	}
	check(target, layers)
	if _, err := os.Stat(r.Path); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("history touched session recovery", err)
	}
	copyFile, err := WriteDocument(filepath.Join(t.TempDir(), filepath.Base(target.Path)), original, nil)
	if err != nil {
		t.Fatal(err)
	}
	check(copyFile, "")
	changed, err := WriteDocument(target.Path, modified, target)
	if err != nil {
		t.Fatal(err)
	}
	check(target, "")
	check(changed, "")
	if err := r.SaveLayers(target, snapshot); !errors.Is(err, ErrConflict) {
		t.Fatal("stale snapshot accepted", err)
	}
	if _, err := WriteDocument(target.Path, original, changed); err != nil {
		t.Fatal(err)
	}
	check(target, layers)

	failing := r
	failing.Seal = func([]byte) ([]byte, error) { return nil, errors.New("seal failed") }
	if err := failing.SaveLayers(target, `{"dirty":false,"layers":{"new":2}}`); err == nil {
		t.Fatal("protection failure ignored")
	}
	check(target, layers)
	if err := os.WriteFile(r.layersFile(target).Path, []byte("damaged"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := r.LoadLayers(target); err == nil {
		t.Fatal("corrupt history silently accepted")
	}
}
