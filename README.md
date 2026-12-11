# Gruvbox Studio & Workbench for Herdr

Two **Gruvbox Dark Hard** layouts for the [Herdr](https://gpui-kit.com) desktop app, plus the mods that power them:

- a **Review Cockpit** sidebar (`Spaces` / `Agents` / `Needs Review`),
- a VS Code-style **Source Control panel and side-by-side diff editor** (syntax highlighting, word diffs, per-hunk staging, Commit & Push),
- a configurable **coding + pre-commit AI review workflow** (Claude Code by default; OpenCode presets or any custom CLI).

![Gruvbox Studio](preview-studio.png)

For a feature-by-feature tour of each layout and mod, see [RECIPE.md](RECIPE.md).

## Requirements

- macOS with the Herdr app installed (`herdr-app` on your `PATH`).
- `git` on your `PATH`.
- [Claude Code](https://claude.com/claude-code) (`claude`) on your `PATH` for the default agent buttons. `opencode` is only needed if you pick an OpenCode preset.
- Fonts used by the layouts: **JetBrains Mono** (terminal) and **Geist** (UI). Herdr falls back to defaults if they're missing.

## Install

Herdr reads everything from `~/.config/herdr-app` (or `$HERDR_APP_HOME`). Copy the three folders in:

```sh
git clone https://github.com/jjenksy/herdr-app.git
cd herdr-app

HERDR_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
cp -R themes layouts mods "$HERDR_HOME/"
```

Check that every mod loads:

```sh
for m in mods/*/; do herdr-app check "$HERDR_HOME/mods/$(basename "$m")"; done
```

Switch to a layout:

```sh
herdr-app do layout.switch --name gruvbox-studio   # or gruvbox-hard
```

Herdr applies changes live, so the window updates within a second. Check for problems with `herdr-app status`.

### Updating

Because this repo is public, you can clone and pull over HTTPS on any machine with no GitHub login or SSH key required. Pull, copy the updated files in, and verify the mods load (Herdr hot-reloads them within a second):

```sh
HERDR_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
git pull && cp -R themes layouts mods "$HERDR_HOME/"
for m in mods/*/; do herdr-app check "$HERDR_HOME/mods/$(basename "$m")"; done
herdr-app status
```

`cp -R` overwrites existing files in place, so if a mod or layout is ever removed or renamed in the repo, delete the old copy from `$HERDR_HOME` manually.

If an existing clone uses an SSH `origin` URL on a machine without your GitHub SSH key, switch it to HTTPS once:

```sh
git remote set-url origin https://github.com/jjenksy/herdr-app.git
```

### Uninstalling

Switch back to the default layout (`herdr-app do layout.switch --name main`), then delete `layouts/gruvbox-*`, `themes/gruvbox-dark-hard.json` and `mods/gruvbox-*` from your Herdr folder.

If a layout ever leaves the window unusable, press **`ctrl-alt-shift-escape`**. Herdr sets the shown layout and `keys.json` aside and goes back to `main`.

## Usage

### Choosing a layout

| Layout | File | Best for |
|---|---|---|
| **Gruvbox Studio** | `layouts/gruvbox-studio.json` | VS Code feel: diff editor and terminal on the left, Cockpit / Source Control / Files stacked on the right with an activity bar. |
| **Gruvbox Workbench** | `layouts/gruvbox-hard.json` | Terminal first: tabs and terminal with a toggleable Git / Files panel on the left, Cockpit on the right (folds to a rail), and a full-screen diff overlay (`⤢`). |

Click **`Studio ⇄ Workbench`** in the bottom status bar to switch between them at any time.

### Day-to-day flow

1. **Open a project.** Use **`+ Open Folder`** in the title bar (Studio) or Herdr's new-space menu. Each folder becomes a space.
2. **Start a coding agent.** Click **`✦ + claude`** in the title bar. It opens a terminal running the configured coding agent in the current space.
3. **Watch for changes.** The **Needs Review** section of the Cockpit lists every Git space with uncommitted edits, staged files or unpushed commits, local and remote. The status bar shows the total count.
4. **Review the diff.** Click a file in **Source Control** (or **Review** in the Cockpit) to open it in the side-by-side diff editor. Click a fold to show unchanged lines, and use the hunk buttons to stage, unstage or revert. Toggle split/unified with the editor's view button. In Workbench, `⤢` opens the full-screen diff.
5. **Run an AI review (optional).** Click **`AI Review`** in Source Control or the Cockpit. It launches the review agent with the review prompt as its first message, in a new tab or a split (your choice in the workflow settings).
6. **Commit.** Type a message in Source Control, or click **✦** at the right of the message box to have the review agent write one, and use **Commit**, **& Push** or **Amend**. The panel toolbar has Fetch plus pull (`↓N`) and push (`↑N` / `Publish`) buttons, and the same push buttons appear in the Cockpit so you can push without opening the panel.

### Configuring the agents

Open the workflow dialog by clicking **`✦ Code: claude · Rev: claude`** in the status bar, or from the command palette (`⌘⇧P`) → **Configure Coding & Review Agents**.

| Setting | Options |
|---|---|
| Coding agent | Claude Code, OpenCode · Claude Opus, OpenCode · Claude Sonnet, OpenCode (default model), Custom CLI |
| Review agent | Same list |
| Swap ⇄ | Swaps the coding and review agents |
| Review placement | New tab, split right, or split down |
| Review prompt | Editable text sent to the review agent |
| Commit message prompt | Instructions for the ✦ commit-message button (Reset default restores the built-in one) |

The ✦ commit-message button also uses the review agent. It runs it once without a terminal (`claude -p`, or `opencode run` for OpenCode presets) on the staged diff, or on all changes when nothing is staged, and fills in a subject line plus a short body, which you can edit before committing. The message box grows to fit, and **⌘Enter** commits. Change its instructions with **Commit Message Prompt** in the workflow dialog.

With **Custom CLI** you type any command line, for example `claude --model opus`. Claude Code receives the review prompt as its first message, and OpenCode gets it through `--prompt`. The settings are saved in Herdr's shared state, so every Gruvbox mod picks them up right away.

### Command palette entries

| Entry | What it does |
|---|---|
| **Open Full Git Diff Workbench** | Opens the Source Control and diff editor as an overlay |
| **Configure Coding & Review Agents** | Opens the workflow dialog |

### Layout options

Herdr's layout settings let you change these per layout without editing JSON:

| Layout | Option | Values |
|---|---|---|
| Studio | Default diff mode | Side-by-side / Unified |
| Studio | Bottom status bar | On / Off |
| Workbench | Pane gaps | Off / 4 / 8 / 12 |
| Workbench | Full diff default | Side-by-side / Unified |
| Workbench | Bottom status bar | On / Off |
| Workbench | Sidebar button | Fold to rail / Hide |
| Workbench | Space marks | Color / Letter |

## Repository layout

```
themes/gruvbox-dark-hard.json   Gruvbox Dark Hard palette and 16-color ANSI scheme
layouts/gruvbox-studio.json     Gruvbox Studio layout (+ .svg preview)
layouts/gruvbox-hard.json       Gruvbox Workbench layout (+ .svg preview)
mods/gruvbox-git/               Source Control panel and diff editor (main, diff, syntax, git helpers)
mods/gruvbox-review/            Needs Review queue across all spaces
mods/gruvbox-workflow/          Coding / AI review agent settings dialog
mods/gruvbox-studio/            Studio title bar, panel header and activity bar
mods/gruvbox-tabs/              Workbench tab bar and sidebar
mods/gruvbox-pane/              Pane header
mods/gruvbox-status/            Bottom status bar
RECIPE.md                       Detailed feature tour
AGENTS.md / CLAUDE.md           Notes for coding agents working on this repo
```

## Developing

Mods are JavaScript for gpui-kit (native GPUI elements, no DOM or HTML). Herdr's own reference for layouts, mods, commands and the `herdr` module is `~/.config/herdr-app/AGENTS.md`. The type files `gpui-kit.d.ts` and `herdr.d.ts` there describe the API.

The quickest loop is to edit here, copy into the Herdr folder, and check:

```sh
cp -R mods/gruvbox-git "$HERDR_HOME/mods/" \
  && herdr-app check "$HERDR_HOME/mods/gruvbox-git" \
  && herdr-app status
herdr-app shot herdr-shot.png   # screenshot of the window, for checking visuals
```

See [AGENTS.md](AGENTS.md) for conventions, shared-state keys and the rules for changing the mods.

## Troubleshooting

- **A button does nothing / the agent tab closes immediately.** Make sure `claude` (or `opencode`) is on the `PATH` that Herdr sees. Run `herdr-app status` for errors.
- **A layout or mod change didn't apply.** Herdr keeps the last good version when a file is invalid. Look for `layout.error` in the Herdr folder, and run `herdr-app check` on the mod.
- **Fonts look wrong.** Install JetBrains Mono and Geist, or change `font` / `ui_font` in the layout JSON.
- The preview screenshots predate the switch to Claude Code and still show `agy`.
