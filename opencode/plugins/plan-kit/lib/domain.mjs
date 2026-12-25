// What is already there around a request: the rules of the domain the code states, the files it is probably about, the similar cases.
// The reading is done aside (reading.mjs) and kept next to the plan, .plans/<id>/domain.json. Rules found by code are facts with a
// place; the ones an agent writes (business-rules.json) are sentences the user confirms. A rule the user takes off stays off.
import fs from "node:fs";
import path from "node:path";
import { aside } from "./aside.mjs";
import { loadTeam } from "./bootstrap.mjs";
import { loadHistory } from "./history.mjs";
import { addAzureMatches, compactCase, formatCases, similar, similarForPlan, askedBy } from "./similar.mjs";
import { loadStack, findRepos, read } from "./stack.mjs";
import { bus, loadPlan, loadState, planDir, savePlan, updateState } from "./store.mjs";
import { clip, hash, now, readJson, writeJson } from "./util.mjs";

export const domainFile = (root, id) => path.join(planDir(root, id), "domain.json");
export const loadDomain = (root, id) => { try { return readJson(domainFile(root, id), null); } catch { return null; } };
export const rulesFile = (root) => path.join(root, ".plans", "business-rules.json");
export const loadBusinessRules = (root) => readJson(rulesFile(root), { rules: [] }).rules;
function repoDirs(root) {
  const s = loadStack(root), r = s.calibrated && Object.keys(s.repos ?? {}).length ? Object.fromEntries(Object.entries(s.repos).map(([n, x]) => [n, x.path ?? n])) : findRepos(root);
  return Object.fromEntries(Object.entries(r).map(([n, p]) => [n, path.resolve(root, p)]).filter(([, d]) => fs.existsSync(d)));
}

// One reading at a time per folder: two would read the same files twice.
const line = new Map();
export function askReading(root, q, { timeoutMs = 90_000, onProgress } = {}) {
  const key = path.resolve(root), run = async () => aside("reading.mjs", "readCode", [root, { repos: repoDirs(root), lexicon: loadHistory(root)?.lexicon ?? null, glossary: loadTeam(root)?.glossary ?? {}, skip: loadBusinessRules(root).filter((r) => r.status === "rejected").map((r) => r.id), ...q }, { timeoutMs }], { timeoutMs: timeoutMs + 20_000, onProgress });
  const mine = (line.get(key) ?? Promise.resolve()).catch(() => {}).then(run); line.set(key, mine); mine.catch(() => {}).finally(() => { if (line.get(key) === mine) line.delete(key); }); return mine;
}
const soon = async (job, ms) => { let t; const late = new Promise((r) => { t = setTimeout(() => r(null), ms); }); try { return await Promise.race([job, late]); } finally { clearTimeout(t); } };

