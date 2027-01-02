"""Build two portable Windows releases, the phone version, a standalone browser file and source."""

import hashlib
import json
import os
import shutil
import struct
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UI = ROOT / "ui"
OUT = ROOT / "dist"
TAGS = "desktop,production,wv2runtime.browser"
VERSION = json.loads((UI / "package.json").read_text(encoding="utf-8"))["version"]
OUT.mkdir(exist_ok=True)
ENV = {**os.environ, "CGO_ENABLED": "0", "GOOS": "windows", "GOARCH": "amd64"}


def run(*args, cwd=ROOT, env=None):
    print("+", " ".join(str(x) for x in args), flush=True)
    subprocess.run(args, check=True, cwd=cwd, env=env)


def licenses():
    groups = {}

    def include(name, folder):
        candidates = sorted(
            p
            for p in folder.iterdir()
            if p.name.upper().startswith(("LICENSE", "LICENCE", "COPYING", "NOTICE"))
            and p.is_file()
        )
        if not candidates:
            raise ValueError("No license found for " + name)
        for path in candidates:
            content = path.read_text(encoding="utf-8-sig").strip()
            groups.setdefault(content, []).append(name)

    include(
        "Go standard library",
        Path(subprocess.check_output(["go", "env", "GOROOT"], text=True).strip()),
    )
    linefmt = "{{if .Module}}{{.Module.Path}} {{.Module.Version}} {{.Module.Dir}}{{end}}"
    output = subprocess.check_output(
        ["go", "list", "-buildvcs=false", "-deps", "-tags", TAGS, "-f", linefmt, "."],
        cwd=ROOT,
        env=ENV,
        text=True,
    )
    for line in sorted(set(output.splitlines())):
        if not line or line.startswith("written.local/"):
            continue
        name, version, location = line.split(" ", 2)
        include(name + " " + version, Path(location))
        if name == "github.com/wailsapp/wails/v2":
            for sub in ("internal/go-common-file-dialog", "internal/frontend/desktop/windows/winc"):
                include(name + "/" + sub, Path(location) / sub)
    bundle = json.loads((ROOT / "build/bundle-inputs.json").read_text(encoding="utf-8"))
    packages = set()
    for path in bundle:
        if "node_modules/" not in path:
            continue
        parts = path.split("node_modules/")[-1].split("/")
        packages.add("/".join(parts[:2] if parts[0].startswith("@") else parts[:1]))
    for name in sorted(packages):
        folder = UI / "node_modules" / name
        version = json.loads((folder / "package.json").read_text(encoding="utf-8"))["version"]
        include(name + " " + version, folder)
    include("Manufacturing Consent, the font behind the W in the icon", ROOT / "build")
    include("Written Fraktur, changed from UnifrakturMaguntia, for the Gothic title", UI / "fonts")
    text = f"Written {VERSION}   |   Third-party notices\n\n"
    for material, uses in groups.items():
        text += "\n".join(uses) + "\n" + "─" * 64 + "\n" + material + "\n\n"
    (OUT / "Third-party notices.txt").write_text(text, encoding="utf-8", newline="\n")
    # Keep the project license with standalone copies as well as both ZIPs.
    text = (ROOT / "LICENSE").read_text(encoding="utf-8") + "\n\n" + text
    (UI / "public" / "licenses.txt").write_text(text, encoding="utf-8", newline="\n")
    (OUT / "web" / "licenses.txt").write_text(text, encoding="utf-8", newline="\n")
    with (OUT / "Written.html").open("a", encoding="utf-8", newline="\n") as f:
        f.write("\n<!--\n" + text.replace("--", "—") + "\n-->\n")


