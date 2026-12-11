// VS Code-style Git Review, Syntax-Highlighted Side-by-Side / Inline Diff,
// Expandable Context Folds, Per-Hunk Staging, Recent Commit History, Multi-Tab Editor, Commit & Push.
// Modes via props():
//   - default ("panel"): Docked side panel (Source Control + draggable splitter + Diff Preview)
//   - expanded / overlay ("overlay"): 95% x 91% Full-Screen Diff Workbench dialog
//   - mode: "scm": Dedicated VS Code Source Control sidebar (publishes selection to shared "gruvbox.editorOpen")
//   - mode: "editor": Dedicated Full VS Code Multi-Tab Diff Editor (consumes "gruvbox.editorOpen")

import { View, div, svg } from "gpui-kit";
import {
  v_flex,
  h_flex,
  InputState,
  TextareaState,
  Textarea,
  Input,
  Scrollbar,
  v_virtual_list,
  VirtualListScrollHandle,
} from "gpui-base";
import {
  spaces,
  panes,
  focused,
  watchFolder,
  theme,
  settings,
  layoutOptions,
  window,
  props,
  checking,
  openOverlay,
  closeOverlay,
  notify,
  shared,
  setShared,
  nextCommand,
  run,
} from "herdr";
import { buildHunkPatch, buildMessageDiff, buildViewRows } from "./diff.js";
import { syntaxColor } from "./syntax.js";
import {
  loadRepoState,
  loadFileDiff,
  loadCommitFiles,
  loadCommitFileDiff,
  stageFile,
  unstageFile,
  discardFile,
  stageAll,
  unstageAll,
  applyHunkPatch,
  commitRepo,
  pushRepo,
  pullRepo,
  fetchRepo,
  loadCommitContext,
  runAgentOnce,
} from "./git.js";

function activeLocation() {
  const space = spaces().find((s) => s.active);
  const f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const on =
    f?.pane === null
      ? f.terminal?.includes("/")
        ? f.terminal.split("/")[0]
        : null
      : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder || null, on };
}

const locationKey = () => JSON.stringify(activeLocation());
const rowHeight = (size) => Math.max(20, Math.ceil(size * 1.62));
const charWidth = (size) => size * 0.62;
const icon = (name, size = 14) => svg(`mods/gruvbox-git/icons/${name}.svg`).size(size).flex_none();
const tabKey = (path, scope, commitHash = null) => (commitHash ? `commit:${commitHash}:${path}` : `${scope}:${path}`);
const withAlpha = (hex, aa) => (typeof hex === "string" && hex.startsWith("#") ? hex.slice(0, 7) + aa : hex);

const DEFAULT_REVIEW_PROMPT =
  "Review all uncommitted and staged git changes in this repository before I commit and push. Focus on bugs, edge cases, regressions, security/error handling, and missing tests. Summarize actionable findings concisely by severity.";

const WF_PRESETS = {
  claude: { label: "Claude Code", short: "claude", argv: ["claude"], flag: null },
  "opencode-opus": { label: "OpenCode · Claude Opus", short: "Opus", argv: ["opencode", "-m", "github-copilot/claude-opus-5.5"], flag: "--prompt" },
  "opencode-sonnet": { label: "OpenCode · Claude Sonnet", short: "Sonnet", argv: ["opencode", "-m", "github-copilot/claude-sonnet-5.5"], flag: "--prompt" },
  "opencode-default": { label: "OpenCode", short: "OpenCode", argv: ["opencode"], flag: "--prompt" },
  custom: { label: "Custom CLI", short: "Custom", argv: [], flag: null },
};

// Fallback; the dialog's editable copy is commitPrompt in shared("gruvbox.workflow").
const COMMIT_MESSAGE_PROMPT =
  "Write a git commit message for the changes below. Reply with only the message, no quotes, code fences or explanation. First line: a subject in imperative mood, at most 72 characters, no trailing period. Then a blank line and a short body that explains what changed and why, wrapped at 72 characters (use \"-\" bullets for several changes). Leave out the body only for trivial changes. If the recent commits follow a convention (such as Conventional Commits), match it.";
const LEGACY_COMMIT_PROMPT =
  "Write a git commit message for the changes below. Reply with only the commit subject line: imperative mood, at most 72 characters, no trailing period, no quotes, no code fences, no explanation. If the recent commits follow a convention (such as Conventional Commits), match it.";

// The review agent, run once without a UI: `claude -p`, `opencode run`, or a
// custom command with the prompt as its last argument.
function commitAgentArgv(prompt) {
  const { wf, preset } = getReviewConfig();
  let argv = wf.reviewAgent === "custom" ? splitCmd(wf.customReviewCmd) : [...preset.argv];
  if (!argv.length) argv = ["claude"];
  const name = argv[0].split("/").pop();
  if (name === "claude") return [argv[0], "-p", ...argv.slice(1), prompt];
  if (name === "opencode") return [argv[0], "run", ...argv.slice(1), prompt];
  return [...argv, prompt];
}

function buildCommitPrompt(ctx) {
  const custom = shared("gruvbox.workflow")?.commitPrompt;
  const usable = typeof custom === "string" && custom.trim() && custom !== LEGACY_COMMIT_PROMPT;
  const parts = [usable ? custom.trim() : COMMIT_MESSAGE_PROMPT, ""];
  if (ctx.recent.length) parts.push("Recent commit subjects:", ...ctx.recent.map((r) => `- ${r}`), "");
  if (ctx.stat) parts.push("Summary:", ctx.stat, "");
  if (ctx.untracked.length) parts.push("New untracked files (will be added):", ...ctx.untracked.map((f) => `- ${f}`), "");
  if (ctx.diff.trim()) parts.push(ctx.truncated ? "Diff (truncated):" : "Diff:", ctx.diff);
  return parts.join("\n");
}

// The agent's answer as "subject\n\nbody": drops CLI notices before it and
// code fences, strips quotes and a "Subject:" label from the subject, and
// keeps exactly one blank line between subject and body.
function cleanCommitMessage(out) {
  const lines = String(out ?? "")
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .filter((l) => !l.trim().startsWith("```"));
  while (lines.length && (!lines[0].trim() || /^(⚠|warning:|note:)/i.test(lines[0].trim()))) lines.shift();
  if (!lines.length) return "";
  const subject = lines
    .shift()
    .trim()
    .replace(/^(commit message|subject)\s*:\s*/i, "")
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim();
  const body = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim().replace(/^body\s*:\s*/i, "");
  return body ? `${subject}\n\n${body}` : subject;
}

function splitCmd(cmd) {
  const out = [];
  let cur = "";
  let q = null;
  for (let i = 0; i < (cmd ?? "").length; i++) {
    const ch = cmd[i];
    if (q) { if (ch === q) q = null; else cur += ch; }
    else if (ch === '"' || ch === "'") q = ch;
    else if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = ""; } }
    else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function getReviewConfig() {
  const s = shared("gruvbox.workflow");
  const wf = {
    reviewAgent: "claude",
    reviewPlacement: "tab",
    reviewPrompt: DEFAULT_REVIEW_PROMPT,
    customReviewCmd: "claude",
    ...(s && typeof s === "object" ? s : {}),
  };
  const preset = WF_PRESETS[wf.reviewAgent] ?? WF_PRESETS.claude;
  return { wf, preset };
}

function statusStyle(status, t) {
  switch (status) {
    case "A":
    case "?":
      return { color: t.ansi10 ?? t.done, label: status === "?" ? "U" : "A", title: status === "?" ? "Untracked" : "Added" };
    case "D":
      return { color: t.ansi9 ?? t.ansi1, label: "D", title: "Deleted" };
    case "R":
    case "C":
      return { color: t.ansi14 ?? t.ansi6, label: status, title: status === "R" ? "Renamed" : "Copied" };
    case "U":
      return { color: t.blocked, label: "!", title: "Merge conflict" };
    default:
      return { color: t.accent, label: "M", title: "Modified" };
  }
}

