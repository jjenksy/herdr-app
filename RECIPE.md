# Gruvbox Studio & Gruvbox Workbench for Herdr

Two cohesive **Gruvbox Dark Hard** (`#1d2021` / `#17191a`) macOS layouts for Herdr with a right-side **Review Cockpit** (`Spaces` / `Agents` / `Needs Review`), a native **VS Code-style Syntax-Highlighted Side-by-Side Diff Editor** (with word diffs, expandable unchanged context folds, per-hunk staging, Recent Commits, and Commit & Push), and a configurable **Coding + Pre-Commit AI Code Review** workflow (swapping freely between **Claude Code** and **OpenCode · Copilot Claude Opus / Sonnet**). Claude Code (`claude`) is the default for both coding and AI review.

![Gruvbox Studio](preview-studio.png)

![Agent Workflow](preview-workflow.png)

## Layouts included

1. **Gruvbox Studio (`layouts/gruvbox-studio.json`)** — VS Code-inspired layout with all panels on the **right** and the main workspace on the **left**:
   - **Left Main Column**: Syntax-highlighted **Multi-Tab Side-by-Side Diff Editor** (auto-hides to give 100% full-height terminal when nothing is open to review) over a collapsible **VS Code Terminal Panel** (`+`, split right/down, maximize `^`, hide `×`).
   - **Right Sidebar Stack (`310px`, resizable)** + **Far-Right Activity Bar (`46px`)**:
     - **Review Cockpit** (`Spaces` / `Agents` / `Needs Review`)
     - **Source Control** (`Commit`, `& Push`, `Amend`, `AI Review`, `Staged`, `Changes`, `Recent Commits`)
     - **File Explorer** (`files`)
   - **Title Bar (`40px`)**: Project/Space tabs with branch & agent status, `+ Open Folder`, one-click **`✦ + claude`** (active coding agent launcher), `Diff`, `Terminal`, and `Commands ⌘⇧P`.
   - **Bottom Status Bar (`24px`)**: Live Git branch, sync arrows, cross-space `Needs review` count, agent telemetry, active folder, clickable **`✦ Code: claude · Rev: claude`** workflow switcher, and one-click **`Studio ⇄ Workbench`** toggle.
2. **Gruvbox Workbench (`layouts/gruvbox-hard.json`)** — Terminal-first layout with tabs + terminal + toggleable Git Review / Files panel on the **left**, and the 3-section **Review Cockpit** sidebar on the **right** (folds to a compact rail), plus a 95% × 91% expandable **Full-Screen Side-by-Side Diff Workbench** (`⤢`).

## Built from

- `themes/gruvbox-dark-hard.json` — Official Morhetz Gruvbox Dark Hard palette & 16-color ANSI scheme.
- `layouts/gruvbox-studio.json` (+ `.svg`) & `layouts/gruvbox-hard.json` (+ `.svg`).
- `mods/gruvbox-git/` — VS Code-style Source Control & Diff Editor (`main.js`, `diff.js`, `syntax.js`, `git.js`, 16 icons): `-U99999` full-context diffs with clickable `on_item_click` context folds, Gruvbox syntax highlighting composited with word-level diffs, per-hunk Stage/Unstage/Revert, Recent Commits diff inspection, ✦ AI commit-message generation (runs the review agent headless on the staged diff), Commit / Commit & Push / Amend / Pull / Push / Fetch, and one-click AI Review launch.
- `mods/gruvbox-review/` — Cross-space **Needs Review** queue scanning all active Git spaces (local & remote) for uncommitted edits, staged files, and unpushed commits (`Review`, `⤢`, `AI Review`, `Commit & Push →`, and direct `Push ↑N` / `Publish`).
- `mods/gruvbox-workflow/` — Configurable Coding & Pre-Commit AI Review modal (`Claude Code`, `OpenCode · Claude Opus`, `OpenCode · Claude Sonnet`, `OpenCode`, `Custom CLI`, `Swap ⇄`, placement choice, and editable review and commit-message prompts). AI Review passes the review prompt to `claude` as its first message (to OpenCode via `--prompt`).
- `mods/gruvbox-studio/`, `mods/gruvbox-tabs/`, `mods/gruvbox-pane/`, `mods/gruvbox-status/` — Custom Gruvbox Dark Hard macOS chrome.

## Install

Full install, usage and troubleshooting steps are in [README.md](README.md). In short: copy `themes/`, `layouts/`, and `mods/` into `~/.config/herdr-app/`, verify with `herdr-app check ~/.config/herdr-app/mods/<name>`, and switch via `herdr-app do layout.switch --name gruvbox-studio` (or `gruvbox-hard`). The agent buttons expect `claude` on your PATH (or `opencode` if you pick an OpenCode preset in the workflow dialog). The preview screenshots predate the switch to Claude Code and still show `agy`.
