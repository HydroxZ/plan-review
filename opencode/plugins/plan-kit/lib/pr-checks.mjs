// What code can say about a pull request without a model: the order to read it in, the mistakes that always look the same,
// and which contracts really change. A note here is a fact with a line, never an opinion.
//
// note: { id, kind: fix | ask | idea, title, text, comment, file, line, code, by: code | agent | me, status: open | keep | no }
import { categoriesOf, isDbScript } from "./history.mjs";
import { rulesDelta, rulesIn } from "./rulekeep.mjs";
import { isTest, parseJava as readJava } from "./codeindex.mjs";
import { parseJava as readDtos } from "./contract.mjs";
import { dull } from "./steps.mjs";
import { breather, clip, hash } from "./util.mjs";

// ---------- the order: from the database to the screen, as the data goes. Tests after what they test, generated files last.
export const GROUPS = { db: "Database", dati: "Dati che viaggiano", logica: "Logica", chiamate: "Chiamate", schermate: "Schermate", testi: "Testi", test: "Test", altro: "Configurazione e altro", mech: "Solo rinomine, import e simili", auto: "Generati, si possono saltare" };
const ORDER = Object.keys(GROUPS);
export function groupOf(f) {
  const c = categoriesOf(f), has = (...n) => n.some((x) => c.includes(x));
  if (dull(f)) return "auto";
  if (isTest(f) || has("test BE", "test FE", "e2e", "mock MSW", "stories")) return "test";
  if (isDbScript(f)) return "db";
  if (has("i18n") || /messages(_\w+)?\.properties$/.test(f)) return "testi";
  if (has("DTO", "spec OpenAPI") || /(^|\/)(types?|schemas?|models?|contracts?)\/[^/]+\.ts$|\.(types?|schema)\.ts$/i.test(f)) return "dati";
  if (has("entità JPA")) return "db";
  if (has("controller", "client API FE") || /(Client|Resource|Endpoint)\.java$/.test(f)) return "chiamate";
  if (/\.(tsx|jsx|css|scss|less|html|vue)$/i.test(f)) return "schermate";
  if (/\.(java|kt|groovy|[cm]?[jt]s)$/i.test(f) && !/(^|\/)[^/]*\.config\.[cm]?[jt]s$/.test(f)) return "logica";
  return "altro";
}
export const inOrder = (files) => files.map((f) => ({ ...f, group: f.binary ? "auto" : groupOf(f.path) })).sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group) || a.path.localeCompare(b.path));

