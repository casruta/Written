// Build Windows icons and per-monitor DPI metadata without a Windows SDK.
package main

import (
	"image"
	"image/png"
	"log"
	"os"

	"github.com/nfnt/resize"
	"github.com/tc-hib/winres"
	"github.com/tc-hib/winres/version"
)

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

func resized(path string, sizes ...uint) []image.Image {
	file, err := os.Open(path)
	must(err)
	defer file.Close()
	img, err := png.Decode(file)
	must(err)
	var images []image.Image
	for _, size := range sizes {
		images = append(images, resize.Resize(size, size, img, resize.Lanczos2))
	}
	return images
}

func main() {
	images := resized("build/written.png", 256, 128, 96, 64, 48, 40)
	// The fine lines inside the W blur at these sizes, so they use a plainer one.
	images = append(images, resized("build/written-small.png", 32, 24, 20, 16)...)
	ico, err := winres.NewIconFromImages(images)
	must(err)
	var rs winres.ResourceSet
	// Wails uses group resource 3 for Win32 window and taskbar icons.
	must(rs.SetIcon(winres.ID(3), ico))
	rs.SetManifest(winres.AppManifest{
		Identity:    winres.AssemblyIdentity{Name: "Written.Writer", Version: [4]uint16{1, 2, 8, 0}},
		Description: "Written", DPIAwareness: winres.DPIPerMonitorV2,
		UseCommonControlsV6: true, LongPathAware: true, Compatibility: winres.Win10AndAbove,
	})
	var vi version.Info
	vi.SetProductVersion("1.2.9.0")
	vi.SetFileVersion("1.2.9.0")
	for k, v := range map[string]string{"ProductName": "Written", "FileDescription": "Written · Focused writing", "InternalName": "Written", "OriginalFilename": "Written.exe", "FileVersion": "1.2.9", "ProductVersion": "1.2.9"} {
		must(vi.Set(0x409, k, v))
	}
	rs.SetVersionInfo(vi)
	for _, arch := range []winres.Arch{winres.ArchAMD64, winres.ArchARM64} {
		file, err := os.Create("rsrc_windows_" + string(arch) + ".syso")
		must(err)
		must(rs.WriteObject(file, arch))
		must(file.Close())
	}
}
