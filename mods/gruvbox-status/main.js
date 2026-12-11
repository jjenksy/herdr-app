// Sleek 24px VS Code-inspired Gruvbox Dark Hard bottom status bar.
// Shows live Git branch, ahead/behind, staged/changed count, agent telemetry, and active folder.

import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, panes, agents, focused, shared, theme, home, run, openOverlay, layout } from "herdr";

const SHORT_AGENT = {
  claude: "claude",
  "opencode-opus": "Opus",
  "opencode-sonnet": "Sonnet",
  "opencode-default": "OpenCode",
  custom: "Custom",
};

function shortPath(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

export default class GruvboxStatus extends View {
  toggleGitPanel() {
    const currentLayout = shared("layout");
    if (currentLayout === "gruvbox-studio") {
      run("layout.select", { stack: "sidebar", child: "scm" });
      run("layout.show", { id: "sidebar" });
      run("layout.show", { id: "editor" });
      return;
    }
    const root = layout();
    const panel = findNode(root, "panel");
    const body = findNode(root, "panel-body");
    const open = panel && !panel.hidden && body?.active === "git-review";
    if (open) {
      run("layout.hide", { id: "panel" });
    } else {
      run("layout.select", { stack: "panel-body", child: "git-review" });
      run("layout.show", { id: "panel" });
    }
  }

  openFullDiff() {
    if (shared("layout") === "gruvbox-studio") {
      run("layout.select", { stack: "sidebar", child: "scm" });
      run("layout.show", { id: "sidebar" });
      run("layout.show", { id: "editor" });
      return;
    }
    openOverlay({
      mod: "gruvbox-git",
      kind: "dialog",
      frame: "none",
      width: 0.95,
      height: 0.91,
      props: { expanded: true },
    });
  }

  toggleGruvboxLayout() {
    const isStudio = shared("layout") === "gruvbox-studio";
    run("layout.switch", { name: isStudio ? "gruvbox-hard" : "gruvbox-studio" });
  }

  render() {
    const t = theme();
    const space = spaces().find((s) => s.active);
    const f = focused();
    const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
    const on =
      f?.pane === null
        ? f.terminal?.includes("/")
          ? f.terminal.split("/")[0]
          : null
        : space?.machine ?? null;
    const cwd = pane?.cwd || f?.cwd || space?.folder || "";
    const locKey = JSON.stringify({ cwd: cwd || null, on });

    const summary = shared("gruvbox.gitSummary");
    const git = summary && summary.key === locKey ? summary.info : null;
    const branch = git?.branch || pane?.branch || space?.branch || null;
    const review = shared("gruvbox.reviewCount");
    const reviewRepos = review?.repos ?? 0;
    const reviewFiles = review?.files ?? 0;
    const wf = shared("gruvbox.workflow") ?? {};
    const codingShort = SHORT_AGENT[wf.codingAgent] ?? "claude";
    const reviewShort = SHORT_AGENT[wf.reviewAgent] ?? "claude";

    const allAgents = agents();
    const blocked = allAgents.filter((a) => a.status === "blocked").length;
    const working = allAgents.filter((a) => a.status === "working").length;
    const done = allAgents.filter((a) => a.status === "done").length;

    const chip = (id, tip, onClick, content) =>
      h_flex()
        .id(id)
        .h_full()
        .px(8)
        .gap(5)
        .flex_none()
        .items_center()
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(tip)
        .on_click(onClick)
        .child(content);

    return h_flex()
      .id("gruvbox-status-bar")
      .size_full()
      .px(6)
      .gap(2)
      .items_center()
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(11)
      .text_color(t.muted)
      // Remote machine badge (if any)
      .when(Boolean(on), (el) =>
        el.child(
          h_flex()
            .h(18)
            .px(7)
            .mr(4)
            .items_center()
            .rounded(4)
            .bg(t.accent + "26")
            .text_color(t.accent)
            .font_semibold()
            .child(on),
        ),
      )
      // Git branch pill
      .when(Boolean(branch), (el) =>
        el.child(
          chip(
            "st-branch",
            "Toggle Git Review panel",
            () => this.toggleGitPanel(),
            h_flex()
              .gap(5)
              .items_center()
              .child(svg("mods/gruvbox-tabs/git-branch.svg").size(12).flex_none().text_color(t.ansi14 ?? t.accent))
              .child(div().max_w(180).truncate().font_medium().text_color(t.foreground).child(branch)),
          ),
        ),
      )
      // Ahead / Behind
      .when(Boolean(git && (git.ahead > 0 || git.behind > 0)), (el) =>
        el.child(
          chip(
            "st-sync",
            "Open Full Git Diff Workbench to Pull / Push",
            () => this.openFullDiff(),
            h_flex()
              .gap(5)
              .items_center()
              .when(git.ahead > 0, (h) => h.child(div().text_color(t.ansi10 ?? t.done).font_medium().child(`↑${git.ahead}`)))
              .when(git.behind > 0, (h) => h.child(div().text_color(t.blocked).font_medium().child(`↓${git.behind}`))),
          ),
        ),
      )
      // Changed / Staged count
      .when(Boolean(git), (el) =>
        el.child(
          chip(
            "st-changes",
            "Open Full Side-by-Side Git Diff Workbench",
            () => this.openFullDiff(),
            git.changes > 0
              ? h_flex()
                  .gap(5)
                  .items_center()
                  .child(div().size(6).rounded_full().bg(t.accent))
                  .child(
                    div()
                      .text_color(t.accent)
                      .font_medium()
                      .child(
                        git.staged > 0
                          ? `${git.staged} staged · ${git.unstaged} changed`
                          : `${git.changes} ${git.changes === 1 ? "change" : "changes"}`,
                      ),
                  )
              : div().text_color(t.dim).child("Clean"),
          ),
        ),
      )
      // Cross-space Needs Review indicator
      .when(reviewRepos > 0, (el) =>
        el.child(
          chip(
            "st-needs-review",
            `${reviewRepos} repo(s) need review before commit & push`,
            () => {
              if (shared("layout") === "gruvbox-studio") {
                run("layout.select", { stack: "sidebar", child: "cockpit" });
                run("layout.show", { id: "sidebar" });
              } else {
                run("layout.show", { id: "sidebar" });
              }
            },
            h_flex()
              .gap(5)
              .items_center()
              .child(svg("mods/gruvbox-review/icons/review.svg").size(12).flex_none().text_color(t.accent))
              .child(
                div()
                  .text_color(t.accent)
                  .font_medium()
                  .child(
                    reviewFiles > 0
                      ? `Needs review: ${reviewRepos} ${reviewRepos === 1 ? "repo" : "repos"} · ${reviewFiles} ${reviewFiles === 1 ? "file" : "files"}`
                      : `Ready to push: ${reviewRepos} ${reviewRepos === 1 ? "repo" : "repos"}`,
                  ),
              ),
          ),
        ),
      )
      .child(div().flex_1())
      // Live Agent Telemetry
      .when(allAgents.length > 0, (el) =>
        el.child(
          chip(
            "st-agents",
            "Jump to next agent",
            () => run("agent.next"),
            h_flex()
              .gap(8)
              .items_center()
              .when(blocked > 0, (h) =>
                h.child(
                  h_flex()
                    .gap(4)
                    .items_center()
                    .text_color(t.blocked)
                    .font_semibold()
                    .child(div().size(6).rounded_full().bg(t.blocked))
                    .child(`${blocked} needs you`),
                ),
              )
              .when(working > 0, (h) =>
                h.child(
                  h_flex()
                    .gap(4)
                    .items_center()
                    .text_color(t.working)
                    .child(svg("mods/workspace-chrome/spinner.svg").size(10.5).text_color(t.working).spin(900))
                    .child(`${working} working`),
                ),
              )
              .when(done > 0, (h) =>
                h.child(
                  h_flex()
                    .gap(4)
                    .items_center()
                    .text_color(t.done)
                    .child(div().size(6).rounded_full().bg(t.done))
                    .child(`${done} done`),
                ),
              )
              .when(blocked === 0 && working === 0 && done === 0, (h) =>
                h.child(div().text_color(t.dim).child(`${allAgents.length} idle`)),
              ),
          ),
        ),
      )
      // Active folder path
      .when(Boolean(cwd), (el) =>
        el.child(
          div()
            .px(8)
            .max_w(320)
            .truncate()
            .text_color(t.dim)
            .child(shortPath(cwd)),
        ),
      )
      // Active workflow pill (click to configure or swap Coding ⇄ Review agents)
      .child(
        chip(
          "st-workflow",
          `Coding: ${codingShort} · AI Review: ${reviewShort} — click to swap or configure`,
          () => openOverlay({ mod: "gruvbox-workflow", kind: "dialog", width: 680, height: 530 }),
          h_flex()
            .gap(5)
            .items_center()
            .child(svg("mods/gruvbox-workflow/sparkle.svg").size(11.5).flex_none().text_color(t.ansi14 ?? t.accent))
            .child(div().text_color(t.muted).child(`Code: ${codingShort}`))
            .child(div().text_color(t.dim).child("·"))
            .child(div().text_color(t.ansi14 ?? t.accent).font_medium().child(`Rev: ${reviewShort}`)),
        ),
      )
      // One-click switch between Gruvbox Workbench (terminal-first) and Gruvbox Studio (VS Code IDE)
      .child(
        chip(
          "st-layout-mode",
          shared("layout") === "gruvbox-studio"
            ? "Switch to Gruvbox Workbench (terminal-first + side diff)"
            : "Switch to Gruvbox Studio (VS Code activity bar + full diff editor)",
          () => this.toggleGruvboxLayout(),
          h_flex()
            .gap(4)
            .items_center()
            .text_color(t.accent)
            .font_medium()
            .child(shared("layout") === "gruvbox-studio" ? "Studio ⇄ Workbench" : "Workbench ⇄ Studio"),
        ),
      );
  }
}
