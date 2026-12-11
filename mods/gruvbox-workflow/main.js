// Configurable Coding + Pre-Commit Code Review Agent Workflow for Gruvbox Herdr.
// Defaults: Coding = Claude Code (claude), Review = Claude Code (claude).
// All settings persist in shared("gruvbox.workflow") and are readable by every Gruvbox mod.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { spaces, panes, focused, theme, props, shared, setShared, run, closeOverlay, notify, checking } from "herdr";

export const WORKFLOW_KEY = "gruvbox.workflow";

export const DEFAULT_REVIEW_PROMPT =
  "Review all uncommitted and staged git changes in this repository before I commit and push. Focus on bugs, edge cases, regressions, security/error handling, and missing tests. Summarize actionable findings concisely by severity.";

// Keep in step with COMMIT_MESSAGE_PROMPT in mods/gruvbox-git/main.js (its fallback).
export const DEFAULT_COMMIT_PROMPT =
  "Write a git commit message for the changes below. Reply with only the message, no quotes, code fences or explanation. First line: a subject in imperative mood, at most 72 characters, no trailing period. Then a blank line and a short body that explains what changed and why, wrapped at 72 characters (use \"-\" bullets for several changes). Leave out the body only for trivial changes. If the recent commits follow a convention (such as Conventional Commits), match it.";

// The subject-only default shipped before bodies; saved copies of it are upgraded.
export const LEGACY_COMMIT_PROMPT =
  "Write a git commit message for the changes below. Reply with only the commit subject line: imperative mood, at most 72 characters, no trailing period, no quotes, no code fences, no explanation. If the recent commits follow a convention (such as Conventional Commits), match it.";

export const AGENT_PRESETS = [
  {
    id: "claude",
    label: "Claude Code",
    short: "claude",
    detail: "claude (Claude Code)",
    argv: ["claude"],
    promptFlag: null,
    colorToken: "accent",
  },
  {
    id: "opencode-opus",
    label: "OpenCode · Claude Opus",
    short: "Opus",
    detail: "opencode -m github-copilot/claude-opus-5.5",
    argv: ["opencode", "-m", "github-copilot/claude-opus-5.5"],
    promptFlag: "--prompt",
    colorToken: "ansi14",
  },
  {
    id: "opencode-sonnet",
    label: "OpenCode · Claude Sonnet",
    short: "Sonnet",
    detail: "opencode -m github-copilot/claude-sonnet-5.5",
    argv: ["opencode", "-m", "github-copilot/claude-sonnet-5.5"],
    promptFlag: "--prompt",
    colorToken: "ansi12",
  },
  {
    id: "opencode-default",
    label: "OpenCode (Default)",
    short: "OpenCode",
    detail: "opencode (default configured model)",
    argv: ["opencode"],
    promptFlag: "--prompt",
    colorToken: "ansi10",
  },
  {
    id: "custom",
    label: "Custom CLI",
    short: "Custom",
    detail: "Run your own command string",
    argv: [],
    promptFlag: null,
    colorToken: "ansi13",
  },
];

export const DEFAULT_WORKFLOW = {
  codingAgent: "claude",
  reviewAgent: "claude",
  reviewPlacement: "tab", // "tab" | "right" | "down"
  reviewPrompt: DEFAULT_REVIEW_PROMPT,
  commitPrompt: DEFAULT_COMMIT_PROMPT,
  customCodingCmd: "claude",
  customReviewCmd: "claude",
};

const withAlpha = (hex, aa) => (typeof hex === "string" && hex.startsWith("#") ? hex.slice(0, 7) + aa : hex);

