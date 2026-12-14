<p align="center">
  <img src="images/imagine_logo_Version1.png" alt="Imagine — Retro Image-Builder · CBM-BASIC IDE" width="100%">
</p>

# Imagine

**Retro image builder and CBM BASIC editor** — a desktop application (Electron) to create, inspect and change disk images for classic home computers, and to write BASIC and assembler programs directly on the disk.

Supported formats: **Commodore** (`.d64`, `.d71`, `.d81` for C64, VIC-20, Plus/4 and C128), **Amiga** (`.adf`), **Atari ST** (`.st`, `.msa`), **DOS** (`.img`, FAT12) and ISO 9660 images (`.iso`, read-only plus a "Create ISO" command). MSX and Amstrad CPC (`.dsk`) are not supported yet; such files are refused with a clear message.

> **Status: version 0.1.0.** Windows is built and tested. The Linux and macOS targets are configured in `package.json`, but no build or test run exists for them yet.

---

## Features

- Open and inspect disk images in a structured file browser
- Read files from a disk image and write files into it
- Create new, formatted disk images with a guided wizard
- Damaged, empty or truncated images are refused with a readable error; they never crash the app or get written half-way. Every write goes through a temporary file.
- Hex viewer and a built-in editor (CodeMirror 6) for programming directly on the disk:
  - **CBM BASIC** V2 (C64/VIC-20), 3.5 (Plus/4) and 7.0 (C128). Programs are shown as text and saved back as real tokenized PRG files
  - **6502 assembler** (Commodore only) with a fixed, documented syntax; assembles to a PRG on the disk and can run it in an emulator
  - **Plain text** for any file on any disk (every byte survives a round trip). Atari and Amiga files are handled as text only
  - Files that cannot be edited safely (for example BASIC followed by machine code) open read-only
- Start your own installed emulators from the disk view (none are bundled). Imagine finds them, or you set the path under Settings → Emulator; if several fit a system it asks once and remembers:
  - **VICE**: C64, VIC-20, Plus/4, C128
  - **Denise**: C64, Amiga
  - **Hatari**: Atari ST
- UI in English and German (i18next), including compiler and editor messages
- Plugin architecture: new disk formats can be added without touching the core engine

---

## Technology Stack

| Layer | Technology |
|---|---|
| Shell | Electron 28 (Win / Linux / macOS) |
| UI | React 18 + TypeScript |
| Styling | Plain CSS with design tokens (`--im-*`, `src/renderer/theme`) |
| State | Zustand |
| Editor | CodeMirror 6 |
| i18n | i18next + react-i18next |
| Build | electron-vite + electron-builder |
| Tests | Vitest (unit, oracle) + Vitest driving the built app via `playwright-core` (E2E) |

---

## Download

Windows builds are produced by the GitHub Actions workflow **Build Windows** (*Actions* tab → latest run → artifact `imagine-windows`):

- `Imagine-<version>-Setup.exe`: installer (per user, installation folder selectable)
- `Imagine-<version>-Portable.exe`: runs without installation

**Important: the builds are not code-signed yet.** Windows SmartScreen may warn ("unknown publisher": *More info → Run anyway*). With **Smart App Control** switched on, Windows blocks unsigned programs completely; the installer then cannot be started. Switching Smart App Control off is a one-way decision in Windows 11, so decide carefully. The builds are unsigned on purpose, because the project does not use a code-signing certificate; if that matters to you, build from source (see below).

---

## Build from source

Prerequisites: **Node.js** 20 LTS or later and **npm** 10 or later. Imagine does everything itself (disk formats, tokenizer, assembler, ISO writer); no external tools such as `c1541`, `mtools` or `xorriso` are needed. VICE, Denise and Hatari are optional and only used to start programs.

```bash
git clone https://github.com/it-dennis/imagine_app.git
cd imagine_app
npm install

npm run dev        # development mode
npm run package    # build + installer in dist/ (never publishes)
```

`npm run package` builds for the platform it runs on. On Windows it produces the NSIS installer and the portable exe. If Smart App Control is on, the local installer build can fail because Windows blocks the freshly built, unsigned helper programs; use the GitHub workflow in that case.

`THIRD-PARTY-NOTICES.txt` (licences of all shipped dependencies) is generated with `npm run notices` and included in every build together with `LICENSE`.

---

## Programming on the disk

Double-click a file in the file list to open it in the matching editor, or use **File → New file…**.

| Shortcut | Action |
|---|---|
| Ctrl+S | Save the open file back into the disk image |
| F5 | Save and run (BASIC), or assemble and run (assembler) in an emulator |
| F7 | Assemble |
| Ctrl+Shift+N | New file |

