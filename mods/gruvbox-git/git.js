// Git command layer for Gruvbox Git Review (works locally and on remote Herdr machines).

import { exec, readTextFile } from "herdr";
import { parseUnifiedDiff, buildUntrackedDiff, buildMessageDiff } from "./diff.js";

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];

function parseNumstat(stdout) {
  const map = {};
  for (const entry of stdout.split("\0")) {
    if (!entry) continue;
    const parts = entry.split("\t");
    if (parts.length < 3) continue;
    const [a, d, ...rest] = parts;
    const filePath = rest.join("\t");
    map[filePath] = {
      add: a === "-" ? 0 : Number(a) || 0,
      del: d === "-" ? 0 : Number(d) || 0,
      binary: a === "-",
    };
  }
  return map;
}

function parseBranchHeader(header) {
  // Formats:
  // "## main...origin/main [ahead 2, behind 1]"
  // "## No commits yet on main"
  // "## HEAD (no branch)"
  const body = header.startsWith("## ") ? header.slice(3) : header;
  let ahead = 0;
  let behind = 0;
  let gone = false;
  const bracket = /\[(.+)\]$/.exec(body);
  if (bracket) {
    const a = /ahead (\d+)/.exec(bracket[1]);
    const b = /behind (\d+)/.exec(bracket[1]);
    if (a) ahead = Number(a[1]);
    if (b) behind = Number(b[1]);
    if (bracket[1].includes("gone")) gone = true;
  }
  const clean = body.replace(/\s*\[.+\]$/, "");
  if (clean.startsWith("No commits yet on ")) {
    return { branch: clean.slice("No commits yet on ".length), upstream: null, ahead: 0, behind: 0, detached: false, gone: false };
  }
  if (clean.startsWith("HEAD (no branch)")) {
    return { branch: "HEAD (detached)", upstream: null, ahead: 0, behind: 0, detached: true, gone: false };
  }
  const [branch, upstream] = clean.split("...");
  return { branch: branch || "HEAD", upstream: upstream || null, ahead, behind, detached: false, gone };
}

export async function loadRepoState(cwd, on) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
  if (top.code !== 0) return { notRepo: true };
  const root = top.stdout.trim();
  const git = (args) => exec("git", [...READ, ...args], { cwd: root, on });

  const [statusRes, headRes, stagedStatRes, unstagedStatRes, lastMsgRes, logRes] = await Promise.all([
    git(["status", "--porcelain=v1", "-z", "-b", "--untracked-files=all"]),
    git(["rev-parse", "--verify", "HEAD"]),
    git(["diff", "--cached", "--numstat", "-z", "--no-renames"]),
    git(["diff", "--numstat", "-z", "--no-renames"]),
    git(["log", "-1", "--pretty=%s"]),
    git(["log", "-n", "12", "--pretty=%h%x1f%H%x1f%s%x1f%cr%x1f%an"]),
  ]);

  if (statusRes.code !== 0) throw new Error(statusRes.stderr || "git status failed");
  const hasHead = headRes.code === 0;
  const stagedStats = stagedStatRes.code === 0 ? parseNumstat(stagedStatRes.stdout) : {};
  const unstagedStats = unstagedStatRes.code === 0 ? parseNumstat(unstagedStatRes.stdout) : {};
  const lastCommitSubject = lastMsgRes.code === 0 ? lastMsgRes.stdout.trim() : "";

  const commits = [];
  if (logRes.code === 0 && logRes.stdout.trim()) {
    for (const line of logRes.stdout.trim().split("\n")) {
      const [shortHash, hash, subject, relTime, author] = line.split("\x1f");
      if (shortHash && hash) commits.push({ shortHash, hash, subject: subject || "(no message)", relTime: relTime || "", author: author || "" });
    }
  }

  const tokens = statusRes.stdout.split("\0");
  let branchInfo = { branch: "HEAD", upstream: null, ahead: 0, behind: 0, detached: false, gone: false };
  let idx = 0;
  if (tokens[0]?.startsWith("## ")) {
    branchInfo = parseBranchHeader(tokens[0]);
    idx = 1;
  }

  const staged = [];
  const unstaged = [];
  let totalFiles = 0;

  while (idx < tokens.length) {
    const entry = tokens[idx++];
    if (!entry || entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const path = entry.slice(3);
    let oldPath = null;
    if (x === "R" || x === "C") {
      oldPath = tokens[idx++] ?? null;
    }

    if (totalFiles >= 1000) continue;
    totalFiles++;

    const isConflict = x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D");

    if (x === "?" && y === "?") {
      unstaged.push({
        path,
        status: "?",
        scope: "unstaged",
        untracked: true,
        add: 0,
        del: 0,
        binary: false,
      });
      continue;
    }

    if (isConflict) {
      const st = unstagedStats[path] ?? { add: 0, del: 0, binary: false };
      unstaged.push({
        path,
        status: "U",
        scope: "unstaged",
        conflict: true,
        ...st,
      });
      continue;
    }

    if (x !== " " && x !== "?") {
      const st = stagedStats[path] ?? { add: 0, del: 0, binary: false };
      staged.push({
        path,
        oldPath,
        status: x,
        scope: "staged",
        ...st,
      });
    }

    if (y !== " " && y !== "?") {
      const st = unstagedStats[path] ?? { add: 0, del: 0, binary: false };
      unstaged.push({
        path,
        status: y,
        scope: "unstaged",
        ...st,
      });
    }
  }

  return {
    notRepo: false,
    root,
    on,
    hasHead,
    ...branchInfo,
    lastCommitSubject,
    commits,
    staged,
    unstaged,
    limited: totalFiles >= 1000,
  };
}

