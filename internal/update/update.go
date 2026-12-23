// Package update replaces the running executable with the latest published
// build. It contacts the download branch only when asked to.
package update

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

const (
	maxManifest = 64 << 10
	maxApp      = 200 << 20
	oldSuffix   = ".old"
)

var (
	ErrOffline  = errors.New("Couldn’t reach the download page. Check your internet connection and try again.")
	ErrMismatch = errors.New("The download didn’t match the published version, so nothing was changed. Try again in a few minutes.")
	ErrFolder   = errors.New("Written can’t replace itself in this folder. Move Written to your desktop or another folder you own and try again.")
	ErrVersion  = errors.New("This build of Written can’t check for updates.")
)

// Release describes the published build for each processor.
type Release struct {
	Version string            `json:"version"`
	SHA256  map[string]string `json:"sha256"`
}

type Source struct {
	Base   string // ends with a slash
	Client *http.Client
	Arch   string
}

func New(base string) Source {
	return Source{Base: base, Client: http.DefaultClient, Arch: runtime.GOARCH}
}

func parse(version string) (out [3]int, err error) {
	parts := strings.Split(version, ".")
	if len(parts) != len(out) {
		return out, ErrVersion
	}
	for i, part := range parts {
		if out[i], err = strconv.Atoi(part); err != nil || out[i] < 0 {
			return out, ErrVersion
		}
	}
	return out, nil
}

func newer(candidate, current string) (bool, error) {
	a, err := parse(candidate)
	if err != nil {
		return false, err
	}
	b, err := parse(current)
	if err != nil {
		return false, err
	}
	for i := range a {
		if a[i] != b[i] {
			return a[i] > b[i], nil
		}
	}
	return false, nil
}

func (s Source) get(ctx context.Context, name string) (io.ReadCloser, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.Base+name, nil)
	if err != nil {
		return nil, err
	}
	res, err := s.Client.Do(req)
	if err != nil {
		return nil, ErrOffline
	}
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		return nil, fmt.Errorf("The download page answered with an error (%d). Try again later.", res.StatusCode)
	}
	return res.Body, nil
}

// Check returns nil when the current version is already the latest.
func (s Source) Check(ctx context.Context, current string) (*Release, error) {
	if _, err := parse(current); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	body, err := s.get(ctx, "update.json")
	if err != nil {
		return nil, err
	}
	defer body.Close()
	var release Release
	if err = json.NewDecoder(io.LimitReader(body, maxManifest)).Decode(&release); err != nil {
		return nil, errors.New("Couldn’t read the update information. Try again later.")
	}
	found, err := newer(release.Version, current)
	if err != nil || !found {
		return nil, err
	}
	if len(release.SHA256[s.Arch]) != sha256.Size*2 {
		return nil, errors.New("The latest version isn’t available for this computer.")
	}
	return &release, nil
}

// Install downloads the release beside exe, verifies it and swaps the two.
// Windows lets a running program be renamed, though not overwritten. The old
// file stays until Clean runs in the new version.
func (s Source) Install(ctx context.Context, release *Release, exe string) error {
	name := map[string]string{"amd64": "Written.exe", "arm64": "Written-ARM64.exe"}[s.Arch]
	if name == "" || release == nil {
		return ErrVersion
	}
	tmp, err := os.CreateTemp(filepath.Dir(exe), ".Written-*.tmp")
	if err != nil {
		return ErrFolder
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()

	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	body, err := s.get(ctx, name)
	if err != nil {
		return err
	}
	defer body.Close()
	hash := sha256.New()
	if _, err = io.Copy(io.MultiWriter(tmp, hash), io.LimitReader(body, maxApp)); err != nil {
		if errors.As(err, new(*os.PathError)) {
			return errors.New("Couldn’t save the download. Check the free space on your disk and try again.")
		}
		return ErrOffline
	}
	if !strings.EqualFold(hex.EncodeToString(hash.Sum(nil)), release.SHA256[s.Arch]) {
		return ErrMismatch
	}
	if err = tmp.Sync(); err != nil {
		return ErrFolder
	}
	if err = tmp.Close(); err != nil {
		return ErrFolder
	}
	return swap(exe, tmp.Name())
}

func swap(exe, next string) error {
	old := exe + oldSuffix
	if err := os.Remove(old); err != nil && !errors.Is(err, os.ErrNotExist) {
		return ErrFolder
	}
	if err := rename(exe, old); err != nil {
		return ErrFolder
	}
	if err := rename(next, exe); err != nil {
		if rename(old, exe) != nil {
			return errors.New("The update stopped partway. Your previous version is in the same folder as " + filepath.Base(old) + ".")
		}
		return ErrFolder
	}
	return nil
}

// A virus scanner can briefly hold a file that was just written.
func rename(from, to string) (err error) {
	for range 15 {
		if err = os.Rename(from, to); err == nil {
			return nil
		}
		time.Sleep(200 * time.Millisecond)
	}
	return err
}

// Clean removes the version that an update replaced.
func Clean(exe string) {
	for range 10 {
		if err := os.Remove(exe + oldSuffix); err == nil || errors.Is(err, os.ErrNotExist) {
			return
		}
		time.Sleep(300 * time.Millisecond)
	}
}
