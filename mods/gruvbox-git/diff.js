// VS Code-grade Diff Engine:
// - Parses full-context (-U99999) or standard unified diffs
// - Composites Gruvbox syntax highlighting with word-level inline diffs
// - Folds long unchanged runs (CTX = 3) with click-to-expand fold bars
// - Synthesizes exact per-hunk patches for git apply --cached / --reverse

import { langFromPath, tokenizeLine, compositeSpans } from "./syntax.js";

const CTX = 3;
const MAX_LINES = 15000;
const MAX_LINE_LEN = 3000;
const wideGlyph =
  /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;

export function displayColumns(text) {
  if (!text) return 0;
  let cols = text.length;
  for (const g of text.match(wideGlyph) ?? []) {
    if (g.length === 1) cols++;
  }
  return cols;
}

export function untab(text) {
  if (!text || !text.includes("\t")) return text;
  return text.replace(/[^\t]*\t/g, (s) => {
    const len = s.length - 1;
    return s.slice(0, -1).padEnd(len - (len % 4) + 4);
  });
}

function clampLine(text) {
  if (text.length <= MAX_LINE_LEN) return text;
  return text.slice(0, MAX_LINE_LEN) + "… (truncated)";
}

function mergeSegments(segs) {
  const out = [];
  for (const s of segs) {
    if (!s.text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.changed === s.changed) prev.text += s.text;
    else out.push({ text: s.text, changed: s.changed });
  }
  return out;
}

function tokenizeWords(str) {
  return str.match(/[A-Za-z0-9_]+|\s+|[^A-Za-z0-9_\s]/g) ?? [];
}

function prefixSuffixDiff(oldStr, newStr) {
  let p = 0;
  while (p < oldStr.length && p < newStr.length && oldStr[p] === newStr[p]) p++;
  let s = 0;
  while (
    s < oldStr.length - p &&
    s < newStr.length - p &&
    oldStr[oldStr.length - 1 - s] === newStr[newStr.length - 1 - s]
  ) {
    s++;
  }
  const common = p + s;
  const maxLen = Math.max(oldStr.length, newStr.length);
  if (maxLen > 0 && common / maxLen < 0.2) {
    return {
      oldSegs: [{ text: oldStr, changed: false }],
      newSegs: [{ text: newStr, changed: false }],
    };
  }
  return {
    oldSegs: mergeSegments([
      { text: oldStr.slice(0, p), changed: false },
      { text: oldStr.slice(p, oldStr.length - s), changed: true },
      { text: s ? oldStr.slice(oldStr.length - s) : "", changed: false },
    ]),
    newSegs: mergeSegments([
      { text: newStr.slice(0, p), changed: false },
      { text: newStr.slice(p, newStr.length - s), changed: true },
      { text: s ? newStr.slice(newStr.length - s) : "", changed: false },
    ]),
  };
}

export function inlineDiff(oldStr, newStr) {
  if (!oldStr || !newStr || oldStr === newStr) {
    return {
      oldSegs: [{ text: oldStr || " ", changed: false }],
      newSegs: [{ text: newStr || " ", changed: false }],
    };
  }
  if (oldStr.length > 400 || newStr.length > 400) return prefixSuffixDiff(oldStr, newStr);

  const a = tokenizeWords(oldStr);
  const b = tokenizeWords(newStr);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);
  if (!midA.length && !midB.length) {
    return {
      oldSegs: [{ text: oldStr, changed: false }],
      newSegs: [{ text: newStr, changed: false }],
    };
  }
  const prefix = a.slice(0, start).join("");
  const suffix = a.slice(endA + 1).join("");

  if (midA.length <= 48 && midB.length <= 48) {
    const m = midA.length;
    const n = midB.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const oldSegs = prefix ? [{ text: prefix, changed: false }] : [];
    const newSegs = prefix ? [{ text: prefix, changed: false }] : [];
    let i = 0;
    let j = 0;
    let matched = prefix.length + suffix.length;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        oldSegs.push({ text: midA[i], changed: false });
        newSegs.push({ text: midB[j], changed: false });
        matched += midA[i].length;
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        oldSegs.push({ text: midA[i++], changed: true });
      } else {
        newSegs.push({ text: midB[j++], changed: true });
      }
    }
    while (i < m) oldSegs.push({ text: midA[i++], changed: true });
    while (j < n) newSegs.push({ text: midB[j++], changed: true });
    if (suffix) {
      oldSegs.push({ text: suffix, changed: false });
      newSegs.push({ text: suffix, changed: false });
    }
    const total = Math.max(oldStr.length, newStr.length);
    if (total > 0 && matched / total < 0.2) {
      return {
        oldSegs: [{ text: oldStr, changed: false }],
        newSegs: [{ text: newStr, changed: false }],
      };
    }
    return { oldSegs: mergeSegments(oldSegs), newSegs: mergeSegments(newSegs) };
  }
  return prefixSuffixDiff(oldStr, newStr);
}

