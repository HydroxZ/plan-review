// Questions about the code that come back every week, answered by code: where does a value on the page come from and who writes
// it, where is a list of values written, who may call what. By text and by the index of the repos, in the worker process.
//   askCode(root, "trace",  { dto, field } | { entity, field } | { table, column } | { text })
//   askCode(root, "values", { name, values, add })
//   askCode(root, "roles",  { path })
import path from "node:path";
import { git } from "./git.mjs";
import { isTest } from "./codeindex.mjs";
import { openRepos, assemblersOf, usesOf } from "./blast.mjs";
import { methodsOf, typeFor } from "./assembler.mjs";
import { close, pieces } from "./zod.mjs";
import { clip } from "./util.mjs";

const NOISE = /(^|\/)(node_modules|dist|build|target|out|vendor|coverage|\.plans|\.next)\/|\.min\.js$|(package-lock|yarn\.lock|pnpm-lock)/;
const snake = (s) => s.replace(/([a-z\d])([A-Z])/g, "$1_$2").replace(/([A-Z])([A-Z][a-z])/g, "$1_$2").toLowerCase();
const cap = (s) => s[0].toUpperCase() + s.slice(1), low = (s) => s[0].toLowerCase() + s.slice(1), esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const stem = (n) => n.replace(/(Dto|DTO|VO|Request|Response|Resource|Entity|Model)$/, "").toLowerCase();
const uniq = (l, k = (x) => x) => { const s = new Set(); return l.filter((x) => { const y = k(x); return s.has(y) ? false : s.add(y); }); };

// git grep: every text file git knows, also those the index does not read (sql, xml, json, yaml). → [{ file, line, text }]
export async function grep(dir, patterns, { globs = [], fixed = false, icase = false, files = false, max = 4000 } = {}) {
  const r = await git(dir, ["grep", files ? "-l" : "-n", "-I", "--untracked", ...(icase ? ["-i"] : []), fixed ? "-F" : "-E", ...[].concat(patterns).flatMap((p) => ["-e", p]), "--", ...(globs.length ? globs : ["."])]);
  const out = []; for (const l of r.out.split(/\r?\n/)) { if (!l || out.length >= max) continue; const m = files ? [l, l, "0", ""] : l.match(/^(.*?):(\d+):(.*)$/); if (m && !NOISE.test(m[1])) out.push({ file: m[1], line: Number(m[2]), text: clip(m[3].trim(), 200) }); }
  return out;
}

export async function codeAnswer(root, { code, args = {} }, opts = {}) {
  const { cx, notes, partial, missing } = await openRepos(root, null, opts);
  const f = { trace, values, roles }[code]; if (!f) throw new Error(`ricerca sconosciuta: ${code}`);
  const r = await f(cx, args); return { ...r, notes: [...notes, ...(r.notes ?? [])], partial: partial || !!missing || cx.over() || undefined };
}

