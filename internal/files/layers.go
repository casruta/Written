package files

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Keep one protected history per Word path, outside the shareable document.
// Reuse the recovery codec, size bounds and atomic writes, but never its file.
func (r Recovery) layersFile(t *Target) Recovery {
	key := sha256.Sum256([]byte(strings.ToLower(filepath.Clean(t.Path))))
	r.Path = filepath.Join(filepath.Dir(r.Path), "Layers", fmt.Sprintf("%x.dat", key))
	return r
}

// Only clean snapshots have positions that correspond to the saved Word file.
// Unsaved changes and their layers remain together in the recovery draft.
func (r Recovery) SaveLayers(t *Target, snapshot string) error {
	if t == nil {
		return nil
	}
	var state struct {
		Dirty  *bool           `json:"dirty"`
		Layers json.RawMessage `json:"layers"`
	}
	if err := json.Unmarshal([]byte(snapshot), &state); err != nil {
		return err
	}
	if state.Dirty == nil || *state.Dirty || len(state.Layers) == 0 || string(state.Layers) == "null" {
		return nil
	}
	if state.Layers[0] != '{' {
		return errors.New("Invalid draft layers.")
	}
	if !t.Current() {
		return ErrConflict
	}
	history := r.layersFile(t)
	if err := os.MkdirAll(filepath.Dir(history.Path), 0700); err != nil {
		return err
	}
	return history.Save(t, string(state.Layers))
}

func (r Recovery) LoadLayers(t *Target) (string, error) {
	if !t.Current() {
		return "", nil
	}
	s, err := r.layersFile(t).Load()
	if err != nil {
		return "", err
	}
	if s.Target == nil || s.Target.Hash != t.Hash || !strings.EqualFold(filepath.Clean(s.Target.Path), filepath.Clean(t.Path)) {
		return "", nil
	}
	if len(s.Draft) == 0 || s.Draft[0] != '{' {
		return "", errors.New("Invalid draft layers.")
	}
	return string(s.Draft), nil
}