**BASIC text format.** One line per BASIC line (`10 PRINT "HI"`). Bytes without a plain text form use `{name}` or `{$xx}`
(`{clr}`, `{down}`, `{rvon}`, `{$93}` ...; the names match VICE's `petcat`). Keywords are recognised exactly like the
machine does, so `TOTAL` becomes `TO` + `TAL`. The dialect follows the program's start address and can be changed per file.
Upper and lower case input mean the same letter everywhere, also inside quotes, so the case you typed is not kept: a
reopened file shows capitals. Shifted letters (capitals in the C64's lower/upper case mode) are written as `{$c1}` to
`{$da}`.

**Assembler syntax** (anything else is reported as an error with its line number):

```
        .basic                 ; BASIC start line:  10 SYS <address of the code>
        * = $0801              ; or .org $0801   (default start: $0801, $1001 for VIC-20/Plus/4, $1C01 for C128)
SCREEN  = $0400                ; constants
start:  lda #<msg              ; labels with or without colon; @local labels belong to the last global label
        sta SCREEN,x           ; implied, A, #imm, zp/abs, ,x ,y  (zp,x)  (zp),y  (abs) for JMP
        bne start
        .byte 1, $ff, "text"   ; .byte/.word/.fill/.text/.pet/.scr  (the !byte form works too)
msg:    .scr "hello"
```

Expressions: decimal, `$hex`, `%binary`, `0xhex`, `'c'`, labels, `*` (current address), `+ - * / % & | ^ << >>`, unary
`- ~ < >`. Not supported: macros, includes, conditional assembly, anonymous labels, undocumented opcodes.
A forward reference is always assembled as absolute (3 bytes) so addresses stay stable between the two passes.

**Safety.** Saving identifies the file by its directory entry (not just its name), writes the image through a temporary
file, refuses when the file changed on the disk since it was opened (for example by an emulator) and never overwrites
unsaved work without asking.

---

## Project Structure

```
imagine_app/
├─ src/
│  ├─ main/          # Electron main process (IPC handlers, services, disk engine, emulator launcher)
│  ├─ preload/       # Context bridge, exposes window.imagineAPI
│  ├─ renderer/      # React UI (screens, components, state, language modules, i18n, theme)
│  └─ shared/        # Types shared between main and renderer
├─ images/           # Logo and app icon
├─ scripts/          # Generators (BASIC token tables, third-party notices)
├─ tests/            # Unit, oracle and E2E tests + fixtures
└─ .github/workflows # Windows build
```

---

## Disk Format Plugin API

New disk formats are implemented as plugins against a stable interface:

```ts
interface DiskFormatPlugin {
  id: DiskFormat
  systems: System[]
  capabilities: { read: boolean; write: boolean; format: boolean }
  parse(buffer: Buffer): Promise<DiskInfo>
  listFiles(buffer: Buffer): Promise<DiskFile[]>
  readFile(buffer: Buffer, path: string): Promise<Buffer>
  writeFile(buffer: Buffer, file: SourceFile, target: WriteTarget): Promise<Buffer>
  deleteFile(buffer: Buffer, fileName: string): Promise<Buffer>
  format(opts: FormatOpts): Promise<Buffer>
  readEntry?(buffer: Buffer, ref: FileRef): Promise<Buffer>             // exactly the entry the ref points at
  replaceFile?(buffer: Buffer, ref: FileRef, data: Buffer): Promise<Buffer> // in place, keeps name and type
}
```

(See `src/main/services/disk-engine/types.ts`.) Register a plugin in `src/main/services/disk-engine/index.ts`. The core engine routes all operations through this interface.

---

## Tests

```bash
npm test            # unit, oracle and edge-case tests (fast)
npm run test:e2e    # builds the app and drives it with Playwright
```

Several tests use **VICE's own tools as independent references** and are skipped when VICE is not installed
(set `IMAGINE_VICE_DIR` if it is in an unusual place): `c1541` judges the D64/D71/D81 images (byte-identical blank
disks, `validate` must not change our images), `petcat` judges the BASIC tokenizer, and one test runs an assembled
program on a real C64 ROM in VICE. The results that matter are also checked in as fixtures under `tests/fixtures`.
The BASIC token tables are generated from `petcat` (`node scripts/gen-basic-tokens.mjs`).

---

## Contributing & Collaboration

Contributions and collaboration are very welcome — whether code, new disk format plugins, translations, test images, documentation or ideas.

1. Open an issue first for larger changes or new features, so we can align on the approach.
2. Fork the repository and create a feature branch.
3. Follow the existing code style (TypeScript strict mode; `npx tsc -p tsconfig.web.json --noEmit` and `npx tsc -p tsconfig.node.json --noEmit` must stay clean).
4. Add or update tests for any changed behaviour.
5. Open a pull request with a clear description of the change.

By submitting a contribution you agree that it is licensed under the same terms as the project, the **GNU GPL v3 or later** (see [License](#license)).

Bug reports and feature requests are welcome via the [issue tracker](https://github.com/it-dennis/imagine_app/issues).

---

## Contact

**Dennis Rapp**

- E-mail: [info@dennisrapp.com](mailto:info@dennisrapp.com)
- GitHub: [@it-dennis](https://github.com/it-dennis)

For collaboration requests, questions or feedback feel free to get in touch by e-mail or open an issue.

---

## License

Imagine is free software, licensed under the **GNU General Public License v3.0 or later** (`GPL-3.0-or-later`). The full license text is in the [`LICENSE`](LICENSE) file.

Copyright (C) 2026 Dennis Rapp

Logo and app icon: created by Dennis Rapp with AI-assisted tools (Canva). No copyright is claimed on the logo; AI-generated content may not be protected by copyright.

Third-party components and their licences are listed in [`THIRD-PARTY-NOTICES.txt`](THIRD-PARTY-NOTICES.txt). Imagine does not include VICE, Denise or Hatari; they are separate programs with their own licences.

This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.

You should have received a copy of the GNU General Public License along with this program. If not, see <https://www.gnu.org/licenses/>.
