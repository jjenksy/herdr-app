import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home } from "herdr";

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

function programInk(base, background) {
  const rgb = [1, 3, 5].map((i) => parseInt(background.slice(i, i + 2), 16));
  const linear = (channel) => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.7152 * 0 + 0.0722 * linear(rgb[2]);
  const black = (light + 0.05) / 0.05;
  const white = 1.05 / (light + 0.05);
  const ink = black >= white ? 0 : 255;
  const mix = (weight) =>
    "#" +
    rgb
      .map((channel) => Math.round(channel + (ink - channel) * weight).toString(16).padStart(2, "0"))
      .join("");
  const foreground = mix(1);
  return {
    ...base,
    foreground,
    muted: foreground,
    dim: mix(0.75),
    hover: mix(0.14),
    accent: foreground,
    ansi14: foreground,
    working: foreground,
    blocked: foreground,
    done: foreground,
  };
}

export default class GruvboxPane extends View {
  init() {
    this.hovered = false;
  }

  button(t, id, iconName, tip, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(5)
      .cursor_pointer()
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip)
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane/${iconName}.svg`).size(13.5));
  }

  render() {
    const pane = props()?.pane;
    const all = panes();
    const p = all.find((item) => item.pane === pane);
    if (!p) return div();
    const base = theme();
    const background = p.program_background;
    const t = background ? programInk(base, background) : base;

    const title = p.title && p.title !== p.terminal && !/^t\d+$/.test(p.title) ? p.title : null;
    const name = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || title || p.program?.name || "terminal";
    const pic = icon(p.program, 14, p.focused ? t.foreground : t.dim);
    const st = p.status;
    const cwd = folder(p.cwd);

    return h_flex()
      .id(`gv-pane-head-${pane}`)
      .size_full()
      .px(12)
      .gap(8)
      .items_center()
      .when(!background, (el) => el.bg(t.background).border_b(1).border_color(t.border))
      .text_size(12.5)
      .on_hover((hovered, cx) => {
        this.hovered = hovered;
        cx.notify();
      })
      .on_click(() => run("pane.focus", { pane }))
      // Subtle focus dot
      .child(div().size(6).rounded_full().flex_none().bg(p.focused ? t.accent : t.border))
      .when(Boolean(pic), (el) => el.child(div().flex_none().opacity(p.focused || background ? 1 : 0.65).child(pic)))
      .child(
        div()
          .flex_none()
          .truncate()
          .max_w(240)
          .font_medium()
          .text_color(p.focused ? t.foreground : t.muted)
          .child(name),
      )
      .when(p.zoomed, (el) =>
        el.child(
          h_flex()
            .id(`gv-zoomed-${pane}`)
            .flex_none()
            .h(20)
            .px(7)
            .gap(5)
            .items_center()
            .rounded(6)
            .bg(t.accent + "24")
            .text_size(11)
            .font_medium()
            .text_color(t.accent)
            .cursor_pointer()
            .hover((s) => s.bg(t.accent + "38"))
            .tooltip("Restore split panes")
            .on_click((_e, cx) => {
              cx.stop_propagation();
              run("pane.zoom", { pane });
            })
            .child(svg("mods/pane/unzoom.svg").size(12))
            .child(`Zoomed · ${all.filter((o) => o.tab === p.tab).length}`),
        ),
      )
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(cwd))
      .when(Boolean(p.branch), (el) =>
        el.child(
          h_flex()
            .flex_none()
            .h(20)
            .px(7)
            .gap(4)
            .items_center()
            .rounded(5)
            .bg(background ? t.hover : t.surface)
            .border_1()
            .border_color(background ? "#00000000" : t.border)
            .text_size(11)
            .text_color(t.ansi14 ?? t.muted)
            .child(svg("mods/gruvbox-tabs/git-branch.svg").size(11).flex_none())
            .child(div().max_w(140).truncate().child(p.branch)),
        ),
      )
      .when(st === "working", (el) =>
        el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)),
      )
      .when(st === "blocked", (el) =>
        el.child(
          div()
            .flex_none()
            .px(6)
            .h(18)
            .flex()
            .items_center()
            .rounded(5)
            .bg(t.blocked + "28")
            .text_size(10.5)
            .font_semibold()
            .text_color(t.blocked)
            .child("Needs you"),
        ),
      )
      .when(st === "done", (el) => el.child(div().size(7).flex_none().rounded_full().bg(t.done)))
      .when(this.hovered, (el) =>
        el
          .child(this.button(t, `gv-r-${pane}`, "split-right", "Split right", "pane.split", { direction: "right", pane }))
          .child(this.button(t, `gv-d-${pane}`, "split-down", "Split down", "pane.split", { direction: "down", pane }))
          .child(this.button(t, `gv-z-${pane}`, p.zoomed ? "unzoom" : "zoom", p.zoomed ? "Unzoom" : "Zoom", "pane.zoom", { pane }))
          .child(this.button(t, `gv-x-${pane}`, "close", "Close pane", "pane.close", { pane })),
      );
  }
}
