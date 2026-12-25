// What each file of the repos talks about (its words) and which business rules it states (facts.mjs), read once and again only
// when the file changes: .plans/cache/reading-<repo>.json. From here come two answers, worked out aside (aside.mjs):
//   the files a request is probably about, and the rules of the domain that touch it.
import fs from "node:fs";
import path from "node:path";
import { camelWords, factsJava, factsLint, factsSql, factsTs, isLintFile } from "./facts.mjs";
import { git } from "./git.mjs";
import { plansDir } from "./store.mjs";
import { clip, hash, matchesAny, writeCache } from "./util.mjs";
import { also, stem, tokens, words } from "./words.mjs";

const VERSION = 1, MAX_BYTES = 600_000, TOP = 120;
const CODE = /\.(java|kt|[cm]?tsx?|jsx?|sql|pks|pkb|prc|vue)$/i, CHANGELOG = /(changelog|liquibase|migrations?)[^\0]*\.(xml|ya?ml)$/i, LABELS = /(^|\/)(locales?|i18n|translations?|lang|messages?)[^/]*\/.*\.(json|properties)$|(^|\/)(messages?|[\w-]*messages|validationmessages|errors?)[\w-]*\.properties$/i;
const NOISE = /(^|\/)(node_modules|dist|build|target|out|vendor|coverage|\.next|storybook-static|generated|generated-sources)\/|\.min\.js$|\.bundle\.js$|(^|\/)(static|webapp|public|assets|resources|libs?|plugins?|third-?party|docs?)\/([^\0]*\/)?[^/]*\.js$/i;
const kindOf = (f) => (NOISE.test(f) && !isLintFile(f) ? null : isLintFile(f) ? "lint" : LABELS.test(f) ? "labels" : CHANGELOG.test(f) || /\.(sql|pks|pkb|prc)$/i.test(f) ? "sql" : /\.(java|kt)$/.test(f) ? "java" : CODE.test(f) ? "ts" : null);
const bare = (f) => path.basename(f).replace(/\.\w+$/, "");

