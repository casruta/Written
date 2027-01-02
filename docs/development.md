# Written 1.3.5

Written is a portable Windows writing app built with Go, Wails and a local Tiptap editor. See [Getting started](../Getting%20started.txt) for controls, file formats, compatibility and privacy.

## Build

Run commands from the repository root. Use Go 1.26 or newer, Node.js 24 with npm, and Python 3.10 or newer. The build runs on Windows or Linux.

```sh
python scripts/build.py
```

The script installs locked dependencies, checks the TypeScript types, runs tests, generates icons, verifies Go modules and builds both Windows targets. The editor and PDF renderer use the same pinned Fira Code, Fira Sans, IBM Plex Sans, IBM Plex Serif, Libre Franklin, Newsreader and Manufacturing Consent packages. Written uses the installed WebView2 runtime and runs with ordinary user privileges. These builds are unsigned. They keep their symbols, because virus scanners distrust stripped Go programs.

The build checks the Windows GUI headers, CPU architecture, embedded resources and ZIP contents. The files for distribution are in `dist/release`. Each Windows ZIP contains the corresponding executable, instructions, Apache 2.0 license, third-party notices and optional fonts for Word. Both executables embed the license and notices.

`update.json` in the same folder holds the version and the checksum of each executable. The app reads it to find an update.

The phone version is in `dist/web`. On `main`, GitHub Actions publishes that folder to GitHub Pages after all tests pass. In the repository's Pages settings, the source must be GitHub Actions. Until then the workflow skips publishing. See [Written on an iPhone](iphone.md) for the steps to install it. The README leaves out the phone version until then.

Verify the downloads against the release checksum file before publishing.

```sh
(cd dist/release && sha256sum -c SHA256SUMS.txt)
```

The README links to `Written.exe` at the root of the `downloads` branch. Keep the x64 build under that name and the ARM64 build under `Written-ARM64.exe`. To publish, set the new version, push it to `main` and push the same commit to a branch named after it, such as `publish/written-1.2.9`. GitHub Actions builds and tests that commit, then puts both executables, both ZIPs, `update.json`, `SHA256SUMS.txt`, the instructions, the notices and the project license on that branch together. Only that job can write to the repository. In each release, link to the files by their exact `downloads` commit so older releases keep their original builds. Verify the public downloads against the checksums.

The icon is a W from Manufacturing Consent, tilted 12 degrees. Its license is in `build/LICENSE_FONT`. `build/written.svg` is the full letter, for 40 pixels and up. `ui/src/written.svg` leaves out the letter's hairlines so it stays clear in the app and at 16 to 32 pixels. To regenerate the desktop icon after editing either SVG, use Inkscape.

```sh
inkscape build/written.svg --export-width=512 --export-height=512 --export-filename=build/written.png
inkscape ui/src/written.svg --export-width=512 --export-height=512 --export-filename=build/written-small.png
```

The icons in `ui/web` show the full letter on a square black background, because iOS rounds the corners itself.

The pictures in the README are in `docs/images`, in a light and a dark version. They show the 1.2.15 interface with sample text. Retake them when a change alters what they show.

## Test

Run the following after building in a Python environment with Playwright and Chromium installed. Set `CHROMIUM` to the browser executable if needed.

```sh
python scripts/check_ui.py
```

The test loads the production JavaScript and Wails bridge on a loopback origin with simulated native file dialogs. It covers page breaks against Chromium's own printed pages, literal typing, the em dash, paste, the opening animation, the menu, narrow layouts, keyboard access, appearance, columns, Word round trips, area and full-view PNGs, exports, recovery failure and earlier drafts. Requests outside the test origin fail the test. The optional standalone HTML stores a draft in browser local storage and uses the browser print dialog for PDF. Browser downloads follow browser settings. Only the Windows app creates document folders. The phone test installs `dist/web` from a local server, writes with touch, simulates the share sheet and on-screen keyboard, then reopens the app with the server stopped. Set `PHONE_SCREENSHOTS` to a folder to keep its pictures.

On Windows, run the native tests after building.

```sh
go test -tags desktop,production,wv2runtime.browser ./...
```

