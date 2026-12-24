# Written

A quiet, portable writing app for Windows, with a phone version for Safari. Go and Wails host a local Tiptap editor.

@AGENTS.md

Read before changing the matching part:

- docs/PRODUCT.md: what the app is for and what it leaves out
- docs/DESIGN.md: how it should look and read
- docs/SECURITY.md: what must be protected, and which risks are accepted
- docs/development.md: how to build, test and publish, and what each file does

## Before you open or update a pull request

Open it as a draft and keep it one while work continues. GitHub tests a pull request only once it is marked ready, and again on each later push.

1. Run the `verify` skill. Fix what fails and say in the pull request what you couldn't test.
2. Commit, then run `/code-review medium`. Use `high` for changes to saving, recovery, updates, Word files or `.github/`. Skip the review only when nothing but text in `README.md`, `Getting started.txt` or `docs/` changed. Always review changes to `docs/PRODUCT.md`, `docs/DESIGN.md` and `docs/SECURITY.md`, because reviews rely on them.
   Threads in a Claude project start outside this folder, so `/code-review` can report that it didn't follow REVIEW.md. If it does, read REVIEW.md and check the change against it yourself.
3. Check each finding against the code. Fix the Important ones, run `verify` again, and review again if the fix was more than a few lines. Stop after three rounds and ask.
4. Add a short "Review" part to the pull request: the level, what was found and fixed, and anything left open with the reason.
5. Mark the pull request ready when nothing is left to change. If it needs more than a small fix after that, turn it back into a draft first.
6. Merge only when the GitHub run for the latest commit has passed. A skipped run on a draft tested nothing.

A clean review isn't approval. The owner decides what gets merged.

## Rules

- Never push work that hasn't passed locally. Every failed GitHub run emails the owner. The Windows tests run only on GitHub, so before marking a change ready, compare it with what `scripts/check_app.ps1` clicks and expects.
- Never push to `downloads` or a `publish/` branch unless the owner asked for that release. Installed copies update from there.
- Merging to `main` releases the phone version once GitHub Pages is on. Installed phones update from it, so treat a merge as a release.
- Add no dependency, network request or setting without saying so in the pull request.
- When behavior changes, update `Getting started.txt` and `docs/development.md` in the same pull request.
- If a review keeps finding the same kind of mistake, add a rule for it here or in REVIEW.md.
