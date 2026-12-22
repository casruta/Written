package files

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

var original = []byte("PK\x03\x04A cold blue morning")
var modified = []byte("PK\x03\x04A still blue morning")

func TestWriteSaveAndReopen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "Été and 日本語.docx")
	f, err := WriteDocument(path, original, nil)
	if err != nil || !f.Current() {
		t.Fatal(f, err)
	}
	newFile, err := WriteDocument(path, modified, f)
	if err != nil || !newFile.Current() || f.Current() {
		t.Fatal(f, err)
	}
	data, g, err := Read(path)
	if err != nil || !bytes.Equal(data, modified) || *g != *newFile {
		t.Fatal("round trip did not match", err)
	}
}

func TestExternalChangeAndDeletion(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "ferry.docx")
	f, err := WriteDocument(path, original, nil)
	if err != nil {
		t.Fatal(err)
	}
	disk := bytes.ReplaceAll(original, []byte("cold"), []byte("warm"))
	if err = os.WriteFile(path, disk, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = WriteDocument(path, modified, f); !errors.Is(err, ErrConflict) {
		t.Fatal("changed file overwritten", err)
	}
	after, _ := os.ReadFile(path)
	if !bytes.Equal(after, disk) {
		t.Fatal("external edits lost")
	}
	if err = os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if _, err = WriteDocument(path, modified, f); !errors.Is(err, ErrConflict) {
		t.Fatal("moved file recreated", err)
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) > 0 {
		t.Fatal("staging files left behind", entries)
	}
}
func TestInvalidOutputAndWrongPath(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "test.docx")
	if _, err := WriteDocument(path, []byte("oops"), nil); err == nil {
		t.Fatal("accepted invalid file")
	}
	if _, err := WriteDocument(path+".txt", modified, nil); err == nil {
		t.Fatal("accepted wrong extension")
	}
	if _, err := WriteDocument(path, modified, &Target{Path: path + ".other"}); !errors.Is(err, ErrConflict) {
		t.Fatal("different path accepted")
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("unexpected output")
	}
}
func TestSuggest(t *testing.T) {
	for sample, want := range map[string]string{
		"   Title\nwith\ttabs ": "Title with tabs.docx", "   .* |  < > ": "Untitled.docx",
		"Why?": "Why.docx", "a/b\\c:d": "a b c d.docx", "CON": "_CON.docx", "com1.txt": "_com1.txt.docx",
		"雪 ☀️": "雪 ☀️.docx",
	} {
		if got := Suggest(sample, ".docx"); got != want {
			t.Errorf("%q yielded %q, wanted %q", sample, got, want)
		}
	}
	if n := len([]rune(Suggest(strings.Repeat("🐈", 200), ".md"))); n > 91 {
		t.Fatal(n)
	}
}
func TestTooLarge(t *testing.T) {
	path := filepath.Join(t.TempDir(), "huge.docx")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	err = f.Truncate(MaxFile + 1)
	f.Close()
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := Read(path); !errors.Is(err, ErrSize) {
		t.Fatal("input incorrectly accepted", err)
	}
}
func TestRecoveryFailurePreservesOriginal(t *testing.T) {
	copyData := func(data []byte) ([]byte, error) { return data, nil }
	r := Recovery{filepath.Join(t.TempDir(), "state"), copyData, copyData}
	if got, err := r.Load(); err != nil || got.Draft != nil {
		t.Fatal(got, err)
	}
	const snapshot = `{"cursor":12,"dirty":true,"text":"一日"}`
	target := &Target{Path: "file.docx"}
	if err := r.Save(target, snapshot); err != nil {
		t.Fatal(err)
	}
	if err := r.Save(nil, "bad json"); err == nil {
		t.Fatal("invalid recovery accepted")
	}
	r.Seal = func(b []byte) ([]byte, error) { return nil, errors.New("storage unavailable") }
	if err := r.Save(nil, "{}"); err == nil {
		t.Fatal("encryption error ignored")
	}
	got, err := r.Load()
	if err != nil || string(got.Draft) != snapshot || !reflect.DeepEqual(got.Target, target) {
		t.Fatal(got, err)
	}
}

func TestRecoveryPreservesLiteralMarkupAndRejectsEmptyOutput(t *testing.T) {
	identity := func(data []byte) ([]byte, error) { return data, nil }
	r := Recovery{filepath.Join(t.TempDir(), "state"), identity, identity}
	draft := `{"text":"` + strings.Repeat("<&>", 500) + `"}`
	if err := r.Save(nil, draft); err != nil {
		t.Fatal(err)
	}
	r.Seal = func([]byte) ([]byte, error) { return nil, nil }
	if err := r.Save(nil, "{}"); err == nil {
		t.Fatal("empty recovery output accepted")
	}
	saved, err := r.Load()
	if err != nil || string(saved.Draft) != draft {
		t.Fatal("literal draft changed", err)
	}
}
