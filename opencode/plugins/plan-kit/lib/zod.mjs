// What a zod schema accepts, read from the text: no zod, no compiler, nothing is run.
// It follows the usual ways of writing one: object, extend, merge, pick, omit, partial, spread, enum, imports and barrel
// files, small functions that return a schema. What it cannot follow is "?", and nobody judges a "?".
//
// A node: { k, nul, miss, out, vals, fmt, blank, fields, open, strict, item, alts }
//   k      string number boolean bigint date enum array object map union any "?"
//   nul    null passes · miss: the field may be absent · blank: "" passes
//   out    the kind after coerce or transform, when it is not k
//   vals   the values of an enum, null when we cannot read them · fmt: date | Z | offset | local | any
//   fields Map name → where its schema is written · open: there may be more fields than these
import { isTest } from "./codeindex.mjs";

const Q = { k: "?", nul: true, miss: true }, ANY = { k: "any", nul: true, miss: true };
const STR = /^(string|email|url|httpUrl|uuid|uuidv\d|guid|cuid2?|ulid|nanoid|xid|ksuid|ipv[46]|cidrv[46]|base64(url)?|e164|jwt|emoji|hostname|hex|hash|templateLiteral|stringFormat)$/;
const NUM = /^(number|int|int32|uint32|float32|float64|nan)$/;
const FULL = /^(nonempty|email|url|uuid|cuid2?|ulid|nanoid|regex|startsWith|endsWith|includes|ip|base64|jwt|refine|superRefine|check|date|time|datetime|duration)$/; // after these "" does not pass
const HOLDS = /^(refine|superRefine|check|brand|describe|meta|register|readonly|clone|overwrite|trim|toLowerCase|toUpperCase|normalize|slugify|max|lt|lte|gt|gte|int|positive|negative|nonnegative|nonpositive|finite|safe|multipleOf|step|size|catchall|strip|parse|safeParse|parseAsync|safeParseAsync|spa|decode|encode|toJSONSchema)$/;
const rx = (w) => w.replace(/[$]/g, "\\$&");
const ws = (s, p) => { while (p < s.length && s.charCodeAt(p) <= 32) p++; return p; };
// The partner of the bracket at i. The strings are blank here, so every bracket is a real one.
export function close(s, i) { let d = 0; for (let j = i; j < s.length; j++) { const c = s[j]; if (c === "(" || c === "[" || c === "{") d++; else if ((c === ")" || c === "]" || c === "}") && --d === 0) return j; } return s.length; }
// The pieces between commas of s from a to b, as [from, to].
export function pieces(s, a, b) { const out = []; let d = 0, at = a; for (let j = a; j < b; j++) { const c = s[j]; if (c === "(" || c === "[" || c === "{") d++; else if (c === ")" || c === "]" || c === "}") d--; else if (c === "," && !d) { out.push([at, j]); at = j + 1; } } if (s.slice(at, b).trim()) out.push([at, b]); return out; }
const word = (s, p) => { const m = /[\w$]+/y; m.lastIndex = p; return m.exec(s)?.[0] ?? ""; };

// repo: a Repo of blast.mjs (names, e, src, resolve)
export class Zod {
  constructor(repo) { this.r = repo; this.memo = new Map(); this.zs = new Map(); }

  // Names under which a file knows zod: import { z } from "zod", import * as zod from "zod/v4" …
  z(f) {
    if (!this.zs.has(f)) this.zs.set(f, new Set(["z", ...(this.r.e(f).im ?? []).filter((i) => /^zod(\/|$)/.test(i[0])).flatMap((i) => i[1].filter((x) => x[0] === "z" || x[0] === "*" || x[0] === "default").map((x) => x[1]))]));
    return this.zs.get(f);
  }