// body: to compare two versions, spaces do not count · raw: to read what it does, in yaml and sql the lines count
// ---------- changesets: one that already ran must not change, or Liquibase stops wherever it already passed
export function changesets(text, file) {
  const out = new Map(), t = text.replace(/\r/g, ""), at = (i) => t.slice(0, i).split("\n").length, put = (id, body, i) => { if (id && !/runOnChange["']?\s*[:=]\s*["']?true/i.test(body)) out.set(id, { body: body.replace(/<!--[\s\S]*?-->/g, "").replace(/\s+/g, " ").replace(/ ?([<>]) ?/g, "$1").trim(), raw: body, l: at(i) }); };
  if (/\.xml$/i.test(file)) for (const m of t.matchAll(/<changeSet\b([^>]*)>([\s\S]*?)<\/changeSet>/g)) put(m[1].match(/\bid\s*=\s*["']([^"']+)/)?.[1], `${m[1]}>${m[2]}<`, m.index);
  else if (/\.ya?ml$/i.test(file)) { const l = [...t.matchAll(/^[ \t]*- changeSet:.*$/gm)]; l.forEach((m, i) => { const body = t.slice(m.index, l[i + 1]?.index); put(body.match(/^\s*id:\s*["']?([^\s"']+)/m)?.[1], body, m.index); }); }
  else if (/\.sql$/i.test(file)) { const l = [...t.matchAll(/^--\s*changeset\s+(\S+)/gim)]; l.forEach((m, i) => put(m[1], t.slice(m.index, l[i + 1]?.index), m.index)); }
  return out;
}
// A new column that is mandatory, on a table that already has rows, with no starting value.
function emptyColumn(body, file) {
  if (/\.xml$/i.test(file)) return [...body.matchAll(/<addColumn\b[\s\S]*?<\/addColumn>/g)].flatMap((a) => [...a[0].matchAll(/<column\b([^>]*?)(\/>|>([\s\S]*?)<\/column>)/g)]).find((c) => /nullable\s*=\s*"false"/.test(c[3] ?? "") && !/default/i.test(c[1]))?.[1].match(/name\s*=\s*"([^"]+)/)?.[1];
  if (/\.ya?ml$/i.test(file)) return /- addColumn:/.test(body) && /nullable:\s*false/.test(body) && !/default\w*:/i.test(body) ? body.match(/- column:[\s\S]*?\bname:\s*["']?([\w]+)/)?.[1] : null;
  return body.match(/\bADD\s+(?!CONSTRAINT\b|PRIMARY\b|FOREIGN\b|UNIQUE\b|CHECK\b|INDEX\b|PARTITION\b)(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?"?(\w+)"?\s+(?=[^;,]*\bNOT\s+NULL\b)(?![^;,]*\bDEFAULT\b)[^;,]+/i)?.[1];
}

// Something that is gone has no line of its own any more: the one that took its place, else the first that changes
export function goneAt(f, word) {
  const w = String(word ?? "").split("/").filter((x) => /^\w+$/.test(x)).at(-1), l = f.lines ?? [], i = w ? l.findIndex((x) => x[0] === "-" && new RegExp(`(?<![\\w$])${w}(?![\\w$])`).test(x[2])) : -1;
  return i < 0 ? f.at ?? 1 : l.slice(i).find((x) => x[1] && x[0] !== "@")?.[1] ?? l.slice(0, i).findLast((x) => x[1])?.[1] ?? f.at ?? 1;
}
// ---------- what was left behind
const LEFT = [
  [/^(<{7}|>{7}|={7})(\s|$)/, "fix", "È rimasto un conflitto non risolto", "Ci sono ancora i segni di un merge a metà.", "all"],
  [/\b(describe|it|test|context)\.only\(/, "fix", "Gli altri test non partono", "Con «.only» gira solo questo test: tutti gli altri vengono saltati senza dirlo.", "test"],
  [/^\s*(debugger\b|.*\bbinding\.pry\b)/, "fix", "È rimasto un «debugger»", "Ferma il browser a chi ha gli strumenti di sviluppo aperti.", "code"],
  [/(^|[^\w.])(xit|xdescribe|(it|test|describe)\.skip)\(|^\s*@(Disabled|Ignore)\b/, "ask", "Un test è stato spento", "Così il controllo che faceva non c'è più.", "test"],
  [/\bprintStackTrace\(\)|\bSystem\.(out|err)\.print/, "ask", "Una stampa al posto del log", "In produzione non finisce nei log che guardate.", "code"],
  [/\bconsole\.(log|debug|table)\(/, "idea", "È rimasto un «console.log»", "Di solito serve solo mentre si prova.", "code"],
];
const SECRET = /\b(pass(word|wd)?|secret|token|api[_-]?key|client[_-]?secret)\b["']?\s*[:=]\s*["'](?![^"']*(\$\{|\{\{|<|\*{3}|changeme|example|xxx))[^"'\s]{8,}["']/i;
export const say = (kind, title, text, file, line, code, comment) => ({ id: `C${hash([title, file, clip(String(code ?? "").trim(), 200)]).slice(0, 7)}`, by: "code", status: "open", kind, title, text, file, line, code: code && clip(code.trim(), 200), comment });

/**
 * files: [{ path, from, kind, group, lines: [[sign, line, text]] }] · before(f), after(f): the text of a file on the two sides
 * rules: the business rules of the repo · → { notes, scope, delta }: scope is what blast.mjs has to look for, delta the rules that changed
 */
export async function lookAtPr({ repo, files, before, after, rules = [] }) {
  const notes = [], add = (...x) => { const n = say(...x); if (!notes.some((y) => y.id === n.id)) notes.push(n); }, code = files.filter((f) => f.group !== "auto" && f.lines?.length);
  const scope = { blast: [], known: [] }, plus = (f) => f.lines.filter((l) => l[0] === "+");
  const rest = breather(); for (const f of code) {
    await rest(); const test = f.group === "test", count = {};
    for (const [, n, text] of plus(f)) for (const [rx, kind, title, why, where] of LEFT) if (rx.test(text) && (where === "all" || (where === "test") === test) && !(count[title] >= 1)) { count[title] = 1; add(kind, title, why, f.path, n, text, kind === "fix" ? `${title}: da togliere prima del merge.` : `${title}: è voluto?`); }
    if (!test) for (const [, n, text] of plus(f)) if (SECRET.test(text)) { add("fix", "Sembra una password scritta nel codice", "Resta nella storia di git anche dopo averla tolta: va messa tra i segreti e cambiata.", f.path, n, "", "Qui c'è una credenziale in chiaro: spostiamola tra i segreti e cambiamola, perché nella storia di git resta."); break; }
    // a line that holds a business rule the team confirmed
    for (const r of rules) if (r.code && r.repo === repo && r.file === f.path && f.lines.some((l) => l[0] === "-" && l[2].trim() === String(r.code).replace(/…$/, ""))) add("ask", "Qui cambia una regola di business", `La riga di prima diceva: «${r.text}».`, f.path, f.at ?? 1, r.code, `Questa riga conteneva una regola: «${r.text}». Il cambiamento è voluto?`);
    if (isDbScript(f.path) && f.kind !== "gone") {
      const now = await after(f), sets = changesets(now, f.path), was = f.kind === "new" ? new Map() : changesets(await before(f), f.path);
      for (const [id, s] of sets) {
        const old = was.get(id), line = plus(f).find((l) => l[1] >= s.l)?.[1] ?? s.l;
        if (old && old.body !== s.body) add("fix", `Cambia una modifica al database già pubblicata («${id}»)`, "Dove è già passata, Liquibase si accorge che è diversa e si ferma all'avvio. Serve un changeset nuovo.", f.path, line, id, `Il changeset «${id}» c'era già: dove è già stato eseguito, Liquibase si ferma per il checksum diverso. Meglio lasciarlo com'era e aggiungerne uno nuovo.`);
        const col = !old && emptyColumn(s.body, f.path);
        if (col) add("fix", `La colonna «${col}» nasce obbligatoria senza un valore`, "Sulle tabelle che hanno già righe lo script fallisce.", f.path, plus(f).find((l) => l[1] >= s.l && l[2].includes(col))?.[1] ?? line, id, `«${col}» è obbligatoria ma non ha un valore di partenza: su una tabella che ha già righe lo script fallisce. Servono un valore di default, oppure tre passi: colonna facoltativa, riempimento, vincolo.`);
      }
      if (!sets.size && !was.size && /\.sql$/i.test(f.path) && !f.kind) add("ask", "Cambia uno script SQL che c'era già", "Se è già stato eseguito, la modifica non arriva a quei database, oppure Liquibase si ferma.", f.path, f.at ?? 1, f.path, "Questo script c'era già: se è già passato in qualche ambiente, lì la modifica non arriva. È il caso di farne uno nuovo?");
    }
    // the contracts, field by field
    if (/\.java$/.test(f.path) && !test) {
      const old = f.kind === "new" ? "" : await before(f), now = f.kind === "gone" ? "" : await after(f);
      if (/(Dto|DTO|Request|Response|VO|Resource)\.java$/.test(f.path)) for (const a of readDtos(old)) {
        const b = readDtos(now).find((x) => x.name === a.name) ?? { fields: [] }, by = new Map(b.fields.map((x) => [x.name, x])), had = new Set(a.fields.map((x) => x.name)); scope.known.push(a.name);
        for (const x of a.fields) { const y = by.get(x.name); if (!y) scope.blast.push({ dto: a.name, field: x.name, change: "gone", at: f.path, line: goneAt(f, x.own ?? x.name) }); else if (y.raw !== x.raw) scope.blast.push({ dto: a.name, field: x.name, change: "type", from: x.raw, to: y.raw, at: f.path, line: y.l }); else if (y.required && !x.required) scope.blast.push({ dto: a.name, field: x.name, change: "required", at: f.path, line: y.l }); }
        for (const y of b.fields) if (!had.has(y.name)) scope.blast.push({ dto: a.name, field: y.name, change: y.required ? "required" : "new", fresh: true, at: f.path, line: y.l });
      }
      const ends = (t) => { try { return readJava(t).e.filter((e) => e.m && !e.feign); } catch { return []; } }, was = ends(old), is = ends(now), k = (e) => `${e.m} ${e.u}`;
      for (const e of was) if (!is.some((x) => k(x) === k(e))) scope.blast.push({ endpoint: k(e), change: "gone", at: f.path, line: goneAt(f, e.u) }); for (const e of is) if (!was.some((x) => k(x) === k(e))) scope.blast.push({ endpoint: k(e), change: "new", at: f.path, line: e.l });
    }
  }
  // rules the code had and this change takes away or alters
  const pairs = []; for (const f of code.filter((x) => x.group !== "test" && x.kind !== "new").slice(0, 60)) { await rest(); pairs.push({ path: f.path, a: rulesIn(await before(f), f.path), b: f.kind === "gone" ? [] : rulesIn(await after(f), f.path) }); }
  const delta = rulesDelta(pairs); for (const d of delta) {
    const f = code.find((x) => x.path === d.file), head = d.text.replace(/…/g, " ").trim().slice(0, 24), i = f.lines.findIndex((l) => l[0] === "-" && l[2].includes(head)), near = f.lines.slice(Math.max(0, i)).find((l) => l[0] !== "-")?.[1], at = d.line && plus(f).some((l) => l[1] === d.line) ? d.line : near ?? f.at ?? 1;
    if (d.how === "gone") add("ask", d.less ? "Una regola non vale più in un punto" : "Sparisce una regola che c'era già", `Prima il codice diceva: «${d.text}»${d.was ? `, quando ${d.was}` : ""}.`, f.path, at, d.text, `Qui c'era una regola: «${d.text}». È voluto che non valga più?`);
    else add("ask", "Cambia una regola che c'era già", `«${d.text}». Prima: ${d.was}. Ora: ${d.now}.`, f.path, at, d.text, `Cambia una regola: «${d.text}». Prima era ${d.was}, ora ${d.now}. È voluto?`);
  }
  const logic = code.filter((f) => ["logica", "chiamate", "db"].includes(f.group) && /\.(java|kt|[jt]sx?)$/.test(f.path)).reduce((n, f) => n + plus(f).length, 0);
  if (logic >= 15 && !files.some((f) => f.group === "test")) add("ask", "Nessun test è cambiato", `Ci sono ${logic} righe nuove di logica e nessun test nella PR.`, null, null, "test", "Non vedo test per questa modifica: è coperta altrove?");
  return { notes, scope, delta };
}