// Reconstruct exact single-hunk unified patches from parsed change clusters.
function extractHunkPatches(rawEntries) {
  // rawEntries: [{ kind: "ctx"|"del"|"add"|"noeol", oldNum, newNum, raw }]
  // Find change indices (del or add).
  const changeRuns = [];
  let i = 0;
  while (i < rawEntries.length) {
    if (rawEntries[i].kind === "del" || rawEntries[i].kind === "add") {
      const start = i;
      while (
        i < rawEntries.length &&
        (rawEntries[i].kind === "del" || rawEntries[i].kind === "add" || rawEntries[i].kind === "noeol")
      ) {
        i++;
      }
      changeRuns.push({ start, end: i - 1 });
    } else {
      i++;
    }
  }
  if (!changeRuns.length) return [];

  // Merge runs separated by <= 2 * CTX context lines into logical hunks (matching git diff -U3).
  const clusters = [];
  for (const run of changeRuns) {
    const prev = clusters[clusters.length - 1];
    if (prev && run.start - prev.end - 1 <= CTX * 2) {
      prev.end = run.end;
    } else {
      clusters.push({ ...run });
    }
  }

  return clusters.map((c, index) => {
    // Expand up to CTX context lines before and after, stopping at file boundaries or hunk breaks.
    let s = c.start;
    let lead = 0;
    while (s > 0 && lead < CTX && rawEntries[s - 1].kind === "ctx") {
      s--;
      lead++;
    }
    let e = c.end;
    let trail = 0;
    while (e + 1 < rawEntries.length && trail < CTX && rawEntries[e + 1].kind === "ctx") {
      e++;
      trail++;
    }
    if (e + 1 < rawEntries.length && rawEntries[e + 1].kind === "noeol") e++;

    const slice = rawEntries.slice(s, e + 1);
    let oldCount = 0;
    let newCount = 0;
    let oldStart = null;
    let newStart = null;
    const rawLines = [];

    for (const item of slice) {
      rawLines.push(item.raw);
      if (item.kind === "ctx") {
        if (oldStart === null) oldStart = item.oldNum;
        if (newStart === null) newStart = item.newNum;
        oldCount++;
        newCount++;
      } else if (item.kind === "del") {
        if (oldStart === null) oldStart = item.oldNum;
        oldCount++;
      } else if (item.kind === "add") {
        if (newStart === null) newStart = item.newNum;
        newCount++;
      }
    }

    // Standard git unified diff convention when a hunk is pure insertion or pure deletion.
    if (oldStart === null) {
      let prevOld = 0;
      for (let k = s - 1; k >= 0; k--) {
        if (rawEntries[k].oldNum != null) { prevOld = rawEntries[k].oldNum; break; }
      }
      oldStart = prevOld;
    }
    if (newStart === null) {
      let prevNew = 0;
      for (let k = s - 1; k >= 0; k--) {
        if (rawEntries[k].newNum != null) { prevNew = rawEntries[k].newNum; break; }
      }
      newStart = prevNew;
    }

    const header = `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`;
    return {
      index,
      header,
      rangeLabel: header,
      oldStart,
      oldCount,
      newStart,
      newCount,
      rawLines,
      firstChangeEntry: c.start,
    };
  });
}

