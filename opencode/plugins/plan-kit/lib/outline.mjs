// A file in few lines: what is in it, with names, signatures and line numbers; then the text of only the parts that are asked for.
// A whole Java or React file is thousands of tokens, and the agent touches one method of it. No compiler, no memory on disk.
//   outline(name, text) → [{ name, from, to, sign, kind, kids }] · outlineText(name, text) → the short version · pickParts(name, text, show) → the parts
import fs from "node:fs";
import path from "node:path";
import { clean, lex, liner } from "./codeindex.mjs";
import { clip } from "./util.mjs";

const WHOLE = 5000, isJava = (f) => /\.(java|kt|groovy)$/i.test(f), isTs = (f) => /\.([cm]?[jt]sx?)$/i.test(f);
const flat = (s, max = 200) => clip(s.replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+([),;])/g, "$1").trim(), max);

// ---------- Java: classes, fields, constructors and methods
function java(text) {
  const { code } = lex(text, true), line = liner(text), top = [], stack = []; let par = 0, depth = 0, from = 0, field = null;
  const start = (a) => a + (code.slice(a).search(/\S/) + 1 || 1) - 1, put = (x) => { (stack.at(-1)?.item.kids ?? top).push(x); return x; };
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === "(" || c === "[") par++; else if (c === ")" || c === "]") { if (par) par--; }
    else if (!par && (c === "{" || c === "}" || c === ";")) {
      const head = code.slice(from, i), owner = stack.at(-1), member = owner ? depth === owner.depth + 1 : depth === 0, a = start(from), bare = clean(head.replace(/@interface\b/, "\u0001interface")).replace("\u0001", "@");
      if (c === "}") { depth--; if (owner?.depth === depth) { owner.item.to = line(i); stack.pop(); } if (field && depth === field.depth) { /* the value of a field: it ends at its ";" */ } else from = i + 1; continue; }
      if (field) { if (c === ";" && depth === field.depth) { field.item.to = line(i); field.item.sign = flat(text.slice(field.a, i), 160); field = null; from = i + 1; } else if (c === "{") depth++; continue; }
      if (!member || !head.trim()) { if (c === "{") depth++; from = i + 1; continue; }
      const k = c === "{" && bare.match(/(?<!\.\s*)(?:\b(class|interface|enum|record))\s+(\w+)/);
      if (k) { const item = put({ kind: k[1], name: k[2], from: line(a), to: line(i), sign: flat(text.slice(a, i), 260), kids: [] }); stack.push({ depth, item }); depth++; from = i + 1; if (k[1] === "enum") { const z = constants(i + 1); if (z) item.kids.push({ kind: "constants", name: "constants", from: line(i + 1), to: line(z.at), sign: z.names.join(", ") }); if (z) { i = z.at - (code[z.at] === ";" ? 0 : 1); from = i + 1; } } continue; }
      if (!owner) { if (c === "{") depth++; from = i + 1; continue; } // package, import
      const m = bare.match(/^\s*(?:(?:public|protected|private|static|final|abstract|default|synchronized|native)\s+)*(?:<[^()]*?>\s*)?(?:[\w.?]+(?:\s*<[^()=]*>)?(?:\s*\[\s*\])*\s+)?(\w+)\s*\(/);
      if (/=/.test(bare.replace(/\([^)]*\)/g, "")) && !(m && !/=/.test(m[0]))) { const n = bare.match(/(\w+)\s*=/)?.[1] ?? "?", item = put({ kind: "field", name: n, from: line(a), to: line(i), sign: flat(text.slice(a, i), 160) }); if (c === "{") { field = { item, a, depth }; depth++; } else from = i + 1; continue; }
      if (m) { const item = put({ kind: owner.item.name === m[1] ? "constructor" : "method", name: m[1], from: line(a), to: line(i), sign: flat(text.slice(a, i), 300) }); if (c === "{") { const z = shut(i); item.to = line(z); item.body = code.slice(i + 1, z); i = z; } from = i + 1; continue; }
      if (c === ";") put({ kind: "field", name: bare.match(/(\w+)\s*$/)?.[1] ?? "?", from: line(a), to: line(i), sign: flat(text.slice(a, i), 160) });
      else { const z = shut(i); put({ kind: "block", name: /\bstatic\b/.test(head) ? "static" : "init", from: line(a), to: line(z), sign: flat(head, 60) || "{ }" }); i = z; }
      from = i + 1;
    }
  }
  function shut(i) { let d = 0; for (let j = i; j < code.length; j++) { if (code[j] === "{") d++; else if (code[j] === "}" && --d === 0) return j; } return code.length - 1; }
  function constants(i) { let d = 0, cur = "", names = []; for (let j = i; j < code.length; j++) { const c = code[j]; if ("({[".includes(c)) d++; else if (")]".includes(c) || (c === "}" && d)) d--; else if (!d && (c === "," || c === ";" || c === "}")) { const n = cur.replace(/@[\w.]+(\([^)]*\))?/g, " ").trim().match(/^\w+/)?.[0]; if (n) names.push(n); cur = ""; if (c !== ",") return { names, at: j }; continue; } if (!d) cur += c; } return null; }
  const imports = [...code.matchAll(/^[ \t]*import\s+(static\s+)?([\w.]+(?:\.\*)?)\s*;/gm)].map((m) => ({ name: m[2], fixed: !!m[1], l: line(m.index + m[0].search(/import/)) }));
  return { items: top, imports };
}

