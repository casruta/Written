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
	procGetDpiForWindow    = user32.NewProc("GetDpiForWindow")
	procIsIconic           = user32.NewProc("IsIconic")
	procIsZoomed           = user32.NewProc("IsZoomed")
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

const (
	monitorOrNone    = 0
	monitorOrNearest = 2
)

func monitorAt(r window.Rect, otherwise uintptr) uintptr {
	monitor, _, _ := procMonitorFromRect.Call(uintptr(unsafe.Pointer(&r)), otherwise)
	return monitor
}

// nearestMonitor also answers when r is on a monitor that is gone.
func nearestMonitor(r window.Rect) (monitorInfo, bool) {
	info := monitorInfo{size: uint32(unsafe.Sizeof(monitorInfo{}))}
	ok, _, _ := procGetMonitorInfo.Call(monitorAt(r, monitorOrNearest), uintptr(unsafe.Pointer(&info)))
	return info, ok != 0
}

// spansMonitors reports whether r reaches across several monitors and all of
// its corners are on one. Such a window doesn't have to fit on a single one.
func spansMonitors(r window.Rect) bool {
	found := map[uintptr]bool{}
	for _, x := range []int32{r.Left, r.Right - 1} {
		for _, y := range []int32{r.Top, r.Bottom - 1} {
			found[monitorAt(window.Rect{Left: x, Top: y, Right: x + 1, Bottom: y + 1}, monitorOrNone)] = true
		}
	}
	return !found[0] && len(found) > 1
}

func isIconic(hwnd uintptr) bool {
	minimized, _, _ := procIsIconic.Call(hwnd)
	return minimized != 0
}

func windowDPI(hwnd uintptr) int32 {
	if procGetDpiForWindow.Find() == nil {
		if dpi, _, _ := procGetDpiForWindow.Call(hwnd); dpi != 0 {
			return int32(dpi)
		}
	}
	return 96
}

// visiblePlace is where the window last was while it was neither minimized nor
// maximized, and the placement Windows gave for it then.
type visiblePlace struct {
	rect, normal window.Rect
}

func windowState(hwnd uintptr, last *visiblePlace) (window.State, bool) {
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
	state := window.State{
		Maximized: place.showCmd == showMaximized || minimized && place.flags&restoreToMaximized != 0,
		DPI:       windowDPI(hwnd),
	}
	if !state.Maximized && !minimized {
		// Unlike the placement, this includes a window snapped to one side.
		if ok, _, _ := procGetWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&state.Rect))); ok == 0 {
			return state, false
		}
		*last = visiblePlace{rect: state.Rect, normal: place.normal}
		return state, true
	}
	if !state.Maximized && last.normal == place.normal {
		// The same window, minimized. It may have been snapped.
		state.Rect = last.rect
		return state, true
	}
	state.Rect = place.normal
	// A placement is measured from the work area, which a taskbar at the top or
	// left moves away from the monitor's corner.
	if info, ok := nearestMonitor(state.Rect); ok {
		dx, dy := info.work.Left-info.monitor.Left, info.work.Top-info.monitor.Top
		state.Left, state.Right = state.Left+dx, state.Right+dx
		state.Top, state.Bottom = state.Top+dy, state.Bottom+dy
	}
	var shown window.Rect
	if ok, _, _ := procGetWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&shown))); ok != 0 && !minimized {
		state.Rect = ontoMonitor(state.Rect, shown)
	}
	return state, true
}

// ontoMonitor moves r to the monitor that shows the maximized window, because
// the next start maximizes wherever r is.
func ontoMonitor(r, shown window.Rect) window.Rect {
	from, okFrom := nearestMonitor(r)
	to, okTo := nearestMonitor(shown)
	if !okFrom || !okTo || from.monitor == to.monitor {
		return r
	}
	dx, dy := to.work.Left-from.work.Left, to.work.Top-from.work.Top
	return window.Fit(window.Rect{Left: r.Left + dx, Top: r.Top + dy, Right: r.Right + dx, Bottom: r.Bottom + dy}, to.work)
}

// placeWindow runs while the window is still hidden.
func placeWindow(saved window.State) bool {
	const noZOrder, noActivate = 0x4, 0x10
	hwnd := mainWindow()
	if hwnd == 0 {
		return false
	}
	if zoomed, _, _ := procIsZoomed.Call(hwnd); zoomed != 0 {
		// Startup was slow and the window is already maximized. Leave it.
		return true
	}
	// Moving to a monitor with another scale makes Windows resize the window,
	// and only then is that scale known. The second round gives the final size.
	r, spans := saved.Rect, spansMonitors(saved.Rect)
	for range 2 {
		if !spans || !spansMonitors(r) {
			info, ok := nearestMonitor(r)
			if !ok {
				return false
			}
			r = window.Fit(r, info.work)
		}
		done, _, _ := procSetWindowPos.Call(hwnd, 0, uintptr(r.Left), uintptr(r.Top),
			uintptr(r.Width()), uintptr(r.Height()), noZOrder|noActivate)
		if done == 0 {
			return false
		}
		r = saved.Scaled(windowDPI(hwnd))
	}
	return true
}

// RememberWindow stores the size and position for the next start. The
// interface calls it after a resize and when the window loses focus, which
// also covers Windows shutting down. Finish calls it on closing.
func (a *Desktop) RememberWindow() {
	hwnd := mainWindow()
	// A hidden window is still starting and isn't maximized yet.
	if hwnd == 0 || a.windowPath == "" || !windows.IsWindowVisible(windows.HWND(hwnd)) {
		return
	}
	// Read the state under the lock, so an older one is never written last.
	a.windowMu.Lock()
	defer a.windowMu.Unlock()
	state, ok := windowState(hwnd, &a.windowLast)
	if !ok || state == a.windowSaved {
		return
	}
	// Minimizing a maximized window hides which monitor it was on. The place
	// stored before that is still the right one.
	if a.windowSaved.Maximized && state.Maximized && isIconic(hwnd) {
		return
	}
	// Losing the position is harmless, so a failure never interrupts writing.
	if window.Save(a.windowPath, state) == nil {
		a.windowSaved = state
	}
}