  // Every schema of the repo that has a name: [{ name, f, l, node }]
  all() {
    if (this.list) return this.list;
    const home = new Set(this.r.names.filter((f) => !isTest(f) && this.r.e(f).im?.some((i) => /^zod(\/|$)/.test(i[0]))));
    for (const f of this.r.names) if (!home.has(f) && !isTest(f) && /(^| )(extend|safeExtend|merge|pick|omit|partial)( |$)/.test(this.r.e(f).mc ?? "") && this.r.e(f).im?.some((i) => home.has(this.r.resolve(f, i[0])))) home.add(f);
    this.list = [];
    for (const f of home) {
      const { code, line } = this.r.src(f), seen = new Set();
      for (const m of code.matchAll(/(?<![\w$.])(?:(?:const|let|var)\s+([\w$]+)\s*(?::[^=;]*)?=(?![=>])|function\s+([\w$]+)\s*(?=[<(]))/g)) {
        const name = m[1] ?? m[2]; if (seen.has(name)) continue;
        const node = this.read(f, m[1] ? m.index + m[0].length : m.index); // a function is read as what it returns
        const o = node.k === "array" ? node.item : node;
        if (o?.k === "object" && !o.lit && o.fields.size) { seen.add(name); this.list.push({ name, f, l: line(m.index), p: m.index, node: o }); }
      }
    }
    return this.list;
  }
  field(node, name) {
    const x = node.fields.get(name); if (!x) return null;
    const n = this.read(x.f, x.p, x.env, x.depth ?? 0);
    return x.mod ? { ...n, miss: x.mod === "miss" } : n;
  }

  read(f, p, env = null, depth = 0) {
    if (depth > 40) return Q;
    const key = `${f}|${p}`; if (!env && this.memo.has(key)) return this.memo.get(key);
    const n = this.#read(f, p, env, depth + 1); if (!env) this.memo.set(key, n); return n;
  }
  #read(f, p, env, depth) {
    const { code } = this.r.src(f); p = ws(code, p);
    if (code.startsWith("async", p) && /\W/.test(code[p + 5])) p = ws(code, p + 5);
    const fn = this.#fn(code, p); if (fn) return this.#returns(f, fn.body, env, depth);
    let node, segs;
    if (code[p] === "(") { node = this.read(f, p + 1, env, depth); segs = chain(code, close(code, p) + 1); }
    else if (code[p] === "{") { node = this.#shape(f, p, env, depth); segs = chain(code, close(code, p) + 1); }
    else if (code[p] === "[") { node = { k: "list", vals: this.#texts(f, p, close(code, p)) }; segs = []; }
    else {
      const id = word(code, p); if (!id || /^(new|await|typeof|class|return|null|undefined|true|false)$/.test(id)) return Q;
      segs = chain(code, p + id.length);
      if (env?.has(id)) { const v = env.get(id); node = typeof v === "function" ? v() : v; }
      else if (this.z(f).has(id)) node = this.#base(f, segs, env, depth);
      else node = this.#name(f, id, p, segs, env, depth);
    }
    for (const s of segs) { if (!node || node === Q) return Q; node = this.#step(f, node, s, env, depth); }
    return node ?? Q;
  }
  // (a, b) => body · a => body · function name(a, b) { … }: → { params, body }
  #fn(code, p) {
    const f = /function\s*\*?\s*[\w$]*\s*(?:<[^()]*>)?\s*(?=\()/y; f.lastIndex = p; const m = f.exec(code);
    let q = m ? p + m[0].length : p;
    if (!m && code[q] === "<") { const g = /<[^()]*>\s*(?=\()/y; g.lastIndex = q; const x = g.exec(code); if (x) q += x[0].length; }
    if (code[q] === "(") {
      const e = close(code, q), names = pieces(code, q + 1, e).map(([a]) => word(code, ws(code, a)));
      if (m) { const b = code.indexOf("{", e); return b < 0 ? null : { params: names, body: b }; }
      const t = /\s*(?::[^=;{]*)?=>\s*/y; t.lastIndex = e + 1; const x = t.exec(code); return x ? { params: names, body: e + 1 + x[0].length } : null;
    }
    const one = /([\w$]+)\s*=>\s*/y; one.lastIndex = q; const x = one.exec(code);
    return x ? { params: [x[1]], body: q + x[0].length } : null;
  }
  #returns(f, b, env, depth) {
    const { code } = this.r.src(f); if (code[b] !== "{") return this.read(f, b, env, depth);
    const end = close(code, b); let d = 0;
    for (let j = b; j < end; j++) { const c = code[j]; if (c === "{") d++; else if (c === "}") d--; else if (d === 1 && c === "r" && code.startsWith("return", j) && !/[\w$]/.test(code[j - 1]) && !/[\w$]/.test(code[j + 6])) return this.read(f, j + 6, env, depth); }
    return Q;
  }

  // z.something(…): takes from segs the pieces it understands
  #base(f, segs, env, depth) {
    let s = segs.shift(); if (!s) return Q;
    const at = (i) => { const x = s.a === null ? null : pieces(this.r.src(f).code, s.a, s.b)[i]; return x ? this.read(f, x[0], env, depth) : Q; };
    const n = s.n;
    if (n === "coerce") { s = segs.shift(); const t = STR.test(s?.n) ? "string" : NUM.test(s?.n) ? "number" : s?.n; return { k: "any", nul: t !== "bigint", miss: t === "string" || t === "boolean", out: t, blank: true }; } // coerce.date(null) is 1970: it passes
    if (n === "iso") { s = segs.shift(); return { k: "string", blank: false, fmt: s?.n === "date" ? "date" : s?.n === "datetime" ? this.#zone(f, s) : "any" }; }
    if (STR.test(n)) return { k: "string", blank: n === "string" };
    if (NUM.test(n)) return { k: "number", ...(/int/.test(n) ? { int: true } : {}) };
    if (n === "boolean" || n === "bigint" || n === "date") return { k: n };
    if (n === "stringbool") return { k: "string", blank: false, out: "boolean" };
    if (/^(object|strictObject|looseObject|interface|strictInterface|looseInterface)$/.test(n)) {
      const o = s.a === null || !this.r.src(f).code.slice(s.a, s.b).trim() ? { fields: new Map(), open: true } : at(0);
      return o.fields ? { k: "object", fields: o.fields, open: o.open, ...(n.startsWith("strict") ? { strict: true } : {}) } : { k: "object", fields: new Map(), open: true };
    }
    if (n === "enum" || n === "nativeEnum") return { k: "enum", vals: at(0).vals ?? null };
    if (n === "literal") return this.#literal(f, s);
    if (n === "array" || n === "set") return { k: "array", item: at(0) };
    if (n === "tuple") return { k: "array", item: Q };
    if (n === "record" || n === "partialRecord" || n === "looseRecord" || n === "map") return { k: "map" };
    if (n === "any" || n === "unknown") return ANY;
    if (n === "null") return { k: "none", nul: true };
    if (n === "undefined" || n === "void") return { k: "none", miss: true };
    if (n === "lazy" || n === "pipe" || n === "codec" || n === "readonly") return at(0);
    if (n === "nullable") return { ...at(0), nul: true };
    if (n === "optional" || n === "_default" || n === "prefault") return { ...at(0), miss: true };
    if (n === "nullish") return { ...at(0), nul: true, miss: true };
    if (n === "union" || n === "xor") { const c = this.r.src(f).code, p = ws(c, s.a ?? 0); return c[p] === "[" ? union(pieces(c, p + 1, close(c, p)).map(([a]) => this.read(f, a, env, depth))) : Q; }
    if (n === "discriminatedUnion") return { k: "object", fields: new Map(), open: true };
    if (n === "intersection") return both(at(0), at(1));
    return Q; // preprocess, custom, instanceof, function …
  }
  #step(f, node, s, env, depth) {
    const n = s.n, arg = (i = 0) => { const x = s.a === null ? null : pieces(this.r.src(f).code, s.a, s.b)[i]; return x ? this.read(f, x[0], env, depth) : Q; };
    if (s.a === null) { // no call: customerSchema.shape.email · schemas.customer
      if (/^(shape|options|enum|Enum|Values|def|_def|parse|safeParse|parseAsync|safeParseAsync)$/.test(n)) return node;
      if (n === "element") return node.item ?? Q;
      return node.fields?.has(n) ? this.field(node, n) : node.fields ? Q : node;
    }
    if (n === "optional" || n === "default" || n === "prefault" || n === "exactOptional") return { ...node, miss: true };
    if (n === "nullable") return { ...node, nul: true };
    if (n === "nullish") return { ...node, nul: true, miss: true };
    if (n === "nonoptional") return { ...node, miss: false };
    if (n === "unwrap" || n === "removeDefault") return { ...node, nul: false, miss: false };
    if (n === "catch") return { ...ANY, out: node.out ?? node.k };
    if (n === "array") return { k: "array", item: node };
    if (n === "transform") return { ...node, out: "?" };
    if (n === "pipe") { const t = arg(); return { ...node, out: t.out ?? t.k }; }
    if (n === "or") return union([node, arg()]);
    if (n === "and") return both(node, arg());
    if (n === "min" && node.k === "string") return /^\s*0\s*[,)]?/.test(this.r.src(f).code.slice(s.a, s.b + 1)) ? node : { ...node, blank: false };
    if (n === "int" && node.k === "number") return { ...node, int: true };
    if (n === "length" && node.k === "string") return { ...node, blank: false };
    if (node.k === "string" && (n === "date" || n === "datetime" || n === "time" || n === "duration")) return { ...node, blank: false, fmt: n === "date" ? "date" : n === "datetime" ? this.#zone(f, s) : "any" };
    if (n === "exclude" || n === "extract") { const v = arg().vals; return { ...node, vals: node.vals && v ? node.vals.filter((x) => v.includes(x) === (n === "extract")) : null }; }
    if (node.fields) {
      if (n === "extend" || n === "safeExtend" || n === "augment" || n === "merge") return both(node, arg());
      if (n === "strict") return { ...node, strict: true };
      if (n === "passthrough" || n === "loose" || n === "strip" || n === "catchall") return { ...node, strict: false };
      if (n === "keyof") return { k: "enum", vals: node.open ? null : [...node.fields.keys()] };
      if (n === "omit" || n === "pick" || n === "partial" || n === "required" || n === "deepPartial") {
        const list = this.r.src(f).code.slice(s.a, s.b).trim() ? arg() : null; if (list && !list.fields) return { ...node, open: true, fields: n === "omit" || n === "pick" ? new Map() : node.fields };
        const has = (k) => !list || list.fields.has(k);
        if (n === "omit" || n === "pick") return { ...node, fields: new Map([...node.fields].filter(([k]) => has(k) === (n === "pick"))) };
        return { ...node, fields: new Map([...node.fields].map(([k, v]) => [k, has(k) ? { ...v, mod: n === "required" ? "req" : "miss" } : v])) };
      }
    }
    if (node.k === "string" && FULL.test(n)) return { ...node, blank: false };
    return HOLDS.test(n) || FULL.test(n) || n === "min" || n === "length" ? node : Q;
  }
  #zone(f, s) { const t = s.a === null ? "" : this.r.src(f).code.slice(s.a, s.b), on = (k) => new RegExp(`\\b${k}\\s*:\\s*true`).test(t); return on("local") ? (on("offset") ? "any" : "local") : on("offset") ? "offset" : "Z"; }
  #literal(f, s) {
    const t = this.#texts(f, s.a, s.b); if (t.length) return { k: "enum", vals: t, blank: t.includes("") };
    const c = this.r.src(f).code.slice(s.a, s.b).trim(); return /^null$/.test(c) ? { k: "none", nul: true } : /^(true|false)$/.test(c) ? { k: "boolean" } : /^-?[\d.]+$/.test(c) ? { k: "number" } : Q;
  }
  #texts(f, a, b) { return this.r.src(f).strings.filter((x) => x.a >= a && x.b <= b).map((x) => x.v); }

  // { a: z.string(), "b": …, c, ...base.shape, get d() { return … } }
  #shape(f, p, env, depth) {
    const { code, strings, line } = this.r.src(f), fields = new Map(); let open = false;
    for (let [a, b] of pieces(code, p + 1, close(code, p))) {
      a = ws(code, a);
      if (code.startsWith("...", a)) { const n = this.read(f, a + 3, env, depth); if (n.fields) { for (const [k, v] of n.fields) fields.set(k, v); open ||= !!n.open; } else open = true; continue; }
      let k, q;
      if (code[a] === "'" || code[a] === '"') { const s = strings.find((x) => x.a === a); k = s?.v; q = (s?.b ?? a) + 1; }
      else { k = word(code, a); q = a + k.length; if (k === "get" && /[\w$]/.test(code[ws(code, q)])) { const g = ws(code, q); k = word(code, g); q = code.indexOf("{", g); const r = code.indexOf("return", q); if (r > 0 && r < b) fields.set(k, { f, p: r + 6, env, depth, l: line(g) }); continue; } }
      if (!k) { open = true; continue; }
      q = ws(code, q); fields.set(k, { f, p: code[q] === ":" ? q + 1 : a, env, depth, l: line(a) });
    }
    return { k: "object", lit: true, fields, open, vals: this.#texts(f, p, close(code, p)) };
  }

  // A name that is not zod: a constant or a function of the file, or something imported
  #name(f, id, p, segs, env, depth) {
    const from = (this.r.e(f).im ?? []).filter((i) => /^zod(\/|$)/.test(i[0])).flatMap((i) => i[1]).find((x) => x[1] === id); // import { object } from "zod"
    if (from && segs[0]?.n === "") { segs[0] = { ...segs[0], n: from[0] }; return this.#base(f, segs, env, depth); }
    if (id === "Object" && /^(freeze|values)$/.test(segs[0]?.n)) { const s = segs.shift(); return this.read(f, s.a, env, depth); }
    if (/^use(Memo|Callback|State|Ref)$/.test(id) && segs[0]?.n === "") { const s = segs.shift(); return this.read(f, s.a, env, depth); }
    let to = this.find(f, id, p);
    if (to?.star) { const s = segs.shift(); to = s ? this.exported(to.star, s.n) : null; if (s?.a !== null && s) segs.unshift({ ...s, n: "" }); }
    if (!to) return Q;
    const { code } = this.r.src(to.f), fn = this.#fn(code, ws(code, to.p));
    if (!fn) return to.enum ? { k: "list", vals: this.#members(to.f, to.p) } : this.read(to.f, to.p, null, depth);
    let inner = null;
    if (segs[0]?.n === "") { // pageOf(customerSchema): the function's names stand for what it is given
      const s = segs.shift(), args = pieces(this.r.src(f).code, s.a, s.b);
      inner = new Map(fn.params.filter(Boolean).map((x, i) => [x, args[i] ? () => this.read(f, args[i][0], env, depth) : Q]));
    } else inner = new Map(fn.params.filter(Boolean).map((x) => [x, Q]));
    return this.#returns(to.f, fn.body, inner.size ? inner : null, depth);
  }
  #members(f, p) { const { code } = this.r.src(f), e = close(code, p), list = pieces(code, p + 1, e), v = list.map(([a, b]) => this.#texts(f, a, b)[0]); return v.every((x) => x !== undefined) ? v : null; } // enum Status { Active = "ACTIVE" }
  // Where a name is written: { f, p } of its value
  find(f, id, before = Infinity, hop = 0) {
    const { code } = this.r.src(f); let best = null;
    for (const m of code.matchAll(new RegExp(`(?<![\\w$.])(?:(?:const|let|var)\\s+${rx(id)}\\s*(?::[^=;]*)?=(?![=>])|function\\s+${rx(id)}\\s*(?=[<(])|enum\\s+${rx(id)}\\s*(?=\\{))`, "g"))) {
      const own = m[0][0] === "f" ? { f, p: m.index } : { f, p: m.index + m[0].length, ...(m[0][0] === "e" ? { enum: true } : {}) };
      if (own.p <= before && before < Infinity && own.p === ws(code, before)) continue; // itself
      if (!best || m.index < before) best = own;
    }
    if (best) return best;
    for (const i of this.r.e(f).im ?? []) { const x = i[1].find((y) => y[1] === id); if (!x) continue; const to = this.r.resolve(f, i[0]); if (to) return x[0] === "*" ? { star: to } : this.exported(to, x[0], hop + 1); return this.#only(x[0] === "default" ? id : x[0]); }
    return null;
  }
  exported(g, name, hop = 0) {
    if (hop > 5) return null; const e = this.r.e(g), local = e.ex?.[name];
    if (local && (e.d ?? []).some((d) => d[0] === local)) return this.find(g, local, Infinity, hop + 1);
    for (const [spec, list] of e.re ?? []) {
      const x = list === "*" ? [name] : list.find((y) => y[1] === name); if (!x) continue;
      const to = this.r.resolve(g, spec); if (!to) continue;
      const hit = x[0] === "*" ? { star: to } : this.exported(to, x[0], hop + 1); if (hit) return hit;
    }
    return local ? this.find(g, local, Infinity, hop + 1) : null;
  }
  // The module cannot be followed: good enough when only one file declares that name
  #only(name) {
    if (!this.decl) { this.decl = new Map(); for (const f of this.r.names) if (!isTest(f)) for (const d of this.r.e(f).d ?? []) if (d[2] !== "t") this.decl.set(d[0], this.decl.has(d[0]) ? null : f); }
    const f = this.decl.get(name); return f ? this.find(f, name) : null;
  }
}

// .a(…).b<T>(…).c → [{ n, a, b }]: name and what is inside the parentheses (a null: no call); a call right after a name has n ""
function chain(code, p) {
  const out = [];
  for (;;) {
    p = ws(code, p); if (code[p] === "!") p = ws(code, p + 1);
    let n = "";
    if (code[p] === "." || (code[p] === "?" && code[p + 1] === ".")) { p = ws(code, p + (code[p] === "." ? 1 : 2)); n = word(code, p); if (!n) return out; p = ws(code, p + n.length); }
    else if (code[p] !== "(" || out.length) return out;
    if (code[p] === "<") { const g = /<[^;(){}]*>\s*(?=\()/y; g.lastIndex = p; const m = g.exec(code); if (m) p += m[0].length; }
    if (code[p] === "(") { const e = close(code, p); out.push({ n, a: p + 1, b: e }); p = e + 1; } else out.push({ n, a: null, b: null });
  }
}
function union(list) {
  const nul = list.some((x) => x.nul), miss = list.some((x) => x.miss), real = list.filter((x) => x.k !== "none"); if (!real.length) return { k: "none", nul, miss };
  if (real.length === 1) return { ...real[0], nul, miss };
  if (real.some((x) => x.k === "?")) return Q; if (real.some((x) => x.k === "any")) return { ...ANY };
  const blank = real.some((x) => x.blank);
  if (real.every((x) => x.k === "enum")) return { k: "enum", nul, miss, blank, vals: real.every((x) => x.vals) ? real.flatMap((x) => x.vals) : null };
  return { k: "union", alts: real, nul, miss, blank };
}
const both = (a, b) => (a.fields && b.fields ? { ...a, lit: a.lit && b.lit, fields: new Map([...a.fields, ...b.fields]), open: a.open || b.open } : a.fields ? { ...a, open: true } : Q);
