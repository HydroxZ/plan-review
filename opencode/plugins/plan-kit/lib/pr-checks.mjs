// What code can say about a pull request without a model: the order to read it in, the mistakes that always look the same,
// and which contracts really change. A note here is a fact with a line, never an opinion.
//
// note: { id, kind: fix | ask | idea, title, text, comment, file, line, code, by: code | agent | me, status: open | keep | no }
import { categoriesOf } from "./history.mjs";
import { rulesDelta } from "./rulekeep.mjs";
import { isTest, parseJava as readJava } from "./codeindex.mjs";
import { parseJava as readDtos } from "./contract.mjs";
import { dull } from "./steps.mjs";
import { clip, hash } from "./util.mjs";

// ---------- the order: from the database to the screen, as the data goes. Tests after what they test, generated files last.
export const GROUPS = { db: "Database", dati: "Dati che viaggiano", logica: "Logica", chiamate: "Chiamate", schermate: "Schermate", testi: "Testi", test: "Test", altro: "Configurazione e altro", auto: "Generati, si possono saltare" };
const ORDER = Object.keys(GROUPS), LIQUIBASE = /db\/changelog|liquibase|\/migrations?\//i;
export function groupOf(f) {
  const c = categoriesOf(f), has = (...n) => n.some((x) => c.includes(x));
  if (dull(f)) return "auto";
  if (isTest(f) || has("test BE", "test FE", "e2e", "mock MSW", "stories")) return "test";
  if (has("changeset Liquibase") || /\.sql$/i.test(f)) return "db";
  if (has("i18n") || /messages(_\w+)?\.properties$/.test(f)) return "testi";
  if (has("DTO", "spec OpenAPI") || /(^|\/)(types?|schemas?|models?|contracts?)\/[^/]+\.ts$|\.(types?|schema)\.ts$/i.test(f)) return "dati";
  if (has("entità JPA")) return "db";
  if (has("controller", "client API FE") || /(Client|Resource|Endpoint)\.java$/.test(f)) return "chiamate";
  if (/\.(tsx|jsx|css|scss|less|html|vue)$/i.test(f)) return "schermate";
  if (/\.(java|kt|groovy|[cm]?[jt]s)$/i.test(f) && !/(^|\/)[^/]*\.config\.[cm]?[jt]s$/.test(f)) return "logica";
  return "altro";
}
export const inOrder = (files) => files.map((f) => ({ ...f, group: f.binary ? "auto" : groupOf(f.path) })).sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group) || a.path.localeCompare(b.path));

