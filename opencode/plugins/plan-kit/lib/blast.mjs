// Blast radius: who uses what a plan changes, from the Java DTO to the page, and which of those places the plan leaves out.
// By text and by the graph of the imports, on the index of codeindex.mjs: no AI, no compiler, repos of any size.
// It is honest about its limits: a doubtful link is "check", an analysis cut short says so, and "nobody uses it" is said only when it looked everywhere.
import fs from "node:fs";
import path from "node:path";
import { lex, liner, isTest, updateIndex, withTexts } from "./codeindex.mjs";
import { loadPlan, loadState, planDir, todoState } from "./store.mjs";
import { filesAt, git } from "./git.mjs";
import { findRepos, loadStack } from "./stack.mjs";
import { matchesAny, hash, now, clip, readJson, writeJson } from "./util.mjs";
import { Assemblers, fieldReader } from "./assembler.mjs";

const EXT = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".d.ts", "/index.ts", "/index.tsx", "/index.js", "/index.jsx"];
const PAGE = /(^|\/)(pages?|views?|screens?|routes)\//i, UI = /\.(tsx|jsx)$/;
const LIMIT = { targets: 25, points: 80, nodes: 1500, depth: 14, pages: 40 };
const isComponent = (file, name) => UI.test(file) && (/^[A-Z]/.test(name) || name === "default");
const word = (w) => w.replace(/[$]/g, "\\$&");
const jsonc = (t) => JSON.parse(t.replace(/"(?:[^"\\]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === '"' ? m : "")).replace(/,(\s*[}\]])/g, "$1"));
// CustomerDto, CustomerResponse, ICustomer and customerSchema talk about the same thing
const same = (n) => { let s = n.replace(/^I(?=[A-Z])/, "").toLowerCase(); for (let p; p !== s;) { p = s; s = s.replace(/(dto|vo|request|response|schema|type|model|payload|resource)$/, ""); } return s; };

