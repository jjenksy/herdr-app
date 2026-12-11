// Fast, pure-JS Gruvbox Dark Hard syntax tokenizer for diff lines.
// Produces sorted, non-overlapping spans [{ s, e, k }] per line, where k is:
// "kw" | "str" | "num" | "cmt" | "fn" | "type" | "prop"

const EXT_LANG = {
  js: "js", mjs: "js", cjs: "js", jsx: "js",
  ts: "ts", mts: "ts", cts: "ts", tsx: "ts",
  java: "java", kt: "java", kts: "java", scala: "java", groovy: "java", gradle: "java",
  py: "py", pyi: "py",
  go: "go",
  rs: "rust",
  c: "c", h: "c", cc: "c", cpp: "c", cxx: "c", hpp: "c", cs: "c", swift: "c",
  rb: "rb",
  json: "json", jsonc: "json",
  yml: "yaml", yaml: "yaml",
  toml: "toml", ini: "toml", properties: "toml", conf: "toml", cfg: "toml", env: "toml",
  sh: "sh", bash: "sh", zsh: "sh", fish: "sh",
  sql: "sql",
  html: "xml", htm: "xml", xml: "xml", svg: "xml", plist: "xml",
  css: "css", scss: "css", sass: "css", less: "css",
  md: "md", mdx: "md", markdown: "md",
  tf: "hcl", tfvars: "hcl", hcl: "hcl",
};

const NAME_LANG = {
  dockerfile: "sh",
  makefile: "sh",
  ".zshrc": "sh",
  ".bashrc": "sh",
  ".gitignore": "sh",
  "cargo.toml": "toml",
  "pom.xml": "xml",
  "build.gradle": "java",
};

export function langFromPath(path) {
  if (!path) return null;
  const base = path.split("/").pop().toLowerCase();
  if (NAME_LANG[base]) return NAME_LANG[base];
  if (base.startsWith("dockerfile.")) return "sh";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return null;
  return EXT_LANG[base.slice(dot + 1)] ?? null;
}

const KEYWORDS = {
  js: new Set([
    "async", "await", "break", "case", "catch", "class", "const", "continue", "default",
    "delete", "do", "else", "export", "extends", "finally", "for", "from", "function",
    "if", "import", "in", "instanceof", "let", "new", "of", "return", "static", "super",
    "switch", "this", "throw", "try", "typeof", "var", "void", "while", "yield",
  ]),
  ts: new Set([
    "abstract", "as", "async", "await", "break", "case", "catch", "class", "const", "continue",
    "declare", "default", "delete", "do", "else", "enum", "export", "extends", "finally", "for",
    "from", "function", "if", "implements", "import", "in", "infer", "instanceof", "interface",
    "is", "keyof", "let", "module", "namespace", "new", "of", "override", "private", "protected",
    "public", "readonly", "return", "satisfies", "static", "super", "switch", "this", "throw",
    "try", "type", "typeof", "var", "void", "while", "yield",
  ]),
  java: new Set([
    "abstract", "boolean", "break", "byte", "case", "catch", "char", "class", "const", "continue",
    "data", "default", "do", "double", "else", "enum", "extends", "final", "finally", "float",
    "for", "fun", "if", "implements", "import", "in", "instanceof", "int", "interface", "internal",
    "long", "new", "object", "open", "override", "package", "private", "protected", "public",
    "record", "return", "sealed", "short", "static", "super", "suspend", "switch", "this",
    "throw", "throws", "try", "val", "var", "void", "when", "while",
  ]),
  py: new Set([
    "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif",
    "else", "except", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda",
    "match", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield",
  ]),
  go: new Set([
    "break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough",
    "for", "func", "go", "goto", "if", "import", "interface", "map", "package", "range",
    "return", "select", "struct", "switch", "type", "var",
  ]),
  rust: new Set([
    "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum",
    "extern", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod", "move", "mut",
    "pub", "ref", "return", "self", "Self", "static", "struct", "super", "trait", "type",
    "unsafe", "use", "where", "while",
  ]),
  c: new Set([
    "auto", "break", "case", "catch", "class", "const", "constexpr", "continue", "default",
    "delete", "do", "else", "enum", "extern", "for", "func", "guard", "if", "import", "in",
    "inline", "let", "namespace", "new", "override", "private", "protected", "public", "return",
    "sizeof", "static", "struct", "switch", "template", "this", "throw", "try", "typedef",
    "typename", "union", "using", "var", "virtual", "void", "while",
  ]),
  rb: new Set([
    "and", "begin", "break", "case", "class", "def", "do", "else", "elsif", "end", "ensure",
    "for", "if", "in", "module", "next", "not", "or", "rescue", "retry", "return", "self",
    "super", "then", "unless", "until", "when", "while", "yield",
  ]),
  sh: new Set([
    "case", "do", "done", "elif", "else", "esac", "export", "fi", "for", "function", "if",
    "in", "local", "readonly", "return", "shift", "then", "unset", "until", "while",
  ]),
  sql: new Set([
    "select", "from", "where", "join", "left", "right", "inner", "outer", "on", "as", "and",
    "or", "not", "in", "is", "null", "insert", "into", "values", "update", "set", "delete",
    "create", "alter", "drop", "table", "index", "view", "group", "by", "order", "having",
    "limit", "offset", "distinct", "case", "when", "then", "else", "end", "union", "with",
  ]),
  hcl: new Set([
    "resource", "data", "variable", "output", "locals", "module", "provider", "terraform",
    "for", "in", "if", "dynamic", "content",
  ]),
};