GitHub Actions runs the build, the interface test and the native Windows tests when a pull request is marked ready, on each later push to it, and on every push to `main` or a `publish/written-` branch. Drafts and branches without a pull request aren't tested. To test one on Windows early, start the workflow by hand on its branch. A run also opens the x64 app on Windows, types a draft, checks that the draft and the window size survive a restart, and installs the build over an older one with Check for updates. Before that, it scans the release files with current Microsoft Defender definitions, and nothing is published if Defender reports one. A pass doesn't rule out a warning on another computer, because Defender also weighs how new and how widely used an unsigned file is. Each run keeps `dist/release` and the screenshots as downloads.

For hardware validation, launch on both Windows architectures, check maximize, restore and snapping, try Alt + F4, reopen a draft, use the native Save dialogs for all three formats and verify the PDF fallback with the deployed WebView2 runtime. Save a fresh Word document, take an area screenshot and verify the PNG next to the document. Repeat with an opened Markdown file, different scaling factors and a scrolled two-column article.

## Design

- main_windows.go embeds the frontend and handles startup, Open With and the single-instance lock. The left Menu button opens all document controls in a single scrolling panel. Minimize, Maximize or Restore, and Close sit in the top right corner. The blank strip along the top remains draggable, and handles along each edge and corner resize the window when it is not maximized.
- window_windows.go stores the window's size, position and maximized state in `%LOCALAPPDATA%\Written\Window.json` after a resize, when the window loses focus and when the app closes, and puts them back before the window appears. internal/window checks that file and keeps the window inside the work area of the nearest monitor, unless it reaches across several. The size follows a changed display scale. Without a usable file, Written opens maximized. A window snapped to one side opens at the same place as an ordinary window.
- desktop_windows.go limits disk access to the active file and paths selected through Windows. The PDF, Word and Markdown exports stay local. internal/files stages writes and checks the last content hash before replacing a document. DPAPI protects only the recovery copy.
- internal/update replaces the running executable when Check for updates is chosen. It reads `update.json` from the `downloads` branch over HTTPS, downloads the build for the same processor beside the app, compares its SHA-256 and swaps the two files. A failure leaves the current version in place. update_windows.go reopens the app and removes the old file. The checksum guards against damaged downloads. The builds are unsigned, so trust rests on HTTPS and the GitHub account.
- internal/files/companion.go creates matching folders for new Word and Markdown files. Existing files stay in place. Screenshot names are generated by the Go host and created exclusively beside a checked document. A Markdown or plain text source can locate images without becoming a Word save target.
- ui/src/capture.ts renders only the visible editor content into a PNG at up to twice the CSS pixel dimensions. It preserves the column geometry, scroll offset, typography and paper color. No system screenshot or clipboard listener is registered.
- internal/paper renders a searchable PDF from the editor document in Go. The editor sends the start and column of every printed line, so the PDF breaks lines and pages exactly where print does. It doesn't kern, so headings aren't kerned in print either. Its spacing constants mirror the print rules in written.css, so change both together. Without that information it wraps lines using the selected fonts' glyph widths. It embeds the fonts in use and offers a Windows print fallback for unsupported characters.
- ui/src/written.css centers a writing area with left-aligned text in both column layouts. It is up to 700 CSS pixels wide, or 600 in Essay and Brief with one column, which gives about 70 characters a line. Two columns reach to 45 pixels from each side instead. The top margin matches the side margins of one column, up to a third of the window height. The menu overlays the canvas without changing document width. Dark mode sets the document text in the softer interface gray, and Essay and Brief use joined letters such as fi. The print rules keep their own color, weight, spacing and separate letters, so printed pages do not follow the screen settings.
- ui/src/editor.ts preserves literal typing and plain-text paste. The exceptions are the Gothic title below and `--`, which becomes an em dash as the second hyphen is typed. That is an undo step of its own, and a third hyphen brings the first two back. The editor starts with one paragraph. Column count and template live on the document node so they follow undo, recovery and Word saves. Text fills the left column to the bottom of the window before the right, and longer documents continue in another pair below. WebView2 releases without `column-wrap` balance one continuous pair.
- ui/src/paper.ts finds the printed pages. It lays out a copy of the document with the print rules in columns the size of the paper's text area, because browsers break columns and pages in the same way. ui/src/pages.ts draws the page marks and the page number, and shows the pages side by side. The marks move with the text while typing, and the pages are worked out again after a short pause.
- The Gothic drop cap is a `dropCap` attribute on the document node, so it follows undo, recovery and Word saves like the columns do. editor.ts marks the letter with a ProseMirror decoration, which leaves the text alone. `dropCap` and `dropCapSize` in model.ts decide which letter it is and how large. written.css and internal/paper repeat the same rules, so change all three together. Word gets a standard drop cap frame, which read.ts joins back to its paragraph. LibreOffice sizes drop caps itself, so check the letter's position in Microsoft Word after changing it. If the first paragraph is shorter than three lines, Word starts the next one beside the letter, while the screen, print and PDF start it below. The last choice is kept with the appearance settings for documents that have none of their own.
- The first nonempty paragraph or level 1 heading is the article title. `articleTitleAt` in model.ts skips leading blank lines. An opening list, quote or section heading keeps its own layout. editor.ts decorates the title and optional drop cap together without changing the draft, selection, section history or Markdown. The two use Manufacturing Consent. In two columns the title spans both and is centered.
- `forPaper` gives Word and PDF a copy with that line marked as an `articleTitle` heading. The Article Title style in Word is based on the original Normal, Title or Gothic Title style. read.ts uses the base to restore the original block and recognizes drop cap frames on the first line of older files. `looks` lists earlier Word formats so they can still open in place. Keep the exact output for old formats when changing this list.
- Typing `##` and a space at the start of a paragraph makes it a level 1 heading with a `gothic` attribute as a separate undo step. Below the article title it uses Written Fraktur, stored in `ui/fonts/WrittenFraktur.ttf`. `scripts/title_font.py` makes it from UnifrakturMaguntia under the license in `ui/fonts/LICENSE_FONT`. The PDF doesn't kern, so kerning stays off for both kinds of title. Match the size in model.ts, written.css and internal/paper.
- ui/src/intro.ts plays the opening. It reads the letter from `build/written.svg`, so the opening W always matches the app icon, and draws the pixels on a canvas over the page. Any key, click or scroll ends it.
- ui/src/phone.ts sets up touch screens and offline use in the web version. It keeps the page above the on-screen keyboard. ui/web holds the manifest, icons and service worker, which stores a complete copy of the app under a hash of its files.
- ui/src/word.ts and read.ts handle the text-oriented DOCX subset. From other files, read.ts takes each text box once, as paragraphs after the one it is anchored in, and a tracked move only at its new place. Word inherits left alignment from the Normal style. Word, PDF and print use 1.5-inch top and side margins and a half-inch bottom margin. Two columns have sides of 45 CSS pixels instead, which is 33.75 points or 675 twips. That number is in written.css, paper.ts, layout.go and word.ts, so change all four together. Files from both previous half-inch layouts still open in place when all six package parts match. Two-column text fills the left column of each page before the right in Word, PDF and print. Two-column files from before 1.2.16, with 1.5-inch sides, also still open in place, as do those from before 1.2.11, which balanced the last page with an extra continuous section.
- ui/src/model.ts handles plain text and Markdown output. It preserves typed Markdown as source. No Markdown, HTML or template code is evaluated.
- scripts/build.py collects licenses and validates release artifacts.