// ================= entities: class ↔ table, field ↔ column
const constants = (cx) => { if (!cx.consts) { cx.consts = new Map(); for (const r of cx.repos) for (const f of r.names) for (const [k, v] of Object.entries(r.e(f).k ?? {})) { cx.consts.set(k, v); cx.consts.set(k.split(".").at(-1), v); } } return cx.consts; };
export function parseEntities(src, consts = new Map()) {
  const { code, strings, line } = src, out = [];
  const arg = (a, b, key) => { const s = strings.find((x) => x.a >= a && x.b <= b && (key ? new RegExp(`\\b${key}\\s*=\\s*$`).test(code.slice(a, x.a)) : /\(\s*$/.test(code.slice(a, x.a)))); if (s) return s.v; const m = key && code.slice(a, b).match(new RegExp(`\\b${key}\\s*=\\s*([\\w.]+)`)); return m ? consts.get(m[1]) ?? consts.get(m[1].split(".").at(-1)) : undefined; };
  const note = (a, b, name) => { const m = code.slice(a, b).match(new RegExp(`@${name}\\b(\\s*\\()?`)); if (!m) return null; const s = a + m.index; return m[1] ? [s, close(code, s + m[0].length - 1) + 1] : [s, s + m[0].length]; };
  for (const m of code.matchAll(/\bclass\s+(\w+)([^{;]*)\{/g)) {
    const from = Math.max(code.lastIndexOf(";", m.index), code.lastIndexOf("}", m.index)) + 1, kind = code.slice(from, m.index).match(/@(Entity|MappedSuperclass|Embeddable)\b/)?.[1]; if (!kind) continue;
    const t = note(from, m.index, "Table"), open = m.index + m[0].length - 1, end = close(code, open), x = { n: m[1], kind, l: line(m.index), ext: m[2].match(/\bextends\s+(\w+)/)?.[1], table: (t && arg(...t, "name")) || snake(m[1]), schema: t ? arg(...t, "schema") : undefined, named: !!(t && arg(...t, "name")), fields: [] };
    let body = code.slice(open + 1, end); for (let old; old !== body;) { old = body; body = body.replace(/\{[^{}]*\}/g, (y) => `;${y.slice(1).replace(/[^\n]/g, " ")}`); }
    for (const f of body.matchAll(/((?:@[\w.]+(?:\s*\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))?\s*)*)((?:(?:private|protected|public|final|transient|volatile|static)\s+)*)([\w.]+(?:\s*<[^;=()]*>)?(?:\s*\[\])?)\s+(\w+)\s*(?:=[^;]*)?;/g)) {
      if (/\b(static|transient)\b/.test(f[2]) || /@Transient\b/.test(f[1]) || /^(return|package|import|throw|class|interface|enum|extends|implements)$/.test(f[3])) continue;
      const a = open + 1 + f.index, b = a + f[1].length, c = note(a, b, "Column") ?? note(a, b, "JoinColumn"), join = /@JoinColumn\b|@ManyToOne\b|@OneToOne\b/.test(f[1]); if (/@(OneToMany|ManyToMany|ElementCollection)\b/.test(f[1])) continue;
      const own = c && arg(...c, "name"); x.fields.push({ n: f[4], t: f[3].replace(/\s+/g, ""), c: own ?? snake(f[4]) + (join ? "_id" : ""), named: !!own || undefined, id: /@(Id|EmbeddedId)\b/.test(f[1]) || undefined, l: line(b + f[2].length) });
    }
    out.push(x);
  }
  return out;
}
export async function entitiesOf(cx) {
  if (cx.entities) return cx.entities;
  const list = [], consts = constants(cx);
  for (const r of cx.repos) for (const h of await grep(r.dir, "@(Entity|MappedSuperclass|Embeddable)([^A-Za-z]|$)", { globs: ["*.java"], files: true })) { if (isTest(h.file) || !r.files[h.file] || cx.over()) continue; for (const e of parseEntities(r.src(h.file), consts)) list.push({ r, f: h.file, ...e }); }
  for (const e of list) for (let up = e.ext, n = 0; up && n < 5; n++) { const p = list.find((x) => x.n === up && x.r === e.r) ?? list.find((x) => x.n === up); if (!p) break; for (const f of p.fields) if (!e.fields.some((x) => x.n === f.n)) e.fields.push({ ...f, from: p }); up = p.ext; }
  return (cx.entities = list.filter((e) => e.kind === "Entity"));
}
const bareTable = (t) => String(t ?? "").replace(/["`]/g, "").split(".").at(-1).toLowerCase();

// ================= 1. where does this come from, and who writes it
async function trace(cx, q) {
  if (q.text && !q.field && !q.column) return byText(cx, q.text);
  const ents = await entitiesOf(cx), notes = []; let { dto, field, entity, table, column } = q, prop = field, E = null;
  if (table) { E = ents.filter((e) => bareTable(e.table) === bareTable(table)).sort((a, b) => b.fields.some((f) => f.c.toLowerCase() === String(column).toLowerCase()) - a.fields.some((f) => f.c.toLowerCase() === String(column).toLowerCase()))[0]; prop = E?.fields.find((f) => f.c.toLowerCase() === String(column ?? "").toLowerCase())?.n; if (!E) notes.push(`nessuna classe legata alla tabella ${table}`); }
  else if (entity) E = ents.find((e) => e.n === entity) ?? ents.find((e) => stem(e.n) === stem(entity));
  if (!dto && E && prop) { // the DTO of the same thing that has the field
    const names = [...cx.types.keys()].filter((n) => /(Dto|DTO|Response|VO|Resource)$/.test(n) && stem(n) === stem(E.n)); dto = names.find((n) => cx.types.get(n).some((x) => x.t.f?.some((y) => y[0] === prop))) ?? names[0]; field = prop;
  }
  const asm = assemblersOf(cx), steps = [], home = dto && cx.types.get(dto)?.[0]; let fills = [];
  if (dto && !home) notes.push(`${dto}: classe non trovata`);
  if (home) {
    const has = (x) => { try { return x.has(field); } catch { return null; } };
    fills = asm.of(dto).filter((x) => x.kind === "fill").map((x) => ({ ...x, ok: has(x) })).filter((x) => x.ok !== false);
    const up = usesOf(cx, { kind: "dto", name: dto, field }), page = up.pages.slice(0, 5), show = up.points.filter((p) => /\.(tsx|jsx)$/.test(p.file) && !p.service).slice(0, 4), reads = up.endpoints.filter((e) => e.m === "GET" || !e.m), ends = (reads.length ? reads : up.endpoints).slice(0, 4);
    for (const p of page) steps.push({ kind: "pagina", name: p.name, text: p.route ?? "", repo: p.repo, file: p.file, line: 1 });
    for (const p of show) steps.push({ kind: "componente", name: p.name, text: p.use, repo: p.repo, file: p.file, line: p.line });
    for (const e of ends) steps.push({ kind: "chiamata", name: `${e.m} ${e.u}`.trim(), text: "", repo: e.repo, file: e.file, line: e.line });
    for (const x of fills.slice(0, 4)) steps.push({ kind: "servizio", name: x.name, text: `riempie ${dto}.${field}${x.how ? ` (${x.how})` : ""}${x.ok === null ? ", forse" : ""}`, repo: x.r.name, file: x.f, line: x.l });
    if (!fills.length) notes.push(`non trovo chi riempie ${dto}.${field}`);
    if (!E) for (const x of fills) { const y = x.from?.split(", ").map((n) => ents.find((e) => e.n === n && e.r === x.r) ?? ents.find((e) => e.n === n)).find(Boolean); if (y) { E = y; prop = sourceOf(x, field) ?? field; break; } }
    E ??= ents.find((e) => stem(e.n) === stem(dto) && e.r === home.r) ?? ents.find((e) => stem(e.n) === stem(dto)) ?? null;
  }
  const col = E?.fields.find((f) => f.n === prop) ?? E?.fields.find((f) => f.n === field), key = E?.fields.find((f) => f.id), audit = (E?.fields ?? []).filter((f) => /^(updated|modified|lastModified|changed|last_?update|created)(At|On|Date|By|User|Time|dDate|dBy)?$|^(data|utente)(Modifica|Ultima\w*|Inserimento|Variazione)$|(UpdatedBy|ModifiedBy|UpdateUser)$/i.test(f.n)).map((f) => f.c);
  if (E) steps.push({ kind: "tabella", name: col ? `${E.schema ? `${E.schema}.` : ""}${E.table}, colonna ${col.c}` : `${E.table}`, text: col ? `${E.n}.${col.n}` : `non trovo il campo ${prop ?? field} in ${E.n}: forse è calcolato`, repo: E.r.name, file: (col?.from ?? E).f, line: col?.l ?? E.l, ...(col ? {} : { gap: true }) });
  const writers = E && col ? await writersOf(cx, E, col) : [];
  return { dto, field, entity: E?.n, table: E ? `${E.schema ? `${E.schema}.` : ""}${E.table}` : undefined, column: col?.c, type: col?.t, key: key && { column: key.c, type: key.t }, audit, steps, writers: writers.slice(0, 25), more: Math.max(0, writers.length - 25), notes };
}
// dto.setEmail(c.getContactEmail()) → contactEmail
function sourceOf(x, field) {
  const s = x.r.src(x.f), m = methodsOf(s).methods.find((y) => `${y.cls.n}.${y.n}` === x.name && y.l <= x.l + 400 && y.a !== null), body = m ? s.code.slice(m.a, m.b) : "";
  const at = body.match(new RegExp(`\\.\\s*(?:set${cap(field)}|${field})\\s*\\(`)); if (!at) return null;
  const a = at.index + at[0].length - 1, inside = body.slice(a, close(body, a) + 1), g = [...inside.matchAll(/\.\s*(?:get|is)([A-Z]\w*)\s*\(\s*\)/g)].map((y) => low(y[1])); return g.length ? g[0] : null;
}
const START = [[/@Scheduled\b/, "a orario"], [/@(KafkaListener|JmsListener|RabbitListener|SqsListener|StreamListener|Incoming)\b/, "all'arrivo di un messaggio"], [/@(EventListener|TransactionalEventListener)\b/, "a un evento interno"], [/@PostConstruct\b|CommandLineRunner|ApplicationRunner/, "all'avvio"]];
// "0 0 2 * * *" → ogni giorno alle 2:00
const when = (cron) => { const m = cron.trim().match(/^\d+\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S+)$/); return !m || !/^[*?]$/.test(m[4]) ? `a orario, cron ${cron}` : `${/^[*?]$/.test(m[3]) && /^[*?]$/.test(m[5]) ? "ogni giorno" : `a orario, cron ${cron},`} alle ${m[2]}:${m[1].padStart(2, "0")}`; };
// Up the calls, by name: which page, job or message makes a method run
function startsOf(cx, r0, cls0, fn0) {
  const seen = new Set(), out = new Map(), q = [[r0, cls0, fn0, 0]];
  while (q.length && seen.size < 160 && !cx.over()) {
    const [r, cls, fn, d] = q.shift(), k = `${r.name}|${cls}|${fn}`; if (seen.has(k)) continue; seen.add(k);
    const end = cx.ends.find((e) => e.r === r && e.c === cls && e.fn === fn && !e.feign); if (end) { out.set(`${end.m} ${end.u}`, 1); continue; }
    const home = cx.types.get(cls)?.find((x) => x.r === r), up = new Set([cls]); if (home) { const s = r.src(home.f), c = methodsOf(s).classes.find((x) => x.n === cls), m = methodsOf(s).methods.find((x) => x.cls === c && x.n === fn), ann = m ? s.code.slice(m.from, m.ann[2]) : ""; const how = START.find(([rx]) => rx.test(ann) || (rx.test(c?.ext ?? "") && fn === "run")); if (how) { const cron = m && /@Scheduled/.test(ann) ? s.strings.find((x) => x.a >= m.from && x.b <= m.ann[2] && /\S+(\s+\S+){4,5}/.test(x.v))?.v : null; out.set(`${cron ? when(cron) : how[1]} (${cls}.${fn})`, 1); continue; } for (const t of (c?.ext ?? "").match(/\b[A-Z]\w+/g) ?? []) up.add(t); }
    if (d >= 6) continue;
    for (const f of r.names) {
      const e = r.e(f); if (!e.ids || isTest(f)) continue; const same = home?.f === f; if (!same && ![...up].some((t) => ` ${e.ids} `.includes(` ${t} `))) continue;
      const s = r.src(f), rx = new RegExp(`(\\.|::|(?<![\\w.]))\\s*${esc(fn)}\\b\\s*(\\(|(?=[,)]))`, "g");
      for (const m of s.code.matchAll(rx)) { if (m[1] === "" && !same) continue; if (m[2] === "" && m[1] !== "::") continue; const at = methodsOf(s).methods.find((x) => x.a !== null && m.index > x.a && m.index < x.b); if (at && !(at.cls.n === cls && at.n === fn)) q.push([r, at.cls.n, at.n, d + 1]); }
    }
  }
  return [...out.keys()].slice(0, 6);
}
async function writersOf(cx, E, col) {
  const out = [], asm = assemblersOf(cx), home = { r: E.r, f: E.f }, set = new RegExp(`(\\w+|\\))\\s*\\.\\s*set${cap(col.n)}\\s*\\(`, "g");
  for (const [r, f, s] of asm.files(E.n, home)) for (const m of s.code.matchAll(set)) {
    const at = methodsOf(s).methods.find((x) => x.a !== null && m.index > x.a && m.index < x.b); if (!at || (f === E.f && at.cls.n === E.n)) continue;
    const body = s.code.slice(at.a, at.b), v = m[1], type = at.params.find((p) => p[1] === v)?.[0] ?? body.match(new RegExp(`\\b([A-Z][\\w.]*(?:<[^;=()]*>)?)\\s+${v}\\s*(?:=|;|:)`))?.[1] ?? s.code.match(new RegExp(`\\b(?:private|protected)\\s+(?:final\\s+)?([A-Z]\\w*)\\s+${v}\\s*[;=]`))?.[1];
    if (type && type.replace(/<.*$/, "") !== E.n && type !== "var") continue;
    out.push({ how: "codice", name: `${at.cls.n}.${at.n}`, sure: type === E.n || undefined, r, f, l: s.line(m.index), cls: at.cls.n, fn: at.n });
  }
  for (const x of asm.of(E.n)) if (x.kind === "fill") { let ok = null; try { ok = x.has(col.n); } catch { /* unknown */ } if (ok === false || out.some((y) => y.f === x.f && y.name === x.name)) continue; const [cls, fn] = x.name.split("."); out.push({ how: x.how || "codice", name: x.name, sure: ok === true || undefined, r: x.r, f: x.f, l: x.l, cls, fn }); }
  for (const w of out) if (!cx.over()) w.by = startsOf(cx, w.r, w.cls, w.fn);
  // SQL written by hand: queries, mapper files, scripts, changelogs. In every repo: the table may have more than one owner.
  const t = bareTable(E.table), rx = `(update|insert[[:space:]]+into|merge[[:space:]]+into)[[:space:]]+([a-z0-9_"]+\\.)?"?(${t}|${E.n})"?([^a-z0-9_]|$)`, names = new RegExp(`\\b(${esc(col.c)}|${esc(col.n)})\\b`, "i");
  for (const r of cx.repos) for (const h of await grep(r.dir, rx, { icase: true, globs: ["*.java", "*.kt", "*.xml", "*.sql", "*.yaml", "*.yml", "*.properties", "*.sh", "*.py"], max: 300 })) {
    if (isTest(h.file) || cx.over()) continue; const s = r.src(h.file); s.lines ??= s.text.split("\n"); const near = s.lines.slice(h.line - 1, h.line + 14).join(" ").replace(/["']\s*\+\s*["']/g, ""); if (!names.test(near) || !/\b(update\s+\S+(\s+(as\s+)?\w+)?\s+set\b|insert\s+into\s+\S+?\s*(\(|values|select)|merge\s+into\s)/i.test(near)) continue; // "request to update User" is not a query
    const at = h.file.endsWith(".java") ? methodsOf(s).methods.find((m) => s.line(m.from) <= h.line && s.line(m.b) >= h.line) : null, change = /changelog|liquibase|migration/i.test(h.file);
    out.push({ how: change ? "script di rilascio" : "SQL scritto a mano", name: at ? `${at.cls.n}.${at.n}` : path.posix.basename(h.file), sure: true, r, f: h.file, l: h.line, by: at && at.a === null ? startsOf(cx, r, at.cls.n, at.n) : at ? startsOf(cx, r, at.cls.n, at.n) : [] });
  }
  const rank = (w) => (w.how === "script di rilascio" ? 2 : w.sure ? 0 : 1);
  return uniq(out, (w) => `${w.r.name}|${w.f}|${w.name}|${w.how}`).sort((a, b) => rank(a) - rank(b)).map(({ r, f, l, cls, fn, ...w }) => ({ ...w, repo: r.name, file: f, line: l, text: r.textAt(f, l) }));
}
// A label seen on the page: where it is written, and the names of the fields beside it
async function byText(cx, text) {
  const spots = [], score = new Map(), add = (n, w) => { if (n && /^[a-z]\w{1,40}$/.test(n) && !/^(label|title|name|value|text|common|form|field|true|false|null|header|key|id|t|placeholder|tooltip|description|className)$/.test(n)) score.set(n, (score.get(n) ?? 0) + w); }, NEAR = /(?:\bname|\bfield|\baccessorKey|\baccessor|\bdataIndex|\bdataKey|\bid)\s*[=:]\s*\{?\s*['"]([\w.]+)['"]|\bregister\(\s*['"]([\w.]+)['"]|\b(?:data|row|values|customer|item|record|dto|original)\??\.\s*(\w+)/g;
  for (const r of cx.repos) {
    const hits = (await grep(r.dir, text, { fixed: true, icase: true, globs: ["*.ts", "*.tsx", "*.js", "*.jsx", "*.json", "*.properties", "*.yaml", "*.yml", "*.html"], max: 60 })).filter((h) => !isTest(h.file));
    for (const h of hits.slice(0, 30)) {
      spots.push({ repo: r.name, ...h }); const lang = /\.(json|properties|ya?ml)$/.test(h.file), key = lang && (h.text.match(/^["']?([\w.-]+)["']?\s*[:=]/)?.[1]);
      if (key) { const last = key.split(".").at(-1); add(last, 2); for (const u of (await grep(r.dir, `['"\`.]${esc(last)}['"\`]`, { globs: ["*.ts", "*.tsx", "*.js", "*.jsx"], max: 40 })).filter((y) => !isTest(y.file)).slice(0, 8)) { spots.push({ repo: r.name, ...u, use: true }); around(r, u); } }
      else around(r, h);
    }
  }
  function around(r, h) { if (!r.files[h.file]) return; const s = r.src(h.file); s.lines ??= s.text.split("\n"); const near = s.lines.slice(Math.max(0, h.line - 4), h.line + 4).join("\n"); for (const m of near.matchAll(NEAR)) add((m[1] ?? m[2] ?? m[3]).split(".").at(-1), 1); }
  const fields = [...score].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([n]) => ({ field: n, dtos: [...cx.types].filter(([k, l]) => /(Dto|DTO|Response|VO|Resource)$/.test(k) && l.some((x) => x.t.f?.some((y) => y[0] === n))).map(([k]) => k).slice(0, 5) }));
  return { text, spots: spots.slice(0, 20), fields, notes: spots.length ? [] : [`«${text}» non è scritto da nessuna parte: forse arriva dal backend`] };
}

// ================= 4. where a list of values is written
const KIND = [[/(^|\/)(i18n|locales?|lang|translations?|messages?)(\/|[._-]).*\.(json|properties|ya?ml)$|(^|\/)(i18n|locales?|translations?)\/.*\.(ts|js)$|messages(_\w+)?\.properties$/i, "etichette"], [/changelog|liquibase|migration|\.sql$/i, "database"], [/\.(ya?ml|json)$/i, "contratto o configurazione"], [/\.java$/, "backend"], [/\.(tsx|jsx)$/, "pagina"], [/\.(ts|js|mjs)$/, "frontend"]];
async function values(cx, { name, values: given = [], add }) {
  let list = given.map(String), home = null; const notes = [];
  if (name) for (const x of cx.types.get(name) ?? []) if (x.t.k === "e" && !isTest(x.f)) { home = x; break; }
  if (home) { const s = home.r.src(home.f), m = s.code.match(new RegExp(`\\benum\\s+${name}\\b[^{]*\\{`)), a = m.index + m[0].length, end = close(s.code, a - 1), stop = s.code.slice(a, end).search(/;/), z = stop < 0 ? end : a + stop; list = pieces(s.code, a, z).map(([p, q]) => s.code.slice(p, q).replace(/@\w+(\s*\([^()]*\))?/g, " ").trim().match(/^\w+/)?.[0]).filter(Boolean); }
  const fresh = add ? String(add) : null; list = uniq(list).filter((v) => v !== fresh); if (!list.length) return { name, values: [], add: fresh, places: [], notes: [name ? `${name}: non trovo un enum Java con questo nome. Dammi almeno due valori di oggi.` : "Dammi il nome dell'enum o i valori di oggi"] };
  const long = list.filter((v) => v.length > 2), look = (long.length > 1 ? long : list).slice(0, 40), all = [...look, ...(fresh ? [fresh] : [])], word = (v) => `(^|[^A-Za-z0-9_])${esc(v)}([^A-Za-z0-9_]|$)`, places = [];
  const camel = (v) => v.toLowerCase().replace(/_(\w)/g, (_, c) => c.toUpperCase());
  for (const r of cx.repos) {
    if (cx.over()) break;
    const by = new Map(), take = (hits, words) => { for (const h of hits) { const m = by.get(h.file) ?? by.set(h.file, { has: new Map(), lines: [] }).get(h.file); for (const [v, rx] of words) if (rx.test(h.text)) { if (!m.has.has(v)) m.has.set(v, h.line); m.lines.push(h.line); } } };
    take(await grep(r.dir, all.map(word), { max: 6000 }), all.map((v) => [v, new RegExp(word(v))]));
    // In the labels the same value is often written small, or in camel case
    take((await grep(r.dir, all.flatMap((v) => [`["'.]${esc(v.toLowerCase())}["']?[[:space:]]*[:=]`, `["'.]${esc(camel(v))}["']?[[:space:]]*[:=]`]), { globs: ["*.json", "*.properties"], max: 2000 })).filter((h) => KIND[0][0].test(h.file)), all.map((v) => [v, new RegExp(`["'.](${esc(v.toLowerCase())}|${esc(camel(v))})["']?\\s*[:=]`)]));
    for (const [file, x] of by) {
      const had = look.filter((v) => x.has.has(v)); if (had.length < Math.min(2, look.length)) continue;
      const names = name && r.files[file] && r.src(file).text.includes(name), share = had.length / look.length, own = home && home.r === r && home.f === file; if (!own && !names && share < 0.6 && had.length < 4) continue;
      const line = own ? home.t.l : Math.min(...had.map((v) => x.has.get(v))), src = r.files[file] ? r.src(file) : null, code = src?.code ?? "";
      const what = own ? "elenco dei valori" : /\.java$/.test(file) ? (/\bswitch\s*\(/.test(code) ? "scelta per valore (switch)" : "usa più valori") : /z\s*\.\s*(enum|nativeEnum|union)/.test(code) ? "schema zod" : /\.[jt]sx?$/.test(file) && /\b(options|items|choices)\b|<(Select|MenuItem|option)\b/.test(code) ? "tendina o filtro" : KIND.find(([rx]) => rx.test(file))?.[1] ?? "altro";
      places.push({ repo: r.name, file, line, test: isTest(file) || /__test__|fixtures?|test-?data|e2e/i.test(file) || undefined, kind: KIND.find(([rx]) => rx.test(file))?.[1] ?? "altro", what, has: had.length, missing: look.filter((v) => !x.has.has(v)).slice(0, 8), done: fresh ? x.has.has(fresh) : undefined, sure: own || (names && share >= 0.6) || share === 1 || undefined });
    }
  }
  if (!places.length) notes.push("nessun file scrive questi valori insieme");
  const order = ["database", "backend", "contratto o configurazione", "frontend", "pagina", "etichette", "altro"]; places.sort((a, b) => !!a.test - !!b.test || !!b.sure - !!a.sure || order.indexOf(a.kind) - order.indexOf(b.kind) || a.file.localeCompare(b.file));
  return { name, values: list, add: fresh, places: places.slice(0, 60), more: Math.max(0, places.length - 60), notes };
}

// ================= 7. who may do what, today
const RULE = /@(PreAuthorize|PostAuthorize|Secured|RolesAllowed|PermitAll|DenyAll|Authenticated)\b/;
export function readRule(text, strings = [], names = []) {
  const all = [text, ...strings].join(" "), roles = [...names];
  for (const s of strings) { const calls = [...s.matchAll(/has(?:Any)?(?:Role|Authority|Permission)s?\s*\(([^)]*)\)/gi)]; if (calls.length) for (const c of calls) roles.push(...[...c[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1])); else if (/^(ROLE_)?[A-Z][A-Z0-9_:-]+$/.test(s)) roles.push(s); }
  const list = uniq(roles.map((r) => r.replace(/^ROLE_/, ""))); return { roles: list, text: clip(list.length ? `${text.replace(/^@/, "")}: ${list.join(", ")}` : strings.join(" · ") || all.trim(), 160), open: /PermitAll|permitAll/.test(all) || undefined, closed: /DenyAll|denyAll/.test(all) || undefined };
}
async function roles(cx, { path: only } = {}) {
  const notes = [], meta = new Map(), config = [], texts = (s, a, b) => s.strings.filter((x) => x.a >= a && x.b <= b).map((x) => x.v), consts = constants(cx), named = (s, a, b) => [...s.code.slice(a, b).matchAll(/\b[A-Z]\w*(?:\.\w+)*\.([A-Z][A-Z0-9_]+)\b|(?<![\w.])([A-Z][A-Z0-9_]{2,})\b/g)].map((m) => consts.get(m[0].split(".").slice(-2).join(".")) ?? consts.get(m[1] ?? m[2]) ?? (/Mapping|HttpMethod/.test(m[0]) ? null : m[1] ?? m[2])).filter(Boolean);
  for (const r of cx.repos) {
    for (const h of await grep(r.dir, "@interface", { globs: ["*.java"], files: true })) { const s = r.src(h.file), m = s.code.match(/@interface\s+(\w+)/); if (m && RULE.test(s.code.slice(0, m.index))) meta.set(m[1], readRule(s.code.slice(0, m.index).match(RULE)[0], texts(s, 0, m.index))); }
    for (const h of await grep(r.dir, "(requestMatchers|antMatchers|mvcMatchers|pathMatchers)[[:space:]]*\\(", { globs: ["*.java"], files: true })) {
      if (isTest(h.file)) continue; const s = r.src(h.file);
      for (const m of s.code.matchAll(/\.\s*(?:requestMatchers|antMatchers|mvcMatchers|pathMatchers)\s*\(/g)) { const a = m.index + m[0].length - 1, b = close(s.code, a), next = /^\s*\.\s*(\w+)\s*\(/.exec(s.code.slice(b + 1)); if (!next) continue; const c = b + 1 + next[0].length - 1, z = close(s.code, c), given = [...texts(s, c, z), ...named(s, c, z)], verb = s.code.slice(a, b).match(/HttpMethod\s*\.\s*(\w+)/)?.[1]; config.push({ r, verb, urls: texts(s, a, b), rule: { ...readRule(next[1], /^has/.test(next[1]) ? given.map((g) => g) : given), roles: /^has/.test(next[1]) ? given.map((g) => g.replace(/^ROLE_/, "")) : [], text: next[1] === "authenticated" ? "chi ha fatto l'accesso" : `${next[1]}(${given.join(", ")})`, open: next[1] === "permitAll" || undefined }, file: h.file, line: s.line(m.index) }); }
    }
  }
  const ant = (p) => new RegExp(`^${p.replace(/[.+^$()|[\]\\]/g, "\\$&").replace(/\{[^}]*\}/g, "[^/]+").replace(/\*\*/g, "\u0001").replace(/\*/g, "[^/]*").replace(/\/\u0001/g, "(/.*)?").replace(/\u0001/g, ".*")}$`), wanted = only ? only.toLowerCase() : null, ends = [];
  for (const e of cx.ends) {
    if (e.feign || !e.f.endsWith(".java") || (wanted && !`${e.m} ${e.u} ${e.c}.${e.fn}`.toLowerCase().includes(wanted))) continue; if (ends.length >= 400 || cx.over()) { notes.push("elenco tagliato: indica un percorso"); break; }
    const s = e.r.src(e.f), { classes, methods } = methodsOf(s), m = methods.filter((x) => x.n === e.fn && x.cls.n === e.c).sort((a, b) => Math.abs(a.l - e.l) - Math.abs(b.l - e.l))[0], c = classes.find((x) => x.n === e.c);
    const from = (a, b, where) => { const t = s.code.slice(a, b), k = t.match(RULE); if (k) { const p = a + k.index + k[0].length, q = /^\s*\(/.test(s.code.slice(p)) ? close(s.code, s.code.indexOf("(", p)) : p; return { ...readRule(k[0], texts(s, p, q), named(s, p, q)), from: where }; } const own = [...t.matchAll(/@(\w+)/g)].map((x) => meta.get(x[1])).find(Boolean); return own ? { ...own, from: where } : null; };
    let rule = (m && from(m.from, m.ann[2], "metodo")) || (c && from(...c.ann, "classe")) || null;
    if (!rule) { const g = config.find((x) => x.r === e.r && (!x.verb || !e.m || x.verb === e.m) && x.urls.some((u) => ant(u).test(e.u))); if (g) rule = { ...g.rule, from: "configurazione", file: g.file, line: g.line }; }
    ends.push({ m: e.m, u: e.u, fn: `${e.c}.${e.fn}`, repo: e.r.name, file: e.f, line: e.l, rule });
  }
  const fe = []; for (const r of cx.repos) for (const h of await grep(r.dir, "(hasRole|hasAnyRole|hasPermission|hasAuthority|isAdmin|canEdit|canView|useRoles?[^a-z]|usePermissions?[^a-z]|roles?\\??\\.(includes|some)|<(Can|RequireRole|RoleGuard|PermissionGate|Protected[A-Za-z]*)[^A-Za-z])", { globs: ["*.ts", "*.tsx", "*.js", "*.jsx"], max: 400 })) { if (isTest(h.file) || /^import\b/.test(h.text)) continue; fe.push({ repo: r.name, ...h, roles: uniq([...h.text.matchAll(/['"]((?:ROLE_)?[A-Z][A-Z0-9_:-]{2,})['"]/g)].map((m) => m[1].replace(/^ROLE_/, ""))) }); }
  const count = new Map(); for (const x of [...ends.flatMap((e) => e.rule?.roles ?? []), ...config.flatMap((c) => c.rule.roles), ...fe.flatMap((f) => f.roles)]) count.set(x, (count.get(x) ?? 0) + 1);
  return { roles: [...count].sort((a, b) => b[1] - a[1]).map(([n]) => n).slice(0, 20), ends, fe: fe.slice(0, 60), notes };
}

// ---------- for an agent, short
export function formatCode(code, r) {
  const at = (x) => `${x.repo}/${x.file}:${x.line}`, L = [];
  if (code === "trace" && r.spots) { L.push(`«${r.text}»: ${r.spots.length} spots`, ...r.spots.slice(0, 8).map((s) => `- ${at(s)} ${clip(s.text, 100)}`)); if (r.fields.length) L.push("Likely fields:", ...r.fields.map((f) => `- ${f.field}${f.dtos.length ? ` in ${f.dtos.join(", ")}` : " (no DTO has it)"}`), "Call again with dto and field."); }
  else if (code === "trace") { L.push(...r.steps.map((s) => `${s.kind}: ${s.name}${s.text ? ` · ${s.text}` : ""} · ${at(s)}`)); if (r.column) L.push(`Writes ${r.table}.${r.column}:`, ...(r.writers.length ? r.writers.slice(0, 14).map((w) => `- ${w.name} (${w.how}${w.sure ? "" : ", maybe"})${w.by?.length ? ` ← ${w.by.join(", ")}` : ""} · ${at(w)}`) : ["- nobody found in these repos"]), `Key: ${r.key?.column ?? "?"}${r.audit.length ? ` · audit columns: ${r.audit.join(", ")}` : ""}`); }
  else if (code === "values") { L.push(`${r.name ?? "values"}: ${r.values.join(", ")}`, ...r.places.filter((p) => !p.test).slice(0, 25).map((p) => `- ${p.done === undefined ? "" : p.done ? "✓ " : "· "}${p.what} · ${at(p)}${p.sure ? "" : " (check)"}${p.missing.length ? ` · already without ${p.missing.slice(0, 3).join(", ")}` : ""}`)); const t = r.places.filter((p) => p.test).length; if (t) L.push(`and ${t} tests`); }
  else { L.push(`Roles: ${r.roles.join(", ") || "none found"}`, ...r.ends.slice(0, 40).map((e) => `- ${e.m} ${e.u} → ${!e.rule ? "no rule found" : e.rule.open ? "everybody" : e.rule.roles.join(", ") || e.rule.text} · ${at(e)}`), ...(r.fe.length ? ["Frontend:", ...r.fe.slice(0, 15).map((f) => `- ${at(f)} ${clip(f.text, 90)}`)] : [])); if (r.ends.length > 40) L.push(`(${r.ends.length - 40} more: give a path)`); }
  if (r.partial) L.push("The search is not complete: do not conclude that nothing else is there."); for (const n of r.notes.slice(0, 4)) L.push(`~ ${n}`);
  return L.join("\n");
}
