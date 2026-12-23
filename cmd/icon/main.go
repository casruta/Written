// Build Windows icons and per-monitor DPI metadata without a Windows SDK.
package main

import (
	"image/png"
	"log"
	"os"

	"github.com/tc-hib/winres"
	"github.com/tc-hib/winres/version"
)

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

func main() {
	imgFile, err := os.Open("build/written.png")
	must(err)
	defer imgFile.Close()
	img, err := png.Decode(imgFile)
	must(err)
	ico, err := winres.NewIconFromResizedImage(img, []int{256, 128, 96, 64, 48, 40, 32, 24, 20, 16})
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
	vi.SetProductVersion("1.2.8.0")
	vi.SetFileVersion("1.2.8.0")
	for k, v := range map[string]string{"ProductName": "Written", "FileDescription": "Written · Focused writing", "InternalName": "Written", "OriginalFilename": "Written.exe", "FileVersion": "1.2.8", "ProductVersion": "1.2.8"} {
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
