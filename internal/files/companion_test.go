package files

import (
	"bytes"
	"errors"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func picture(t *testing.T) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewRGBA(image.Rect(0, 0, 100, 80))); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}
func TestMatchingFolders(t *testing.T) {
	root := t.TempDir()
	wantName := "Montréal · 21.5"
	folder := filepath.Join(root, wantName)
	word, err := SaveSelection(filepath.Join(root, wantName+".docx"), original, nil)
	if err != nil || word.Path != filepath.Join(folder, wantName+".docx") {
		t.Fatal(word, err)
	}
	if word.SavedName(filepath.Join(root, wantName+".docx")) != filepath.Join(wantName, wantName+".docx") ||
		word.SavedName(word.Path) != wantName+".docx" {
		t.Fatal("new folder should be visible on first save only")
	}
	if _, err = SaveSelection(word.Path, modified, word); err != nil {
		t.Fatal(err)
	}
	md, err := SaveSelection(filepath.Join(folder, wantName+".md"), []byte("teh...  "), nil)
	if err != nil || filepath.Dir(md.Path) != folder || !md.Unchanged() {
		t.Fatal(md, err)
	}
	if _, err = SaveSelection(filepath.Join(root, wantName+".docx"), original, nil); !errors.Is(err, ErrFolderExists) {
		t.Fatal("unapproved overwrite", err)
	}
	if data, _ := os.ReadFile(word.Path); !bytes.Equal(data, modified) {
		t.Fatal("original lost")
	}
	next, err := SaveSelection(filepath.Join(root, "New name.md"), []byte("next"), nil)
	if err != nil || next.Path != filepath.Join(root, "New name", "New name.md") {
		t.Fatal(next, err)
	}
	entries, _ := os.ReadDir(folder)
	if len(entries) != 2 {
		t.Fatal("unexpected nested folder", entries)
	}
}
func TestPictureStaysWithDocument(t *testing.T) {
	root := t.TempDir()
	img := picture(t)
	now := time.Date(2026, 2, 3, 4, 5, 6, 0, time.UTC)
	for _, ext := range []string{".md", ".docx", ".txt"} {
		file := filepath.Join(root, "Draft"+ext)
		if err := os.WriteFile(file, original, 0600); err != nil {
			t.Fatal(err)
		}
		_, ref, err := Read(file)
		if err != nil {
			t.Fatal(err)
		}
		for range 2 {
			name, err := SavePicture(ref, img, now)
			if err != nil || !strings.HasPrefix(name, "Written 2026-02-03 04.05.06") || filepath.Ext(name) != ".png" {
				t.Fatal(name, err)
			}
			if strings.Contains(name, "Draft") {
				t.Fatal("the image filename leaked the document title", name)
			}
			if saved, err := os.ReadFile(filepath.Join(root, name)); err != nil || !bytes.Equal(saved, img) {
				t.Fatal("PNG corrupt", err)
			}
		}
		if !ref.Unchanged() {
			t.Fatal("text modified by capture")
		}
		if err := os.WriteFile(file, modified, 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := SavePicture(ref, img, now); err == nil {
			t.Fatal("capture on changed file")
		}
		if err := os.Rename(file, file+".moved"); err != nil {
			t.Fatal(err)
		}
		if _, err := SavePicture(ref, img, now); err == nil {
			t.Fatal("capture on missing document")
		}
	}
	images, _ := filepath.Glob(filepath.Join(root, "*.png"))
	if len(images) != 6 {
		t.Fatal("name collisions", images)
	}
}

func TestRejectInvalidCompanions(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{"..md", ".md", "bad .md", "file.exe", "image.png"} {
		if _, err := SaveSelection(filepath.Join(root, name), original, nil); err == nil {
			t.Fatal("accepted", name)
		}
	}
	entries, _ := os.ReadDir(root)
	if len(entries) != 0 {
		t.Fatal(entries)
	}
	target, err := SaveSelection(filepath.Join(root, "Title.md"), []byte("words"), nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, data := range [][]byte{nil, original, picture(t)[:45]} {
		if _, err := SavePicture(target, data, time.Now()); !errors.Is(err, ErrImage) {
			t.Fatal("bad picture accepted", err)
		}
	}
	if !target.Unchanged() {
		t.Fatal("damaged original")
	}
	entries, _ = os.ReadDir(filepath.Dir(target.Path))
	if len(entries) != 1 {
		t.Fatal(entries)
	}
}
