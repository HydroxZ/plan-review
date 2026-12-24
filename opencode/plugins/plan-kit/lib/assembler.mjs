// Where Java code fills a class or empties it: assemblers, mappers, converters, services. By text, no compiler.
//   fill   new X() with its setters, X.builder(), a constructor, a record, MapStruct, a copy by name, a query with "new X(…)"
//   read   a method that receives an X and takes its values out one by one
// For a field it answers: filled, left empty, or "I cannot tell" (null). An assembler that leaves a new field empty compiles,
// passes its tests, and sends a null to who reads the response.
import path from "node:path";
import { isTest } from "./codeindex.mjs";
import { close, pieces } from "./zod.mjs";

const CTRL = /^(if|for|while|switch|catch|synchronized|return|new|throw|else|do|try|super|this|assert|case)$/;
const low = (s) => (/^[A-Z]{2}/.test(s) ? s : s[0].toLowerCase() + s.slice(1));
const bare = (t) => t.replace(/<.*$/s, "").replace(/^.*\./, "").replace(/\[\]/g, "").trim(), one = (t) => t.match(/^[\w.]*(?:List|Set|Collection|Page|Optional|Stream|Iterable|Slice|ResponseEntity|Mono|Flux)\s*<(.*)>$/s)?.[1]?.trim() ?? t;

// The classes of a file and their methods: { classes: [{ n, ann, ext, a, b }], methods: [{ cls, n, ret, params: [[type, name]], ann, from, a, b, l }] } (a null: no body)
export function methodsOf(src) {
  if (src.java) return src.java;
  const { code, line } = src, classes = [], methods = [], stack = []; let par = 0, depth = 0, from = 0;
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === "(") par++; else if (c === ")") { if (par) par--; }
    else if (!par && (c === "{" || c === "}" || c === ";")) {
      const head = code.slice(from, i), top = stack.at(-1);
      if (c === "}") { depth--; if (top?.depth === depth) { top.cls.b = i; stack.pop(); } from = i + 1; continue; }
      const k = c === "{" && head.match(/\b(class|interface|record|enum)\s+(\w+)/);
      if (k && depth === (top ? top.depth + 1 : 0)) { const cls = { n: k[2], k: k[1], ann: [from, from + k.index], ext: head.slice(k.index + k[0].length).trim(), a: i, b: code.length, l: line(from + k.index) }; classes.push(cls); stack.push({ depth, cls }); depth++; from = i + 1; continue; }
      if (top && depth === top.depth + 1) {
        const plain = head.replace(/@[\w.]+(\s*\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))?/g, (x) => " ".repeat(x.length)), m = plain.match(/^(\s*(?:(?:public|protected|private|static|final|abstract|default|synchronized)\s+)*(?:<[^()]*?>\s*)?)([\w.]+(?:\s*<[^()=]*>)?(?:\s*\[\s*\])*\s+)?(\w+)\s*\(/);
        if (m && !/=/.test(m[0]) && !CTRL.test(m[3])) {
          const p = from + m[0].length - 1, e = close(code, p), params = pieces(comma(code.slice(p + 1, e)), 0, e - p - 1).map(([a, b]) => code.slice(p + 1 + a, p + 1 + b).replace(/@[\w.]+(\s*\([^()]*\))?/g, (x) => (/MappingTarget/.test(x) ? "\u0001" : "")).replace(/\bfinal\s+/, "").trim().match(/^(\u0001?)\s*([\s\S]+?)\s+(\w+)$/)).filter(Boolean).map((x) => [x[2].replace(/\s+/g, ""), x[3], !!x[1]]);
          const body = c === "{", end = body ? close(code, i) : i; methods.push({ cls: top.cls, n: m[3], ret: m[2]?.trim().replace(/\s+/g, "") ?? "", params, ann: [from, from + head.search(/\S/) + 1, p], from, a: body ? i : null, b: end, l: line(from + m[1].length) });
          if (body) i = end; from = i + 1; continue;
        }
      }
      if (c === "{") depth++;
      from = i + 1;
    }
  }
  return (src.java = { classes, methods });
}
const comma = (s) => { let d = 0, out = ""; for (const c of s) { if (c === "<") d++; else if (c === ">" && d) d--; out += c === "," && d ? "\u0002" : c; } return out; };

export class Assemblers {
  // cx: the context of blast.mjs · fields(type): the names of its fields, inherited ones too, or null when we cannot know them all
  constructor(cx, fields) { this.cx = cx; this.fields = fields; this.memo = new Map(); }

