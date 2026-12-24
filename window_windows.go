//go:build windows

package main

import (
	"unsafe"

	"golang.org/x/sys/windows"

	"written.local/written/internal/window"
)

const windowClass = "WrittenWriterWindow"

var (
	user32                 = windows.NewLazySystemDLL("user32.dll")
	procFindWindowEx       = user32.NewProc("FindWindowExW")
	procGetWindowRect      = user32.NewProc("GetWindowRect")
	procGetWindowPlacement = user32.NewProc("GetWindowPlacement")
	procSetWindowPos       = user32.NewProc("SetWindowPos")
	procMonitorFromRect    = user32.NewProc("MonitorFromRect")
	procGetMonitorInfo     = user32.NewProc("GetMonitorInfoW")
)

type windowPlacement struct {
	length, flags, showCmd uint32
	minimized, maximized   struct{ x, y int32 }
	normal                 window.Rect
}

type monitorInfo struct {
	size          uint32
	monitor, work window.Rect
	flags         uint32
}

// mainWindow finds this process's window. Another copy can still be closing.
func mainWindow() uintptr {
	class, err := windows.UTF16PtrFromString(windowClass)
	if err != nil {
		return 0
	}
	var hwnd uintptr
	for {
		hwnd, _, _ = procFindWindowEx.Call(0, hwnd, uintptr(unsafe.Pointer(class)), 0)
		if hwnd == 0 {
			return 0
		}
		var pid uint32
		windows.GetWindowThreadProcessId(windows.HWND(hwnd), &pid)
		if pid == windows.GetCurrentProcessId() {
			return hwnd
		}
	}
}

// nearestMonitor also answers when r is on a monitor that is gone.
func nearestMonitor(r window.Rect) (monitorInfo, bool) {
	const defaultToNearest = 2
	info := monitorInfo{size: uint32(unsafe.Sizeof(monitorInfo{}))}
	monitor, _, _ := procMonitorFromRect.Call(uintptr(unsafe.Pointer(&r)), defaultToNearest)
	if monitor == 0 {
		return info, false
	}
	ok, _, _ := procGetMonitorInfo.Call(monitor, uintptr(unsafe.Pointer(&info)))
	return info, ok != 0
}

func windowState(hwnd uintptr) (window.State, bool) {
	const (
		showMinimized      = 2
		showMaximized      = 3
		restoreToMaximized = 2
	)
	place := windowPlacement{length: uint32(unsafe.Sizeof(windowPlacement{}))}
	if ok, _, _ := procGetWindowPlacement.Call(hwnd, uintptr(unsafe.Pointer(&place))); ok == 0 {
		return window.State{}, false
	}
	minimized := place.showCmd == showMinimized
	state := window.State{Maximized: place.showCmd == showMaximized || minimized && place.flags&restoreToMaximized != 0}
	if !state.Maximized && !minimized {
		// Unlike the placement, this includes a window snapped to one side.
		ok, _, _ := procGetWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&state.Rect)))
		return state, ok != 0
	}
	state.Rect = place.normal
	// A placement is measured from the work area, which a taskbar at the top or
	// left moves away from the monitor's corner.
	if info, ok := nearestMonitor(state.Rect); ok {
		dx, dy := info.work.Left-info.monitor.Left, info.work.Top-info.monitor.Top
		state.Left, state.Right = state.Left+dx, state.Right+dx
		state.Top, state.Bottom = state.Top+dy, state.Bottom+dy
	}
	return state, true
}

// placeWindow runs while the window is still hidden.
func placeWindow(saved window.Rect) bool {
	const noZOrder, noActivate = 0x4, 0x10
	hwnd := mainWindow()
	info, ok := nearestMonitor(saved)
	if hwnd == 0 || !ok {
		return false
	}
	r := window.Fit(saved, info.work)
	// Moving to a monitor with another scale makes Windows resize the window.
	// It is already there the second time, so the size stays as asked.
	for range 2 {
		done, _, _ := procSetWindowPos.Call(hwnd, 0, uintptr(r.Left), uintptr(r.Top),
			uintptr(r.Width()), uintptr(r.Height()), noZOrder|noActivate)
		if done == 0 {
			return false
		}
	}
	return true
}

// RememberWindow stores the size and position for the next start. The
// interface calls it when the window loses focus, which also covers Windows
// shutting down, and Finish calls it on closing.
func (a *Desktop) RememberWindow() {
	hwnd := mainWindow()
	// A hidden window is still starting and isn't maximized yet.
	if hwnd == 0 || a.windowPath == "" || !windows.IsWindowVisible(windows.HWND(hwnd)) {
		return
	}
	state, ok := windowState(hwnd)
	if !ok {
		return
	}
	a.windowMu.Lock()
	defer a.windowMu.Unlock()
	if state == a.windowSaved {
		return
	}
	// Losing the position is harmless, so a failure never interrupts writing.
	if window.Save(a.windowPath, state) == nil {
		a.windowSaved = state
	}
}
