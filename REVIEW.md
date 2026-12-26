# Review instructions

Written holds people's writing. The worst bug is one that loses or changes words without telling them.

## Important

Report these as Important when the change adds them or makes them worse:

- Text, formatting or a draft can be lost, reordered or overwritten, in the editor, on save or after a restart
- A file is replaced without staging it first and checking that it hasn't changed on disk
- A Word file saved by an earlier version no longer opens in place, or a saved file no longer opens in Word
- The updater can install a file that doesn't match its checksum, or leave no working app behind
- The Windows app makes a network request the user didn't ask for, the phone version contacts anything but its own site, or either sends anything about the user or their text
- The interface can pass the Go host a path to read or write that the user didn't choose
- The workflow can publish without passing tests, or gives a job more access than it needs
- Screen, PDF, print and Word disagree on columns, order or template
- On Windows, Written corrects, suggests or formats text the user typed. The Gothic title that `##` and a space start and the em dash that `--` becomes are intended. On touch screens, the keyboard's own corrections are intended.
- A tracked `.exe` or `.zip`, or its line in `SHA256SUMS.txt`, is added or changed and the owner didn't ask for that release

## Nits

Report at most three. Naming, style and refactoring are nits at most.

## Do not report

- Anything the TypeScript check, `go vet` or a test in `scripts/build.py` already catches
- The contents of `docs/images/` and of lockfiles, unless a package comes from an unexpected source
- That the app isn't signed. It is a known, accepted risk in docs/SECURITY.md.

## Always check

- Behavior changes have a test that fails without the change
- Code that parses a file or an update handles damaged and oversized input
- Windows-only code is still covered when tests run on Linux, or the pull request says it isn't
- `Getting started.txt` still describes what the app does

## Evidence

Cite the file and line, and say what the user does and what goes wrong. If you can't describe that, leave the finding out.
