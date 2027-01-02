//go:build windows

package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	rt "github.com/wailsapp/wails/v2/pkg/runtime"

	"written.local/written/internal/files"
)

func TestDesktopSession(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "Writer’s draft.docx")
	content := []byte("PK\x03\x04First draft")
	if err := os.WriteFile(path, content, 0600); err != nil {
		t.Fatal(err)
	}
	store := files.Recovery{Path: filepath.Join(dir, "Resume.dat"), Seal: files.Seal, Open: files.Open}
	app := &Desktop{recovery: store, launch: path}
	if !app.Restore().HasLaunch {
		t.Fatal("launch path not detected")
	}
	choice, err := app.Choose(true)
	if err != nil || choice.Base64 != base64.StdEncoding.EncodeToString(content) || choice.Name != "Writer’s draft.docx" {
		t.Fatal(choice, err)
	}
	const draft = `{"doc":{"type":"doc","content":[]},"dirty":true,"cursor":1}`
	if err = app.Begin(true, false, draft); err != nil {
		t.Fatal(err)
	}
	if err = app.Remember(draft); err != nil {
		t.Fatal(err)
	}
	opened := &Desktop{recovery: store}
	s := opened.Restore()
	if s.Snapshot != draft || s.Filename != choice.Name || s.Warning != "" {
		t.Fatal(s)
	}
	updated := []byte("PK\x03\x04Revised draft")
	result, err := opened.Save(base64.StdEncoding.EncodeToString(updated), "", false)
	if err != nil || result != choice.Name {
		t.Fatal(result, err)
	}
	if err = opened.Remember(draft); err != nil {
		t.Fatal(err)
	}
	read, _ := os.ReadFile(path)
	if string(read) != string(updated) {
		t.Fatal("save failed")
	}
	if err = os.WriteFile(path, content, 0600); err != nil {
		t.Fatal(err)
	}
	_, err = opened.Save(base64.StdEncoding.EncodeToString(updated), "", false)
	if !errors.Is(err, files.ErrConflict) {
		t.Fatal("outside change not caught", err)
	}
	fork := &Desktop{recovery: store}
	s = fork.Restore()
	if s.Filename != "" || s.Warning == "" || s.Snapshot != draft || fork.active != nil {
		t.Fatal("draft should be detached", s)
	}
	if err = fork.Begin(false, false, `{"dirty":false}`); err != nil {
		t.Fatal(err)
	}
	if _, err = fork.Choose(true); err != nil {
		t.Fatal("second open failed", err)
	}
}
func TestUnreadableRecoveryBackedUp(t *testing.T) {
	path := filepath.Join(t.TempDir(), "Resume.dat")
	if err := os.WriteFile(path, []byte("damaged data"), 0600); err != nil {
		t.Fatal(err)
	}
	d := &Desktop{recovery: files.Recovery{Path: path, Seal: files.Seal, Open: files.Open}}
	if !strings.Contains(d.Restore().Warning, "backup") {
		t.Fatal("no recovery warning")
	}
	backup, _ := filepath.Glob(path + ".*.bak")
	if len(backup) != 1 {
		t.Fatal(backup)
	}
	data, err := os.ReadFile(backup[0])
	if err != nil || string(data) != "damaged data" {
		t.Fatal("old draft lost")
	}
}

func TestOnlyInheritPreviousDraftOnce(t *testing.T) {
	dir := t.TempDir()
	legacy := files.Recovery{Path: filepath.Join(dir, "old.dat"), Seal: files.Seal, Open: files.Open}
	current := files.Recovery{Path: filepath.Join(dir, "new.dat"), Seal: files.Seal, Open: files.Open}
	const draft = `{"doc":{"type":"doc","content":[{"type":"paragraph"}]},"dirty":true,"cursor":1}`
	if err := legacy.Save(nil, draft); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(legacy.Path)
	if err != nil {
		t.Fatal(err)
	}
	app := &Desktop{recovery: current, legacyPath: legacy.Path}
	if s := app.Restore(); s.Warning != "" || s.Snapshot != draft {
		t.Fatalf("draft not recovered: %+v", s)
	}
	if s, err := current.Load(); err != nil || string(s.Draft) != draft {
		t.Fatal("copy was not saved", s, err)
	}
	const next = `{"dirty":false,"cursor":2}`
	if err := app.Remember(next); err != nil {
		t.Fatal(err)
	}
	reopened := &Desktop{recovery: current, legacyPath: legacy.Path}
	if s := reopened.Restore(); s.Snapshot != next {
		t.Fatal("current draft was overwritten", s)
	}
	after, err := os.ReadFile(legacy.Path)
	if err != nil || string(after) != string(before) {
		t.Fatal("previous app data changed", err)
	}
}

