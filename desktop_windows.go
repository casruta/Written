//go:build windows

package main

import (
	_ "embed"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"

	rt "github.com/wailsapp/wails/v2/pkg/runtime"
	"written.local/written/internal/files"
	"written.local/written/internal/paper"
	"written.local/written/internal/update"
)

type Startup struct {
	Snapshot  string `json:"snapshot"`
	Filename  string `json:"filename"`
	Warning   string `json:"warning"`
	HasLaunch bool   `json:"hasLaunch"`
	Updated   string `json:"updated"`
}
type Choice struct {
	Name   string `json:"name"`
	Base64 string `json:"base64"`
}

// Restore offers the previous working copy even if the original file moved.
// A changed on-disk file is never silently overwritten.
func (a *Desktop) Restore() Startup {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := Startup{HasLaunch: a.launch != ""}
	if a.updated {
		out.Updated = version
		a.updated = false
	}
	s, err := a.recovery.Load()
	if err != nil {
		backup := a.recovery.Path + "." + time.Now().Format("20060102-150405") + ".bak"
		if os.Rename(a.recovery.Path, backup) != nil {
			out.Warning = "Couldn’t read the recovery draft. A new one will be saved separately."
			a.recovery.Path = backup + ".new"
		} else {
			out.Warning = "Couldn’t open the old recovery draft. A backup is in your local Written folder."
		}
		return out
	}
	// Only a missing Written session can inherit a draft from Linen. Keep the
	// old file intact, even if it cannot be read under this Windows account.
	if len(s.Draft) == 0 && a.legacyPath != "" {
		old := a.recovery
		old.Path = a.legacyPath
		if previous, loadErr := old.Load(); loadErr == nil && len(previous.Draft) > 0 {
			s = previous
			if saveErr := a.recovery.Save(s.Target, string(s.Draft)); saveErr != nil {
				out.Warning = "Your earlier draft is open. Save a Word document to keep it."
			}
		}
	}
	out.Snapshot = string(s.Draft)
	if s.Target != nil {
		if s.Target.Current() {
			a.active = s.Target
			out.Filename = filepath.Base(s.Target.Path)
		} else {
			out.Warning = "The original file moved or changed. Your last draft is open as a separate copy."
		}
	} else if s.Source != nil && s.Source.Unchanged() {
		a.source = s.Source
	}
	return out
}

func (a *Desktop) Ready() { a.ready.Store(true) }
func (a *Desktop) Finish() {
	a.RememberWindow()
	a.closing.Store(true)
	go rt.Quit(a.ctx)
}

type Update struct {
	Current string `json:"current"`
	Latest  string `json:"latest"`
}