## Section drafts

The recovery snapshot can include a layers object. Each section has a range in the editor, a copy of the last known words, and versions including immutable editor slices for restoring accepted text. `ui/src/sections.ts` maps ranges through transactions, converts Select All to a text range and blocks overlapping sections.

Ctrl + D starts Redraft only when text is highlighted in the article. Ctrl + Shift + D also works at the cursor. Both read the visible selection even if the editor still has Select All. The D shortcuts also recognize the physical D key on non-Latin layouts. `scripts/check_app.ps1` checks both shortcuts in the Windows app by replacing a highlighted word with F1 and restoring it through Sections.

`ui/src/drafts.ts` temporarily makes the article read-only and adds ProseMirror decorations for the faded words and a writing area between blocks. `ui/src/draft-view.ts` keeps the plain-text alternative in the section history. Switching between Write below and Write above moves the same field. The article is still scrollable. The print layout omits the field, and changes to its height reposition the on-screen page marks without repaginating the article.

F1 or Ctrl + Enter applies the draft as one undoable change. Esc keeps the alternative. Ctrl + Alt + D opens Sections, which shows the most recent alternative for a passage and offers all earlier versions. Outside Redraft, F1 opens Help. The shortcut and section tests in `scripts/check_ui.py` exercise approval, undo, recovery, reopening a Word document and restoring the original. Only accepted words enter the exported document.

Save and Save As leave an open alternative in place. On Windows, Remember also saves a protected history for the current Word path when the document is clean. ChosenLayers reads the pending file’s history only when path and content match. Unsaved text and drafts stay together in recovery. Browsers warn before replacing their single recovery slot.