def word_fonts():
    root = UI / "node_modules"
    for family in ("sans", "serif"):
        package = root / "@expo-google-fonts" / ("ibm-plex-" + family)
        for weight in ("400Regular", "700Bold"):
            name = "IBMPlex" + family.title() + "_" + weight + ".ttf"
            yield package / weight / name, name
        yield package / "LICENSE_FONT", "IBM-Plex-" + family.title() + "-LICENSE.txt"
    package = root / "@expo-google-fonts" / "manufacturing-consent"
    name = "ManufacturingConsent_400Regular.ttf"
    yield package / "400Regular" / name, name
    yield package / "LICENSE_FONT", "Manufacturing-Consent-LICENSE.txt"
    yield UI / "fonts" / "WrittenFraktur.ttf", "WrittenFraktur.ttf"
    yield UI / "fonts" / "LICENSE_FONT", "Written-Fraktur-LICENSE.txt"
    for family, prefix in (
        ("fira-sans", "FiraSans"),
        ("libre-franklin", "LibreFranklin"),
        ("newsreader", "Newsreader"),
    ):
        package = root / "@expo-google-fonts" / family
        name = prefix + "_700Bold.ttf"
        yield package / "700Bold" / name, name
        yield package / "LICENSE_FONT", family.title() + "-LICENSE.txt"
    for weight in ("Regular", "Bold"):
        name = f"FiraCode-{weight}.ttf"
        yield root / "firacode" / "distr" / "ttf" / name, name
    yield root / "firacode" / "LICENSE", "Fira-Code-LICENSE.txt"


def check_binary(binary, arch):
    raw = binary.read_bytes()
    offset = struct.unpack_from("<I", raw, 60)[0]
    assert raw[:2] == b"MZ" and raw[offset : offset + 4] == b"PE\0\0"
    cpu, sections = struct.unpack_from("<HH", raw, offset + 4)
    assert cpu == {"amd64": 0x8664, "arm64": 0xAA64}[arch]
    assert struct.unpack_from("<H", raw, offset + 24 + 68)[0] == 2, "Not a graphical application"
    first_section = offset + 24 + struct.unpack_from("<H", raw, offset + 20)[0]
    names = [
        raw[first_section + i * 40 : first_section + i * 40 + 8].rstrip(b"\0")
        for i in range(sections)
    ]
    assert b".rsrc" in names
    assert (ROOT / "LICENSE").read_text(encoding="utf-8").encode("utf-8") in raw
    for asset in (UI / "public").iterdir():
        if asset.is_file():
            assert asset.read_bytes() in raw, asset.name
    assert "Written.exe".encode("utf-16le") in raw
    assert VERSION.encode("utf-16le") in raw
    for path, name in word_fonts():
        if name.endswith(".ttf"):
            assert path.read_bytes() in raw, name
    print(
        "Verified",
        binary.name,
        arch,
        "Windows GUI, resources, embedded frontend and notices",
        flush=True,
    )


