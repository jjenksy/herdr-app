# CLAUDE.md

@AGENTS.md

## Claude Code notes

- Before editing a layout or mod, read the matching section of `~/.config/herdr-app/AGENTS.md` (Herdr's reference) and check APIs against `~/.config/herdr-app/herdr.d.ts` and `gpui-kit.d.ts`. Don't rely on memory of web or React APIs; gpui-kit is different.
- Run `herdr-app --skill` for Herdr's guide to driving the window and `hc`.
- After changing a mod, run `herdr-app check` and `herdr-app status` as described in AGENTS.md. Save screenshots to the session scratchpad, not the repo.
- `claude` is the default coding and review agent in these mods. When changing how it is launched (argv, prompt passing), update `AGENT_PRESETS` in `mods/gruvbox-workflow/main.js` and every mod that launches agents.
