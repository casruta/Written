//go:build windows

package main

import (
	"path/filepath"
	"runtime"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"

	"written.local/written/internal/window"
)

type windowClassInfo struct {
	size, style             uint32
	proc                    uintptr
	classExtra, windowExtra int32
	instance, icon, cursor  windows.Handle
	background              windows.Handle
	menu, name              *uint16
	smallIcon               windows.Handle
}

func TestWindowReturns(t *testing.T) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	const (
		overlapped                              = 0x00CF0000
		hide, maximize, show, minimize, restore = 0, 3, 5, 6, 9
	)
	class, _ := windows.UTF16PtrFromString(windowClass)
	info := windowClassInfo{proc: user32.NewProc("DefWindowProcW").Addr(), name: class}
	info.size = uint32(unsafe.Sizeof(info))
	if atom, _, err := user32.NewProc("RegisterClassExW").Call(uintptr(unsafe.Pointer(&info))); atom == 0 {
		t.Fatal(err)
	}
	if mainWindow() != 0 {
		t.Fatal("found a window before there was one")
	}
	hwnd, _, err := user32.NewProc("CreateWindowExW").Call(0, uintptr(unsafe.Pointer(class)), 0, overlapped, 0, 0, 500, 400, 0, 0, 0, 0)
	if hwnd == 0 {
		t.Fatal(err)
	}
	defer user32.NewProc("DestroyWindow").Call(hwnd)
	if mainWindow() != hwnd {
		t.Fatal("did not find the window")
	}
	command := func(how uintptr) { user32.NewProc("ShowWindow").Call(hwnd, how) }

	want := window.Rect{Left: 60, Top: 50, Right: 660, Bottom: 470}
	app := &Desktop{windowPath: filepath.Join(t.TempDir(), "Window.json")}
	check := func(when string, maximized bool) {
		t.Helper()
		app.RememberWindow()
		state, ok := window.Load(app.windowPath)
		if !ok || state.Rect != want || state.Maximized != maximized {
			t.Fatalf("%s: %+v %v", when, state, ok)
		}
	}
	if !placeWindow(want) {
		t.Fatal("could not place the hidden window")
	}
	app.RememberWindow()
	if _, ok := window.Load(app.windowPath); ok {
		t.Fatal("stored a window that has not been shown")
	}
	command(show)
	check("normal", false)
	command(minimize)
	check("minimized", false)
	command(restore)
	command(maximize)
	check("maximized", true)
	command(minimize)
	check("minimized from maximized", true)
	command(hide)

	// A position from a monitor that is gone comes back fully on screen.
	if !placeWindow(window.Rect{Left: 30000, Top: -20000, Right: 30600, Bottom: -19600}) {
		t.Fatal("could not place the window")
	}
}