export function buildHunkPatch(headerLines, hunk) {
  if (!headerLines?.length || !hunk) return null;
  return [...headerLines, hunk.header, ...hunk.rawLines].join("\n") + "\n";
}

// Parse unified diff (full-context or standard) into a reusable DiffDocument.
export function parseUnifiedDiff(rawText, filePath = null) {
  if (!rawText) return buildMessageDiff("No diff available");
  const lang = langFromPath(filePath);
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();

  const headers = [];
  const rawSections = []; // Each @@ section from git diff
  let section = null;
  let totalLines = 0;
  let truncated = false;

  for (const line of lines) {
    if (line.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
      if (m) {
        section = {
          oldLine: Number(m[1]),
          newLine: Number(m[3]),
          contextLabel: (m[5] ?? "").trim(),
          entries: [],
        };
        rawSections.push(section);
        continue;
      }
    }
    if (!section) {
      headers.push(line);
      continue;
    }
    if (totalLines >= MAX_LINES) {
      truncated = true;
      continue;
    }
    totalLines++;
    if (line.startsWith("\\")) {
      section.entries.push({ kind: "noeol", oldNum: null, newNum: null, raw: line, text: line });
    } else if (line.startsWith("-")) {
      section.entries.push({
        kind: "del",
        oldNum: section.oldLine++,
        newNum: null,
        raw: line,
        text: clampLine(untab(line.slice(1))),
      });
    } else if (line.startsWith("+")) {
      section.entries.push({
        kind: "add",
        oldNum: null,
        newNum: section.newLine++,
        raw: line,
        text: clampLine(untab(line.slice(1))),
      });
    } else if (line.startsWith(" ")) {
      section.entries.push({
        kind: "ctx",
        oldNum: section.oldLine++,
        newNum: section.newLine++,
        raw: line,
        text: clampLine(untab(line.slice(1))),
      });
    }
  }

  // Synthesize hunks across each section and attach syntax tokens once.
  const hunks = [];
  const baseUnified = [];
  const baseSplit = [];
  let maxUnifiedCols = 40;
  let maxSplitCols = 30;
  let maxLineNum = 10;
  let oldBlock = false;
  let newBlock = false;

  for (let sIdx = 0; sIdx < rawSections.length; sIdx++) {
    const sec = rawSections[sIdx];
    const secHunks = extractHunkPatches(sec.entries);
    const hunkByFirstEntry = new Map();
    for (const h of secHunks) {
      h.index = hunks.length;
      h.contextLabel = sec.contextLabel;
      hunks.push(h);
      hunkByFirstEntry.set(h.firstChangeEntry, h);
    }

    if (sIdx > 0 && baseUnified.length > 0) {
      baseUnified.push({ kind: "gap" });
      baseSplit.push({ kind: "gap" });
    }

    const entries = sec.entries;
    let i = 0;
    while (i < entries.length) {
      const e = entries[i];
      if (e.kind === "noeol") {
        i++;
        continue;
      }
      if (e.kind === "ctx") {
        if (e.oldNum > maxLineNum) maxLineNum = e.oldNum;
        if (e.newNum > maxLineNum) maxLineNum = e.newNum;
        const cols = displayColumns(e.text);
        if (cols > maxUnifiedCols) maxUnifiedCols = cols;
        if (cols > maxSplitCols) maxSplitCols = cols;

        const tok = tokenizeLine(e.text, lang, newBlock);
        oldBlock = tok.inBlock;
        newBlock = tok.inBlock;
        const spans = compositeSpans(e.text, tok.tokens, null);

        baseUnified.push({ kind: "ctx", oldNum: e.oldNum, newNum: e.newNum, text: e.text || " ", spans });
        baseSplit.push({
          kind: "ctx",
          left: { kind: "ctx", num: e.oldNum, text: e.text || " ", spans },
          right: { kind: "ctx", num: e.newNum, text: e.text || " ", spans },
        });
        i++;
        continue;
      }

      // Change cluster (del* add*)
      const hunkMeta = hunkByFirstEntry.get(i) ?? null;
      const dels = [];
      const adds = [];
      while (i < entries.length && entries[i].kind === "del") {
        const d = entries[i++];
        if (d.oldNum > maxLineNum) maxLineNum = d.oldNum;
        const tok = tokenizeLine(d.text, lang, oldBlock);
        oldBlock = tok.inBlock;
        dels.push({ ...d, tokens: tok.tokens });
      }
      while (i < entries.length && entries[i].kind === "noeol") i++;
      while (i < entries.length && entries[i].kind === "add") {
        const a = entries[i++];
        if (a.newNum > maxLineNum) maxLineNum = a.newNum;
        const tok = tokenizeLine(a.text, lang, newBlock);
        newBlock = tok.inBlock;
        adds.push({ ...a, tokens: tok.tokens });
      }
      while (i < entries.length && entries[i].kind === "noeol") i++;

      const pairs = Math.max(dels.length, adds.length);
      const uDels = [];
      const uAdds = [];

      for (let k = 0; k < pairs; k++) {
        const d = dels[k];
        const a = adds[k];
        let oldDiffSegs = null;
        let newDiffSegs = null;
        if (d && a) {
          const id = inlineDiff(d.text, a.text);
          oldDiffSegs = id.oldSegs;
          newDiffSegs = id.newSegs;
        }
        const leftSpans = d ? compositeSpans(d.text, d.tokens, oldDiffSegs) : null;
        const rightSpans = a ? compositeSpans(a.text, a.tokens, newDiffSegs) : null;

        if (d) {
          const cols = displayColumns(d.text);
          if (cols > maxUnifiedCols) maxUnifiedCols = cols;
          if (cols > maxSplitCols) maxSplitCols = cols;
          uDels.push({
            kind: "del",
            oldNum: d.oldNum,
            newNum: null,
            text: d.text || " ",
            spans: leftSpans,
            hunkIndex: k === 0 && hunkMeta ? hunkMeta.index : null,
          });
        }
        if (a) {
          const cols = displayColumns(a.text);
          if (cols > maxUnifiedCols) maxUnifiedCols = cols;
          if (cols > maxSplitCols) maxSplitCols = cols;
          uAdds.push({
            kind: "add",
            oldNum: null,
            newNum: a.newNum,
            text: a.text || " ",
            spans: rightSpans,
            hunkIndex: k === 0 && !dels.length && hunkMeta ? hunkMeta.index : null,
          });
        }
        baseSplit.push({
          kind: "chg",
          hunkIndex: k === 0 && hunkMeta ? hunkMeta.index : null,
          left: d ? { kind: "del", num: d.oldNum, text: d.text || " ", spans: leftSpans } : { kind: "empty" },
          right: a ? { kind: "add", num: a.newNum, text: a.text || " ", spans: rightSpans } : { kind: "empty" },
        });
      }
      for (const r of uDels) baseUnified.push(r);
      for (const r of uAdds) baseUnified.push(r);
    }
  }

  if (truncated) {
    const notice = { kind: "meta", text: `… Diff truncated after ${MAX_LINES} lines for smooth rendering` };
    baseUnified.push(notice);
    baseSplit.push(notice);
  }

  const hasPatchHeaders = headers.some((l) => l.startsWith("--- ")) && headers.some((l) => l.startsWith("+++ "));
  return {
    headers,
    hunks,
    baseUnified,
    baseSplit,
    maxUnifiedCols,
    maxSplitCols,
    maxLineNum,
    canApplyHunks: hasPatchHeaders && hunks.length > 0 && !truncated,
    truncated,
    isMessage: false,
  };
}