  // Files that talk about the class, and about this one: two services may each have their own CustomerDto
  files(name, home) {
    const pkg = home ? home.r.e(home.f).p : null, out = [];
    for (const r of this.cx.repos) for (const f of r.names) {
      const e = r.e(f); if (!f.endsWith(".java") || isTest(f) || !` ${e.ids ?? ""} `.includes(` ${name} `)) continue;
      const s = r.src(f);
      if (home) {
        const named = [...s.code.matchAll(new RegExp(`^\\s*import\\s+([\\w.]*\\.)${name}\\s*;`, "gm"))].map((x) => x[1]);
        if (named.length ? !named.some((x) => x === `${pkg}.` || x.startsWith(`${pkg}.`)) : !(e.p === pkg && (r === home.r || !(this.cx.types.get(name) ?? []).some((x) => x.r === r))) && !s.code.includes(`import ${pkg}.*`) && !s.code.includes(`${pkg}.${name}`)) continue;
      }
      out.push([r, f, s]);
    }
    return out;
  }
  // → [{ r, f, l, name, kind: "fill" | "read", how, from, has(field) → true | false | null }]
  // home: { r, f } of the class, when more than one has that name
  of(name, home = this.home(name)) {
    const k = `${name}|${home?.r.name}|${home?.f}`; if (this.memo.has(k)) return this.memo.get(k);
    const out = []; this.memo.set(k, out);
    for (const [r, f, s] of this.files(name, home)) {
      this.at = home; this.r = r; this.f = f;
      if (this.cx.over()) break;
      const { classes, methods } = methodsOf(s), add = (m, x) => { const n = `${m.cls.n}.${m.n}`; if (!out.some((y) => y.f === f && y.r === r && y.name === n && y.l === x.l && y.kind === x.kind)) out.push({ r, f, name: n, ...x }); };
      for (const m of methods) if (m.a !== null) this.#body(name, s, m, methods, add); else this.#mapstruct(name, s, m, add);
      // interface CustomerMapper extends EntityMapper<CustomerDto, Customer>: MapStruct writes the methods of the parent
      for (const c of classes) if (this.#mapper(s, c)) { const g = c.ext.match(/\bextends\s+\w+\s*<([^{]*)>/)?.[1], t = g ? pieces(comma(g), 0, g.length).map(([a, b]) => bare(g.slice(a, b))) : []; if (t.includes(name)) { const other = t.find((x) => x !== name); if (other && !methods.some((m) => m.cls === c && m.a === null && bare(m.ret) === name && m.params.length === 1)) add({ cls: c, n: "toDto" }, this.#auto(name, [[other, "x"]], new Map(), new Set(), false, c.l, "MapStruct")); } }
    }
    return out;
  }

  home(name) { return (this.cx.types.get(name) ?? []).filter((x) => !isTest(x.f))[0]; }
  #own(name) { return this.fields(name, this.at?.r, this.at?.f); }
  #mapper(s, c) { return /@Mapper\b/.test(s.code.slice(...c.ann)) && /org\s*\.\s*mapstruct/.test(s.code); }
  #texts(s, a, b) { return s.strings.filter((x) => x.a >= a && x.b <= b); }
  // Filled by name from what it is given: a field is filled when a source has it too
  #auto(name, sources, named, ignored, only, l, how) {
    const known = sources.map(([t, n]) => [n, this.fields(bare(t), this.r, this.f)]);
    return { kind: "fill", how, l, from: sources.map(([t]) => bare(t)).filter((t) => t !== name).join(", "), has: (x) => (ignored.has(x) ? false : named.has(x) ? true : only ? false : known.some(([n, k]) => n === x || k?.names.includes(x)) ? true : known.every(([, k]) => k?.whole) ? false : null) };
  }
  #mapstruct(name, s, m, add) {
    if (!this.#mapper(s, m.cls)) return;
    const target = m.params.find((p) => p[2]), makes = target ? bare(target[0]) === name : bare(m.ret) === name; if (!makes) return;
    const text = s.code.slice(m.from, m.ann[2]), named = new Map(), ignored = new Set();
    for (const x of text.matchAll(/@Mapping\s*\(/g)) {
      const a = m.from + x.index + x[0].length - 1, b = close(s.code, a), to = this.#texts(s, a, b).find((y) => /\btarget\s*=\s*$/.test(s.code.slice(a, y.a)))?.v?.split(".")[0]; if (!to) continue;
      if (/\bignore\s*=\s*true/.test(s.code.slice(a, b))) ignored.add(to); else named.set(to, 1);
    }
    add(m, this.#auto(name, m.params.filter((p) => !p[2]), named, ignored, /ignoreByDefault\s*=\s*true/.test(text), m.l, "MapStruct"));
  }

  #body(name, s, m, methods, add) {
    const { code, line } = s, a = m.a, b = m.b, body = code.slice(a, b);
    const typed = (v) => m.params.find((p) => p[1] === v)?.[0] ?? body.match(new RegExp(`\\b([A-Z][\\w.]*(?:<[^;=()]*>)?)\\s+${v}\\s*(?:=|;|:)`))?.[1] ?? null;
    // What is put in a variable: v.setX( · v.x( · passed to a method of this class that fills it · copied by name
    const filled = (v, deep = 0) => {
      const set = new Set(), res = { set, vague: false, copies: [] };
      for (const x of body.matchAll(new RegExp(`(?<![\\w$.])${v}\\s*((?:\\.\\s*\\w+\\s*\\()+)`, "g"))) this.#chain(code, a + x.index + v.length, set);
      for (const x of body.matchAll(new RegExp(`(?<![\\w$.])${v}\\s*\\.\\s*(\\w+)\\s*=(?!=)`, "g"))) set.add(x[1]);
      for (const x of body.matchAll(new RegExp(`(?:(\\w+)\\s*\\.\\s*)?(\\w+)\\s*\\(([^;{}]*)(?<![\\w$.])${v}(?![\\w$.(])`, "g"))) {
        if (/^(return|if|while|requireNonNull|add|of|ok|body|accept|save|equals|println|put|just|ofNullable)$/.test(x[2])) continue;
        const args = pieces(code, a + x.index + x[0].indexOf("(") + 1, close(code, a + x.index + x[0].indexOf("("))).map(([p, q]) => code.slice(p, q).trim()), at = args.indexOf(v);
        if (/^(copyProperties|map|updateValue|readerForUpdating|copy)$/.test(x[2])) { const from = args.filter((y, i) => i !== at && /^\w+$/.test(y)).map((y) => [typed(y) ?? "?", y]); if (from.length) { res.copies.push(...from); for (const t of this.#texts(s, a + x.index, close(code, a + x.index + x[0].indexOf("(")))) (res.skip ??= new Set()).add(t.v); } continue; }
        const own = at >= 0 && (!x[1] || x[1] === "this") && methods.find((y) => y.a !== null && y.cls === m.cls && y.n === x[2] && y.params.length === args.length);
        if (own && deep < 2) { for (const y of own.params[at] ? this.#given(s, own, own.params[at][1]) : []) set.add(y); } else if (at >= 0) res.vague = true;
      }
      return res;
    };
    const say = (pos, how, res, from) => add(m, res.copies?.length
      ? (() => { const x = this.#auto(name, res.copies, new Map([...res.set].map((y) => [y, 1])), res.skip ?? new Set(), false, line(pos), "copia per nome"); return x; })()
      : { kind: "fill", how, l: line(pos), from, has: (x) => (res.set.has(x) ? true : res.vague ? null : false) });
    const source = m.params.map((p) => bare(one(p[0]))).filter((t) => /^[A-Z]/.test(t) && t !== name && !/^(String|Long|Integer|Boolean|UUID|List|Map|Set|Pageable)$/.test(t)).slice(0, 2).join(", ");

    for (const x of body.matchAll(new RegExp(`\\bnew\\s+(?:[\\w.]+\\.)?${name}\\s*(?:<[^;(){}]*>)?\\s*\\(`, "g"))) {
      const pos = a + x.index, p = pos + x[0].length - 1, e = close(code, p), args = pieces(comma(code.slice(p + 1, e)), 0, e - p - 1), v = body.slice(Math.max(0, x.index - 120), x.index).match(/(\w+)\s*=\s*$/)?.[1], res = v ? filled(v) : { set: new Set(), vague: false };
      const after = this.#chain(code, e + 1, res.set);
      if (code[after] === "{" ) for (const y of code.slice(after, close(code, after)).matchAll(/\bset([A-Z]\w*)\s*\(/g)) res.set.add(low(y[1])); // new X() {{ setA(…); }}
      if (args.length) {
        const ctor = this.#ctor(name, args.length); // what the constructor assigns; a record and @AllArgsConstructor take every field, in order
        if (ctor === "all") { say(pos, "costruttore con tutti i campi", { set: new Set(this.#own(name)?.own ?? []), vague: false }, source); continue; }
        if (ctor) for (const y of ctor) res.set.add(y); else res.vague = true;
      }
      say(pos, "", res, source);
    }
    for (const x of body.matchAll(new RegExp(`(?<![\\w$.])${name}\\s*\\.\\s*(builder|newBuilder|${low(name)}Builder)\\s*(?:<[^;(){}]*>)?\\(\\s*\\)`, "g"))) {
      const pos = a + x.index, v = body.slice(Math.max(0, x.index - 120), x.index).match(/(\w+)\s*=\s*$/)?.[1], set = new Set(), end = this.#chain(code, pos + x[0].length, set), done = /\.\s*build\s*\(/.test(code.slice(pos, end));
      const res = !done && v ? filled(v) : { set: new Set(), vague: false }; for (const y of set) res.set.add(y); say(pos, "builder", res, source);
    }
    for (const x of body.matchAll(new RegExp(`\\.\\s*(map|convertValue|convert)\\s*\\(\\s*([\\w.()]+)\\s*,\\s*${name}\\s*\\.\\s*class`, "g"))) say(a + x.index, "copia per nome", { set: new Set(), copies: [[typed(x[2]) ?? "?", x[2]]] }, source);
    // The other way: an X comes in and its values go out
    for (const p of m.params) {
      if (bare(p[0]) !== name || /^(List|Set|Collection|Page)$/.test(bare(p[0]))) continue;
      const got = new Set(); for (const y of body.matchAll(new RegExp(`(?<![\\w$.])${p[1]}\\s*\\.\\s*(\\w+)\\s*\\(\\s*\\)`, "g"))) got.add(/^(get|is)[A-Z]/.test(y[1]) ? low(y[1].replace(/^(get|is)/, "")) : y[1]);
      const known = this.#own(name)?.names, real = known ? [...got].filter((y) => known.includes(y)) : [...got], whole = new RegExp(`(copyProperties|\\.\\s*map|convertValue)\\s*\\([^;]*(?<![\\w$.])${p[1]}(?![\\w$.(])`).test(body), builds = /\bnew\s+[A-Z]|\bbuilder\s*\(|\.\s*set[A-Z]\w*\s*\(/.test(body);
      // Handed on to another method: of this class, what that one reads counts too; elsewhere we do not follow it, and nothing is lost here
      let away = false;
      for (const y of whole ? [] : body.matchAll(new RegExp(`(?:(\\w+)\\s*\\.\\s*)?(\\w+)\\s*\\((?:[^;{}()]*,)?\\s*${p[1]}\\s*[,)]`, "g"))) {
        if (/^(if|requireNonNull|isNull|nonNull|debug|info|warn|error|trace|notNull|ofNullable)$/.test(y[2])) continue;
        const own = (!y[1] || y[1] === "this") && methods.find((z) => z.a !== null && z.cls === m.cls && z.n === y[2] && z.params.some((q) => bare(q[0]) === name));
        if (!own || own === m) { away = true; continue; }
        const q = own.params.find((z) => bare(z[0]) === name)[1]; for (const z of code.slice(own.a, own.b).matchAll(new RegExp(`(?<![\\w$.])${q}\\s*\\.\\s*(?:get|is)?(\\w+)\\s*\\(\\s*\\)`, "g"))) got.add(/^[A-Z]/.test(z[1]) ? low(z[1]) : z[1]);
      }
      if (away) { add(m, { kind: "read", how: "one", l: m.l, from: "", has: (z) => (got.has(z) ? true : null) }); continue; }
      if (real.length < 2 && !whole) { if (real.length) add(m, { kind: "read", how: "one", l: m.l, from: "", has: (z) => (got.has(z) ? true : null) }); continue; }
      if (builds || whole) add(m, { kind: "read", how: whole ? "copia per nome" : "", l: m.l, from: bare(m.ret), has: (z) => (got.has(z) ? true : whole ? null : false) });
    }
  }
  // .a(…).b(…): the names of the chain, setters without "set". → where it ends
  #chain(code, p, set) {
    for (;;) {
      const m = /\s*\.\s*(\w+)\s*(?:<[^;(){}]*>)?\s*\(/y; m.lastIndex = p; const x = m.exec(code); if (!x) { while (/\s/.test(code[p] ?? "")) p++; return p; }
      p = close(code, p + x[0].length - 1) + 1; const n = x[1]; if (n === "build") return p;
      if (!/^(get|is|to|equals|hashCode)([A-Z]|$)/.test(n)) set.add(/^(set|with)[A-Z]/.test(n) ? low(n.replace(/^(set|with)/, "")) : n);
    }
  }
  // Fields that a method puts in one of its parameters
  #given(s, m, v) { const set = new Set(), body = s.code.slice(m.a, m.b); for (const x of body.matchAll(new RegExp(`(?<![\\w$.])${v}\\s*(?=\\.)`, "g"))) this.#chain(s.code, m.a + x.index + x[0].length, set); return set; }
  // The constructor of the class with that many arguments: the fields it fills, "all", or null
  #ctor(name, n) {
    const home = this.at; if (!home) return null;
    const s = home.r.src(home.f), { classes, methods } = methodsOf(s), c = classes.find((x) => x.n === name), own = methods.filter((m) => m.cls === c && m.n === name && !m.ret && m.a !== null);
    const m = own.find((x) => x.params.length === n); if (!m) return c && (c.k === "record" || /@(AllArgsConstructor|Value|Builder)\b/.test(s.code.slice(...c.ann))) && (this.#own(name)?.own ?? []).length === n ? "all" : null;
    const body = s.code.slice(m.a, m.b), set = new Set(), k = this.#own(name)?.names ?? [];
    for (const x of body.matchAll(/(?:\bthis\s*\.\s*)?(?<![\w$.])(\w+)\s*=(?!=)/g)) if (k.includes(x[1])) set.add(x[1]); for (const x of body.matchAll(/\bthis\s*\.\s*(\w+)\s*=(?!=)/g)) set.add(x[1]);
    for (const x of body.matchAll(/(?<![\w$])set([A-Z]\w*)\s*\(/g)) set.add(low(x[1]));
    return /\b(super|this)\s*\(\s*\w/.test(body) ? null : set;
  }
  // Queries that build the class: select new app.CustomerDto(c.id, …). No compiler looks at them
  queries(name, home = this.home(name)) {
    const out = [], rx = new RegExp(`\\bnew\\s+[\\w.]*\\b${name}\\s*\\(`, "i");
    for (const [r, f, s] of this.files(name, home)) for (const x of s.strings) if (rx.test(x.v)) { const m = methodsOf(s).methods.find((y) => x.a >= y.from && x.a <= y.b), l = s.line(x.a); if (!out.some((y) => y.f === f && y.l === l)) out.push({ r, f, l, name: m ? `${m.cls.n}.${m.n}` : path.posix.basename(f, ".java") }); }
    return out;
  }
}
// Which class a file means by a name, the way Java does: its imports, its package, the packages it imports whole. Else the nearest one.
export function typeFor(cx, name, r, f) {
  const all = (cx.types.get(name) ?? []).filter((y) => !isTest(y.f)); if (all.length < 2 || !r || !f) return (r && all.find((y) => y.r === r)) || all[0] || null;
  const pkg = (y) => y.r.e(y.f).p, code = r.src(f).code, named = code.match(new RegExp(`^\\s*import\\s+([\\w.]+)\\.${name}\\s*;`, "m"))?.[1], whole = [...code.matchAll(/^\s*import\s+([\w.]+)\.\*\s*;/gm)].map((m) => m[1]), near = (y) => { const a = y.f.split("/"), b = f.split("/"); let i = 0; while (i < a.length && a[i] === b[i]) i++; return i; };
  const rank = (y) => (y.r === r && y.f === f ? 5 : named ? (pkg(y) === named || named.startsWith(`${pkg(y)}.`) ? 4 : 0) : pkg(y) === r.e(f).p ? 3 : whole.includes(pkg(y)) ? 2 : 0) * 2 + (y.r === r ? 1 : 0);
  return [...all].sort((a, b) => rank(b) - rank(a) || near(b) - near(a) || a.f.localeCompare(b.f))[0];
}
// Name → { own, names, whole }: the fields of a class, inherited ones too. whole: we know them all
export function fieldReader(cx) {
  const memo = new Map(), read = (name, r, f, n = 0) => {
    const x = typeFor(cx, name, r, f); if (!x || n > 6) return null;
    const k = `${x.r.name}|${x.f}|${name}`; if (memo.has(k)) return memo.get(k);
    const own = (x.t.f ?? []).map((y) => y[0]), ext = methodsOf(x.r.src(x.f)).classes.find((c) => c.n === name)?.ext.match(/\bextends\s+([\w.]+)/)?.[1], up = ext && x.t.k !== "i" ? read(bare(ext), x.r, x.f, n + 1) : null;
    const res = { own, names: [...own, ...(up?.names ?? [])], whole: x.t.k !== "i" && (!ext || !!up?.whole) }; memo.set(k, res); return res;
  };
  return read;
}
