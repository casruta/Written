package files

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestWindowsRecovery(t *testing.T) {
	r := Recovery{filepath.Join(t.TempDir(), "Resume.dat"), Seal, Open}
	const value = `{"title":"A quiet space","dirty":true}`
	if err := r.Save(nil, value); err != nil {
		t.Fatal(err)
	}
	sealed, err := os.ReadFile(r.Path)
	if err != nil || bytes.Contains(sealed, []byte("quiet space")) {
		t.Fatal("plaintext in recovery file", err)
	}
	state, err := r.Load()
	if err != nil || string(state.Draft) != value {
		t.Fatal("restore failed", err)
	}
	if _, err := Open(nil); err == nil {
		t.Fatal("empty recovery accepted")
	}
}
