//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"

	"golang.org/x/sys/windows"

	"written.local/written/internal/update"
)

// The build sets these. A test build points updates at a local server.
var (
	version    = "dev"
	updateBase = "https://raw.githubusercontent.com/casruta/written/downloads/"
)

// Tells the new version which process to wait for.
const updatedFrom = "WRITTEN_UPDATED_FROM"

func executable() (string, error) {
	path, err := os.Executable()
	if err != nil {
		return "", err
	}
	// Some network and virtual drives can't be resolved. Their path still works.
	if resolved, err := filepath.EvalSymlinks(path); err == nil {
		return resolved, nil
	}
	return path, nil
}

// afterUpdate lets the replaced version finish closing, so the single-instance
// lock and the recovery draft are free, and then removes its file.
func afterUpdate() bool {
	pid, err := strconv.ParseUint(os.Getenv(updatedFrom), 10, 32)
	os.Unsetenv(updatedFrom)
	if err == nil {
		if process, openErr := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid)); openErr == nil {
			windows.WaitForSingleObject(process, 20000)
			windows.CloseHandle(process)
		}
	}
	if path, pathErr := executable(); pathErr == nil {
		go update.Clean(path)
	}
	return err == nil
}

func openUpdated() error {
	path, err := executable()
	if err != nil {
		return err
	}
	cmd := exec.Command(path)
	cmd.Env = append(os.Environ(), updatedFrom+"="+strconv.Itoa(os.Getpid()))
	return cmd.Start()
}
