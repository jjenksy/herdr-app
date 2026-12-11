// Review Cockpit — "Needs Review" Queue across all Herdr spaces.
// Surfaces uncommitted changes, staged changes, and committed-but-unpushed branches
// waiting for code review before committing and pushing to remote.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import {
  spaces,
  panes,
  exec,
  watchFolder,
  theme,
  window,
  layout,
  shared,
  setShared,
  run,
  openOverlay,
  notify,
  checking,
} from "herdr";

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const icon = (name, size = 13) => svg(`mods/gruvbox-review/icons/${name}.svg`).size(size).flex_none();
const withAlpha = (hex, aa) => (typeof hex === "string" && hex.startsWith("#") ? hex.slice(0, 7) + aa : hex);

const DEFAULT_REVIEW_PROMPT =
  "Review all uncommitted and staged git changes in this repository before I commit and push. Focus on bugs, edge cases, regressions, security/error handling, and missing tests. Summarize actionable findings concisely by severity.";

const REVIEW_PRESETS = {
  agy: { label: "Antigravity CLI", short: "agy", argv: ["agy"], flag: "-i" },
  "opencode-opus": { label: "OpenCode · Claude Opus", short: "Opus", argv: ["opencode", "-m", "github-copilot/claude-opus-5.5"], flag: "--prompt" },
  "opencode-sonnet": { label: "OpenCode · Claude Sonnet", short: "Sonnet", argv: ["opencode", "-m", "github-copilot/claude-sonnet-5.5"], flag: "--prompt" },
  "opencode-default": { label: "OpenCode", short: "OpenCode", argv: ["opencode"], flag: "--prompt" },
  custom: { label: "Custom CLI", short: "Custom", argv: [], flag: null },
};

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

function activeWorkflow() {
  const s = shared("gruvbox.workflow");
  return {
    codingAgent: "agy",
    reviewAgent: "opencode-opus",
    reviewPlacement: "tab",
    reviewPrompt: DEFAULT_REVIEW_PROMPT,
    customReviewCmd: "opencode -m github-copilot/claude-opus-5.5",
    ...(s && typeof s === "object" ? s : {}),
  };
}