// CheckUpdate asks the download page for a newer version. Latest is empty when
// there is none. Nothing about the user or the document is sent.
func (a *Desktop) CheckUpdate() (Update, error) {
	out := Update{Current: version}
	release, err := update.New(updateBase).Check(a.ctx, version)
	if err != nil {
		return out, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.release = release
	if release != nil {
		out.Latest = release.Version
	}
	return out, nil
}

// InstallUpdate replaces this executable. The running copy keeps working.
func (a *Desktop) InstallUpdate() error {
	a.mu.Lock()
	release, installed := a.release, a.installed
	a.mu.Unlock()
	if installed {
		// Closing was cancelled after an earlier update. It only needs a restart.
		return nil
	}
	path, err := executable()
	if err != nil {
		return update.ErrFolder
	}
	if err = update.New(updateBase).Install(a.ctx, release, path); err != nil {
		return err
	}
	a.mu.Lock()
	a.installed = true
	a.mu.Unlock()
	return nil
}

// Restart opens the installed update once this version has closed.
func (a *Desktop) Restart() error {
	if err := openUpdated(); err != nil {
		return errors.New("Written was updated. Close it and open it again to use the new version.")
	}
	a.Finish()
	return nil
}

func (a *Desktop) Remember(snapshot string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.recovery.SaveWithSource(a.active, a.source, snapshot); err != nil {
		return err
	}
	return a.recovery.SaveLayers(a.active, snapshot)
}

// ChosenLayers reads only the file selected through Choose. Begin still checks
// the pending file again before replacing the current recovery draft.
func (a *Desktop) ChosenLayers() (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.recovery.LoadLayers(a.pending)
}

func (a *Desktop) Choose(fromLaunch bool) (Choice, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.pending = nil
	var path string
	var err error
	if fromLaunch {
		path = a.launch
		a.launch = ""
	} else {
		path, err = rt.OpenFileDialog(a.ctx, rt.OpenDialogOptions{
			Title: "Open a document", Filters: []rt.FileFilter{
				{DisplayName: "Documents", Pattern: "*.docx;*.md;*.txt"},
				{DisplayName: "Word documents", Pattern: "*.docx"},
				{DisplayName: "Markdown", Pattern: "*.md"},
				{DisplayName: "Plain text", Pattern: "*.txt"},
			},
		})
	}
	if err != nil || path == "" {
		return Choice{}, err
	}
	ext := strings.ToLower(filepath.Ext(path))
	if ext != ".docx" && ext != ".md" && ext != ".txt" {
		return Choice{}, errors.New("Choose a .docx, .md or .txt file.")
	}
	data, file, err := files.Read(path)
	if err != nil {
		return Choice{}, files.FileError(err)
	}
	a.pending = file
	return Choice{filepath.Base(path), base64.StdEncoding.EncodeToString(data)}, nil
}

// Commit a pending choice only after it was parsed successfully and any
// unsaved changes in the current document have been dealt with.
func (a *Desktop) Begin(useChosen, plainText bool, snapshot string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	var target, source *files.Target
	if useChosen {
		if a.pending == nil || !a.pending.Current() {
			return files.ErrConflict
		}
		target = a.pending
	} else if plainText {
		if !a.pending.Unchanged() {
			return files.ErrConflict
		}
		ext := strings.ToLower(filepath.Ext(a.pending.Path))
		if ext != ".txt" && ext != ".md" {
			return files.ErrConflict
		}
		source = a.pending
	}
	if err := a.recovery.SaveWithSource(target, source, snapshot); err != nil {
		return err
	}
	a.active = target
	a.source = source
	a.pending = nil
	return nil
}

func (a *Desktop) document() *files.Target {
	if a.active != nil {
		return a.active
	}
	return a.source
}

func (a *Desktop) savePath(suggestion, ext, label string) (string, error) {
	dir := ""
	title := "Save " + label
	if ext == ".md" || ext == ".docx" {
		title += " in a matching folder"
	}
	if doc := a.document(); doc != nil {
		parent := filepath.Dir(doc.Path)
		if info, err := os.Stat(parent); err == nil && info.IsDir() {
			dir = parent
			if ext != ".docx" || a.active == nil {
				file := filepath.Base(doc.Path)
				suggestion = strings.TrimSuffix(file, filepath.Ext(file))
			}
		}
	}
	path, err := a.saveDialog(a.ctx, rt.SaveDialogOptions{
		Title: title, DefaultDirectory: dir, DefaultFilename: files.Suggest(suggestion, ext),
		Filters:              []rt.FileFilter{{DisplayName: label, Pattern: "*" + ext}},
		CanCreateDirectories: true,
	})
	if err != nil || path == "" {
		return "", err
	}
	if !strings.EqualFold(filepath.Ext(path), ext) {
		return "", errors.New("Choose a name ending in " + ext + ".")
	}
	return path, nil
}

func (a *Desktop) Save(encoded, suggestion string, asCopy bool) (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if len(encoded) > base64.StdEncoding.EncodedLen(files.MaxFile) {
		return "", files.ErrSize
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return "", errors.New("Couldn’t prepare the Word file.")
	}
	var path string
	expected := a.active
	if expected == nil || asCopy {
		path, err = a.savePath(suggestion, ".docx", "Word document")
		if err != nil || path == "" {
			return "", err
		}
		if expected == nil || !strings.EqualFold(path, expected.Path) {
			expected = nil
		} else {
			path = expected.Path
		}
	} else {
		path = expected.Path
	}
	file, err := files.SaveSelection(path, data, expected)
	if err != nil {
		return "", files.FileError(err)
	}
	a.active = file
	a.source = nil
	return file.SavedName(path), nil
}

// Only pixels from the app's own document renderer reach this method.
func (a *Desktop) Capture(encoded string) (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	doc := a.document()
	if doc == nil {
		return "", nil
	}
	if len(encoded) > base64.StdEncoding.EncodedLen(files.MaxFile) {
		return "", files.ErrImage
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return "", files.ErrImage
	}
	name, err := files.SavePicture(doc, data, time.Now())
	return name, files.FileError(err)
}

// Match the document templates with offline TrueType resources for PDF.
//
//go:embed ui/node_modules/firacode/distr/ttf/FiraCode-Regular.ttf
var regularPDF []byte

//go:embed ui/node_modules/firacode/distr/ttf/FiraCode-Bold.ttf
var boldPDF []byte

//go:embed ui/node_modules/@expo-google-fonts/ibm-plex-sans/400Regular/IBMPlexSans_400Regular.ttf
var sansRegularPDF []byte

//go:embed ui/node_modules/@expo-google-fonts/ibm-plex-sans/700Bold/IBMPlexSans_700Bold.ttf
var sansBoldPDF []byte

//go:embed ui/node_modules/@expo-google-fonts/ibm-plex-serif/400Regular/IBMPlexSerif_400Regular.ttf
var serifRegularPDF []byte

//go:embed ui/node_modules/@expo-google-fonts/ibm-plex-serif/700Bold/IBMPlexSerif_700Bold.ttf
var serifBoldPDF []byte

//go:embed ui/node_modules/@expo-google-fonts/manufacturing-consent/400Regular/ManufacturingConsent_400Regular.ttf
var gothicPDF []byte

//go:embed ui/fonts/WrittenFraktur.ttf
var titlePDF []byte

//go:embed ui/node_modules/@expo-google-fonts/fira-sans/700Bold/FiraSans_700Bold.ttf
var monoHeadingPDF []byte

//go:embed ui/node_modules/@expo-google-fonts/libre-franklin/700Bold/LibreFranklin_700Bold.ttf
var essayHeadingPDF []byte

//go:embed ui/node_modules/@expo-google-fonts/newsreader/700Bold/Newsreader_700Bold.ttf
var briefHeadingPDF []byte

var pdfFonts = paper.Fonts{Gothic: gothicPDF, Title: titlePDF, Mono: regularPDF, MonoBold: boldPDF, Sans: sansRegularPDF, SansBold: sansBoldPDF, Serif: serifRegularPDF, SerifBold: serifBoldPDF, MonoHeading: monoHeadingPDF, EssayHeading: essayHeadingPDF, BriefHeading: briefHeadingPDF}

func exportBytes(source, kind string) (data []byte, ext, label string, err error) {
	switch kind {
	case "pdf":
		data, err = paper.Render(source, pdfFonts)
		return data, ".pdf", "PDF document", err
	case "md":
		return []byte(source), ".md", "Markdown document", nil
	default:
		return nil, "", "", errors.New("Unknown export format.")
	}
}

// PDF and Markdown are copies, never a replacement for the editable target.
func (a *Desktop) Export(source, suggestion, kind string) (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	data, ext, label, err := exportBytes(source, kind)
	if errors.Is(err, paper.ErrGlyph) {
		// No path has been requested or touched. The UI can offer the system
		// print route for characters outside the bundled typeface.
		return "", errors.New("WRITTEN_SYSTEM_FONTS")
	}
	if err != nil {
		return "", err
	}
	path, err := a.savePath(suggestion, ext, label)
	if err != nil || path == "" {
		return "", err
	}
	if kind == "md" {
		file, err := files.SaveSelection(path, data, nil)
		if err != nil {
			return "", files.FileError(err)
		}
		if a.active == nil {
			a.source = file
		}
		return file.SavedName(path), nil
	}
	if err = files.Commit(path, data, nil); err != nil {
		return "", files.FileError(err)
	}
	return filepath.Base(path), nil
}