def add_file(archive, path, name):
    # Use fixed ZIP metadata so the same inputs always produce the same bytes.
    entry = zipfile.ZipInfo(name)
    entry.create_system = 3
    entry.external_attr = (0o100755 if name.endswith(".exe") else 0o100644) << 16
    archive.writestr(entry, path.read_bytes(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)


def pack(arch, label):
    folder = OUT / label
    folder.mkdir(exist_ok=True)
    exe = folder / "Written.exe"
    env = {**ENV, "GOARCH": arch}
    run(
        "go",
        "build",
        "-buildvcs=false",
        "-trimpath",
        "-tags",
        TAGS,
        "-ldflags",
        # Keep the symbols. Virus scanners distrust stripped Go programs.
        "-H windowsgui -X main.version=" + VERSION,
        "-o",
        exe,
        ".",
        env=env,
    )
    check_binary(exe, arch)
    with zipfile.ZipFile(
        OUT / f"Written-Windows-{label}.zip", "w", zipfile.ZIP_DEFLATED, compresslevel=9
    ) as z:
        for path in (
            exe,
            ROOT / "LICENSE",
            ROOT / "Getting started.txt",
            OUT / "Third-party notices.txt",
        ):
            add_file(z, path, path.name)
        for path, name in word_fonts():
            add_file(z, path, "Optional fonts for Word/" + name)


def source():
    names = [
        "go.mod",
        "go.sum",
        "main_windows.go",
        "update_windows.go",
        "window_windows.go",
        "window_windows_test.go",
        "desktop_windows.go",
        "desktop_windows_test.go",
        "LICENSE",
        "README.md",
        "Getting started.txt",
        "build/LICENSE_FONT",
        "build/written.png",
        "build/written.svg",
        "build/written-small.png",
        ".gitignore",
        ".gitattributes",
        "docs/development.md",
        "docs/iphone.md",
        "docs/download.svg",
        ".github/workflows/build.yml",
        "ui/build.mjs",
        "ui/package.json",
        "ui/package-lock.json",
        "ui/tsconfig.json",
    ]
    for pattern in (
        "internal/**/*.go",
        "cmd/**/*.go",
        "scripts/*.py",
        "scripts/*.ps1",
        "ui/src/*.ts",
        "ui/src/*.css",
        "ui/src/*.html",
        "ui/src/*.svg",
        "docs/images/*.png",
        "ui/test/*.test.mjs",
        "ui/web/*",
        "ui/fonts/*",
    ):
        names.extend(p.relative_to(ROOT).as_posix() for p in ROOT.glob(pattern) if p.is_file())
    with zipfile.ZipFile(
        OUT / "Written-Source.zip", "w", zipfile.ZIP_DEFLATED, compresslevel=9
    ) as z:
        for name in sorted(names):
            add_file(z, ROOT / name, "Written/" + name)


def verify():
    checks = []
    for name in ("Written-Source.zip", "Written-Windows-ARM64.zip", "Written-Windows-x64.zip"):
        file = OUT / name
        with zipfile.ZipFile(file) as z:
            assert z.testzip() is None
            license_name = "Written/LICENSE" if name == "Written-Source.zip" else "LICENSE"
            assert z.read(license_name) == (ROOT / "LICENSE").read_bytes()
            if name.startswith("Written-Windows"):
                arch = name.removesuffix(".zip").split("-")[-1]
                assert z.read("Written.exe") == (OUT / arch / "Written.exe").read_bytes()
        checks.append(hashlib.sha256(file.read_bytes()).hexdigest() + "  " + file.name)
    for file in [OUT / "x64/Written.exe", OUT / "ARM64/Written.exe", OUT / "Written.html"]:
        checks.append(
            hashlib.sha256(file.read_bytes()).hexdigest() + "  " + file.relative_to(OUT).as_posix()
        )
    (OUT / "SHA256SUMS.txt").write_text("\n".join(checks) + "\n", encoding="ascii", newline="\n")


def stage_release():
    # Release assets share one flat namespace. The README always links to the
    # unversioned x64 filename in the latest published GitHub release.
    folder = OUT / "release"
    folder.mkdir(exist_ok=True)
    assets = {
        "Written.exe": "x64/Written.exe",
        "Written-ARM64.exe": "ARM64/Written.exe",
        "Written-Windows-x64.zip": "Written-Windows-x64.zip",
        "Written-Windows-ARM64.zip": "Written-Windows-ARM64.zip",
    }
    checks = []
    for name, src in assets.items():
        shutil.copyfile(OUT / src, folder / name)
        checks.append(hashlib.sha256((folder / name).read_bytes()).hexdigest() + "  " + name)
    # The app reads this file to find and verify an update.
    builds = {"amd64": "Written.exe", "arm64": "Written-ARM64.exe"}
    sums = {arch: hashlib.sha256((folder / n).read_bytes()).hexdigest() for arch, n in builds.items()}
    manifest = json.dumps({"version": VERSION, "sha256": sums}, indent=2) + "\n"
    (folder / "update.json").write_text(manifest, encoding="ascii", newline="\n")
    checks.append(hashlib.sha256(manifest.encode()).hexdigest() + "  update.json")
    (folder / "SHA256SUMS.txt").write_text("\n".join(checks) + "\n", encoding="ascii", newline="\n")
    assert {p.name for p in folder.iterdir()} == set(assets) | {"SHA256SUMS.txt", "update.json"}


if __name__ == "__main__":
    os.chdir(ROOT)
    npm = shutil.which("npm.cmd" if sys.platform == "win32" else "npm") or "npm"
    if "--installed" not in sys.argv:
        run(npm, "ci", "--no-fund", "--no-audit", cwd=UI)
    run(npm, "run", "check", cwd=UI)
    run(npm, "test", cwd=UI)
    run(npm, "run", "build", "--", "--standalone", "--web", cwd=UI)
    run("go", "run", "-buildvcs=false", "./cmd/icon")
    run("go", "mod", "verify")
    licenses()
    expected = {"style.css", "index.html", "licenses.txt", "written.js", "written.svg"}
    if {p.name for p in (UI / "public").iterdir()} != expected:
        raise ValueError("Unexpected frontend assets. Check ui/public before building.")
    run("go", "test", "-buildvcs=false", "-tags", TAGS, "./...")
    for arch in ("amd64", "arm64"):
        run("go", "vet", "-buildvcs=false", "-tags", TAGS, "./...", env={**ENV, "GOARCH": arch})
    pack("amd64", "x64")
    pack("arm64", "ARM64")
    source()
    verify()
    stage_release()