func TestWindowsExportFormats(t *testing.T) {
	const doc = `{"type":"doc","attrs":{"columns":2},"content":[{"type":"heading","attrs":{"level":1},"content":[{"type":"text","text":"A two column paper"}]},{"type":"paragraph","content":[{"type":"text","text":"Café • Δ ∑ α 2026"}]}]}`
	data, ext, _, err := exportBytes(doc, "pdf")
	if err != nil || ext != ".pdf" || !strings.HasPrefix(string(data), "%PDF-") || !strings.Contains(string(data), "%%EOF") {
		t.Fatal("bad PDF export", err, len(data))
	}
	md, ext, _, err := exportBytes("# Title\n\n**Body**\n", "md")
	if err != nil || ext != ".md" || string(md) != "# Title\n\n**Body**\n" {
		t.Fatal("bad Markdown export", err, string(md))
	}
	if _, _, _, err := exportBytes(doc, "txt"); err == nil {
		t.Fatal("unexpected text export")
	}
	if _, _, _, err := exportBytes(strings.ReplaceAll(doc, "Café", "東京"), "pdf"); err == nil {
		t.Fatal("unsupported glyph was dropped")
	}
}

func TestCaptureLocationsPersistAndSwitch(t *testing.T) {
	dir := t.TempDir()
	store := files.Recovery{Path: filepath.Join(dir, "Resume.dat"), Seal: files.Seal, Open: files.Open}
	const draft = `{"doc":{"type":"doc","content":[{"type":"paragraph"}]},"dirty":true,"cursor":1}`
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 48, 36))); err != nil {
		t.Fatal(err)
	}
	encoded := base64.StdEncoding.EncodeToString(buf.Bytes())
	app := &Desktop{recovery: store}
	if name, err := app.Capture(encoded); name != "" || err != nil {
		t.Fatal("unexpected capture before save", name, err)
	}
	for _, ext := range []string{".md", ".txt", ".docx"} {
		folder := t.TempDir()
		input := filepath.Join(folder, "Été 日"+ext)
		if err := os.WriteFile(input, []byte("source"), 0600); err != nil {
			t.Fatal(err)
		}
		app.launch = input
		if _, err := app.Choose(true); err != nil {
			t.Fatal(err)
		}
		if err := app.Begin(ext == ".docx", ext != ".docx", draft); err != nil {
			t.Fatal(err)
		}
		if err := app.Remember(draft); err != nil {
			t.Fatal(err)
		}
		app = &Desktop{recovery: store}
		restored := app.Restore()
		if restored.Warning != "" || (restored.Filename != "") != (ext == ".docx") {
			t.Fatal(restored)
		}
		name, err := app.Capture(encoded)
		if err != nil || !strings.HasSuffix(name, ".png") {
			t.Fatal(name, err)
		}
		picture, err := os.ReadFile(filepath.Join(folder, name))
		if err != nil || !bytes.Equal(buf.Bytes(), picture) {
			t.Fatal("missing or changed image", err)
		}
		if _, err = app.Capture("bad"); err == nil {
			t.Fatal("accepted malformed image")
		}
		if err = app.Begin(false, false, draft); err != nil {
			t.Fatal(err)
		}
		if n, e := app.Capture(encoded); n != "" || e != nil {
			t.Fatal("new document reused a previous folder", n, e)
		}
	}
}

// Exercise the Windows host with only the user's dialog choice substituted.
// All exports, captures, folder creation and recovery use the real disk.
func TestDocumentFolderAcrossExports(t *testing.T) {
	dir := t.TempDir()
	store := files.Recovery{Path: filepath.Join(t.TempDir(), "Resume.dat"), Seal: files.Seal, Open: files.Open}
	var pick string
	var options rt.SaveDialogOptions
	choosePath := func(_ context.Context, shown rt.SaveDialogOptions) (string, error) {
		options = shown
		return pick, nil
	}
	app := &Desktop{saveDialog: choosePath, recovery: store}
	const draft = `{"doc":{"type":"doc","content":[{"type":"paragraph"}]},"dirty":true,"cursor":1}`
	const source = "i dont...  --  'correct'  \n\n"
	encoded := base64.StdEncoding.EncodeToString([]byte("PK\x03\x04Document"))
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 24, 30))); err != nil {
		t.Fatal(err)
	}
	shot := func(folder string) {
		t.Helper()
		name, err := app.Capture(base64.StdEncoding.EncodeToString(buf.Bytes()))
		if err != nil || name == "" {
			t.Fatal("no screenshot", err)
		}
		content, err := os.ReadFile(filepath.Join(folder, name))
		if err != nil || !bytes.Equal(content, buf.Bytes()) {
			t.Fatal("capture outside the document folder", name, err)
		}
	}
	if name, err := app.Save(encoded, "River", true); name != "" || err != nil || app.document() != nil {
		t.Fatal("cancel created a target", name, err)
	}
	first := filepath.Join(dir, "River")
	pick = filepath.Join(dir, "River.md")
	if name, err := app.Export(source, "River", "md"); err != nil || name != filepath.Join("River", "River.md") {
		t.Fatal("first Markdown save", name, err)
	}
	shot(first)
	if err := app.Remember(draft); err != nil {
		t.Fatal(err)
	}
	app = &Desktop{saveDialog: choosePath, recovery: store}
	if state := app.Restore(); state.Snapshot != draft || state.Filename != "" {
		t.Fatal(state)
	}
	shot(first)
	pick = filepath.Join(first, "River.docx")
	if name, err := app.Save(encoded, "Other", false); err != nil || name != "River.docx" ||
		options.DefaultDirectory != first || options.DefaultFilename != name || app.source != nil {
		t.Fatal("Word should start beside Markdown", name, options, err)
	}
	pick = filepath.Join(first, "River.pdf")
	if _, err := app.Export(`{"type":"doc","content":[{"type":"paragraph"}]}`, "Other", "pdf"); err != nil ||
		options.DefaultDirectory != first || options.DefaultFilename != "River.pdf" {
		t.Fatal("PDF should use the current folder", options, err)
	}
	shot(first)
	second := filepath.Join(dir, "Harbour")
	pick = filepath.Join(dir, "Harbour.docx")
	if name, err := app.Save(encoded, "River", true); err != nil || name != filepath.Join("Harbour", "Harbour.docx") {
		t.Fatal("Word copy", name, err)
	}
	pick = filepath.Join(dir, "Separate.md")
	if _, err := app.Export(source, "Harbour", "md"); err != nil {
		t.Fatal(err)
	}
	shot(second)
	pick = ""
	if name, err := app.Save(encoded, "New copy", true); err != nil || name != "" {
		t.Fatal("cancel copy", name, err)
	}
	shot(second)
	if b, err := os.ReadFile(filepath.Join(first, "River.md")); err != nil || string(b) != source {
		t.Fatal("changed source", string(b), err)
	}
	for folder, want := range map[string]int{first: 6, second: 3, filepath.Join(dir, "Separate"): 1} {
		files, err := os.ReadDir(folder)
		if err != nil || len(files) != want {
			t.Fatalf("unexpected contents of %s: %v %v", folder, files, err)
		}
	}
}

