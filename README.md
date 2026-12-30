# RexEditor — Hex Viewer & Editor

`rexeditor` is a fast, cross-platform hex viewer and editor for Windows and Linux, with both a
desktop GUI and a terminal UI. It is built for inspecting and patching binaries: it opens
multi-gigabyte files instantly, searches them in the background, decodes selections into
common data types, and lets you annotate regions of a file with colored overlay fields.

Under the hood, a UI-agnostic Rust engine (`crates/rex-core`) drives both front ends
(`crates/rex-gui`), so the GUI and the terminal UI behave the same way and share overlay files.

---

## Features

### Viewing and editing
- **Hex + ASCII view** with configurable bytes per row and eight byte-coloring modes (plain,
  alternating, byte class, high/low nibble, zero bytes, printable, value bands).
- **Overwrite and insert editing** directly in the hex or ASCII column, with full undo/redo. `i`
  enters editing and switches between Overwrite and Insert; Esc returns to View mode. In Insert
  mode the cursor can move one position past the last byte to append bytes (including to an
  empty file).
- **Atomic saves**, so an interrupted write can't leave a half-written file.
- **Multi-tab workspace**, plus **split view** and **diff view** for comparing two files (GUI).
- **Compress repeated rows** to collapse long runs of identical data.
- **Jump to offset** in decimal or `0x` hex, and open a file at an offset from the command line.

### Large files
- Files of 4 MiB or more are memory-mapped read-only instead of being read into RAM, so
  multi-gigabyte files open instantly and stay light on memory.
- Edits live in an in-memory piece table, so inserting or deleting bytes never shifts or copies
  the underlying file, and modified bytes are tracked without rescanning the file.
- Rows are computed on demand, so scrolling cost doesn't grow with file size.
- The GUI is event-driven and sits at 0% CPU when idle.

### Search
- Runs in the background and streams results, so the UI never blocks.
- Query formats: hex (`DE AD BE EF`), hex with wildcards (`DE ?? BE`), text (`text:`),
  case-insensitive text (`itext:`), UTF-16LE (`utf16le:`), decimal (`dec:`), binary (`bin:`),
  fixed-width integers such as `u32le:123`, and regular expressions (`re:[A-Z]+`).
- SIMD-accelerated literal matching for fast scans of large files.

### Data Inspector
- Decodes the selection as little- and big-endian integers, floats, LEB128, UTF-8, UTF-16LE and
  Unix timestamps.
- Click a value to copy it; double-click to edit it in place and write the bytes back.
- **Inspector plugins:** drop an executable script into the plugin directory and it adds a row
  to the Inspector. The selected bytes are sent on stdin, and the first line of stdout becomes
  the value.

### Overlay fields
- Annotate byte ranges with named fields, each with its own border, text and background color
  and a visibility toggle.
- Overlays are saved to JSON files outside the binary and restored automatically when you
  reopen the file, so annotations never modify the file you are analysing.

### Protocol highlighting (GUI)

The **Protocol** menu controls the active tab. **Auto-detect** starts enabled and checks the
opening bytes for Ethernet (including one VLAN tag), ARP, IPv4, IPv6, TLS records, classic
little-endian PCAP, PNG and GIF89a. You can select a format manually, or choose **TCP**
or **UDP** for a raw segment. Detection assumes the data starts at offset zero. For a raw IP
packet, its declared length must match the buffer length.

- Hover over the subtle background tints in either column to see field paths, byte ranges and
  integer values. Bit fields sharing a byte appear together.
- Uncheck **Highlight protocol fields** to hide the tints. Your own overlays stay independent
  and take priority, as do selections, search matches and differences.
- Parsing runs in the background and follows edits, undo and redo. Protocol choices and ranges
  are local to the tab and never written to the binary or overlay JSON.

To try GIF89a, open the [two-frame test file](crates/rex-core/tests/fixtures/two-frames.gif).
Hover over offset `0x0A` to inspect the four packed screen flags. The global color table spans
six bytes from `0x0D`. The second frame has a 12-byte local color table at `0x59`. The reader
follows image descriptors, extension blocks and length-prefixed data through the trailer.
It highlights the compressed image bytes without decoding pixels. GIF87a is a separate version
and does not trigger this schema.

