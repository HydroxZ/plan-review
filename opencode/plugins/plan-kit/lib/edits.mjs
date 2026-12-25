// All the changes of a step in one call. Every change says where by the text that is there now, and that text must be found once:
// what is not found, or found twice, is not written and comes back with the lines that look most like it.
//   { file, old, new }  { file, old, new, all: true }  { file, after | before, add }  { file, text }  { file, imports: ["a.b.C"] }  { file, remove: true }
// Line ends, encoding and the mark at the beginning of a file stay as they are.
import fs from "node:fs";
import path from "node:path";
import { clip, matchesAny } from "./util.mjs";
import { clean, lex } from "./codeindex.mjs";
import { safePath } from "./outline.mjs";

const lf = (s) => String(s ?? "").replace(/\r\n/g, "\n"), indent = (l) => l.match(/^[ \t]*/)[0], squeeze = (l) => l.trim().replace(/\s+/g, " ");

// ---------- a file as text with \n, that goes back to disk as it was
export class Doc {
  constructor(abs) {
    this.abs = abs; this.fresh = !fs.existsSync(abs); const buf = this.fresh ? Buffer.alloc(0) : fs.readFileSync(abs), s = buf.toString("utf8"), odd = s.includes("\uFFFD") && !buf.includes(Buffer.from("\uFFFD"));
    this.enc = odd ? "latin1" : "utf8"; const t = odd ? buf.toString("latin1") : s; if (t.includes("\u0000")) throw new Error("not a text file"); this.bom = t.startsWith("\uFEFF"); this.set(this.bom ? t.slice(1) : t);
    const crlf = this.cr.length, all = this.t.split("\n").length - 1; this.eol = this.fresh ? around(abs) : crlf > all / 2 ? "\r\n" : "\n";
  }
  // raw: as on disk · t: with \n · cr: where t has a \n that on disk is \r\n
  set(raw) { this.raw = raw; this.cr = []; let n = 0; for (let i = raw.indexOf("\r\n"); i >= 0; i = raw.indexOf("\r\n", i + 2)) this.cr.push(i - n++); this.t = n ? raw.replace(/\r\n/g, "\n") : raw; }
  at(i) { let a = 0, b = this.cr.length; while (a < b) { const m = (a + b) >> 1; if (this.cr[m] < i) a = m + 1; else b = m; } return i + a; }
  splice(i, j, s) { const add = this.fit(lf(s)); this.set(this.raw.slice(0, this.at(i)) + (this.eol === "\n" ? add : add.replace(/\n/g, this.eol)) + this.raw.slice(this.at(j))); }
  // Letters the file cannot hold: in Java and .properties they are written \u00e8, elsewhere it is an error.
  fit(s) {
    const code = /\.(java|properties|kt)$/i.test(this.abs), esc = (rx) => s.replace(rx, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
    if (/\.properties$/i.test(this.abs) && /\\u[0-9a-f]{4}/i.test(this.t) && !/[^\x00-\x7f]/.test(this.t)) return esc(/[^\x00-\x7f]/g);
    if (this.enc === "latin1" && /[^\x00-\xff]/.test(s)) { if (!code) throw new Error(`this file is not UTF-8 and cannot hold «${s.match(/[^\x00-\xff]/)[0]}»`); return esc(/[^\x00-\xff]/g); } return s;
  }
  async save() {
    const buf = Buffer.from((this.bom ? "\uFEFF" : "") + this.raw, this.enc); fs.mkdirSync(path.dirname(this.abs), { recursive: true });
    for (let i = 0; ; i++) try { return fs.writeFileSync(this.abs, buf); } catch (e) { if (i >= 20 || !["EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e; await new Promise((r) => setTimeout(r, 30)); } // an editor or an antivirus is reading it
  }
}
// The line ends of a new file: as its neighbours.
function around(abs) { try { const d = path.dirname(abs), e = path.extname(abs), f = fs.readdirSync(d).find((x) => x.endsWith(e) && x !== path.basename(abs)); if (f) { const fd = fs.openSync(path.join(d, f), "r"), b = Buffer.alloc(4096), n = fs.readSync(fd, b, 0, 4096, 0); fs.closeSync(fd); return b.subarray(0, n).includes("\r\n") ? "\r\n" : "\n"; } } catch { /* a new folder */ } return "\n"; }

// ---------- where: → { a, b, pad } or throws saying what is there instead. pad: from → to, when only the indentation differs
export function spotOf(t, needle, { all = false } = {}) {
  const n = lf(needle); if (!n.trim()) throw new Error("the text to look for is empty");
  const hits = []; for (let i = t.indexOf(n); i >= 0; i = t.indexOf(n, i + n.length)) hits.push(i);
  if (hits.length === 1 || (all && hits.length)) return hits.map((a) => ({ a, b: a + n.length }));
  const lineAt = (i) => t.slice(0, i).split("\n").length; if (hits.length) throw new Error(`found ${hits.length} times (lines ${hits.slice(0, 8).map(lineAt).join(", ")}): add a line before or after to say which one, or all: true`);
  // the same lines, with other spaces at the sides
  const want = n.replace(/^\s*\n|\n\s*$/g, "").split("\n"), L = t.split("\n"), key = want.map(squeeze), same = []; for (let i = 0; i + want.length <= L.length; i++) if (key.every((k, j) => squeeze(L[i + j]) === k)) same.push(i);
  if (same.length === 1 && key.some((k) => k.length > 3)) { const i = same[0], a = L.slice(0, i).join("\n").length + (i ? 1 : 0); return [{ a, b: a + L.slice(i, i + want.length).join("\n").length, pad: [indent(want[0]), indent(L[i])] }]; }
  if (same.length > 1) throw new Error(`found ${same.length} times (lines ${same.slice(0, 8).map((i) => i + 1).join(", ")}): add a line before or after to say which one`);
  const near = closest(L, key); throw new Error(`not found${near ? `. The lines most like it now are:\n${near}` : ""}`);
}
function closest(L, key) {
  const main = [...key].sort((x, y) => y.length - x.length)[0], words = (s) => new Set(s.toLowerCase().match(/[a-z_]\w+/g) ?? []), w = words(main); if (!w.size) return null; let best = 0, at = -1;
  L.forEach((l, i) => { const v = words(l); if (!v.size) return; let k = 0; for (const x of v) if (w.has(x)) k++; const score = (2 * k) / (v.size + w.size); if (score > best) { best = score; at = i; } }); if (best < 0.5) return null;
  const from = Math.max(0, at - 1), to = Math.min(L.length, at + 2); return L.slice(from, to).map((l, i) => `${from + i + 1}: ${clip(l, 200)}`).join("\n");
}
const repad = (s, pad) => (pad && pad[0] !== pad[1] ? s.split("\n").map((l) => (!l.trim() ? l : l.startsWith(pad[0]) ? pad[1] + l.slice(pad[0].length) : l)).join("\n") : s);

// ---------- Java imports, each next to the ones that look like it; the ones already there are left out
export function addImports(t, list) {
  const code = lex(t, true).code, have = [...code.matchAll(/^[ \t]*import\s+(static\s+)?([\w.]+(?:\.\*)?)\s*;[^\n]*$/gm)].map((m) => ({ s: !!m[1], n: m[2], a: m.index, b: m.index + m[0].length })), pkg = code.match(/^\s*package\s+([\w.]+)\s*;/m), added = []; let out = t, moved = [];
  for (const x of list) {
    const s = /^(import\s+)?static\s/.test(x), n = String(x).replace(/^\s*import\s+/, "").replace(/^static\s+/, "").replace(/;?\s*$/, "").trim(), home = n.split(".").slice(0, -1).join("."); if (!/^[\w.]+(\.\*)?$/.test(n)) throw new Error(`«${clip(x, 60)}» is not an import`);
    if (have.some((h) => h.s === s && (h.n === n || h.n === `${home}.*`)) || added.some((y) => y.n === n) || (!s && (home === "java.lang" || home === pkg?.[1]))) continue; added.push({ s, n }); const line = `import ${s ? "static " : ""}${n};`;
    const like = have.filter((h) => h.s === s), shared = (h) => { const a = h.n.split("."), b = n.split("."); let k = 0; while (k < a.length && a[k] === b[k]) k++; return k; }, top = Math.max(0, ...like.map(shared)), group = top ? like.filter((h) => shared(h) === top) : like, prev = [...group].reverse().find((h) => h.n < n), next = group.find((h) => h.n > n);
    moved.push(prev ? { i: prev.b, s: `\n${line}` } : next ? { i: next.a, s: `${line}\n` } : have.length ? { i: have.at(-1).b, s: `\n${line}` } : pkg ? { i: pkg.index + pkg[0].length, s: `${added.length === 1 ? "\n" : ""}\n${line}` } : { i: 0, s: `${line}\n` });
  }
  moved.map((m, k) => ({ ...m, k })).sort((x, y) => y.i - x.i || y.k - x.k).forEach((m) => { out = out.slice(0, m.i) + m.s + out.slice(m.i); }); return { text: out, added };
}

// ---------- the whole list. → { done: [{ file, tool, old, text }], bad: [{ n, file, why }] }. What can be written is written; the checks start only if nothing is bad
export async function applyEdits(dir, edits, { allowed } = {}) {
  const docs = new Map(), done = [], bad = [], gone = []; const base = path.basename(path.resolve(dir));
  const open = (f0) => {
    let f = String(f0 ?? "").trim().replace(/\\/g, "/"); if (!f) throw new Error("no file given"); if (path.isAbsolute(f)) f = path.relative(path.resolve(dir), f).replace(/\\/g, "/"); f = path.posix.normalize(f); if (!fs.existsSync(path.join(dir, f)) && f.startsWith(`${base}/`)) f = f.slice(base.length + 1);
    if (allowed && !matchesAny(f, allowed)) throw new Error(`not in the paths of this todo (${clip(allowed.join(", "), 200)})`); const abs = safePath(dir, f, { fresh: true }); if (!docs.has(f)) docs.set(f, new Doc(abs)); return { f, doc: docs.get(f) };
  };
  for (const [i, e] of edits.entries()) {
    let name = e?.file; try {
      const { f, doc } = open(e.file); name = f; const say = (old, text, tool = "edit") => done.push({ file: f, tool, old, text });
      if (e.remove) { if (doc.fresh) throw new Error("not found"); gone.push(f); done.push({ file: f, tool: "remove", old: "", text: "" }); continue; }
      if (e.text != null) { if (!doc.fresh && doc.t.trim() && doc.t.split("\n").length > 60) throw new Error("it is already there: change it with old and new, not as a whole"); const old = doc.t; doc.set(doc.fit(lf(e.text).replace(/\n*$/, "\n")).replace(/\n/g, doc.eol)); say(old, doc.t, doc.fresh ? "write" : "edit"); doc.made = true; continue; }
      if (doc.fresh && !doc.made) throw new Error("not found: for a new file send text"); let did = false;
      if (e.imports?.length) { const r = addImports(doc.t, [].concat(e.imports)); if (r.added.length) { const crlf = doc.eol; doc.set(crlf === "\n" ? r.text : r.text.replace(/\n/g, crlf)); say("", r.added.map((x) => `import ${x.s ? "static " : ""}${x.n};`).join("\n")); } did = true; }
      if (e.old != null) { if (e.new == null) throw new Error("new is missing (an empty text removes the old one)"); const hits = spotOf(doc.t, e.old, { all: !!e.all }), text = lf(e.new); if (lf(e.old) === text) throw new Error("old and new are the same"); for (const h of hits.reverse()) doc.splice(h.a, h.b, repad(h.pad ? text.replace(/^\s*\n|\n\s*$/g, "") : text, h.pad)); say(lf(e.old), text); did = true; }
      const side = e.after != null ? "after" : e.before != null ? "before" : null; if (side) {
        if (!e.add?.length) throw new Error("add is missing"); const [h] = spotOf(doc.t, e[side]), text = lf(e.add).replace(/^\n+|\n+$/g, "");
        if (side === "after") { let z = doc.t.indexOf("\n", Math.max(h.a, h.b - (doc.t[h.b - 1] === "\n" ? 1 : 0))); const last = z < 0; if (last) z = doc.t.length; doc.splice(z, z, `\n${text}`); } else { const a = doc.t.lastIndexOf("\n", h.a - 1) + 1; doc.splice(a, a, `${text}\n`); } say("", text); did = true;
      }
      if (!did) throw new Error("say what to do: old and new, after or before with add, text, imports, remove");
    } catch (err) { bad.push({ n: i + 1, file: name ?? "?", why: err.message }); }
  }
  const files = new Set(done.map((d) => d.file)); for (const f of files) { const doc = docs.get(f); if (gone.includes(f)) fs.rmSync(doc.abs, { force: true }); else await doc.save(); }
  return { done, bad, files: [...files] };
}
export const badText = (r, { step } = {}) => `${r.done.length ? `${r.done.length} of the changes are written.` : "Nothing is written."} ${r.bad.length === 1 ? "This one is not" : `These ${r.bad.length} are not`}, and the checks have not started:\n${r.bad.map((b) => `${b.n}. ${b.file}: ${b.why}`).join("\n")}\nSend plan_report again${step ? ` for ${step}` : ""} with only ${r.bad.length === 1 ? "this change" : "these changes"} put right.`;