const CONSTANTS = new Set(["true", "false", "null", "undefined", "None", "True", "False", "nil", "NaN", "Infinity"]);
const BUILTIN_TYPES = new Set([
  "string", "number", "boolean", "any", "unknown", "never", "object", "symbol", "bigint",
  "String", "Number", "Boolean", "Array", "Map", "Set", "Promise", "Error", "Record",
  "i8", "i16", "i32", "i64", "isize", "u8", "u16", "u32", "u64", "usize", "f32", "f64", "bool", "str",
  "Vec", "Option", "Result", "Box", "Arc", "Rc", "int", "float", "dict", "list", "tuple", "byte", "rune",
]);

const isIdentStart = (c) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_" || c === "$";
const isIdent = (c) => isIdentStart(c) || (c >= "0" && c <= "9");
const isDigit = (c) => c >= "0" && c <= "9";

function readString(line, start, quote) {
  let i = start + 1;
  while (i < line.length) {
    if (line[i] === "\\" && quote !== "`") i += 2;
    else if (line[i] === quote) return i + 1;
    else i++;
  }
  return line.length;
}

export function tokenizeLine(line, lang, inBlock = false) {
  if (!line || !lang || line.length > 1000) return { tokens: null, inBlock };
  const n = line.length;
  const out = [];
  const push = (s, e, k) => {
    if (e > s) out.push({ s, e, k });
  };

  if (lang === "json") {
    let i = 0;
    while (i < n) {
      const c = line[i];
      if (c === "/" && line[i + 1] === "/") { push(i, n, "cmt"); break; }
      if (c === '"') {
        const e = readString(line, i, '"');
        let j = e;
        while (j < n && line[j] === " ") j++;
        push(i, e, line[j] === ":" ? "prop" : "str");
        i = e;
        continue;
      }
      if (isDigit(c) || (c === "-" && isDigit(line[i + 1]))) {
        let j = i + 1;
        while (j < n && /[0-9.eE+-]/.test(line[j])) j++;
        push(i, j, "num");
        i = j;
        continue;
      }
      if (isIdentStart(c)) {
        let j = i + 1;
        while (j < n && isIdent(line[j])) j++;
        if (CONSTANTS.has(line.slice(i, j))) push(i, j, "num");
        i = j;
        continue;
      }
      i++;
    }
    return { tokens: out.length ? out : null, inBlock: false };
  }

  if (lang === "yaml" || lang === "toml") {
    const trimmed = line.trimStart();
    const lead = n - trimmed.length;
    if (trimmed.startsWith("#")) { push(lead, n, "cmt"); return { tokens: out, inBlock: false }; }
    if (lang === "toml" && trimmed.startsWith("[")) { push(lead, n, "type"); return { tokens: out, inBlock: false }; }
    const sep = lang === "yaml" ? line.indexOf(":", lead) : line.indexOf("=", lead);
    let i = lead;
    if (sep > lead && !trimmed.startsWith("- ")) {
      push(lead, sep, "prop");
      i = sep + 1;
    }
    while (i < n) {
      const c = line[i];
      if (c === "#") { push(i, n, "cmt"); break; }
      if (c === '"' || c === "'") { const e = readString(line, i, c); push(i, e, "str"); i = e; continue; }
      if (isDigit(c) && (i === 0 || /[\s,:=[\](-]/.test(line[i - 1]))) {
        let j = i + 1;
        while (j < n && /[0-9._eE+-]/.test(line[j])) j++;
        push(i, j, "num");
        i = j;
        continue;
      }
      if (isIdentStart(c)) {
        let j = i + 1;
        while (j < n && isIdent(line[j])) j++;
        if (CONSTANTS.has(line.slice(i, j))) push(i, j, "num");
        i = j;
        continue;
      }
      i++;
    }
    return { tokens: out.length ? out : null, inBlock: false };
  }

  if (lang === "md") {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("#")) { push(0, n, "fn"); return { tokens: out, inBlock: false }; }
    if (trimmed.startsWith(">")) { push(0, n, "cmt"); return { tokens: out, inBlock: false }; }
    if (trimmed.startsWith("```")) { push(0, n, "type"); return { tokens: out, inBlock: false }; }
    let i = 0;
    while (i < n) {
      if (line[i] === "`") {
        const e = line.indexOf("`", i + 1);
        if (e > i) { push(i, e + 1, "str"); i = e + 1; continue; }
      }
      i++;
    }
    return { tokens: out.length ? out : null, inBlock: false };
  }

  if (lang === "xml") {
    let i = 0;
    while (i < n) {
      if (line.startsWith("<!--", i)) {
        const e = line.indexOf("-->", i + 4);
        push(i, e < 0 ? n : e + 3, "cmt");
        i = e < 0 ? n : e + 3;
        continue;
      }
      if (line[i] === "<") {
        let j = i + 1;
        if (line[j] === "/" || line[j] === "!") j++;
        const ts = j;
        while (j < n && /[A-Za-z0-9_:-]/.test(line[j])) j++;
        if (j > ts) push(ts, j, "kw");
        i = j;
        continue;
      }
      if (line[i] === '"' || line[i] === "'") {
        const e = readString(line, i, line[i]);
        push(i, e, "str");
        i = e;
        continue;
      }
      if (isIdentStart(line[i])) {
        let j = i + 1;
        while (j < n && /[A-Za-z0-9_:-]/.test(line[j])) j++;
        if (line[j] === "=") push(i, j, "prop");
        i = j;
        continue;
      }
      i++;
    }
    return { tokens: out.length ? out : null, inBlock: false };
  }

  if (lang === "css") {
    let i = 0;
    while (i < n) {
      const c = line[i];
      if (c === "/" && line[i + 1] === "*") {
        const e = line.indexOf("*/", i + 2);
        push(i, e < 0 ? n : e + 2, "cmt");
        i = e < 0 ? n : e + 2;
        continue;
      }
      if (c === "/" && line[i + 1] === "/") { push(i, n, "cmt"); break; }
      if (c === '"' || c === "'") { const e = readString(line, i, c); push(i, e, "str"); i = e; continue; }
      if (c === "#" && /[0-9a-fA-F]/.test(line[i + 1] ?? "")) {
        let j = i + 1;
        while (j < n && /[0-9a-fA-F]/.test(line[j])) j++;
        push(i, j, "num");
        i = j;
        continue;
      }
      if (c === "@") {
        let j = i + 1;
        while (j < n && /[A-Za-z0-9_-]/.test(line[j])) j++;
        push(i, j, "kw");
        i = j;
        continue;
      }
      if (isDigit(c)) {
        let j = i + 1;
        while (j < n && /[0-9.a-zA-Z%]/.test(line[j])) j++;
        push(i, j, "num");
        i = j;
        continue;
      }
      if (/[A-Za-z_-]/.test(c)) {
        let j = i + 1;
        while (j < n && /[A-Za-z0-9_-]/.test(line[j])) j++;
        let k = j;
        while (k < n && line[k] === " ") k++;
        if (line[k] === ":" && line[k + 1] !== ":") push(i, j, "prop");
        else if (line[k] === "(") push(i, j, "fn");
        i = j;
        continue;
      }
      i++;
    }
    return { tokens: out.length ? out : null, inBlock: false };
  }

  // General programming languages
  const hasSlashCmt = lang !== "py" && lang !== "rb" && lang !== "sh" && lang !== "sql";
  const hasHashCmt = lang === "py" || lang === "rb" || lang === "sh" || lang === "hcl";
  const hasDashCmt = lang === "sql";
  const hasBlockCmt = hasSlashCmt || lang === "sql";
  const kwSet = KEYWORDS[lang] ?? KEYWORDS.js;
  const ciKw = lang === "sql";

  let i = 0;
  if (inBlock && hasBlockCmt) {
    const end = line.indexOf("*/");
    if (end < 0) { push(0, n, "cmt"); return { tokens: out, inBlock: true }; }
    push(0, end + 2, "cmt");
    i = end + 2;
    inBlock = false;
  }

  while (i < n) {
    const c = line[i];
    if (hasSlashCmt && c === "/" && line[i + 1] === "/") { push(i, n, "cmt"); break; }
    if (hasBlockCmt && c === "/" && line[i + 1] === "*") {
      const end = line.indexOf("*/", i + 2);
      if (end < 0) { push(i, n, "cmt"); return { tokens: out, inBlock: true }; }
      push(i, end + 2, "cmt");
      i = end + 2;
      continue;
    }
    if (hasHashCmt && c === "#") { push(i, n, "cmt"); break; }
    if (hasDashCmt && c === "-" && line[i + 1] === "-") { push(i, n, "cmt"); break; }

    if (c === "@" && (lang === "java" || lang === "ts" || lang === "js" || lang === "py") && i + 1 < n && isIdentStart(line[i + 1])) {
      let j = i + 2;
      while (j < n && isIdent(line[j])) j++;
      push(i, j, "type");
      i = j;
      continue;
    }

    if (c === '"' || c === "'" || (c === "`" && (lang === "js" || lang === "ts" || lang === "go" || lang === "sh"))) {
      if (lang === "rust" && c === "'" && i + 1 < n && isIdentStart(line[i + 1]) && line[i + 2] !== "'") {
        let j = i + 2;
        while (j < n && isIdent(line[j])) j++;
        push(i, j, "type");
        i = j;
        continue;
      }
      const e = readString(line, i, c);
      push(i, e, "str");
      i = e;
      continue;
    }

    if (isDigit(c) && (i === 0 || !isIdent(line[i - 1]))) {
      let j = i + 1;
      while (j < n && /[0-9a-fA-FxXoObB._eE]/.test(line[j])) j++;
      push(i, j, "num");
      i = j;
      continue;
    }

    if (isIdentStart(c)) {
      let j = i + 1;
      while (j < n && isIdent(line[j])) j++;
      const word = line.slice(i, j);
      const lookup = ciKw ? word.toLowerCase() : word;
      if (kwSet.has(lookup)) push(i, j, "kw");
      else if (CONSTANTS.has(word)) push(i, j, "num");
      else if (BUILTIN_TYPES.has(word)) push(i, j, "type");
      else if (line[j] === "(") push(i, j, "fn");
      else if (word.length > 1 && word[0] >= "A" && word[0] <= "Z" && /[a-z]/.test(word)) push(i, j, "type");
      i = j;
      continue;
    }
    i++;
  }

  return { tokens: out.length ? out : null, inBlock };
}

