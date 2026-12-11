import { View, div, svg, image, PathBuilder, Background } from "gpui-kit";
import { Button, h_flex, v_flex, ScrollHandle } from "gpui-base";
import {
  spaces,
  panes,
  focused,
  checking,
  exec,
  run,
  openOverlay,
  closeOverlay,
  props,
  theme,
  window,
  shared,
  setShared,
  layout,
  settings,
} from "herdr";
import {
  SIDEBAR,
  DEFAULT_SIDEBAR_WIDTH,
  expanded,
  findNode,
  railWidth,
  sidebarMode,
  sidebarWidthKey,
  resizeSidebar,
  rememberWidth,
  toggleSidebar,
  hideSidebar,
  showSidebar,
} from "./sidebar.js";

const clean = (s) =>
  (s ?? "")
    .replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "")
    .replace(/^\[ [!.] \] /, "")
    .trim();

const TAB_HEIGHT = 35;
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false"];
const CODING_CFG = {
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

function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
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

function inkOn(hex) {
  const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16)));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#1d2021" : "#ebdbb2";
}

function mix(background, foreground, weight) {
  return (
    "#" +
    [1, 3, 5]
      .map((i) => {
        const base = parseInt(background.slice(i, i + 2), 16);
        const ink = parseInt(foreground.slice(i, i + 2), 16);
        return Math.round(base + (ink - base) * weight)
          .toString(16)
          .padStart(2, "0");
      })
      .join("")
  );
}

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

function shownPanel(panel, body) {
  return panel && !panel.hidden ? body?.active ?? null : null;
}

function savedPanels() {
  try {
    const panels = JSON.parse(localStorage.getItem("gruvbox.panels") ?? "{}");
    if (panels && typeof panels === "object" && !Array.isArray(panels)) return panels;
  } catch {}
  return {};
}

export default class GruvboxTabs extends View {
  init(_props, cx) {
    if (props()?.hidden) {
      this.menu = { ids: props().hidden, at: 0, focus: cx.focus_handle(), scroll: ScrollHandle.new() };
      this.menu.focus.focus();
      return;
    }
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    this.shown = [];
    this.widths = new Map();
    this.edges = { left: [], right: [] };
    this.gitKey = null;
    this.gitLoading = false;
    this.gitInfo = null;
    if (!checking()) {
      this.pollGit(cx);
      cx.timer.every(6000, (cx) => {
        if (window()?.visible !== false) this.pollGit(cx);
      });
    }
  }

