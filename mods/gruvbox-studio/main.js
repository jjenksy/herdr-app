// Gruvbox Studio Chrome: VS Code-inspired Titlebar (Space/Project tabs + Open Folder),
// Activity Bar (Source Control / Files / Agents / Terminal / Settings), and Bottom Terminal Panel Header.

import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  spaces,
  panes,
  agents,
  focused,
  layout,
  theme,
  window,
  props,
  shared,
  run,
  pickFolder,
  openOverlay,
} from "herdr";

const I = (name, size = 18) => svg(`mods/gruvbox-studio/${name}.svg`).size(size).flex_none();

const AGENT_CFG = {
  claude: { short: "claude", label: "Claude Code", argv: ["claude"] },
  "opencode-opus": { short: "Opus", label: "OpenCode · Claude Opus", argv: ["opencode", "-m", "github-copilot/claude-opus-5.5"] },
  "opencode-sonnet": { short: "Sonnet", label: "OpenCode · Claude Sonnet", argv: ["opencode", "-m", "github-copilot/claude-sonnet-5.5"] },
  "opencode-default": { short: "OpenCode", label: "OpenCode", argv: ["opencode"] },
  custom: { short: "Custom", label: "Custom CLI", argv: [] },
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

function launchCodingAgent() {
  const wf = shared("gruvbox.workflow") ?? {};
  const id = wf.codingAgent ?? "claude";
  const preset = AGENT_CFG[id] ?? AGENT_CFG.claude;
  let argv = id === "custom" ? splitCmd(wf.customCodingCmd) : [...preset.argv];
  if (!argv.length) argv = ["claude"];
  const sp = spaces().find((s) => s.active);
  const f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const folder = pane?.cwd || f?.cwd || sp?.folder || null;
  run("tab.new", {
    ...(sp ? { space: sp.id } : {}),
    ...(folder ? { folder } : {}),
    name: preset.short,
    argv,
    focus: true,
  });
  run("layout.show", { id: "terminal-panel" });
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function cleanTitle(s) {
  return (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
}

function tabLabel(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = cleanTitle(lead.title);
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling =
    live &&
    live !== lead.terminal &&
    live !== prog &&
    !path &&
    !live.includes("@") &&
    live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

export default class GruvboxStudio extends View {
  init() {
    this.part = props()?.part ?? "titlebar";
  }

  openFolder(cx) {
    cx.spawn(async () => {
      try {
        const folder = await pickFolder({ prompt: "Open Project Folder" });
        if (folder) run("space.new", { folder });
      } catch {}
    });
  }

  selectSidebar(viewId) {
    const root = layout();
    const sidebar = findNode(root, "sidebar");
    const visible = Boolean(sidebar && !sidebar.hidden);
    const active = sidebar?.active ?? "cockpit";

    if (visible && active === viewId) {
      run("layout.hide", { id: "sidebar" });
      return;
    }
    run("layout.select", { stack: "sidebar", child: viewId });
    run("layout.show", { id: "sidebar" });
  }

  toggleTerminalPanel() {
    const root = layout();
    const term = findNode(root, "terminal-panel");
    const editor = findNode(root, "editor");
    if (term?.hidden) {
      run("layout.show", { id: "terminal-panel" });
    } else {
      if (editor?.hidden) run("layout.show", { id: "editor" });
      run("layout.hide", { id: "terminal-panel" });
    }
  }

  toggleMaximizeTerminal() {
    const root = layout();
    const editor = findNode(root, "editor");
    if (editor?.hidden) {
      run("layout.show", { id: "editor" });
    } else {
      run("layout.show", { id: "terminal-panel" });
      run("layout.hide", { id: "editor" });
    }
  }

  renderTitlebar(t, cx) {
    const w = window() ?? {};
    const allSpaces = spaces();
    const root = layout();
    const term = findNode(root, "terminal-panel");
    const editor = findNode(root, "editor");
    const stop = (_e, cx) => cx.stop_propagation();
    const leftPad = w.platform === "macos" && w.titlebar === "none" && !w.fullscreen ? 78 : 12;

    const pillBtn = (id, active, iconEl, text, tip, onClick) =>
      h_flex()
        .id(id)
        .h(26)
        .px(8)
        .gap(5)
        .flex_none()
        .items_center()
        .rounded(6)
        .border_1()
        .border_color(active ? t.accent + "77" : t.border)
        .bg(active ? t.selected : t.surface)
        .text_size(11.5)
        .font_medium()
        .text_color(active ? t.foreground : t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(tip)
        .on_mouse_down("left", stop)
        .on_click(onClick)
        .child(iconEl)
        .when(Boolean(text), (el) => el.child(text));

    return h_flex()
      .id("studio-titlebar")
      .size_full()
      .pl(leftPad)
      .pr(10)
      .gap(6)
      .items_center()
      .bg(t.chrome)
      .border_b(1)
      .border_color(t.border)
      // Project / Space tabs
      .child(
        h_flex()
          .id("studio-spaces")
          .flex_initial()
          .min_w(0)
          .h_full()
          .gap(3)
          .items_center()
          .overflow_x_scroll()
          .children(
            allSpaces.map((sp) =>
              h_flex()
                .id(`sp-tab-${sp.id}`)
                .relative()
                .h(28)
                .px(10)
                .gap(6)
                .flex_none()
                .items_center()
                .rounded(6)
                .border_1()
                .border_color(sp.active ? t.border : "#00000000")
                .bg(sp.active ? t.background : "#00000000")
                .text_size(12.5)
                .text_color(sp.active ? t.foreground : t.muted)
                .cursor_pointer()
                .when(!sp.active, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
                .on_mouse_down("left", stop)
                .on_click(() => run("space.select", { id: sp.id }))
                .on_mouse_down("right", (_e, cx) => {
                  cx.stop_propagation();
                  openOverlay({ mod: "sheet-side", kind: "popup", width: 200, height: 220, props: { menu: "space", space: sp.id } });
                })
                .when(sp.active, (el) => el.child(div().absolute().top(0).left(8).right(8).h(2).rounded_b(2).bg(t.accent)))
                .when(sp.status === "working", (el) =>
                  el.child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900)),
                )
                .when(sp.status === "blocked" || sp.status === "done", (el) =>
                  el.child(div().size(6).rounded_full().flex_none().bg(t[sp.status])),
                )
                .child(div().max_w(150).truncate().when(sp.active, (d) => d.font_medium()).child(sp.name))
                .when(Boolean(sp.branch), (el) =>
                  el.child(div().max_w(90).truncate().text_size(10.5).text_color(t.ansi14 ?? t.dim).child(sp.branch)),
                ),
            ),
          ),
      )
      // Open Folder button
      .child(
        div()
          .id("studio-open-folder")
          .size(26)
          .flex_none()
          .flex()
          .items_center()
          .justify_center()
          .rounded(6)
          .text_color(t.muted)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.accent))
          .tooltip("Open project folder as new Space")
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => this.openFolder(cx))
          .child(I("folder-plus", 15)),
      )
      .child(div().flex_1())
      // One-click Main Coding Agent launcher (follows active workflow setting)
      .child(
        (() => {
          const wf = shared("gruvbox.workflow") ?? {};
          const preset = AGENT_CFG[wf.codingAgent] ?? AGENT_CFG.claude;
          return pillBtn(
            "studio-launch-coding",
            false,
            svg("mods/gruvbox-workflow/sparkle.svg").size(12.5).text_color(t.accent),
            `+ ${preset.short}`,
            `Launch ${preset.label} coding session (click status bar to swap)`,
            () => launchCodingAgent(),
          );
        })(),
      )
      // Right quick controls
      .child(
        pillBtn(
          "studio-toggle-editor",
          !editor?.hidden,
          I("scm", 13.5),
          "Diff",
          editor?.hidden ? "Show Diff Editor" : "Hide Diff Editor",
          () => {
            if (editor?.hidden) run("layout.show", { id: "editor" });
            else {
              run("layout.show", { id: "terminal-panel" });
              run("layout.hide", { id: "editor" });
            }
          },
        ),
      )
      .child(
        pillBtn(
          "studio-toggle-term",
          !term?.hidden,
          I("terminal", 13.5),
          "Terminal",
          term?.hidden ? "Show Terminal Panel" : "Hide Terminal Panel",
          () => this.toggleTerminalPanel(),
        ),
      )
      .child(
        h_flex()
          .id("studio-palette")
          .h(26)
          .px(9)
          .gap(6)
          .flex_none()
          .items_center()
          .rounded(6)
          .bg(t.surface)
          .border_1()
          .border_color(t.border)
          .text_size(11.5)
          .text_color(t.dim)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Command Palette")
          .on_mouse_down("left", stop)
          .on_click(() => run("app.palette"))
          .child("Commands")
          .child(div().text_size(10.5).text_color(t.muted).child("⌘⇧P")),
      );
  }

  renderActivityBar(t) {
    const root = layout();
    const sidebar = findNode(root, "sidebar");
    const term = findNode(root, "terminal-panel");
    const visible = Boolean(sidebar && !sidebar.hidden);
    const active = visible ? sidebar?.active ?? "cockpit" : null;

    const space = spaces().find((s) => s.active);
    const f = focused();
    const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
    const on =
      f?.pane === null
        ? f.terminal?.includes("/")
          ? f.terminal.split("/")[0]
          : null
        : space?.machine ?? null;
    const locKey = JSON.stringify({ cwd: pane?.cwd || f?.cwd || space?.folder || null, on });
    const summary = shared("gruvbox.gitSummary");
    const changeCount = summary && summary.key === locKey ? summary.info?.changes ?? 0 : 0;

    const review = shared("gruvbox.reviewCount");
    const reviewRepos = review?.repos ?? 0;
    const reviewFiles = review?.files ?? 0;

    const allAgents = agents();
    const blockedCount = allAgents.filter((a) => a.status === "blocked").length;

    const cockpitBadge = blockedCount > 0 ? blockedCount : reviewFiles > 0 ? reviewFiles : reviewRepos > 0 ? reviewRepos : null;
    const cockpitColor = blockedCount > 0 ? t.blocked : t.accent;

    const actBtn = (id, iconName, tip, isActive, badge, badgeColor, onClick) =>
      div()
        .id(id)
        .relative()
        .w_full()
        .h(44)
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .text_color(isActive ? t.foreground : t.dim)
        .hover((s) => s.text_color(t.foreground).bg(t.hover))
        .tooltip(tip)
        .on_click(onClick)
        .when(isActive, (el) => el.child(div().absolute().right(0).top(8).bottom(8).w(2.5).rounded_l(2).bg(t.accent)))
        .child(I(iconName, 20))
        .when(Boolean(badge), (el) =>
          el.child(
            div()
              .absolute()
              .top(7)
              .right(6)
              .min_w(16)
              .h(15)
              .px(4)
              .rounded(8)
              .flex()
              .items_center()
              .justify_center()
              .bg(badgeColor)
              .text_size(9.5)
              .font_bold()
              .text_color(t.background)
              .child(String(badge)),
          ),
        );

    return v_flex()
      .id("studio-activity")
      .size_full()
      .py(4)
      .items_center()
      .bg(t.chrome)
      .border_l(1)
      .border_color(t.border)
      .child(
        actBtn(
          "act-cockpit",
          "cockpit",
          "Review Cockpit (Spaces, Agents & Needs Review)",
          active === "cockpit",
          cockpitBadge,
          cockpitColor,
          () => this.selectSidebar("cockpit"),
        ),
      )
      .child(actBtn("act-scm", "scm", "Source Control (Stage, Commit & Push)", active === "scm", changeCount > 0 ? changeCount : null, t.accent, () => this.selectSidebar("scm")))
      .child(actBtn("act-files", "files", "File Explorer", active === "files", null, t.accent, () => this.selectSidebar("files")))
      .child(div().flex_1())
      .child(actBtn("act-term", "terminal", term?.hidden ? "Show Terminal" : "Hide Terminal", !term?.hidden, null, t.accent, () => this.toggleTerminalPanel()))
      .child(
        div()
          .id("act-settings")
          .w_full()
          .h(40)
          .flex()
          .items_center()
          .justify_center()
          .cursor_pointer()
          .text_color(t.dim)
          .hover((s) => s.text_color(t.foreground).bg(t.hover))
          .tooltip("Herdr Settings")
          .on_click(() => run("app.settings"))
          .child(svg("mods/workspace-chrome/settings.svg").size(18)),
      );
  }

  renderPanelHeader(t) {
    const space = spaces().find((s) => s.active);
    const tabs = space?.tabs ?? [];
    const allPanes = panes();
    const root = layout();
    const editorHidden = Boolean(findNode(root, "editor")?.hidden);
    const focusedPane = focused()?.pane;

    const iconBtn = (id, iconEl, tip, onClick) =>
      div()
        .id(id)
        .size(24)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(5)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(tip)
        .on_click(onClick)
        .child(iconEl);

    return h_flex()
      .id("studio-term-header")
      .size_full()
      .px(10)
      .gap(6)
      .items_center()
      .bg(t.surface)
      .border_b(1)
      .border_color(t.border)
      .child(div().flex_none().text_size(10.5).font_semibold().text_color(t.accent).mr(4).child("TERMINAL"))
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .h_full()
          .gap(3)
          .items_center()
          .overflow_x_scroll()
          .children(
            tabs.map((tab) => {
              const lead = allPanes.find((p) => p.tab === tab.id && p.program?.agent) ?? allPanes.find((p) => p.tab === tab.id);
              const prog = lead?.program;
              const name = tabLabel(tab, lead);
              return h_flex()
                .id(`tp-tab-${tab.id}`)
                .h(24)
                .px(8)
                .gap(6)
                .flex_none()
                .items_center()
                .rounded(5)
                .cursor_pointer()
                .bg(tab.active ? t.background : "#00000000")
                .border_1()
                .border_color(tab.active ? t.border : "#00000000")
                .text_size(12)
                .text_color(tab.active ? t.foreground : t.muted)
                .when(!tab.active, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
                .on_mouse_down("left", (e) => {
                  if (e.click_count === 2) run("tab.rename", { id: tab.id });
                  else run("tab.select", { id: tab.id });
                })
                .on_mouse_down("right", (_e, cx) => {
                  cx.stop_propagation();
                  if (space) openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: tab.id, space: space.id } } });
                })
                .when(Boolean(prog?.icon), (el) =>
                  el.child(prog.tint ? svg(prog.icon).size(13).text_color(tab.active ? t.foreground : t.muted) : image(prog.icon).size(13)),
                )
                .child(div().max_w(140).truncate().child(name))
                .when(tab.status === "working", (el) =>
                  el.child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900)),
                )
                .when(tab.status === "blocked" || tab.status === "done", (el) =>
                  el.child(div().size(6).rounded_full().flex_none().bg(t[tab.status])),
                )
                .when(tab.active, (el) =>
                  el.child(
                    div()
                      .id(`tp-close-${tab.id}`)
                      .p(2)
                      .rounded(3)
                      .text_color(t.dim)
                      .hover((s) => s.bg(t.raised).text_color(t.foreground))
                      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                      .on_click((_e, cx) => {
                        cx.stop_propagation();
                        run("tab.close", { id: tab.id });
                      })
                      .child(svg("mods/pane/close.svg").size(10)),
                  ),
                );
            }),
          ),
      )
      .child(
        iconBtn("tp-new", svg("mods/workspace-chrome/plus.svg").size(14), "New terminal / agent", () =>
          openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }),
        ),
      )
      .child(
        iconBtn("tp-split-r", svg("mods/pane/split-right.svg").size(13.5), "Split terminal right", () =>
          run("pane.split", focusedPane ? { direction: "right", pane: focusedPane } : { direction: "right" }),
        ),
      )
      .child(
        iconBtn("tp-split-d", svg("mods/pane/split-down.svg").size(13.5), "Split terminal down", () =>
          run("pane.split", focusedPane ? { direction: "down", pane: focusedPane } : { direction: "down" }),
        ),
      )
      .child(
        iconBtn(
          "tp-max",
          I(editorHidden ? "chevron-down" : "chevron-up", 13.5),
          editorHidden ? "Restore Diff Editor" : "Maximize Terminal",
          () => this.toggleMaximizeTerminal(),
        ),
      )
      .child(
        iconBtn("tp-hide", svg("mods/pane/close.svg").size(12.5), "Hide Terminal Panel", () => this.toggleTerminalPanel()),
      );
  }

  render(cx) {
    const t = theme();
    if (this.part === "activity") return this.renderActivityBar(t);
    if (this.part === "panel-header") return this.renderPanelHeader(t);
    return this.renderTitlebar(t, cx);
  }
}