export function splitCommand(cmd) {
  const out = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < (cmd ?? "").length; i++) {
    const ch = cmd[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < cmd.length) cur += cmd[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) { out.push(cur); cur = ""; }
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

export function getWorkflow() {
  const stored = shared(WORKFLOW_KEY);
  const wf = {
    ...DEFAULT_WORKFLOW,
    ...(stored && typeof stored === "object" ? stored : {}),
  };
  if (wf.commitPrompt === LEGACY_COMMIT_PROMPT) wf.commitPrompt = DEFAULT_COMMIT_PROMPT;
  return wf;
}

export function saveWorkflow(patch) {
  if (checking()) return getWorkflow();
  const next = { ...getWorkflow(), ...patch };
  setShared(WORKFLOW_KEY, next);
  return next;
}

export function getPreset(id) {
  return AGENT_PRESETS.find((p) => p.id === id) ?? AGENT_PRESETS[0];
}

export function buildAgentArgv(role, wf = getWorkflow(), { includePrompt = false } = {}) {
  const id = role === "review" ? wf.reviewAgent : wf.codingAgent;
  const preset = getPreset(id);
  let argv =
    id === "custom"
      ? splitCommand(role === "review" ? wf.customReviewCmd : wf.customCodingCmd)
      : [...preset.argv];
  if (!argv.length) argv = ["claude"];

  if (includePrompt && wf.reviewPrompt?.trim()) {
    const prompt = wf.reviewPrompt.trim();
    if (preset.promptFlag) {
      argv = [...argv, preset.promptFlag, prompt];
    } else if (argv[0] === "opencode") {
      argv = [...argv, "--prompt", prompt];
    } else if (argv[0] === "agy") {
      argv = [...argv, "-i", prompt];
    } else if (argv[0] === "claude") {
      argv = [...argv, prompt];
    }
  }
  return { argv, preset };
}

function currentContext() {
  const space = spaces().find((s) => s.active);
  const f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  return {
    spaceId: space?.id ?? null,
    spaceName: space?.name ?? "workspace",
    folder: pane?.cwd || f?.cwd || space?.folder || null,
  };
}

export function launchCodingSession({ spaceId, folder } = {}) {
  const wf = getWorkflow();
  const ctx = currentContext();
  const targetSpace = spaceId ?? ctx.spaceId;
  const targetFolder = folder ?? ctx.folder;
  const { argv, preset } = buildAgentArgv("coding", wf, { includePrompt: false });

  if (targetSpace && targetSpace !== ctx.spaceId) {
    run("space.select", { id: targetSpace });
  }
  run("tab.new", {
    ...(targetSpace ? { space: targetSpace } : {}),
    ...(targetFolder ? { folder: targetFolder } : {}),
    name: preset.short,
    argv,
    focus: true,
  });
  if (shared("layout") === "gruvbox-studio") {
    run("layout.show", { id: "terminal-panel" });
  }
  notify({
    title: `Started ${preset.label}`,
    body: argv.join(" "),
    level: "info",
    timeout: 2600,
  });
}

export function launchReviewSession({ spaceId, spaceName, folder } = {}) {
  const wf = getWorkflow();
  const ctx = currentContext();
  const targetSpace = spaceId ?? ctx.spaceId;
  const targetName = spaceName ?? ctx.spaceName;
  const targetFolder = folder ?? ctx.folder;
  const { argv, preset } = buildAgentArgv("review", wf, { includePrompt: true });

  if (targetSpace && targetSpace !== ctx.spaceId) {
    run("space.select", { id: targetSpace });
  }
  if (shared("layout") === "gruvbox-studio") {
    run("layout.show", { id: "terminal-panel" });
  }

  const place = wf.reviewPlacement ?? "tab";
  if ((place === "right" || place === "down") && targetSpace === ctx.spaceId) {
    run("pane.split", { direction: place, argv });
  } else {
    run("tab.new", {
      ...(targetSpace ? { space: targetSpace } : {}),
      ...(targetFolder ? { folder: targetFolder } : {}),
      name: `Review · ${preset.short}`,
      argv,
      focus: true,
    });
  }

  notify({
    title: `AI Review (${preset.label})`,
    body: `Reviewing ${targetName} before commit & push`,
    level: "success",
    timeout: 3200,
  });
}

export default class GruvboxWorkflowModal extends View {
  init(_props, cx) {
    const wf = getWorkflow();
    this.handle = cx.focus_handle();
    this.handle.focus();

    this.promptText = wf.reviewPrompt;
    this.customCoding = wf.customCodingCmd;
    this.customReview = wf.customReviewCmd;
    this.focusedField = null;

    this.promptInput = InputState.new({ value: this.promptText, placeholder: "Pre-commit code review prompt…" });
    this.promptInput.on("change", (_e, cx) => {
      this.promptText = this.promptInput.value();
      saveWorkflow({ reviewPrompt: this.promptText });
      cx.notify();
    });
    this.promptInput.on("focus", (_e, cx) => { this.focusedField = "prompt"; cx.notify(); });
    this.promptInput.on("blur", (_e, cx) => { if (this.focusedField === "prompt") this.focusedField = null; cx.notify(); });

    this.commitPromptText = wf.commitPrompt;
    this.commitPromptInput = InputState.new({ value: this.commitPromptText, placeholder: "Commit message prompt…" });
    this.commitPromptInput.on("change", (_e, cx) => {
      this.commitPromptText = this.commitPromptInput.value();
      saveWorkflow({ commitPrompt: this.commitPromptText });
      cx.notify();
    });
    this.commitPromptInput.on("focus", (_e, cx) => { this.focusedField = "commitPrompt"; cx.notify(); });
    this.commitPromptInput.on("blur", (_e, cx) => { if (this.focusedField === "commitPrompt") this.focusedField = null; cx.notify(); });

    this.codingCmdInput = InputState.new({ value: this.customCoding, placeholder: "e.g. claude --model opus" });
    this.codingCmdInput.on("change", (_e, cx) => {
      this.customCoding = this.codingCmdInput.value();
      saveWorkflow({ customCodingCmd: this.customCoding });
      cx.notify();
    });
    this.codingCmdInput.on("focus", (_e, cx) => { this.focusedField = "coding"; cx.notify(); });
    this.codingCmdInput.on("blur", (_e, cx) => { if (this.focusedField === "coding") this.focusedField = null; cx.notify(); });

    this.reviewCmdInput = InputState.new({ value: this.customReview, placeholder: "e.g. opencode -m github-copilot/claude-opus-5.5" });
    this.reviewCmdInput.on("change", (_e, cx) => {
      this.customReview = this.reviewCmdInput.value();
      saveWorkflow({ customReviewCmd: this.customReview });
      cx.notify();
    });
    this.reviewCmdInput.on("focus", (_e, cx) => { this.focusedField = "review"; cx.notify(); });
    this.reviewCmdInput.on("blur", (_e, cx) => { if (this.focusedField === "review") this.focusedField = null; cx.notify(); });
  }

  close() {
    this.promptInput?.release();
    this.commitPromptInput?.release();
    this.codingCmdInput?.release();
    this.reviewCmdInput?.release();
  }

  dismiss() {
    const id = props()?.overlay;
    if (id) closeOverlay(id);
  }

  swapAgents(cx) {
    const wf = getWorkflow();
    saveWorkflow({
      codingAgent: wf.reviewAgent,
      reviewAgent: wf.codingAgent,
      customCodingCmd: wf.customReviewCmd,
      customReviewCmd: wf.customCodingCmd,
    });
    const next = getWorkflow();
    this.customCoding = next.customCodingCmd;
    this.customReview = next.customReviewCmd;
    this.codingCmdInput.set_value(this.customCoding);
    this.reviewCmdInput.set_value(this.customReview);
    cx.notify();
  }

  renderPresetRow(role, selectedId, t, cx) {
    return h_flex()
      .flex_wrap()
      .gap(6)
      .children(
        AGENT_PRESETS.map((preset) => {
          const active = selectedId === preset.id;
          const tint = t[preset.colorToken] ?? t.accent;
          return h_flex()
            .id(`wf-${role}-${preset.id}`)
            .h(30)
            .px(10)
            .gap(6)
            .items_center()
            .rounded(7)
            .border_1()
            .border_color(active ? tint : t.border)
            .bg(active ? withAlpha(tint, "26") : t.surface)
            .text_size(12)
            .font_medium()
            .text_color(active ? t.foreground : t.muted)
            .cursor_pointer()
            .hover((s) => s.bg(active ? withAlpha(tint, "32") : t.hover).text_color(t.foreground))
            .tooltip(preset.detail)
            .on_click((_e, cx) => {
              saveWorkflow(role === "coding" ? { codingAgent: preset.id } : { reviewAgent: preset.id });
              cx.notify();
            })
            .child(div().size(6).rounded_full().bg(active ? tint : t.dim))
            .child(preset.label);
        }),
      );
  }

  render(cx) {
    const t = theme();
    const wf = getWorkflow();
    const codingPreset = getPreset(wf.codingAgent);
    const reviewPreset = getPreset(wf.reviewAgent);

    const placeChoice = (value, label) => {
      const active = wf.reviewPlacement === value;
      return h_flex()
        .id(`wf-place-${value}`)
        .h(26)
        .px(10)
        .items_center()
        .rounded(6)
        .border_1()
        .border_color(active ? t.accent : t.border)
        .bg(active ? withAlpha(t.accent, "24") : t.surface)
        .text_size(11.5)
        .font_medium()
        .text_color(active ? t.foreground : t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          saveWorkflow({ reviewPlacement: value });
          cx.notify();
        })
        .child(label);
    };

    const promptField = (resetId, field, label, input, reset) =>
      v_flex()
        .pt(4)
        .gap(5)
        .child(
          h_flex()
            .items_center()
            .justify_between()
            .child(div().text_size(11.5).text_color(t.muted).child(label))
            .child(
              div()
                .id(resetId)
                .text_size(11)
                .text_color(t.dim)
                .cursor_pointer()
                .hover((s) => s.text_color(t.accent))
                .on_click((_e, cx) => {
                  reset();
                  cx.notify();
                })
                .child("Reset default"),
            ),
        )
        .child(
          div()
            .h(34)
            .px(9)
            .flex()
            .items_center()
            .rounded(6)
            .bg(t.surface)
            .border_1()
            .border_color(this.focusedField === field ? t.accent : t.input)
            .child(Input.new(input).w_full().h_full().text_size(12).text_color(t.foreground)),
        );

    return v_flex()
      .id("gruvbox-workflow-modal")
      .size_full()
      .min_h(0)
      .p(18)
      .gap(14)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(13)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          if (this.focusedField) {
            this.focusedField = null;
            this.handle.focus();
            cx.stop_propagation();
            cx.notify();
          } else {
            this.dismiss();
            cx.stop_propagation();
          }
        }
      })
      // Header
      .child(
        h_flex()
          .items_center()
          .gap(10)
          .child(
            div()
              .size(30)
              .rounded(8)
              .bg(withAlpha(t.accent, "24"))
              .flex()
              .items_center()
              .justify_center()
              .text_color(t.accent)
              .child(svg("mods/gruvbox-workflow/sparkle.svg").size(16)),
          )
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .gap(1)
              .child(div().text_size(14.5).font_semibold().truncate().child("Agent Workflow — Coding & Pre-Commit Review"))
              .child(
                div()
                  .text_size(11.5)
                  .text_color(t.dim)
                  .truncate()
                  .child("Swap freely between Claude Code and OpenCode (Copilot Claude)."),
              ),
          )
          .child(
            h_flex()
              .id("wf-swap-btn")
              .h(28)
              .px(10)
              .gap(5)
              .flex_none()
              .items_center()
              .rounded(7)
              .bg(t.surface)
              .border_1()
              .border_color(withAlpha(t.accent, "77"))
              .text_size(11.5)
              .font_semibold()
              .text_color(t.accent)
              .cursor_pointer()
              .hover((s) => s.bg(t.selected))
              .tooltip("Swap your Main Coding and Code Review agents")
              .on_click((_e, cx) => this.swapAgents(cx))
              .child(svg("mods/gruvbox-workflow/swap.svg").size(13))
              .child("Swap ⇄"),
          ),
      )
      // Section 1: Main Coding Agent
      .child(
        v_flex()
          .gap(7)
          .p(12)
          .rounded(9)
          .bg(t.background)
          .border_1()
          .border_color(t.border)
          .child(
            h_flex()
              .items_center()
              .justify_between()
              .child(div().text_size(12).font_semibold().text_color(t.accent).child("MAIN CODING AGENT"))
              .child(div().text_size(11).text_color(t.dim).child(buildAgentArgv("coding", wf).argv.join(" "))),
          )
          .child(this.renderPresetRow("coding", wf.codingAgent, t, cx))
          .when(wf.codingAgent === "custom", (el) =>
            el.child(
              div()
                .h(30)
                .px(9)
                .flex()
                .items_center()
                .rounded(6)
                .bg(t.surface)
                .border_1()
                .border_color(this.focusedField === "coding" ? t.accent : t.input)
                .child(Input.new(this.codingCmdInput).w_full().h_full().text_size(12).text_color(t.foreground)),
            ),
          ),
      )
      // Section 2: Pre-Commit Code Review Agent
      .child(
        v_flex()
          .gap(7)
          .p(12)
          .rounded(9)
          .bg(t.background)
          .border_1()
          .border_color(t.border)
          .child(
            h_flex()
              .items_center()
              .justify_between()
              .child(div().text_size(12).font_semibold().text_color(t.ansi14 ?? t.accent).child("PRE-COMMIT CODE REVIEW AGENT"))
              .child(div().text_size(11).text_color(t.dim).child(buildAgentArgv("review", wf).argv.join(" "))),
          )
          .child(this.renderPresetRow("review", wf.reviewAgent, t, cx))
          .when(wf.reviewAgent === "custom", (el) =>
            el.child(
              div()
                .h(30)
                .px(9)
                .flex()
                .items_center()
                .rounded(6)
                .bg(t.surface)
                .border_1()
                .border_color(this.focusedField === "review" ? t.accent : t.input)
                .child(Input.new(this.reviewCmdInput).w_full().h_full().text_size(12).text_color(t.foreground)),
            ),
          )
          .child(
            h_flex()
              .pt(4)
              .gap(8)
              .items_center()
              .child(div().text_size(11.5).text_color(t.muted).child("Open review session as:"))
              .child(placeChoice("tab", "New Tab"))
              .child(placeChoice("right", "Split Right"))
              .child(placeChoice("down", "Split Down")),
          )
          .child(
            promptField("wf-reset-prompt", "prompt", "Review Prompt (passed automatically on launch)", this.promptInput, () => {
              this.promptText = DEFAULT_REVIEW_PROMPT;
              this.promptInput.set_value(DEFAULT_REVIEW_PROMPT);
              saveWorkflow({ reviewPrompt: DEFAULT_REVIEW_PROMPT });
            }),
          )
          .child(
            promptField("wf-reset-commit-prompt", "commitPrompt", "Commit Message Prompt (✦ in Source Control, uses the review agent)", this.commitPromptInput, () => {
              this.commitPromptText = DEFAULT_COMMIT_PROMPT;
              this.commitPromptInput.set_value(DEFAULT_COMMIT_PROMPT);
              saveWorkflow({ commitPrompt: DEFAULT_COMMIT_PROMPT });
            }),
          ),
      )
      // Footer quick launch & close
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(
            h_flex()
              .id("wf-launch-coding")
              .h(32)
              .px(12)
              .gap(6)
              .items_center()
              .rounded(7)
              .bg(t.surface)
              .border_1()
              .border_color(withAlpha(t.accent, "77"))
              .text_size(12)
              .font_semibold()
              .text_color(t.accent)
              .cursor_pointer()
              .hover((s) => s.bg(t.selected))
              .on_click(() => {
                this.dismiss();
                launchCodingSession();
              })
              .child(`+ Launch ${codingPreset.short}`),
          )
          .child(
            h_flex()
              .id("wf-launch-review")
              .h(32)
              .px(12)
              .gap(6)
              .items_center()
              .rounded(7)
              .bg(t.solid)
              .text_size(12)
              .font_semibold()
              .text_color(t.solid_foreground)
              .cursor_pointer()
              .hover((s) => s.bg(t.accent))
              .on_click(() => {
                this.dismiss();
                launchReviewSession();
              })
              .child(svg("mods/gruvbox-workflow/sparkle.svg").size(13))
              .child(`Run AI Review (${reviewPreset.short})`),
          )
          .child(div().flex_1())
          .child(
            h_flex()
              .id("wf-done-btn")
              .h(32)
              .px(14)
              .items_center()
              .rounded(7)
              .bg(t.raised)
              .text_size(12)
              .font_medium()
              .text_color(t.foreground)
              .cursor_pointer()
              .hover((s) => s.bg(t.selected))
              .on_click(() => this.dismiss())
              .child("Done"),
          ),
      );
  }
}