export default class GruvboxGit extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.viewMode = p.mode === "scm" ? "scm" : p.mode === "editor" ? "editor" : p.expanded || p.overlay ? "overlay" : "panel";
    this.isOverlay = this.viewMode === "overlay";
    this.isScmOnly = this.viewMode === "scm";
    this.isEditorOnly = this.viewMode === "editor";
    this.hasTabs = this.isOverlay || this.isEditorOnly;

    this.handle = cx.focus_handle();
    this.diffScroll = VirtualListScrollHandle.new();

    this.message = "";
    this.filterText = "";
    this.amend = false;
    this.generating = false;
    this.typingCommit = false;
    this.typingFilter = false;

    if (!this.isEditorOnly) {
      this.commitInput = TextareaState.new({ placeholder: "Message (⌘Enter to commit)" });
      this.commitInput.set_auto_grow(1, 10);
      this.commitInput.on("change", (_e, cx) => {
        const had = Boolean(this.message.trim());
        this.message = this.commitInput.value();
        if (had !== Boolean(this.message.trim())) cx.notify();
      });
      this.commitInput.on("submit", (e, cx) => {
        if (e?.secondary) this.handleCommit(cx, false);
      });
      this.commitInput.on("focus", (_e, cx) => {
        this.typingCommit = true;
        cx.notify();
      });
      this.commitInput.on("blur", (_e, cx) => {
        this.typingCommit = false;
        cx.notify();
      });

      this.filterInput = InputState.new({ placeholder: "Filter changed files…" });
      this.filterInput.on("change", (_e, cx) => {
        this.filterText = this.filterInput.value();
        cx.notify();
      });
      this.filterInput.on("focus", (_e, cx) => {
        this.typingFilter = true;
        cx.notify();
      });
      this.filterInput.on("blur", (_e, cx) => {
        this.typingFilter = false;
        cx.notify();
      });
    }

    this.stagedOpen = true;
    this.unstagedOpen = true;
    this.commitsOpen = false;
    this.expandedCommit = null; // commit hash currently expanded
    this.commitFiles = new Map(); // hash -> file[]

    const pref = layoutOptions()?.diff_view;
    this.diffMode = this.isOverlay || this.isEditorOnly ? (pref === "unified" ? "unified" : "split") : "unified";
    this.collapseUnchanged = true;
    this.expandedFolds = new Map();
    this.viewCache = null;

    const savedH = Number(localStorage.getItem("gruvbox.git.listHeight"));
    this.listHeight = Number.isFinite(savedH) && savedH >= 80 && savedH <= 520 ? savedH : 200;
    this.dragSplit = null;

    this.openTabs = [];
    this.lastEditorOpenAt = 0;
    this.lastGitTick = 0;

    this.repo = null;
    this.error = null;
    this.banner = null;
    this.busyLabel = null;
    this.loading = false;
    this.diffLoading = false;

    this.selectedFile = p.initialPath
      ? { path: p.initialPath, scope: p.initialScope ?? "unstaged", status: "M", add: 0, del: 0 }
      : null;
    this.diff = buildMessageDiff("Select a file to inspect its diff");
    this.currentHunkCursor = 0;

    this.hoveredRowKey = null;
    this.confirmKey = null;
    this.confirmTimer = null;
    this.context = null;

    if (this.isOverlay) this.handle.focus();

    if (!checking()) {
      cx.spawn(async (cx) => {
        for (;;) {
          const cmd = await nextCommand();
          if (cmd === "focus") {
            this.handle.focus();
            cx.notify();
          }
        }
      });
      this.refresh(cx, true);
      cx.timer.every(1200, (cx) => this.tick(cx));
    }
  }

  close() {
    this.context?.watch?.pending?.cancel();
    this.confirmTimer?.cancel();
    this.commitInput?.release();
    this.filterInput?.release();
  }

  isCurrent(ctx) {
    return this.context === ctx && locationKey() === ctx.key;
  }

  tick(cx) {
    if (checking()) return;
    const active = window()?.active !== false && window()?.visible !== false;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!active || this.loading || this.busyLabel || !this.context) return;
    const now = Date.now();
    if (refocused || (this.context.dirtyAt && now >= this.context.dirtyAt) || now >= this.context.pollAt) {
      this.refresh(cx, false);
    }
  }

  startWatch(root, ctx, cx) {
    if (ctx.on || ctx.watch?.root === root) return;
    ctx.watch?.pending?.cancel();
    const watch = { root };
    ctx.watch = watch;
    cx.spawn(async (cx) => {
      try {
        while (this.context === ctx && ctx.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && ctx.watch === watch && this.isCurrent(ctx)) {
            ctx.dirtyAt = Date.now() + 200;
          }
        }
      } catch {
        if (ctx.watch === watch) ctx.watch = null;
      }
    });
  }

  publishSummary(locKey, repo) {
    if (checking() || this.isEditorOnly) return;
    const info =
      repo && !repo.notRepo
        ? {
            branch: repo.branch,
            upstream: repo.upstream,
            ahead: repo.ahead,
            behind: repo.behind,
            staged: repo.staged.length,
            unstaged: repo.unstaged.length,
            changes: repo.staged.length + repo.unstaged.length,
          }
        : null;
    const prev = shared("gruvbox.gitSummary");
    const next = { key: locKey, info };
    if (JSON.stringify(prev) !== JSON.stringify(next)) {
      setShared("gruvbox.gitSummary", next);
    }
  }

  bumpGitTick() {
    if (!checking()) setShared("gruvbox.gitTick", Date.now());
  }

  invalidateView() {
    this.viewCache = null;
  }

  currentView() {
    const f = this.selectedFile;
    const k = f ? tabKey(f.path, f.scope, f.commitHash) : "";
    const folds = this.expandedFolds.get(k) ?? new Set();
    const sig = `${this.diffMode}|${this.collapseUnchanged}|${[...folds].join(",")}`;
    if (this.viewCache && this.viewCache.doc === this.diff && this.viewCache.sig === sig) {
      return this.viewCache.view;
    }
    const view = buildViewRows(this.diff, {
      mode: this.diffMode,
      collapse: this.collapseUnchanged,
      expandedFolds: folds,
    });
    this.viewCache = { doc: this.diff, sig, view };
    return view;
  }

  ensureTab(file) {
    if (!file || !this.hasTabs) return;
    const k = tabKey(file.path, file.scope, file.commitHash);
    const existing = this.openTabs.find((tb) => tabKey(tb.path, tb.scope, tb.commitHash) === k);
    if (existing) {
      Object.assign(existing, { status: file.status, add: file.add ?? 0, del: file.del ?? 0, untracked: file.untracked });
      return;
    }
    this.openTabs.push({ ...file });
    if (this.openTabs.length > 12) this.openTabs.shift();
  }

  syncStudioEditor(hasContent) {
    if (!this.isEditorOnly || checking()) return;
    if (this.lastStudioHasContent === hasContent) return;
    this.lastStudioHasContent = hasContent;
    if (hasContent) {
      run("layout.show", { id: "editor" });
    } else {
      run("layout.show", { id: "terminal-panel" });
      run("layout.hide", { id: "editor" });
    }
  }

  closeTab(tb, cx) {
    const k = tabKey(tb.path, tb.scope, tb.commitHash);
    const idx = this.openTabs.findIndex((item) => tabKey(item.path, item.scope, item.commitHash) === k);
    if (idx < 0) return;
    this.openTabs.splice(idx, 1);
    const cur = this.selectedFile;
    if (cur && tabKey(cur.path, cur.scope, cur.commitHash) === k) {
      const next = this.openTabs[Math.min(idx, this.openTabs.length - 1)] ?? null;
      if (next) {
        this.selectFile(next, cx);
        return;
      }
      this.selectedFile = null;
      this.diff = buildMessageDiff("Select a file from Source Control to review its diff");
      this.invalidateView();
      this.syncStudioEditor(false);
    }
    cx.notify();
  }

  refresh(cx, force = false) {
    if (checking()) return;
    const { cwd, on } = activeLocation();
    const nextKey = locationKey();
    const visiting = nextKey !== this.context?.key;

    if (visiting) {
      this.context?.watch?.pending?.cancel();
      this.context = { key: nextKey, cwd, on, dirtyAt: 0, pollAt: 0 };
      this.repo = null;
      this.error = null;
      this.banner = null;
      this.loading = false;
      this.openTabs = [];
      this.expandedFolds.clear();
      this.expandedCommit = null;
      this.commitFiles.clear();
      this.lastStudioHasContent = null;
      if (!force) this.selectedFile = null;
      this.diff = buildMessageDiff(cwd ? "Loading repository…" : "No active folder");
      this.invalidateView();
    }

    const ctx = this.context;
    const now = Date.now();
    if (!cwd) {
      ctx.dirtyAt = 0;
      ctx.pollAt = now + 10000;
      this.publishSummary(nextKey, null);
      this.syncStudioEditor(false);
      return;
    }
    if (this.loading) return;
    this.loading = true;
    ctx.dirtyAt = 0;
    ctx.pollAt = now + 8000;

    cx.spawn(async (cx) => {
      try {
        const state = await loadRepoState(cwd, on);
        if (!this.isCurrent(ctx)) return;
        if (state.notRepo) {
          this.repo = null;
          this.error = "Not a Git repository";
          this.selectedFile = null;
          this.openTabs = [];
          this.diff = buildMessageDiff("Open a terminal inside a Git repository to review side-by-side diffs, stage hunks, commit, and push.");
          this.invalidateView();
          this.publishSummary(nextKey, state);
          this.syncStudioEditor(false);
          return;
        }
        this.repo = state;
        this.error = null;
        this.startWatch(state.root, ctx, cx);
        this.publishSummary(nextKey, state);

        if (this.hasTabs && this.openTabs.length) {
          this.openTabs = this.openTabs.filter((tb) => {
            if (tb.scope === "commit") return true;
            const list = tb.scope === "staged" ? state.staged : state.unstaged;
            return list.some((f) => f.path === tb.path);
          });
        }

        if (this.isScmOnly) return;

        const selected = this.resolveSelection(state);
        if (selected) {
          this.selectedFile = selected;
          this.ensureTab(selected);
          this.syncStudioEditor(true);
          await this.fetchDiff(selected, ctx);
        } else {
          this.selectedFile = null;
          this.diff = buildMessageDiff("Working tree clean · no uncommitted changes");
          this.invalidateView();
          this.syncStudioEditor(false);
        }
      } catch (err) {
        if (this.isCurrent(ctx)) this.error = String(err?.message ?? err);
      } finally {
        if (this.context === ctx) {
          this.loading = false;
          ctx.pollAt = Date.now() + 8000;
        }
        cx.notify();
      }
    });
  }

  resolveSelection(state) {
    const cur = this.selectedFile;
    if (cur) {
      if (cur.scope === "commit") return cur;
      const list = cur.scope === "staged" ? state.staged : state.unstaged;
      const exact = list.find((f) => f.path === cur.path);
      if (exact) return exact;
      const otherList = cur.scope === "staged" ? state.unstaged : state.staged;
      const moved = otherList.find((f) => f.path === cur.path);
      if (moved) return moved;
    }
    // In editor-only mode, show watermark until a file is chosen (or auto-select first change if tabs exist)
    if (this.isEditorOnly) return state.unstaged[0] ?? state.staged[0] ?? null;
    return state.unstaged[0] ?? state.staged[0] ?? null;
  }

  async fetchDiff(file, ctx) {
    if (!this.repo || !file) return;
    this.diffLoading = true;
    try {
      const parsed =
        file.scope === "commit" && file.commitHash
          ? await loadCommitFileDiff(this.repo.root, this.repo.on, file.commitHash, file.path)
          : await loadFileDiff(this.repo.root, this.repo.on, file);
      if (!this.isCurrent(ctx)) return;
      const cur = this.selectedFile;
      if (cur && tabKey(cur.path, cur.scope, cur.commitHash) === tabKey(file.path, file.scope, file.commitHash)) {
        this.diff = parsed;
        this.invalidateView();
        this.currentHunkCursor = Math.min(this.currentHunkCursor, Math.max(0, (parsed.hunks?.length ?? 1) - 1));
      }
    } catch (err) {
      if (this.isCurrent(ctx)) {
        this.diff = buildMessageDiff(`Unable to load diff: ${err?.message ?? err}`);
        this.invalidateView();
      }
    } finally {
      if (this.isCurrent(ctx)) this.diffLoading = false;
    }
  }

  selectFile(file, cx) {
    if (!file) return;
    this.selectedFile = file;
    this.banner = null;
    this.currentHunkCursor = 0;

    if (this.isScmOnly) {
      if (!checking() && this.repo) {
        setShared("gruvbox.editorOpen", {
          key: this.context?.key,
          root: this.repo.root,
          on: this.repo.on,
          file,
          at: Date.now(),
        });
        run("layout.show", { id: "editor" });
      }
      cx.notify();
      return;
    }

    this.ensureTab(file);
    const ctx = this.context;
    cx.spawn(async (cx) => {
      await this.fetchDiff(file, ctx);
      cx.notify();
    });
    cx.notify();
  }

  toggleCommit(commit, cx) {
    if (this.expandedCommit === commit.hash) {
      this.expandedCommit = null;
      cx.notify();
      return;
    }
    this.expandedCommit = commit.hash;
    if (!this.commitFiles.has(commit.hash) && this.repo) {
      const { root, on } = this.repo;
      const ctx = this.context;
      cx.spawn(async (cx) => {
        try {
          const files = await loadCommitFiles(root, on, commit.hash);
          if (this.isCurrent(ctx)) this.commitFiles.set(commit.hash, files);
        } catch {
          if (this.isCurrent(ctx)) this.commitFiles.set(commit.hash, []);
        } finally {
          cx.notify();
        }
      });
    }
    cx.notify();
  }

  openExpanded(cx, file = null) {
    const f = file ?? this.selectedFile;
    openOverlay({
      mod: "gruvbox-git",
      kind: "dialog",
      frame: "none",
      width: 0.95,
      height: 0.91,
      props: {
        expanded: true,
        initialPath: f?.path ?? null,
        initialScope: f?.scope ?? null,
      },
    });
  }

  requestConfirm(key, cx) {
    this.confirmTimer?.cancel();
    this.confirmKey = key;
    this.confirmTimer = cx.timer.after(3500, (cx) => {
      if (this.confirmKey === key) {
        this.confirmKey = null;
        cx.notify();
      }
    });
    cx.notify();
  }

  clearConfirm() {
    this.confirmTimer?.cancel();
    this.confirmKey = null;
  }

  runAction(label, fn, cx, { toastTitle = null, toastBody = null } = {}) {
    if (!this.repo || this.busyLabel) return;
    const ctx = this.context;
    this.busyLabel = label;
    this.banner = null;
    this.clearConfirm();
    cx.spawn(async (cx) => {
      try {
        await fn();
        this.bumpGitTick();
        if (toastTitle) notify({ title: toastTitle, body: toastBody ?? undefined, level: "success", timeout: 3200 });
      } catch (err) {
        if (this.isCurrent(ctx)) this.banner = { level: "error", text: String(err?.message ?? err) };
      } finally {
        if (this.context === ctx) {
          this.busyLabel = null;
          this.refresh(cx, true);
        }
        cx.notify();
      }
    });
    cx.notify();
  }

  handleStage(file, cx) {
    const { root, on } = this.repo;
    this.runAction("Staging…", () => stageFile(root, on, file.path), cx);
  }

  handleUnstage(file, cx) {
    const { root, on, hasHead } = this.repo;
    this.runAction("Unstaging…", () => unstageFile(root, on, file.path, hasHead), cx);
  }

  handleDiscard(file, cx) {
    const key = `discard:${file.path}`;
    if (this.confirmKey !== key) {
      this.requestConfirm(key, cx);
      return;
    }
    const { root, on } = this.repo;
    this.runAction("Discarding…", () => discardFile(root, on, file), cx, {
      toastTitle: "Discarded changes",
      toastBody: file.path,
    });
  }

  handleStageAll(cx) {
    const { root, on } = this.repo;
    this.runAction("Staging all…", () => stageAll(root, on), cx);
  }

  handleUnstageAll(cx) {
    const { root, on, hasHead } = this.repo;
    this.runAction("Unstaging all…", () => unstageAll(root, on, hasHead), cx);
  }

  handleHunk(hunkIndex, mode, cx) {
    const hunk = this.diff?.hunks?.[hunkIndex];
    const patch = buildHunkPatch(this.diff?.headers ?? [], hunk);
    if (!patch || !this.repo) return;
    if (mode === "revert") {
      const key = `revert-hunk:${hunkIndex}`;
      if (this.confirmKey !== key) {
        this.requestConfirm(key, cx);
        return;
      }
    }
    const { root, on } = this.repo;
    const label = mode === "stage" ? "Staging hunk…" : mode === "unstage" ? "Unstaging hunk…" : "Reverting hunk…";
    this.runAction(label, () => applyHunkPatch(root, on, patch, mode), cx);
  }

  handleCommit(cx, andPush = false) {
    const msg = this.message.trim();
    if (!msg || !this.repo || this.busyLabel) return;
    const { root, on, branch, upstream, staged, unstaged } = this.repo;
    const hasStaged = staged.length > 0;
    if (!hasStaged && unstaged.length === 0 && !this.amend) return;

    const amend = this.amend;
    const ctx = this.context;
    this.busyLabel = andPush ? "Committing & pushing…" : amend ? "Amending…" : "Committing…";
    this.banner = null;

    cx.spawn(async (cx) => {
      try {
        await commitRepo(root, on, msg, { amend, hasStaged });
        if (this.isCurrent(ctx)) {
          this.message = "";
          this.commitInput?.set_value("");
          this.amend = false;
        }
        if (andPush) {
          await pushRepo(root, on, branch, Boolean(upstream));
          notify({
            title: upstream ? "Committed & pushed" : `Published ${branch}`,
            body: msg,
            level: "success",
            timeout: 3600,
          });
        } else {
          notify({ title: amend ? "Amended commit" : "Committed", body: msg, level: "success", timeout: 3000 });
        }
        this.bumpGitTick();
      } catch (err) {
        if (this.isCurrent(ctx)) this.banner = { level: "error", text: String(err?.message ?? err) };
      } finally {
        if (this.context === ctx) {
          this.busyLabel = null;
          this.refresh(cx, true);
        }
        cx.notify();
      }
    });
    cx.notify();
  }

  handlePush(cx) {
    if (!this.repo) return;
    const { root, on, branch, upstream } = this.repo;
    this.runAction(
      upstream ? "Pushing…" : "Publishing…",
      () => pushRepo(root, on, branch, Boolean(upstream)),
      cx,
      { toastTitle: upstream ? `Pushed ${branch}` : `Published ${branch}`, toastBody: upstream ?? `origin/${branch}` },
    );
  }

  handlePull(cx) {
    if (!this.repo) return;
    const { root, on, branch } = this.repo;
    this.runAction("Pulling…", () => pullRepo(root, on), cx, { toastTitle: `Pulled ${branch}` });
  }

  handleFetch(cx) {
    if (!this.repo) return;
    const { root, on } = this.repo;
    this.runAction("Fetching…", () => fetchRepo(root, on), cx, { toastTitle: "Fetched remotes" });
  }

  handleGenerateMessage(cx) {
    if (!this.repo || this.busyLabel || this.generating) return;
    const { root, on, staged, unstaged, hasHead } = this.repo;
    if (!staged.length && !unstaged.length && !this.amend) return;
    const ctx = this.context;
    const amend = this.amend;
    this.generating = true;
    this.banner = null;
    cx.spawn(async (cx) => {
      try {
        const info = await loadCommitContext(root, on, { hasStaged: staged.length > 0, amend, hasHead });
        const out = await runAgentOnce(root, on, commitAgentArgv(buildCommitPrompt(info)));
        const msg = cleanCommitMessage(out);
        if (!msg) throw new Error("The agent returned an empty message");
        if (this.isCurrent(ctx)) {
          this.message = msg;
          this.commitInput?.set_value(msg);
        }
      } catch (err) {
        if (this.isCurrent(ctx)) this.banner = { level: "error", text: `Commit message: ${String(err?.message ?? err)}` };
      } finally {
        this.generating = false;
        cx.notify();
      }
    });
    cx.notify();
  }

  handleAIReview() {
    if (!this.repo) return;
    const { wf, preset } = getReviewConfig();
    let argv = wf.reviewAgent === "custom" ? splitCmd(wf.customReviewCmd) : [...preset.argv];
    if (!argv.length) argv = ["claude"];
    const prompt = (wf.reviewPrompt ?? DEFAULT_REVIEW_PROMPT).trim();
    if (prompt) {
      if (preset.flag) argv = [...argv, preset.flag, prompt];
      else if (argv[0] === "opencode") argv = [...argv, "--prompt", prompt];
      else if (argv[0] === "agy") argv = [...argv, "-i", prompt];
      else if (argv[0] === "claude") argv = [...argv, prompt];
    }
    const activeSpace = spaces().find((s) => s.active);
    if (this.isOverlay && props()?.overlay) closeOverlay(props().overlay);
    if (shared("layout") === "gruvbox-studio") run("layout.show", { id: "terminal-panel" });
    const place = wf.reviewPlacement ?? "tab";
    if (place === "right" || place === "down") {
      run("pane.split", { direction: place, argv });
    } else {
      run("tab.new", {
        ...(activeSpace ? { space: activeSpace.id } : {}),
        folder: this.repo.root,
        name: `Review · ${preset.short}`,
        argv,
        focus: true,
      });
    }
    notify({
      title: `AI Review (${preset.label})`,
      body: `Reviewing ${activeSpace?.name ?? "changes"} before commit & push`,
      level: "success",
      timeout: 3200,
    });
  }

  jumpHunk(delta, cx) {
    const { hunkRows } = this.currentView();
    if (!hunkRows.length) return;
    const next = (this.currentHunkCursor + delta + hunkRows.length) % hunkRows.length;
    this.currentHunkCursor = next;
    this.diffScroll.scroll_to_item(hunkRows[next]);
    cx.notify();
  }

  flatVisibleFiles() {
    if (!this.repo) return [];
    const q = this.filterText.trim().toLowerCase();
    const match = (f) => !q || f.path.toLowerCase().includes(q);
    return [
      ...(this.stagedOpen ? this.repo.staged.filter(match) : []),
      ...(this.unstagedOpen ? this.repo.unstaged.filter(match) : []),
    ];
  }

  stepFile(delta, cx) {
    const list = this.flatVisibleFiles();
    if (!list.length) return;
    const cur = this.selectedFile;
    const idx = cur ? list.findIndex((f) => f.path === cur.path && f.scope === cur.scope) : -1;
    const next = idx < 0 ? 0 : (idx + delta + list.length) % list.length;
    this.selectFile(list[next], cx);
  }

  onKeyDown(e, cx) {
    if (e.key === "escape") {
      if (this.typingCommit || this.typingFilter) {
        this.typingCommit = false;
        this.typingFilter = false;
        this.handle.focus();
        cx.stop_propagation();
        cx.notify();
        return;
      }
      if (this.isOverlay && props()?.overlay) {
        closeOverlay(props().overlay);
        cx.stop_propagation();
        return;
      }
    }
    if (this.typingCommit || this.typingFilter) return;

    if (e.key === "j" || e.key === "down") {
      this.stepFile(1, cx);
      cx.stop_propagation();
    } else if (e.key === "k" || e.key === "up") {
      this.stepFile(-1, cx);
      cx.stop_propagation();
    } else if (e.key === "]") {
      this.jumpHunk(1, cx);
      cx.stop_propagation();
    } else if (e.key === "[") {
      this.jumpHunk(-1, cx);
      cx.stop_propagation();
    } else if (e.key === "s") {
      this.diffMode = this.diffMode === "split" ? "unified" : "split";
      this.invalidateView();
      cx.stop_propagation();
      cx.notify();
    } else if (e.key === "u") {
      this.collapseUnchanged = !this.collapseUnchanged;
      this.invalidateView();
      cx.stop_propagation();
      cx.notify();
    } else if (e.key === "r") {
      this.refresh(cx, true);
      cx.stop_propagation();
    }
  }

  renderSpans(spans, kind, t) {
    const hiBg = kind === "add" ? (t.ansi10 ?? t.done) + "44" : (t.ansi9 ?? t.ansi1) + "4a";
    const baseInk = kind === "ctx" ? t.muted : t.foreground;
    if (!spans || !spans.length) return div().flex_1().min_w(0).child(" ");
    if (spans.length === 1 && !spans[0].changed) {
      return div().flex_1().min_w(0).truncate().text_color(syntaxColor(spans[0].k, t, baseInk)).child(spans[0].text);
    }
    return h_flex()
      .flex_1()
      .min_w(0)
      .items_center()
      .overflow_hidden()
      .children(
        spans.map((sp) => {
          const fg = syntaxColor(sp.k, t, baseInk);
          return sp.changed
            ? div().flex_none().rounded(2).bg(hiBg).text_color(fg).child(sp.text)
            : div().flex_none().text_color(fg).child(sp.text);
        }),
      );
  }

  renderFoldRow(row, t, height) {
    const range = row.startLine && row.endLine ? `lines ${row.startLine}–${row.endLine}` : "";
    return h_flex()
      .w_full()
      .h(height)
      .flex_none()
      .px(12)
      .gap(8)
      .items_center()
      .bg(t.chrome)
      .border_y(1)
      .border_color(withAlpha(t.border, "66"))
      .text_size(11)
      .text_color(t.dim)
      .child(icon("unfold", 12).text_color(t.ansi14 ?? t.accent))
      .child(div().font_medium().text_color(t.muted).child(`Expand ${row.hiddenCount} unchanged lines`))
      .when(Boolean(range), (el) => el.child(div().text_color(t.dim).child(`(${range})`)));
  }

  renderHunkRow(row, t, height) {
    const selected = row.hunkIndex === this.currentHunkCursor;
    const total = this.diff?.hunks?.length ?? 0;
    return h_flex()
      .w_full()
      .h(height)
      .flex_none()
      .pr(10)
      .gap(10)
      .items_center()
      .bg(selected ? t.raised : t.surface)
      .border_y(1)
      .border_color(selected ? withAlpha(t.accent, "66") : withAlpha(t.border, "aa"))
      .child(div().w(3).h_full().flex_none().bg(selected ? t.accent : "#00000000"))
      .child(div().flex_none().text_size(11).font_medium().text_color(t.ansi14 ?? t.ansi6).child(row.rangeLabel))
      .when(total > 1, (el) =>
        el.child(
          div()
            .px(5)
            .h(16)
            .flex()
            .items_center()
            .rounded(4)
            .bg(selected ? t.accent + "28" : t.chrome)
            .text_size(10)
            .font_semibold()
            .text_color(selected ? t.accent : t.dim)
            .child(`Hunk ${row.hunkIndex + 1}/${total}`),
        ),
      )
      .when(Boolean(row.contextLabel), (el) =>
        el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.accent).child(row.contextLabel)),
      );
  }

  renderUnifiedRow(row, t, size, gutterW) {
    const height = rowHeight(size);
    if (row.kind === "fold") return this.renderFoldRow(row, t, height);
    if (row.kind === "hunk") return this.renderHunkRow(row, t, height);
    if (row.kind === "meta") {
      return h_flex().w_full().h(height).flex_none().px(14).items_center().text_size(12).text_color(t.dim).child(row.text);
    }

    const isAdd = row.kind === "add";
    const isDel = row.kind === "del";
    const rowBg = isAdd ? (t.ansi10 ?? t.done) + "17" : isDel ? (t.ansi9 ?? t.ansi1) + "1c" : null;
    const gutterBg = isAdd ? (t.ansi10 ?? t.done) + "24" : isDel ? (t.ansi9 ?? t.ansi1) + "28" : t.chrome + "60";
    const signColor = isAdd ? t.ansi10 ?? t.done : isDel ? t.ansi9 ?? t.ansi1 : t.dim;
    const sign = isAdd ? "+" : isDel ? "−" : " ";

    return h_flex()
      .w_full()
      .h(height)
      .flex_none()
      .items_center()
      .when(Boolean(rowBg), (el) => el.bg(rowBg))
      .child(
        h_flex()
          .flex_none()
          .h_full()
          .items_center()
          .px(6)
          .gap(6)
          .bg(gutterBg)
          .border_r(1)
          .border_color(withAlpha(t.border, "66"))
          .child(
            div()
              .w(gutterW)
              .text_right()
              .text_size(Math.max(10, size - 2))
              .text_color(isDel ? t.ansi9 ?? t.ansi1 : t.dim)
              .child(row.oldNum != null ? String(row.oldNum) : ""),
          )
          .child(
            div()
              .w(gutterW)
              .text_right()
              .text_size(Math.max(10, size - 2))
              .text_color(isAdd ? t.ansi10 ?? t.done : t.dim)
              .child(row.newNum != null ? String(row.newNum) : ""),
          ),
      )
      .child(div().w(18).flex_none().text_center().font_semibold().text_color(signColor).child(sign))
      .child(this.renderSpans(row.spans, row.kind, t));
  }

  renderSplitCell(cell, t, size, gutterW) {
    if (!cell || cell.kind === "empty") {
      return h_flex()
        .flex_1()
        .min_w(0)
        .h_full()
        .bg(t.chrome + "b8")
        .child(div().w(gutterW + 14).flex_none().h_full().bg(t.chrome).border_r(1).border_color(withAlpha(t.border, "44")));
    }

    const isAdd = cell.kind === "add";
    const isDel = cell.kind === "del";
    const bg = isAdd ? (t.ansi10 ?? t.done) + "17" : isDel ? (t.ansi9 ?? t.ansi1) + "1c" : null;
    const gutterBg = isAdd ? (t.ansi10 ?? t.done) + "24" : isDel ? (t.ansi9 ?? t.ansi1) + "28" : t.chrome + "60";
    const signColor = isAdd ? t.ansi10 ?? t.done : isDel ? t.ansi9 ?? t.ansi1 : t.dim;
    const sign = isAdd ? "+" : isDel ? "−" : " ";

    return h_flex()
      .flex_1()
      .min_w(0)
      .h_full()
      .items_center()
      .overflow_hidden()
      .when(Boolean(bg), (el) => el.bg(bg))
      .child(
        div()
          .w(gutterW + 14)
          .flex_none()
          .h_full()
          .flex()
          .items_center()
          .justify_end()
          .pr(7)
          .bg(gutterBg)
          .border_r(1)
          .border_color(withAlpha(t.border, "66"))
          .text_size(Math.max(10, size - 2))
          .text_color(isAdd ? t.ansi10 ?? t.done : isDel ? t.ansi9 ?? t.ansi1 : t.dim)
          .child(cell.num != null ? String(cell.num) : ""),
      )
      .child(div().w(16).flex_none().text_center().font_semibold().text_color(signColor).child(sign))
      .child(this.renderSpans(cell.spans, cell.kind, t));
  }

  renderSplitRow(row, t, size, gutterW) {
    const height = rowHeight(size);
    if (row.kind === "fold") return this.renderFoldRow(row, t, height);
    if (row.kind === "hunk") return this.renderHunkRow(row, t, height);
    if (row.kind === "meta") {
      return h_flex().w_full().h(height).flex_none().px(14).items_center().text_size(12).text_color(t.dim).child(row.text);
    }
    return h_flex()
      .w_full()
      .h(height)
      .flex_none()
      .items_center()
      .child(this.renderSplitCell(row.left, t, size, gutterW))
      .child(div().w(1).h_full().flex_none().bg(t.border))
      .child(this.renderSplitCell(row.right, t, size, gutterW));
  }

  renderFileRow(file, t, cx, indent = 8) {
    const rowKey = tabKey(file.path, file.scope, file.commitHash);
    const cur = this.selectedFile;
    const active = Boolean(cur && tabKey(cur.path, cur.scope, cur.commitHash) === rowKey);
    const hovered = this.hoveredRowKey === rowKey;
    const st = statusStyle(file.status, t);
    const parts = file.path.split("/");
    const name = parts.pop();
    const dir = parts.length ? parts.join("/") + "/" : "";
    const discardConfirm = this.confirmKey === `discard:${file.path}`;
    const isCommitFile = file.scope === "commit";

    const miniBtn = (id, iconName, tip, color, onClick) =>
      div()
        .id(id)
        .size(20)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(4)
        .text_color(color)
        .cursor_pointer()
        .hover((s) => s.bg(t.raised).text_color(t.foreground))
        .tooltip(tip)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => {
          cx.stop_propagation();
          onClick(cx);
        })
        .child(icon(iconName, 12));

    return h_flex()
      .id(`gv-file-${rowKey}`)
      .h(27)
      .flex_none()
      .pl(indent)
      .pr(8)
      .gap(6)
      .items_center()
      .rounded(6)
      .cursor_pointer()
      .when(active, (el) => el.bg(t.selected))
      .when(!active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_hover((over, cx) => {
        if (over) this.hoveredRowKey = rowKey;
        else if (this.hoveredRowKey === rowKey) this.hoveredRowKey = null;
        cx.notify();
      })
      .on_click((e, cx) => {
        if (e.click_count === 2 && this.viewMode === "panel") {
          this.selectFile(file, cx);
          this.openExpanded(cx, file);
        } else {
          this.selectFile(file, cx);
        }
      })
      .child(
        div()
          .w(14)
          .flex_none()
          .text_center()
          .text_size(10.5)
          .font_bold()
          .text_color(st.color)
          .tooltip(st.title)
          .child(st.label),
      )
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(5)
          .items_baseline()
          .child(div().flex_initial().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(name))
          .when(Boolean(dir), (el) =>
            el.child(div().flex_shrink(1).min_w(0).truncate().text_size(11).text_color(t.dim).child(dir)),
          ),
      )
      .when(!isCommitFile && discardConfirm, (el) =>
        el.child(
          div()
            .id(`confirm-discard-${rowKey}`)
            .px(6)
            .h(19)
            .flex()
            .items_center()
            .rounded(4)
            .bg(t.ansi9 ?? t.ansi1)
            .text_size(10)
            .font_semibold()
            .text_color(t.background)
            .cursor_pointer()
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              cx.stop_propagation();
              this.handleDiscard(file, cx);
            })
            .child("Discard?"),
        ),
      )
      .when(!isCommitFile && !discardConfirm && (hovered || active), (el) =>
        el.child(
          h_flex()
            .gap(2)
            .flex_none()
            .items_center()
            .when(file.scope === "unstaged", (h) =>
              h
                .child(miniBtn(`disc-${rowKey}`, "discard", file.untracked ? "Delete untracked file" : "Discard changes", t.dim, (cx) => this.handleDiscard(file, cx)))
                .child(miniBtn(`stg-${rowKey}`, "plus", "Stage file", t.ansi10 ?? t.done, (cx) => this.handleStage(file, cx))),
            )
            .when(file.scope === "staged", (h) =>
              h.child(miniBtn(`unstg-${rowKey}`, "minus", "Unstage file", t.blocked, (cx) => this.handleUnstage(file, cx))),
            ),
        ),
      )
      .when(!isCommitFile && !discardConfirm && !hovered && !active, (el) =>
        el.child(
          h_flex()
            .gap(5)
            .flex_none()
            .text_size(10.5)
            .when(file.add > 0, (h) => h.child(div().text_color(t.ansi10 ?? t.done).child(`+${file.add}`)))
            .when(file.del > 0, (h) => h.child(div().text_color(t.ansi9 ?? t.ansi1).child(`−${file.del}`))),
        ),
      );
  }

  renderSectionHeader(id, title, count, open, onToggle, actionIcon, actionTip, actionColor, onAction, t) {
    return h_flex()
      .id(id)
      .h(26)
      .flex_none()
      .px(8)
      .gap(6)
      .items_center()
      .rounded(5)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(onToggle)
      .child(icon(open ? "chevron-down" : "chevron-right", 12).text_color(t.dim))
      .child(div().text_size(10.5).font_semibold().text_color(t.muted).child(title))
      .child(
        div()
          .px(5)
          .h(16)
          .flex()
          .items_center()
          .rounded(8)
          .bg(t.raised)
          .text_size(10)
          .font_medium()
          .text_color(t.muted)
          .child(String(count)),
      )
      .child(div().flex_1())
      .when(count > 0 && Boolean(actionIcon), (el) =>
        el.child(
          div()
            .id(`${id}-act`)
            .size(20)
            .flex()
            .items_center()
            .justify_center()
            .rounded(4)
            .text_color(actionColor)
            .hover((s) => s.bg(t.raised))
            .tooltip(actionTip)
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              cx.stop_propagation();
              onAction(cx);
            })
            .child(icon(actionIcon, 12.5)),
        ),
      );
  }

  renderCommitBox(t, cx) {
    const repo = this.repo;
    const stagedCount = repo?.staged?.length ?? 0;
    const unstagedCount = repo?.unstaged?.length ?? 0;
    const hasAnything = stagedCount > 0 || unstagedCount > 0 || this.amend;
    const canCommit = Boolean(this.message.trim() && repo && !this.busyLabel && hasAnything);
    const commitLabel = this.busyLabel
      ? this.busyLabel
      : this.amend
        ? "Amend"
        : stagedCount > 0
          ? `Commit (${stagedCount})`
          : "Commit All";

    return v_flex()
      .flex_none()
      .p(10)
      .gap(7)
      .border_b(1)
      .border_color(t.border)
      .bg(t.chrome + "88")
      .child(
        div()
          .id("gv-commit-box")
          .min_h(32)
          .px(9)
          .py(4)
          .flex()
          .items_start()
          .rounded(7)
          .bg(t.background)
          .border_1()
          .border_color(this.typingCommit ? t.accent : t.input)
          .cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(div().flex_1().min_w(0).pt(1).child(Textarea.new(this.commitInput).w_full().text_size(12).text_color(t.foreground)))
          .when(Boolean(repo && (stagedCount > 0 || unstagedCount > 0 || this.amend)), (el) => {
            const { preset } = getReviewConfig();
            const busy = this.generating || Boolean(this.busyLabel);
            return el.child(
              div()
                .id("gv-gen-msg-btn")
                .size(22)
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .rounded(5)
                .text_color(this.generating ? t.accent : t.dim)
                .when(!busy, (b) => b.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.accent)))
                .tooltip(this.generating ? "Generating commit message…" : `Generate commit message with ${preset.label}`)
                .on_click((_e, cx) => this.handleGenerateMessage(cx))
                .child(this.generating ? "…" : svg("mods/gruvbox-workflow/sparkle.svg").size(13)),
            );
          }),
      )
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child(
            h_flex()
              .id("gv-commit-btn")
              .flex_1()
              .h(28)
              .px(10)
              .gap(5)
              .items_center()
              .justify_center()
              .rounded(6)
              .text_size(12)
              .font_semibold()
              .bg(canCommit ? t.solid : t.raised)
              .text_color(canCommit ? t.solid_foreground : t.dim)
              .when(canCommit, (el) => el.cursor_pointer().hover((s) => s.bg(t.accent)))
              .on_click((_e, cx) => this.handleCommit(cx, false))
              .child(icon("check", 13))
              .child(commitLabel),
          )
          .child(
            h_flex()
              .id("gv-commit-push-btn")
              .h(28)
              .px(9)
              .gap(4)
              .items_center()
              .justify_center()
              .rounded(6)
              .border_1()
              .border_color(canCommit ? t.accent + "88" : t.border)
              .bg(canCommit ? t.surface : t.raised)
              .text_size(11.5)
              .font_medium()
              .text_color(canCommit ? t.accent : t.dim)
              .tooltip("Commit and immediately push to remote")
              .when(canCommit, (el) => el.cursor_pointer().hover((s) => s.bg(t.selected)))
              .on_click((_e, cx) => this.handleCommit(cx, true))
              .child(icon("push", 12))
              .child("& Push"),
          )
          .child(
            h_flex()
              .id("gv-amend-toggle")
              .h(28)
              .px(7)
              .items_center()
              .rounded(6)
              .border_1()
              .border_color(this.amend ? t.blocked : t.border)
              .bg(this.amend ? t.blocked + "28" : t.surface)
              .text_size(11)
              .font_medium()
              .text_color(this.amend ? t.blocked : t.dim)
              .cursor_pointer()
              .tooltip("Amend previous commit")
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => {
                this.amend = !this.amend;
                if (this.amend && !this.message.trim() && repo?.lastCommitSubject) {
                  this.message = repo.lastCommitSubject;
                  this.commitInput?.set_value(repo.lastCommitSubject);
                }
                cx.notify();
              })
              .child("Amend"),
          ),
      )
      .when(Boolean(repo && (stagedCount > 0 || unstagedCount > 0)), (el) => {
        const { preset } = getReviewConfig();
        return el.child(
          h_flex()
            .gap(6)
            .items_center()
            .child(
              h_flex()
                .id("gv-ai-review-btn")
                .flex_1()
                .h(26)
                .px(9)
                .gap(5)
                .items_center()
                .justify_center()
                .rounded(6)
                .border_1()
                .border_color(withAlpha(t.ansi14 ?? t.accent, "66"))
                .bg(withAlpha(t.ansi14 ?? t.accent, "1c"))
                .text_size(11.5)
                .font_semibold()
                .text_color(t.ansi14 ?? t.accent)
                .cursor_pointer()
                .hover((s) => s.bg(t.ansi14 ?? t.accent).text_color(t.background))
                .tooltip(`Open ${preset.label} session to review this diff before committing & pushing`)
                .on_click(() => this.handleAIReview())
                .child(svg("mods/gruvbox-workflow/sparkle.svg").size(12))
                .child(`AI Review (${preset.short})`),
            )
            .child(
              div()
                .id("gv-ai-review-cfg")
                .size(26)
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .rounded(6)
                .border_1()
                .border_color(t.border)
                .bg(t.surface)
                .text_color(t.dim)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.accent))
                .tooltip("Swap or configure Coding & Review agents")
                .on_click(() => openOverlay({ mod: "gruvbox-workflow", kind: "dialog", width: 680, height: 530 }))
                .child(svg("mods/gruvbox-workflow/swap.svg").size(12)),
            ),
        );
      });
  }

  renderCommitsSection(repo, t, cx) {
    const commits = repo.commits ?? [];
    if (!commits.length) return [];
    const out = [
      this.renderSectionHeader(
        "sec-commits",
        "RECENT COMMITS",
        commits.length,
        this.commitsOpen,
        (_e, cx) => {
          this.commitsOpen = !this.commitsOpen;
          cx.notify();
        },
        null,
        null,
        null,
        null,
        t,
      ),
    ];
    if (!this.commitsOpen) return out;

    const unpushedCount = repo.upstream ? repo.ahead ?? 0 : 0;
    for (let i = 0; i < commits.length; i++) {
      const c = commits[i];
      const open = this.expandedCommit === c.hash;
      const unpushed = i < unpushedCount;
      out.push(
        h_flex()
          .id(`commit-${c.hash}`)
          .h(27)
          .flex_none()
          .px(8)
          .gap(6)
          .items_center()
          .rounded(6)
          .cursor_pointer()
          .when(open, (el) => el.bg(t.surface))
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.toggleCommit(c, cx))
          .child(icon(open ? "chevron-down" : "chevron-right", 11).text_color(t.dim))
          .when(unpushed, (el) => el.child(div().size(5).rounded_full().flex_none().bg(t.ansi10 ?? t.done).tooltip("Unpushed commit")))
          .child(div().flex_none().text_size(10.5).font_medium().text_color(t.ansi12 ?? t.working).child(c.shortHash))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(c.subject))
          .child(div().flex_none().text_size(10).text_color(t.dim).child(c.relTime.replace(" ago", ""))),
      );
      if (open) {
        const files = this.commitFiles.get(c.hash);
        if (!files) {
          out.push(div().pl(26).py(3).text_size(11).text_color(t.dim).child("Loading commit files…"));
        } else if (!files.length) {
          out.push(div().pl(26).py(3).text_size(11).text_color(t.dim).child("No files changed"));
        } else {
          for (const f of files) out.push(this.renderFileRow(f, t, cx, 22));
        }
      }
    }
    return out;
  }

  renderFileLists(t, cx) {
    const repo = this.repo;
    if (!repo) {
      return div().p(12).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Scanning repository…" : "No repository"));
    }

    const total = repo.staged.length + repo.unstaged.length;
    const q = this.filterText.trim().toLowerCase();
    const match = (f) => !q || f.path.toLowerCase().includes(q);
    const staged = repo.staged.filter(match);
    const unstaged = repo.unstaged.filter(match);

    return v_flex()
      .size_full()
      .min_h(0)
      .when(total > 6 || Boolean(this.filterText), (el) =>
        el.child(
          div()
            .flex_none()
            .px(8)
            .pt(7)
            .pb(3)
            .child(
              div()
                .id("gv-filter-box")
                .h(26)
                .px(8)
                .flex()
                .items_center()
                .rounded(6)
                .bg(t.surface)
                .border_1()
                .border_color(this.typingFilter ? t.accent : t.border)
                .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                .child(Input.new(this.filterInput).w_full().h_full().text_size(11.5).text_color(t.foreground)),
            ),
        ),
      )
      .child(
        div()
          .flex_1()
          .min_h(0)
          .relative()
          .child(
            v_flex()
              .id("gv-files-scroll")
              .absolute()
              .inset_0()
              .overflow_y_scroll()
              .p(6)
              .gap(2)
              .when(staged.length > 0 || repo.staged.length > 0, (col) =>
                col
                  .child(
                    this.renderSectionHeader(
                      "sec-staged",
                      "STAGED CHANGES",
                      staged.length,
                      this.stagedOpen,
                      (_e, cx) => {
                        this.stagedOpen = !this.stagedOpen;
                        cx.notify();
                      },
                      "minus",
                      "Unstage all changes",
                      t.blocked,
                      (cx) => this.handleUnstageAll(cx),
                      t,
                    ),
                  )
                  .when(this.stagedOpen, (c) => c.children(staged.map((f) => this.renderFileRow(f, t, cx)))),
              )
              .child(
                this.renderSectionHeader(
                  "sec-unstaged",
                  "CHANGES",
                  unstaged.length,
                  this.unstagedOpen,
                  (_e, cx) => {
                    this.unstagedOpen = !this.unstagedOpen;
                    cx.notify();
                  },
                  "plus",
                  "Stage all changes",
                  t.ansi10 ?? t.done,
                  (cx) => this.handleStageAll(cx),
                  t,
                ),
              )
              .when(this.unstagedOpen, (c) => c.children(unstaged.map((f) => this.renderFileRow(f, t, cx))))
              .when(total === 0, (c) =>
                c.child(
                  v_flex()
                    .p(12)
                    .gap(4)
                    .items_center()
                    .text_color(t.dim)
                    .child(icon("check", 16).text_color(t.ansi10 ?? t.done))
                    .child(div().text_size(12).font_medium().text_color(t.muted).child("Working tree clean"))
                    .when(repo.ahead > 0, (e) =>
                      e.child(
                        div()
                          .text_size(11)
                          .text_color(t.accent)
                          .child(`${repo.ahead} commit${repo.ahead === 1 ? "" : "s"} ready to push`),
                      ),
                    ),
                ),
              )
              .children(this.renderCommitsSection(repo, t, cx)),
          )
          .child(Scrollbar.vertical("gv-files-scroll").absolute().inset_0()),
      );
  }

  renderEditorTabs(t, cx) {
    if (!this.hasTabs || !this.openTabs.length) return null;
    const cur = this.selectedFile;
    const curKey = cur ? tabKey(cur.path, cur.scope, cur.commitHash) : null;
    return h_flex()
      .id("gv-editor-tabs")
      .h(34)
      .flex_none()
      .bg(t.chrome)
      .border_b(1)
      .border_color(t.border)
      .overflow_x_scroll()
      .children(
        this.openTabs.map((tb) => {
          const k = tabKey(tb.path, tb.scope, tb.commitHash);
          const active = k === curKey;
          const st = statusStyle(tb.status, t);
          const name = tb.path.split("/").pop();
          return h_flex()
            .id(`ed-tab-${k}`)
            .relative()
            .h_full()
            .px(11)
            .gap(6)
            .flex_none()
            .items_center()
            .border_r(1)
            .border_color(t.border)
            .cursor_pointer()
            .bg(active ? t.background : t.chrome)
            .hover((s) => s.bg(active ? t.background : t.surface))
            .on_click((_e, cx) => this.selectFile(tb, cx))
            .when(active, (el) => el.child(div().absolute().top(0).left(0).right(0).h(2).bg(t.accent)))
            .child(div().text_size(10).font_bold().text_color(st.color).child(st.label))
            .child(div().max_w(165).truncate().text_size(12).text_color(active ? t.foreground : t.muted).child(name))
            .when(tb.scope === "staged", (el) =>
              el.child(div().text_size(9.5).text_color(t.ansi10 ?? t.done).child("(Staged)")),
            )
            .when(tb.scope === "commit" && Boolean(tb.commitHash), (el) =>
              el.child(div().text_size(9.5).text_color(t.ansi12 ?? t.working).child(tb.commitHash.slice(0, 7))),
            )
            .child(
              div()
                .id(`ed-tab-x-${k}`)
                .p(2)
                .rounded(4)
                .text_color(t.dim)
                .hover((s) => s.bg(t.raised).text_color(t.foreground))
                .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  this.closeTab(tb, cx);
                })
                .child(icon("close", 10)),
            );
        }),
      );
  }

  renderDiffHeader(t, cx) {
    const repo = this.repo;
    const selectedFile = this.selectedFile;
    const isCommit = selectedFile?.scope === "commit";
    const isStaged = selectedFile?.scope === "staged";
    const hasCounterpart =
      !isCommit &&
      repo &&
      selectedFile &&
      (isStaged ? repo.unstaged : repo.staged).some((f) => f.path === selectedFile.path);
    const hunkCount = this.diff?.hunks?.length ?? 0;
    const canApplyHunk = Boolean(!isCommit && this.diff?.canApplyHunks && hunkCount > 0 && !this.busyLabel);
    const revertKey = `revert-hunk:${this.currentHunkCursor}`;
    const confirmingRevert = this.confirmKey === revertKey;
    const wide = this.isOverlay || this.isEditorOnly;

    const pillBtn = (id, active, content, tip, onClick) =>
      h_flex()
        .id(id)
        .h(24)
        .px(7)
        .gap(4)
        .flex_none()
        .items_center()
        .rounded(5)
        .border_1()
        .border_color(active ? t.accent + "99" : t.border)
        .bg(active ? t.selected : t.surface)
        .text_size(11)
        .font_medium()
        .text_color(active ? t.foreground : t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(tip)
        .on_click(onClick)
        .child(content);

    const parts = (selectedFile?.path ?? "").split("/");
    const fileName = parts.pop() ?? "";
    const dir = parts.length ? parts.join("/") + "/" : "";
    const st = selectedFile ? statusStyle(selectedFile.status, t) : null;

    return h_flex()
      .h(34)
      .flex_none()
      .px(10)
      .gap(6)
      .items_center()
      .bg(t.surface)
      .border_b(1)
      .border_color(t.border)
      .when(Boolean(selectedFile), (el) =>
        el
          .child(
            div()
              .px(5)
              .h(18)
              .flex()
              .items_center()
              .rounded(4)
              .bg(st.color + "26")
              .text_size(10.5)
              .font_bold()
              .text_color(st.color)
              .child(st.label),
          )
          .child(
            h_flex()
              .flex_1()
              .min_w(0)
              .gap(4)
              .items_baseline()
              .child(div().flex_initial().min_w(0).truncate().font_semibold().text_size(12.5).text_color(t.foreground).child(fileName))
              .when(Boolean(dir), (h) =>
                h.child(div().flex_shrink(1).min_w(0).truncate().text_size(11.5).text_color(t.dim).child(dir)),
              ),
          )
          .child(
            h_flex()
              .id("gv-scope-pill")
              .h(20)
              .px(6)
              .flex_none()
              .items_center()
              .rounded(4)
              .bg(
                isCommit
                  ? (t.ansi12 ?? t.working) + "24"
                  : isStaged
                    ? (t.ansi10 ?? t.done) + "24"
                    : t.accent + "22",
              )
              .text_size(10)
              .font_semibold()
              .text_color(
                isCommit ? t.ansi12 ?? t.working : isStaged ? t.ansi10 ?? t.done : t.accent,
              )
              .when(hasCounterpart, (p) =>
                p
                  .cursor_pointer()
                  .tooltip("Click to switch between Staged and Working Tree diff")
                  .on_click((_e, cx) => {
                    const otherScope = isStaged ? "unstaged" : "staged";
                    const list = otherScope === "staged" ? repo.staged : repo.unstaged;
                    const match = list.find((f) => f.path === selectedFile.path);
                    if (match) this.selectFile(match, cx);
                  }),
              )
              .child(
                isCommit
                  ? `COMMIT ${selectedFile.commitHash.slice(0, 7)}`
                  : isStaged
                    ? "STAGED"
                    : selectedFile.untracked
                      ? "UNTRACKED"
                      : "WORKING",
              ),
          ),
      )
      .when(!selectedFile, (el) => el.child(div().flex_1().text_size(12).text_color(t.dim).child("Diff Editor")))
      .when(hunkCount > 1, (el) =>
        el.child(
          h_flex()
            .gap(2)
            .flex_none()
            .items_center()
            .child(pillBtn("hunk-prev", false, icon("chevron-up", 12), "Previous hunk ([)", (_e, cx) => this.jumpHunk(-1, cx)))
            .child(div().text_size(10.5).text_color(t.dim).px(2).child(`${this.currentHunkCursor + 1}/${hunkCount}`))
            .child(pillBtn("hunk-next", false, icon("chevron-down", 12), "Next hunk (])", (_e, cx) => this.jumpHunk(1, cx))),
        ),
      )
      .when(canApplyHunk && !isStaged, (el) =>
        el
          .child(
            pillBtn(
              "hdr-stage-hunk",
              false,
              h_flex().gap(3).items_center().text_color(t.ansi10 ?? t.done).child(icon("plus", 11.5)).child(wide ? "Stage Hunk" : "Hunk"),
              `Stage Hunk #${this.currentHunkCursor + 1}`,
              (_e, cx) => this.handleHunk(this.currentHunkCursor, "stage", cx),
            ),
          )
          .when(wide, (o) =>
            o.child(
              pillBtn(
                "hdr-revert-hunk",
                confirmingRevert,
                h_flex()
                  .gap(3)
                  .items_center()
                  .text_color(confirmingRevert ? t.ansi9 ?? t.ansi1 : t.muted)
                  .child(icon("discard", 11.5))
                  .child(confirmingRevert ? "Confirm?" : "Revert Hunk"),
                `Revert Hunk #${this.currentHunkCursor + 1}`,
                (_e, cx) => this.handleHunk(this.currentHunkCursor, "revert", cx),
              ),
            ),
          ),
      )
      .when(canApplyHunk && isStaged, (el) =>
        el.child(
          pillBtn(
            "hdr-unstage-hunk",
            false,
            h_flex().gap(3).items_center().text_color(t.blocked).child(icon("minus", 11.5)).child(wide ? "Unstage Hunk" : "Hunk"),
            `Unstage Hunk #${this.currentHunkCursor + 1}`,
            (_e, cx) => this.handleHunk(this.currentHunkCursor, "unstage", cx),
          ),
        ),
      )
      .when(Boolean(selectedFile && !this.diff.isMessage), (el) =>
        el.child(
          pillBtn(
            "toggle-collapse",
            !this.collapseUnchanged,
            icon("unfold", 12.5),
            this.collapseUnchanged ? "Show full file context (u)" : "Collapse unchanged lines (u)",
            (_e, cx) => {
              this.collapseUnchanged = !this.collapseUnchanged;
              this.invalidateView();
              cx.notify();
            },
          ),
        ),
      )
      .child(
        h_flex()
          .gap(2)
          .flex_none()
          .child(
            pillBtn(
              "mode-split",
              this.diffMode === "split",
              h_flex().gap(4).items_center().child(icon("split", 12.5)).when(wide, (e) => e.child("Split")),
              "Side-by-Side Diff (s)",
              (_e, cx) => {
                this.diffMode = "split";
                this.invalidateView();
                cx.notify();
              },
            ),
          )
          .child(
            pillBtn(
              "mode-unified",
              this.diffMode === "unified",
              h_flex().gap(4).items_center().child(icon("unified", 12.5)).when(wide, (e) => e.child("Inline")),
              "Unified Inline Diff (s)",
              (_e, cx) => {
                this.diffMode = "unified";
                this.invalidateView();
                cx.notify();
              },
            ),
          ),
      )
      .when(Boolean(selectedFile && !isCommit && !this.busyLabel && wide), (el) =>
        el.child(
          !isStaged
            ? pillBtn(
                "diff-stage-file",
                false,
                h_flex().gap(4).items_center().text_color(t.ansi10 ?? t.done).child(icon("plus", 12)).child("Stage File"),
                "Stage entire file",
                (_e, cx) => this.handleStage(selectedFile, cx),
              )
            : pillBtn(
                "diff-unstage-file",
                false,
                h_flex().gap(4).items_center().text_color(t.blocked).child(icon("minus", 12)).child("Unstage File"),
                "Unstage entire file",
                (_e, cx) => this.handleUnstage(selectedFile, cx),
              ),
        ),
      );
  }

  renderEmptyDiff(t, title, subtitle) {
    const kbd = (label) =>
      div()
        .px(6)
        .h(20)
        .flex()
        .items_center()
        .rounded(4)
        .bg(t.surface)
        .border_1()
        .border_color(t.border)
        .text_size(10.5)
        .text_color(t.muted)
        .child(label);
    const shortcut = (desc, keys) =>
      h_flex()
        .gap(12)
        .items_center()
        .child(div().w(165).text_right().text_size(11.5).text_color(t.dim).child(desc))
        .child(h_flex().w(120).gap(4).children(keys.map(kbd)));

    return v_flex()
      .flex_1()
      .min_h(0)
      .items_center()
      .justify_center()
      .p(24)
      .gap(10)
      .child(
        div()
          .size(44)
          .rounded(11)
          .bg(t.surface)
          .border_1()
          .border_color(t.border)
          .flex()
          .items_center()
          .justify_center()
          .text_color(t.ansi14 ?? t.accent)
          .child(icon("branch", 20)),
      )
      .child(div().text_size(14).font_semibold().text_color(t.foreground).child(title))
      .child(
        div()
          .max_w(360)
          .text_center()
          .text_size(12)
          .line_height("18px")
          .text_color(t.dim)
          .child(subtitle),
      )
      .when(this.isEditorOnly || this.isOverlay, (el) =>
        el.child(
          v_flex()
            .pt(10)
            .gap(7)
            .child(shortcut("Step through files", ["j", "k"]))
            .child(shortcut("Previous / Next hunk", ["[", "]"]))
            .child(shortcut("Split / Inline diff", ["s"]))
            .child(shortcut("Expand / Collapse file", ["u"]))
            .child(shortcut("Command Palette", ["⌘", "⇧", "P"])),
        ),
      );
  }

  renderDiffBody(t, cx) {
    const size = Math.max(11, Math.min(15, Number(settings()?.font_size ?? 13) - 1));
    const fontFamily = settings()?.font_family ?? "JetBrains Mono";
    const split = this.diffMode === "split";
    const { rows } = this.currentView();
    const height = rowHeight(size);
    const cw = charWidth(size);
    const gutterChars = Math.max(3, String(this.diff.maxLineNum || 10).length);
    const gutterW = Math.ceil(gutterChars * cw) + 4;

    const minContentWidth = split
      ? Math.max(780, Math.min(2600, (this.diff.maxSplitCols * cw + gutterW + 46) * 2 + 12))
      : Math.max(360, Math.min(2600, this.diff.maxUnifiedCols * cw + gutterW * 2 + 64));

    const listId = split ? "gv-diff-split" : "gv-diff-unified";
    const isMessage = this.diff.isMessage || (rows.length === 1 && rows[0].kind === "meta");
    const editorTabs = this.renderEditorTabs(t, cx);
    const isCommit = this.selectedFile?.scope === "commit";
    const isStaged = this.selectedFile?.scope === "staged";

    return v_flex()
      .flex_1()
      .min_h(0)
      .min_w(0)
      .bg(t.background)
      .when(Boolean(editorTabs), (el) => el.child(editorTabs))
      .child(this.renderDiffHeader(t, cx))
      .when(isMessage, (el) =>
        el.child(
          this.renderEmptyDiff(
            t,
            !this.repo ? "Not a Git repository" : !this.selectedFile ? "Working tree clean" : "Diff unavailable",
            this.diff.message ?? rows[0]?.text ?? "",
          ),
        ),
      )
      .when(!isMessage && split, (el) =>
        el.child(
          h_flex()
            .h(22)
            .flex_none()
            .bg(t.chrome)
            .border_b(1)
            .border_color(withAlpha(t.border, "88"))
            .text_size(10.5)
            .font_medium()
            .text_color(t.dim)
            .child(
              div()
                .flex_1()
                .px(12)
                .flex()
                .items_center()
                .child(isCommit ? "Parent Commit" : isStaged ? "HEAD (Original)" : "Index / HEAD (Original)"),
            )
            .child(div().w(1).h_full().bg(t.border))
            .child(
              div()
                .flex_1()
                .px(12)
                .flex()
                .items_center()
                .child(isCommit ? `Commit ${this.selectedFile.commitHash.slice(0, 7)}` : isStaged ? "Staged (Index)" : "Working Tree (Modified)"),
            ),
        ),
      )
      .when(!isMessage, (el) =>
        el.child(
          div()
            .flex_1()
            .min_h(0)
            .relative()
            .font_family(fontFamily)
            .text_size(size)
            .child(
              div()
                .id("gv-diff-x-scroll")
                .size_full()
                .overflow_x_scrollbar()
                .child(
                  div()
                    .w_full()
                    .min_w(minContentWidth)
                    .h_full()
                    .child(
                      v_virtual_list(
                        listId,
                        rows.length,
                        height,
                        (i) => {
                          const r = rows[i];
                          if (r.kind === "fold") return `fold:${r.foldId}`;
                          if (r.kind === "hunk") return `hunk:${r.hunkIndex}`;
                          return `row:${i}`;
                        },
                        (range) =>
                          rows
                            .slice(range.start, range.end)
                            .map((row) =>
                              split ? this.renderSplitRow(row, t, size, gutterW) : this.renderUnifiedRow(row, t, size, gutterW),
                            ),
                      )
                        .track_scroll(this.diffScroll)
                        .on_item_click((itemKey, cx) => {
                          if (itemKey.startsWith("fold:")) {
                            const foldId = Number(itemKey.slice(5));
                            const cur = this.selectedFile;
                            const k = cur ? tabKey(cur.path, cur.scope, cur.commitHash) : "";
                            const set = this.expandedFolds.get(k) ?? new Set();
                            set.add(foldId);
                            this.expandedFolds.set(k, set);
                            this.invalidateView();
                            cx.notify();
                          } else if (itemKey.startsWith("hunk:")) {
                            this.currentHunkCursor = Number(itemKey.slice(5));
                            cx.notify();
                          }
                        })
                        .size_full(),
                    ),
                ),
            )
            .child(Scrollbar.vertical(listId).viewport_from_layout().absolute().inset_0()),
        ),
      );
  }

  renderTopBar(t, cx) {
    const repo = this.repo;
    const totalFiles = (repo?.staged?.length ?? 0) + (repo?.unstaged?.length ?? 0);
    const totalAdd =
      (repo?.staged ?? []).reduce((n, f) => n + f.add, 0) + (repo?.unstaged ?? []).reduce((n, f) => n + f.add, 0);
    const totalDel =
      (repo?.staged ?? []).reduce((n, f) => n + f.del, 0) + (repo?.unstaged ?? []).reduce((n, f) => n + f.del, 0);

    const hasUpstream = Boolean(repo?.upstream);
    const ahead = repo?.ahead ?? 0;
    const behind = repo?.behind ?? 0;

    const toolBtn = (id, iconName, labelText, tip, accentColor, onClick, disabled = false) =>
      h_flex()
        .id(id)
        .h(26)
        .px(labelText ? 8 : 6)
        .gap(5)
        .flex_none()
        .items_center()
        .justify_center()
        .rounded(6)
        .border_1()
        .border_color(accentColor ? accentColor + "66" : t.border)
        .bg(accentColor ? accentColor + "1c" : t.surface)
        .text_size(11.5)
        .font_medium()
        .text_color(disabled ? t.dim : accentColor ?? t.muted)
        .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .tooltip(tip)
        .on_click((_e, cx) => {
          if (!disabled) onClick(cx);
        })
        .child(icon(iconName, 13))
        .when(Boolean(labelText), (el) => el.child(labelText));

    const busy = Boolean(this.busyLabel);

    return h_flex()
      .h(this.isOverlay ? 44 : 38)
      .flex_none()
      .px(12)
      .gap(6)
      .items_center()
      .bg(t.chrome)
      .border_b(1)
      .border_color(t.border)
      .child(icon("branch", 14).text_color(t.ansi14 ?? t.accent))
      .child(
        div()
          .max_w(this.isScmOnly ? 120 : 160)
          .truncate()
          .font_semibold()
          .text_size(13)
          .text_color(t.foreground)
          .child(repo?.branch ?? "Source Control"),
      )
      .when(Boolean(repo && totalFiles > 0), (el) =>
        el.child(
          h_flex()
            .gap(6)
            .flex_none()
            .items_center()
            .child(
              div()
                .px(6)
                .h(18)
                .flex()
                .items_center()
                .rounded(9)
                .bg(t.raised)
                .text_size(10.5)
                .text_color(t.muted)
                .child(`${totalFiles}`),
            )
            .when(this.isOverlay && totalAdd > 0, (h) =>
              h.child(div().text_size(11).text_color(t.ansi10 ?? t.done).child(`+${totalAdd}`)),
            )
            .when(this.isOverlay && totalDel > 0, (h) =>
              h.child(div().text_size(11).text_color(t.ansi9 ?? t.ansi1).child(`−${totalDel}`)),
            ),
        ),
      )
      .child(div().flex_1())
      .when(this.isOverlay, (el) =>
        el.child(
          div()
            .flex_none()
            .text_size(11)
            .text_color(t.dim)
            .mr(6)
            .child("j/k files · [/] hunks · s split · u unfold · Esc close"),
        ),
      )
      .child(toolBtn("gv-refresh", "refresh", null, "Refresh git status (r)", null, (cx) => this.refresh(cx, true), busy))
      .when(Boolean(repo), (el) =>
        el
          .child(
            toolBtn(
              "gv-pull",
              "pull",
              behind > 0 ? `↓${behind}` : this.isOverlay ? "Pull" : null,
              behind > 0 ? `Pull ${behind} incoming commit(s)` : "Pull from remote",
              behind > 0 ? t.blocked : null,
              (cx) => this.handlePull(cx),
              busy,
            ),
          )
          .child(
            toolBtn(
              "gv-push",
              "push",
              !hasUpstream ? "Publish" : ahead > 0 ? `↑${ahead}` : this.isScmOnly ? null : "Push",
              !hasUpstream ? `Publish branch '${repo.branch}' to origin` : ahead > 0 ? `Push ${ahead} commit(s) to ${repo.upstream}` : `Push to ${repo.upstream}`,
              !hasUpstream ? t.ansi14 ?? t.accent : ahead > 0 ? t.ansi10 ?? t.done : null,
              (cx) => this.handlePush(cx),
              busy || repo.detached,
            ),
          )
          .when(this.isOverlay, (o) =>
            o.child(toolBtn("gv-fetch", "refresh", "Fetch", "git fetch --prune", null, (cx) => this.handleFetch(cx), busy)),
          ),
      )
      .when(this.viewMode === "panel", (el) =>
        el.child(toolBtn("gv-expand-btn", "expand", null, "Expand to Full Side-by-Side Diff Workbench", t.accent, (cx) => this.openExpanded(cx))),
      )
      .when(this.isOverlay && Boolean(props()?.overlay), (el) =>
        el.child(toolBtn("gv-close-overlay", "close", "Close", "Close Diff Workbench (Esc)", null, () => closeOverlay(props().overlay))),
      );
  }

  render(cx) {
    if (!checking()) {
      const tickVal = shared("gruvbox.gitTick") ?? 0;
      const activeSpaceId = spaces().find((s) => s.active)?.id ?? null;
      const openReq = !this.isScmOnly ? shared("gruvbox.editorOpen") : null;
      const matchesHere =
        openReq &&
        openReq.at !== this.lastEditorOpenAt &&
        openReq.file &&
        (openReq.key === locationKey() || (openReq.spaceId && openReq.spaceId === activeSpaceId));
      const visitingNew = locationKey() !== this.context?.key;

      if (matchesHere) {
        this.lastEditorOpenAt = openReq.at;
        this.selectedFile = openReq.file;
        this.ensureTab(openReq.file);
        this.syncStudioEditor(true);
        if (!visitingNew && this.repo) {
          const ctx = this.context;
          cx.spawn(async (cx) => {
            await this.fetchDiff(openReq.file, ctx);
            cx.notify();
          });
        }
      }
      if (visitingNew) {
        this.refresh(cx, Boolean(matchesHere));
      } else if (tickVal && tickVal !== this.lastGitTick) {
        this.lastGitTick = tickVal;
        this.refresh(cx, true);
      } else {
        this.tick(cx);
      }
    }

    const t = theme();
    const bare = props()?.bare === true && !this.isOverlay;

    const bannerEl = this.banner
      ? h_flex()
          .flex_none()
          .px(12)
          .py(7)
          .gap(8)
          .items_center()
          .bg((t.ansi9 ?? t.ansi1) + "22")
          .border_b(1)
          .border_color((t.ansi9 ?? t.ansi1) + "55")
          .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.ansi9 ?? t.ansi1).child(this.banner.text))
          .child(
            div()
              .id("gv-dismiss-banner")
              .px(5)
              .cursor_pointer()
              .text_color(t.dim)
              .hover((s) => s.text_color(t.foreground))
              .on_click((_e, cx) => {
                this.banner = null;
                cx.notify();
              })
              .child("×"),
          )
      : null;

    // 1. Dedicated Editor Mode (Gruvbox Studio top center pane)
    if (this.isEditorOnly) {
      return v_flex()
        .id("gruvbox-git-editor")
        .size_full()
        .min_h(0)
        .overflow_hidden()
        .bg(t.background)
        .text_color(t.foreground)
        .text_size(13)
        .track_focus(this.handle)
        .on_key_down((e, cx) => this.onKeyDown(e, cx))
        .when(Boolean(bannerEl), (el) => el.child(bannerEl))
        .child(this.renderDiffBody(t, cx));
    }

    // 2. Dedicated SCM Sidebar Mode (Gruvbox Studio left sidebar)
    if (this.isScmOnly) {
      if (!this.repo && !this.loading) {
        return v_flex()
          .id("gruvbox-git-scm")
          .size_full()
          .min_h(0)
          .overflow_hidden()
          .bg(t.chrome)
          .text_color(t.foreground)
          .text_size(13)
          .child(this.renderTopBar(t, cx))
          .child(
            this.renderEmptyDiff(
              t,
              this.error || "Not a Git repository",
              "Open a Git project folder from the title bar to review changes, stage hunks, commit, and push.",
            ),
          );
      }
      return v_flex()
        .id("gruvbox-git-scm")
        .size_full()
        .min_h(0)
        .overflow_hidden()
        .bg(t.chrome)
        .text_color(t.foreground)
        .text_size(13)
        .track_focus(this.handle)
        .on_key_down((e, cx) => this.onKeyDown(e, cx))
        .child(this.renderTopBar(t, cx))
        .when(Boolean(bannerEl), (el) => el.child(bannerEl))
        .child(this.renderCommitBox(t, cx))
        .child(div().flex_1().min_h(0).child(this.renderFileLists(t, cx)));
    }

    // 3. Expanded Full-Screen Overlay Mode (Gruvbox Workbench)
    if (this.isOverlay) {
      return v_flex()
        .id("gruvbox-git-workbench")
        .size_full()
        .min_h(0)
        .overflow_hidden()
        .rounded(12)
        .bg(t.background)
        .border_1()
        .border_color(t.input)
        .shadow_lg()
        .text_color(t.foreground)
        .text_size(13)
        .track_focus(this.handle)
        .on_key_down((e, cx) => this.onKeyDown(e, cx))
        .child(this.renderTopBar(t, cx))
        .when(Boolean(bannerEl), (el) => el.child(bannerEl))
        .child(
          h_flex()
            .flex_1()
            .min_h(0)
            .min_w(0)
            .child(
              v_flex()
                .w(292)
                .flex_none()
                .h_full()
                .min_h(0)
                .bg(t.chrome + "66")
                .border_r(1)
                .border_color(t.border)
                .child(this.renderCommitBox(t, cx))
                .child(div().flex_1().min_h(0).child(this.renderFileLists(t, cx))),
            )
            .child(this.renderDiffBody(t, cx)),
        );
    }

    // 4. Docked Side Panel Mode (Gruvbox Workbench)
    if (!this.repo && !this.loading) {
      return v_flex()
        .id("gruvbox-git-panel")
        .size_full()
        .min_h(0)
        .overflow_hidden()
        .text_color(t.foreground)
        .text_size(13)
        .when(!bare, (el) => el.rounded(10).bg(t.background).border_1().border_color(t.border))
        .track_focus(this.handle)
        .on_key_down((e, cx) => this.onKeyDown(e, cx))
        .child(this.renderTopBar(t, cx))
        .child(
          this.renderEmptyDiff(
            t,
            this.error || "Not a Git repository",
            "Focus a terminal inside a Git repository to review side-by-side diffs, stage hunks, commit, and push.",
          ),
        );
    }

    const zoom = settings()?.zoom ?? 1;

    return v_flex()
      .id("gruvbox-git-panel")
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .text_color(t.foreground)
      .text_size(13)
      .when(!bare, (el) => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.onKeyDown(e, cx))
      .on_window_mouse_move((e, cx) => {
        if (!this.dragSplit) return;
        if (e.pressed_button !== "left") {
          this.dragSplit = null;
          cx.notify();
          return;
        }
        const dy = (e.position.y - this.dragSplit.startY) / zoom;
        this.listHeight = Math.round(Math.max(84, Math.min(500, this.dragSplit.startH + dy)));
        cx.notify();
      })
      .on_window_mouse_up("left", (_e, cx) => {
        if (!this.dragSplit) return;
        this.dragSplit = null;
        if (!checking()) localStorage.setItem("gruvbox.git.listHeight", String(this.listHeight));
        cx.notify();
      })
      .child(this.renderTopBar(t, cx))
      .when(Boolean(bannerEl), (el) => el.child(bannerEl))
      .child(this.renderCommitBox(t, cx))
      .child(div().h(this.listHeight).flex_none().child(this.renderFileLists(t, cx)))
      .child(
        div()
          .id("gv-list-splitter")
          .h(5)
          .flex_none()
          .flex()
          .items_center()
          .justify_center()
          .bg(this.dragSplit ? t.accent + "44" : t.chrome)
          .border_y(1)
          .border_color(this.dragSplit ? t.accent : t.border)
          .cursor_ns_resize()
          .hover((s) => s.border_color(t.accent))
          .tooltip("Drag to resize file list & diff")
          .on_mouse_down("left", (e, cx) => {
            cx.stop_propagation();
            this.dragSplit = { startY: e.position.y, startH: this.listHeight };
            cx.notify();
          })
          .child(div().w(28).h(1.5).rounded(1).bg(this.dragSplit ? t.accent : t.input)),
      )
      .child(this.renderDiffBody(t, cx));
  }
}
