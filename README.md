<div align="center">

[English](README.md) | [中文](README_CN.md)

<img src="build/icon.png" width="120" alt="OncePad Logo" />

# OncePad

**A lightweight, instant-access scratchpad — from quick snippets to AI prompts, every piece of scattered text finds its place.**

Press a global shortcut to summon it, type your text, press again — and it's already on your clipboard, ready to paste anywhere.

![Version](https://img.shields.io/badge/version-2.0.0-blue?style=flat-square)
![License](https://img.shields.io/badge/license-GPL--3.0-blue?style=flat-square)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey?style=flat-square)
![Languages](https://img.shields.io/badge/i18n-11%20languages-blueviolet?style=flat-square)

</div>

---

## What it does

- ⚡ **Instant toggle** — Summon the editor from anywhere with a global shortcut; dismiss it just as fast
- 📋 **Auto-copy on hide** — Text is copied to clipboard the moment the window hides — no extra steps
- 🗂️ **Workspaces** — Organize notes into separate workspaces for different contexts
- 🏷️ **Tags** — Label notes for easy filtering and discovery
- 🎨 **Color labels** — Visually categorize notes with 6 distinct colors
- 📌 **Pin to top** — Keep important notes always accessible
- 📝 **Markdown support** — Full Markdown rendering with live preview toggle
- 📖 **Code / Reading mode** — Switch between editing and reading views
- 🔢 **Line numbers** — Optional, with logical or visual numbering modes
- 📑 **Outline** — Quick navigation via document headings
- 🗺️ **Minimap** — Document overview for fast scrolling (experimental)
- 🔍 **Search & Replace** — VS Code-style find (Ctrl+F) and replace (Ctrl+H), supports regex / case-sensitive / whole-word; works in both code and preview modes with current-match highlight
- 🔢 **Sequence suggestion** — VS Code-style inline autocomplete for numbered lists (1. / a. / ① / 一、 / -)
- 📂 **File menu** — Open / save / save as files directly; drag-and-drop text files (.md / .txt / .log / code files)
- 📄 **Broad format support** — Opens any plain-text file, even with uncommon extensions (content-aware detection)
- 👁️ **MD preview by default** — Markdown files open in reading mode; other formats open in edit mode
- 💾 **Save feedback** — Visual toast confirmation on successful save (Ctrl+S)
- 🚪 **Reliable close** — Force-close mechanism prevents freeze when closing Markdown files
- ⚡ **Fast file opening** — Reuses existing window when double-clicking files in Explorer (no new process overhead)
- 📋 **Error logging** — Crash and freeze logs stored at a fixed path, accessible from Settings → Management → Advanced
- 🔗 **File associations** — Registered by default for common types (.md / .txt / .json and more); enable additional groups in Settings
- ℹ️ **About dialog** — View app version and system info, with quick link to GitHub repository
- 🌐 **11 languages** — 简体中文 / 繁體中文 / English / 日本語 / 한국어 / Deutsch / Français / Español / Português (Brasil) / Русский / Italiano
- 🎛️ **Navbar customization** — Show/hide titlebar buttons (pin, color, new, copy, notes)
- 🔤 **Font customization** — Separate English/Chinese fonts, adjustable size, line height, and padding
- 🔍 **UI scaling** — Adjust the entire interface from 80% to 150%
- 🌙 **Dark / Light theme** — Toggle between dark and light modes
- 📌 **Always on top** — Keep the window above other applications
- 🚀 **Auto-launch** — Start with the system, optionally hidden to tray
- 👻 **Blur to hide** — Automatically hide when the window loses focus
- 🗑️ **Trash with auto-cleanup** — Deleted notes go to trash with configurable retention (1/2/3/7 days)
- 📜 **History** — Past entries saved automatically when you start a new draft
- ⌨️ **Configurable shortcuts** — Customize toggle, new note, and copy shortcuts

<details>
<summary><strong>Complete feature list</strong></summary>

| Category | Feature | Description |
|:---------|:--------|:------------|
| Core | Instant toggle | Global shortcut brings up the editor from any app |
| Core | Auto-copy on hide | Text copied to clipboard when window dismisses |
| Core | History | Past entries saved automatically (up to 100) |
| Core | File menu | Open / save / save as / close files from titlebar menu |
| Core | About dialog | App version + system info + GitHub link |
| Notes | Workspaces | Organize notes into separate workspaces |
| Notes | Tags | Label notes for filtering and discovery |
| Notes | Color labels | 6 colors (default/red/orange/yellow/green/blue/purple) |
| Notes | Pin to top | Keep important notes accessible |
| Notes | Drafts | Auto-saved drafts with configurable cleanup |
| Notes | Trash | Deleted notes with auto-cleanup (1/2/3/7 days) |
| Editor | Markdown | Full Markdown rendering with live preview |
| Editor | Code/Reading mode | Switch between editing and reading views |
| Editor | MD preview by default | MD files open in reading mode, others in edit mode |
| Editor | Line numbers | Logical or visual numbering mode |
| Editor | Outline | Quick navigation via document headings |
| Editor | Minimap | Document overview (experimental) |
| Editor | Sequence suggestion | VS Code-style inline autocomplete for numbered lists |
| Editor | Search & Replace | Find (Ctrl+F) / Replace (Ctrl+H) with regex & case & whole-word options |
| Editor | Font customization | Separate EN/CN fonts, size, line height, padding |
| Editor | UI scaling | 80%-150% interface scaling |
| Files | Open via dialog | System file dialog with broad format filters |
| Files | Drag-and-drop | Drag .md / .txt / .log / code files into editor |
| Files | Content-aware detection | Opens any plain-text file regardless of extension |
| Files | Save / Save as | Save to original path or save as new file |
| i18n | 11 languages | zh-CN/zh-TW/en/ja/ko/de/fr/es/pt-BR/ru/it |
| UI | Navbar customization | Show/hide 6 titlebar buttons (settings locked) |
| UI | Dark/Light theme | Toggle between dark and light modes |
| Window | Always on top | Keep window above other applications |
| Window | Auto-launch | Start with system, optionally hidden |
| Window | Blur to hide | Auto-hide when window loses focus |
| Window | Close behavior | Hide to tray / confirm / quit |
| Shortcuts | Toggle window | Global shortcut (default: Alt+Q) |
| Shortcuts | New note | Global shortcut (customizable, default: empty) |
| Shortcuts | Copy | Global shortcut (customizable, default: empty) |
| Shortcuts | Find | Ctrl+F / Cmd+F |
| Shortcuts | Replace | Ctrl+H / Cmd+Alt+F |
| Shortcuts | Find next / prev | Enter / Shift+Enter |

</details>

### Syntax packs (L0 declarative)

OncePad supports declarative "syntax packs": JSON describing block containers (`:::name`) and inline rules (regex → link), applied in **read-only preview**.

- **Scope**: syntax packs render only in read-only preview; the editor, source view, copy and save always operate on the raw Markdown.
- **Import & manage**: Settings → Management → Syntax packs — import / create / edit / enable / fill params / export / delete / reset; the panel is lazily loaded (no first-screen cost).
- **Enable confirmation**: enabling a pack with link rules first lists the effective link-domain summary; nothing is written until confirmed.
- **Params stored in plaintext**: pack params live only in `syntax-packs.json` under your local user-data directory (plaintext); they are not carried by export files and not synced. The backup file produced by "Reset all" also contains plaintext params — keep or delete it as you see fit.
- **Link defaults empty**: inline-rule link defaults are forced empty and must be filled explicitly; only `http:` / `https:` protocols are allowed, invalid links degrade to plain-text decoration.
- **Inline pattern limit**: an inline regex core must start at a Markdown terminator character (e.g. `#`); patterns starting with pure letters / CJK may not be matched by the inline plugin. The validator now surfaces a non-blocking warning for such patterns (suggesting a terminator start) without preventing save (see implementation record §四.7).
- **Color contrast status**: pack tone borders (info / success / warning / danger) meet WCAG non-text contrast ≥3:1 in day mode with light themes; however day and night color schemes are selected independently, so cross combinations (e.g. day semantic colors on a dark theme) are not guaranteed (see implementation record §三 P0-E).

### Export

Use **Export** in the title bar to turn the current note into a shareable file.

- **Formats**: HTML single file (self-contained — share it directly), HTML folder bundle (an `.html` plus a same-named `_files` folder holding the images), or PDF.
- **Defaults & options**: the first export defaults to PDF with the print style (white background, black text); afterwards the dialog remembers your last selection, and the style can be switched to follow the current theme. PDF options: paper size (A4 / Letter / Legal), orientation, header & footer (off by default; content is the note title and page numbers) and outline bookmarks (on by default).
- **No scripts**: exports contain no scripts; local images are self-contained, and so are formulas (KaTeX) and Mermaid diagrams.
- **Remote images**: HTML exports keep the original URLs — they are not visible offline and need internet access when opened; PDF exports do not include remote images (placeholders are used instead).
- **Syntax packs**: effects travel with the rendered result (containers, inline decorations and links); exports do not include the pack definitions or your local parameter table. Note that syntax-pack links in the document carry the parameter values you filled in (e.g. an internal repository URL) — review the export before sharing it. Rules that are circuit-broken or exceed the analysis budget are exported as raw Markdown, and a notice is shown when the export completes.
- **CJK fonts (PDF)**: Chinese PDF export relies on Chinese fonts installed on the system; a notice appears if none is found (the export is not blocked).
- **Limits**: notes over 2,000,000 characters are refused; single-file output (HTML single file / PDF) is capped at 100 MB — beyond that a notice suggests using the HTML folder bundle instead; a single image over 20 MB is exported as a placeholder with a notice; beyond 100 Mermaid diagrams or 200 images the excess is exported as source code / placeholders with a notice; diagrams are rendered before exporting — with many diagrams a progress indicator is shown and the export can be canceled.

## Install

### Pre-built binaries

Download the latest release from the [Releases](../../releases) page.

Every release ships checksum files generated by CI: `SHA256SUMS` covers the Windows and Linux artifacts, `SHA256SUMS-mac` covers the macOS dmg.

- **Windows (Installer, recommended)**: Download `OncePad-Setup-2.0.0.exe` and run it — OncePad is installed to `AppData\Local\Programs\OncePad\`. The binaries are unsigned, so SmartScreen may show "Windows protected your PC": click **More info → Run anyway**. By default the installer registers the common file types (`.md` / `.markdown` / `.txt` / `.log` / `.json` / `.yml` / `.yaml`); more groups can be enabled per group in Settings. Installed OncePad also appears in Explorer's "Open with" menu.
- **Windows (Portable)**: Download `OncePad-2.0.0-portable.exe` and run directly — no installation required. Note: the portable version is a 7z self-extracting executable (~200 MB); each launch extracts to a temp folder, which may cause a delay of several seconds. For daily use, the installer version is strongly recommended.
- **macOS**: Download `OncePad-2.0.0.dmg`. It is unsigned — if macOS blocks it, run `xattr -cr "/Applications/OncePad.app"`.
- **Linux**: Download `OncePad-2.0.0.AppImage`, make it executable on first use (`chmod +x OncePad-2.0.0.AppImage`), then run it. On Wayland, global shortcuts depend on the system portal granting permission. Some file types cannot be associated on Linux (no matching registered MIME type) — those groups are marked in Settings. After enabling any file association group for the first time in Settings, common types such as `.md` / `.txt` / `.json` are set to open with OncePad by default (revert via "Clear file associations" in Settings).

### From source

```bash
git clone https://github.com/MagicalYuYu/OncePad.git
cd OncePad
npm install
npm run dev
```

## How it works

1. Press `Alt+Q` (default) to summon the editor from any application
2. Type your text — it auto-saves as a draft
3. Press the shortcut again — the window disappears and your text is copied to clipboard
4. Paste wherever you need it

That's it. No save dialog, no file management, no friction.

## Development

```bash
# Install dependencies
npm install

# Start development server
npm run dev

# Build for production
npm run build

# Package for current platform
npm run dist

# Package for Windows only
npm run build:win
```

## Tech Stack

- **Electron** — Cross-platform desktop framework
- **React** — UI library
- **TypeScript** — Type-safe JavaScript
- **Vite** — Build tool and dev server
- **i18next** — Internationalization framework (11 languages)
- **markdown-it** — Markdown parser

## Acknowledgements

OncePad is a derivative work inspired by One-Time Editor, deeply refactored and significantly extended with 12 independent feature modules. Distributed under the GNU General Public License v3.0.

---

<div align="center">

## Built with AOS

This project was collaboratively developed using **[AOS — Agent Operating System](https://github.com/MagicalYuYu/agent-operating-system)**.

AOS is an operating system for AI agents — providing a kernel, file system, desktop, and persistent memory so that AI assistants can work with structure, traceability, and continuity across sessions. OncePad was built under the AOS framework, with AI handling code generation and iterative implementation while the author directed core design decisions and code review.

[Learn more about AOS](https://github.com/MagicalYuYu/agent-operating-system)

</div>

## License

[GPL-3.0](LICENSE)
