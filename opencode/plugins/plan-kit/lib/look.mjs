// Questions, not changes: why a value is there, how a rule works, an error, a list for somebody, a slow query. The plan holds the
// question and the answer; what code finds (the path of the value, the errors, the counts) goes in the state, so nobody types it twice.
//   plan.look = { kind: dato | regola | errore | elenco | lento, question, answer, cause, next, open: [], rules: [{ text, repo, file, line }] }
//   plan.extracts = [{ id, db, title, sql, filters: ["in parole"], columns: [{ name, label, format }] }]
// Everything here reads. A value of a customer is shown in the page when the user asks, and is written nowhere.
import { loadPlan, loadState, updateState } from "./store.mjs";
import { pick, runSql, readOnlyProblem } from "./db.mjs";
import { DBS } from "./dml.mjs";
import { tableOf } from "./tabular.mjs";
import { xlsx } from "./xlsx.mjs";
import { clip, now } from "./util.mjs";

export const LOOKS = { dato: "Perché questo dato", regola: "Come funziona oggi", errore: "Un errore", elenco: "Un elenco", lento: "Una query lenta" };
export const isLook = (plan) => !!plan.look && !(plan.todos?.length || plan.data?.length);
const ID = /^(?:"[^"]{1,63}"|[A-Za-z_][\w$#@]{0,62})$/, quote = (v) => `'${String(v).replace(/'/g, "''")}'`, FORMATS = ["text", "number", "money", "date", "datetime"];
export const saveLook = (root, id, patch) => updateState(root, id, (s) => { s.look = { ...s.look, ...patch }; });

