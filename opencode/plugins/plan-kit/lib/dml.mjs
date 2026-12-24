// Cleaning data in a database. The plan says what is wrong and how it becomes right (trim, replace, empty…); the SQL is written
// here, for PostgreSQL and for Db2, never by an agent. plan-kit changes nothing in a database: it prepares four files, counts through
// the team's MCP server (db.mjs) or reads the counts the user pastes, and whoever does it as usual runs the fix.
//
// "data": [{ "id": "B1", "db": "postgres" | "db2", "title": "…", "table": "crm.customer", "key": ["id"], "only": "status = 'A'",
//   "rules": [{ "id": "R1", "text": "Spazi e maiuscole", "column": "email", "fix": ["trim", "lower"] }, …],
//   "leave": [{ "id": "L1", "text": "manca la chiocciola", "column": "email", "where": "email NOT LIKE '%@%'" }] }]
//
// How the fix stays safe: the rows found go first in a table of their own, with the values of before; every UPDATE touches only
// rows that are in there; if they are more than those counted nothing changes, and if something is still wrong at the end it stops.
import fs from "node:fs";
import path from "node:path";
import { loadPlan, loadState, planDir, updateState } from "./store.mjs";
import { now } from "./util.mjs";

export const DBS = { postgres: "PostgreSQL", db2: "Db2" };
const NAME = /^(?:"[^"]{1,63}"|[A-Za-z_][\w$#@]{0,62})$/, TABLE = /^(?:(?:"[^"]{1,63}"|[A-Za-z_][\w$#@]{0,62})\.)?(?:"[^"]{1,63}"|[A-Za-z_][\w$#@]{0,62})$/;
const q = (v) => (v === null ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const list = (v) => [].concat(v ?? []);

// ---------- the known fixes: when a value is wrong, and what it becomes. x: the value so far, so that two fixes can follow each other
const FIX = {
  // Db2 pads the shorter string: there 'a ' = 'a', and only the length tells them apart
  trim: (r, x, db) => ({ where: db === "db2" ? `LENGTH(${x}) <> LENGTH(TRIM(${x}))` : `${x} <> TRIM(${x})`, set: `TRIM(${x})` }),
  lower: (r, x) => ({ where: `${x} <> LOWER(${x})`, set: `LOWER(${x})` }),
  upper: (r, x) => ({ where: `${x} <> UPPER(${x})`, set: `UPPER(${x})` }),
  replace: (r, x, db) => ({ where: db === "db2" ? `LOCATE(${q(r.from)}, ${x}) > 0` : `POSITION(${q(r.from)} IN ${x}) > 0`, set: `REPLACE(${x}, ${q(r.from)}, ${q(r.to ?? "")})` }),
  clear: (r, x) => ({ where: `${x} IN (${list(r.values).map(q).join(", ")})`, set: "NULL" }),
  fill: (r, x) => ({ where: r.where ? `(${r.where})` : `${x} IS NULL`, set: r.expr ?? q(r.value) }),
  map: (r, x) => ({ where: `${x} IN (${Object.keys(r.values ?? {}).map(q).join(", ")})`, set: `CASE ${x} ${Object.entries(r.values ?? {}).map(([a, b]) => `WHEN ${q(a)} THEN ${q(b)}`).join(" ")} ELSE ${x} END` }),
  custom: (r) => ({ where: `(${r.where})`, set: r.expr }),
};
// → { where, set } of a rule, all its fixes together
function ruleSql(r, db) { let x = r.column; const wheres = []; for (const f of list(r.fix)) { const s = FIX[f](r, r.column, db); wheres.push(s.where); x = FIX[f](r, x, db).set; } return { where: wheres.length > 1 ? `(${wheres.join(" OR ")})` : wheres[0], set: x }; }

// ---------- checks. A piece of SQL written by an agent is only a condition or a value: it cannot be a statement.
export function pieceProblem(s) {
  const t = String(s ?? ""); if (!t.trim()) return "vuoto";
  const bare = t.replace(/'(?:[^']|'')*'/g, "''"); if (/'/.test(bare.replace(/''/g, ""))) return "un apice non è chiuso";
  if (/;|--|\/\*/.test(bare)) return "niente «;» né commenti";
  if (/\b(insert|update|delete|merge|drop|alter|create|truncate|grant|revoke|call|execute|exec|commit|rollback|copy|begin|do|into)\b/i.test(bare)) return "è una condizione o un valore, non un comando";
  let d = 0; for (const c of bare) { if (c === "(") d++; else if (c === ")" && --d < 0) break; } return d ? "parentesi non chiuse" : null;
}
const always = (s) => /^\(*\s*(1\s*=\s*1|true|0\s*=\s*0|'(.*)'\s*=\s*'\2')\s*\)*$/i.test(String(s)) || /\bor\s+(1\s*=\s*1|true)\b/i.test(String(s));
// → [[path, message]]
export function dataProblems(plan) {
  const out = [], bad = (p, m) => out.push([p, m]);
  for (const b of plan.data ?? []) {
    const p = `data/${b.id}`, ids = new Set();
    if (!DBS[b.db]) bad(`${p}/db`, "postgres | db2");
    if (!TABLE.test(b.table ?? "")) bad(`${p}/table`, "nome di una tabella, con lo schema se serve");
    if (!list(b.key).length || list(b.key).some((k) => !NAME.test(k))) bad(`${p}/key`, "le colonne della chiave: servono a tornare indietro");
    if (b.only !== undefined && (pieceProblem(b.only) || always(b.only))) bad(`${p}/only`, pieceProblem(b.only) ?? "vale per tutte le righe: toglilo");
    if (!b.rules?.length) bad(`${p}/rules`, "serve almeno una regola");
    for (const r of [...(b.rules ?? []), ...(b.leave ?? [])]) {
      const at = `${p}/${(b.rules ?? []).includes(r) ? "rules" : "leave"}/${r.id}`; if (!r.id || !/^\w{1,12}$/.test(r.id) || ids.has(r.id)) bad(at, "id breve e diverso dagli altri"); ids.add(r.id);
      if (!r.text) bad(at, "manca text: cosa non va, in parole semplici");
      if (!NAME.test(r.column ?? "")) bad(`${at}/column`, "nome della colonna");
      if ((b.leave ?? []).includes(r)) { const no = pieceProblem(r.where); if (no) bad(`${at}/where`, no); continue; }
      if (list(b.key).includes(r.column)) bad(`${at}/column`, "la chiave non si corregge così: serve a ritrovare la riga");
      const fixes = list(r.fix); if (!fixes.length || fixes.some((f) => !FIX[f])) { bad(`${at}/fix`, Object.keys(FIX).join(" | ")); continue; }
      if (fixes.length > 1 && fixes.some((f) => !["trim", "lower", "upper", "replace"].includes(f))) bad(`${at}/fix`, "insieme vanno solo trim, lower, upper e replace");
      if (fixes.includes("replace") && !r.from) bad(`${at}/from`, "cosa sostituire");
      if (fixes.includes("replace") && r.from && String(r.to ?? "").includes(r.from)) bad(`${at}/to`, "contiene quello che deve sparire: non finirebbe mai");
      if (fixes.includes("clear") && !list(r.values).length) bad(`${at}/values`, "i valori da svuotare");
      if (fixes.includes("map") && !Object.keys(r.values ?? {}).length) bad(`${at}/values`, "{ vecchio: nuovo }");
      if (fixes.includes("fill") && r.value === undefined && !r.expr) bad(`${at}/value`, "cosa scrivere (value, oppure expr)");
      if (fixes.includes("custom") && (!r.where || !r.expr)) bad(at, "custom vuole where ed expr");
      for (const k of ["where", "expr"]) if (r[k] !== undefined) { const no = pieceProblem(r[k]); if (no) bad(`${at}/${k}`, no); else if (k === "where" && always(r[k])) bad(`${at}/${k}`, "prende tutte le righe: serve una condizione vera"); }
      // The trap of Db2: it finds nothing, and says nothing
      if (b.db === "db2") for (const k of ["where", "expr"]) if (/(<>|!=|=)\s*(R|L)?TRIM\s*\(/i.test(r[k] ?? "") || /TRIM\s*\([^)]*\)\s*(<>|!=|=)/i.test(r[k] ?? "")) bad(`${at}/${k}`, "in Db2 gli spazi in fondo non contano nei confronti: usa fix \"trim\", oppure confronta LENGTH()");
      // A rule reads what the others have not changed yet: the values it writes must not come from a column already corrected
      const before = (b.rules ?? []).slice(0, (b.rules ?? []).indexOf(r)).find((o) => o.column !== r.column && NAME.test(o.column ?? "") && new RegExp(`(^|[^\\w"])${o.column.replace(/[$"]/g, "\\$&")}(?![\\w"])`, "i").test(String(r.expr ?? "").replace(/'(?:[^']|'')*'/g, "")));
      if (before) bad(`${at}/expr`, `usa ${before.column}, che ${before.id} cambia prima: metti questa regola prima di ${before.id}`);
      if (b.db === "db2" && /::|\bILIKE\b|~/i.test(`${r.where ?? ""} ${r.expr ?? ""}`)) bad(at, "::, ILIKE e ~ sono di PostgreSQL");
    }
  }
  return out;
}

// ---------- the four files
export function dataScripts(plan, b, { max = null } = {}) {
  const pg = b.db === "postgres", T = b.table, key = list(b.key), rules = (b.rules ?? []).map((r) => ({ ...r, ...ruleSql(r, b.db), where0: r.where })), cols = [...new Set(rules.map((r) => r.column))];
  const schema = T.includes(".") ? T.slice(0, T.lastIndexOf(".") + 1) : "", tag = `${plan.id}_${b.id}`.toLowerCase().replace(/\W+/g, "_").slice(0, 40), B = `${schema}bonifica_${tag}`;
  const only = b.only ? `(${b.only}) AND ` : "", any = rules.map((r) => r.where).join("\n    OR "), where = `${only}(${any})`, same = (a, c) => key.map((k) => `${a}.${k} = ${c}.${k}`).join(" AND ");
  const inB = `EXISTS (SELECT 1 FROM ${B} b WHERE ${same("b", "t")})`, text = (x) => `COALESCE(CAST(${x} AS VARCHAR(200)), 'NULL')`, pair = (r) => `MIN('[' || ${text(r.column)} || '] -> [' || ${text(r.set)} || ']')`;
  const prima = (c) => `${c.replace(/"/g, "")}_prima`.slice(0, 63), dopo = (c) => `${c.replace(/"/g, "")}_dopo`.slice(0, 63);
  // A condition that looks at more than its own column is remembered as it was at the start: another rule may change what it looks at
  const flag = (r) => (r.where0 ? `regola_${r.id.toLowerCase()}` : null), flags = rules.filter(flag).map((r) => `CASE WHEN ${only}${r.where} THEN 1 ELSE 0 END AS ${flag(r)}`);
  const head = (what, more = []) => [`-- ${what}`, `-- Piano ${plan.id} · ${String(b.title ?? T).replace(/[\r\n;]+/g, " ")} · ${DBS[b.db]} · tabella ${T}`, ...more.map((x) => `-- ${x}`), ""].join("\n");
  const left = (b.leave ?? []).map((l) => ({ ...l, cond: `${only}(${l.where}) AND CASE WHEN ${rules.map((r) => r.where).join(" OR ")} THEN 1 ELSE 0 END = 0` }));

  const search = [head("CERCA: conta e basta, non cambia niente", ["Se la lanci a mano, incolla il risultato nella pagina del piano."]),
    [...rules.map((r) => `SELECT '${r.id}' AS regola, COUNT(*) AS righe, ${pair(r)} AS esempio FROM ${T} WHERE ${only}${r.where}`),
      ...left.map((l) => `SELECT '${l.id}', COUNT(*), MIN('[' || ${text(l.column)} || ']') FROM ${T} WHERE ${l.cond}`),
      `SELECT 'DA_CORREGGERE', COUNT(*), CAST(NULL AS VARCHAR(200)) FROM ${T} WHERE ${where}`,
      `SELECT 'IN_TABELLA', COUNT(*), CAST(NULL AS VARCHAR(200)) FROM ${T}`].join("\nUNION ALL\n") + ";\n"].join("\n");
  const rows = (r) => `SELECT ${key.join(", ")}, ${r.column} AS prima, ${r.set} AS dopo\nFROM   ${T}\nWHERE  ${only}${r.where}\nORDER  BY ${key.join(", ")};\n`;
  const leftRows = (l) => `SELECT ${key.join(", ")}, ${l.column}\nFROM   ${T}\nWHERE  ${l.cond}\nORDER  BY ${key.join(", ")};\n`;

  const limit = Number.isInteger(max) ? max : 0, few = Number.isInteger(max) ? "" : " (nessun conteggio: così si ferma sempre)";
  // Stops the script. In Db2 with RAISE_ERROR: no blocks, no special terminator, the same on every Db2.
  const stopIf = (count, over, code, msg) => pg
    ? `DO $$\nBEGIN\n  IF (${count}) > ${over} THEN RAISE EXCEPTION '${msg}'; END IF;\nEND $$;`
    : `SELECT CASE WHEN n > ${over} THEN RAISE_ERROR('${code}', '${msg}') ELSE 0 END AS controllo\nFROM  (${count}) x (n);`;
  const enough = `(SELECT COUNT(*) FROM ${B}) <= ${limit}`;
  const how = pg ? ["Si ferma al primo errore e non lascia niente a metà:", `  psql -v ON_ERROR_STOP=1 -f ${fileName(b, "correggi")}`]
    : ["Senza commit automatico, e fermandosi al primo errore:", `  db2 +c -s -tvf ${fileName(b, "correggi")}`, "Se si ferma, il comando SUBITO dopo è:  db2 rollback   (qualunque altro confermerebbe quello che è rimasto a metà)", "In DBeaver: commit manuale, e rollback se si ferma."];
  const taken = `SELECT ${[...key, ...cols.flatMap((c) => [`${c} AS ${prima(c)}`, `${c} AS ${dopo(c)}`]), ...flags].join(", ")}\nFROM   ${T}\nWHERE  ${where}`;
  const fix = [head(`CORREGGI: al massimo ${limit} righe${few}`, how), ...(pg ? ["BEGIN;\n"] : []),
    "-- 1. Le righe da correggere, con i valori di prima. Se la tabella c'è già lo script è già stato lanciato: si ferma qui.",
    pg ? `CREATE TABLE ${B} AS\n${taken};` : `CREATE TABLE ${B} AS (\n${taken}\n) WITH NO DATA;\nINSERT INTO ${B}\n${taken};`, "",
    "-- 2. Se sono più di quelle contate, si ferma", stopIf(`SELECT COUNT(*) FROM ${B}`, limit, "75001", `Piu di ${limit} righe: non cambio niente, ripeti la ricerca`), "",
    "-- 3. La correzione, solo su quelle righe",
    ...rules.map((r) => `UPDATE ${T} AS t SET ${r.column} = ${r.set}\nWHERE  ${inB} AND ${enough}\n  AND  ${flag(r) ? `((${only}${r.where})\n    OR EXISTS (SELECT 1 FROM ${B} b WHERE ${same("b", "t")} AND b.${flag(r)} = 1 AND (b.${prima(r.column)} = t.${r.column} OR (b.${prima(r.column)} IS NULL AND t.${r.column} IS NULL))))` : `${only}${r.where}`};`), "",
    "-- 4. I valori scritti, per poter tornare indietro senza toccare chi nel frattempo è cambiato",
    `UPDATE ${B} AS b SET ${cols.map((c) => `${dopo(c)} = (SELECT t.${c} FROM ${T} t WHERE ${same("t", "b")})`).join(",\n  ")};`, "",
    "-- 5. Se qualcosa è ancora sbagliato, si ferma prima di confermare",
    stopIf(`SELECT COUNT(*) FROM ${T} t WHERE ${inB} AND ${where}`, 0, "75002", "Restano righe sbagliate dopo la correzione: annulla tutto"), "",
    `COMMIT;`, ""].join("\n");
  const check = [head("VERIFICA: da_correggere deve dare 0", []),
    `SELECT 'da_correggere' AS cosa, COUNT(*) AS righe FROM ${T} WHERE ${where}\nUNION ALL\nSELECT 'corrette', COUNT(*) FROM ${B};\n`].join("\n");
  const back = [head("TORNA INDIETRO: rimette i valori di prima", ["Lascia stare le righe che qualcuno ha cambiato dopo la correzione.", ...(pg ? [`  psql -v ON_ERROR_STOP=1 -f ${fileName(b, "torna-indietro")}`] : [`  db2 +c -s -tvf ${fileName(b, "torna-indietro")}`])]), ...(pg ? ["BEGIN;\n"] : []),
    ...cols.map((c) => `UPDATE ${T} AS t SET ${c} = (SELECT b.${prima(c)} FROM ${B} b WHERE ${same("b", "t")})\nWHERE  EXISTS (SELECT 1 FROM ${B} b WHERE ${same("b", "t")}\n               AND (t.${c} = b.${dopo(c)} OR (t.${c} IS NULL AND b.${dopo(c)} IS NULL)));`),
    `COMMIT;`, "", `-- Quando sei sicuro che non serve più: DROP TABLE ${B}`, ""].join("\n");
  // Accents in the values: a file is UTF-8, a Windows terminal is not
  const accents = /[^\x00-\x7f]/.test([search, fix].join("\n").replace(/^--.*$/gm, ""));
  const enc = (x) => (!accents ? x : pg ? x.replace(/^(?!--)/m, "SET client_encoding = 'UTF8';\n") : x.replace(/^(?!--)/m, "-- Ci sono lettere accentate: da un terminale Windows prima fai  set DB2CODEPAGE=1208\n"));
  return { cerca: enc(search), correggi: enc(fix), verifica: enc(check), "torna-indietro": enc(back), elenco: Object.fromEntries([...rules.map((r) => [r.id, rows(r)]), ...left.map((l) => [l.id, leftRows(l)])]), copia: B };
}

// ---------- the counts the user pastes, from any client: tabs, commas, semicolons, pipes, or the columns of a terminal
// What is kept of an example is its shape (" Xxxxx@XXXX.xx"): real people's data stays out of the plan. Values the plan already has are shown.
export function cover(b, r, v) {
  const known = [...list(r?.values && typeof r.values === "object" && !Array.isArray(r.values) ? Object.entries(r.values).flat() : r?.values), r?.value, "NULL"].map(String);
  return known.includes(v) ? v : v.replace(/\p{Lu}/gu, "X").replace(/\p{L}/gu, (c) => (c === "X" ? "X" : "x")).replace(/\d/g, "0").slice(0, 60);
}
export function readCounts(b, text) {
  const got = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = line.match(/^[\s|"']*([A-Za-z_]\w*)["']?\s*[\t|,; ]\s*["']?(\d[\d.' ]*?)["']?\s*(?:[\t|,; ]\s*(.*?))?[\s|]*$/); if (!m) continue;
    got.push([m[1], Number(m[2].replace(/\D/g, "")), (m[3] ?? "").trim().replace(/^"(.*)"$/s, "$1").replace(/""/g, '"')]);
  }
  return countsFrom(b, got);
}
// list: [rule, how many, example]
export function countsFrom(b, list) {
  const want = [...[...(b.rules ?? []), ...(b.leave ?? [])].map((r) => r.id), "DA_CORREGGERE", "IN_TABELLA"], rows = {};
  for (const [name, n, example] of list) {
    const id = want.find((x) => x.toLowerCase() === String(name).toLowerCase()); if (!id) continue;
    const ex = String(example ?? "").match(/^\[(.*?)\](?: -> \[(.*)\])?$/s);
    const rule = [...(b.rules ?? []), ...(b.leave ?? [])].find((r) => r.id === id);
    rows[id] = { n, ...(ex ? { before: cover(b, rule, ex[1]), ...(ex[2] !== undefined ? { after: cover(b, rule, ex[2]) } : {}) } : {}) };
  }
  const miss = want.filter((x) => !rows[x]); if (miss.length) throw new Error(miss.length === want.length ? "Non riconosco il risultato: incolla tutte le righe che dà la ricerca, colonne «regola», «righe» ed «esempio»." : `Mancano delle righe: ${miss.join(", ")}`);
  return { rows, found: rows.DA_CORREGGERE.n, total: rows.IN_TABELLA.n };
}
// counts: the pasted text, or what db.mjs already read; via: the connection that counted
export function saveCounts(root, id, bid, counts, { via } = {}) {
  const plan = loadPlan(root, id), b = (plan.data ?? []).find((x) => x.id === bid); if (!b) throw new Error(`bonifica ${bid} sconosciuta`);
  const res = { ...(typeof counts === "string" ? readCounts(b, counts) : counts), ...(via ? { via } : {}), at: now(), for: JSON.stringify([b.db, b.table, b.only, b.rules, b.leave]) };
  updateState(root, id, (s) => { s.data = { ...s.data, [bid]: res }; }); writeData(root, id); return res;
}
const countsOf = (state, b) => { const c = state.data?.[b.id]; return c && c.for === JSON.stringify([b.db, b.table, b.only, b.rules, b.leave]) ? c : null; }; // counted with other rules: count again
const PARTS = ["cerca", "correggi", "verifica", "torna-indietro"], fileName = (b, part) => `${b.id}-${PARTS.indexOf(part) + 1}-${part}.sql`;
export const dataDir = (root, id) => path.join(planDir(root, id), "dati");
export function dataView(root, plan, state) {
  return (plan.data ?? []).map((b) => { const c = countsOf(state, b); let sql = null; try { sql = dataScripts(plan, b, { max: c ? c.found : null }); } catch { /* the plan says what is wrong */ } return { id: b.id, title: b.title ?? b.table, db: DBS[b.db], table: b.table, rules: (b.rules ?? []).map((r) => ({ id: r.id, text: r.text })), leave: (b.leave ?? []).map((l) => ({ id: l.id, text: l.text })), counts: c ? { rows: c.rows, found: c.found, total: c.total, at: c.at, via: c.via } : null, sql }; });
}
// The files, beside the plan. Written again when the counts change.
export function writeData(root, id) {
  const plan = loadPlan(root, id), state = loadState(root, id), files = []; if (!plan.data?.length && !fs.existsSync(dataDir(root, id))) return files; if (dataProblems(plan).length) return files; plan.data ??= [];
  fs.mkdirSync(dataDir(root, id), { recursive: true });
  // An operation taken out of the plan: its scripts must not look ready to run
  for (const f of fs.readdirSync(dataDir(root, id))) { const m = /^(\w+)-\d-[a-z-]+\.sql$/.exec(f); if (m && !plan.data.some((b) => b.id === m[1])) fs.writeFileSync(path.join(dataDir(root, id), f), "-- Questa bonifica non è più nel piano\n"); }
  for (const b of plan.data) { const c = countsOf(state, b), s = dataScripts(plan, b, { max: c ? c.found : null }); for (const p of PARTS) { const f = path.join(dataDir(root, id), fileName(b, p)); fs.writeFileSync(f, s[p]); files.push(f); } }
  return files;
}
