// The numbers behind the report (report.mjs): how long every check takes and how often it fails, what fills the memory of the agents.
// Only counts and names of tools: no code, no file names, no tickets, no data. One total per day in .plans/cache/diario.json; two months are kept.
import path from "node:path";
import { hubOf } from "./hub.mjs";
import { plansDir } from "./store.mjs";
import { readJson, writeCache, clip } from "./util.mjs";

const DAYS = 62, PROBLEMS = 40, today = () => new Date().toISOString().slice(0, 10);
export const ledgerFile = (root) => path.join(plansDir(root), "cache", "diario.json");
const empty = () => ({ days: {}, problems: [] });
export function loadLedger(root) { let l; try { l = readJson(ledgerFile(root), null); } catch { l = null; } return l?.days ? { ...empty(), ...l } : empty(); }

// Every number of b goes on top of the same number of a.
function plus(a, b) { for (const [k, v] of Object.entries(b)) if (typeof v === "number") a[k] = k === "max" ? Math.max(a[k] ?? 0, v) : (a[k] ?? 0) + v; else if (v && typeof v === "object") plus((a[k] ??= {}), v); return a; }

// What is new waits in memory (shared by the copies of the plugin) and is added to the file: two open windows both count.
const fresh = (root) => { const h = hubOf(root); return (h.ledger ??= { ...empty(), timer: null }); };
export function flushLedger(root) {
  const n = fresh(root); clearTimeout(n.timer); n.timer = null; if (!Object.keys(n.days).length && !n.problems.length) return;
  const l = loadLedger(root); plus(l.days, n.days); l.problems = [...l.problems, ...n.problems].slice(-PROBLEMS); n.days = {}; n.problems = [];
  for (const d of Object.keys(l.days).sort().slice(0, -DAYS)) delete l.days[d];
  try { writeCache(ledgerFile(root), l); } catch { /* the numbers are not worth stopping the work */ }
}
function note(root, what) { try { const n = fresh(root); plus((n.days[today()] ??= {}), what); n.timer ??= setTimeout(() => flushLedger(root), 3000); n.timer.unref?.(); } catch { /* idem */ } }

// A check that ran: { tool: "tsc", where: "fe", ok, ms, codes: ["TS2741"] }
export const noteCheck = (root, { tool, where = "?", ok, ms = 0, codes = [] }) => note(root, { checks: { [`${where}|${tool}`]: { n: 1, bad: ok ? 0 : 1, ms, max: ms } }, ...(codes.length ? { codes: Object.fromEntries(codes.map((c) => [String(c).slice(0, 60), 1])) } : {}) });
// A tool an agent used: kind of agent, characters that came back and characters it wrote; again: a file it had already read
export const noteTool = (root, { kind, tool, back = 0, sent = 0, again = false }) => note(root, { tools: { [`${kind}|${tool}`]: { n: 1, back, sent, ...(again ? { again: 1, waste: back } : {}) } } });
// Names of our own tools and of opencode's; those of the servers of a team stay out.
export const toolName = (n) => (/^(plan_\w+|read|edit|write|patch|grep|glob|shell|bash|list|skill|todowrite|webfetch|websearch|execute|lsp|subagent|task)$/.test(n) ? n : /ado|azure|wit_|repo_/i.test(n) ? "azure" : /dql|dynatrace/i.test(n) ? "dynatrace" : /query|sql|db2?|postgres/i.test(n) ? "database" : "altro strumento");
export const sizeOf = (e) => { const r = e.result ?? e.output ?? e.content, c = typeof r === "object" && r ? r.content ?? r.output ?? r.text ?? "" : r; return typeof c === "string" ? c.length : Array.isArray(c) ? c.reduce((a, x) => a + (typeof x === "string" ? x.length : x?.text?.length ?? 0), 0) : 0; };
export const noteCount = (root, name, n = 1) => note(root, { counts: { [name]: n } });

// Something of plan-kit that broke: where in its own code, and the message without paths, names and numbers.
export const mask = (s) => clip(String(s ?? "").replace(/(["'«`])(?:(?!["'»`]).)*["'»`]/g, "«…»").replace(/(?:[A-Za-z]:)?(?:[\\/][^\s\\/:]+){2,}/g, "…").replace(/\b[\w.-]+@[\w.-]+\b/g, "…").replace(/https?:\S+/g, "…").replace(/\d{3,}/g, "#"), 160);
export function noteProblem(root, err, where = "") {
  if (!(err instanceof TypeError || err instanceof ReferenceError || err instanceof RangeError || err instanceof SyntaxError || /^E[A-Z]{3,}$/.test(err?.code ?? ""))) return; // the others are messages for the user
  try {
    const at = String(err?.stack ?? "").split("\n").map((l) => l.match(/plan-kit[\\/](?:lib[\\/])?([\w.-]+\.m?js):(\d+)/)).find(Boolean), n = fresh(root);
    n.problems.push({ at: new Date().toISOString().slice(0, 16), where, name: err?.code ?? err?.name ?? "Error", line: at ? `${at[1]}:${at[2]}` : "", text: mask(err?.message ?? err) }); n.timer ??= setTimeout(() => flushLedger(root), 3000); n.timer.unref?.();
  } catch { /* idem */ }
}
// The sum of the last days: { checks, codes, tools, counts, days }
export function ledgerSince(root, days = 30) { flushLedger(root); const l = loadLedger(root), from = new Date(Date.now() - (days - 1) * 864e5).toISOString().slice(0, 10), list = Object.entries(l.days).filter(([d]) => d >= from), out = { checks: {}, codes: {}, tools: {}, counts: {} }; for (const [, x] of list) plus(out, x); return { ...out, days: list.length, from: list[0]?.[0] ?? null, problems: l.problems.filter((p) => p.at.slice(0, 10) >= from) }; }