export function lookProblems(plan) {
  const out = [], bad = (p, m) => out.push([p, m]), l = plan.look;
  if (l) { if (!LOOKS[l.kind]) bad("look/kind", Object.keys(LOOKS).join(" | ")); if (!l.question) bad("look/question", "la domanda, in parole semplici"); for (const [i, r] of (l.rules ?? []).entries()) if (!r?.text) bad(`look/rules[${i}]`, "manca text"); }
  for (const x of plan.extracts ?? []) {
    const p = `extracts/${x.id}`; if (!DBS[x.db]) bad(`${p}/db`, "postgres | db2"); if (!x.title) bad(p, "manca title"); const no = readOnlyProblem(x.sql); if (no) bad(`${p}/sql`, `solo SELECT: ${no}`);
    if (!x.columns?.length) bad(`${p}/columns`, "le colonne, con l'etichetta che leggerà chi riceve il file"); for (const c of x.columns ?? []) { if (!c.name || !c.label) bad(`${p}/columns`, "ogni colonna vuole name e label"); if (c.format && !FORMATS.includes(c.format)) bad(`${p}/columns/${c.name}`, FORMATS.join(" | ")); }
  }
  return out;
}
const shape = (v) => (v === null || v === undefined ? null : String(v).replace(/\p{Lu}/gu, "X").replace(/\p{L}/gu, (c) => (c === "X" ? "X" : "x")).replace(/\d/g, "0").slice(0, 80));
const get = (row, name) => { const k = Object.keys(row).find((x) => x.toLowerCase() === String(name).replace(/"/g, "").toLowerCase()); return k === undefined ? undefined : row[k]; };

// ---------- the value itself. For an agent: is there one, what it looks like, is it a common one. reveal: the value, for the page only
export async function readValue(root, id, { table, column, key, value, audit = [] }, { tools, context, via, prefer, reveal = false } = {}) {
  const seen = loadState(root, id).look ?? {}, t = seen.trace ?? {}; table ??= t.table; column ??= t.column; key ??= t.key?.column; if (!audit.length) audit = t.audit ?? []; value ??= seen.value?.at; const db = loadPlan(root, id).look?.db;
  if (!table || !column || !key) throw new Error("mi servono tabella, colonna e chiave: prima cerca da dove viene il dato (trace)"); if (value === undefined || value === "") throw new Error("mi serve l'identificativo della riga");
  for (const x of [column, key, ...audit, ...String(table).split(".")]) if (!ID.test(x)) throw new Error(`nome non valido: ${x}`); if (!DBS[db]) throw new Error("scrivi in look.db quale database è: postgres o db2");
  const { one, ...ask } = pick(tools, db, { via, prefer, last: seen.value?.via }); if (!one) return ask;
  const number = /^(Long|long|Integer|int|Short|short|BigInteger|BigDecimal)$/.test(t.key?.type ?? "Long") && /^-?\d{1,19}$/.test(String(value)), lit = number ? String(value) : quote(value), cols = [...new Set([column, ...audit])];
  const { rows } = tableOf(await runSql(one, `SELECT ${cols.join(", ")} FROM ${table} WHERE ${key} = ${lit}`, context)), row = rows[0];
  const v = row ? get(row, column) : undefined; if (reveal) return { found: !!row, value: v ?? null, audit: Object.fromEntries(audit.map((a) => [a, row ? get(row, a) ?? null : null])), via: one.id };
  let common = null, triggers = []; const text = v === null || v === undefined ? "" : String(v);
  if (row && text && text.length <= 40) try { const n = Object.values(tableOf(await runSql(one, `SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ${typeof v === "number" ? v : quote(v)}`, context)).rows[0] ?? {})[0]; common = Number(n); } catch { /* not needed */ }
  const bare = String(table).split(".").at(-1).replace(/"/g, ""), TRIG = db === "postgres" ? [`SELECT trigger_name AS name FROM information_schema.triggers WHERE lower(event_object_table) = ${quote(bare.toLowerCase())}`] : [`SELECT TRIGNAME AS name FROM SYSCAT.TRIGGERS WHERE TABNAME = ${quote(bare.toUpperCase())}`, `SELECT NAME AS name FROM SYSIBM.SYSTRIGGERS WHERE TBNAME = ${quote(bare.toUpperCase())}`, `SELECT TRIGGER_NAME AS name FROM QSYS2.SYSTRIGGERS WHERE EVENT_OBJECT_TABLE = ${quote(bare.toUpperCase())}`];
  for (const q of TRIG) try { triggers = [...new Set(tableOf(await runSql(one, q, context)).rows.map((r) => String(Object.values(r)[0])))]; break; } catch { /* another kind of Db2, or no permission */ }
  // A value many rows share is a code or a state, not somebody's: it may be read. The others only by their shape.
  const plain = common >= 20 && !/@|\s.*\s/.test(text), when = Object.fromEntries(audit.map((a) => [a, row ? get(row, a) : null]).map(([a, y]) => [a, y === null || y === undefined ? null : /^\d{4}-\d{2}-\d{2}/.test(String(y)) ? String(y).replace(/[.,]\d+/, "").slice(0, 25) : shape(y)]));
  const out = { found: !!row, empty: row ? v === null || v === undefined || text.trim() === "" : undefined, isNull: row ? v === null || v === undefined : undefined, shape: plain ? text : shape(v), plain: plain || undefined, common, when, triggers, at: String(value), via: one.id, read: now() };
  saveLook(root, id, { value: { ...out, at: String(value) } }); return out;
}
export const formatValue = (r) => r.none ? `No MCP connection for ${r.none} in opencode: go on without the value and say so in the answer.` : r.choose ? `More than one connection: ${r.choose.join(", ")}. Ask the user which one, then call again with via.`
  : !r.found ? "No row with that key." : [`${r.isNull ? "NULL" : r.empty ? "empty text" : `«${r.shape}»${r.plain ? "" : " (covered: x letters, 0 digits)"}`}${r.common !== null ? ` · ${r.common} rows have the same value` : ""}`, ...Object.entries(r.when).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`), r.triggers.length ? `Triggers on the table: ${r.triggers.join(", ")}` : ""].filter(Boolean).join("\n");

// ---------- a list for somebody, as an Excel file
const inner = (sql) => sql.trim().replace(/;\s*$/, "");
const byName = (x, rows) => { if (!rows.length) return []; const miss = x.columns.filter((c) => get(rows[0], c.name) === undefined).map((c) => c.name); if (miss.length) throw new Error(`La query non dà ${miss.length === 1 ? "la colonna" : "le colonne"}: ${miss.join(", ")}`); return rows.map((r) => x.columns.map((c) => get(r, c.name))); };
export async function countExtract(root, id, xid, { tools, context, via, prefer, preview = false } = {}) {
  const x = (loadPlan(root, id).extracts ?? []).find((y) => y.id === xid); if (!x) throw new Error(`elenco ${xid} sconosciuto`);
  const seen = loadState(root, id).look?.extracts?.[xid], { one, ...ask } = pick(tools, x.db, { via, prefer, last: preview ? seen?.via : null }); if (!one) return ask;
  const n = Number(Object.values(tableOf(await runSql(one, `SELECT COUNT(*) AS n FROM (${inner(x.sql)}) q`, context, { timeoutMs: 120_000 })).rows[0] ?? {})[0]); if (!Number.isFinite(n)) throw new Error("non riesco a leggere quante righe sono");
  const rows = n ? byName(x, tableOf(await runSql(one, `SELECT * FROM (${inner(x.sql)}) q FETCH FIRST 5 ROWS ONLY`, context, { timeoutMs: 120_000 })).rows) : [];
  updateState(root, id, (s) => { s.look = { ...s.look, extracts: { ...s.look?.extracts, [xid]: { n, at: now(), via: one.id, for: x.sql } } }; });
  return { n, via: one.id, ...(preview ? { rows } : { shapes: rows.slice(0, 2).map((r) => r.map((v) => (typeof v === "number" ? "0" : shape(v)))) }) };
}
// All the rows, however few the server gives at a time. Never a file with rows missing and nobody told.
export async function extractRows(x, one, context, n, { max = 100_000, onProgress = () => {} } = {}) {
  if (n > max) throw new Error(`Sono ${n} righe: troppe per passare da qui (massimo ${max}). Copia la query e lanciala nel tuo programma per il database.`);
  if (!n) return [];
  let rows = null; try { rows = tableOf(await runSql(one, inner(x.sql), context, { timeoutMs: 180_000 })).rows; } catch (e) { if (n <= 5) throw e; }
  if (rows?.length === n) return byName(x, rows);
  const order = x.columns.map((_, i) => i + 1).join(", "), cols = x.columns.map((c) => c.name).join(", "); let size = Math.min(1000, rows?.length > 1 && rows.length < n ? rows.length : 200), out = [];
  while (out.length < n) {
    let part; try { part = tableOf(await runSql(one, `SELECT ${cols} FROM (${inner(x.sql)}) q ORDER BY ${order} OFFSET ${out.length} ROWS FETCH NEXT ${size} ROWS ONLY`, context, { timeoutMs: 180_000 })).rows; } catch (e) { if (size <= 10) throw e; size = Math.floor(size / 4) || 1; continue; } // an answer too long, cut in the middle
    if (!part.length) break; if (part.length < size && out.length + part.length < n) size = part.length; out.push(...byName(x, part)); onProgress(out.length); if (out.length / size > 2000) break;
  }
  if (out.length !== n) throw new Error(`Ho letto ${out.length} righe su ${n}: non faccio un file incompleto. I dati stanno cambiando, o il server ne taglia una parte: riprova, oppure copia la query.`); return out;
}
export async function buildExcel(root, id, xid, { tools, context, via, prefer } = {}) {
  const plan = loadPlan(root, id), x = (plan.extracts ?? []).find((y) => y.id === xid), c = await countExtract(root, id, xid, { tools, context, via, prefer, preview: !via }); if (!c.via) return c;
  const { one } = pick(tools, x.db, { via: c.via, prefer }), rows = await extractRows(x, one, context, c.n), when = new Date();
  const info = [["Cosa contiene", x.title], ...(x.filters ?? []).map((f, i) => [i ? "" : "Filtri", f]), ["Righe", c.n], ["Letto il", when.toLocaleString("it-IT")], ["Da", `${DBS[x.db]}, collegamento ${c.via}`], ["Richiesta", `${plan.id} · ${plan.title}`], ["Query", x.sql]];
  return { file: `${String(x.title).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9 ._-]+/g, "").trim().slice(0, 60) || "elenco"} ${when.toISOString().slice(0, 10)}.xlsx`, n: c.n, buffer: xlsx([{ name: x.title, columns: x.columns, rows }, { name: "Come è fatto", columns: [{ label: "", width: 18 }, { label: "", width: 60 }], rows: info, filter: false }]) };
}
export const formatExtract = (x, r) => r.none ? `No MCP connection for ${r.none}: the user copies the query from the page.` : r.choose ? `More than one connection: ${r.choose.join(", ")}. Ask the user which one, then call again with via.` : `${x.id} ${x.title}: ${r.n} rows (${r.via})${r.shapes?.length ? `\n${x.columns.map((c) => c.label).join(" | ")}\n${r.shapes.map((s) => s.map((v) => v ?? "vuoto").join(" | ")).join("\n")}\n(covered: x letters, 0 digits)` : ""}`;

// ---------- a slow query: how the database reads it, which indexes there are, what in the query stops them
export function readQuery(sql) {
  const s = String(sql).replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, " ").replace(/'(?:[^']|'')*'/g, (x) => (/^'%/.test(x) ? "'%'" : "'x'")).replace(/\s+/g, " "), tables = new Map(), T = '((?:"?[A-Za-z_][\\w$#@]*"?\\.)?"?[A-Za-z_][\\w$#@]*"?)', KEY = /^(where|on|join|left|right|inner|outer|full|cross|group|order|having|limit|fetch|union|set|using|as|and|for|with|natural)$/i;
  const add = (text) => { const m = text.trim().match(new RegExp(`^${T}(?:\\s+(?:as\\s+)?([A-Za-z_]\\w*))?`, "i")); if (!m || KEY.test(m[1])) return; const name = m[1].replace(/"/g, ""), bare = name.split(".").at(-1).toLowerCase(), t = tables.get(bare) ?? { name, bare, eq: [], join: [], range: [], order: [], as: [] }; t.as.push((m[2] && !KEY.test(m[2]) ? m[2] : bare).toLowerCase(), bare); tables.set(bare, t); };
  for (const m of s.matchAll(/\bfrom\s+([^()]*?)(?=\b(?:where|join|left|right|inner|full|cross|natural|group|order|having|limit|offset|fetch|union|for|with)\b|[()]|$)/gi)) for (const x of m[1].split(",")) add(x);
  for (const m of s.matchAll(/\bjoin\s+([^()]*?)(?=\b(?:on|using|where|join|left|right|inner|full|cross)\b|[()]|$)/gi)) add(m[1]);
  const list = [...tables.values()], of = (a) => (a ? list.find((t) => t.as.includes(a.toLowerCase())) : list.length === 1 ? list[0] : null), put = (a, c, k) => { const t = of(a); if (t && !t[k].includes(c.toLowerCase())) t[k].push(c.toLowerCase()); }, notes = [], C = "(?:([A-Za-z_]\\w*)\\.)?([A-Za-z_]\\w*)", tail = s.replace(/^.*?\bwhere\b/i, "").replace(/\b(group|order)\s+by\b.*$/i, ""), hasWhere = /\bwhere\b/i.test(s);
  for (const part of [hasWhere ? tail : "", ...[...s.matchAll(/\bon\s+(.*?)(?=\b(?:where|left|right|inner|join|full|cross|group|order)\b|$)/gi)].map((m) => m[1])]) {
    for (const m of part.matchAll(new RegExp(`(?<![\\w.(])${C}\\s*(=\\s*(?:[A-Za-z_]\\w*\\.[A-Za-z_]\\w*(?![\\w(]))?|\\bin\\b|\\bis\\s+null)`, "gi"))) if (!KEY.test(m[2]) && !/^(not|and|or|case|when|then)$/i.test(m[2])) put(m[1], m[2], /^=\s*\w/.test(m[3]) ? "join" : "eq"); // a = b.c ties two tables, a = 1 chooses rows
    for (const m of part.matchAll(new RegExp(`=\\s*${C}(?![\\w(])`, "g"))) if (m[1]) put(m[1], m[2], "join");
    for (const m of part.matchAll(new RegExp(`(?<![\\w.(])${C}\\s*(<=?|>=?|\\bbetween\\b|\\blike\\s+'x')`, "gi"))) if (!KEY.test(m[2])) put(m[1], m[2], "range");
    for (const m of part.matchAll(new RegExp(`\\b(upper|lower|trim|date|year|month|substr|substring|cast|coalesce|to_char|varchar|char|digits|integer)\\s*\\(\\s*${C}[^()]*\\)\\s*(=|<|>|\\blike\\b|\\bin\\b|\\bbetween\\b)`, "gi"))) notes.push(`${m[1].toUpperCase()}(${m[3]}) nel filtro: un indice normale su ${m[3]} non serve, ci vuole un indice sull'espressione oppure un filtro senza funzione`);
    for (const m of part.matchAll(new RegExp(`${C}\\s+like\\s+'%'`, "gi"))) notes.push(`LIKE che comincia con «%» su ${m[2]}: nessun indice normale lo aiuta`);
  }
  const by = s.match(/\border\s+by\s+(.*?)(?:\b(?:limit|offset|fetch|for)\b|$)/i)?.[1]; if (by) for (const m of by.matchAll(new RegExp(`(?:^|,)\\s*${C}(?![\\w(])`, "g"))) put(m[1], m[2], "order");
  if (/\bselect\s+(\w+\.)?\*/i.test(s)) notes.push("SELECT *: porta tutte le colonne anche se ne servono poche"); const off = Number(s.match(/\boffset\s+(\d+)/i)?.[1]); if (off >= 1000) notes.push(`OFFSET ${off}: il database legge e butta via ${off} righe a ogni pagina`); if (/\bnot\s+in\s*\(\s*select\b/i.test(s)) notes.push("NOT IN con una SELECT dentro: spesso è lento, NOT EXISTS fa la stessa cosa");
  return { tables: list.map(({ as, ...t }) => t), notes: [...new Set(notes)] };
}
export function explained(rows) { // PostgreSQL, EXPLAIN (FORMAT JSON)
  let p = rows; for (let i = 0; i < 6 && p && !p.Plan; i++) p = typeof p === "string" ? JSON.parse(p) : Array.isArray(p) ? p[0] : Object.values(p)[0]; const out = []; if (!p?.Plan) return null;
  (function walk(n) { if (n["Relation Name"]) out.push({ table: n["Relation Name"], how: n["Node Type"], full: /^(Parallel )?Seq Scan$/.test(n["Node Type"]) || undefined, index: n["Index Name"], rows: n["Plan Rows"], filter: clip(tidyFilter(n.Filter ?? n["Index Cond"] ?? ""), 120) }); for (const k of n.Plans ?? []) walk(k); })(p.Plan); return { cost: Math.round(p.Plan["Total Cost"] ?? 0), scans: out };
}
const tidyFilter = (f) => String(f).replace(/'(?:[^']|'')*'/g, "'…'").replace(/\d{5,}/g, "…");
const CATALOG = {
  postgres: [[(l) => `SELECT c.relname AS table_name, CAST(c.reltuples AS bigint) AS row_count FROM pg_class c WHERE lower(c.relname) IN (${l}) AND c.relkind IN ('r', 'p', 'm')`, (l) => `SELECT tablename AS table_name, indexname AS index_name, indexdef AS cols FROM pg_indexes WHERE lower(tablename) IN (${l})`]],
  db2: [[(l) => `SELECT TABNAME AS table_name, CARD AS row_count FROM SYSCAT.TABLES WHERE lower(TABNAME) IN (${l})`, (l) => `SELECT TABNAME AS table_name, INDNAME AS index_name, COLNAMES AS cols FROM SYSCAT.INDEXES WHERE lower(TABNAME) IN (${l})`],
    [(l) => `SELECT NAME AS table_name, CARDF AS row_count FROM SYSIBM.SYSTABLES WHERE lower(NAME) IN (${l})`, (l) => `SELECT I.TBNAME AS table_name, I.NAME AS index_name, K.COLNAME AS cols FROM SYSIBM.SYSINDEXES I JOIN SYSIBM.SYSKEYS K ON K.IXNAME = I.NAME AND K.IXCREATOR = I.CREATOR WHERE lower(I.TBNAME) IN (${l}) ORDER BY I.NAME, K.COLSEQ`],
    [(l) => `SELECT TABLE_NAME AS table_name, NUMBER_ROWS AS row_count FROM QSYS2.SYSTABLESTAT WHERE lower(TABLE_NAME) IN (${l})`, (l) => `SELECT I.TABLE_NAME AS table_name, I.INDEX_NAME AS index_name, K.COLUMN_NAME AS cols FROM QSYS2.SYSINDEXES I JOIN QSYS2.SYSKEYS K ON K.INDEX_NAME = I.INDEX_NAME AND K.INDEX_SCHEMA = I.INDEX_SCHEMA WHERE lower(I.TABLE_NAME) IN (${l}) ORDER BY I.INDEX_NAME, K.ORDINAL_POSITION`]],
};
const colsOf = (s) => { const t = String(s ?? ""), m = t.match(/\bUSING\s+\w+\s*\((.*?)\)(?:\s+(?:INCLUDE|WHERE|WITH|TABLESPACE)\b|$)/i); return (m ? m[1].split(",") : /^[+*-]/.test(t) ? t.split(/[+*-]/) : [t]).map((x) => x.trim().replace(/"/g, "").replace(/\s+(asc|desc|nulls\s+\w+).*$/i, "").toLowerCase()).filter(Boolean); };
export async function slowQuery(root, id, { db, sql }, { tools, context, via, prefer } = {}) {
  const no = readOnlyProblem(sql); if (no) throw new Error(`Solo SELECT: ${no}`); if (!DBS[db]) throw new Error("db: postgres o db2");
  const q = readQuery(sql), seen = loadState(root, id).look?.slow, { one, ...ask } = pick(tools, db, { via, prefer, last: seen?.via }), notes = [...q.notes]; let plan = null, cat = null; if (!one && ask.choose) return ask;
  if (one) {
    if (db === "postgres") try { plan = explained(tableOf(await runSql(one, `EXPLAIN (FORMAT JSON) ${inner(sql)}`, context)).rows); } catch (e) { notes.push(`il database non mi dà il piano di lettura (${clip(e.message, 120)})`); }
    const l = q.tables.map((t) => quote(t.bare)).join(", "); if (l) for (const [a, b] of CATALOG[db]) try { cat = { sizes: tableOf(await runSql(one, a(l), context)).rows, indexes: tableOf(await runSql(one, b(l), context)).rows }; break; } catch { /* another kind of Db2 */ }
    if (!cat) notes.push("non riesco a leggere quali indici ci sono");
  }
  const tables = q.tables.map((t) => {
    const mine = (rows) => (rows ?? []).filter((r) => String(get(r, "table_name")).trim().toLowerCase() === t.bare), n = Number(get(mine(cat?.sizes)[0] ?? {}, "row_count")), ix = new Map(); for (const r of mine(cat?.indexes)) { const k = String(get(r, "index_name")).trim(), c = colsOf(get(r, "cols")); ix.set(k, [...(ix.get(k) ?? []), ...c]); }
    const indexes = [...ix].map(([name, cols]) => ({ name, cols })), scan = plan?.scans.find((s) => s.table.toLowerCase() === t.bare), fixed = t.eq.length ? t.eq : t.range.length ? [] : t.join.slice(0, 1), want = [...fixed, ...t.range.slice(0, 1), ...(t.range.length ? [] : t.order.slice(0, 2))].filter((c, i, a) => a.indexOf(c) === i).slice(0, 4), lead = fixed.length ? fixed : want.slice(0, 1), good = indexes.find((x) => lead.length && x.cols.slice(0, Math.min(lead.length, 2)).every((c) => lead.includes(c)));
    const idea = cat && want.length && !good && !(n >= 0 && n < 1000) && (!scan || scan.full) ? { name: `ix_${t.bare}_${want.join("_")}`.slice(0, 60), cols: want } : null;
    return { name: t.name, rows: Number.isFinite(n) && n >= 0 ? n : undefined, how: scan?.how, full: scan?.full ?? (plan ? undefined : cat ? !good || undefined : undefined), guess: !scan && !!cat || undefined, uses: scan?.index, where: [...t.eq, ...t.range], join: t.join, order: t.order, indexes, idea };
  });
  const out = { db, tables, notes: [...new Set(notes)], cost: plan?.cost, via: one?.id, at: now(), none: ask.none }; saveLook(root, id, { slow: out }); return out;
}
export const formatSlow = (r) => r.choose ? `More than one connection: ${r.choose.join(", ")}. Ask the user which one, then call again with via.` : [r.none ? `No MCP connection for ${r.none}: only what the text of the query says.` : `Read with ${r.via}${r.cost ? `, cost ${r.cost}` : ""}`, ...r.tables.map((t) => `${t.name}${t.rows !== undefined ? ` (${t.rows} rows)` : ""}: ${t.how ?? (t.full ? "probably read whole" : "?")}${t.uses ? ` with ${t.uses}` : ""} · filters ${t.where.join(", ") || "none"}${t.join.length ? ` · joined by ${t.join.join(", ")}` : ""}${t.order.length ? ` · order ${t.order.join(", ")}` : ""}\n  indexes: ${t.indexes.map((i) => `${i.name}(${i.cols.join(", ")})`).join("; ") || "none known"}${t.idea ? `\n  missing: ${t.idea.name}(${t.idea.cols.join(", ")}), to be measured` : ""}`), ...r.notes.map((n) => `~ ${n}`)].join("\n");

// ---------- two tables the user reads and corrects before anybody writes code
//   plan.cases = { id: "CASI", title, inputs: ["Importo"], output: "Sconto", rows: [{ id, in: ["1.000 €"], before: "5%", after: "7%" }] }
//   plan.roles = { id: "RUOLI", roles: ["admin", "operatore"], rows: [{ id, action, api, before: ["admin"], after: ["admin", "operatore"] }] }
export function gridProblems(plan) {
  const out = [], bad = (p, m) => out.push([p, m]), c = plan.cases, r = plan.roles, ids = (l, p) => { const s = new Set(); for (const x of l ?? []) { if (!x?.id || s.has(x.id)) bad(p, "ogni riga vuole un id diverso"); s.add(x?.id); } };
  if (c) { if (c.id !== "CASI") bad("cases/id", "scrivi CASI"); if (!c.inputs?.length || !c.output) bad("cases", "servono inputs (i dati in ingresso) e output (cosa si calcola)"); ids(c.rows, "cases/rows"); for (const x of c.rows ?? []) if (x.in?.length !== c.inputs?.length) bad(`cases/rows/${x.id}/in`, `un valore per ogni ingresso: ${c.inputs?.join(", ")}`); }
  if (r) { if (r.id !== "RUOLI") bad("roles/id", "scrivi RUOLI"); if (!r.roles?.length) bad("roles/roles", "i ruoli"); ids(r.rows, "roles/rows"); for (const x of r.rows ?? []) { if (!x.action) bad(`roles/rows/${x.id}`, "manca action: cosa si può fare, in parole semplici"); for (const k of ["before", "after"]) { const out = Array.isArray(x[k]) ? x[k].filter((y) => !r.roles?.includes(y)) : null; if (!out) bad(`roles/rows/${x.id}/${k}`, "è un elenco di ruoli"); else if (out.length) bad(`roles/rows/${x.id}/${k}`, `non sono in roles/roles: ${out.join(", ")}`); } } }
  return out;
}
const changed = (x) => [...x.before].sort().join() !== [...x.after].sort().join();
export function gridGaps(plan) {
  const out = [], c = plan.cases, r = plan.roles; if (c && (c.rows ?? []).filter((x) => String(x.before ?? "").trim() && String(x.after ?? "").trim()).length < 2) out.push("Servono almeno due casi con il risultato di oggi e quello nuovo");
  if (c && (c.rows ?? []).length > 1 && c.rows.every((x) => x.before === x.after)) out.push("Nei casi il risultato non cambia mai: manca quello che deve cambiare"); if (r && !(r.rows ?? []).some(changed)) out.push("Nella griglia dei permessi non cambia niente"); return out;
}
export const casesText = (c) => `${c.title ?? c.output}\n| ${[...c.inputs, `${c.output} today`, `${c.output} after`].join(" | ")} |\n${c.rows.map((x) => `| ${[...x.in, x.before, x.after].join(" | ")} |${x.note ? ` ${x.note}` : ""}`).join("\n")}`;
export const rolesText = (r) => r.rows.map((x) => `- ${x.action}${x.api ? ` (${x.api})` : ""}: ${changed(x) ? `${x.before.join(", ") || "nobody"} → ${x.after.join(", ") || "nobody"}` : `stays ${x.after.join(", ") || "nobody"}`}`).join("\n");

// ---------- where a new value has to be written: what the steps may touch comes from the search, not from a guess
export function placesOps(plan, res) {
  const ops = []; for (const [repo, list] of Object.entries(Object.groupBy ? Object.groupBy(res.places.filter((p) => p.sure || p.kind === "etichette"), (p) => p.repo) : res.places.filter((p) => p.sure || p.kind === "etichette").reduce((a, p) => ((a[p.repo] ??= []).push(p), a), {}))) {
    const files = [...new Set(list.filter((p) => p.kind !== "database").map((p) => p.file))], code = files.filter((f) => list.some((p) => p.file === f && !p.test)), todos = (plan.todos ?? []).filter((t) => t.repo === repo), main = todos.find((t) => !/e2e|story|changeset|liquibase/i.test(t.text)) ?? todos[0]; if (!main || !files.length) continue;
    ops.push({ op: "set", path: `todos/${main.id}/allowedFiles`, value: [...new Set([...(main.allowedFiles ?? []), ...files])] }, { op: "set", path: `todos/${main.id}/read`, value: [...new Set([...(main.read ?? []), ...code])].slice(0, 25) });
  }
  return ops;
}