func TestPDFTemplateFonts(t *testing.T) {
	for _, preset := range []struct{ key, heading, body string }{
		{"mono", "FiraSans-Bold", "FiraCode-Regular"},
		{"essay", "LibreFranklin-Bold", "IBMPlexSerif-Regular"},
		{"brief", "Newsreader-Bold", "IBMPlexSans-Regular"},
	} {
		source := `{"type":"doc","attrs":{"columns":2,"dropCap":true,"template":"` + preset.key + `"},"content":[{"type":"heading","attrs":{"level":1},"content":[{"type":"text","text":"This is a heading"}]},{"type":"paragraph","content":[{"type":"text","text":"Walking in the rain."},{"type":"text","text":" More words.","marks":[{"type":"bold"}]}]}]}`
		data, _, _, err := exportBytes(source, "pdf")
		if err != nil || !bytes.Contains(data, []byte(preset.heading)) || !bytes.Contains(data, []byte(preset.body)) || !bytes.Contains(data, []byte("ManufacturingConsent")) {
			t.Fatal(preset.key, err)
		}
		// A title typed with ## uses its own face, not the drop cap font.
		source = strings.Replace(strings.Replace(source, `"dropCap":true`, `"dropCap":false`, 1), `"level":1`, `"level":1,"gothic":true`, 1)
		data, _, _, err = exportBytes(source, "pdf")
		if err != nil || !bytes.Contains(data, []byte("WrittenFraktur")) || bytes.Contains(data, []byte("ManufacturingConsent")) {
			t.Fatal(preset.key, "Gothic title", err)
		}
	}
}

func TestProtectedLayersSurviveDocumentSwitch(t *testing.T) {
	dir := t.TempDir()
	store := files.Recovery{Path: filepath.Join(dir, "Resume.dat"), Seal: files.Seal, Open: files.Open}
	target, err := files.WriteDocument(filepath.Join(dir, "Essay.docx"), []byte("PK\x03\x04Word"), nil)
	if err != nil {
		t.Fatal(err)
	}
	app := &Desktop{recovery: store, active: target}
	const layers = `{"previous":"private alternate ending"}`
	const snapshot = `{"dirty":false,"layers":` + layers + `}`
	if err := app.Remember(snapshot); err != nil {
		t.Fatal(err)
	}
	if err := app.Begin(false, false, `{}`); err != nil {
		t.Fatal(err)
	}
	entries, err := filepath.Glob(filepath.Join(dir, "Layers", "*.dat"))
	if err != nil || len(entries) != 1 {
		t.Fatal(entries, err)
	}
	protected, err := os.ReadFile(entries[0])
	if err != nil || bytes.Contains(protected, []byte("private alternate ending")) {
		t.Fatal("missing or unprotected layer history", err)
	}
	reopened := &Desktop{recovery: store, launch: target.Path}
	if got, err := reopened.ChosenLayers(); err != nil || got != "" {
		t.Fatal("no pending file", got, err)
	}
	if _, err := reopened.Choose(true); err != nil {
		t.Fatal(err)
	}
	if got, err := reopened.ChosenLayers(); err != nil || got != layers {
		t.Fatal(got, err)
	}
	if err := reopened.Begin(true, false, snapshot); err != nil {
		t.Fatal(err)
	}
	if got, err := reopened.ChosenLayers(); err != nil || got != "" {
		t.Fatal("pending choice retained", got, err)
	}
}
