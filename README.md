<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-dark.png">
    <img src="docs/images/banner-light.png" alt="Written, a quiet writing app for Windows. Two windows show the same page, one light and one dark." width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/casruta/Written/raw/refs/heads/downloads/Written.exe"><img src="docs/download.svg" alt="Download Written for Windows (x64)" width="256" height="56"></a>
</p>

<p align="center">
  Free, for Windows 10 and 11. One file, nothing to install.<br>
  Windows will warn you the first time. <a href="#the-windows-warning">Here is why, and what to do</a>.<br>
  <a href="https://github.com/casruta/Written/raw/refs/heads/downloads/Written-ARM64.exe">Windows on ARM</a> · <a href="Getting%20started.txt">Getting started</a>
</p>

## Open it and type

Written opens to your last draft and stays out of the way. It keeps your spelling, capitals and spacing as you type.

## Rewrite one passage at a time

Highlight a passage and press **Ctrl + D**. **Ctrl + Shift + D** also works on a selection or the paragraph at the cursor. The original fades so you can write below or above it while reading the rest of the article.

Press **F1** or **Ctrl + Enter** to use the draft, or **Esc** to keep it for later. **Ctrl + Alt + D** opens Sections, where you can return to earlier versions even after saving. On Windows, the alternatives stay on your PC when you share the Word file.

## Three ways to set a page

Mono, Essay and Brief change the type for the whole document. Your words stay the same.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/templates-dark.png">
    <img src="docs/images/templates-light.png" alt="The same page in three narrow windows, set in Mono, Essay and Brief." width="100%">
  </picture>
</p>

## See it as pages

The first line automatically becomes the article title in blackletter, even when you reopen an older article. Press Enter to begin the body. Turn on the Gothic drop cap for a large first letter in the same typeface. Click the page number to swipe through your pages as they will print.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/pages-dark.png">
    <img src="docs/images/pages-light.png" alt="Two windows. One shows a page that opens with a Gothic drop cap. The other shows three printed pages side by side, with the middle one facing the reader." width="100%">
  </picture>
</p>

## Everything else is in one menu

Click Menu or press F10 for files, formatting, one or two columns, and light or dark.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/menu-dark.png">
    <img src="docs/images/menu-light.png" alt="Written with its menu open beside the page, showing file, formatting, column, drop cap, type and theme options." width="100%">
  </picture>
</p>

## Your files stay yours

- Save as Word, PDF or Markdown.
- Your draft stays on your PC, protected with your Windows account.
- On Windows, Written only goes online when you choose Check for updates.

## The Windows warning

Windows will say it protected your PC, because Written is new and isn't signed with a paid certificate.

1. If you like, check the file first. Run `Get-FileHash .\Written.exe` in PowerShell, in the folder you saved it to, and compare the result with the [checksums](https://github.com/casruta/Written/blob/downloads/SHA256SUMS.txt) of the latest version.
2. Open Written, choose More info, then Run anyway.

If Windows gives you no such choice, your PC may only allow apps it already trusts. If it names a virus or threat, leave the file blocked and [report it here](https://github.com/casruta/Written/issues).

## Good to know

Windows 11 and most Windows 10 PCs already have what it needs. If yours doesn't, get [Microsoft's WebView2](https://developer.microsoft.com/microsoft-edge/webview2/) first.

To build it yourself, see the [development notes](docs/development.md). Written uses the [Apache 2.0 license](LICENSE). The W in its icon comes from [Manufacturing Consent](https://github.com/googlefonts/manufacturing-consent-font), under the [Open Font License](build/LICENSE_FONT).
