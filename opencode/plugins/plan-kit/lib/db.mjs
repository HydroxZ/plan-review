// The team's databases, through the MCP servers opencode already has. plan-kit only reads: it runs the search of a clean-up by
// itself (the rows go to this code, not to the model) and lets its agents run a SELECT, never anything else. The real fence is
// a read-only user in the MCP server: these checks are here so that a mistake stops before it leaves.
import { loadPlan, loadState } from "./store.mjs";
import { clip } from "./util.mjs";
import { dqlProblem, isLogTool, LOOKS_DQL } from "./logs.mjs";
import { dataScripts, countsFrom, readCounts, saveCounts, DBS } from "./dml.mjs";

// ---------- one statement that only reads → null, else why not
const WRITES = /\b(explain\s+plan|insert|update|delete|merge|into|drop|alter|create|truncate|grant|revoke|copy|call|vacuum|reindex|nextval|setval|set_config|next\s+value\s+for|query_to_xml|lo_\w+|dblink\w*|pg_(terminate|cancel|sleep|reload|rotate|switch|create|drop|advisory|try_advisory|read|ls|stat_file|write|promote|logical|replication|start|stop|backup|notify)\w*)\b/i;
export function readOnlyProblem(sql) {
  const s = String(sql ?? "");
  if (/\\'/.test(s) || /\$\w*\$/.test(s)) return "no backslash quotes and no $$: write it in a simpler way"; // could hide a statement
  const bare = s.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\//g, (x) => (x[0] === "'" ? "''" : x[0] === '"' ? '"q"' : " ")).trim().replace(/;\s*$/, "");
  if (/['"]/.test(bare.replace(/''|"q"/g, "")) || /\/\*|\*\//.test(bare)) return "a quote or a comment is not closed";
  if (bare.includes(";")) return "one statement at a time";
  if (!/^\(*\s*(select|with|values|explain|show|describe)\b/i.test(bare)) return "only SELECT";
  const w = WRITES.exec(bare); return w ? `"${w[0]}" is not reading` : null;
}

// ---------- which tools talk to a database
const KEYS = ["sql", "query", "dqlStatement", "dqlQuery", "dql", "dqlQueryString", "statement", "sql_query", "sqlQuery", "sql_statement", "sqlStatement", "queries", "statements"];
const RUNS_SQL = /(^|[_.:/-])(execute|exec|run|read)[_-]?((read[_-]?only|select)[_-]?)?(sql|query|statement)([_-]|$)|(^|[_.:/-])(sql|select)[_-]?query([_-]|$)|(^|[_.:/-])(db2i?|pg|postgres(ql)?|sql|database|dbhub|jdbc)([_.:/-]\w+)*?[_.:/-](query|select|read)([_-]|$)/i;
const CHANGES = /(^|[_-])(write|create|update|delete|insert|ddl|dml|alter|drop|truncate|admin)([_-]|$)/i;
export const isDbTool = (name) => RUNS_SQL.test(String(name)) && !CHANGES.test(String(name)) && !/dql|dynatrace/i.test(String(name));
const LOOKS_SQL = /^\(*\s*(select\b[\s\S]*\bfrom\b|with\b[\s\S]*\bas\s*\(|insert\s+into|update\s+\S+\s+(as\s+\w+\s+|\w+\s+)?set\b|delete\s+from|merge\s+into|truncate\s|(drop|alter|create)\s+(or\s+replace\s+)?(table|view|index|schema|function|procedure|trigger|sequence|alias)\b|(grant|revoke)\s+\w+)/i;
// A tool call of one of plan-kit's agents, before it leaves → why it is refused, or null
export function sqlCallProblem({ tool = "", input, info } = {}, { maxGB } = {}) {
  if (!input || typeof input !== "object" || /^plan_/.test(tool)) return null;
  const db = isDbTool(tool) || isLogTool(tool) || /\bsql\b/i.test(info?.description ?? ""), given = KEYS.filter((k) => typeof input[k] === "string" || Array.isArray(input[k]));
  for (const k of given) for (const text of [].concat(input[k])) {
    if (typeof text !== "string" || !(db || /sql|statement/i.test(k) || LOOKS_SQL.test(text.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, " ").trim()))) continue;
    if (isLogTool(tool) || LOOKS_DQL.test(text)) { const bad = dqlProblem(text, { maxGB }); if (bad) return `plan-kit: ${bad}`; continue; }
    const no = readOnlyProblem(text); if (no) return `plan-kit: agents only read a database (${no}). To change data describe the rules in the plan's "data": a person runs the scripts.`;
  }
  return (isDbTool(tool) || isLogTool(tool)) && !given.length ? "plan-kit: I cannot see the query in this call, so I cannot let it go." : null;
}
// The parameter that takes the SQL, when a tool is made to run a query
export function sqlKey(tool) {
  const props = tool?.input?.properties ?? tool?.input?.jsonSchema?.properties; if (!props || typeof props !== "object") return null;
  const id = String(tool.id ?? tool.name ?? ""), about = `${id} ${tool.description ?? ""} ${KEYS.map((k) => props[k]?.description ?? "").join(" ")}`;
  if (CHANGES.test(id) || /wiql|explain|analy[sz]e|dql|dynatrace/i.test(id)) return null;
  const key = KEYS.filter((k) => !/^dql|ies$|ments$/.test(k)).find((k) => props[k] && (props[k].type === undefined || [].concat(props[k].type).includes("string"))); if (!key) return null;
  return isDbTool(id) || (/sql|select\b/i.test(about) && /query|sql|select|execute|read|run/i.test(id)) ? key : null;
}
const dialect = (t) => { const s = `${t.id} ${t.options?.namespace ?? ""} ${t.description ?? ""}`; return /db2|ibm ?i\b/i.test(s) ? "db2" : /postgres|psql|(^|[\W_])pg([\W_]|$)/i.test(s) ? "postgres" : null; };
// The connections that can run a search on this kind of database: named in the config, else recognised, else the ones that do not say.
export function connections(tools, db, prefer) {
  const named = (id) => !!prefer && !CHANGES.test(id) && id.toLowerCase().includes(String(prefer).toLowerCase()), props = (t) => t.input?.properties ?? {};
  const all = (tools ?? []).map((t) => ({ tool: t, id: String(t.id ?? t.name), key: sqlKey(t) ?? (isDbTool(t.id ?? t.name) ? "sql" : named(String(t.id ?? t.name)) ? KEYS.find((k) => props(t)[k]) : null), db: dialect({ ...t, id: String(t.id ?? t.name) }) })).filter((x) => x.key && !x.id.startsWith("plan_"));
  const chosen = all.filter((x) => named(x.id)); if (chosen.length) return best(chosen);
  const mine = all.filter((x) => x.db === db); return best(mine.length ? mine : all.filter((x) => !x.db));
}
// Of one server keep the tool that reads: postgres_query rather than postgres_execute_sql
function best(list) {
  const by = new Map(), rank = (x) => (/read|select|(^|[_-])query([_-]|$)/i.test(x.id) ? 0 : 1), server = (x) => x.tool.options?.namespace ?? x.id.replace(/[_.:/-]?(execute|exec|run|read|sql|select|query)([_-](sql|query|only|select|statement))*$/i, "");
  for (const x of list) { const k = String(server(x)), was = by.get(k); if (!was || rank(x) < rank(was)) by.set(k, x); } return [...by.values()];
}

// ---------- the answer of any server: rows as objects, rows as lists, JSON in a text, Python's way of printing, CSV
export function rowsOf(b, result) {
  const texts = [], found = [], want = new Set([...(b.rules ?? []), ...(b.leave ?? [])].map((r) => r.id.toLowerCase()).concat("da_correggere", "in_tabella"));
  const walk = (x) => {
    if (typeof x === "string") { const t = x.trim(); if (/^[[{]/.test(t)) { try { return walk(JSON.parse(t)); } catch { /* not JSON */ } } texts.push(t); return; }
    if (!x || typeof x !== "object") return;
    const v = Array.isArray(x) ? x : Object.values(x), id = v.find((y) => typeof y === "string" && want.has(y.trim().toLowerCase())), n = v.find((y) => typeof y === "number" || typeof y === "bigint" || (typeof y === "string" && /^\d+$/.test(y.trim())));
    if (id !== undefined && n !== undefined && v.length <= 6) { found.push([id.trim(), Number(n), v.find((y) => typeof y === "string" && /^\[/.test(y)) ?? ""]); return; }
    for (const y of v) walk(y);
  };
  if (result?.isError) throw new Error(clip([].concat(result.content ?? "").map((c) => c.text ?? c).join(" "), 300) || "il database ha risposto con un errore");
  walk(result?.output ?? null); if (!found.length) walk(typeof result === "string" ? result : [].concat(result?.content ?? []).map((c) => (typeof c === "string" ? c : c?.text ?? "")));
  if (found.length) return countsFrom(b, found);
  const text = texts.join("\n"), py = [...text.matchAll(/\{['"]regola['"]:\s*'(\w+)',\s*['"]righe['"]:\s*(\d+)(?:,\s*['"]esempio['"]:\s*(?:None|'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"))?/gi)];
  if (py.length) return countsFrom(b, py.map((m) => [m[1], Number(m[2]), (m[3] ?? m[4] ?? "").replace(/\\(.)/g, "$1")]));
  try { return readCounts(b, text); } catch (e) { throw new Error(/non riconosco/i.test(e.message) && text ? `Il database ha risposto: ${clip(text.replace(/\[[^\]]*\]/g, "[…]"), 200)}` : e.message); }
}

// Which connection to use: named, the only one, or the last one used. → { one } · { choose } · { none }
export function pick(tools, db, { via, last, prefer = {} } = {}) {
  const list = connections(tools, db, prefer[db]), names = list.map((x) => x.id); if (!list.length) return { none: DBS[db] ?? db };
  const one = via ? list.find((x) => x.id === via) : list.length === 1 ? list[0] : last ? list.find((x) => x.id === last) : null; if (via && !one) throw new Error(`collegamento sconosciuto: ${via}. Ci sono: ${names.join(", ")}`);
  return one ? { one } : { choose: names };
}
// One query that reads, run by this code. The rows come here, not to the model.
export async function runSql(one, sql, context, { timeoutMs = 60_000 } = {}) {
  const bare = sql.replace(/^(--.*|SET client_encoding.*)$/gm, "").trim().replace(/;\s*$/, ""), no = readOnlyProblem(bare); if (no) throw new Error(`Non è una query di sola lettura: ${no}`); // some servers refuse a comment or a final «;»
  let timer; const late = new Promise((_, bad) => { timer = setTimeout(() => bad(new Error(`${one.id} non ha risposto in ${Math.round(timeoutMs / 1000)} secondi. Se opencode ti sta chiedendo un permesso, rispondi lì e riprova.`)), timeoutMs); });
  try { const r = await Promise.race([one.tool.execute({ [one.key]: bare }, context), late]); if (r?.isError) throw new Error(clip([].concat(r.content ?? "").map((c) => c.text ?? c).join(" "), 300) || "il database ha risposto con un errore"); return r; } finally { clearTimeout(timer); }
}

// Runs the search of a clean-up. With more than one connection it asks: test and production are counted apart. remember: use the
// one of the last time. → { found, total, via } · { choose: [names] } · { none: "Db2" }
export async function countData(root, id, bid, { tools, context, via, remember = false, prefer = {}, timeoutMs = 120_000 } = {}) {
  const plan = loadPlan(root, id), b = (plan.data ?? []).find((x) => x.id === bid); if (!b) throw new Error(`bonifica ${bid} sconosciuta`);
  const { one, ...ask } = pick(tools, b.db, { via, prefer, last: remember ? loadState(root, id).data?.[bid]?.via : null }); if (!one) return ask;
  const r = saveCounts(root, id, bid, rowsOf(b, await runSql(one, dataScripts(plan, b).cerca, context, { timeoutMs })), { via: one.id }); return { found: r.found, total: r.total, via: one.id };
}
// For the agent: numbers and shapes, no values
export function formatCounts(root, id) {
  const plan = loadPlan(root, id), s = loadState(root, id).data ?? {};
  return (plan.data ?? []).map((b) => { const c = s[b.id]; if (!c) return `${b.id} ${b.title ?? b.table}: not counted`; return [`${b.id} ${b.title ?? b.table}: ${c.found} rows to fix of ${c.total}${c.via ? ` (${c.via})` : ""}`, ...[...(b.rules ?? []), ...(b.leave ?? [])].map((r) => { const x = c.rows[r.id]; return x ? `  ${r.id} ${r.text}: ${x.n}${x.before !== undefined ? ` · «${x.before}»${x.after !== undefined ? ` → «${x.after}»` : " · no safe fix"}` : ""}` : null; }).filter(Boolean)].join("\n"); }).join("\n");
}