export function readFile(text, f, kind = kindOf(f)) {
  if (kind === "labels") { const out = []; if (f.endsWith(".json")) { const go = (x, k) => { for (const [a, v] of Object.entries(x)) if (typeof v === "string") out.push([k ? `${k}.${a}` : a, clip(v, 200)]); else if (v && typeof v === "object" && !Array.isArray(v)) go(v, k ? `${k}.${a}` : a); }; try { go(JSON.parse(text), ""); } catch { /* not labels */ } } else for (const m of text.matchAll(/^([\w.-]+)\s*[=:]\s*(.{2,300})$/gm)) out.push([m[1], clip(m[2].trim().replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/''/g, "'"), 200)]); return { b: out.slice(0, 6000) }; }
  const { facts, codes } = kind === "lint" ? factsLint(text, f) : kind === "sql" ? factsSql(text, f) : kind === "java" ? factsJava(text, f) : factsTs(text, f); if (kind === "lint") return { r: facts };
  const n = new Map(); for (const w of tokens(text.slice(0, 250_000).replace(/^\s*\/\*[\s\S]*?\*\//, " ").replace(/^\s*(import|package)\b.*$/gm, " ")).slice(0, 8000)) n.set(w, (n.get(w) ?? 0) + 1);
  const keys = kind === "ts" ? [...new Set([...text.matchAll(/["'`]([A-Za-z][\w-]*(?:\.[\w-]+){1,6})["'`]/g)].map((m) => m[1]))].slice(0, 80) : [];
  return { w: [...n].sort((a, b) => b[1] - a[1]).slice(0, TOP).map(([w, x]) => (x > 1 ? `${w}:${Math.min(x, 9)}` : w)).join(" "), ...(facts.length && { r: facts }), ...(Object.keys(codes).length && { m: codes }), ...(keys.length && { i: keys }) };
}

const cacheFile = (root, dir) => path.join(plansDir(root), "cache", `reading-${hash(path.resolve(dir))}.json`);
async function update(root, dir, { deadline, onProgress, name }) {
  const ls = await git(dir, ["ls-files", "-z", "-c", "-o", "--exclude-standard"]); if (ls.code !== 0) return { files: {}, missing: 0 };
  const list = [...new Set(ls.out.split("\0"))].filter((f) => f && kindOf(f)); let old = {}; try { const j = JSON.parse(fs.readFileSync(cacheFile(root, dir), "utf8")); if (j.v === VERSION) old = j.files; } catch { /* first time */ }
  const files = {}, todo = []; let missing = 0, done = 0, saved = Date.now(), last = 0;
  for (let i = 0; i < list.length; i += 64) await Promise.all(list.slice(i, i + 64).map(async (f) => { try { const s = await fs.promises.stat(path.join(dir, f)); if (!s.isFile() || s.size > MAX_BYTES) return; const stamp = `${Math.round(s.mtimeMs)}.${s.size}`; if (old[f]?.[0] === stamp) files[f] = old[f]; else todo.push([f, stamp]); } catch { /* deleted */ } }));
  const save = () => writeCache(cacheFile(root, dir), { v: VERSION, dir, files });
  for (let i = 0; i < todo.length; i += 16) {
    if (Date.now() > deadline) { missing = todo.length - i; break; }
    await Promise.all(todo.slice(i, i + 16).map(async ([f, stamp]) => { let e = {}; try { e = readFile(await fs.promises.readFile(path.join(dir, f), "utf8"), f); } catch { /* unreadable: no words, no rules */ } files[f] = [stamp, e]; done++; }));
    if (Date.now() - last > 300) { last = Date.now(); onProgress({ repo: name, done, total: todo.length }); } if (Date.now() - saved > 10_000) { saved = Date.now(); save(); } await new Promise((r) => setImmediate(r));
  }
  if (done || Object.keys(old).length !== Object.keys(files).length) save(); return { files, missing, read: done };
}

// q: { repos: { name: folder }, text, more, entities: [names], fields: [names], files: [[repo, glob]], lexicon, glossary, want: ["files", "rules"], all: every rule about the entities, limit }
export async function readCode(root, q, { onProgress = () => {}, timeoutMs = 90_000 } = {}) {
  const deadline = Date.now() + timeoutMs, all = [], labels = new Map(), codes = new Map(); let missing = 0, read = 0; // all: [repo, file, entry]
  for (const [repo, dir] of Object.entries(q.repos)) { const r = await update(root, dir, { deadline, onProgress, name: repo }); missing += r.missing; read += r.read ?? 0; for (const [f, [, e]] of Object.entries(r.files)) { if (e.b) { const it = /(^|[/_.-])it([_-]IT)?([/_.-])/i.test(f); for (const [k, v] of e.b) if (it || !labels.has(k)) labels.set(k, v); } else all.push([repo, f, e]); for (const [k, v] of Object.entries(e.m ?? {})) codes.set(k, v); } }
  const groups = new Map(), add = (text, base) => { for (const w of words(text)) { const s = stem(w); if (s.length > 1 && !groups.has(s)) groups.set(s, { base, alts: new Map(also(s, q.lexicon)) }); } }; add(q.text ?? "", 1); add(q.more ?? "", 0.3);
  for (const [k, v] of Object.entries(q.glossary ?? {})) if (k && ` ${(q.text ?? "").toLowerCase()} `.includes(k.toLowerCase())) for (const s of tokens(k)) for (const w of tokens(v)) { const g = groups.get(s); if (g && !g.alts.has(w)) g.alts.set(w, 0.7); }
  const out = { missing, read, total: all.length }, near = groups.size ? filesFor(all, labels, groups) : []; if (q.want?.includes("files")) out.files = near.slice(0, 40).map(([i, s]) => [`${all[i][0]}:${all[i][1]}`, Math.round(s * 100) / 100]);
  if (q.want?.includes("rules")) Object.assign(out, rulesFor(all, { ...q, groups, labels, codes, near })); return out;
}

// The files that talk about the request: its words in the name, in the folders, in the code and in the labels it shows.
function filesFor(all, labels, groups) {
  const M = all.length, wanted = new Map(); for (const g of groups.values()) for (const [w, x] of g.alts) { const l = wanted.get(w) ?? []; l.push([g, x]); wanted.set(w, l); }
  const docs = all.map(([, f, e]) => { const hit = new Map(); let n = 0; const put = (w, k, x) => { if (wanted.has(w)) { const h = hit.get(w) ?? { n: 0, d: 0, b: 0 }; h[k] += x; hit.set(w, h); } }; const name = tokens(bare(f)); for (const w of name) put(w, "n", 1); for (const w of new Set(f.split("/").slice(-4, -1).flatMap(tokens))) put(w, "d", 1); if (e.w) for (const p of e.w.split(" ")) { const i = p.indexOf(":"), x = i < 0 ? 1 : Number(p.slice(i + 1)); n += x; put(i < 0 ? p : p.slice(0, i), "b", x); } for (const k of e.i ?? []) { const v = labels.get(k); if (v) for (const w of tokens(v)) put(w, "b", 2); } return { hit, n, name: name.length }; });
  const avgB = Math.max(1, docs.reduce((s, d) => s + d.n, 0) / Math.max(1, M)), avgN = Math.max(1, docs.reduce((s, d) => s + d.name, 0) / Math.max(1, M)), S = new Float64Array(M);
  for (const g of groups.values()) { const seen = new Map(); docs.forEach((d, i) => { let tf = 0; for (const [w, x] of g.alts) { const h = d.hit.get(w); if (h) tf += x * ((3 * h.n) / (0.4 + (0.6 * d.name) / avgN) + h.d + h.b / (0.4 + (0.6 * d.n) / avgB)); } if (tf) seen.set(i, tf); }); const n = seen.size; if (!n || (M > 60 && n > M * 0.4)) continue; const idf = Math.log(1 + (M - n + 0.5) / (n + 0.5)) * g.base; for (const [i, v] of seen) S[i] += (idf * v * 2.2) / (v + 1.2); } all.forEach(([, f], i) => { if (/\.(sql|pks|pkb|prc)$/i.test(f)) S[i] *= 0.7; else if (/(^|\/)src\/(test|it)\/|(Test|Tests|IT)\.java$|\.(test|spec|stories)\.[jt]sx?$/.test(f)) S[i] *= 0.75; });
  const list = [...S.keys()].filter((i) => S[i] > 0 && CODE.test(all[i][1])).sort((a, b) => S[b] - S[a]).slice(0, 80), top = S[list[0]] || 1; return list.map((i) => [i, S[i] / top]);
}

// ---------- the rules about a request
const SUFFIX = /(Service|Impl|Validator|Controller|Resource|Rest|Dto|DTO|Request|Response|Entity|Repository|Component|Bean|Bulk|BP|Action|Mapper|Factory|Helper|Utils?|Handler|Manager|Facade|Schema|Form|Page|Modal|Dialog|Domain|Platform|Write(?=Platform|Service)|Read(?=Platform|Service)|Jpa|Command|Data|Base|Abstract|Home|Mgr|Dao|Tests?|IT)(?=[A-Z]|$)/g;
export const subjectOf = (name) => { const s = String(name ?? "").replace(/^(m_|t_|tb_|tbl_)/i, "").replace(SUFFIX, ""); return s.length > 2 ? s : String(name ?? ""); };
const SIDE = (f, x) => x.s ?? (/\.([jt]sx?|vue)$/.test(f) ? "fe" : /\.(sql|xml|ya?ml|pks|pkb|prc)$/.test(f) ? "db" : "be"), WEIGHT = { msg: 1, state: 1.25, const: 1, lint: 1.1, ui: 0.85, method: 0.8, role: 0.75, test: 0.7, note: 0.55, field: 0.8 };
const FIELD = { required: () => "obbligatorio", min: (v) => `almeno ${v} caratteri`, max: (v) => `al massimo ${v} caratteri`, from: (v) => `da ${v} in su`, to: (v) => `fino a ${v}`, digits: (v) => `cifre ${v}`, pattern: () => "ha un formato fisso", unique: (v) => (v?.includes(",") ? `unico insieme a ${v.split(", ").slice(1).join(", ")}` : "unico"), check: (v) => `controllato dal database: ${v}`, email: () => "è un'email", positive: () => "maggiore di zero", positiveOrZero: () => "zero o più", past: () => "nel passato", pastOrPresent: () => "non nel futuro", future: () => "nel futuro", futureOrPresent: () => "non nel passato", optional: () => "facoltativo" };
const sentence = (s) => { const t = String(s ?? "").replace(/\s+/g, " ").replace(/^[\s:;,.)\-–]+/, "").trim(); return t ? t[0].toUpperCase() + t.slice(1) : ""; };
// A key whose text is nowhere still says something: error.msg.loan.disbursal.cannot.be.before.approval
const keyWords = (k) => { const w = camelWords(String(k ?? "").replace(/^(validation|error|errors|msg|message|messages|exception|business)\b/gi, "").replace(/^(\W*(validation|error|errors|msg|message|messages)\b)+/gi, "").replace(/\./g, " ")); return w.split(" ").length >= 3 ? w : ""; };
// What a fact says, for people
function saying(x, labels, codes) {
  const told = x.m && (labels.get(x.m) ?? codes.get(x.m)); if (x.k === "msg") return { t: sentence(told || x.t || keyWords(x.m)), named: !told && (!!x.n || !x.t) };
  if (x.k === "state") return { t: x.to.length ? `Da ${x.v} si passa solo a ${x.to.join(", ")}` : `Da ${x.v} non si passa a nessun altro stato` }; if (x.k === "const") return { t: `${sentence(x.t)}: ${x.v}` }; if (x.k === "method") return { t: told ? sentence(told) : sentence(x.t), w: x.w, named: true };
  if (x.k === "ui") { const l = told ?? x.t; return { t: l ? `«${l}» non si può premere` : "Un pulsante o un campo si blocca" }; } if (x.k === "role") return { t: `Può farlo solo chi ha: ${x.t}`, w: x.fn ? `azione ${x.fn}` : null }; return { t: sentence(told ?? x.t) };
}
function rulesFor(all, { groups, lexicon, labels, codes, near, entities = [], fields = [], files = [], all: every = false, limit = 24, skip = [] }) {
  const ents = [...new Set(entities.map(subjectOf))].map((e) => tokens(e).map((t) => also(t, lexicon).map(([w]) => w))).filter((s) => s.length), isIn = (e, set) => e.every((l) => l.some((t) => set.has(t))), flds = new Set(fields.map((f) => tokens(f).join(" ")).filter(Boolean)), close = new Map(near.slice(0, 30).map(([i, s]) => [i, s * s])), hidden = new Set(skip);
  const globs = files.map(([r, g]) => [r, g, /[*?{]/.test(g)]), looked = { facts: 0, files: new Set(), by: {} }, found = [], byField = new Map();
  const df = new Map(), texts = []; all.forEach(([, , e], i) => (e.r ?? []).forEach((x) => { const s = saying(x, labels, codes); if (!s.t && !x.w && x.k !== "field") return; const w = new Set(tokens(`${s.t} ${x.w ?? ""} ${x.f ?? ""} ${x.fn ?? ""} ${x.e ?? ""} ${bare(all[i][1])}`)); texts.push([i, x, s, w]); for (const t of w) df.set(t, (df.get(t) ?? 0) + 1); })); const N = texts.length || 1;
  // A word that no rule has is the new thing they are asking for: it counts little
  for (const g of groups.values()) { let n = 0; for (const w of g.alts.keys()) n += df.get(w) ?? 0; g.idf = n ? Math.max(Math.log(1 + (N - Math.min(n, N) + 0.5) / (Math.min(n, N) + 0.5)), 0.2 * Math.log(1 + (N + 0.5) / 0.5)) : 0.3 * Math.log(1 + (N + 0.5) / 0.5); g.none = !n; } { const top = Math.max(0, ...[...groups.values()].filter((g) => !g.none).map((g) => g.idf)); for (const g of groups.values()) if (g.none) g.idf = Math.min(g.idf, top); } const asked = [...groups.values()].filter((g) => g.base === 1), whole = asked.reduce((s, g) => s + g.idf, 0) || 1;
  for (const [i, x, s, w] of texts) {
    const [repo, file] = all[i]; looked.facts++; looked.by[x.k] = (looked.by[x.k] ?? 0) + 1; const own = globs.find(([r, g]) => r === repo && matchesAny(file, [g])), name = new Set(tokens(`${subjectOf(x.e ?? "")} ${subjectOf(bare(file))}`)), ent = ents.find((e) => isIn(e, name)), inText = !ent && ents.some((e) => isIn(e, w));
    let got = 0; for (const g of asked) { let best = 0; for (const [a, v] of g.alts) if (w.has(a) && v > best) best = v; got += g.idf * best; } const cover = asked.length ? got / whole : 0, fieldHit = flds.size && ((x.f && flds.has(tokens(x.f).join(" "))) || [...flds].some((f) => f.length > 3 && f.split(" ").every((t) => w.has(t))));
    let score = (own ? (own[2] ? 1.4 : 2.4) : 0) + (ent ? 2 / (1 + 0.12 * Math.max(0, name.size - ent.length)) : inText ? 0.7 : 0) + (fieldHit ? 2 : 0) + cover * 4 + (close.get(i) ?? 0) * 1.4; if (!score || (every && !ent && !inText && !own)) continue;
    if (!every && !(cover >= 0.3 || fieldHit || (own && !own[2]) || (ent && (own || cover >= 0.12)) || (cover >= 0.15 && (close.get(i) ?? 0) >= 0.4))) continue; looked.files.add(`${repo}/${file}`);
    score *= WEIGHT[x.k] * (x.g ? 1.15 : 1) * (s.named && !x.w ? 0.6 : 1); const spot = { repo, file, line: x.l, side: SIDE(file, x) };
    if (x.k === "field") { if (!every && !fieldHit && cover < 0.4) continue; if (/(Test|Mock)/.test(file)) continue; const key = `${tokens(subjectOf(x.e ?? bare(file))).join(" ")}|${tokens(x.f ?? "").join("")}`, g = byField.get(key) ?? { e: subjectOf(x.e ?? bare(file)), f: x.f, list: [], score: 0 }; g.list.push([x, s, spot]); g.score = Math.max(g.score, score); byField.set(key, g); continue; }
    found.push({ k: x.k, n0: x.n0, v: x.v, t: s.t, w: s.w !== undefined ? s.w : x.w ?? null, e: subjectOf(x.e ?? bare(file)), score, spot, named: s.named, id: x.id });
  }
  // The same sentence in more places is one rule
  const one = new Map(); for (const r of found) { const key = `${tokens(r.t).join(" ")}|${r.k === "msg" || r.k === "test" || r.k === "note" ? "" : r.w ?? ""}|${["method", "const"].includes(r.k) ? r.e : ""}`, had = one.get(key); if (!had) one.set(key, { ...r, where: [r.spot] }); else { had.where.push(r.spot); if (r.score > had.score) Object.assign(had, { score: r.score, w: r.w ?? had.w, e: r.e, k: r.k }); if (!had.w && r.w) had.w = r.w; } }
  // A limit used by another rule is told there: «contacts.size > MAX_CONTACTS (5)»
  for (const [key, c] of one) if (c.k === "const" && c.n0 && /[A-Z]{2}/.test(c.n0)) { const rx = new RegExp(`\\b${c.n0}\\b(?! \\()`), by = [...one.values()].filter((r) => r !== c && r.w && rx.test(r.w)); for (const r of by) { r.w = r.w.replace(rx, `${c.n0} (${c.v})`); r.score = Math.max(r.score, c.score); } if (by.length) one.delete(key); }
  for (const g of byField.values()) {
    const by = new Map(); for (const [x, , spot] of g.list) { const k = x.c; if (k === "optional") continue; const l = by.get(k) ?? []; l.push([x.v, spot, x]); by.set(k, l); } if (!by.size) continue; const says = [], differ = [];
    for (const [c, l] of by) { const vals = [...new Set(l.map(([v]) => v ?? ""))], sides = Object.fromEntries(l.map(([v, s]) => [s.side, v])); if (vals.length > 1 && ["max", "min", "from", "to"].includes(c) && new Set(Object.values(sides)).size > 1) differ.push(`${{ max: "massimo", min: "minimo", from: "minimo", to: "massimo" }[c]} ${Object.entries(sides).map(([s, v]) => `${v} ${{ be: "nel backend", fe: "nella pagina", db: "nel database" }[s]}`).join(", ")}`); says.push(FIELD[c]?.(vals[0], l[0][2]) ?? c); }
    const told = g.list.map(([, s]) => s.t).find(Boolean), t = `${sentence(told && by.size === 1 ? told : `«${g.f}» ${says.join(", ")}`)}`; one.set(`f|${g.e}|${g.f}`, { k: "field", t, w: null, e: g.e, f: g.f, score: g.score * (differ.length ? 1.6 : 1) + 0.1 * by.size, where: g.list.map(([, , s]) => s), ...(differ.length && { differ: differ.join("; ") }) });
  }
  const list = [...one.values()].map((r) => ({ id: r.id && r.k === "lint" ? `CR-${r.id}` : `CR-${hash({ e: r.e, t: r.t, w: r.k === "msg" ? undefined : r.w ?? undefined }).slice(0, 7)}`, k: r.k, t: clip(r.t, 240), w: r.w ? clip(r.w, 200) : null, e: r.e, ...(r.f && { f: r.f }), ...(r.differ && { differ: r.differ }), ...(r.named && { named: true }), where: r.where.filter((s, i, l) => l.findIndex((o) => o.repo === s.repo && o.file === s.file && o.line === s.line) === i).slice(0, 5), places: r.where.length, score: Math.round((r.score + Math.min(0.4, 0.1 * (r.where.length - 1))) * 100) / 100 })).filter((r) => !hidden.has(r.id)).sort((a, b) => b.score - a.score);
  const best = list[0]?.score ?? 0; return { rules: every ? list.slice(0, 400) : list.filter((r) => r.score >= Math.max(0.9, best * 0.3)).slice(0, limit), found: list.length, looked: { facts: looked.facts, files: looked.files.size, by: looked.by }, enforced: every ? undefined : list.filter((r) => r.k === "lint").length };
}