Choose **Load Kaitai schema (.ksy)…** to interpret a local, self-contained
[Kaitai Struct](https://kaitai.io/) schema. For example, save this as `message.ksy` and open it
against the bytes `03 00 41 42 43 FF`. The length sets the payload to three bytes and the last
byte is highlighted separately.

```yaml
meta:
  id: message
  endian: le
seq:
  - id: length
    type: u2
  - id: payload
    size: length
  - id: trailer
    type: u1
    if: length > 0
```

The built-in reader supports a subset of KSY for sequential layouts. It handles numeric and
bit fields, fixed contents, sized and terminated data, nested types, bounded substreams,
integer expressions, computed values, conditions, enum labels, numeric switches and repeats by count,
condition or end of stream. See the [bundled schemas](crates/rex-core/src/protocol/schemas)
for examples. It does not resolve external imports, run processors, follow positioned instances
or perform full schema validation. No compiler installation is required.

Schemas are limited to 256 KiB and each parse to 100,000 field reads, with additional limits
on nesting, expressions and scanning. Hover over the **!** beside the protocol name to see
why parsing stopped. Completed fields remain visible.

### Analysis tools (GUI)
- **Entropy view:** Shannon entropy plot and byte-frequency histogram, computed in the background.
- **Python console:** a persistent Python 3 REPL for scripting against the open file. Edit
  `buffer` in place (`buffer[0] = 0xFF`) or assign a new value, which may change the file's size
  (`buffer = buffer + b"TEST"`, `buffer = bytes.fromhex("DEADBEEF")`). Then run `:apply` (or click
  **Apply Buffers**) to write it back as one undoable edit. Other open files are `buffer_1`,
  `buffer_2`, … Files over 32 MiB expose only their first 32 MiB, and their size can't change.

### Terminal UI
Run `rexeditor --tui [FILEPATH]...` to use the editor inside a terminal, with no X11, Wayland or
OpenGL required, so it works over SSH and on server installs. A build that includes the GUI also
falls back to the terminal UI on Linux when neither `DISPLAY` nor `WAYLAND_DISPLAY` is set.

The terminal UI shares the engine and overlay files with the GUI:

- Hex/ASCII view with overwrite and insert editing and undo/redo.
- Search (`/`, then `n`/`N`), jump to offset (`:`), Data Inspector, and overlay fields.
- Mouse clicks, drag-selection and wheel scrolling in terminals that support them.
- Copy (`y` / `Ctrl+C`) to the system clipboard. Locally this uses `wl-copy`, `xclip` or `xsel`
  (`clip.exe` on Windows/WSL, `pbcopy` on macOS) if installed. Builds that include the GUI fall
  back to a built-in clipboard library. The TUI also always sends OSC 52, so copying works over
  SSH in terminals that support it.
- Shell-style Tab path completion in the Open (`Ctrl+O`) and Save-as prompts.
- Bytes per row fit the terminal width (16 by default) and can be changed manually.

Press `?` inside the TUI for every keybinding. The entropy view, Python console, inspector
plugins and split/diff view are GUI-only for now.

### VS Code extension

[`vscode-extension/`](vscode-extension/README.md) is a lightweight hex editor for VS Code, for quick
byte patches without leaving the editor. Open any file with **Open in rexeditor Hex Editor** (or
**Reopen Editor With...**) to view it as offset / hex / ASCII, overwrite bytes, and insert bytes,
with VS Code's undo/redo, Save / Save As and Revert. It uses the TUI's keys (`i` for
Overwrite/Insert, `:` to jump, `/` to search) and includes a small Data Inspector. It's pure
TypeScript and doesn't need the rexeditor binary; the entropy view, Python console and overlays
stay in the app. Build it with `npm install`, `npm test` and `npx @vscode/vsce package` in that
folder, then install the `.vsix` with **Extensions: Install from VSIX...**.

---

## Installing

Download the latest version from the
[Releases page](https://github.com/dylannandlall/rexeditor/releases):

- **Windows 10/11 (x64):** run `rexeditor-<version>-windows-x64-setup.exe`. It installs for the
  current user without administrator rights and adds a Start menu entry and an uninstaller. The
  installer isn't code-signed, so SmartScreen may ask you to confirm (**More info → Run anyway**).
- **Debian, Ubuntu, Kali and other Debian-based systems (x86-64):**
  `sudo apt install ./rexeditor_<version>_amd64.deb`. Add `--no-install-recommends` on a server
  to leave out the display libraries and use only the terminal UI.
- **Other Linux distributions (x86-64, glibc 2.36 or newer):** unpack
  `rexeditor-<version>-linux-x86_64.tar.gz` and run `rexeditor` from it.

`rexeditor --version` prints the installed version. Each release includes a `SHA256SUMS` file.

## Building

Use the current stable [Rust toolchain](https://rustup.rs/). The workspace uses the 2024
edition and the locked Linux dependencies require at least Rust 1.89.

- On **Windows**, use the default MSVC toolchain with the **Desktop development with C++**
  workload in Visual Studio Build Tools, including the Windows SDK.
- On **Linux**, install a C compiler and linker (for example, `build-essential` on Debian or
  Ubuntu).

Run these commands from the repository root. The default build includes both the GUI and
terminal UI. [GitHub Actions](.github/workflows/build.yml) runs the same build and tests on
native Linux and Windows runners.

```bash
cargo build --locked --release --bin rexeditor
cargo test --locked --workspace
```

### Running

```bash
./target/release/rexeditor [--tui] [FILEPATH]... [-o|--offset <0xHEX_OR_DEC>]
```

On Windows the binary is `.\target\release\rexeditor.exe`, with the same options.

### Linux

`rexeditor` loads X11, Wayland and OpenGL at runtime, uses pure-Rust XDG Desktop Portals for file
dialogs, and handles the clipboard in pure Rust. **No `-dev` C header packages (such as
`libgtk-3-dev` or `libx11-dev`) are needed to build it.** At runtime the GUI needs a working X11
or Wayland session with OpenGL; the terminal UI needs only a terminal.

File dialogs use the XDG Desktop Portal, or `zenity` when no portal is running. Where neither is
available (for example a stock WSL2 install), Open / Save As / overlay dialogs use a built-in
picker instead: type a path with live autocomplete (Tab completes, Up/Down choose, Enter opens).
Install `zenity` with your distribution's package manager (for example `apt install zenity`,
`dnf install zenity` or `pacman -S zenity`) to get the system dialog, or set
`REXEDITOR_BUILTIN_FILE_PICKER=1` to always use the built-in one.

The Open dialog starts in the folder of the last file you opened (with that file preselected in
the system dialog). This is remembered across runs in `~/.local/share/rexedit/gui-state.json`.

### Making a release

The version is set once, under `[workspace.package]` in `Cargo.toml`. To release:

1. Change `version`, run `cargo check` so `Cargo.lock` follows, and merge that to `main`.
2. Tag the merged commit and push the tag:

   ```bash
   git tag -a v0.1.0 -m "RexEditor 0.1.0"
   git push origin v0.1.0
   ```

[The release workflow](.github/workflows/release.yml) then tests, builds and test-installs the
Windows installer and Linux packages on GitHub's runners and publishes them. It stops if the tag
and `Cargo.toml` disagree. To try the packaging without publishing, run the workflow by hand from
the Actions tab. The packaging files are in `packaging/`.

### Terminal-only build

To build without any GUI dependencies (eframe, winit, OpenGL, X11/Wayland), for example for a
server or minimal install:

```bash
cargo build --release -p rex-gui --no-default-features --features tui
./target/release/rexeditor [FILEPATH]
```

This binary starts the terminal UI directly. The Cargo features are `gui` and `tui`, both on by
default; `--no-default-features --features gui` builds the GUI alone.

### Offline / air-gapped build

To build on a machine with no internet access, download ("vendor") every dependency on a connected
machine, copy the repository across, and build with `--frozen`. This works on any Linux
distribution (and on Windows and macOS).

1. **On a machine with internet access**, check out the same commit you will build and vendor the
   dependencies. This downloads every crate in `Cargo.lock` for all platforms (about 670 MB) into
   `vendor/`:

   ```bash
   git clone https://github.com/dylannandlall/rexeditor.git
   cd rexeditor
   cargo vendor --locked vendor
   ```

2. **Copy the whole `rexeditor` folder**, including `vendor/`, to the offline machine (for
   example `tar czf rexeditor-offline.tar.gz rexeditor` and a USB drive).

3. **Install the same stable Rust version on the offline machine** (`rustc --version`). If
   your distribution's packaged Rust is older, use a standalone installer from
   [Rust's other installation methods](https://forge.rust-lang.org/infra/other-installation-methods.html)
   page ("Standalone installers"), which installs without a network connection. With rustup, run
   `rustup show` first: rustup tries to download a toolchain that isn't installed yet.

4. **Build without network access**, telling Cargo to use `vendor/` instead of crates.io:

   ```bash
   cd rexeditor
   cargo build --release --frozen \
     --config 'source.crates-io.replace-with="vendored-sources"' \
     --config 'source.vendored-sources.directory="vendor"'
   ```

   Add `-p rex-gui --no-default-features --features tui` for the terminal-only build. `--frozen`
   guarantees Cargo never touches the network and fails instead of changing `Cargo.lock`.

   To avoid repeating the `--config` flags, you can add the same settings to the **repository's**
   `.cargo/config.toml` (below the lines already there) and run `cargo build --release --frozen`:

   ```toml
   [source.crates-io]
   replace-with = "vendored-sources"

   [source.vendored-sources]
   directory = "vendor"
   ```

   Don't put this block in `~/.cargo/config.toml` with `directory = "vendor"`. Relative paths there
   are resolved from your home folder (`~/vendor`), which fails with *"failed to get `memchr` as a
   dependency of package `rex-core`"*. Use an absolute path if it must go there. Don't commit
   the `.cargo/config.toml` change, or online builds without a `vendor/` folder will break
   (`vendor/` itself is already in `.gitignore`).

Run `cargo vendor --locked vendor` again on the connected machine whenever `Cargo.lock` changes
(for example after pulling new commits), and copy the new `vendor/` across. Mismatched vendor
folders fail with checksum or "no matching package" errors.

### Windows notes

Release builds that include the GUI open the terminal UI in a new console window, because Windows
shells don't wait for GUI-subsystem programs and would compete for keyboard input. Build the
terminal-only binary to run the TUI inside an existing terminal.

---

## Project layout

```text
rexeditor/
├── Cargo.toml                   # Workspace manifest
├── vscode-extension/            # Lightweight VS Code hex editor (TypeScript, see its README)
└── crates/
    ├── rex-core/                # Headless binary engine (shared by GUI and TUI)
    │   └── src/
    │       ├── buffer.rs        # Memory-mapped base + in-memory piece table
    │       ├── document.rs      # Row projection, undo/redo, overlays, atomic save
    │       ├── model.rs         # Selection, fields, overlays, theme, byte color modes
    │       ├── inspector.rs     # Integer, float, LEB128, UTF-8/16, timestamp decoding
    │       ├── search.rs        # Background literal, wildcard and regex search
    │       ├── entropy.rs       # Entropy and byte-frequency worker
    │       ├── plugins.rs       # External-script inspector plugins
    │       └── python.rs        # Persistent Python 3 REPL bridge
    │
    └── rex-gui/                 # `rexeditor` binary
        └── src/
            ├── main.rs          # Entry point: picks GUI or TUI
            ├── cli.rs           # Command-line parsing shared by both front ends
            ├── app.rs           # [gui] Tabs, menus, shortcuts, search and Python docks
            ├── hex_viewport.rs  # [gui] Virtualized hex + ASCII painter
            ├── sidebar.rs       # [gui] Data Inspector, field editor, entropy plot
            ├── theme.rs         # [gui] Styling and hex lookup tables
            ├── win_console.rs   # Windows console handling for --help and --tui
            └── tui/             # [tui] Terminal UI (mod.rs: state and input, view.rs: rendering)
```