// Gruvbox Dark Hard syntax palette mapped onto theme tokens.
export function syntaxColor(kind, t, fallback) {
  switch (kind) {
    case "kw": return t.ansi9 ?? "#fb4934";     // bright red
    case "str": return t.ansi10 ?? "#b8bb26";   // bright green
    case "num": return t.ansi13 ?? "#d3869b";   // bright purple
    case "fn": return t.ansi11 ?? "#fabd2f";    // bright yellow
    case "type": return t.ansi14 ?? "#8ec07c";  // bright aqua
    case "prop": return t.ansi12 ?? "#83a598";  // bright blue
    case "cmt": return t.dim ?? "#928374";      // gray
    default: return fallback;
  }
}

// Composite syntax tokens [{ s, e, k }] with inline word-diff segments [{ text, changed }]
// into a minimal list of [{ text, k, changed }] spans for fast GPUI rendering.
export function compositeSpans(text, tokens, diffSegs) {
  if (!text) return [{ text: " ", k: null, changed: false }];
  const n = text.length;
  const cuts = new Set([0, n]);

  // Build diff ranges from diffSegs
  const diffRanges = [];
  if (diffSegs && diffSegs.length) {
    let pos = 0;
    for (const seg of diffSegs) {
      const end = pos + seg.text.length;
      if (seg.changed) {
        diffRanges.push([pos, end]);
        cuts.add(pos);
        cuts.add(end);
      }
      pos = end;
    }
  }

  if (tokens && tokens.length) {
    for (const tk of tokens) {
      if (tk.s < n) cuts.add(tk.s);
      if (tk.e <= n) cuts.add(tk.e);
    }
  }

  const pts = [...cuts].filter((p) => p >= 0 && p <= n).sort((a, b) => a - b);
  const out = [];
  let ti = 0;
  let di = 0;

  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (b <= a) continue;
    while (tokens && ti < tokens.length && tokens[ti].e <= a) ti++;
    while (di < diffRanges.length && diffRanges[di][1] <= a) di++;
    const k = tokens && ti < tokens.length && tokens[ti].s <= a && tokens[ti].e >= b ? tokens[ti].k : null;
    const changed = di < diffRanges.length && diffRanges[di][0] <= a && diffRanges[di][1] >= b;
    const slice = text.slice(a, b);
    const prev = out[out.length - 1];
    if (prev && prev.k === k && prev.changed === changed) prev.text += slice;
    else out.push({ text: slice, k, changed });
  }

  return out.length ? out : [{ text, k: null, changed: false }];
}