// Build display rows with VS Code-style collapsible unchanged regions + clickable hunk bars.
export function buildViewRows(doc, { mode = "split", collapse = true, expandedFolds = new Set() } = {}) {
  const base = mode === "split" ? doc.baseSplit : doc.baseUnified;
  if (!base || !base.length) return { rows: [], hunkRows: [] };

  const out = [];
  const hunkRows = [];
  let i = 0;

  while (i < base.length) {
    const row = base[i];
    if (row.kind === "ctx" && collapse) {
      let j = i;
      while (j < base.length && base[j].kind === "ctx") j++;
      const head = i === 0 ? 0 : CTX;
      const tail = j === base.length ? 0 : CTX;
      const hidden = j - i - head - tail;
      if (hidden > 2 && !expandedFolds.has(i)) {
        for (let k = i; k < i + head; k++) out.push(base[k]);
        const firstHidden = base[i + head];
        const lastHidden = base[j - tail - 1];
        const startLine = mode === "split" ? firstHidden.right?.num : firstHidden.newNum;
        const endLine = mode === "split" ? lastHidden.right?.num : lastHidden.newNum;
        out.push({
          kind: "fold",
          foldId: i,
          hiddenCount: hidden,
          startLine,
          endLine,
        });
        for (let k = j - tail; k < j; k++) out.push(base[k]);
      } else {
        for (let k = i; k < j; k++) out.push(base[k]);
      }
      i = j;
      continue;
    }

    if (row.kind === "gap") {
      i++;
      continue;
    }

    if (row.hunkIndex != null && doc.hunks[row.hunkIndex]) {
      const h = doc.hunks[row.hunkIndex];
      hunkRows.push(out.length);
      out.push({
        kind: "hunk",
        hunkIndex: h.index,
        rangeLabel: h.rangeLabel,
        contextLabel: h.contextLabel || "",
      });
    }

    out.push(row);
    i++;
  }

  return { rows: out, hunkRows };
}

