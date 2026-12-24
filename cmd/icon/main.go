// Build Windows icons and per-monitor DPI metadata without a Windows SDK.
package main

import (
	"encoding/json"
	"fmt"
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

// appVersion reads the version that the build and the updater also use.
func appVersion() string {
	data, err := os.ReadFile("ui/package.json")
	must(err)
	var pkg struct {
		Version string `json:"version"`
	}
	must(json.Unmarshal(data, &pkg))
	return pkg.Version
}

func main() {
	number := appVersion()
	images := resized("build/written.png", 256, 128, 96, 64, 48, 40)
	// The fine lines inside the W blur at these sizes, so they use a plainer one.
	images = append(images, resized("build/written-small.png", 32, 24, 20, 16)...)
	ico, err := winres.NewIconFromImages(images)
	must(err)
	var parts [4]uint16
	_, err = fmt.Sscanf(number, "%d.%d.%d", &parts[0], &parts[1], &parts[2])
	must(err)
	var rs winres.ResourceSet
	// Wails uses group resource 3 for Win32 window and taskbar icons.
	must(rs.SetIcon(winres.ID(3), ico))
	rs.SetManifest(winres.AppManifest{
		Identity:    winres.AssemblyIdentity{Name: "Written.Writer", Version: parts},
		Description: "Written", DPIAwareness: winres.DPIPerMonitorV2,
		UseCommonControlsV6: true, LongPathAware: true, Compatibility: winres.Win10AndAbove,
	})
	var vi version.Info
	vi.SetProductVersion(number + ".0")
	vi.SetFileVersion(number + ".0")
	for k, v := range map[string]string{"ProductName": "Written", "FileDescription": "Written · Focused writing", "InternalName": "Written", "OriginalFilename": "Written.exe", "FileVersion": number, "ProductVersion": number, "CompanyName": "Written", "LegalCopyright": "Licensed under the Apache License 2.0", "Comments": "https://github.com/casruta/written"} {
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
