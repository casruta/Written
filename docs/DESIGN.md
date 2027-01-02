# Design

This is the look and behavior of Written. Read it before changing the interface here, or before giving another project the same style.

The values come from [written.css](../ui/src/written.css). If the two differ, the CSS is right and this file needs an update. Change both in the same commit.

## Principles

1. **The page comes first.** The screen is a sheet of paper with words on it. Controls stay out of the way until someone asks for them.
2. **Black, white and gray.** Weight, size and space show what matters. Color does not. The one exception is the red Close button in the window corner, which follows Windows.
3. **One place for controls.** Everything is in a single menu. There are no toolbars, tabs, sidebars or floating buttons. The page number is the one label that stays below the text, and it opens the pages.
4. **Keep the page steady.** Menus and messages open over the page. Redraft makes room for writing directly above or below the chosen passage.
5. **Labels are words.** Buttons say what they do. Only the window buttons use icons.
6. **Leave the writer's words alone.** Show the first line as the article title without altering the text. No spelling marks or suggestions. Only `##` for a Gothic title and `--` for an em dash replace the writer's signs.

## Color

| Name | Light | Dark | Use |
| --- | --- | --- | --- |
| `--paper` | `#fff` | `#161616` | Page background |
| `--surface` | `#fff` | `#1d1d1d` | Menu, dialogs and messages |
| `--ink` | `#000` | `#f1f1f1` | Strongest text, and hovered or selected labels |
| `--text` | `#333` | `#dcdcdc` | Interface text |
| `--words` | `#000` | `#dcdcdc` | Document text |
| `--muted` | `#666` | `#b4b4b4` | Counts, status, shortcuts and the closed Menu button |
| `--line` | `#ccc` | `#5c5c5c` | Borders and dividers |
| `--hover` | `#f8f8f8` | `#212121` | Background under the pointer |
| `--brand` | `#333` | `#dcdcdc` | Main button, focus outline, text cursor and list markers |

- Light and dark are equal. Design and check both. Offer Dark, Light and System.
- Dark mode is near black, with document text in soft gray. Bright white letters glare on a dark page.
- A selected button has a background of 10% `--ink` mixed into `--paper`.
- Selected text is reversed: white on `#333` in light mode, black on `#dcdcdc` in dark mode.

## Type

The interface is always in Fira Code. A document uses one of three pairs:

| Template | Headings | Body | One column |
| --- | --- | --- | --- |
| Mono | Fira Sans | Fira Code | 700px |
| Essay | Libre Franklin | IBM Plex Serif | 600px |
| Brief | Newsreader | IBM Plex Sans | 600px |

- Include the font files with the project. Do not depend on installed fonts or a font service.
- Interface text is 12.5px, weight 430, with a line height of 1.45. Menu items are 12px, details 11px and shortcuts 10px.
- Document text starts at 16px in Mono and 18px in Essay and Brief. Line height is 1.5625 in Mono and 1.54 in the others.
- Essay and Brief run about 70 characters a line. Two columns fill the window up to 45px from each side, in every template.
- Headings suit both the body and the Gothic title. Fira Sans belongs to the same family as Fira Code. Libre Franklin and Newsreader come from newspaper type, where a blackletter name often stands above such headlines. Characters they lack, such as Greek in Essay and Cyrillic in Brief, come from the headings of 1.2.18: Fira Code, IBM Plex Sans and IBM Plex Serif. Microsoft Word picks its own font for them.
- Headings are close to the text in size and tighter in spacing, at weight 700 with a line height of 1.12. Titles are 2.05 times the body size in Mono, 1.95 in Essay and 2.25 in Brief. The next two levels are 1.4 and 1.16 times.
- Text is aligned left, never justified.
- The first nonempty line is the article title, including in older articles. It uses Manufacturing Consent, the blackletter of the W in the icon, at 2.8 times the body size with a line height of 1.1. Enter starts the body. The title aligns left in one column and centers above two columns. Preserve explicit section headings, lists and quotes.
- The optional Gothic drop cap uses the same typeface and ink as the article title. It reaches from the top of the first body line to the third baseline. It is off by default.
- `##` and a space at the start of a paragraph make it a Gothic title. The signs disappear and the capitals stay as typed. Below the article title, these headings use Written Fraktur at 2.5 times the body size with a line height of 1.12. Both kinds of title have no added tracking and half their size as space above and below. They look the same in every template and on paper. Characters the typeface lacks come from the heading font.
- Fira Code shows every character separately. Essay and Brief join letters such as fi.

## Space and shape

- Center the text column and keep its side margins equal. The space above the first line matches the side margins, up to a third of the window height. Two columns have 45px at the sides, or less in a window under 790px wide, and keep the top space of one 700px column.
- Two columns read like an academic paper. Fill the left column, then continue at the top of the right one. Short articles fill the available left column before continuing at the top of the right. On engines with `column-wrap` longer articles continue in another pair below; older WebView2 engines use a taller pair when needed so no text spills offscreen.
- Corners are 13px on the menu and dialogs, 10px on messages, 7px on buttons and 5px on menu items.
- A hairline in `--line` shows where each printed page starts, with the page number in the margin in 11px `--muted`. It steps around the words when a page starts partway along a line, and never moves them.
- Panels have a 1px `--line` border and one soft shadow. Nothing else casts a shadow.
- Group menu items with a thin divider and no group headings.