export function buildUntrackedDiff(text, path) {
  const lang = langFromPath(path);
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.endsWith("\n") ? normalized.slice(0, -1).split("\n") : normalized.split("\n");
  const count = lines.length;
  const shown = lines.slice(0, MAX_LINES);

  const hunk = {
    index: 0,
    header: `@@ -0,0 +1,${count} @@`,
    rangeLabel: `@@ -0,0 +1,${count} @@`,
    contextLabel: `New untracked file · ${count} lines`,
    rawLines: [],
  };
  const baseUnified = [];
  const baseSplit = [];
  let maxCols = 40;
  let inBlock = false;

  for (let i = 0; i < shown.length; i++) {
    const clean = clampLine(untab(shown[i]));
    const cols = displayColumns(clean);
    if (cols > maxCols) maxCols = cols;
    const tok = tokenizeLine(clean, lang, inBlock);
    inBlock = tok.inBlock;
    const spans = compositeSpans(clean, tok.tokens, null);

    baseUnified.push({
      kind: "add",
      oldNum: null,
      newNum: i + 1,
      text: clean || " ",
      spans,
      hunkIndex: i === 0 ? 0 : null,
    });
    baseSplit.push({
      kind: "chg",
      hunkIndex: i === 0 ? 0 : null,
      left: { kind: "empty" },
      right: { kind: "add", num: i + 1, text: clean || " ", spans },
    });
  }

  if (count > MAX_LINES) {
    const notice = { kind: "meta", text: `… Showing first ${MAX_LINES} of ${count} lines of ${path}` };
    baseUnified.push(notice);
    baseSplit.push(notice);
  }

  return {
    headers: [],
    hunks: [hunk],
    baseUnified,
    baseSplit,
    maxUnifiedCols: maxCols,
    maxSplitCols: maxCols,
    maxLineNum: Math.max(10, count),
    canApplyHunks: false,
    truncated: count > MAX_LINES,
    isMessage: false,
  };
}

export function buildMessageDiff(message) {
  const row = { kind: "meta", text: message };
  return {
    headers: [],
    hunks: [],
    baseUnified: [row],
    baseSplit: [row],
    maxUnifiedCols: Math.max(40, message.length),
    maxSplitCols: Math.max(40, message.length),
    maxLineNum: 10,
    canApplyHunks: false,
    truncated: false,
    isMessage: true,
    message,
  };
}