  pollGit(cx) {
    if (checking() || this.gitLoading) return;
    const loc = activeLocation();
    const locKey = JSON.stringify(loc);
    this.gitKey = locKey;
    if (!loc.cwd) {
      this.gitInfo = null;
      return;
    }
    this.gitLoading = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("git", [...READ, "status", "--porcelain=v1", "-b"], {
          cwd: loc.cwd,
          on: loc.on,
        });
        if (this.gitKey !== locKey) return;
        if (r.code !== 0) {
          this.gitInfo = null;
        } else {
          const lines = r.stdout.split("\n").filter(Boolean);
          const head = lines[0] ?? "";
          let branch = "";
          let ahead = 0;
          let behind = 0;
          if (head.startsWith("## ")) {
            const body = head.slice(3);
            const bracket = /\[(.+)\]$/.exec(body);
            if (bracket) {
              const a = /ahead (\d+)/.exec(bracket[1]);
              const b = /behind (\d+)/.exec(bracket[1]);
              if (a) ahead = Number(a[1]);
              if (b) behind = Number(b[1]);
            }
            const cleanHead = body.replace(/\s*\[.+\]$/, "");
            branch = cleanHead.split("...")[0].replace(/^No commits yet on /, "");
            if (branch.startsWith("HEAD")) branch = "HEAD";
          }
          const changes = Math.max(0, lines.length - (head.startsWith("## ") ? 1 : 0));
          this.gitInfo = { branch, ahead, behind, changes };
        }
      } catch {
        if (this.gitKey === locKey) this.gitInfo = null;
      } finally {
        this.gitLoading = false;
        cx.notify();
      }
    });
  }

  measure(cx) {
    if (!this.shown.length || this.measuring) return;
    this.measuring = cx.timer.after(30, (cx) => {
      this.measuring = null;
      const next = this.hidden();
      const k = (e) => `${e.left}|${e.right}`;
      if (k(next) !== k(this.edges)) {
        this.edges = next;
        cx.notify();
      }
    });
  }

  hidden() {
    const off = this.scroll.offset().x;
    const view = this.scroll.viewport_size().width;
    const left = [];
    const right = [];
    if (view <= 0) return { left, right };
    let x = 0;
    for (const { id } of this.shown) {
      const w = this.widths.get(id);
      if (w === undefined) return this.edges;
      if (x < off - 1) left.unshift(id);
      else if (x + w > off + view + 1) right.push(id);
      x += w;
    }
    return { left, right };
  }

  savePanel(space, value) {
    const panels = savedPanels();
    if (checking() || panels[space] === value) return;
    localStorage.setItem("gruvbox.panels", JSON.stringify({ ...panels, [space]: value }));
  }

  showPanel(value, cx) {
    const pending = { want: value };
    this.pending = pending;
    cx.timer.after(1000, (cx) => {
      if (this.pending !== pending) return;
      this.pending = null;
      cx.notify();
    });
    if (value) {
      run("layout.select", { stack: "panel-body", child: value });
      run("layout.show", { id: "panel" });
    } else {
      run("layout.hide", { id: "panel" });
    }
  }

  choosePanel(space, value, cx) {
    if (space) this.savePanel(space.id, value);
    this.showPanel(value, cx);
  }

  openFullDiff() {
    openOverlay({
      mod: "gruvbox-git",
      kind: "dialog",
      frame: "none",
      width: 0.94,
      height: 0.9,
      props: { expanded: true },
    });
  }

  syncSidebar(sidebar) {
    const previous = this.sidebarMode;
    const mode = (this.sidebarMode = sidebarMode());
    if (!sidebar) return;
    const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    if (mode === "hide" && !expanded(width) && (previous === "rail" || sidebar.hidden)) {
      if (previous === "rail" && !sidebar.hidden) hideSidebar();
      const remembered = shared(sidebarWidthKey());
      resizeSidebar(expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH);
    } else if (mode === "rail" && previous === "hide" && sidebar.hidden) {
      if (expanded(width)) setShared(sidebarWidthKey(), width);
      resizeSidebar(railWidth());
      showSidebar();
    }
  }

  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe;
    const now = Date.now();
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) {
      Object.assign(s, { acc: 0, steps: 0 });
    }
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  syncPanel(space, panel, body, cx) {
    if (!space || !panel) return;
    const now = shownPanel(panel, body);
    const stored = savedPanels()[space.id];
    if (space.id !== this.space) {
      const switching = this.space !== undefined;
      this.space = space.id;
      this.pending = null;
      const want = stored === "git-review" || stored === "files" ? stored : null;
      if (switching && want !== now) {
        this.showPanel(want, cx);
        return;
      }
    }
    if (this.pending && this.pending.want !== now) return;
    this.pending = null;
    if (now !== null || typeof stored !== "string" || stored === "git-review" || stored === "files") {
      this.savePanel(space.id, now);
    }
  }

  renderMenu(t) {
    const close = () => closeOverlay(props().overlay);
    const allPanes = panes();
    const tabs = (spaces().find((s) => s.active)?.tabs ?? []).filter((tab) => this.menu.ids.includes(tab.id));
    const pick = (tab) => {
      close();
      run("tab.select", { id: tab.id });
    };
    return v_flex()
      .id("hidden-tabs")
      .track_focus(this.menu.focus)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .when(tabs.length > 9, (el) => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.menu.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if ((e.key === "up" || e.key === "down") && tabs.length) {
          this.menu.at = (this.menu.at + (e.key === "down" ? 1 : tabs.length - 1)) % tabs.length;
          if (tabs.length > 9) this.menu.scroll.scroll_to_item(this.menu.at);
        } else if (e.key === "enter") {
          if (tabs[this.menu.at]) pick(tabs[this.menu.at]);
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(
        tabs.map((tab, i) => {
          const lead = allPanes.find((p) => p.tab === tab.id && p.program?.agent) ?? allPanes.find((p) => p.tab === tab.id);
          const program = lead?.program;
          return h_flex()
            .id(`hidden-tab-${tab.id}`)
            .h(31)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .flex_none()
            .text_color(t.foreground)
            .when(i === this.menu.at, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover))
            .cursor_pointer()
            .on_click(() => pick(tab))
            .child(
              div()
                .size(14)
                .flex_none()
                .when(Boolean(program?.icon), (el) =>
                  el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)),
                ),
            )
            .child(div().flex_1().min_w(0).truncate().child(label(tab, lead)))
            .when(tab.status === "working", (el) =>
              el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)),
            )
            .when(tab.status === "blocked" || tab.status === "done", (el) =>
              el.child(div().size(6).rounded(3).flex_none().bg(t[tab.status])),
            );
        }),
      );
  }

  render(cx) {
    const t = theme();
    if (this.menu) return this.renderMenu(t);
    const space = spaces().find((p) => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex((tab) => tab.active);
    const selected = shown[active]?.id;
    const allPanes = panes();
    const root = layout();
    const sidebar = findNode(root, SIDEBAR.id);
    const w = window();

    // Refresh git pill when active location changes.
    const locKey = JSON.stringify(activeLocation());
    if (!checking() && locKey !== this.gitKey && !this.gitLoading) {
      this.pollGit(cx);
    }

    // Prefer live data published by gruvbox-git when it matches the active repo.
    const liveSummary = shared("gruvbox.gitSummary");
    const git =
      liveSummary && liveSummary.key === locKey && liveSummary.info
        ? liveSummary.info
        : this.gitInfo;

    rememberWidth(root, sidebar);
    this.syncSidebar(sidebar);

    // Sidebar sits on the right in Gruvbox Workbench, so right-margin takes its place when hidden
    // and traffic lights always sit at the left edge of the tabs bar.
    const rightMargin = findNode(root, "sheet-right-margin");
    if (rightMargin && Boolean(rightMargin.hidden) === Boolean(sidebar?.hidden)) {
      run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: "sheet-right-margin" });
    }

    const lightsPadding =
      w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
        ? Math.max(0, (root.traffic_lights[0] + 64) / settings().zoom)
        : 0;

    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }

    const windows = w?.platform === "windows";
    const rowWidth = (this.rowWidth ?? Infinity) / settings().zoom;
    const captions = w?.buttons ? 3 * (windows ? 28 : 22) + 2 * 8 + 16 : 0;
    const restore = sidebar?.hidden ? 28 : 0;
    const compact = rowWidth - Math.max(11, lightsPadding) - 12 - captions - restore - 28 < 90;
    const left = Math.max(compact ? 4 : 11, lightsPadding);
    const right = compact ? 4 : 12;
    const captionWidth = w?.buttons && compact ? 3 * 20 + 2 * 4 : captions;
    const tabRoom = rowWidth - left - right - restore - captionWidth - 28;
    const showPanelLabels = tabRoom >= 360;
    const showPanelIcons = showPanelLabels || tabRoom >= 210;
    const tabWidth = tabRoom - (showPanelLabels ? 240 : showPanelIcons ? 104 : 0);
    const narrowTab = tabWidth < 145;

    const stop = (_e, cx) => cx.stop_propagation();
    const iconBtn = (id, icon, labelText, action, round = false, size = round ? 22 : 28) =>
      div()
        .id(id)
        .size(size)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(round ? size / 2 : 7)
        .when(round, (el) => el.bg(t.raised))
        .text_color(t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .accessibility_label(labelText)
        .tooltip(labelText)
        .on_mouse_down("left", stop)
        .on_click(action)
        .child(icon);

    const onSheet = allPanes.filter((p) => p.tab === selected);
    const sheetColor = (onSheet.find((p) => p.zoomed) ?? (onSheet.length === 1 ? onSheet[0] : null))?.program_background ?? null;
    const sheetInk = sheetColor && inkOn(sheetColor);
    const closeInk = sheetColor && mix(sheetColor, sheetInk, 0.78);
    const foot = (side) =>
      svg(`mods/gruvbox-tabs/foot-${side}.svg`).size(9).absolute().bottom(0).text_color(sheetColor ?? t.background);

    const item = (c, i) => {
      const lead = allPanes.find((p) => p.tab === c.id && p.program?.agent) ?? allPanes.find((p) => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const programSheet = c.active && sheetColor;
      const ink = c.active ? sheetInk ?? t.foreground : t.muted;
      const squeeze = c.active && narrowTab;

      const tab = h_flex()
        .id(`tab-${c.id}`)
        .relative()
        .h(TAB_HEIGHT)
        .px(squeeze ? 5 : 13)
        .gap(squeeze ? 4 : 7)
        .rounded_t(9)
        .items_center()
        .flex_none()
        .text_size(12.5)
        .cursor_pointer()
        .when(c.active, (el) =>
          el
            .bg(sheetColor ?? t.background)
            .font_medium()
            .when(Number.isFinite(tabWidth), (tb) => tb.max_w(Math.max(0, tabWidth - (compact ? 0 : 18))).tooltip(name)),
        )
        .when(!programSheet && !c.active, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .text_color(ink)
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          this.pressed = c.id;
          if (e.click_count === 2) run("tab.rename", { id: c.id });
        })
        .on_mouse_up("left", () => {
          const from = this.pressed;
          this.pressed = null;
          if (from && from !== c.id && shown.some((tb) => tb.id === from)) run("tab.move", { id: from, index: i + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } });
        })
        // Signature Gruvbox warm-gold active indicator bar at top of tab
        .when(c.active && !programSheet, (el) =>
          el.child(div().absolute().top(0).left(10).right(10).h(2).rounded_b(2).bg(t.accent)),
        )
        .when(Boolean(program?.icon), (el) =>
          el.child(
            div()
              .flex_none()
              .opacity(c.active ? 1 : 0.65)
              .child(program.tint ? svg(program.icon).size(14).text_color(ink) : image(program.icon).size(14)),
          ),
        )
        .child(div().min_w(0).max_w(170).truncate().child(name))
        .when(!squeeze && Boolean(c.zoomed), (el) =>
          el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.accent)),
        )
        .when(!squeeze && c.status === "working", (el) =>
          el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)),
        )
        .when(!squeeze && (c.status === "blocked" || c.status === "done"), (el) =>
          el.child(div().size(6).rounded(3).flex_none().bg(t[c.status])),
        )
        .when(c.active && !squeeze, (el) =>
          el.child(
            div()
              .id(`close-${c.id}`)
              .flex_none()
              .p(2)
              .rounded(4)
              .text_color(closeInk ?? t.dim)
              .hover((s) => s.bg(t.hover).text_color(ink))
              .accessibility_label("Close tab")
              .tooltip("Close tab")
              .on_mouse_down("left", stop)
              .on_click((_e, cx) => {
                cx.stop_propagation();
                run("tab.close", { id: c.id });
              })
              .child(svg("mods/pane/close.svg").size(11)),
          ),
        );

      return h_flex()
        .id(`tab-slot-${c.id}`)
        .relative()
        .h(TAB_HEIGHT)
        .items_start()
        .flex_none()
        .when(c.active && !compact, (el) => el.px(9))
        .on_size_change((size, cx) => {
          this.widths.set(c.id, size.width / settings().zoom);
          if (i <= active) {
            this.scroll.scroll_to_item(active);
            cx.notify();
          }
          this.measure(cx);
        })
        .child(tab)
        .when(c.active && !compact, (el) => el.child(foot("left").left(0)))
        .when(c.active && !compact, (el) => el.child(foot("right").right(0)));
    };

    this.shown = shown;
    const ids = new Set(shown.map((tab) => tab.id));
    for (const id of this.widths.keys()) if (!ids.has(id)) this.widths.delete(id);
    if (!shown.length) {
      this.measuring?.cancel();
      this.measuring = null;
      this.edges = { left: [], right: [] };
    }
    const shape = `${[...ids]}|${selected}|${this.rowWidth}`;
    if (shape !== this.shape) {
      this.shape = shape;
      this.measure(cx);
    }

    const hiddenLeft = this.edges.left.filter((id) => ids.has(id));
    const hiddenRight = this.edges.right.filter((id) => ids.has(id));

    const more = (side, hidden) =>
      div()
        .h(TAB_HEIGHT)
        .self_end()
        .flex_none()
        .flex()
        .items_center()
        .when(side === "left", (el) => el.mr(4))
        .when(side === "right", (el) => el.ml(4).mr(6))
        .child(
          h_flex()
            .id(`more-${side}`)
            .h(22)
            .px(7)
            .items_center()
            .rounded(11)
            .text_size(11.5)
            .font_medium()
            .bg(t.raised)
            .text_color(t.muted)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .cursor_pointer()
            .accessibility_label(`${hidden.length} more tabs`)
            .tooltip(`${hidden.length} more`)
            .on_mouse_down("left", stop)
            .on_click(() =>
              openOverlay({
                mod: "gruvbox-tabs",
                kind: "popup",
                width: 220,
                height: Math.min(310, hidden.length * 31 + 10),
                props: { hidden },
              }),
            )
            .child(side === "left" ? `‹ ${hidden.length}` : `${hidden.length} ›`),
        );

    const rect = PathBuilder.fill()
      .move_to("0%", "0%")
      .line_to("100%", "0%")
      .line_to("100%", "100%")
      .line_to("0%", "100%")
      .close()
      .build();
    const fade = (side) =>
      div()
        .absolute()
        .top(0)
        .h_full()
        .w(36)
        .when(side === "left", (el) => el.left(0))
        .when(side === "right", (el) => el.right(0))
        .child(
          globalThis.window
            .paint_path(rect, Background.linear_gradient(side === "left" ? 270 : 90, `${t.chrome}00`, t.chrome))
            .absolute()
            .top(0)
            .left(0)
            .size_full(),
        );

    const panel = findNode(root, "panel");
    const body = findNode(root, "panel-body");
    this.syncPanel(space, panel, body, cx);

    const gitOpen = Boolean(panel && !panel.hidden && body?.active === "git-review");
    const filesOpen = Boolean(panel && !panel.hidden && body?.active === "files");

    const gitButton = h_flex()
      .id("panel-git-review")
      .h(28)
      .px(9)
      .gap(6)
      .flex_none()
      .items_center()
      .rounded(7)
      .border_1()
      .cursor_pointer()
      .text_size(12)
      .when(gitOpen, (el) => el.bg(t.selected).border_color(t.accent + "88").text_color(t.foreground))
      .when(!gitOpen, (el) =>
        el
          .bg(git?.changes ? t.surface : "#00000000")
          .border_color(git?.changes ? t.border : "#00000000")
          .text_color(git?.changes ? t.foreground : t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground)),
      )
      .tooltip(git?.branch ? `Git Review (${git.branch})` : "Git Review & Diff")
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => this.choosePanel(space, gitOpen ? null : "git-review", cx))
      .child(svg("mods/gruvbox-tabs/git-branch.svg").size(13.5).flex_none().text_color(gitOpen ? t.accent : t.ansi14 ?? t.accent))
      .when(showPanelLabels, (el) =>
        el.child(
          div()
            .max_w(110)
            .truncate()
            .font_medium()
            .child(git?.branch || "Git"),
        ),
      )
      .when(Boolean(git && git.changes > 0), (el) =>
        el.child(
          div()
            .px(5)
            .h(16)
            .flex()
            .items_center()
            .rounded(8)
            .bg(t.accent + "28")
            .text_size(10.5)
            .font_semibold()
            .text_color(t.accent)
            .child(String(git.changes)),
        ),
      )
      .when(Boolean(showPanelLabels && git && (git.ahead > 0 || git.behind > 0)), (el) =>
        el.child(
          div()
            .text_size(10.5)
            .text_color(git.ahead > 0 ? t.ansi10 ?? t.done : t.blocked)
            .child(`${git.ahead > 0 ? `↑${git.ahead}` : ""}${git.behind > 0 ? `${git.ahead > 0 ? " " : ""}↓${git.behind}` : ""}`),
        ),
      );

    const expandDiffBtn = div()
      .id("open-full-diff")
      .size(28)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(7)
      .cursor_pointer()
      .text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.accent))
      .tooltip("Expand Full Side-by-Side Git Diff")
      .on_mouse_down("left", stop)
      .on_click(() => this.openFullDiff())
      .child(svg("mods/gruvbox-tabs/expand.svg").size(13.5));

    const filesButton = h_flex()
      .id("panel-files")
      .h(28)
      .px(8)
      .gap(6)
      .flex_none()
      .items_center()
      .rounded(7)
      .cursor_pointer()
      .text_size(12)
      .when(filesOpen, (el) => el.bg(t.selected).text_color(t.foreground))
      .when(!filesOpen, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .tooltip("Files")
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => this.choosePanel(space, filesOpen ? null : "files", cx))
      .child(svg("mods/files/file.svg").size(13.5))
      .when(showPanelLabels, (el) => el.child("Files"));

    const windowIcon = (name) => svg(`mods/tabs/win-${name}.svg`).size(windows && !compact ? 16 : 14);
    const captionSize = compact ? 20 : windows ? 28 : 22;

    return h_flex()
      .id("gruvbox-tab-row")
      .relative()
      .size_full()
      .min_w(0)
      .pl(left)
      .pr(right)
      .on_size_change(({ width }, cx) => {
        if (width === this.rowWidth) return;
        this.rowWidth = width;
        cx.notify();
      })
      .on_window_mouse_move((e) => {
        if (e.pressed_button !== "left") this.pressed = null;
      })
      .on_mouse_up("left", () => {
        this.pressed = null;
      })
      .on_scroll_wheel((e, cx) => {
        this.wheel(e);
        this.measure(cx);
      })
      .when(Boolean(sidebar?.hidden), (el) =>
        el.child(
          h_flex()
            .h(TAB_HEIGHT)
            .self_end()
            .flex_none()
            .items_center()
            .child(
              Button.new("restore-sidebar")
                .size(28)
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .rounded(6)
                .text_color(t.muted)
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .focus((s) => s.bg(t.selected))
                .accessibility_label("Show sidebar")
                .tooltip("Show sidebar")
                .on_mouse_down("left", stop)
                .on_click(toggleSidebar)
                .child(svg("mods/workspace-chrome/sidebar.svg").size(15)),
            ),
        ),
      )
      .when(hiddenLeft.length > 0, (el) => el.child(more("left", hiddenLeft)))
      .child(
        div()
          .relative()
          .flex_initial()
          .min_w(0)
          .h_full()
          .child(
            h_flex()
              .id("tab-scroll")
              .h_full()
              .items_end()
              .overflow_x_scroll()
              .track_scroll(this.scroll)
              .on_size_change((_size, cx) => {
                if (active >= 0) {
                  this.scroll.scroll_to_item(active);
                  cx.notify();
                }
                this.measure(cx);
              })
              .children(shown.map(item)),
          )
          .when(hiddenLeft.length > 0, (el) => el.child(fade("left")))
          .when(hiddenRight.length > 0, (el) => el.child(fade("right"))),
      )
      .when(hiddenRight.length > 0, (el) => el.child(more("right", hiddenRight)))
      .child(
        div()
          .h(TAB_HEIGHT)
          .self_end()
          .flex_none()
          .flex()
          .gap(4)
          .items_center()
          .ml(2)
          .child(
            iconBtn("tab-new", svg("mods/workspace-chrome/plus.svg").size(15), "New tab / agent", () =>
              openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }),
            ),
          )
          .when(showPanelLabels, (el) => {
            const wf = shared("gruvbox.workflow") ?? {};
            const id = wf.codingAgent ?? "claude";
            const preset = CODING_CFG[id] ?? CODING_CFG.claude;
            return el.child(
              h_flex()
                .id("wb-launch-coding")
                .h(24)
                .px(8)
                .gap(4)
                .flex_none()
                .items_center()
                .rounded(6)
                .bg(t.surface)
                .border_1()
                .border_color(t.border)
                .text_size(11)
                .font_medium()
                .text_color(t.accent)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .tooltip(`Launch ${preset.label} coding session`)
                .on_mouse_down("left", stop)
                .on_click(() => {
                  let argv = id === "custom" ? splitCmd(wf.customCodingCmd) : [...preset.argv];
                  if (!argv.length) argv = ["claude"];
                  const loc = activeLocation();
                  run("tab.new", {
                    ...(space ? { space: space.id } : {}),
                    ...(loc.cwd ? { folder: loc.cwd } : {}),
                    name: preset.short,
                    argv,
                    focus: true,
                  });
                })
                .child(svg("mods/gruvbox-workflow/sparkle.svg").size(11))
                .child(preset.short),
            );
          }),
      )
      .child(div().flex_1())
      .child(
        h_flex()
          .h(TAB_HEIGHT)
          .self_end()
          .flex_none()
          .gap(4)
          .items_center()
          .when(showPanelIcons, (el) => el.child(filesButton).child(gitButton).child(expandDiffBtn))
          .when(w?.buttons, (el) =>
            el.child(
              h_flex()
                .ml(compact ? 0 : 12)
                .gap(compact ? 4 : 8)
                .flex_none()
                .child(iconBtn("minimize", windowIcon("min"), "Minimize", () => run("window.minimize"), !windows, captionSize))
                .child(
                  iconBtn(
                    "maximize",
                    windowIcon(w.maximized ? "restore" : "max"),
                    w.maximized ? "Restore" : "Maximize",
                    () => run("window.maximize"),
                    !windows,
                    captionSize,
                  ),
                )
                .child(iconBtn("close-window", windowIcon("close"), "Close window", () => run("window.close"), !windows, captionSize)),
            ),
          ),
      );
  }
}