export async function loadCommitFiles(root, on, hash) {
  const r = await exec(
    "git",
    [...READ, "show", "--format=", "--name-status", "-z", "--no-renames", hash],
    { cwd: root, on },
  );
  if (r.code !== 0) throw new Error((r.stderr || "git show failed").trim());
  const parts = r.stdout.split("\0").filter(Boolean);
  const files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i][0] || "M";
    const path = parts[i + 1];
    files.push({ path, status, scope: "commit", commitHash: hash, add: 0, del: 0 });
  }
  return files;
}

export async function loadCommitFileDiff(root, on, hash, path) {
  const r = await exec(
    "git",
    [...READ, "show", "--format=", "--no-ext-diff", "--no-textconv", "--no-color", "-U99999", hash, "--", path],
    { cwd: root, on },
  );
  if (r.code !== 0) throw new Error((r.stderr || "git show diff failed").trim());
  if (!r.stdout.trim()) return buildMessageDiff("No textual diff in this commit");
  if (/^Binary files .* differ$/m.test(r.stdout)) return buildMessageDiff("Binary file changed in commit");
  return parseUnifiedDiff(r.stdout, path);
}

export async function loadFileDiff(root, on, file) {
  if (!file) return buildMessageDiff("Select a file to review its diff");
  if (file.untracked) {
    const full = `${root.endsWith("/") ? root : root + "/"}${file.path}`;
    const text = await readTextFile(full, { on }).catch(() => null);
    if (text === null) return buildMessageDiff("Cannot preview untracked file (too large, binary, or unreadable)");
    if (text.includes("\0")) return buildMessageDiff("Binary file · no text diff available");
    return buildUntrackedDiff(text, file.path);
  }
  const args =
    file.scope === "staged"
      ? [...READ, "diff", "--cached", "--no-ext-diff", "--no-textconv", "--no-color", "-U99999", "--", file.path]
      : [...READ, "diff", "--no-ext-diff", "--no-textconv", "--no-color", "-U99999", "--", file.path];
  const r = await exec("git", args, { cwd: root, on });
  if (r.code !== 0) throw new Error((r.stderr || "git diff failed").trim());
  if (!r.stdout.trim()) {
    return buildMessageDiff(file.binary ? "Binary file changed · no text diff" : "No textual diff (empty or mode-only change)");
  }
  if (/^Binary files .* differ$/m.test(r.stdout)) {
    return buildMessageDiff("Binary file changed · no text diff");
  }
  return parseUnifiedDiff(r.stdout, file.path);
}

async function runGit(root, on, args, timeout = 60000) {
  const r = await exec("git", args, { cwd: root, on, timeout });
  if (r.code !== 0) {
    const msg = (r.stderr || r.stdout || `git ${args[0]} failed (exit ${r.code})`).trim();
    throw new Error(msg);
  }
  return r;
}

export const stageFile = (root, on, path) => runGit(root, on, ["add", "--", path]);

export const unstageFile = (root, on, path, hasHead) =>
  hasHead
    ? runGit(root, on, ["restore", "--staged", "--", path])
    : runGit(root, on, ["rm", "--cached", "-f", "--", path]);

export const discardFile = (root, on, file) =>
  file.untracked
    ? runGit(root, on, ["clean", "-f", "--", file.path])
    : runGit(root, on, ["checkout", "--", file.path]);

export const stageAll = (root, on) => runGit(root, on, ["add", "-A"]);

export const unstageAll = (root, on, hasHead) =>
  hasHead ? runGit(root, on, ["reset", "HEAD"]) : runGit(root, on, ["rm", "-r", "--cached", "."]);

