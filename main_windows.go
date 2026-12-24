//go:build windows

package main

import (
	"context"
	"embed"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	win "github.com/wailsapp/wails/v2/pkg/options/windows"
	rt "github.com/wailsapp/wails/v2/pkg/runtime"
	"golang.org/x/sys/windows"

	"written.local/written/internal/files"
	"written.local/written/internal/update"
	"written.local/written/internal/window"
)

//go:embed all:ui/public
var assets embed.FS

type Desktop struct {
	ctx                     context.Context
	saveDialog              func(context.Context, rt.SaveDialogOptions) (string, error)
	mu                      sync.Mutex
	recovery                files.Recovery
	legacyPath              string
	active, pending, source *files.Target
	launch                  string
	ready, closing          atomic.Bool
	release                 *update.Release
	updated, installed      bool
	windowMu                sync.Mutex
	windowPath              string
	windowSaved             window.State
	windowLast              visiblePlace
}

func reportError(err error) {
	title, _ := windows.UTF16PtrFromString("Written")
	msg, _ := windows.UTF16PtrFromString("Written couldn’t start. Make sure Microsoft Edge WebView2 is installed.\n\n" + err.Error())
	windows.MessageBox(0, msg, title, windows.MB_ICONERROR)
}

// The size Written returns to when it is restored for the first time.
const normalWidth, normalHeight = 1120, 790

// fitScreen shrinks the restored window on a small or heavily scaled display,
// where some of its edges would otherwise be out of reach. The window is still
// hidden here and opens maximized later. It runs only when there is no saved
// size to return to.
func fitScreen(ctx context.Context) {
	screens, err := rt.ScreenGetAll(ctx)
	if err != nil || rt.WindowIsMaximised(ctx) {
		return
	}
	for _, screen := range screens {
		if !screen.IsCurrent {
			continue
		}
		width := min(normalWidth, screen.Size.Width*9/10)
		height := min(normalHeight, screen.Size.Height*8/10)
		if width < normalWidth || height < normalHeight {
			rt.WindowSetSize(ctx, width, height)
			rt.WindowCenter(ctx)
		}
		return
	}
}

func main() {
	updated := afterUpdate()
	dir, err := windows.KnownFolderPath(windows.FOLDERID_LocalAppData, 0)
	if err != nil {
		reportError(err)
		return
	}
	dir = filepath.Join(dir, "Written")
	if err = os.MkdirAll(dir, 0700); err != nil {
		reportError(err)
		return
	}
	app := &Desktop{
		updated:    updated,
		saveDialog: rt.SaveFileDialog,
		recovery:   files.Recovery{Path: filepath.Join(dir, "Resume.dat"), Seal: files.Seal, Open: files.Open},
		legacyPath: filepath.Join(dir, "..", "Linen", "Resume.dat"),
		windowPath: filepath.Join(dir, "Window.json"),
	}
	previous, remembered := window.Load(app.windowPath)
	start := options.Maximised
	if remembered && !previous.Maximized {
		start = options.Normal
	}
	if len(os.Args) > 1 {
		app.launch, _ = filepath.Abs(os.Args[1])
	}
	web, err := fs.Sub(assets, "ui/public")
	if err != nil {
		reportError(err)
		return
	}
	err = wails.Run(&options.App{
		Title: "Written", Width: normalWidth, Height: normalHeight, MinWidth: 360, MinHeight: 320,
		Frameless:        true,
		WindowStartState: start,
		BackgroundColour: options.NewRGB(22, 22, 22),
		AssetServer:      &assetserver.Options{Assets: web},
		Bind:             []interface{}{app},
		OnStartup: func(ctx context.Context) {
			app.ctx = ctx
			if !remembered || !placeWindow(previous) {
				fitScreen(ctx)
			}
		},
		OnBeforeClose: func(ctx context.Context) bool {
			if app.closing.Load() || !app.ready.Load() {
				return false
			}
			rt.EventsEmit(ctx, "written:close")
			return true
		},
		EnableDefaultContextMenu: true,
		Windows: &win.Options{
			WebviewUserDataPath: filepath.Join(dir, "WebView"),
			DisablePinchZoom:    true, WindowClassName: windowClass,
		},
		SingleInstanceLock: &options.SingleInstanceLock{
			UniqueId: "eadb4b86-b0c2-4f13-932e-b8d7ed55fdfe",
			OnSecondInstanceLaunch: func(d options.SecondInstanceData) {
				if !app.ready.Load() {
					return
				}
				// This would also restore a maximized window.
				if rt.WindowIsMinimised(app.ctx) {
					rt.WindowUnminimise(app.ctx)
				}
				rt.WindowShow(app.ctx)
				if len(d.Args) == 0 {
					return
				}
				path := d.Args[0]
				if !filepath.IsAbs(path) {
					path = filepath.Join(d.WorkingDirectory, path)
				}
				app.mu.Lock()
				app.launch = path
				app.mu.Unlock()
				rt.EventsEmit(app.ctx, "written:open")
			},
		},
		DragAndDrop: &options.DragAndDrop{DisableWebViewDrop: true},
	})
	if err != nil {
		reportError(err)
	}
}