// ---------- what a plan is about, in the words the code uses
const NAMED = /\b([A-Z][a-zA-Z0-9]{2,}?)(?:Dto|DTO|Request|Response|Entity|Form|Schema)\b/g, base = (f) => path.basename(f).replace(/\.\w+$/, "");
export function subjectsOf(plan) {
  const p = plan.template?.params ?? {}, files = (plan.todos ?? []).flatMap((t) => (t.allowedFiles ?? []).map((g) => [t.repo, g])), said = JSON.stringify([plan.title, plan.why, (plan.todos ?? []).map((t) => [t.text, t.instructions]), plan.acceptance]).toLowerCase();
  const ents = new Set([p.entity, p.table, p.dto, p.className].filter((x) => typeof x === "string" && x)); for (const c of plan.contracts ?? []) for (const m of String(c.body ?? "").matchAll(NAMED)) ents.add(m[1]);
  for (const [, g] of files) { const b = base(g); if (/^[A-Z]\w{2,}$/.test(b)) ents.add(b); else for (const m of g.matchAll(/(?<=[*/])([A-Z][a-z]\w{2,})(?=[*.])/g)) ents.add(m[1]); }
  const fields = new Set([p.field, p.column, p.fieldName].filter((x) => typeof x === "string" && x)); for (const c of plan.contracts ?? []) for (const m of String(c.body ?? "").matchAll(/["']?\b([a-z]\w{2,40})["']?\s*\??\s*:/g)) if (said.includes(m[1].toLowerCase())) fields.add(m[1]);
  return { entities: [...ents].slice(0, 14), fields: [...fields].slice(0, 20), files: files.slice(0, 60) };
}
const query = (plan) => ({ text: askedBy(plan), more: [plan.why, ...(plan.todos ?? []).map((t) => t.text), plan.look?.answer].filter(Boolean).join(" "), ...subjectsOf(plan), want: ["files", "rules"], ...(plan.look?.all ? { all: true, entities: [].concat(plan.look.all) } : {}) });
// Reads the code for a plan and saves what it finds. → the saved result
export async function refreshDomain(root, id, { force = false, timeoutMs } = {}) {
  const q = query(loadPlan(root, id)), key = hash({ v: 1, q, off: loadBusinessRules(root).map((r) => [r.id, r.status]) }), had = loadDomain(root, id); if (!force && had?.key === key && !had.missing) return had;
  const r = await askReading(root, q, { timeoutMs }), out = { key, at: now(), rules: r.rules ?? [], found: r.found ?? 0, looked: r.looked ?? null, total: r.total, missing: r.missing || undefined, files: (r.files ?? []).slice(0, 30) };
  if (!fs.existsSync(planDir(root, id))) return out; writeJson(domainFile(root, id), out); bus.emit("change", { id: String(id), kind: "domain" }); return out;
}

// The plan changed: what it is about may be something else.
export async function followPlan(root, id) { const was = loadDomain(root, id)?.key, d = await refreshDomain(root, id); if (d.key !== was) { const plan = loadPlan(root, id); similarForPlan(root, plan, { likely: likelyFor(plan, d) }); bus.emit("change", { id: String(id), kind: "domain" }); } return d; }

// ---------- all of it at once, for the agent that writes the plan and for the page
// For a plan: saved next to it. wait: how long to stay for the first reading of big repos; it goes on by itself.
export async function aroundPlan(root, id, { client = null, limit = 3, wait = 25_000, force = false } = {}) {
  const job = refreshDomain(root, id, { force }), fail = {}; const domain = await soon(job.catch((e) => { fail.error = e.message; return null; }), wait);
  const plan = loadPlan(root, id); let sim = similarForPlan(root, plan, { limit, likely: likelyFor(plan, domain ?? loadDomain(root, id)) }); if (sim && client) sim = await addAzureMatches(root, sim, client, askedBy(plan));
  if (!domain && !fail.error) job.then((d) => { if (d) { similarForPlan(root, loadPlan(root, id), { limit, likely: likelyFor(plan, d) }); bus.emit("change", { id: String(id) }); } }).catch(() => {});
  return { sim, domain, late: !domain && !fail.error, ...fail };
}
// The files a plan names say more than the ones its words suggest.
const likelyFor = (plan, d) => ((plan.todos ?? []).some((t) => (t.allowedFiles ?? []).some((f) => !/[*?{]/.test(f))) ? [] : d?.files ?? []);
// For words alone, before there is a plan
export async function aroundText(root, text, { client = null, kind = null, files = [], entities = [], limit = 3, wait = 25_000 } = {}) {
  const fail = {}, history = loadHistory(root), found = await soon(askReading(root, { text, entities, files: files.flatMap((f) => Object.keys(repoDirs(root)).map((r) => [r, f])), want: ["files", "rules"] }).catch((e) => { fail.error = e.message; return null; }), wait);
  let sim = history ? { cases: similar(history, { text, kind, files, likely: files.length ? [] : found?.files ?? [], limit, glossary: loadTeam(root)?.glossary }).map(compactCase) } : null; if (sim && client) sim = await addAzureMatches(root, sim, client, text);
  return { sim, domain: found, late: !found && !fail.error, ...fail };
}

// «/plan regole Customer»: a page with every rule of the code about something, without AI. Asked again, it is read again.
export async function rulesPage(root, text, { wait = 45_000 } = {}) {
  const id = `regole-${text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "codice"}`, dirs = repoDirs(root); let plan = null; try { plan = loadPlan(root, id); } catch { /* the first time */ }
  if (!plan) { plan = { id, version: 1, status: "draft", title: `Regole su «${text}»`, repos: Object.fromEntries(Object.entries(dirs).map(([n, d]) => [n, path.relative(root, d).split(path.sep).join("/") || "."])), look: { kind: "regola", question: `Quali regole ci sono nel codice su «${text}»?`, all: text }, history: [{ version: 1, at: now(), by: "plan-kit", reason: "regole lette dal codice", ops: [] }] }; savePlan(root, plan); }
  const d = await soon(refreshDomain(root, id, { force: true }).catch(() => null), wait); if (d) { const n = d.rules.length; plan = loadPlan(root, id); const by = [["msg", "cose che il codice rifiuta"], ["state", "passaggi di stato"], ["const", "limiti"], ["field", "campi con un vincolo"], ["role", "permessi"], ["method", "condizioni"], ["test", "provate da un test"]].map(([k, w]) => [d.rules.filter((r) => r.k === k).length, w]).filter(([x]) => x).map(([x, w]) => `${x} ${w}`); plan.look.answer = n ? `Ho trovato ${n === 1 ? "una regola" : `${n} regole`} su «${text}»${by.length ? `: ${by.slice(0, 5).join(", ")}` : ""}. Se una non è chiara, indicala e te la spiego.` : `In ${d.total} file non trovo regole con queste parole. Prova con il nome che usa il codice: una classe, una tabella, un campo.`; plan.title = `Regole su «${text}»`; savePlan(root, plan); }
  return { id, n: d?.rules.length ?? 0, total: d?.total ?? 0, late: !d };
}

const KIND = { msg: "rifiutato", state: "stati", const: "limite", method: "condizione", role: "permesso", ui: "pagina", test: "test", note: "commento", lint: "già controllata", field: "campo" };
const place = (w) => `${w.repo}/${w.file}:${w.line}`;
export const ruleLine = (r) => `${r.id} ${r.t}${r.w ? ` (when: ${clip(r.w, 140)})` : ""}${r.differ ? ` · NOT THE SAME EVERYWHERE: ${r.differ}` : ""} [${KIND[r.k] ?? r.k}, ${place(r.where[0])}${r.places > 1 ? ` +${r.places - 1}` : ""}]`;
export function formatRules(d, { max = 14 } = {}) {
  if (!d) return ""; const l = d.rules ?? [];
  if (!l.length) return `Rules in the code: none about this in ${d.total ?? 0} files${d.looked?.facts ? ` (${d.looked.facts} rules read, none with these words)` : ""}. Try again with the names the code uses (class, table, field).`;
  return `Rules already in the code about this (found by code: keep them true; to change one, say so in a decision). ${l.length > max ? `First ${max} of ${d.found}` : ""}\n- ${l.slice(0, max).map(ruleLine).join("\n- ")}`;
}
export const formatFiles = (d, max = 10) => { const l = (d?.files ?? []).filter(([k]) => !/(^|[/:])(test|tests|__tests__)\/|\.(test|spec)\./.test(k)).slice(0, max); return l.length ? `Files this is probably about: ${l.map(([k]) => k.replace(":", "/")).join(", ")}` : ""; };
export function formatAround({ sim, domain, late, error }, { files = false } = {}) {
  return [sim ? `Casi simili (fai come lì, salvo motivo; segnala le differenze nel "why" delle decisioni):\n${formatCases(sim.cases, sim.teach)}` : "Nessuno storico: plan_history lo costruisce da git e Azure.", files ? formatFiles(domain) : "", late ? "The rules in the code are still being read (first time on these repos): they appear in the page by themselves; plan_rules gives them in a minute." : error ? `The rules in the code could not be read: ${clip(error, 160)}` : formatRules(domain)].filter(Boolean).join("\n\n");
}

// ---------- the rules for the page and for the agents that write code
export function rulesForPlan(root, plan) {
  const saved = loadBusinessRules(root), off = new Set([...saved.filter((r) => r.status === "rejected").map((r) => r.id), ...(loadState(root, plan.id).rulesOff ?? [])]), kept = new Set(saved.filter((r) => r.status === "confirmed").map((r) => r.id)), d = loadDomain(root, plan.id);
  const checked = new Set((plan.rules ?? []).map((r) => r.from).filter(Boolean)); return d ? { rules: d.rules.filter((r) => !off.has(r.id)).map((r) => ({ ...r, ...(kept.has(r.id) && { kept: true }), ...(checked.has(r.id) && { checked: true }) })), found: d.found, looked: d.looked, total: d.total, missing: d.missing, at: d.at } : null;
}
// «Non c'entra»: not about this plan. It stays a rule for the others.
export function hideRule(root, id, rid) { updateState(root, id, (s) => { s.rulesOff = [...new Set([...(s.rulesOff ?? []), rid])]; }); return { ok: true }; }
// → { business: confirmed by the user, found: read in the code } for the worker of one repo
export function rulesForUnit(root, plan, repo, max = 12) {
  const business = businessRulesFor(root, plan).filter((r) => r.status === "confirmed").map((r) => r.text), list = (rulesForPlan(root, plan)?.rules ?? []).filter((r) => r.k !== "note"), mine = list.filter((r) => r.where.some((w) => w.repo === repo)), others = list.filter((r) => !mine.includes(r));
  const say = (r) => { const w = r.where.find((x) => x.repo === repo) ?? r.where[0]; return `${r.t}${r.w ? ` (${clip(r.w, 120)})` : ""} · ${w.repo === repo ? "" : `${w.repo}/`}${w.file}:${w.line}`; }; return { business, found: [...mine.slice(0, max), ...others.slice(0, Math.max(0, Math.min(4, max - mine.length)))].map(say) };
}

// ---------- sentences written by an agent about old code: each must point to a real line, and the user confirms them
export function proposeBusinessRules(root, list) {
  const dirs = repoDirs(root), cur = loadBusinessRules(root), added = [], refused = [];
  for (const r of list ?? []) {
    const l = dirs[r.repo] && r.file && !r.file.includes("..") ? read(dirs[r.repo], r.file).split("\n")[r.line - 1]?.trim() : null;
    if (!r.entity || !r.text || !l) { refused.push(`${r.text ?? "?"}: ${r.repo}/${r.file}:${r.line} non trovato`); continue; }
    const id = `BR-${hash({ e: r.entity, t: r.text }).slice(0, 6)}`; if (cur.some((x) => x.id === id)) continue;
    const rule = { id, entity: r.entity, text: clip(r.text, 240), repo: r.repo, file: r.file, line: r.line, code: clip(l, 160), status: "proposed", at: now() }; cur.push(rule); added.push(rule);
  }
  writeJson(rulesFile(root), { rules: cur }); return { added, refused };
}
// CR-… : a rule found by code. Taken off, or kept for good, it is remembered here with its words.
export function setBusinessRule(root, id, status, { plan = null } = {}) {
  if (!["confirmed", "rejected", "proposed"].includes(status)) throw new Error("stato sconosciuto"); const cur = loadBusinessRules(root); let r = cur.find((x) => x.id === id);
  if (!r && id.startsWith("CR-") && plan) { const f = loadDomain(root, plan)?.rules.find((x) => x.id === id); if (f) { r = { id, entity: f.e ?? "", text: f.t, repo: f.where[0].repo, file: f.where[0].file, line: f.where[0].line, code: "", found: true, at: now() }; cur.push(r); } }
  if (!r) throw new Error(`Regola ${id} non trovata`); r.status = status; r.decidedAt = now(); writeJson(rulesFile(root), { rules: status === "proposed" && r.found ? cur.filter((x) => x !== r) : cur }); return r;
}
// The confirmed or proposed sentences about the entities a plan names. moved: the line is no longer in that file.
export function businessRulesFor(root, plan) {
  const all = loadBusinessRules(root).filter((r) => r.status !== "rejected" && !(r.found && r.status !== "confirmed")); if (!all.length) return [];
  const text = JSON.stringify([plan.title, plan.template?.params, plan.contracts, (plan.todos ?? []).map((t) => [t.text, t.instructions, t.allowedFiles])]).toLowerCase(), dirs = repoDirs(root);
  return all.filter((r) => r.entity && text.includes(r.entity.toLowerCase())).slice(0, 20).map((r) => ({ ...r, moved: r.code ? (dirs[r.repo] ? !read(dirs[r.repo], r.file).includes(r.code.replace(/…$/, "")) : true) : false }));
}
