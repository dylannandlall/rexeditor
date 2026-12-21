# rexeditor Hex Editor for VS Code

A lightweight hex viewer and editor for VS Code from the [rexeditor](https://github.com/dylannandlall/rexeditor)
project. It sits between quick on-the-fly byte patches and the full rexeditor app: open any file
as hex, overwrite bytes in place, or insert bytes to grow the file, without leaving VS Code.

It does not include rexeditor's entropy view, Python console, overlay fields or plugins; use the
rexeditor desktop or terminal app for those.

## Opening a file

The hex editor is never the default editor. Open a file with it in any of these ways:

- Right-click a file in the Explorer and choose **Open in rexeditor Hex Editor**.
- Right-click an editor tab and choose **Open in rexeditor Hex Editor**.
- With a file open, run **View: Reopen Editor With...** and pick **rexeditor Hex Editor**, or use
  **Open With...** in the Explorer context menu.

## Features

- **Hex view** with offset, hex and ASCII columns; bytes per row is configurable (16 by default).
- **Overwrite and Insert editing** in the hex or ASCII column, with rexeditor's modes: View,
  Overwrite (`i`) and Insert (`i` again, or the Insert key). Esc returns to View mode. In Insert
  mode the cursor can move one past the last byte to append, including to an empty file.
- **Delete** the selected bytes with Backspace or Delete in Overwrite or Insert mode.
- **Full VS Code integration:** dirty indicator, Save (Ctrl+S), Save As, Revert File, undo and redo
  (Ctrl+Z / Ctrl+Y, or `u` in View mode), and hot-exit backups of unsaved changes.
- **Large files:** only the rows on screen are in the DOM, and the webview holds only a small
  window of bytes around them. Edits go into a piece table, so inserting into the middle of a large
  file never copies the whole file.
- **Go to offset** (`:` or Ctrl+G), decimal or `0x` hex.
- **Search** (`/` or Ctrl+F, then `n` / `N` / F3) using rexeditor's syntax: `DE AD BE EF`,
  wildcards `DE ?? EF`, `text:hello`, and case-insensitive `itext:hello`. A query that isn't valid
  hex is searched as text. Search wraps around the file.
- **Data inspector** for the bytes at the cursor: binary, u8/i8 through u64/i64, f32, f64 and the
  character, in little- or big-endian (`e` toggles, `p` shows or hides the panel).
- **Copy** the selection as hex (`y` or Ctrl+C), spaced hex (`Y`) or ASCII (`A`); **paste** hex in
  the hex column or text in the ASCII column (Ctrl+V, in Overwrite or Insert mode).

## Keys

Keys follow the rexeditor terminal UI. Press `?` or F1 in the editor for this list.

| Key | Action |
| --- | --- |
| Arrows, `h` `j` `k` `l` | Move (Shift, or `v` visual mode, extends the selection) |
| PgUp / PgDn | Page up / down |
| Home / End | Start / end of row; with Ctrl, start / end of file |
| `g` / `G` | First byte / end of file |
| Tab | Switch between the hex and ASCII columns |
| `i` | Enter Overwrite mode; in an edit mode, switch Overwrite / Insert |
| Insert | Enter Insert mode, or switch Overwrite / Insert |
| Esc | Discard a half-typed byte, leave edit mode, then clear the selection |
| `0`-`9` `a`-`f` | In an edit mode (hex column): type a byte as two hex digits |
| Printable keys | In an edit mode (ASCII column): type text |
| Backspace / Delete | In an edit mode: delete the selected bytes |
| `:` or Ctrl+G | Go to offset |
| `/` or Ctrl+F | Search; `n` / `N` / F3 / Shift+F3 for next / previous match |
| `y` / `Y` / `A` | Copy the selection as hex / spaced hex / ASCII |
| `e` / `p` | Toggle inspector endianness / show or hide the inspector |
| `+` / `-` / `0` | More / fewer bytes per row / back to the configured width |
| `u` | Undo (Ctrl+Z and Ctrl+Y also work) |
| `S` | Save As (Ctrl+S saves) |

As in rexeditor, typing the first hex digit of a byte changes its high nibble; the edit is
committed after the second digit, or when you move away (keeping the old low nibble). Each byte is
one undo step.

## Settings

- `rexeditor.hex.bytesPerRow` (default `16`): bytes per row.
- `rexeditor.hex.byteColoring` (`plain` or `byteClass`, default `plain`): `byteClass` colors zero,
  printable and control bytes differently, like rexeditor's "byte classes" mode.

## Design

The extension is plain TypeScript with no runtime dependencies and does not need the rexeditor
binary.

- `src/core/pieceTable.ts` and `src/core/hexModel.ts`: the byte buffer (a piece table, the same
  approach rex-core uses) and an edit model where every change is one reversible
  `{offset, removed, inserted}` edit, which drives undo and redo.
- `src/core/search.ts`: query parsing and chunked forward/backward search.
- `src/hexDocument.ts` and `src/hexEditorProvider.ts`: a `CustomEditorProvider` that reports each
  edit to VS Code (dirty state, undo/redo, save, revert, backups) and serves byte ranges to the
  webview on request.
- `media/hexEditor.js`: the webview, which renders only the visible rows and scales the scrollbar
  for files with more rows than a browser can lay out.

**Why not reuse rex-core through WebAssembly?** rex-core is built around memory-mapped files, a
background search thread, and Python and plugin integration that don't apply in a webview, so a
WASM build would need a separate feature-gated core plus a wasm-pack toolchain in the build, for
a fairly small amount of shared logic (the piece table and search). A small TypeScript model keeps
the extension easy to build, with no native or WASM artifacts, at the cost of duplicating that
logic. The behavior (modes, nibble editing, search syntax, offset parsing) follows rexeditor.

**Limits:** the file is read into memory when opened (fine for files up to a few hundred MB), and
there is no file watcher, so changes made on disk by other programs while the editor is open are
not picked up until you run **File: Revert File**.

## Building

Requires Node.js 22 or newer (the tests use Node's built-in test runner).

```bash
cd vscode-extension
npm install
npm run compile      # or: npm run build
npm test             # unit tests for the buffer, edit model and search
npx @vscode/vsce package
```

`vsce package` writes `rexeditor-hex-<version>.vsix`. Install it with
**Extensions: Install from VSIX...** in VS Code, or:

```bash
code --install-extension rexeditor-hex-0.1.0.vsix
```

To try changes without packaging, open the `vscode-extension` folder in VS Code and press F5
(Run Extension), or run `code --extensionDevelopmentPath=<path to vscode-extension>`.