## Controls

- **Menu.** A plain word in the left margin, in `--muted`. With two columns the margin is too narrow for it, so it moves up level with the window buttons, and the open panel covers part of the text. It opens a panel up to 222px wide just below it. File name, word count and save status sit at the top. It stays open, and stays in place, while someone tries formatting, columns, templates and themes. A click on the page, typing, Esc or a file action closes it.
- **Buttons.** No border and no fill until hovered or selected. In a dialog, the main action is filled with `--brand` and the others with `--hover`.
- **Discard.** Plain text on the far left of the dialog, away from Save. It is not red.
- **Page number.** Bottom center, in `--muted`, as in "2 of 5". It names the page being written, or the page in view after scrolling away. A click or a swipe opens the pages.
- **Pages.** The printed pages side by side, after Apple's Cover Flow. The middle page faces the reader and the others turn away 58 degrees, with a faint reflection below. Swipe, scroll or use the arrow keys. Choosing the middle page returns to writing there. Pages are white in both modes, because they show the paper.
- **Messages.** One small box, bottom center, that goes away by itself after about 3 seconds. Errors and warnings stay about 7.
- **Shortcuts.** Show them in the menu, right-aligned in `--muted`. Hide them when the window is under 1200px wide.

## Section drafts

Redraft opens a writing area within the article. Fade just the chosen words to a mix of 56% document ink and 44% paper. Keep them readable in both themes. Use the document typeface, size and line spacing for the new text. A thin line in the left margin shows the writing area. It grows with the draft, then scrolls. Write below is the starting view. Write above moves the same draft above the passage. In short or narrow two-column windows the draft spans both columns.

Keep version and view choices under the writing area. Options reveals the name, New draft and Duplicate. Compare places the reference beside the writing area, stacking the two in narrow windows. Overlay masks the reference line by line as the writer types. Only this optional reference may fade below normal text contrast. Blank hides it.

Use draft is the single primary action. F1 and Ctrl + Enter apply the change. Close or Esc keeps the alternative. Sections lists passages and opens the chosen one in the article. Page counts, print and exports use only the accepted words.

## Motion

- Hover changes take 0.12 seconds. The menu unrolls in 0.42 seconds, each group settling just after the one above it, and rolls up in 0.34. The page takes clicks and typing the whole time.
- On opening, tiny scattered pixels in `--ink` gather into the W from the icon, left to right, then turn into the smooth letter. It plays once, for 2.25 seconds, and never blocks typing.
- Pages follow the finger and settle on the nearest one in about a third of a second. With reduced motion they change at once.
- Nothing else moves. When the system asks for reduced motion, turn off all of it.

## Access

- Everything works from the keyboard. Focus shows as a 2px `--brand` outline.
- On touch screens, buttons are 44px high and menu text is 15px.
- Show a selected state with `aria-pressed` as well as shading, and keep it visible in high-contrast mode.
- Keep body text and `--muted` text at a contrast of at least 4.5 to 1.

## Wording

- Use sentence case and short, plain labels: "Save Word", "New document", "Check for updates".
- End a label with … when it opens another step.
- Say what happened and what to do next: "The last draft couldn't be restored. Save your work as a Word file."

## Print

Printed pages do not follow the screen settings. They are black on white, 11pt, on letter paper with 1.5-inch top and side margins and a half-inch bottom margin. Two columns have 45px (0.47-inch) sides on paper as well. The marks on screen, the pages view, print and PDF all break pages in the same places. Word lays out its own pages, so its breaks can differ.

## Icon

A white blackletter W, tilted 12 degrees, on black. Use the plainer W in `ui/src/written.svg` at 32px and below. The W belongs to Written, so other projects need their own mark.

## Using this style in another project

Take the principles, color, type, space, controls, motion, access and wording. Leave out the icon, the opening animation, the print settings and the three document templates unless the project needs them. For a page people read, start with the Essay pair.

Put this in the other repository's `AGENTS.md`, or in `CLAUDE.md` if it has one:

```md
## Design

Before any interface work, read the design file for Written and follow it:
https://raw.githubusercontent.com/casruta/Written/main/docs/DESIGN.md

If you can't open it, say so and stop. Don't guess the style.
Where this repository differs:
- (list the exceptions, or write "none")
```

The link always gives the latest version. To hold a project to one version, replace `main` with a commit ID.

Starting point for a web page:

```css
:root {
  color-scheme: light;
  --paper: #fff;
  --surface: #fff;
  --ink: #000;
  --text: #333;
  --words: #000;
  --muted: #666;
  --line: #ccc;
  --hover: #f8f8f8;
  --brand: #333;
  --shadow: 0 16px 52px -14px #0002, 0 3px 9px -3px #0001;
}
:root[data-mode='dark'] {
  color-scheme: dark;
  --paper: #161616;
  --surface: #1d1d1d;
  --ink: #f1f1f1;
  --text: #dcdcdc;
  --words: #dcdcdc;
  --muted: #b4b4b4;
  --line: #5c5c5c;
  --hover: #212121;
  --brand: #dcdcdc;
  --shadow: 0 15px 42px #0006;
}
```
