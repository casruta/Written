// Package files keeps filesystem authority in the desktop host. Editor messages
// contain document content, never an arbitrary path to read or overwrite.
package files

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode"
)

const MaxFile = 24 << 20
const MaxDraft = 64 << 20

type Target struct {
	Path string
	Hash [32]byte
}

type Session struct {
	Target *Target         `json:"target,omitempty"`
	Source *Target         `json:"source,omitempty"`
	Draft  json.RawMessage `json:"draft"`
}

var ErrConflict = errors.New("The file has changed outside Written. Use Save As to keep both versions.")
var ErrSize = errors.New("This file is too large. Written opens documents up to 24 MB.")

// A stamp includes the contents, so changing a file without changing its
// timestamp cannot silently replace the user's newer version.
func Read(path string) ([]byte, *Target, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, nil, err
	}
	defer f.Close()
	stat, err := f.Stat()
	if err != nil {
		return nil, nil, err
	}
	if !stat.Mode().IsRegular() {
		return nil, nil, errors.New("Choose a regular document file.")
	}
	if stat.Size() > MaxFile {
		return nil, nil, ErrSize
	}
	b, err := io.ReadAll(io.LimitReader(f, MaxFile+1))
	if err != nil {
		return nil, nil, err
	}
	if len(b) > MaxFile {
		return nil, nil, ErrSize
	}
	return b, &Target{Path: path, Hash: sha256.Sum256(b)}, nil
}

func (t *Target) Current() bool {
	return t != nil && strings.EqualFold(filepath.Ext(t.Path), ".docx") && t.Unchanged()
}

// An imported text file can locate pictures without ever becoming a Word save target.
func (t *Target) Unchanged() bool {
	if t == nil {
		return false
	}
	_, now, err := Read(t.Path)
	return err == nil && t.Hash == now.Hash
}

// Commit never truncates the open document. Stage in the destination directory
// and replace it only once every byte has reached the filesystem.
func Commit(path string, data []byte, expected *Target) error {
	if expected != nil && expected.Path != path {
		return ErrConflict
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".written-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)
	_, err = tmp.Write(data)
	if err == nil {
		err = tmp.Sync()
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if expected != nil && !expected.Current() {
		return ErrConflict
	}
	return os.Rename(tmpPath, path)
}

func WriteDocument(path string, data []byte, expected *Target) (*Target, error) {
	if !strings.EqualFold(filepath.Ext(path), ".docx") {
		return nil, errors.New("Save the document with a .docx extension.")
	}
	if len(data) > MaxFile {
		return nil, ErrSize
	}
	if len(data) < 4 || string(data[:4]) != "PK\x03\x04" {
		return nil, errors.New("The Word document could not be prepared.")
	}
	if err := Commit(path, data, expected); err != nil {
		return nil, err
	}
	return &Target{Path: path, Hash: sha256.Sum256(data)}, nil
}

// Suggestions come from the first line of the document. Keep an innocuous
// filename even when that line contains a URL, a device name, or a path.
func Suggest(title string, ext string) string {
	clean := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || strings.ContainsRune("<>:\"/\\|?*", r) {
			return ' '
		}
		return r
	}, title)
	chars := []rune(strings.Join(strings.Fields(clean), " "))
	if len(chars) > 88 {
		chars = chars[:88]
	}
	name := strings.Trim(string(chars), " .")
	if name == "" {
		name = "Untitled"
	}
	root := strings.ToUpper(strings.TrimSpace(strings.Split(name, ".")[0]))
	if root == "AUX" || root == "PRN" || root == "NUL" || root == "CON" || root == "CONIN$" || root == "CONOUT$" ||
		((strings.HasPrefix(root, "COM") || strings.HasPrefix(root, "LPT")) && len([]rune(root)) == 4) {
		name = "_" + name
	}
	return name + ext
}

func FileError(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, ErrConflict) || errors.Is(err, ErrSize) {
		return err
	}
	if errors.Is(err, os.ErrPermission) {
		return errors.New("Written can’t access that file. Check permissions or save in another folder.")
	}
	if errors.Is(err, os.ErrNotExist) {
		return errors.New("The file or folder has moved. Choose another location.")
	}
	return fmt.Errorf("File operation failed. %w", err)
}
