package files

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"time"
)

var ErrFolderExists = errors.New("That folder already exists. Save inside it or choose a different name.")
var ErrImage = errors.New("Written couldn’t save this picture. Select a smaller region and try again.")

// SavedName shows what was created inside the chosen directory, without
// sending the user's full filesystem path to the editor.
func (t *Target) SavedName(chosen string) string {
	leaf := filepath.Base(t.Path)
	if t.Path == chosen {
		return leaf
	}
	return filepath.Join(filepath.Base(filepath.Dir(t.Path)), leaf)
}

// SaveSelection receives the path chosen in the system save dialog. Never move
// existing files or redirect an overwrite approval to a different file.
func SaveSelection(path string, data []byte, expected *Target) (*Target, error) {
	leaf := filepath.Base(path)
	ext := filepath.Ext(leaf)
	stem := strings.TrimSuffix(leaf, ext)
	word := strings.EqualFold(ext, ".docx")
	if !word && !strings.EqualFold(ext, ".md") {
		return nil, errors.New("Choose a Word or Markdown filename.")
	}
	if len(data) > MaxFile {
		return nil, ErrSize
	}
	if word && (len(data) < 4 || string(data[:4]) != "PK\x03\x04") {
		return nil, errors.New("The Word document could not be prepared.")
	}
	if expected != nil {
		if !word {
			return nil, ErrConflict
		}
		return WriteDocument(path, data, expected)
	}
	if !filepath.IsAbs(path) || !filepath.IsLocal(stem) || strings.TrimRight(stem, ". ") != stem || strings.ContainsAny(stem, "/\\:") {
		return nil, errors.New("Choose a valid name for the document folder.")
	}
	parent := filepath.Dir(path)
	_, err := os.Lstat(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if err == nil || strings.EqualFold(filepath.Base(parent), stem) {
		// An existing file was explicitly chosen in the native save dialog,
		// or the selected directory already has the document's name.
		if err == nil {
			err = Commit(path, data, nil)
		} else {
			err = writeNew(path, data)
		}
		if err != nil {
			return nil, err
		}
	} else {
		dir := filepath.Join(parent, stem)
		if err = os.Mkdir(dir, 0700); err != nil {
			if errors.Is(err, os.ErrExist) {
				return nil, ErrFolderExists
			}
			return nil, err
		}
		path = filepath.Join(dir, leaf)
		if err = writeNew(path, data); err != nil {
			_ = os.Remove(dir) // Only remove our still-empty directory.
			return nil, err
		}
	}
	return &Target{Path: path, Hash: sha256.Sum256(data)}, nil
}

// A new file may never overwrite a pre-existing capture or a file created
// between showing the save dialog and writing a new document folder.
func writeNew(path string, data []byte) error {
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	_, err = file.Write(data)
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = os.Remove(path)
	}
	return err
}

// SavePicture can only create a PNG beside the document already selected
// by the user. The web view never supplies a destination path or filename.
func SavePicture(text *Target, data []byte, now time.Time) (string, error) {
	if text == nil {
		return "", ErrConflict
	}
	ext := strings.ToLower(filepath.Ext(text.Path))
	if (ext != ".docx" && ext != ".md" && ext != ".txt") || !text.Unchanged() {
		return "", errors.New("This document moved or changed. Save a new copy before taking a screenshot.")
	}
	if len(data) > MaxFile {
		return "", ErrImage
	}
	config, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width > 8192 || config.Height > 8192 || config.Width*config.Height > 16_777_216 {
		return "", ErrImage
	}
	if _, err = png.Decode(bytes.NewReader(data)); err != nil {
		return "", ErrImage
	}
	// The title can come from an opening sentence outside the selected area.
	// Keep it out of the image filename when the PNG leaves its folder.
	base := "Written " + now.Format("2006-01-02 15.04.05")
	for n := 1; n <= 1000; n++ {
		picture := base
		if n > 1 {
			picture += fmt.Sprintf(" (%d)", n)
		}
		picture += ".png"
		path := filepath.Join(filepath.Dir(text.Path), picture)
		err = writeNew(path, data)
		if errors.Is(err, os.ErrExist) {
			continue
		}
		if err != nil {
			return "", err
		}
		return picture, nil
	}
	return "", errors.New("Couldn’t find an unused picture name. Try again in a moment.")
}