export async function applyHunkPatch(root, on, patchText, mode) {
  const flags =
    mode === "stage"
      ? "--cached --whitespace=nowarn -"
      : mode === "unstage"
        ? "--cached --reverse --whitespace=nowarn -"
        : "--reverse --whitespace=nowarn -";
  const r = await exec("sh", ["-c", `printf '%s' "$1" | git apply ${flags}`, "gv-git-hunk", patchText], {
    cwd: root,
    on,
  });
  if (r.code !== 0) {
    throw new Error((r.stderr || r.stdout || "Failed to apply hunk").trim());
  }
  return r;
}

export async function commitRepo(root, on, message, { amend = false, hasStaged = false } = {}) {
  if (!hasStaged && !amend) {
    await runGit(root, on, ["add", "-A"]);
  }
  const args = amend ? ["commit", "--amend", "-m", message] : ["commit", "-m", message];
  return runGit(root, on, args);
}

export async function pushRepo(root, on, branch, hasUpstream) {
  if (hasUpstream) {
    return runGit(root, on, ["push"], 120000);
  }
  return runGit(root, on, ["push", "-u", "origin", branch], 120000);
}

export const pullRepo = (root, on) => runGit(root, on, ["pull"], 120000);

export const fetchRepo = (root, on) => runGit(root, on, ["fetch", "--prune"], 120000);

// ── AI commit message ─────────────────────────────────────────────────────────

const MAX_DIFF_CHARS = 60000;

// Gathers what the agent needs to describe the commit that Commit would make:
// the staged diff, or everything (tracked diff + untracked names) when nothing
// is staged, since Commit then stages all. Amending folds in HEAD's changes.
export async function loadCommitContext(root, on, { hasStaged, amend, hasHead }) {
  const git = (args) => exec("git", [...READ, ...args], { cwd: root, on, timeout: 30000 });
  const DIFF = ["--no-ext-diff", "--no-textconv", "--no-color"];

  let base = [];
  if (amend && hasHead) {
    const parent = await git(["rev-parse", "--verify", "--quiet", "HEAD^"]);
    base = [parent.code === 0 ? "HEAD^" : "--root"];
  }
  let diffArgs;
  if (base[0] === "--root") diffArgs = null; // amending the first commit: no parent to diff against
  else if (hasStaged || amend) diffArgs = ["diff", "--cached", ...DIFF, ...base];
  else diffArgs = ["diff", ...DIFF, ...(hasHead ? ["HEAD"] : [])];

  const [diffRes, statRes, untrackedRes, logRes] = await Promise.all([
    diffArgs ? git(diffArgs) : git(["show", "--format=", ...DIFF, "HEAD"]),
    diffArgs ? git([...diffArgs, "--stat"]) : git(["show", "--format=", "--stat", "HEAD"]),
    hasStaged || amend ? null : git(["ls-files", "--others", "--exclude-standard"]),
    hasHead ? git(["log", "-n", "12", "--format=%s"]) : null,
  ]);
  if (diffRes.code !== 0) throw new Error((diffRes.stderr || "git diff failed").trim());

  let diff = diffRes.stdout;
  const truncated = diff.length > MAX_DIFF_CHARS;
  if (truncated) diff = diff.slice(0, MAX_DIFF_CHARS);
  const untracked = (untrackedRes?.code === 0 ? untrackedRes.stdout : "").split("\n").filter(Boolean);
  if (!diff.trim() && !untracked.length) throw new Error("No changes to describe");

  return {
    diff,
    truncated,
    stat: statRes.code === 0 ? statRes.stdout.trim() : "",
    untracked,
    recent: logRes?.code === 0 ? logRes.stdout.split("\n").filter(Boolean) : [],
  };
}

// Runs an agent CLI once, non-interactively, and returns its stdout. Apps
// started from the Dock get a bare PATH, so take the login shell's PATH (plus
// the usual install folders) before starting the agent.
const AGENT_WRAP =
  'P=$("${SHELL:-/bin/sh}" -lc \'printf "__GVPATH__%s" "$PATH"\' 2>/dev/null </dev/null); P=${P##*__GVPATH__}; ' +
  'PATH="${P:+$P:}$HOME/.local/bin:$HOME/.opencode/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; export PATH; exec "$@" </dev/null';

export async function runAgentOnce(root, on, argv, timeout = 180000) {
  const r = await exec("sh", ["-c", AGENT_WRAP, "gv-agent", ...argv], { cwd: root, on, timeout });
  if (r.code !== 0) {
    const msg = (r.stderr || r.stdout || `${argv[0]} exited with ${r.code}`).trim();
    throw new Error(r.code === 127 ? `${argv[0]} not found on PATH` : msg.split("\n").slice(-3).join(" "));
  }
  return r.stdout;
}