function launchAIReview(item) {
  const wf = activeWorkflow();
  const preset = REVIEW_PRESETS[wf.reviewAgent] ?? REVIEW_PRESETS["opencode-opus"];
  let argv = wf.reviewAgent === "custom" ? splitCmd(wf.customReviewCmd) : [...preset.argv];
  if (!argv.length) argv = ["opencode", "-m", "github-copilot/claude-opus-5.5"];
  const prompt = (wf.reviewPrompt ?? DEFAULT_REVIEW_PROMPT).trim();
  if (prompt) {
    if (preset.flag) argv = [...argv, preset.flag, prompt];
    else if (argv[0] === "opencode") argv = [...argv, "--prompt", prompt];
    else if (argv[0] === "agy") argv = [...argv, "-i", prompt];
  }

  if (!item.active) run("space.select", { id: item.spaceId });
  if (shared("layout") === "gruvbox-studio") run("layout.show", { id: "terminal-panel" });

  const place = wf.reviewPlacement ?? "tab";
  if ((place === "right" || place === "down") && item.active) {
    run("pane.split", { direction: place, argv });
  } else {
    run("tab.new", {
      space: item.spaceId,
      folder: item.root || item.cwd,
      name: `Review · ${preset.short}`,
      argv,
      focus: true,
    });
  }
  notify({
    title: `AI Review (${preset.label})`,
    body: `Reviewing ${item.spaceName} before commit & push`,
    level: "success",
    timeout: 3200,
  });
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function spaceFolder(space, allPanes) {
  const tabIds = new Set((space.tabs ?? []).map((t) => t.id));
  const activeTab = (space.tabs ?? []).find((t) => t.active)?.id;
  const activePane = allPanes.find((p) => p.tab === activeTab && p.focused && p.cwd)
    ?? allPanes.find((p) => p.tab === activeTab && p.cwd)
    ?? allPanes.find((p) => tabIds.has(p.tab) && p.cwd);
  return activePane?.cwd || space.folder || null;
}

function parseBranchHeader(header) {
  const body = header.startsWith("## ") ? header.slice(3) : header;
  let ahead = 0;
  let behind = 0;
  const bracket = /\[(.+)\]$/.exec(body);
  if (bracket) {
    const a = /ahead (\d+)/.exec(bracket[1]);
    const b = /behind (\d+)/.exec(bracket[1]);
    if (a) ahead = Number(a[1]);
    if (b) behind = Number(b[1]);
  }
  const clean = body.replace(/\s*\[.+\]$/, "");
  if (clean.startsWith("No commits yet on ")) {
    return { branch: clean.slice("No commits yet on ".length), upstream: null, ahead: 0, behind: 0, unborn: true };
  }
  if (clean.startsWith("HEAD (no branch)")) {
    return { branch: "HEAD", upstream: null, ahead: 0, behind: 0, detached: true };
  }
  const [branch, upstream] = clean.split("...");
  return { branch: branch || "HEAD", upstream: upstream || null, ahead, behind, unborn: false, detached: false };
}

function parseNumstat(stdout) {
  const map = {};
  for (const entry of stdout.split("\0")) {
    if (!entry) continue;
    const parts = entry.split("\t");
    if (parts.length < 3) continue;
    const [a, d, ...rest] = parts;
    const p = rest.join("\t");
    const prev = map[p] ?? { add: 0, del: 0 };
    map[p] = { add: prev.add + (Number(a) || 0), del: prev.del + (Number(d) || 0) };
  }
  return map;
}

function statusMeta(status, t) {
  switch (status) {
    case "A":
    case "?":
      return { color: t.ansi10 ?? t.done, label: status === "?" ? "U" : "A" };
    case "D":
      return { color: t.ansi9 ?? t.ansi1, label: "D" };
    case "R":
    case "C":
      return { color: t.ansi14 ?? t.ansi6, label: status };
    case "U":
      return { color: t.blocked, label: "!" };
    default:
      return { color: t.accent, label: "M" };
  }
}

async function scanSpaceRepo(space, cwd) {
  const on = space.machine ?? null;
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
  if (!top || top.code !== 0) return null;
  const root = top.stdout.trim();
  const git = (args) => exec("git", [...READ, ...args], { cwd: root, on });

  const [statusRes, headRes] = await Promise.all([
    git(["status", "--porcelain=v1", "-z", "-b", "--untracked-files=all"]),
    git(["rev-parse", "--verify", "HEAD"]),
  ]);
  if (statusRes.code !== 0) return null;

  const hasHead = headRes.code === 0;
  const tokens = statusRes.stdout.split("\0");
  let info = { branch: "HEAD", upstream: null, ahead: 0, behind: 0, unborn: !hasHead, detached: false };
  let idx = 0;
  if (tokens[0]?.startsWith("## ")) {
    info = parseBranchHeader(tokens[0]);
    idx = 1;
  }

  const staged = [];
  const unstaged = [];
  while (idx < tokens.length) {
    const entry = tokens[idx++];
    if (!entry || entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const path = entry.slice(3);
    if (x === "R" || x === "C") idx++;

    if (x === "?" && y === "?") {
      unstaged.push({ path, status: "?", scope: "unstaged", untracked: true, add: 0, del: 0 });
      continue;
    }
    const isConflict = x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D");
    if (isConflict) {
      unstaged.push({ path, status: "U", scope: "unstaged", conflict: true, add: 0, del: 0 });
      continue;
    }
    if (x !== " " && x !== "?") staged.push({ path, status: x, scope: "staged", add: 0, del: 0 });
    if (y !== " " && y !== "?") unstaged.push({ path, status: y, scope: "unstaged", add: 0, del: 0 });
  }

  const totalFiles = staged.length + unstaged.length;
  const unpublished = hasHead && !info.upstream && !info.detached;
  const needsReview = totalFiles > 0 || info.ahead > 0 || unpublished;
  if (!needsReview) return { root, on, needsReview: false };

  let totalAdd = 0;
  let totalDel = 0;
  if (totalFiles > 0) {
    const statCalls = hasHead
      ? [git(["diff", "HEAD", "--numstat", "-z", "--no-renames"])]
      : [git(["diff", "--cached", "--numstat", "-z", "--no-renames"]), git(["diff", "--numstat", "-z", "--no-renames"])];
    const results = await Promise.all(statCalls);
    const stats = {};
    for (const r of results) {
      if (r.code === 0) Object.assign(stats, parseNumstat(r.stdout));
    }
    for (const f of [...staged, ...unstaged]) {
      const s = stats[f.path];
      if (s) {
        f.add = s.add;
        f.del = s.del;
      }
    }
    for (const s of Object.values(stats)) {
      totalAdd += s.add;
      totalDel += s.del;
    }
  }

  return {
    spaceId: space.id,
    spaceName: space.name,
    active: space.active,
    root,
    on,
    cwd,
    branch: info.branch,
    upstream: info.upstream,
    ahead: info.ahead,
    behind: info.behind,
    detached: info.detached,
    unpublished,
    staged,
    unstaged,
    totalFiles,
    totalAdd,
    totalDel,
    needsReview: true,
  };
}

export default class GruvboxReview extends View {
  init(_props, cx) {
    this.items = [];
    this.loading = false;
    this.pushing = null; // root being pushed
    this.expanded = new Set(); // spaceIds expanded by user
    this.collapsed = new Set(); // spaceIds explicitly collapsed by user
    this.lastTick = 0;
    this.lastSpaceSig = "";
    this.watchRoot = null;
    this.watchPending = null;
    this.nextScanAt = 0;

    if (!checking()) {
      this.scan(cx, true);
      cx.timer.every(1500, (cx) => this.tick(cx));
    }
  }

  close() {
    this.watchPending?.cancel();
  }

  tick(cx) {
    if (checking()) return;
    const active = window()?.active !== false && window()?.visible !== false;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!active || this.loading || this.pushing) return;
    if (refocused || Date.now() >= this.nextScanAt) {
      this.scan(cx, false);
    }
  }

  syncWatch(activeRoot, on, cx) {
    if (on || !activeRoot) {
      this.watchPending?.cancel();
      this.watchPending = null;
      this.watchRoot = null;
      return;
    }
    if (this.watchRoot === activeRoot) return;
    this.watchPending?.cancel();
    this.watchRoot = activeRoot;
    const target = activeRoot;
    cx.spawn(async (cx) => {
      try {
        while (this.watchRoot === target) {
          this.watchPending = watchFolder(target);
          const changed = await this.watchPending;
          if (changed.length && this.watchRoot === target) {
            this.nextScanAt = Date.now() + 250;
          }
        }
      } catch {
        if (this.watchRoot === target) this.watchRoot = null;
      }
    });
  }

  scan(cx, force = false) {
    if (checking() || (this.loading && !force)) return;
    const allSpaces = spaces();
    const allPanes = panes();
    this.loading = true;
    this.nextScanAt = Date.now() + 8000;

    cx.spawn(async (cx) => {
      try {
        const results = await Promise.all(
          allSpaces.map(async (sp) => {
            const cwd = spaceFolder(sp, allPanes);
            if (!cwd) return null;
            return scanSpaceRepo(sp, cwd);
          }),
        );

        const seenRoots = new Set();
        const items = [];
        let activeRoot = null;
        let activeOn = null;

        for (const r of results) {
          if (!r) continue;
          if (r.active) {
            activeRoot = r.root;
            activeOn = r.on;
          }
          if (!r.needsReview) continue;
          const rk = JSON.stringify([r.on, r.root]);
          if (seenRoots.has(rk)) continue;
          seenRoots.add(rk);
          items.push(r);
        }

        // Active space first, then uncommitted changes by file count, then unpushed commits.
        items.sort((a, b) => {
          if (a.active !== b.active) return a.active ? -1 : 1;
          if ((a.totalFiles > 0) !== (b.totalFiles > 0)) return a.totalFiles > 0 ? -1 : 1;
          if (a.totalFiles !== b.totalFiles) return b.totalFiles - a.totalFiles;
          return (b.ahead ?? 0) - (a.ahead ?? 0);
        });

        this.items = items;
        this.syncWatch(activeRoot, activeOn, cx);

        const summary = {
          repos: items.length,
          files: items.reduce((n, r) => n + r.totalFiles, 0),
          unpushed: items.reduce((n, r) => n + (r.ahead > 0 ? r.ahead : r.unpublished ? 1 : 0), 0),
        };
        const prev = shared("gruvbox.reviewCount");
        if (JSON.stringify(prev) !== JSON.stringify(summary)) {
          setShared("gruvbox.reviewCount", summary);
        }
      } finally {
        this.loading = false;
        this.nextScanAt = Date.now() + 8000;
        cx.notify();
      }
    });
  }

  openReview(item, file = null, fullScreen = false) {
    const targetFile = file ?? item.unstaged[0] ?? item.staged[0] ?? null;
    if (!item.active) {
      run("space.select", { id: item.spaceId });
    }
    const locKey = JSON.stringify({ cwd: item.cwd, on: item.on });
    if (targetFile) {
      setShared("gruvbox.editorOpen", {
        key: locKey,
        spaceId: item.spaceId,
        root: item.root,
        on: item.on,
        file: targetFile,
        at: Date.now(),
      });
    }

    const currentLayout = shared("layout");
    if (fullScreen) {
      openOverlay({
        mod: "gruvbox-git",
        kind: "dialog",
        frame: "none",
        width: 0.95,
        height: 0.91,
        props: {
          expanded: true,
          initialPath: targetFile?.path ?? null,
          initialScope: targetFile?.scope ?? null,
        },
      });
      return;
    }

    if (currentLayout === "gruvbox-studio") {
      run("layout.show", { id: "editor" });
    } else {
      run("layout.select", { stack: "panel-body", child: "git-review" });
      run("layout.show", { id: "panel" });
    }
  }

  openCommitComposer(item) {
    if (!item.active) run("space.select", { id: item.spaceId });
    if (shared("layout") === "gruvbox-studio") {
      run("layout.select", { stack: "sidebar", child: "scm" });
      run("layout.show", { id: "sidebar" });
      run("layout.show", { id: "editor" });
    } else {
      run("layout.select", { stack: "panel-body", child: "git-review" });
      run("layout.show", { id: "panel" });
    }
  }

  quickPush(item, cx) {
    if (this.pushing) return;
    this.pushing = item.root;
    const args = item.upstream ? ["push"] : ["push", "-u", "origin", item.branch];
    cx.spawn(async (cx) => {
      try {
        const r = await exec("git", args, { cwd: item.root, on: item.on, timeout: 120000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || "git push failed").trim());
        notify({
          title: item.upstream ? `Pushed ${item.spaceName}` : `Published ${item.branch}`,
          body: item.upstream ?? `origin/${item.branch}`,
          level: "success",
          timeout: 3400,
        });
        setShared("gruvbox.gitTick", Date.now());
      } catch (err) {
        notify({ title: `Push failed (${item.spaceName})`, body: String(err?.message ?? err), level: "error", timeout: 5000 });
      } finally {
        this.pushing = null;
        this.scan(cx, true);
        cx.notify();
      }
    });
    cx.notify();
  }

  isExpanded(item) {
    if (this.collapsed.has(item.spaceId)) return false;
    if (this.expanded.has(item.spaceId)) return true;
    return item.active && item.totalFiles > 0;
  }

  toggleExpand(item, cx) {
    if (this.isExpanded(item)) {
      this.expanded.delete(item.spaceId);
      this.collapsed.add(item.spaceId);
    } else {
      this.collapsed.delete(item.spaceId);
      this.expanded.add(item.spaceId);
    }
    cx.notify();
  }

  renderCard(item, t, cx) {
    const open = this.isExpanded(item);
    const hasFiles = item.totalFiles > 0;
    const isPushing = this.pushing === item.root;
    const files = [...item.staged, ...item.unstaged];
    const shownFiles = files.slice(0, 8);
    const extraCount = Math.max(0, files.length - shownFiles.length);

    return v_flex()
      .id(`rev-card-${item.spaceId}`)
      .flex_none()
      .rounded(8)
      .border_1()
      .border_color(item.active ? withAlpha(t.accent, "66") : t.border)
      .bg(item.active ? t.surface : withAlpha(t.surface, "99"))
      .overflow_hidden()
      // Card Header
      .child(
        h_flex()
          .id(`rev-head-${item.spaceId}`)
          .h(30)
          .px(8)
          .gap(6)
          .items_center()
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => {
            if (hasFiles) this.toggleExpand(item, cx);
            else this.openReview(item, null, false);
          })
          .when(hasFiles, (el) => el.child(icon(open ? "chevron-down" : "chevron-right", 11).text_color(t.dim)))
          .when(!hasFiles, (el) => el.child(div().size(6).rounded_full().flex_none().bg(t.ansi10 ?? t.done)))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(12)
              .font_semibold()
              .text_color(t.foreground)
              .child(item.spaceName),
          )
          .when(hasFiles, (el) =>
            el
              .child(
                h_flex()
                  .id(`rev-open-${item.spaceId}`)
                  .h(20)
                  .px(7)
                  .gap(4)
                  .flex_none()
                  .items_center()
                  .rounded(5)
                  .bg(withAlpha(t.accent, "26"))
                  .border_1()
                  .border_color(withAlpha(t.accent, "66"))
                  .text_size(10.5)
                  .font_semibold()
                  .text_color(t.accent)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.accent).text_color(t.background))
                  .tooltip("Review changes in Side-by-Side Diff")
                  .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    this.openReview(item, null, false);
                  })
                  .child(`Review · ${item.totalFiles}`),
              )
              .child(
                div()
                  .id(`rev-full-${item.spaceId}`)
                  .size(20)
                  .flex_none()
                  .flex()
                  .items_center()
                  .justify_center()
                  .rounded(4)
                  .text_color(t.dim)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.raised).text_color(t.accent))
                  .tooltip("Open Full-Screen Side-by-Side Diff")
                  .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    this.openReview(item, null, true);
                  })
                  .child(icon("expand", 11)),
              ),
          )
          .when(!hasFiles && (item.ahead > 0 || item.unpublished), (el) =>
            el.child(
              h_flex()
                .id(`rev-push-${item.spaceId}`)
                .h(20)
                .px(7)
                .gap(4)
                .flex_none()
                .items_center()
                .rounded(5)
                .bg(withAlpha(item.unpublished ? t.ansi14 ?? t.accent : t.ansi10 ?? t.done, "24"))
                .border_1()
                .border_color(withAlpha(item.unpublished ? t.ansi14 ?? t.accent : t.ansi10 ?? t.done, "66"))
                .text_size(10.5)
                .font_semibold()
                .text_color(item.unpublished ? t.ansi14 ?? t.accent : t.ansi10 ?? t.done)
                .cursor_pointer()
                .hover((s) => s.bg(t.ansi10 ?? t.done).text_color(t.background))
                .tooltip(item.upstream ? `Push ${item.ahead} commit(s) to ${item.upstream}` : `Publish ${item.branch} to origin`)
                .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  this.quickPush(item, cx);
                })
                .child(icon("push", 11))
                .child(isPushing ? "Pushing…" : item.unpublished ? "Publish" : `Push ↑${item.ahead}`),
            ),
          ),
      )
      // Sub-metadata row: branch, +add -del, staged, ahead
      .child(
        h_flex()
          .px(9)
          .pb(6)
          .gap(7)
          .items_center()
          .text_size(10.5)
          .child(
            h_flex()
              .gap(3)
              .min_w(0)
              .flex_initial()
              .items_center()
              .text_color(t.ansi14 ?? t.muted)
              .child(icon("branch", 10.5))
              .child(div().truncate().max_w(105).child(item.branch)),
          )
          .when(item.totalAdd > 0, (el) => el.child(div().flex_none().text_color(t.ansi10 ?? t.done).child(`+${item.totalAdd}`)))
          .when(item.totalDel > 0, (el) => el.child(div().flex_none().text_color(t.ansi9 ?? t.ansi1).child(`−${item.totalDel}`)))
          .when(item.staged.length > 0, (el) =>
            el.child(div().flex_none().text_color(t.accent).child(`${item.staged.length} staged`)),
          )
          .when(hasFiles && item.ahead > 0, (el) =>
            el.child(div().flex_none().text_color(t.ansi10 ?? t.done).child(`↑${item.ahead}`)),
          )
          .when(!hasFiles && item.ahead > 0, (el) =>
            el.child(div().flex_none().text_color(t.muted).child(`${item.ahead} commit${item.ahead === 1 ? "" : "s"} unpushed`)),
          ),
      )
      // Expanded changed files
      .when(open && hasFiles, (el) =>
        el.child(
          v_flex()
            .border_t(1)
            .border_color(withAlpha(t.border, "aa"))
            .bg(withAlpha(t.background, "aa"))
            .py(3)
            .px(4)
            .gap(1)
            .children(
              shownFiles.map((f) => {
                const st = statusMeta(f.status, t);
                const parts = f.path.split("/");
                const name = parts.pop();
                const dir = parts.length ? parts.join("/") + "/" : "";
                return h_flex()
                  .id(`rev-f-${item.spaceId}-${f.scope}-${f.path}`)
                  .h(23)
                  .px(6)
                  .gap(5)
                  .items_center()
                  .rounded(5)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_click((e) => this.openReview(item, f, e.click_count === 2))
                  .child(div().w(11).flex_none().text_center().text_size(10).font_bold().text_color(st.color).child(st.label))
                  .child(div().flex_initial().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(name))
                  .when(Boolean(dir), (d) =>
                    d.child(div().flex_1().min_w(0).truncate().text_size(10).text_color(t.dim).child(dir)),
                  )
                  .when(!dir, (d) => d.child(div().flex_1()))
                  .when(f.scope === "staged", (d) =>
                    d.child(div().px(3).rounded(3).bg(withAlpha(t.ansi10 ?? t.done, "24")).text_size(9).font_semibold().text_color(t.ansi10 ?? t.done).child("S")),
                  )
                  .when(f.add > 0, (d) => d.child(div().flex_none().text_size(10).text_color(t.ansi10 ?? t.done).child(`+${f.add}`)))
                  .when(f.del > 0, (d) => d.child(div().flex_none().text_size(10).text_color(t.ansi9 ?? t.ansi1).child(`−${f.del}`)));
              }),
            )
            .when(extraCount > 0, (c) =>
              c.child(
                div()
                  .id(`rev-more-${item.spaceId}`)
                  .px(8)
                  .py(3)
                  .text_size(10.5)
                  .text_color(t.accent)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_click(() => this.openReview(item, null, false))
                  .child(`+${extraCount} more files — open diff →`),
              ),
            )
            .child(
              h_flex()
                .px(6)
                .pt(3)
                .pb(2)
                .gap(5)
                .items_center()
                .justify_between()
                .child(
                  h_flex()
                    .id(`rev-ai-${item.spaceId}`)
                    .h(21)
                    .px(7)
                    .gap(4)
                    .items_center()
                    .rounded(5)
                    .bg(withAlpha(t.ansi14 ?? t.accent, "22"))
                    .border_1()
                    .border_color(withAlpha(t.ansi14 ?? t.accent, "66"))
                    .text_size(10)
                    .font_semibold()
                    .text_color(t.ansi14 ?? t.accent)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.ansi14 ?? t.accent).text_color(t.background))
                    .tooltip(`Launch ${(REVIEW_PRESETS[activeWorkflow().reviewAgent] ?? REVIEW_PRESETS["opencode-opus"]).label} pre-commit code review`)
                    .on_click(() => launchAIReview(item))
                    .child(svg("mods/gruvbox-workflow/sparkle.svg").size(10.5))
                    .child(`AI Review (${(REVIEW_PRESETS[activeWorkflow().reviewAgent] ?? REVIEW_PRESETS["opencode-opus"]).short})`),
                )
                .child(
                  h_flex()
                    .id(`rev-commit-cta-${item.spaceId}`)
                    .h(21)
                    .px(7)
                    .gap(4)
                    .items_center()
                    .rounded(5)
                    .bg(t.raised)
                    .text_size(10)
                    .font_medium()
                    .text_color(t.muted)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.selected).text_color(t.foreground))
                    .on_click(() => this.openCommitComposer(item))
                    .child(icon("push", 10))
                    .child("Commit & Push →"),
                ),
            ),
        ),
      );
  }

  render(cx) {
    const t = theme();
    if (!checking()) {
      const tickVal = shared("gruvbox.gitTick") ?? 0;
      const spaceSig = spaces()
        .map((s) => `${s.id}:${s.active}:${s.folder}:${s.branch}`)
        .join("|");
      if (tickVal !== this.lastTick) {
        this.lastTick = tickVal;
        this.scan(cx, true);
      } else if (spaceSig !== this.lastSpaceSig) {
        this.lastSpaceSig = spaceSig;
        this.scan(cx, false);
      }
    }

    const root = layout();
    const sidebar = findNode(root, "sidebar");
    const width = sidebar?.size?.px ?? 280;
    const narrow = width < 160;
    const totalFiles = this.items.reduce((n, r) => n + r.totalFiles, 0);
    const totalRepos = this.items.length;

    // Compact rail mode when sidebar is folded in Gruvbox Workbench
    if (narrow) {
      return v_flex()
        .id("review-rail")
        .size_full()
        .items_center()
        .pt(10)
        .gap(6)
        .child(
          div()
            .id("review-rail-btn")
            .relative()
            .size(32)
            .rounded(8)
            .flex()
            .items_center()
            .justify_center()
            .bg(totalRepos > 0 ? withAlpha(t.accent, "22") : "#00000000")
            .text_color(totalRepos > 0 ? t.accent : t.dim)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip(totalRepos > 0 ? `Needs Review: ${totalRepos} repo(s), ${totalFiles} file(s)` : "Needs Review: all clean")
            .on_click(() => {
              if (this.items[0]) this.openReview(this.items[0], null, false);
              else run("layout.resize", { id: "sidebar", px: 284 });
            })
            .child(icon("review", 16))
            .when(totalRepos > 0, (el) =>
              el.child(
                div()
                  .absolute()
                  .top(-3)
                  .right(-3)
                  .min_w(15)
                  .h(15)
                  .px(3)
                  .rounded(8)
                  .flex()
                  .items_center()
                  .justify_center()
                  .bg(t.accent)
                  .text_size(9.5)
                  .font_bold()
                  .text_color(t.background)
                  .child(String(totalFiles || totalRepos)),
              ),
            ),
        );
    }

    return v_flex()
      .id("gruvbox-needs-review")
      .size_full()
      .min_h(0)
      .text_size(12.5)
      .text_color(t.foreground)
      // Section header
      .child(
        h_flex()
          .h(30)
          .flex_none()
          .mx(8)
          .mt(4)
          .px(8)
          .gap(6)
          .items_center()
          .child(icon("review", 13).text_color(totalRepos > 0 ? t.accent : t.dim))
          .child(div().text_size(11.5).font_medium().text_color(totalRepos > 0 ? t.foreground : t.dim).child("Needs Review"))
          .when(totalRepos > 0, (el) =>
            el.child(
              div()
                .px(5)
                .h(16)
                .flex()
                .items_center()
                .rounded(8)
                .bg(withAlpha(t.accent, "28"))
                .text_size(10)
                .font_bold()
                .text_color(t.accent)
                .child(totalFiles > 0 ? `${totalFiles}` : `↑${this.items.reduce((n, r) => n + r.ahead, 0) || totalRepos}`),
            ),
          )
          .child(div().flex_1())
          .child(
            h_flex()
              .id("rev-wf-btn")
              .h(20)
              .px(6)
              .gap(4)
              .items_center()
              .rounded(5)
              .bg(t.surface)
              .border_1()
              .border_color(t.border)
              .text_size(10)
              .font_medium()
              .text_color(t.ansi14 ?? t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip("Configure Coding & AI Review agents (swap OpenCode Claude Opus ⇄ Antigravity)")
              .on_click(() => openOverlay({ mod: "gruvbox-workflow", kind: "dialog", width: 680, height: 530 }))
              .child(svg("mods/gruvbox-workflow/sparkle.svg").size(10))
              .child((REVIEW_PRESETS[activeWorkflow().reviewAgent] ?? REVIEW_PRESETS["opencode-opus"]).short),
          )
          .child(
            div()
              .id("rev-refresh-btn")
              .size(22)
              .flex()
              .items_center()
              .justify_center()
              .rounded(6)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip("Rescan all spaces for changes to review")
              .on_click((_e, cx) => this.scan(cx, true))
              .child(icon("refresh", 12)),
          ),
      )
      // Scrollable review cards
      .child(
        div()
          .flex_1()
          .min_h(0)
          .relative()
          .child(
            v_flex()
              .id("rev-list-scroll")
              .absolute()
              .inset_0()
              .overflow_y_scroll()
              .px(10)
              .pb(8)
              .pt(2)
              .gap(7)
              .children(this.items.map((item) => this.renderCard(item, t, cx)))
              .when(!this.items.length, (el) =>
                el.child(
                  h_flex()
                    .px(8)
                    .py(10)
                    .gap(8)
                    .items_center()
                    .rounded(8)
                    .bg(withAlpha(t.surface, "66"))
                    .child(icon("check", 14).text_color(t.ansi10 ?? t.done))
                    .child(
                      v_flex()
                        .gap(1)
                        .child(div().text_size(12).font_medium().text_color(t.muted).child(this.loading ? "Scanning spaces…" : "All caught up"))
                        .child(div().text_size(10.5).text_color(t.dim).child("No unreviewed edits or unpushed commits")),
                    ),
                ),
              ),
          )
          .child(Scrollbar.vertical("rev-list-scroll").absolute().inset_0()),
      );
  }
}