// ---------- changesets: one that already ran must not change, or Liquibase stops wherever it already passed
export function changesets(text, file) {
  const out = new Map(), t = text.replace(/\r/g, ""), at = (i) => t.slice(0, i).split("\n").length, put = (id, body, i) => { if (id && !/runOnChange["']?\s*[:=]\s*["']?true/i.test(body)) out.set(id, { body: body.replace(/<!--[\s\S]*?-->/g, "").replace(/\s+/g, " ").replace(/ ?([<>]) ?/g, "$1").trim(), l: at(i) }); };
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
const say = (kind, title, text, file, line, code, comment) => ({ id: `C${hash([title, file, clip(String(code ?? "").trim(), 200)]).slice(0, 7)}`, by: "code", status: "open", kind, title, text, file, line, code: code && clip(code.trim(), 200), comment });

/**
 * files: [{ path, from, kind, group, lines: [[sign, line, text]] }] · before(f), after(f): the text of a file on the two sides
 * rules: the business rules of the repo · → { notes, scope }: scope is what blast.mjs has to look for
 */
export async function lookAtPr({ repo, files, before, after, rules = [] }) {
  const notes = [], add = (...x) => { const n = say(...x); if (!notes.some((y) => y.id === n.id)) notes.push(n); }, code = files.filter((f) => f.group !== "auto" && f.lines?.length);
  const scope = { blast: [], known: [] }, plus = (f) => f.lines.filter((l) => l[0] === "+");
  for (const f of code) {
    const test = f.group === "test", count = {};
    for (const [, n, text] of plus(f)) for (const [rx, kind, title, why, where] of LEFT) if (rx.test(text) && (where === "all" || (where === "test") === test) && !(count[title] >= 1)) { count[title] = 1; add(kind, title, why, f.path, n, text, kind === "fix" ? `${title}: da togliere prima del merge.` : `${title}: è voluto?`); }
    if (!test) for (const [, n, text] of plus(f)) if (SECRET.test(text)) { add("fix", "Sembra una password scritta nel codice", "Resta nella storia di git anche dopo averla tolta: va messa tra i segreti e cambiata.", f.path, n, "", "Qui c'è una credenziale in chiaro: spostiamola tra i segreti e cambiamola, perché nella storia di git resta."); break; }
    // a line that holds a business rule the team confirmed
    for (const r of rules) if (r.code && r.repo === repo && r.file === f.path && f.lines.some((l) => l[0] === "-" && l[2].trim() === String(r.code).replace(/…$/, ""))) add("ask", "Qui cambia una regola di business", `La riga di prima diceva: «${r.text}».`, f.path, f.at ?? 1, r.code, `Questa riga conteneva una regola: «${r.text}». Il cambiamento è voluto?`);
    if (LIQUIBASE.test(f.path) && f.kind !== "gone") {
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
    if (/\.java$/.test(f.path) && !test && f.kind !== "new") {
      const old = await before(f), now = f.kind === "gone" ? "" : await after(f);
      if (/(Dto|DTO|Request|Response|VO|Resource)\.java$/.test(f.path)) for (const a of readDtos(old)) {
        const b = readDtos(now).find((x) => x.name === a.name) ?? { fields: [] }, by = new Map(b.fields.map((x) => [x.name, x])), had = new Set(a.fields.map((x) => x.name)); scope.known.push(a.name);
        for (const x of a.fields) { const y = by.get(x.name); if (!y) scope.blast.push({ dto: a.name, field: x.name, change: "gone", at: f.path }); else if (y.raw !== x.raw) scope.blast.push({ dto: a.name, field: x.name, change: "type", from: x.raw, to: y.raw, at: f.path, line: y.l }); else if (y.required && !x.required) scope.blast.push({ dto: a.name, field: x.name, change: "required", at: f.path, line: y.l }); }
        for (const y of b.fields) if (!had.has(y.name)) scope.blast.push({ dto: a.name, field: y.name, change: y.required ? "required" : "new", at: f.path, line: y.l });
      }
      const ends = (t) => { try { return readJava(t).e.filter((e) => e.m); } catch { return []; } }, left = new Set(ends(now).map((e) => `${e.m} ${e.u}`));
      for (const e of ends(old)) if (!left.has(`${e.m} ${e.u}`)) scope.blast.push({ endpoint: `${e.m} ${e.u}`, change: "gone", at: f.path });
    }
  }
  // rules the code had and this change takes away or alters
  const pairs = await Promise.all(code.filter((f) => f.group !== "test" && f.kind !== "new").slice(0, 60).map(async (f) => ({ path: f.path, before: await before(f), after: f.kind === "gone" ? "" : await after(f) })));
  for (const d of rulesDelta(pairs)) {
    const f = code.find((x) => x.path === d.file), head = d.text.replace(/…/g, " ").trim().slice(0, 24), i = f.lines.findIndex((l) => l[0] === "-" && l[2].includes(head)), near = f.lines.slice(Math.max(0, i)).find((l) => l[0] !== "-")?.[1], at = d.line && plus(f).some((l) => l[1] === d.line) ? d.line : near ?? f.at ?? 1;
    if (d.how === "gone") add("ask", d.less ? "Una regola non vale più in un punto" : "Sparisce una regola che c'era già", `Prima il codice diceva: «${d.text}»${d.was ? `, quando ${d.was}` : ""}.`, f.path, at, d.text, `Qui c'era una regola: «${d.text}». È voluto che non valga più?`);
    else add("ask", "Cambia una regola che c'era già", `«${d.text}». Prima: ${d.was}. Ora: ${d.now}.`, f.path, at, d.text, `Cambia una regola: «${d.text}». Prima era ${d.was}, ora ${d.now}. È voluto?`);
  }
  const logic = code.filter((f) => ["logica", "chiamate", "db"].includes(f.group) && /\.(java|kt|[jt]sx?)$/.test(f.path)).reduce((n, f) => n + plus(f).length, 0);
  if (logic >= 15 && !files.some((f) => f.group === "test")) add("ask", "Nessun test è cambiato", `Ci sono ${logic} righe nuove di logica e nessun test nella PR.`, null, null, "test", "Non vedo test per questa modifica: è coperta altrove?");
  return { notes, scope };
}

// ---------- from the search of who uses what: only what is certain becomes a note
const list = (l, n = 3) => (l.length > n ? `${l.slice(0, n).join(", ")} e altri ${l.length - n}` : l.length > 1 ? `${l.slice(0, -1).join(", ")} e ${l.at(-1)}` : l[0] ?? ""), uniq = (l) => [...new Set(l)];
// called: the names the user reads; in the comments, for who works there, the repo has its own
export function notesFromUse(scope, blast, files, called = {}) {
  const out = [], near = (f) => files.find((x) => x.path === f)?.at ?? null;
  for (const c of scope.blast ?? []) {
    const t = (blast?.targets ?? []).find((x) => (c.dto ? x.name === c.dto && x.field === c.field : x.name === c.endpoint)), who = (t?.points ?? []).filter((p) => p.status === "out" && !p.service); if (!who.length || c.change === "new") continue;
    const names = list(uniq(who.map((p) => p.name))), where = uniq(who.map((p) => p.repo)), here = uniq(who.map((p) => called[p.repo] ?? p.repo)), line = c.line ?? near(c.at), one = who.length === 1;
    if (c.change === "gone") out.push(say("fix", c.dto ? `Il campo «${c.field}» sparisce, ma qualcuno lo usa ancora` : `La chiamata ${c.endpoint} sparisce, ma qualcuno la usa ancora`, `${one ? "Lo usa" : "Lo usano"} ${names} (${list(here)}). Se c'è una PR anche lì, vanno rilasciate insieme.`, c.at, line, c.field ?? c.endpoint, `${c.dto ? `Il campo «${c.field}» di ${c.dto}` : c.endpoint} qui sparisce, ma lo ${one ? "usa" : "usano"} ancora ${names} (${list(where)}). C'è già una PR anche lì?`));
    else if (c.change === "type") out.push(say("ask", `Il campo «${c.field}» cambia tipo`, `Da ${c.from} a ${c.to}. Lo ${one ? "legge" : "leggono"} ${names} (${list(here)}).`, c.at, line, c.field, `«${c.field}» passa da ${c.from} a ${c.to}: ${names} (${list(where)}) lo ${one ? "gestisce" : "gestiscono"} già?`));
    else if (c.change === "required") out.push(say("ask", `«${c.field}» diventa obbligatorio per chi chiama`, `${one ? "Manda" : "Mandano"} questi dati: ${names} (${list(here)}). Senza il campo la chiamata viene rifiutata.`, c.at, line, c.field, `«${c.field}» ora è obbligatorio: ${names} (${list(where)}) lo ${one ? "manda" : "mandano"} sempre?`));
  }
  return out;
}