// ---------- one repo
class Repo {
  constructor(name, dir, index, globs, texts) {
    Object.assign(this, { name, dir, globs, texts, inPlan: !!globs, exact: new Set((globs ?? []).filter((g) => !/[*?{]/.test(g))), wild: (globs ?? []).filter((g) => /[*?{]/.test(g)), files: index.files, cache: new Map(), resolved: new Map() });
    this.names = Object.keys(index.files).sort(); // always the same order: the index is filled by whoever reads first
    this.setup(index.configs);
  }
  e(f) { return this.files[f][1]; }
  setup(configs) {
    this.ts = new Map(); this.pkgs = new Map(); this.homes = [];
    const load = (f, n = 0) => {
      const abs = path.join(this.dir, f), dir = path.posix.dirname(f); let j; try { j = jsonc(fs.readFileSync(abs, "utf8")); } catch { return null; }
      const o = j.compilerOptions ?? {}, up = [j.extends].flat().filter((x) => typeof x === "string" && x.startsWith(".") && n < 4).map((x) => load(path.posix.join(dir, x.endsWith(".json") ? x : `${x}.json`), n + 1)).filter(Boolean).at(-1);
      const base = o.baseUrl !== undefined ? path.posix.join(dir, o.baseUrl) : undefined;
      return { base: base ?? up?.base, paths: o.paths ? { from: base ?? dir, map: o.paths } : up?.paths };
    };
    for (const f of configs) {
      const d = path.posix.dirname(f), b = path.posix.basename(f);
      if (b === "package.json") { this.homes.push(d); try { const n = JSON.parse(fs.readFileSync(path.join(this.dir, f), "utf8")).name; if (n) this.pkgs.set(n, d); } catch { /* not ours to fix */ } }
      else if (b === "tsconfig.json" || b === "jsconfig.json" || (/^tsconfig\.app\.json$/.test(b))) { const c = load(f); if (c && (c.base !== undefined || c.paths)) this.ts.set(d, c); }
    }
  }
  up(f, map) { for (let d = path.posix.dirname(f); ; d = path.posix.dirname(d)) { if (map.has(d)) return map.get(d); if (d === "." || d === "/") return null; } }
  file(p) {
    p = path.posix.normalize(p); if (p.startsWith("..")) return null;
    if (this.files[p]) return p;
    for (const x of EXT) if (this.files[p + x]) return p + x;
    const js = p.match(/^(.*)\.(js|jsx|mjs)$/); // "./x.js" written for a file that is x.ts
    if (js) for (const x of [".ts", ".tsx"]) if (this.files[js[1] + x]) return js[1] + x;
    return null;
  }
  // The file a module name means, or null (a library, or something we cannot follow).
  resolve(from, spec) {
    const k = spec[0] === "." ? `${path.posix.dirname(from)}|${spec}` : `${this.tsHome(from)}|${spec}`;
    if (!this.resolved.has(k)) this.resolved.set(k, this.look(from, spec));
    return this.resolved.get(k);
  }
  tsHome(f) { for (let d = path.posix.dirname(f); ; d = path.posix.dirname(d)) { if (this.ts.has(d) || this.homes.includes(d)) return d; if (d === "." || d === "/") return "."; } }
  look(from, spec) {
    if (spec[0] === ".") return this.file(path.posix.join(path.posix.dirname(from), spec));
    const c = this.up(from, this.ts);
    if (c?.paths) for (const [pat, list] of Object.entries(c.paths.map)) {
      const star = pat.indexOf("*"), head = star < 0 ? pat : pat.slice(0, star), tail = star < 0 ? "" : pat.slice(star + 1);
      if (star < 0 ? spec !== pat : !(spec.startsWith(head) && spec.endsWith(tail) && spec.length >= head.length + tail.length)) continue;
      const mid = star < 0 ? "" : spec.slice(head.length, spec.length - tail.length);
      for (const to of list) { const f = this.file(path.posix.join(c.paths.from, to.replace("*", mid))); if (f) return f; }
    }
    if (c?.base !== undefined) { const f = this.file(path.posix.join(c.base, spec)); if (f) return f; }
    for (const [n, d] of this.pkgs) if (spec === n || spec.startsWith(`${n}/`)) { const rest = spec.slice(n.length + 1); const f = rest ? this.file(path.posix.join(d, rest)) ?? this.file(path.posix.join(d, "src", rest)) : this.file(path.posix.join(d, "src")) ?? this.file(d); if (f) return f; }
    const alias = spec.match(/^(?:[@~]\/|src\/)(.*)$/); // the usual ones, when they are set in Vite or Webpack only
    if (alias) for (let d = path.posix.dirname(from); ; d = path.posix.dirname(d)) { if (this.homes.includes(d) || d === ".") { const f = this.file(path.posix.join(d, "src", alias[1])); if (f) return f; } if (d === "." || d === "/") break; }
    return null;
  }
  // file → who imports it: [file, entry, "im" | "re"]; loose: imported names whose module is not in the repo (generated code)
  graph() {
    if (this.back) return this;
    this.back = new Map(); this.loose = new Map();
    for (const f of this.names) {
      const e = this.e(f); if (!e.im) continue;
      for (const i of e.im) { const to = this.resolve(f, i[0]); if (to) put(this.back, to, [f, i, "im"]); else if (i[0][0] === "." || /generated|api|client/i.test(i[0])) for (const [n, l] of i[1]) if (l) put(this.loose, n, [f, i, l]); }
      for (const r of e.re ?? []) { const to = this.resolve(f, r[0]); if (to) put(this.back, to, [f, r, "re"]); }
    }
    return this;
  }
  src(f) {
    let s = this.cache.get(f);
    if (!s) {
      let text = this.texts?.get(f) ?? ""; if (!text) try { text = fs.readFileSync(path.join(this.dir, f), "utf8"); } catch { /* gone meanwhile */ }
      const { code, strings } = lex(text, f.endsWith(".java"));
      s = { text, code, strings, line: liner(text), lines: null, imports: f.endsWith(".java") ? [] : [...code.matchAll(/^\s*(?:import|export)\b[^;'"`=()]*?\bfrom\s*['"][^'"]*['"]/gm)].map((m) => [m.index, m.index + m[0].length]) };
      this.cache.set(f, s); if (this.cache.size > 1500) this.cache.delete(this.cache.keys().next().value);
    }
    return s;
  }
  linesOf(f) { const s = this.src(f); return (s.codeLines ??= s.code.split("\n")); }
  textAt(f, l) { const s = this.src(f); s.lines ??= s.text.split("\n"); return clip((s.lines[l - 1] ?? "").trim(), 140); }
  declAt(f, l) { let d = null; for (const x of this.e(f).d ?? []) { if (x[1] <= l) d = x; else break; } return d; }
  endOf(f, d) { return (this.e(f).d ?? []).find((x) => x[1] > d[1])?.[1] ?? Infinity; }
}
const put = (m, k, v) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };

// ---------- React: from a name to who uses it
// node: { r, f, n, m } = repo, file, name of a declaration, member of it (an object or a class with functions inside)
const keyOf = (x) => `${x.r.name}|${x.f}|${x.n}|${x.m ?? ""}`;
class Trace {
  constructor(over) { this.memo = new Map(); this.over = over; this.cut = false; }
  // Every other name a declaration goes by: exports and barrel files.
  aliases(r, f, n) {
    const out = [], seen = new Set(), q = Object.entries(r.e(f).ex ?? {}).filter(([, l]) => l === n).map(([x]) => [f, x]);
    while (q.length) {
      const [a, x] = q.pop(), k = `${a}|${x}`; if (seen.has(k)) continue; seen.add(k); out.push([a, x]);
      for (const [b, i, kind] of r.back.get(a) ?? []) {
        if (kind === "re") { if (i[1] === "*") { if (x !== "default") q.push([b, x]); } else for (const [from, as] of i[1]) if (from === x) q.push([b, as]); }
        else for (const [from, local] of i[1]) if (from === x && local) for (const [as, l] of Object.entries(r.e(b).ex ?? {})) if (l === local) q.push([b, as]); // import, then export { X }
      }
    }
    return out;
  }
  // → [{ f, l, d }] file, line, declaration around it
  uses(node) {
    const k = keyOf(node); if (this.memo.has(k)) return this.memo.get(k);
    const { r, f, n, m } = node, out = [], add = (file, l) => { if (!out.some((x) => x.f === file && x.l === l)) out.push({ f: file, l, d: r.declAt(file, l) }); };
    r.graph();
    const find = (file, local, own) => {
      const s = r.src(file);
      if (m) { // used through its object: any .member( of a file that knows the object
        for (const x of s.code.matchAll(new RegExp(`\\.\\s*${word(m)}\\b`, "g"))) { const l = s.line(x.index); if (!own || l < own[0] || l >= own[1]) add(file, l); }
        return;
      }
      for (const x of s.code.matchAll(new RegExp(`(?<![\\w$.])${word(local)}(?![\\w$])`, "g"))) {
        if (s.code[x.index - 1] === "/" && s.code[x.index - 2] === "<") continue; // </Closing>
        if (s.imports.some(([a, b]) => x.index >= a && x.index < b)) continue;
        if (/^\s*:(?!:)/.test(s.code.slice(x.index + local.length, x.index + local.length + 4)) && /[{,]\s*$/.test(s.code.slice(Math.max(0, x.index - 40), x.index))) continue; // a key
        const l = s.line(x.index); if (own && l >= own[0] && l < own[1]) continue;
        add(file, l);
      }
    };
    const all = this.aliases(r, f, n); // a class is often used through one ready instance: export const prices = new PriceService()
    if (m) for (const x of r.src(f).code.matchAll(new RegExp(`\\b(?:const|let)\\s+([\\w$]+)[^=;]*=\\s*new\\s+${word(n)}\\b`, "g"))) all.push(...this.aliases(r, f, x[1]));
    for (const [a, x] of all) for (const [b, i, kind] of r.back.get(a) ?? []) {
      if (this.over()) { this.cut = true; return out; }
      if (kind === "im") for (const [from, local] of i[1]) {
        if (from === x) { if (local) find(b, local); else add(b, i[2]); }
        else if (from === "*" && local) { const s = r.src(b); for (const y of s.code.matchAll(new RegExp(`(?<![\\w$.])${word(local)}\\s*\\.\\s*${word(m ?? x)}\\b`, "g"))) add(b, s.line(y.index)); }
      }
    }
    const d = (r.e(f).d ?? []).find((y) => y[0] === n);
    if (d) find(f, n, [d[1], r.endOf(f, d)]);
    this.memo.set(k, out);
    return out;
  }
  // Where the effect of a use goes next. A route file ends the walk: what it mounts is a page.
  step(node, u) {
    const { r } = node, e = r.e(u.f);
    if (isTest(u.f)) return { test: true };
    if (u.d && u.d[1] === u.l && u.d[2] === "f" && !node.alias && u.f !== node.f && new RegExp(`=\\s*[^;]{0,120}\\b(lazy|import)\\b`).test(r.linesOf(u.f).slice(u.l - 1, u.l + 3).join(" "))) return { next: { r, f: u.f, n: u.d[0], alias: true } }; // const X = lazy(() => import("./X")): X goes on under this name
    if (e.r && isComponent(node.f, node.n)) {
      const route = [...(e.u ?? [])].filter((x) => x[2] === "R").map((x) => [Math.abs(x[1] - u.l), x[0]]).filter((x) => x[0] <= 8).sort((a, b) => a[0] - b[0])[0], line = r.textAt(u.f, u.l);
      if (/Private|Protected|Guard|Boundary|Provider|Layout|Suspense/.test(node.n)) return {};
      if (/<Route\b[^>]*\bindex\b/.test(line)) return { page: "" };
      if (route || node.alias || mountedAt(r.linesOf(u.f), u.l)) return { page: route?.[1] ?? "" };
    }
    if (!u.d || (u.d[2] === "x" && u.d[3] === node.n)) return {}; // const { useX } = api: followed by name, see endpointAt
    return { next: this.nodeAt(r, u.f, u.l, u.d) };
  }
  nodeAt(r, f, l, d = r.declAt(f, l)) {
    if (!d) return null;
    const rtk = this.endpointAt(r, f, l, d);
    if (rtk) return { r, f, n: d[0], m: rtk, hooks: (r.e(f).d ?? []).filter((x) => x[2] === "x" && x[3] === d[0] && new RegExp(`^use(Lazy)?${rtk[0].toUpperCase()}${word(rtk.slice(1))}(Infinite)?(Query|Mutation)`).test(x[4])).map((x) => ({ r, f, n: x[0] })) };
    return { r, f, n: d[0], ...(d[2] === "o" ? { m: this.memberAt(r, f, l, d) } : {}) };
  }
  endpointAt(r, f, l, d) { // RTK Query: getCustomer: builder.query({ … })
    const s = r.src(f); if (!/\bcreateApi|injectEndpoints/.test(s.code)) return null;
    s.lines ??= s.text.split("\n");
    for (let i = l; i >= Math.max(d[1], l - 60); i--) { const m = (s.lines[i - 1] ?? "").match(/^\s*(\w+)\s*:\s*\w+\s*\.\s*(query|mutation|infiniteQuery)\b/); if (m) return m[1]; }
    return null;
  }
  memberAt(r, f, l, d) {
    const s = r.src(f); s.codeLines ??= s.code.split("\n");
    let ind = null, name;
    for (let i = d[1]; i < l; i++) { const m = (s.codeLines[i] ?? "").match(/^(\s+)(?:(?:public|private|protected|static|async|readonly|get|set)\s+)*(?:(['"]?)([\w$]+)\2)\s*(?:<[^(]*>)?\s*[:=(,]/); if (!m) continue; ind ??= m[1].length; if (m[1].length <= ind && !/^(return|if|for|switch|constructor|const|let)$/.test(m[3])) name = m[3]; }
    return name;
  }
  // From some nodes up to the pages. onNode is told every place on the way.
  climb(starts, onNode = () => {}) {
    const seen = new Set(), pages = new Map(), tests = new Set(); let q = starts.map((x) => ({ ...x, depth: 0 })), top = [];
    while (q.length) {
      const x = q.shift(), k = keyOf(x); if (seen.has(k)) continue; seen.add(k);
      if (seen.size > LIMIT.nodes || this.over()) { this.cut = true; break; }
      onNode(x);
      for (const y of x.hooks ?? []) q.push({ ...y, depth: x.depth, up: x });
      const page = (route) => { const y = x.alias && x.up ? x.up : x, id = `${y.r.name}|${y.f}`, old = pages.get(id); if (!old || (!old.route && route)) pages.set(id, { repo: y.r.name, file: y.f, name: title(y.n === "default" ? path.posix.basename(y.f).replace(/\.\w+$/, "") : y.n), route: route || undefined, via: chain(y) }); };
      const uses = this.uses(x), steps = uses.map((u) => [u, this.step(x, u)]);
      for (const [u, s] of steps) if (s.test) tests.add(`${x.r.name}|${u.f}`);
      const mounted = steps.filter(([, s]) => s.page !== undefined);
      if (mounted.length) { page(mounted.map(([, s]) => s.page).find(Boolean)); }
      else if (isComponent(x.f, x.n) && PAGE.test(x.f) && !x.alias && !steps.some(([, s]) => s.next?.alias) && !steps.some(([u, s]) => s.next && PAGE.test(u.f))) { page(""); continue; } // a page nobody mounts in a way we can read
      let on = 0;
      for (const [, s] of steps) if (s.next && x.depth < LIMIT.depth) { on++; q.push({ ...s.next, depth: x.depth + 1, up: x }); }
      if (!on && !mounted.length && isComponent(x.f, x.n)) top.push(x);
    }
    if (!pages.size) for (const x of top.slice(0, 5)) pages.set(`${x.r.name}|${x.f}`, { repo: x.r.name, file: x.f, name: title(x.n === "default" ? path.posix.basename(x.f).replace(/\.\w+$/, "") : x.n), top: true, via: chain(x) });
    return { pages: [...pages.values()], tests, size: seen.size };
  }
}
// Is this line inside a <Route …> or an element: … ?
function mountedAt(lines, l) {
  if (/<Route\b|\belement\s*[:=]|\bcomponent\s*[:=]|\blazy\b/.test(lines[l - 1] ?? "")) return true;
  for (let i = l - 2; i >= Math.max(0, l - 16); i--) {
    const m = lines[i].match(/^(\s*).*?(<Route\b|\belement\s*:)/); if (!m) continue;
    return !lines.slice(i, l - 1).some((x, k) => (k ? /^\s*\/?>\s*$/.test(x) && x.search(/\S/) <= m[1].length : /\/>\s*$/.test(x)));
  }
  return false;
}
const chain = (x) => { const out = []; for (let y = x; y; y = y.up) out.unshift(y.n === "default" ? path.posix.basename(y.f).replace(/\.\w+$/, "") : y.m ? `${y.n}.${y.m}` : y.n); return [...new Set(out)].slice(-8); };
const title = (n) => { const s = n.replace(/^index$/, "Pagina").replace(/(Page|View|Screen|Container|Component)$/, "").replace(/[-_.]+/g, " ").replace(/([a-z\d])([A-Z])/g, "$1 $2").trim() || n; return s[0].toUpperCase() + s.slice(1).toLowerCase(); };

// ---------- addresses: Java and React write the same path in different ways
export function segments(u) {
  return u.replace(/^\$\{\}/, "").replace(/\$\{[^}]*\}/g, "\u0001").replace(/^https?:\/\/[^/]*/, "").replace(/[?#].*$/, "").split("/").filter(Boolean)
    .map((s) => (/^(:\w+\??|\{[^}]*\}|\u0001+)$/.test(s) ? "{}" : s.includes("\u0001") ? s.split("\u0001")[0] || "{}" : s.toLowerCase()));
}
// → "sure" | "maybe" | null
const SOFT = /^(api|rest|v\d+|public|internal|services?|gateway|\{\})$/;
export function samePath(server, client) {
  const k = tails(server, client); if (k) return k;
  const bare = (l) => { let i = 0; while (i < l.length && l[i] !== "{}" && SOFT.test(l[i])) i++; return l.slice(i); }, a = bare(server), b = bare(client); // /api/customers and /api/v1/customers: perhaps
  return a.length && a.length === b.length && a.some((s) => s !== "{}") && a.every((s, i) => s === b[i]) ? "maybe" : null;
}
function tails(server, client) {
  let lit = 0; const n = Math.min(server.length, client.length); if (!n) return null;
  for (let i = 1; i <= n; i++) { const b = server.at(-i), c = client.at(-i); if (b === c) { if (b !== "{}") lit++; } else if (c === "{}" && b !== "{}" && i === client.length) { /* `${base}/x`: the base may be anything */ } else return null; }
  if (!lit) return null;
  const left = server.slice(0, server.length - n), extra = client.slice(0, client.length - n), soft = (l) => l.every((s) => SOFT.test(s));
  if (server.length === client.length || soft(left) && soft(extra)) return "sure";
  return extra.length <= 2 && !left.length ? "sure" : lit > 1 ? "sure" : "maybe"; // a prefix added by the gateway or by baseURL
}

// Every repo of the workspace, read through its index and ready to be asked. Never in the process of opencode.
export async function openRepos(root, plan, { timeoutMs = 90_000, onProgress = () => {} } = {}) {
  const t0 = Date.now(), end = t0 + timeoutMs, stack = loadStack(root), notes = [], repos = [];
  const paths = { ...findRepos(root), ...Object.fromEntries(Object.entries(stack.repos ?? {}).filter(([, r]) => r.path).map(([n, r]) => [n, r.path])), ...(plan?.repos ?? {}) }, seenDirs = new Set();
  const list = Object.entries(paths).map(([name, rel]) => ({ name, dir: path.resolve(root, rel), mine: !!plan?.repos?.[name] })).sort((a, b) => b.mine - a.mine).filter((x) => { const k = path.resolve(x.dir); if (seenDirs.has(k) || !fs.existsSync(k)) return false; seenDirs.add(k); return true; });
  let missing = 0, total = 0, partial = false;
  for (const x of list) {
    if (Date.now() > end) { partial = true; notes.push(`${x.name}: non ancora letto`); continue; }
    try {
      const v = plan?.versions?.[x.name], texts = v && new Map([...(v.gone ?? []).map((f) => [f, null]), ...(await filesAt(x.dir, v.head, v.files))]); // the files of a pull request, in its version
      const read = await updateIndex(root, x.dir, { deadline: t0 + timeoutMs * 0.8, onProgress: (p) => onProgress({ repo: x.name, ...p }) }), ix = texts ? withTexts(read, texts) : read;
      total += ix.total; missing += ix.missing; if (ix.missing) notes.push(`${x.name}: letti ${ix.total - ix.missing} file su ${ix.total}, continuo la prossima volta`);
      if (ix.big.length) notes.push(`${x.name}: ${ix.big.length === 1 ? "un file troppo grande saltato" : `${ix.big.length} file troppo grandi saltati`} (${ix.big.slice(0, 2).join(", ")})`);
      repos.push(new Repo(x.name, x.dir, ix, x.mine ? (plan.todos ?? []).filter((t) => t.repo === x.name).flatMap((t) => t.allowedFiles ?? []) : null, texts));
    } catch (err) { notes.push(`${x.name}: non analizzato (${clip(err.message, 80)})`); partial = true; }
  }
  onProgress({ phase: "trace" });
  return { cx: context(repos, () => Date.now() > end), notes, total, missing, partial };
}

// ---------- the whole analysis
// query: { targets: [...] } or a plan. → the result stored in .plans/<id>/blast.json
export async function analyse({ root, plan, state, query, timeoutMs = 90_000, onProgress = () => {} }) {
  const t0 = Date.now(), { cx, notes, total, missing, ...open } = await openRepos(root, plan, { timeoutMs, onProgress }); let partial = open.partial;
  const { targets, skipped } = query?.targets ? { targets: query.targets, skipped: [] } : targetsOf(plan, state, cx);
  notes.push(...skipped);
  const out = [];
  for (const t of targets.slice(0, LIMIT.targets)) {
    if (cx.over()) { partial = true; notes.push(`${targets.length - out.length} elementi non ancora guardati`); break; }
    const r = t.kind === "front" ? front(cx, t) : t.kind === "java" ? java(cx, t) : contract(cx, t);
    if (r) out.push(r);
    await new Promise((x) => setImmediate(x));
  }
  if (targets.length > LIMIT.targets) notes.push(`guardati i primi ${LIMIT.targets} elementi su ${targets.length}`);
  if (cx.trace.cut || missing) partial = true;
  return { at: now(), ms: Date.now() - t0, files: total, missing: missing || undefined, partial, notes, targets: out };
}
function context(repos, over) {
  const trace = new Trace(over), types = new Map(), ends = [], ts = new Map(), schemas = new Map();
  for (const r of repos) for (const f of r.names) {
    const e = r.e(f); if (isTest(f) && !f.endsWith(".ts") && !f.endsWith(".tsx")) continue;
    for (const t of e.t ?? []) put(types, t.n, { r, f, t });
    for (const x of e.e ?? []) ends.push({ r, f, ...x, s: null });
    for (const [n, l] of Object.entries(e.s ?? {})) put(schemas, n, { r, f, l });
    if (e.d && !isTest(f)) for (const d of e.d) if (d[2] === "t" && same(d[0]).length > 2) put(ts, same(d[0]), { r, f, d });
  }
  const consts = new Map(); for (const r of repos) for (const f of r.names) for (const [k, v] of Object.entries(r.e(f).k ?? {})) { consts.set(k, v); consts.set(k.split(".")[1], v); }
  for (const x of ends) { x.u = x.u.replace(/\$\{([\w.]+)\}/g, (a, k) => consts.get(k) ?? consts.get(k.split(".").slice(-2).join(".")) ?? a).replace(/\/{2,}/g, "/"); x.s = segments(x.u); }
  return { repos, over, trace, types, ends, ts, schemas, by: new Map(repos.map((r) => [r.name, r])) };
}

// ---------- what the plan changes
function targetsOf(plan, state, cx) {
  const out = [], skipped = [], seen = new Set(), add = (t) => { const k = [t.kind, t.repo, t.file, t.name, t.field].join("|"); if (!seen.has(k)) { seen.add(k); out.push(t); } };
  const p = plan.template?.params ?? {}, field = p.field ?? p.flag, text = (plan.contracts ?? []).filter((c) => c.kind !== "db").map((c) => `${c.title ?? ""}\n${c.body ?? ""}`).join("\n");
  const change = plan.template?.id === "obbligatorieta" ? "required" : plan.template?.id === "campo" ? "new" : undefined;
  for (const t of plan.blast ?? []) add({ kind: t.dto ? "dto" : t.endpoint ? "endpoint" : t.file?.endsWith(".java") ? "java" : "front", name: t.dto ?? t.endpoint ?? t.symbol, ...t });
  const dtos = new Set([...text.matchAll(/\b[A-Z]\w+\b/g)].map((m) => m[0]).filter((n) => /(Dto|DTO|Request|Response|VO|Resource)$/.test(n) && cx.types.has(n)));
  if (p.entity) for (const n of cx.types.keys()) if (/(Dto|DTO|Request|Response)$/.test(n) && same(n) === String(p.entity).toLowerCase()) dtos.add(n);
  const files = {}; // repo → files the plan touches: those really changed for a step already done, else those it may change
  for (const t of plan.todos ?? []) {
    const r = cx.by.get(t.repo); if (!r) continue;
    const done = todoState(state ?? { todos: {} }, t.id); let list = done.status === "done" && done.files?.length ? done.files.filter((f) => r.files[f]) : null;
    if (!list) for (const g of t.allowedFiles ?? []) {
      const hit = /[*?{]/.test(g) ? r.names.filter((f) => matchesAny(f, [g])) : r.files[g] ? [g] : [], code = hit.filter((f) => !isTest(f));
      if (code.length > 12) skipped.push(`${t.repo}: «${g}» comprende ${code.length} file: finito il passo guardo quelli cambiati davvero`);
      else (list ??= []).push(...code);
    }
    (files[t.repo] ??= []).push(...(list ?? []).filter((f) => !isTest(f)));
  }
  for (const [repo, list] of Object.entries(files)) for (const f of new Set(list)) { const e = cx.by.get(repo).e(f); for (const t of e.t ?? []) if (/(Dto|DTO|Request|Response)$/.test(t.n)) dtos.add(t.n); }
  for (const n of dtos) if (!plan.known?.includes(n)) add({ kind: "dto", name: n, field, change }); // known: a PR already says which fields of it change
  for (const m of text.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[^\s,;"'`)]+)/g)) if (!out.some((t) => t.kind === "dto" && endsOf(cx, new Set([t.name])).some((x) => x.m === m[1] && samePath(x.s, segments(m[2])) === "sure"))) add({ kind: "endpoint", name: `${m[1]} ${m[2]}`, field, change });
  for (const [repo, list] of Object.entries(files)) for (const f of new Set(list)) {
    const r = cx.by.get(repo), e = r.e(f);
    if (e.d) { const names = [...new Set(Object.values(e.ex ?? {}))].filter((n) => (e.d.find((d) => d[0] === n)?.[2] ?? "f") !== "t" || UI.test(f) === false); for (const n of names.filter((x) => (e.d.find((d) => d[0] === x)?.[2] !== "t") || ![...dtos].some((d) => same(d) === same(x))).slice(0, 6)) add({ kind: "front", repo, file: f, name: n }); }
    else if (e.t) for (const t of e.t.slice(0, 2)) if (!dtos.has(t.n) && !(e.e?.length) && !(t.k === "i" && /Repository$/.test(t.n))) add({ kind: "java", repo, file: f, name: t.n });
  }
  return { targets: out, skipped };
}
export const statusOf = (r, f) => (r.inPlan && (r.exact.has(f) || matchesAny(f, r.wild)) ? "in" : "out");
function summary(points) { const n = (s) => points.filter((p) => p.status === s).length; return { in: n("in"), out: n("out"), check: n("check") }; }
const label = (f, n) => (n === "default" || !n ? path.posix.basename(f).replace(/\.\w+$/, "") : n);

// A component, a hook, a function or a type: who uses it.
function front(cx, t) {
  const r = cx.by.get(t.repo); if (!r?.files[t.file]) return null;
  const e = r.e(t.file), n = t.name && (e.d ?? []).some((d) => d[0] === t.name) ? t.name : e.ex?.[t.name] ?? e.ex?.default ?? e.d?.[0]?.[0]; if (!n) return null;
  const node = { r, f: t.file, n }, by = new Map(), tests = new Set();
  for (const u of cx.trace.uses(node)) {
    if (isTest(u.f)) { tests.add(u.f); continue; }
    if (u.f === t.file) { if (!u.d || u.d[0] === n) continue; }
    const k = `${u.f}|${u.d?.[0] ?? ""}`, p = by.get(k); if (p) { p.n++; continue; }
    by.set(k, { repo: r.name, file: u.f, line: u.l, n: 1, name: label(u.f, u.d?.[0]), use: "usa", status: u.f === t.file ? "in" : statusOf(r, u.f), u });
  }
  const all = [...by.values()], points = all.slice(0, LIMIT.points), pages = new Map();
  for (const p of points) {
    const s = cx.trace.step(node, p.u), c = s.page !== undefined ? { pages: [{ repo: r.name, file: t.file, name: title(label(t.file, n)), route: s.page || undefined, via: [label(t.file, n)] }], tests: [] } : s.next ? cx.trace.climb([{ ...s.next, up: node }]) : { pages: [], tests: [] };
    if (s.page !== undefined) p.use = "la apre";
    p.pages = c.pages.slice(0, 6).map((x) => x.name + (x.route ? ` (${x.route})` : "")); for (const x of c.pages) if (!pages.has(`${x.repo}|${x.file}`)) pages.set(`${x.repo}|${x.file}`, x);
    p.text = r.textAt(p.file, p.line); delete p.u;
  }
  const real = all.filter((p) => p.use !== "la apre"), d = (e.d ?? []).find((x) => x[0] === n), kind = d?.[2] === "t" ? "tipo" : /^use[A-Z]/.test(n) ? "hook" : isComponent(t.file, n) ? "componente" : "funzione";
  // One user only: whoever changes it is looking at that use. More than one: the others are the reason to look.
  const alone = real.length === 1 && real[0].status === "out"; if (alone) real[0].status = "same";
  return { kind, name: label(t.file, n), alone: alone || undefined, repo: r.name, file: t.file, points, more: all.length - points.length, sum: { ...summary(real), same: alone ? 1 : 0 }, pages: [...pages.values()].slice(0, LIMIT.pages), morePages: Math.max(0, pages.size - LIMIT.pages), tests: tests.size };
}

// A Java class that is not a contract: which classes name it.
function java(cx, t) {
  const by = [], r0 = cx.by.get(t.repo), pkg = r0?.files[t.file] ? r0.e(t.file).p : null; let tests = 0;
  // An enum with one value more: only who names its values, or calls its methods, may have to change
  const own = r0?.files[t.file] ? r0.src(t.file).code : "", en = own.match(new RegExp(`\\benum\\s+${word(t.name)}\\b[^{]*\\{([^;}]*)([\\s\\S]*)`)), names = en ? [...en[1].replace(/\([^()]*\)/g, "").matchAll(/(?:^|,)\s*(?:@\w+\s*)*([A-Za-z_]\w*)/g)].map((x) => x[1]) : [], calls = en ? [...en[2].matchAll(/\b([a-z]\w*)\s*\([^()]*\)\s*(?:throws[^{]*)?\{/g)].map((x) => x[1]).filter((x) => !/^(if|for|while|switch|catch)$/.test(x)) : [];
  const picks = names.length ? new RegExp(`\\b(${names.map(word).join("|")})\\b${calls.length ? `|\\.(${calls.map(word).join("|")})\\s*\\(` : ""}`) : null;
  for (const r of cx.repos) for (const f of r.names) {
    const e = r.e(f); if (!e.ids || (r === r0 && f === t.file) || !` ${e.ids} `.includes(` ${t.name} `)) continue;
    if (isTest(f)) { tests++; continue; }
    const s = r.src(f), m = s.code.match(new RegExp(`(?<![\\w.@])${word(t.name)}\\b`)); if (!m) continue;
    if (e.p !== pkg && !new RegExp(`import\\s+(static\\s+)?[\\w.]*(\\b${word(t.name)}\\b|\\*)`).test(s.code) && !s.code.includes(`.${t.name}`)) continue; // another class with the same name
    const pos = [...s.code.matchAll(new RegExp(`(?<![\\w.@])${word(t.name)}\\b`, "g"))].map((x) => x.index).find((i) => !/import[^;]*$/.test(s.code.slice(Math.max(0, i - 200), i))) ?? m.index, l = s.line(pos);
    const st = statusOf(r, f), idle = picks && !picks.test(s.code); by.push({ repo: r.name, file: f, line: l, n: 1, name: path.posix.basename(f, ".java"), use: idle ? "ha un campo di questo tipo, non guarda i valori" : "usa", status: idle && st === "out" ? "same" : st, text: r.textAt(f, l) });
  }
  return { kind: "classe", name: t.name, repo: t.repo, file: t.file, points: by.slice(0, LIMIT.points), more: Math.max(0, by.length - LIMIT.points), sum: { ...summary(by), same: by.filter((p) => p.status === "same").length }, pages: [], tests };
}

// Types that carry the DTO inside: Page<CustomerDto>, OrderDto with a CustomerDto in it…
export function carriers(cx, name) {
  const set = new Set([name]);
  for (let n = 0; n < 3 && set.size < 60; n++) {
    const before = set.size, rx = new RegExp(`(?<!\\w)(${[...set].map(word).join("|")})(?!\\w)`);
    for (const [k, l] of cx.types) if (!set.has(k) && set.size < 60 && l.some(({ t }) => t.f?.some(([, type]) => rx.test(type)) && (/(Dto|DTO|Request|Response|VO|Resource|Result|Page|List|Event|Payload)$/.test(k) || t.k === "r"))) set.add(k);
    for (const [k, l] of cx.schemas) if (!set.has(k) && l.some((x) => x.l.some((y) => set.has(y)))) set.add(k);
    if (set.size === before) break;
  }
  return set;
}
export const endsOf = (cx, set) => cx.ends.map((x) => ({ ...x, in: x.i.some((t) => set.has(t)), out: x.o.some((t) => set.has(t)) })).filter((x) => x.in || x.out);

// A DTO or an endpoint: which calls, components and pages of every frontend, and which other services.
function contract(cx, t) {
  let ends, set = new Set();
  if (t.kind === "endpoint") { const [m, u] = t.name.includes(" ") ? t.name.split(/\s+/) : ["", t.name], s = segments(u); ends = cx.ends.filter((x) => (!m || !x.m || x.m === m) && samePath(x.s, s) === "sure").map((x) => ({ ...x, in: x.m !== "GET", out: x.m === "GET" })); if (!ends.length) ends = [{ m, u, s, fn: "", in: m !== "GET", out: m === "GET", planned: true }]; }
  else { set = carriers(cx, t.name); ends = endsOf(cx, set); }
  const own = ends.filter((x) => !x.feign), home = cx.types.get(t.name)?.[0], starts = [], services = [], doubts = new Set();
  const paths = [...new Map(own.map((x) => [`${x.m} ${x.u}`, x])).values()];
  // Other services: Feign clients and addresses written in Java
  for (const x of cx.ends.filter((y) => y.feign)) if (paths.some((e) => (!e.m || !x.m || e.m === x.m) && samePath(e.s, x.s) === "sure") || (set.size && (x.i.some((y) => set.has(y)) || x.o.some((y) => set.has(y))))) services.push({ r: x.r, f: x.f, l: x.l, name: `${x.c}.${x.fn}`, use: "chiama da un altro servizio" });
  for (const r of cx.repos) for (const f of r.names) { const e = r.e(f); if (!f.endsWith(".java") || !e.u || isTest(f)) continue; for (const [u, l] of e.u) if (paths.some((x) => !(x.r === r && x.f === f) && samePath(x.s, segments(u)) === "sure" && segments(u).length > 1)) services.push({ r, f, l, name: path.posix.basename(f, ".java"), use: "chiama da un altro servizio" }); }
  // Calls of the frontends
  const calls = [];
  for (const r of cx.repos) for (const f of r.names) {
    const e = r.e(f); if (isTest(f) || !e.d) continue;
    for (const [raw, l, how] of e.u ?? []) {
      if (how === "R" || how === "N" || (!how && !serverText(r, f, e, l))) continue;
      const s = segments(expand(r, f, raw, l)); if (!s.length) continue;
      const match = (s, how) => { let hit = null, best = null; for (const x of paths) { if (how && how !== "?" && x.m && how !== x.m) continue; const k = samePath(x.s, s); if (k && (!hit || k === "sure" && hit !== "sure")) { hit = k; best = x; } } return [hit, best]; };
      const base = !how && (e.c ?? []).find((x) => x[2] === l && x[1] === raw);
      if (base && !(base[0][0] === "." && cx.trace.endpointAt(r, f, l, r.declAt(f, l) ?? ["", 1]))) { fromConst(r, f, e, l, base[0], s, match); continue; }
      const [hit, best] = match(s, how);
      if (!hit || (!how && s.filter((y) => y !== "{}").length < 1)) continue;
      calls.push({ r, f, l, sure: hit === "sure" && (!!how && how !== "?" || t.kind === "dto"), x: best, sends: best.in, reads: best.out });
    }
    for (const x of paths) if (x.fn && x.fn.length > 5 && ` ${e.mc ?? ""} `.includes(` ${x.fn} `) && (x.s0 ??= own.some((y) => y.f.match(/ya?ml$/) && y.fn === x.fn))) { const s = r.src(f); for (const m of s.code.matchAll(new RegExp(`\\.\\s*${word(x.fn)}\\s*\\(`, "g"))) calls.push({ r, f, l: s.line(m.index), sure: true, x, sends: x.in, reads: x.out }); } // generated client: the name of the operation
  }
  // const URL = "/customers", or { customers: "/customers" }: what counts are the calls made with it. Those written `${URL}/x` are already in the list.
  function fromConst(r, f, e, l, name, s, match) {
    const key = name[0] === ".", d = r.declAt(f, l), known = (g, at) => (r.e(g).u ?? []).some((x) => x[1] === at && x[0].includes(key ? `${name}}` : `\${${name}`)), CALL = "\\.\\s*(get|post|put|patch|delete)\\s*(?:<[^;(){}]*>)?\\s*\\(";
    const at = (g, pos, len) => {
      const src = r.src(g), n = src.line(pos); if (g === f && n === l || known(g, n)) return;
      const pre = src.code.slice(Math.max(0, pos - 200), pos); let verb = pre.match(new RegExp(`${CALL}[^;]*$`, "i"))?.[1];
      const held = !verb && [...pre.matchAll(/\b(?:const|let)\s+([\w$]+)\s*(?::[^=;]*)?=(?![=>])(?=[^;]*$)/g)].at(-1)?.[1]; // const url = address(URL, id); then axios.get(url)
      if (held) verb = src.code.slice(pos, pos + 700).match(new RegExp(`${CALL}\\s*${word(held)}\\b`, "i"))?.[1];
      if (!verb && t.kind !== "dto" && g === f) return;
      const alone = held ? /=\s*$/.test(pre) : new RegExp(`${CALL}\\s*$`, "i").test(pre), more = !alone || /^\s*\+/.test(src.code.slice(pos + len, pos + len + 9)); // address(URL, id) may add to it
      const [a, b] = match(s, verb?.toUpperCase()), [c, x] = more ? match([...s, "{}"], verb?.toUpperCase()) : [], sure = (h) => h === "sure" && (!!verb || t.kind === "dto");
      if (a) calls.push({ r, f: g, l: n, sure: sure(a), x: b, sends: b.in, reads: b.out });
      if (c && x !== b && (!a || t.kind === "dto")) calls.push({ r, f: g, l: n, sure: sure(c), x, sends: x.in, reads: x.out });
    };
    if (!key) { for (const y of r.src(f).code.matchAll(new RegExp(`(?<![\\w$.])${word(name)}(?![\\w$])`, "g"))) at(f, y.index, name.length); if (!Object.values(e.ex ?? {}).includes(name)) return; }
    if (!d) return;
    const seen = new Set();
    for (const u of cx.trace.uses({ r, f, n: key ? d[0] : name, ...(key ? { m: name.slice(1) } : {}) })) {
      if (isTest(u.f) || (!key && u.f === f) || seen.has(`${u.f}|${u.l}`)) continue; seen.add(`${u.f}|${u.l}`);
      const src = r.src(u.f), rx = new RegExp(key ? `\\.\\s*${word(name.slice(1))}\\b` : `(?<![\\w$.])\\w*${word(name)}\\b`, "g");
      for (const y of src.code.matchAll(rx)) if (src.line(y.index) === u.l) { at(u.f, y.index, y[0].length); break; }
    }
  }
  for (const c of calls) { const n = cx.trace.nodeAt(c.r, c.f, c.l); if (n) starts.push({ ...n, c }); else doubts.add(`${c.r.name}|${c.f}`); }
  // From the calls up: the first component met is where the data is used
  const spots = new Map(), files = new Map(), pages = new Map(); let tests = new Set(), size = 0;
  const spot = (x, extra) => { const k = `${x.r.name}|${x.f}|${x.n}`; if (!spots.has(k)) spots.set(k, { x, ...extra }); else { const s = spots.get(k); s.sends ||= extra.sends; s.reads ||= extra.reads; s.sure ||= extra.sure; } };
  for (const s of starts) {
    if (cx.over()) { cx.trace.cut = true; break; }
    let any = false; const first = new Set();
    const c = cx.trace.climb([s], (x) => { files.set(`${x.r.name}|${x.f}`, x); let y = x.up, inside = false; for (; y; y = y.up) if (first.has(keyOf(y))) { inside = true; break; } if (!inside && isComponent(x.f, x.n)) { first.add(keyOf(x)); any = true; spot(x, { sends: s.c.sends, reads: s.c.reads, sure: s.c.sure }); } });
    size += c.size; for (const p of c.pages) if (!pages.has(`${p.repo}|${p.file}`)) pages.set(`${p.repo}|${p.file}`, p);
    for (const y of c.tests) tests.add(y);
    if (!any) spot(s, { sends: s.c.sends, reads: s.c.reads, sure: s.c.sure, plain: true });
  }
  // Who names the type, also when it comes from generated code
  const typed = [];
  if (t.kind === "dto") for (const n of set) for (const { r, f, d } of (same(n) === same(t.name) || set.size < 12 ? cx.ts.get(same(n)) : null) ?? []) {
    files.set(`${r.name}|${f}`, { r, f, n: d[0] }); typed.push({ r, f, l: d[1] });
    for (const u of cx.trace.uses({ r, f, n: d[0] })) if (!isTest(u.f)) { files.set(`${r.name}|${u.f}`, { r, f: u.f, n: u.d?.[0] ?? "" }); if (u.d && isComponent(u.f, u.d[0])) spot({ r, f: u.f, n: u.d[0] }, { reads: true, sure: true, type: true, l: u.l }); }
  }
  if (t.kind === "dto") for (const r of cx.repos) { r.graph(); for (const n of set) for (const [f, , local] of [...(r.loose.get(n) ?? []), ...(r.loose.get(n.replace(/(Dto|DTO)$/, "")) ?? [])]) { if (isTest(f)) continue; files.set(`${r.name}|${f}`, { r, f, n: "" }); const s = r.src(f), m = [...s.code.matchAll(new RegExp(`(?<![\\w$.])${word(local)}\\b`, "g"))].find((x) => !s.imports.some(([a, b]) => x.index >= a && x.index < b)); if (m) { const l = s.line(m.index), d = r.declAt(f, l); if (d && isComponent(f, d[0])) spot({ r, f, n: d[0] }, { reads: true, sure: true, type: true, l }); } } }

  let points = [], known = false;
  if (t.field) {
    // The field itself, only in the files the data reaches; then one step down, where a component receives the data
    const hit = (r, f) => fieldUses(r, f, t.field), done = new Set();
    const add = (r, f, status) => { const k = `${r.name}|${f}`; if (done.has(k)) return; done.add(k); const u = hit(r, f); if (!u.length) return; known = true; const d = r.declAt(f, u[0].l); points.push({ repo: r.name, file: f, line: u[0].l, n: u.length, name: label(f, d?.[0]), use: [...new Set(u.map((x) => x.use))].join(", "), status: status ?? (statusOf(r, f) === "in" ? "in" : u.every((x) => x.use === "la dichiara") ? "check" : "out"), text: r.textAt(f, u[0].l), node: d ? { r, f, n: d[0] } : null }); };
    for (const { r, f } of files.values()) add(r, f);
    const dirs = new Set([...files.values()].map(({ r, f }) => `${r.name}|${path.posix.dirname(f)}`)); let near = 0;
    if (dirs.size < 60) for (const r of cx.repos) for (const f of r.names) if (r.e(f).d && !isTest(f) && !files.has(`${r.name}|${f}`) && dirs.has(`${r.name}|${path.posix.dirname(f)}`) && near++ < 400) add(r, f, statusOf(r, f) === "in" ? "in" : "check"); // the neighbours of the files the data reaches
    for (const { x } of [...spots.values()].slice(0, 150)) for (const kid of children(x.r, x.f)) if (!files.has(`${x.r.name}|${kid}`)) add(x.r, kid, statusOf(x.r, kid) === "in" ? "in" : "check");
    for (const p of points) { if (p.node && !cx.over()) { const c = cx.trace.climb([p.node]); p.pages = c.pages.slice(0, 6).map((x) => x.name + (x.route ? ` (${x.route})` : "")); for (const x of c.pages) if (!pages.has(`${x.repo}|${x.file}`)) pages.set(`${x.repo}|${x.file}`, x); } delete p.node; }
  }
  if (!known) for (const s of spots.values()) {
    const { x } = s, l = s.l ?? cx.trace.uses(x.up ?? x).find((u) => u.f === x.f && u.d?.[0] === x.n)?.l ?? s.x.c?.l ?? (x.r.e(x.f).d ?? []).find((d) => d[0] === x.n)?.[1] ?? 1, c = cx.over() ? { pages: [] } : cx.trace.climb([x]);
    if (s.plain && !cx.trace.uses(x).some((u) => !isTest(u.f))) { points.push({ repo: x.r.name, file: x.f, line: l, n: 1, name: label(x.f, x.n), use: "la prepara, ma nessuno la usa", status: "same", text: x.r.textAt(x.f, l) }); continue; }
    points.push({ repo: x.r.name, file: x.f, line: l, n: 1, name: label(x.f, x.n), via: chain(x), use: s.sends && s.reads ? "legge e manda i dati" : s.sends ? "manda i dati" : "legge i dati", sends: !!s.sends || undefined, status: statusOf(x.r, x.f) === "in" ? "in" : s.sure ? "out" : "check", text: x.r.textAt(x.f, l), pages: c.pages.slice(0, 6).map((y) => y.name + (y.route ? ` (${y.route})` : "")) });
    for (const y of c.pages) if (!pages.has(`${y.repo}|${y.file}`)) pages.set(`${y.repo}|${y.file}`, y);
  }
  for (const s of services) points.push({ repo: s.r.name, file: s.f, line: s.l, n: 1, name: s.name, use: s.use, status: statusOf(s.r, s.f), text: s.r.textAt(s.f, s.l), service: true });
  // A new, optional field changes nothing for who does not use it; a field that becomes mandatory concerns who sends the data.
  const news = !known && t.field && t.change !== "required";
  if (news) for (const p of points) if (p.status === "out") p.status = "same";
  if (!known && t.field && t.change === "required") for (const p of points) if (p.status === "out" && !p.sends) p.status = "same";
  if (t.kind === "dto") points.push(...assembled(cx, t, own.some((x) => x.in)));
  points.sort((a, b) => RANK[a.status] - RANK[b.status] || a.file.localeCompare(b.file));
  return { kind: t.kind === "endpoint" ? "chiamata" : "contratto", name: t.name, field: t.field, isNew: !!news || undefined, change: t.change, repo: home?.r.name, file: home?.f, endpoints: paths.slice(0, 30).map((x) => ({ m: x.m, u: x.u, repo: x.r?.name, file: x.f, line: x.l, calls: calls.filter((c) => c.x === x).length })), points: points.slice(0, LIMIT.points), more: Math.max(0, points.length - LIMIT.points), sum: { ...summary(points), same: points.filter((p) => p.status === "same").length }, pages: [...pages.values()].slice(0, LIMIT.pages), morePages: Math.max(0, pages.size - LIMIT.pages), tests: tests.size, unknown: !paths.length || undefined };
}
export const usesOf = contract; // for places.mjs
const RANK = { out: 0, check: 1, in: 2, same: 3 };
export const assemblersOf = (cx) => (cx.asm ??= new Assemblers(cx, fieldReader(cx)));
// The Java side of a DTO: who fills it and who takes its values out. A new field that an assembler does not fill leaves empty.
function assembled(cx, t, comes) { // comes: some endpoint receives it
  const asm = assemblersOf(cx), F = t.field, fresh = t.change === "new" || t.change === "required", out = [];
  const put = (x, use, status) => out.push({ repo: x.r.name, file: x.f, line: x.l, n: 1, name: x.name, use, status, text: x.r.textAt(x.f, x.l), java: true });
  const inPlan = (name) => (cx.types.get(name) ?? []).some((y) => statusOf(y.r, y.f) === "in");
  const homes = (cx.types.get(t.name) ?? []).filter((y) => !isTest(y.f)), mine = homes.filter((y) => statusOf(y.r, y.f) === "in"), from = mine.length ? mine : homes.slice(0, 1);
  for (const x of from.flatMap((y) => asm.of(t.name, y))) {
    const st = statusOf(x.r, x.f), doubt = st === "in" ? "in" : "check", fill = x.kind === "fill", byName = x.how === "MapStruct" || x.how === "copia per nome";
    if (!F) { put(x, fill ? "lo costruisce" : "ne legge i valori", doubt); continue; }
    const has = x.has(F);
    if (has === null) { if (fill || x.how !== "one") put(x, fill ? `lo costruisce: non riesco a vedere se riempie ${F}` : `lo riceve: non riesco a vedere se legge ${F}`, fresh ? doubt : st === "in" ? "in" : "check"); }
    else if (has) put(x, byName ? `copia ${F} da solo, per nome` : fill ? `riempie ${F}` : `legge ${F}`, fresh ? (st === "in" ? "in" : "same") : st);
    else if (byName && fill && x.from.split(", ").some(inPlan) && fresh) put(x, `copia per nome: riempie ${F} appena ce l'ha anche ${x.from}`, "same");
    else if (!fill) { if (x.how !== "one") put(x, comes ? `lo riceve ma non legge ${F}: il valore si perde` : `ne legge i valori, ma non ${F}`, !fresh ? "same" : comes ? st : doubt); }
    else put(x, x.how === "costruttore con tutti i campi" ? `usa il costruttore con tutti i campi: con ${F} in più non compila` : byName ? `copia per nome da ${x.from || "un altro oggetto"}, che non ha ${F}: resta vuoto` : `lo costruisce senza ${F}: resta vuoto`, fresh ? st : "same");
  }
  if (!F || t.change !== "required") for (const x of from.flatMap((y) => asm.queries(t.name, y))) put(x, "una query lo costruisce mettendo i valori in ordine: se cambia il costruttore si rompe, e il compilatore non lo dice", statusOf(x.r, x.f) === "in" ? "in" : "check");
  // Where it matters: who uses the assembler
  for (const p of out.filter((y) => y.status === "out" || y.status === "check").slice(0, 12)) {
    const cls = p.name.split(".")[0], by = [];
    for (const r of cx.repos) for (const f of r.names) if (by.length < 4 && f !== p.file && f.endsWith(".java") && !isTest(f) && ` ${r.e(f).ids ?? ""} `.includes(` ${cls} `)) by.push(path.posix.basename(f, ".java"));
    if (by.length) p.by = by;
  }
  return out;
}

// An address that is not an argument of a call: is it for the server, or a page of the app?
export function serverText(r, f, e, l) {
  const d = r.declAt(f, l), where = `${d?.[0] ?? ""} ${path.posix.basename(f)}`;
  if (/route|path(?!s?api)|link|navigat|menu|breadcrumb|href|sidebar|tab/i.test(where) && !/api|endpoint/i.test(where)) return false;
  return (e.im ?? []).some((i) => /^(axios|ky|got|superagent|@reduxjs\/toolkit\/query)|http|client|request/i.test(i[0])) || (e.u ?? []).some((x) => /^(GET|POST|PUT|PATCH|DELETE|\?)$/.test(x[2])) || /api|url|endpoint|service|client/i.test(where);
}
// `${API.customers}/${id}` with the constants of the file, or of the files it imports
export function expand(r, f, raw, l, depth = 0) {
  if (depth > 4 || !raw.includes("${")) return raw;
  return raw.replace(/\$\{\s*([\w$]+)((?:\s*\.\s*[\w$]+)*)\s*\}/g, (all, a, rest) => {
    const key = rest ? `.${rest.split(".").at(-1).trim()}` : a, pick = (file, near) => { const c = (r.e(file).c ?? []).filter((x) => x[0] === key); return (near ? c.filter((x) => x[2] <= l).at(-1) : null) ?? c.at(-1); };
    const own = pick(f, true); if (own && own[1] !== raw) return expand(r, f, own[1], own[2], depth + 1);
    for (const i of r.e(f).im ?? []) { const m = i[1].find((x) => x[1] === a); if (!m) continue; const to = r.resolve(f, i[0]); if (!to) return all; const k = rest ? key : m[0]; const c = (r.e(to).c ?? []).find((x) => x[0] === k); return c ? expand(r, to, c[1], c[2], depth + 1) : all; }
    return all;
  });
}
// Components of the repo a file puts in its JSX.
function children(r, f) {
  const out = new Set(), s = r.src(f);
  for (const i of r.e(f).im ?? []) for (const [, l] of i[1]) if (l && /^[A-Z]/.test(l) && s.code.includes(`<${l}`)) { let to = r.resolve(f, i[0]); for (let n = 0; to && n < 4 && !UI.test(to); n++) { const re = r.e(to).re?.find((x) => x[1] === "*" || x[1].some?.((y) => y[1] === l)); to = re ? r.resolve(to, re[0]) : null; } if (to && UI.test(to) && !isTest(to)) out.add(to); }
  return out;
}
function fieldUses(r, f, field) {
  const s = r.src(f), out = [], w = word(field), seen = new Set(), add = (i, use) => { const l = s.line(i), k = l + use; if (!seen.has(k)) { seen.add(k); out.push({ l, use }); } };
  if (!s.text.includes(field)) return out;
  for (const m of s.code.matchAll(new RegExp(`\\.\\s*${w}\\b(\\s*=(?!=))?`, "g"))) add(m.index, m[1] ? "lo scrive" : "lo legge");
  for (const m of s.code.matchAll(new RegExp(`(?<![\\w$.])${w}\\b(\\s*\\?)?(\\s*:)?`, "g"))) {
    const d = r.declAt(f, s.line(m.index));
    if (d?.[2] === "t") { if (m[2]) add(m.index, "la dichiara"); }
    else if (m[2] && !m[1]) add(m.index, /\bz\s*\.|yup|Yup|object\(/.test(s.code.slice(m.index, m.index + 60)) ? "lo valida" : "lo scrive");
    else if (/[{,]\s*$/.test(s.code.slice(Math.max(0, m.index - 30), m.index)) && /^\s*[,}=]/.test(s.code.slice(m.index + m[0].length, m.index + m[0].length + 10))) add(m.index, "lo legge");
  }
  for (const x of s.strings) if (x.v === field || x.v.endsWith(`.${field}`)) add(x.a, /\b(name|register|control|field|Controller)\b[^;]{0,40}$/.test(s.code.slice(Math.max(0, x.a - 60), x.a)) ? "è nel form" : "lo nomina");
  return out.sort((a, b) => a.l - b.l);
}

export const pointKey = (t, p) => `${t.name}${t.field ? `.${t.field}` : ""}|${p.repo}/${p.file}|${p.name}`;

// ---------- saved results
export const blastFile = (root, id) => path.join(planDir(root, id), "blast.json");
export const loadBlast = (root, id) => readJson(blastFile(root, id), null);
// What the result depends on: the plan's scope, what is done, and the state of every repo it reads.
export async function blastKey(root, plan, state) {
  const done = (plan.todos ?? []).map((t) => todoState(state, t.id)).map((t) => (t.status === "done" ? t.commit ?? "" : "")), heads = [];
  for (const rel of new Set([...Object.values(findRepos(root)), ...Object.values(plan.repos ?? {})])) { const dir = path.resolve(root, rel); heads.push(rel, (await git(dir, ["rev-parse", "HEAD"])).out); }
  return hash({ v: 1, repos: plan.repos, todos: (plan.todos ?? []).map((t) => [t.repo, t.allowedFiles]), contracts: (plan.contracts ?? []).map((c) => c.body), params: plan.template?.params, blast: plan.blast, done, heads });
}
export async function blastPlan(root, id, { timeoutMs, onProgress } = {}) {
  const plan = loadPlan(root, id), state = loadState(root, id), key = await blastKey(root, plan, state);
  const res = { key, ...(await analyse({ root, plan, state, timeoutMs, onProgress })) };
  writeJson(blastFile(root, id), res);
  return res;
}

// Short text for an agent: what the plan leaves out first.
export function formatBlast(res, { max = 24 } = {}) {
  const L = [];
  for (const t of res.targets) {
    const what = `${t.name}${t.field ? `.${t.field}` : ""} (${t.kind})`, n = t.sum, used = t.points.length + t.more;
    if (t.alone) { L.push(`${what}: usato solo da ${t.points.find((p) => p.status === "same").name}`); continue; }
    if (!used) { L.push(`${what}: ${t.unknown ? "nessun endpoint trovato che lo usa" : res.partial ? "nessun uso trovato finora" : "nessun uso trovato"}`); continue; }
    L.push(`${what}: ${used} usi · ${n.out} NON nel piano, ${n.check} da controllare, ${n.in} nel piano${n.same ? `, ${n.same} che non cambiano` : ""}${t.pages.length ? ` · pagine: ${t.pages.slice(0, 5).map((p) => p.name).join(", ")}${t.pages.length > 5 ? "…" : ""}` : ""}`);
    for (const p of t.points.filter((x) => ["out", "check"].includes(x.status)).slice(0, 6)) L.push(`  ${p.status === "out" ? "✗ non nel piano" : "? da controllare"} ${p.repo}/${p.file}:${p.line} ${p.name} · ${p.use}${p.by ? ` (usato da ${p.by.join(", ")})` : ""}`);
  }
  const tail = [...(res.partial ? ["ANALISI INCOMPLETA: non concludere che il resto non è toccato."] : []), ...res.notes.slice(0, 4).map((x) => `nota: ${x}`)];
  return [...(L.length ? L.slice(0, max) : ["Niente da cercare: il piano non indica ancora file, contratti o componenti esistenti."]), ...(L.length > max ? [`… altre ${L.length - max} righe nella pagina`] : []), ...tail].join("\n");
}
