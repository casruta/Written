---
name: verify
description: Build Written and test it end to end. Use after any change to the app, its build or its workflow, before a commit is pushed or a pull request is opened.
---

# Verify Written

Run from the repository root.

1. Build both Windows versions and run the unit tests:

   ```sh
   python3 scripts/build.py
   ```

   Add `--installed` to skip `npm ci` when `ui/node_modules` matches the lockfile. Use the Go version in `.github/workflows/build.yml` for a release.

2. Check the release files:

   ```sh
   (cd dist/release && sha256sum -c SHA256SUMS.txt)
   ```

3. Drive the built interface in a browser. It needs Python Playwright (`python3 -m pip install playwright`) and Chromium. In a Claude cloud session, Chromium is already installed:

   ```sh
   CHROMIUM=/opt/pw-browsers/chromium python3 scripts/check_ui.py
   ```

4. Try to break the change itself. The scripts only cover what was known before it. Add a test to `scripts/check_ui.py`, `ui/test` or the Go package for what you find, and check that the test fails without the change.

5. For anything visible, look at screenshots in light and dark, one and two columns, and a narrow window.

On Linux the Windows-only tests don't run. `go vet` still checks that the code compiles for Windows, and GitHub Actions runs the native tests. Say so when a change touches a `_windows.go` file or a `.ps1` script.

Steps 2 to 5 test the built files, not the source. After any change to the source, including taking a fix out to see a test fail, run `python3 scripts/build.py --installed` first. If only a test script changed, run that step again. Report what ran, what passed and what wasn't tested.
