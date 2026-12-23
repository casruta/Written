package update

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func serve(t *testing.T, release any, app []byte) Source {
	mux := http.NewServeMux()
	mux.HandleFunc("/update.json", func(w http.ResponseWriter, _ *http.Request) { json.NewEncoder(w).Encode(release) })
	mux.HandleFunc("/Written.exe", func(w http.ResponseWriter, _ *http.Request) { w.Write(app) })
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return Source{Base: server.URL + "/", Client: server.Client(), Arch: "amd64"}
}

func digest(data []byte) map[string]string {
	sum := sha256.Sum256(data)
	return map[string]string{"amd64": hex.EncodeToString(sum[:])}
}

func TestCheck(t *testing.T) {
	source := serve(t, Release{"1.10.0", digest(nil)}, nil)
	for current, found := range map[string]bool{"1.9.9": true, "0.0.1": true, "1.10.0": false, "1.10.1": false, "2.0.0": false} {
		release, err := source.Check(context.Background(), current)
		if err != nil || (release != nil) != found {
			t.Fatal(current, release, err)
		}
	}
	if _, err := source.Check(context.Background(), "dev"); !errors.Is(err, ErrVersion) {
		t.Fatal(err)
	}
	source.Arch = "arm64"
	if _, err := source.Check(context.Background(), "1.0.0"); err == nil {
		t.Fatal("offered a release without a build for this processor")
	}
	for _, bad := range []any{"text", Release{"latest", digest(nil)}} {
		if release, err := serve(t, bad, nil).Check(context.Background(), "1.0.0"); err == nil {
			t.Fatal(release)
		}
	}
	source.Base = "http://127.0.0.1:1/"
	if _, err := source.Check(context.Background(), "1.0.0"); !errors.Is(err, ErrOffline) {
		t.Fatal(err)
	}
}

func TestInstall(t *testing.T) {
	dir := t.TempDir()
	exe := filepath.Join(dir, "My Written.exe")
	if err := os.WriteFile(exe, []byte("current"), 0700); err != nil {
		t.Fatal(err)
	}
	read := func(path string) string {
		data, _ := os.ReadFile(path)
		return string(data)
	}
	files := func() int {
		entries, _ := os.ReadDir(dir)
		return len(entries)
	}
	next := []byte("next version")
	source := serve(t, nil, next)

	// A damaged or stale download leaves the app exactly as it was.
	if err := source.Install(context.Background(), &Release{"2.0.0", digest([]byte("other"))}, exe); !errors.Is(err, ErrMismatch) {
		t.Fatal(err)
	}
	if read(exe) != "current" || files() != 1 {
		t.Fatal("a failed update changed the folder")
	}

	// Leftovers from an earlier update don't get in the way.
	os.WriteFile(exe+oldSuffix, []byte("ancient"), 0600)
	if err := source.Install(context.Background(), &Release{"2.0.0", digest(next)}, exe); err != nil {
		t.Fatal(err)
	}
	if read(exe) != string(next) || read(exe+oldSuffix) != "current" || files() != 2 {
		t.Fatal("the update was not swapped in")
	}
	Clean(exe)
	if files() != 1 {
		t.Fatal("the old version was left behind")
	}
}

func TestSwapRestores(t *testing.T) {
	exe := filepath.Join(t.TempDir(), "Written.exe")
	os.WriteFile(exe, []byte("current"), 0700)
	if err := swap(exe, exe+".missing"); !errors.Is(err, ErrFolder) {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(exe); string(data) != "current" {
		t.Fatal("the current version was not put back")
	}
}
