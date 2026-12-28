// The first ten seconds of a pull request: why it exists, what changes, where to start reading, what the team already said about work like
// this. All from code: what is quoted has a source, what nobody wrote is said to be missing.
import path from "node:path";
import { isTest, parseJava as readJava } from "./codeindex.mjs";
import { parseJava as readDtos, parseTypes } from "./contract.mjs";
import { isDbScript, isFix, loadHistory } from "./history.mjs";
import { loadTeam } from "./bootstrap.mjs";
import { changesets, goneAt } from "./pr-checks.mjs";
import { compactCase, similar } from "./similar.mjs";
import { breather, clip } from "./util.mjs";

// ---------- why
const REASON = /\b(perch[eé]|perche'|poich[eé]|dato che|visto che|siccome|altrimenti|affinch[eé]|in modo (da|che)|cos[iì] (che|da)\b|per (evitare|permettere|consentire|poter|non|far|risolvere|correggere|sistemare|rispettare|allinear)|serve (a|per|che)\b|servono?\b|(come )?(richiest|chiest)[oaie] d(a|al|alla|ai|agli|alle|all')\b|come (richiesto|chiesto)|because|so that|so we|in order to|to (avoid|allow|support|fix|prevent|let|enable|comply)|due to|needed (by|for|to)|required (by|for)|(requested|asked) by|as requested|otherwise|instead of)/i;
const JUNK = /^(\s*[-*]\s*\[[ x]\]|#{1,6}\s|<!--|related work items|tipo di modifica|type of change|checklist|screenshots?\b|come testare|how to test|testing|closes?\b|!\[)/i;
const phrases = (text) => String(text ?? "").replace(/<!--[\s\S]*?-->/g, " ").replace(/\r/g, "").replace(/([^\n.:;!?])\n(?!\s*(?:[-*•#]|\d+[.)]|\n|$))/g, "$1 ").split(/\n+/).filter((l) => l.trim() && !JUNK.test(l.trim())).flatMap((l) => l.replace(/^\s*([-*•]|\d+[.)])\s+/, "").split(/(?<=[.!?;])\s+(?=[A-ZÀ-Ú])/)).map((s) => s.trim()).filter((s) => s.length > 14);
const reasonIn = (text) => phrases(text).find((s) => REASON.test(s));
/** → { text, from: "descrizione" | "task" | "commit" } or { text: null, only }: only is the title that is all there is */
export function whyOf({ pr, task, commits = [] }) {
  const said = (text, from) => (text ? { text: clip(text.replace(/`/g, ""), 260), from } : null), own = phrases(pr.description).filter((s) => !commits.some((c) => c.subject === s));
  return said(own.find((s) => REASON.test(s)), "descrizione") ?? said(reasonIn(task?.description), "task") ?? (task?.type === "Bug" ? { ...said(`Corregge un errore: ${task.title}`, "task"), own: true } : null) ?? said(phrases(task?.description)[0], "task") ?? said(commits.map((c) => reasonIn(c.body) ?? (REASON.test(c.subject) ? c.subject : null)).find(Boolean), "commit") ?? { text: null, only: task?.title ?? pr.title };
}
export const whyQuestion = (pr, task) => `Qual è il motivo di questa modifica? ${task ? `Nel task #${task.id} c'è solo «${task.title}»` : "Non è collegata a nessun task"} e nella descrizione non lo trovo: due righe aiutano chi rilegge, e chi la ritroverà tra un anno.`;

// ---------- what changes, in lines: { k, sign: "+" | "-" | "~", text, file, line }
const attr = (s, n) => s.match(new RegExp(`\\b${n}\\s*=\\s*["']([^"']*)`, "i"))?.[1], ATTR = (s, n) => s.match(new RegExp(`^\\s*(?:- )?${n}:\\s*["']?([^"'\\n]+?)["']?\\s*$`, "m"))?.[1];
// What a changeset would undo is not what it does
function doing(body, file) {
  if (/\.xml$/i.test(file)) return body.replace(/<!--[\s\S]*?-->|<rollback\b[^>]*\/>|<rollback\b[\s\S]*?<\/rollback>/g, " "); if (!/\.ya?ml$/i.test(file)) return body;
  const out = []; let at = -1; for (const l of body.split("\n")) { const n = l.search(/\S/); if (n < 0 || l[n] === "#") continue; if (at >= 0 && (n > at || (n === at && l[n] === "-"))) continue; at = /^\s*rollback:/.test(l) ? n : -1; if (at < 0) out.push(l); } return out.join("\n");
}
export function dbFacts(text, file) {
  const body = doing(text.replace(/\r/g, ""), file);
  const out = [], put = (sign, text) => out.push({ sign, text }), col = (t, n, type, must) => `${t}.${n}${type ? ` · ${type}` : ""}${must ? ", obbligatoria" : ""}`;
  if (/\.xml$/i.test(file)) {
    for (const [, op, a, , inner = ""] of body.matchAll(/<(addColumn|createTable|dropColumn|dropTable|renameColumn|renameTable|modifyDataType|addNotNullConstraint|dropNotNullConstraint|createIndex|addUniqueConstraint|addForeignKeyConstraint|addDefaultValue|insert|update|delete|loadData)\b([^>]*?)(\/>|>([\s\S]*?)<\/\1>)/g)) {
      const t = attr(a, "tableName") ?? "", cols = [...inner.matchAll(/<column\b([^>]*?)(?:\/>|>([\s\S]*?)<\/column>)/g)];
      if (op === "addColumn") for (const [, c, more = ""] of cols) put("+", col(t, attr(c, "name"), attr(c, "type"), /nullable\s*=\s*"false"/.test(more)));
      else if (op === "createTable") put("+", `tabella ${t} · ${cols.length} colonne`); else if (op === "dropTable") put("-", `tabella ${t}`); else if (op === "dropColumn") for (const n of cols.length ? cols.map((c) => attr(c[1], "name")) : [attr(a, "columnName")]) put("-", `${t}.${n}`);
      else if (op === "renameColumn") put("~", `${t}.${attr(a, "oldColumnName")} si chiama ${attr(a, "newColumnName")}`); else if (op === "renameTable") put("~", `tabella ${attr(a, "oldTableName")} si chiama ${attr(a, "newTableName")}`); else if (op === "modifyDataType") put("~", `${t}.${attr(a, "columnName")} diventa ${attr(a, "newDataType")}`);
      else if (/NotNull/.test(op)) put("~", `${t}.${attr(a, "columnName")} diventa ${op[0] === "a" ? "obbligatoria" : "facoltativa"}`); else if (op === "createIndex") put("+", `indice su ${t}`); else if (op === "addUniqueConstraint") put("~", `${t}.${attr(a, "columnNames")} non può ripetersi`); else if (op === "addForeignKeyConstraint") put("+", `${attr(a, "baseTableName")}.${attr(a, "baseColumnNames")} rimanda a ${attr(a, "referencedTableName")}`); else if (op === "addDefaultValue") put("~", `${t}.${attr(a, "columnName")} ha un valore di partenza`); else put("~", `cambia i dati di ${t}`);
    }
    for (const m of body.matchAll(/<sql\b[^>]*>([\s\S]*?)<\/sql>/g)) out.push(...sqlFacts(m[1]));
  } else if (/\.ya?ml$/i.test(file)) {
    const l = [...body.matchAll(/^[ \t]*-[ \t]+(addColumn|createTable|dropColumn|dropTable|renameColumn|renameTable|modifyDataType|addNotNullConstraint|dropNotNullConstraint|createIndex|addUniqueConstraint|addForeignKeyConstraint|addDefaultValue|insert|update|delete|loadData|sql|sqlFile):/gm)];
    l.forEach((m, i) => { const s = body.slice(m.index, l[i + 1]?.index), t = ATTR(s, "tableName") ?? "", names = [...s.matchAll(/- column:[\s\S]*?(?=- column:|$)/g)].map((x) => x[0]); if (m[1] === "sql") out.push(...sqlFacts(s)); else if (m[1] === "sqlFile") put("~", `lancia ${path.posix.basename(ATTR(s, "path") ?? "uno script")}`); else if (m[1] === "renameTable") put("~", `tabella ${ATTR(s, "oldTableName")} si chiama ${ATTR(s, "newTableName")}`); else if (m[1] === "addUniqueConstraint") put("~", `${t}.${ATTR(s, "columnNames")} non può ripetersi`); else if (m[1] === "addForeignKeyConstraint") put("+", `${ATTR(s, "baseTableName")}.${ATTR(s, "baseColumnNames")} rimanda a ${ATTR(s, "referencedTableName")}`); else if (m[1] === "addDefaultValue") put("~", `${t}.${ATTR(s, "columnName")} ha un valore di partenza`); else if (m[1] === "addColumn") for (const c of names) put("+", col(t, ATTR(c, "name"), ATTR(c, "type"), /nullable:\s*false/.test(c))); else if (m[1] === "createTable") put("+", `tabella ${t} · ${names.length} colonne`); else if (m[1] === "dropTable") put("-", `tabella ${t}`); else if (m[1] === "dropColumn") put("-", `${t}.${ATTR(s, "columnName") ?? ATTR(s, "name") ?? ""}`); else if (m[1] === "renameColumn") put("~", `${t}.${ATTR(s, "oldColumnName")} si chiama ${ATTR(s, "newColumnName")}`); else if (m[1] === "modifyDataType") put("~", `${t}.${ATTR(s, "columnName")} diventa ${ATTR(s, "newDataType")}`); else if (/NotNull/.test(m[1])) put("~", `${t}.${ATTR(s, "columnName")} diventa ${m[1][0] === "a" ? "obbligatoria" : "facoltativa"}`); else if (m[1] === "createIndex") put("+", `indice su ${t}`); else put("~", `cambia i dati di ${t}`); });
  } else out.push(...sqlFacts(body));
  return out;
}
function sqlFacts(sql) {
  const out = [], N = '"?([\\w.]+)"?', put = (sign, text) => { if (!out.some((x) => x.text === text)) out.push({ sign, text }); }, all = (rx) => sql.replace(/--[^\n]*/g, "").matchAll(new RegExp(rx, "gi")), bare = (t) => t.split(".").at(-1);
  for (const m of all(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${N}`)) put("+", `tabella ${bare(m[1])}`); for (const m of all(`DROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?${N}`)) put("-", `tabella ${bare(m[1])}`);
  for (const m of all(`ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?${N}([^;]*)`)) {
    const t = bare(m[1]); for (const c of m[2].matchAll(/\bADD\s+(?!CONSTRAINT\b|PRIMARY\b|FOREIGN\b|UNIQUE\b|CHECK\b)(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?"?(\w+)"?\s+(\w+(?:\s*\([^)]*\))?)([^,;]*)/gi)) put("+", `${t}.${c[1]} · ${c[2]}${/NOT\s+NULL/i.test(c[3]) ? ", obbligatoria" : ""}`);
    for (const c of m[2].matchAll(/\bDROP\s+(?!CONSTRAINT\b|NOT\b|DEFAULT\b)(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?"?(\w+)"?/gi)) put("-", `${t}.${c[1]}`); for (const c of m[2].matchAll(/\bALTER\s+(?:COLUMN\s+)?"?(\w+)"?\s+(SET|DROP)\s+NOT\s+NULL/gi)) put("~", `${t}.${c[1]} diventa ${/set/i.test(c[2]) ? "obbligatoria" : "facoltativa"}`);
    for (const c of m[2].matchAll(/\bALTER\s+(?:COLUMN\s+)?"?(?!COLUMN\b)(\w+)"?\s+(?:SET\s+DATA\s+)?TYPE\s+(\w+(?:\s*\([^)]*\))?)/gi)) put("~", `${t}.${c[1]} diventa ${c[2]}`);
  }
  for (const [rx, sign, say] of [[`\\bUPDATE\\s+${N}\\s+SET`, "~", "cambia i dati di"], [`\\bDELETE\\s+FROM\\s+${N}`, "-", "cancella righe da"], [`\\bINSERT\\s+INTO\\s+${N}`, "+", "aggiunge righe a"], [`\\bCREATE\\s+(?:UNIQUE\\s+)?INDEX\\s+[\\w."]+\\s+ON\\s+${N}`, "+", "indice su"]]) for (const m of all(rx)) put(sign, `${say} ${bare(m[1])}`);
  return out;
}
const DTO = /(Dto|DTO|Request|Response|VO|Resource)\.java$/, GUARD = /@(?:PreAuthorize|PostAuthorize|Secured|RolesAllowed)\s*\(\s*(.+?)\s*\)\s*$/, plural = (n, a, b) => (n === 1 ? `${n} ${a}` : `${n} ${b}`);
/** renames: from weigh() · delta: the rules that changed, from lookAtPr() · → { facts, more, pairs }: pairs are the fields with a new name */
export async function factsOf({ files, before, after, delta = [] }) {
  const out = [], pairs = [], add = (k, sign, text, f, line) => { if (!out.some((x) => x.k === k && x.sign === sign && x.text === text)) out.push({ k, sign, text, file: f.path, line: line ?? f.at ?? 1 }); };
  const dumb = [], rest = breather(); for (const f of files) {
    await rest(); if (f.group === "auto" || f.binary || !f.lines) continue; const plus = f.lines.filter((l) => l[0] === "+"), minus = f.lines.filter((l) => l[0] === "-"), at = (rx) => plus.find((l) => rx.test(l[2]))?.[1], esc = (s) => s.replace(/[$]/g, "\\$&"), test = f.group === "test";
    if (isDbScript(f.path) && !test) {
      const had = out.length, now = f.kind === "gone" ? "" : await after(f), sets = changesets(now, f.path), was = f.kind ? new Map() : changesets(await before(f), f.path); for (const [id, s] of sets) if (was.get(id)?.body !== s.body) for (const x of dbFacts(s.raw, f.path)) { const old = was.has(id) ? dbFacts(was.get(id).raw, f.path) : []; if (old.some((y) => y.text === x.text)) continue; if (old.some((y) => y.text.split(" · ")[0] === x.text.split(" · ")[0])) x.sign = "~"; const n = x.text.match(/\.(\w+)/)?.[1]; add("db", x.sign, x.text, f, plus.find((l) => l[1] >= s.l && n && l[2].includes(n))?.[1] ?? s.l); } if (!sets.size && f.kind === "new" && /\.sql$/i.test(f.path)) for (const x of sqlFacts(now)) add("db", x.sign, x.text, f);
      if (out.length === had) dumb.push(f); continue; // never silent: a script that is not understood is still a script that changes the database
    }
    if (test) continue;
    if (/\.java$/.test(f.path)) {
      const old = f.kind === "new" ? "" : await before(f), now = f.kind === "gone" ? "" : await after(f);
      if (DTO.test(f.path)) for (const b of f.kind === "gone" ? readDtos(old) : readDtos(now)) {
        const a = f.kind === "gone" ? null : readDtos(old).find((x) => x.name === b.name); if (f.kind === "gone") { add("dato", "-", b.name, f); continue; } if (!a) { add("dato", "+", `${b.name} · ${plural(b.fields.length, "campo", "campi")}`, f, b.l); continue; }
        const A = new Map(a.fields.map((x) => [x.name, x])), B = new Map(b.fields.map((x) => [x.name, x])), fresh = b.fields.filter((x) => !A.has(x.name)), lost = a.fields.filter((x) => !B.has(x.name)), taken = new Set();
        for (const x of lost) { const i = f.lines.findIndex((l) => l[0] === "-" && new RegExp(`\\b${esc(x.own ?? x.name)}\\b`).test(l[2])); let j = i, y = null; while (i >= 0 && f.lines[j] && f.lines[j][0] === "-") j++; for (; i >= 0 && f.lines[j]?.[0] === "+" && !y; j++) y = fresh.find((n) => n.raw === x.raw && !taken.has(n.name) && new RegExp(`\\b${esc(n.own ?? n.name)}\\b`).test(f.lines[j][2])); if (y) { taken.add(y.name); pairs.push([b.name, x.name, y.name]); add("dato", "~", `${b.name}.${x.name} si chiama ${y.name}`, f, y.l); } else add("dato", "-", `${b.name}.${x.name}`, f, goneAt(f, x.own ?? x.name)); }
        for (const y of fresh) if (!taken.has(y.name)) add("dato", "+", `${b.name}.${y.name} · ${y.raw}${y.required ? ", obbligatorio" : ""}`, f, y.l);
        for (const y of b.fields) { const x = A.get(y.name); if (!x) continue; if (x.raw !== y.raw) add("dato", "~", `${b.name}.${y.name}: da ${x.raw} a ${y.raw}`, f, y.l); else if (!!x.required !== !!y.required) add("dato", "~", `${b.name}.${y.name} diventa ${y.required ? "obbligatorio" : "facoltativo"}`, f, y.l); }
      }
      const ends = (t) => { try { return readJava(t).e.filter((e) => e.m && !e.feign); } catch { return []; } }, k = (e) => `${e.m} ${e.u}`, o = ends(old), n = ends(now); for (const e of n) if (!o.some((x) => k(x) === k(e))) add("chiamata", "+", k(e), f, e.l); for (const e of o) if (!n.some((x) => k(x) === k(e))) add("chiamata", "-", k(e), f, goneAt(f, e.u));
      const g = (l) => l.map((x) => [x[2].match(GUARD)?.[1]?.replace(/^"|"$/g, ""), x[1]]).filter((x) => x[0]), was = g(minus), is = g(plus); is.forEach(([t, l], i) => add("permesso", was[i] ? "~" : "+", was[i] ? `${was[i][0]} → ${t}` : t, f, l)); if (!is.length) for (const [t] of was) add("permesso", "-", t, f);
    } else if (/\.[cm]?tsx?$/.test(f.path)) {
      if (!isTest(f.path)) { const a = f.kind === "new" ? [] : parseTypes(await before(f)), b = f.kind === "gone" ? [] : parseTypes(await after(f)); for (const t of b) { const o = a.find((x) => x.name === t.name); if (!o) continue; for (const x of t.fields) if (!o.fields.some((y) => y.name === x.name)) add("dato", "+", `${t.name}.${x.name}`, f, x.l); for (const x of o.fields) if (!t.fields.some((y) => y.name === x.name)) add("dato", "-", `${t.name}.${x.name}`, f, goneAt(f, x.name)); }
        const keys = (l) => l.map((x) => [x[2].match(/^\s*(\w+)\s*:\s*z\s*\./)?.[1], x[1]]).filter((x) => x[0]), kb = keys(plus), ka = keys(minus); if (!f.kind) { for (const [x, l] of kb) if (!ka.some((y) => y[0] === x)) add("dato", "+", `${x}, nello schema zod`, f, l); else add("dato", "~", `${x}, nello schema zod`, f, l); for (const [x] of ka) if (!kb.some((y) => y[0] === x)) add("dato", "-", `${x}, nello schema zod`, f, goneAt(f, x)); } }
      if (/\.tsx$/.test(f.path) && f.kind) add("schermata", f.kind === "new" ? "+" : "-", `${/(^|\/)(pages?|views?|screens?|routes)\//i.test(f.path) ? "pagina" : "componente"} ${path.posix.basename(f.path, ".tsx")}`, f);
    } else if (f.group === "testi" && plus.length) add("testi", "~", plural(plus.length, "testo", "testi"), f, plus[0][1]);
    else if (/(^|\/)package\.json$/.test(f.path)) for (const l of plus) { const m = l[2].match(/^\s*"([@\w./-]+)":\s*"[~^]?(\d[^"]*)"/); if (m && m[1] !== "version") { const w = minus.map((x) => x[2].match(/^\s*"([@\w./-]+)":\s*"[~^]?(\d[^"]*)"/)).find((x) => x?.[1] === m[1]); add("libreria", w ? "~" : "+", `${m[1]} ${w ? `da ${w[2]} a ` : ""}${m[2]}`, f, l[1]); } }
  }
  // the list of the scripts (db.changelog-master) says nothing more, when the scripts are here
  for (const f of dumb) if (!/master/i.test(path.posix.basename(f.path)) || !files.some((x) => x !== f && isDbScript(x.path))) add("db", f.kind === "new" ? "+" : f.kind === "gone" ? "-" : "~", `script ${path.posix.basename(f.path).replace(/\.\w+$/, "")}`, f);
  for (const d of delta) add("regola", d.how === "gone" ? "-" : "~", `«${clip(d.text, 90)}»`, files.find((x) => x.path === d.file) ?? { path: d.file }, d.line);
  const ORDER = ["db", "dato", "chiamata", "permesso", "regola", "schermata", "testi", "libreria"]; out.sort((a, b) => ORDER.indexOf(a.k) - ORDER.indexOf(b.k)); return { facts: out.slice(0, 14), more: Math.max(0, out.length - 14), pairs };
}

// ---------- where to start reading
const WEIGHT = { db: 3, dati: 2.4, logica: 3, chiamate: 2.6, schermate: 1.6, altro: 0.8, testi: 0.2, test: 0.25 };
export function bugsIn(history, repo) { // file → how many times it had to be repaired
  const out = new Map(); for (const c of history?.cases ?? []) if (isFix(c)) for (const x of c.commits ?? []) if (x.repo === repo) for (const f of x.files) out.set(f, (out.get(f) ?? 0) + 1); return out;
}
/** → { files: [{ path, why }], quick, mech }: at most four to read well, how many are quick, how many can be skipped */
export function startFrom({ files, notes = [], uses = [], bugs = new Map() }) {
  const real = files.filter((f) => f.group !== "auto" && !f.mech), mech = files.filter((f) => f.mech && f.group !== "auto").length, list = real.map((f) => {
    const mine = notes.filter((n) => n.file === f.path && n.status !== "no" && !n.gone), fix = mine.filter((n) => n.kind === "fix"), rule = mine.find((n) => /regola/i.test(n.title)), out = Math.max(0, ...uses.filter((u) => u.file === f.path).map((u) => u.out)), b = bugs.get(f.path) ?? bugs.get(f.from) ?? 0, w = WEIGHT[f.group] ?? 1, n = f.real ?? f.add + f.del;
    const score = w * Math.log2(1 + n) + 4 * fix.length + (rule ? 4 : 0) + Math.min(3, mine.length) + (f.group === "test" ? 0 : Math.min(4, out) + Math.min(3, b));
    const why = fix.length ? (fix.length === 1 ? fix[0].title : `${fix.length} cose da sistemare`) : rule ? rule.title : out ? `lo ${out === 1 ? "usa un punto" : `usano ${out} punti`} fuori da questa PR` : b > 1 ? `qui ci sono già state ${b} correzioni` : n > 25 && ["logica", "chiamate", "schermate"].includes(f.group) ? `${n} righe che contano` : f.group === "db" ? (isDbScript(f.path) ? "cambia il database" : "cambia una classe legata a una tabella") : f.group === "dati" ? "cambiano i dati che viaggiano" : `${plural(n, "riga che conta", "righe che contano")}`;
    return { path: f.path, score, why };
  }).sort((a, b) => b.score - a.score);
  const top = list.length <= 3 ? list : list.filter((x, i) => i < 2 || (i < 4 && x.score >= list[0].score * 0.45)); return { files: top.map(({ path: p, why }) => ({ path: p, why })), quick: list.length - top.length, mech };
}

// ---------- what the team already said, or had to repair, in work like this
export function lessonsOf(root, { repo, pr, task, files }) {
  const history = loadHistory(root); if (!history) return []; const mine = new Set([String(task?.id ?? ""), ...(pr.workItems ?? []).map(String)]), names = new Set(files.map((f) => path.posix.basename(f.path)));
  const own = history.cases.filter((c) => (c.ticket && mine.has(String(c.ticket))) || c.prs?.some((p) => p.id === pr.id)).map((c) => c.id), code = files.filter((f) => !["auto", "test", "testi"].includes(f.group)).map((f) => f.path);
  const list = similar(history, { text: [pr.title, task?.title].filter(Boolean).join(" "), more: clip(pr.description, 400), files: code.slice(0, 60), exclude: own, limit: 4, glossary: loadTeam(root)?.glossary }).filter((x) => x.grade !== "tipo").map(compactCase), out = [], seen = new Set();
  const put = (x) => { const k = x.text.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(x); } }, of = (c) => ({ title: c.title, ticket: c.ticket ?? null, url: c.workItem?.url ?? c.prs?.[0]?.url ?? null });
  for (const c of history.cases) if (!own.includes(c.id)) for (const r of c.reviews ?? []) if (r.repo === repo && names.has(r.file)) put({ kind: "said", text: clip(r.text, 240), file: r.file, ...of(c) }); // about these very files first
  out.sort((a, b) => String(b.ticket).localeCompare(String(a.ticket), undefined, { numeric: true })); const first = out.splice(0).slice(0, 3); seen.clear(); first.forEach(put);
  for (const c of list) { if (c.reverted) put({ kind: "back", text: "È stata annullata poco dopo", ...of(c) }); for (const x of (c.fixedBy ?? []).slice(0, 1)) put({ kind: "fixed", text: `Dopo è servita una correzione: ${clip(x.title, 160)}`, ...of(c) }); for (const r of c.reviews ?? []) put({ kind: "said", text: clip(r.text, 240), file: r.file, ...of(c) }); }
  return out.slice(0, 6);
}
