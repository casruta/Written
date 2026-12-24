# Security

Written is a single-user desktop app and a static web page. There is no server, account or shared data, so judge findings against the risks below.

## What to protect

1. The user's writing: documents, the recovery draft and screenshots
2. The user's computer, from a hostile document or a bad update
3. The `downloads` branch, because installed copies update from it, and `main`, which publishes the phone version through GitHub Pages

## What can be hostile

- Any Word, Markdown or text file the user opens
- Anything pasted into the editor
- The reply to an update check
- Pull requests from strangers, since the repository is public

## Rules

- The interface sends document content to the Go host, never a path to read or overwrite. Paths come from Windows dialogs, Open With or the active file.
- Opened files have a size limit. No Markdown, HTML or template code is evaluated.
- The recovery draft is protected with the Windows account (DPAPI).
- The Windows app checks for updates only when asked, over HTTPS, and checks the SHA-256 before replacing itself. The phone version updates itself from GitHub Pages over HTTPS, with no separate checksum.
- In GitHub Actions, only the publish job can write to the repository and only the phone job can publish the web version. Actions are pinned to a commit.
- Never run code from a stranger's pull request where it could reach secrets or publish.

## Accepted risks

- The app isn't signed. The checksum catches damaged downloads, not a stolen GitHub account.
- Saved documents and pictures are ordinary, unencrypted files.
- Someone already signed in to the user's Windows account can read the draft.
- The phone version keeps its draft unencrypted in the browser's storage. Any other page on the same github.io address could read or change it.