// ---------- TypeScript and JavaScript: what stands at the first level, and the longer pieces inside functions, classes and objects
const TOP = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(const|let|var|function\s*\*?|class|interface|type|enum|namespace|module)\s+([\w$]+|\{[^}]*\}|\[[^\]]*\])/;
function ts(text) {
  const { code, strings } = lex(text), line = liner(text), at = new Map(strings.map((s) => [s.a, s.v])), L = code.split("\n"), raw = text.split("\n"), pos = [0]; for (const l of L) pos.push(pos.at(-1) + l.length + 1);
  // how deep every line starts
  const deep = []; { let d = 0; for (const l of L) { deep.push(d); for (const c of l) { if ("({[".includes(c)) d++; else if (")}]".includes(c)) d = Math.max(0, d - 1); } } deep.push(d); }
  // the statements that begin at this depth between two lines; the end is where the next one begins, without the empty lines and comments before it
  const parts = (a, b, d) => {
    const starts = []; for (let i = a; i <= b; i++) if (deep[i] === d && /^\s*[^\s})\].,;:?&|+*/<>=-]/.test(L[i]) && !(starts.length && open(starts.at(-1), i))) starts.push(i);
    return starts.map((s, k) => { let e = (starts[k + 1] ?? b + 1) - 1; while (e > s && !L[e].trim()) e--; return [s, e]; });
  };
  const open = (s, i) => { const t = L.slice(s, i).join("\n").trimEnd(); return /(=>|[=(,&|?:+{[]|\b(return|extends|implements|typeof|keyof|of|in))$/.test(t); };
  const items = [], imports = [];
  for (const [s, e] of parts(0, L.length - 1, 0)) {
    const t = L[s].trim(); if (/^import\b/.test(t)) { imports.push([s + 1, e + 1]); continue; }
    const m = t.match(TOP), call = !m && t.match(/^([\w$.]+)\s*(?:<[^>]*>)?\s*\(/); if (/^["'`]/.test(t) || /^export\s*(\*|\{)/.test(t)) { items.push({ kind: "line", name: "", from: s + 1, to: e + 1, sign: flat(raw.slice(s, e + 1).join(" "), 160) }); continue; }
    const title = call && at.get(code.indexOf("(", pos[s]) + 1 + (code.slice(code.indexOf("(", pos[s]) + 1).match(/^\s*/)?.[0].length ?? 0));
    const x = { kind: m ? m[1].replace(/\s*\*$/, "") : call ? "call" : "line", name: m ? m[2] : title ?? call?.[1] ?? "", from: s + 1, to: e + 1, sign: signOf(s, e, m), kids: [] }; items.push(x);
    if (e - s < 12) continue;
    // one level down: from the line after the first brace that is still open at its end
    let i = s; while (i < e && deep[i + 1] === 0) i++; let d = deep[i + 1]; if (m?.[1] === "class" || m?.[1] === "interface" || !m || call) { /* its members */ } else { for (let j = i + 1; j < e; j++) if (deep[j] >= 1 && /^\s*(const|let|return|if|function)\b/.test(L[j])) { d = deep[j]; i = j - 1; break; } }
    for (const [a, b] of parts(i + 1, e - 1, d)) {
      const u = L[a].trim(), n = u.match(TOP) ?? u.match(/^(?:(?:public|private|protected|static|readonly|async|override|get|set)\s+)*([\w$]+)\s*(?:<[^>]*>)?\s*(?=[(:=,]|$)/), c2 = u.match(/^([\w$.]+)\s*(?:<[^>]*>)?\s*\(/), said = c2 && at.get(code.indexOf("(", pos[a]) + 1), name = /^return\b/.test(u) ? "return" : said ?? (n ? n[2] ?? n[1] : c2?.[1]); if (!name || /^(if|for|while|switch|try|else)$/.test(name)) continue;
      if (b - a >= 3 || /^(const|let)\s.*\buse[A-Z]\w*\(/.test(u) || name === "return" || m?.[1] === "class" || said) x.kids.push({ kind: "part", name, from: a + 1, to: b + 1, sign: signOf(a, b, u.match(TOP), 110) });
    }
    if (x.kids.length > 40) x.kids = x.kids.filter((k) => k.to - k.from >= 6 || k.name === "return").slice(0, 40);
  }
  function signOf(s, e, m, max = 220) {
    if (m && /^(interface|type)$/.test(m[1]) && e - s <= 14) return flat(raw.slice(s, e + 1).join(" "), 420);
    if (e - s <= 1) return flat(raw.slice(s, e + 1).join(" "), max);
    const a = pos[s]; let i = a, d = 0, z = pos[e + 1]; for (; i < z; i++) { const c = code[i]; if ("([{".includes(c)) { if (!d && c === "{" && i > a && !/[=(,:<|&]\s*$|\bimport\s*$|\bconst\s*$/.test(code.slice(a, i))) break; d++; } else if (")]}".includes(c)) d--; else if (!d && c === "=" && code[i + 1] === ">") { i += 2; break; } if (i - a > 600) break; }
    return flat(text.slice(a, i), max);
  }
  return { items, imports: imports.map(([a, b]) => ({ from: a, to: b })) };
}

// ---------- JSON: the keys of the first levels, with where they are (the texts of a page are often thousands of lines)
function json(text) {
  const L = text.split("\n"), unit = L.find((l) => /^\s+"/.test(l))?.match(/^\s+/)[0].length ?? 2, items = [], stack = [];
  for (const [i, l] of L.entries()) {
    const m = l.match(/^(\s*)"((?:[^"\\]|\\.)*)"\s*:\s*(.*)$/); if (!m) continue; const lvl = Math.round(m[1].length / unit) - 1; if (lvl < 0 || lvl > 9) continue;
    while (stack.length > lvl) stack.pop(); const x = { kind: "key", name: [...stack.map((s) => s.key), m[2]].join("."), key: m[2], lvl, from: i + 1, to: i + 1, sign: "", kids: 0, open: /[[{]\s*$/.test(m[3]) }; for (const s of stack) { s.to = i + 1; s.kids++; } if (x.open) stack.push(x); items.push(x);
  }
  for (const x of items) if (x.open && /^\s*[}\]]/.test(L[x.to] ?? "")) x.to++;
  return { items };
}
// ---------- anything else: the lines that open something
function other(name, text) {
  const L = text.split("\n"), items = [], rx = /\.xml$/i.test(name) ? /^\s{0,8}<(changeSet|dependency|plugin|bean|module|profile|property|include|sql|select|insert|update|delete|resultMap)\b([^>]*)>?/ : /\.ya?ml$/i.test(name) ? /^(\s{0,4}(?:- )?)([\w.$/{}-]+):/ : /\.sql$/i.test(name) ? /^\s*(create|alter|insert|update|delete|drop|merge|comment|--\s*changeset)\b.*/i : /\.md$/i.test(name) ? /^#{1,4} .+/ : null;
  if (rx) L.forEach((l, i) => { if (rx.test(l)) items.push({ kind: "line", name: l.trim().slice(0, 80), from: i + 1, to: i + 1, sign: flat(l, 110) }); }); return { items };
}

export function outline(name, text) { const r = isJava(name) ? java(text) : isTs(name) ? ts(text) : /\.json$/i.test(name) ? json(text) : other(name, text); return { ...r, lines: text.split("\n").length }; }

// ---------- the short version
const span = (x) => (x.from === x.to ? `${x.from}` : `${x.from}-${x.to}`), ACCESSOR = /^(get|is|set|with)([A-Z]\w*)$/;
const plainSign = (s, field) => s.replace(/@Override\s+/g, "").replace(field ? /\b(public|private|protected)\s+/g : /\bpublic\s+/g, "").replace(/\s*=\s*$/, "");
function javaLines(o) {
  const L = [], put = (x, pad) => {
    if (!x.kids) { L.push(`${pad}${span(x)}  ${plainSign(x.sign, x.kind === "field")}`); return; }
    L.push(`${pad}${span(x)}  ${plainSign(x.sign)}`); const p = pad + " ", tiny = [], easy = [], rest = [];
    for (const k of x.kids) { const m = k.kind === "method" && k.name.match(ACCESSOR); if (m && (k.body ?? "").split(";").length <= 3 && k.to - k.from <= 5 && !/@(?!Override|JsonProperty|JsonIgnore|Column|Id\b)/.test(k.sign)) tiny.push(k); else if (k.kind === "field" && !/[@=]/.test(k.sign)) easy.push(k); else rest.push(k); }
    // fields without anything special, one after the other, in one line
    const lines = [...rest.map((k) => [k.from, () => put(k, p)])]; let run = [];
    const flush = () => { if (!run.length) return; const a = run[0], b = run.at(-1), t = (run.length > 1 ? "fields: " : "") + run.map((k) => k.sign.replace(/\b(private|protected|public|final)\s+/g, "")).join("; "); lines.push([a.from, () => L.push(`${p}${span({ from: a.from, to: b.to })}  ${t}`)]); run = []; };
    for (const k of easy) { if (run.length && k.from - run.at(-1).to > 3) flush(); run.push(k); } flush();
    if (tiny.length) { const names = [...new Set(tiny.map((k) => { const n = k.name.match(ACCESSOR)[2]; return n[0].toLowerCase() + n.slice(1); }))]; lines.push([tiny[0].from, () => L.push(`${p}${tiny[0].from}-${tiny.at(-1).to}  getters/setters: ${clip(names.join(", "), 400)}`)]); }
    lines.sort((a, b) => a[0] - b[0]).forEach((x2) => x2[1]());
  };
  for (const x of o.items) put(x, "");
  const by = new Map(); for (const i of o.imports) { const k = i.name.lastIndexOf("."), p = (i.fixed ? "static " : "") + i.name.slice(0, k); by.set(p, [...(by.get(p) ?? []), i.name.slice(k + 1)]); }
  if (by.size) L.unshift(`${o.imports[0].l}-${o.imports.at(-1).l}  imports: ${clip([...by].map(([p, n]) => (n.length > 1 ? `${p}.{${n.join(",")}}` : `${p}.${n[0]}`)).join(", "), 1100)}`);
  return L;
}
export function outlineText(name, text, { max = 3600 } = {}) {
  const o = outline(name, text), raw = text.split("\n"); let L;
  if (isJava(name)) L = javaLines(o);
  else if (isTs(name)) L = [...(o.imports.length ? [`${o.imports[0].from}-${o.imports.at(-1).to}  imports: ${clip(o.imports.map((i) => { const t = flat(raw.slice(i.from - 1, i.to).join(" "), 300), m = t.match(/^import\s+(?:type\s+)?(.*?)\s*from\s*["'](.+)["']/); return m ? `${m[2]} ${m[1].replace(/,?\s*\}/, "}").replace(/\{\s*/, "{")}` : t.replace(/^import\s+|;$/g, ""); }).join("; "), 1000)}`] : []), ...o.items.flatMap((x) => [`${span(x)}  ${x.sign}`, ...(x.kids ?? []).map((k) => ` ${span(k)}  ${k.sign}`)])];
  else if (/\.json$/i.test(name)) { const lvl = o.items.filter((x) => x.lvl === 0).length > 60 ? 0 : o.items.filter((x) => x.lvl <= 1).length > 120 ? 0 : 1; L = o.items.filter((x) => x.lvl <= lvl && x.open).map((x) => `${span(x)}  ${x.name} (${x.kids})`); if (!L.length) L = [`${o.items.length} keys: ${clip(o.items.slice(0, 40).map((x) => x.name).join(", "), 900)}`]; }
  else L = o.items.length ? o.items.slice(0, 80).map((x) => `${span(x)}  ${x.sign}`) : raw.slice(0, 15);
  // no room for all: of the rest only the names, so that they can be asked for
  const out = []; let left = max; for (const [i, l] of L.entries()) { if (left < l.length) { out.push(`… and ${L.length - i} more (ask by name or by lines): ${clip([...new Set(L.slice(i).flatMap((x) => x.match(/(?:getters\/setters|fields): (.*)/)?.[1] ?? x.match(/([\w$]+)\s*(?:<[^>]*>)?\s*\(/)?.[1] ?? x.match(/([\w$.]+)\W*$/)?.[1] ?? []))].join(", "), 900)}`); break; } out.push(l); left -= l.length + 1; } return out.join("\n");
}

// ---------- the parts asked for: a name, some lines ("120-160"), "imports", or any word (the lines around it)
export function pickParts(name, text, show, { max = 14_000 } = {}) {
  const raw = text.split("\n"), o = outline(name, text), got = [], none = [], add = (a, b) => got.push([Math.max(1, a), Math.min(raw.length, b)]), all = []; (function walk(l) { for (const x of l ?? []) { all.push(x); if (Array.isArray(x.kids)) walk(x.kids); } })(o.items);
  for (const q0 of [].concat(show)) {
    const q = String(q0).trim(); if (!q) continue; const r = q.match(/^(\d+)(?:\s*-\s*(\d+))?$/); if (r) { const a = Number(r[1]), b = Number(r[2] ?? r[1]); if (a > raw.length) none.push(q); else add(a, Math.min(b, a + 400)); continue; }
    if (q === "imports" && o.imports?.length) { add(o.imports[0].from ?? o.imports[0].l, o.imports.at(-1).to ?? o.imports.at(-1).l); continue; }
    const n = q.replace(/\(.*$/, "").split(/[#.]/).at(-1), hit = all.filter((x) => x.name === q || (!/\.json$/i.test(name) && x.name === n && n)); if (hit.length) { for (const x of hit) { const kind = /^(class|interface|enum|record)$/.test(x.kind) && x.to - x.from > 120; if (kind) add(x.from, Math.min(x.to, x.from + 40)); else add(x.from, Math.min(x.to, x.from + 400)); } continue; }
    const w = q.toLowerCase(), found = raw.flatMap((l, i) => (l.toLowerCase().includes(w) ? [i + 1] : [])); if (!found.length) none.push(q); for (const i of found.slice(0, 30)) add(i - 2, i + 2); if (found.length > 30) none.push(`${q} (${found.length} places, the first 30 are here)`);
  }
  got.sort((a, b) => a[0] - b[0]); const joined = []; for (const [a, b] of got) { const p = joined.at(-1); if (p && a <= p[1] + 2) p[1] = Math.max(p[1], b); else joined.push([a, b]); }
  const out = []; let left = max; for (const [a, b] of joined) { let t = raw.slice(a - 1, b).join("\n"), z = b; if (t.length > left) { const L = []; for (const l of raw.slice(a - 1, b)) { if (left < l.length + 1) break; L.push(l); left -= l.length + 1; } if (!L.length) { out.push(`… cut here: ask for lines ${a}-${b}`); break; } z = a + L.length - 1; t = L.join("\n"); out.push(`lines ${a}-${z}\n${t}\n… cut here: ask for lines ${z + 1}-${b}`); break; } left -= t.length; out.push(`lines ${a === z ? a : `${a}-${z}`}\n${t}`); }
  if (none.length) out.push(`not found: ${none.join(", ")}`); return out.join("\n");
}

// ---------- the tool: several files in one answer. dir: where the paths start
const SECRET = /(^|[\\/])(\.env(\.(?!example|sample|template)[\w.-]+)?|[^\\/]*\.(pem|key|p12|pfx|jks|keystore)|id_(rsa|dsa|ecdsa|ed25519)|\.npmrc|\.netrc|\.git-credentials|settings-security\.xml)$/i;
// → the absolute path, or throws: only inside dir (links included), never secrets
export function safePath(dir, f, { fresh = false } = {}) {
  const base = fs.realpathSync(dir), abs = path.resolve(dir, String(f)); if (SECRET.test(abs) || /(^|[\\/])\.git([\\/]|$)/.test(path.relative(path.resolve(dir), abs))) throw new Error("not readable from here");
  let d = abs; while (!fs.existsSync(d)) { if (!fresh || path.dirname(d) === d) throw new Error("not found"); d = path.dirname(d); }
  const real = fs.realpathSync(d), rel = path.relative(base, real); if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("outside this folder"); if (!fresh && fs.statSync(abs).isDirectory()) throw new Error("it is a folder"); return abs;
}
export function showFiles(dir, files, { max = 24_000 } = {}) {
  const out = []; let left = max;
  for (const x of files.slice(0, 12)) {
    const f = typeof x === "string" ? x : x?.path, show = [].concat(x?.show ?? []).filter(Boolean); if (!f) continue; let body;
    try {
      const abs = safePath(dir, f), size = fs.statSync(abs).size; if (size > 3e6) throw new Error(`too big (${Math.round(size / 1e6)} MB)`); const text = textOf(fs.readFileSync(abs)).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"); if (text.includes("\u0000")) throw new Error("not a text file");
      const lines = text.split("\n").length, head = `### ${f} · ${lines} lines`; body = show.length ? `${head}\n${pickParts(f, text, show, { max: Math.min(left, 14_000) })}` : text.length <= WHOLE ? `${head}, whole\n${text.trimEnd()}` : `${head}, outline (line numbers, then the declaration)\n${outlineText(f, text)}`;
    } catch (e) { body = `### ${f}: ${e.code === "ENOENT" ? "not found" : e.message}`; }
    if (body.length > left && out.length) { out.push(`### ${f}: no room left in this answer, ask for it again`); continue; } out.push(body); left -= body.length;
  }
  if (files.length > 12) out.push(`(only the first 12 files; ${files.length - 12} left out)`); return out.join("\n\n");
}
// Old sources are often not UTF-8: read byte by byte then, so that nothing gets lost.
export function textOf(buf) { const s = buf.toString("utf8"); return s.includes("\uFFFD") && !buf.includes(Buffer.from("\uFFFD")) ? buf.toString("latin1") : s; }
