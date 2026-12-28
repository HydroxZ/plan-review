// The past changes of the repos: git, Azure DevOps and earlier plan-kit plans in one index, .plans/history.json.
// Built again it reads only what is new: commits from .plans/cache (commits.mjs), Azure's answers from the user's folder (azure-memory.mjs).
// No AI. The search over it is in similar.mjs; templates get numbers ("9 of 11 field changes also touched the export").
import fs from "node:fs";
import path from "node:path";
import { git } from "./git.mjs";
import { aside } from "./aside.mjs";
import { AzureMemory } from "./azure-memory.mjs";
import { clip, readJson, writeCache } from "./util.mjs";
import { learn, tokens } from "./words.mjs";
import { cliAzure } from "./azure.mjs";
import { ticketOf } from "./bootstrap.mjs";
import { loadStack, findRepos } from "./stack.mjs";
import { listPlans, loadPlan, loadState } from "./store.mjs";

const VERSION = 2;
export const historyFile = (root) => path.join(root, ".plans", "history.json");
// Read once per change of the file: on a big workspace it weighs some megabytes.
const read = new Map();
export function loadHistory(root) {
  const f = historyFile(root); let st; try { st = fs.statSync(f); } catch { return null; }
  const key = `${st.mtimeMs}:${st.size}`, had = read.get(f); if (had?.key === key) return had.data;
  let data; try { data = readJson(f, null); } catch { return null; } read.set(f, { key, data }); return data;
}

export const KINDS = ["campo", "obbligatorieta", "modale", "alert", "stato", "colonna", "calcolo", "permesso"];
// Title signals: work item title, PR title or commit subject.
const TITLE = {
  campo: /\b(nuov[oi] camp|aggiun\w* (il |un |i |dei )?camp|camp[oi] (nuov|aggiunt)|colonna|add(ed|s)? (a |new )?field|new field)/i,
  obbligatorieta: /obbligatori|facoltativ|\brequired\b|mandatory|\boptional\b/i,
  modale: /\b(modal[ei]?|popup|pop-up|dialog|finestra di conferma)\b/i,
  stato: /\b(nuov[oa]|aggiun\w*|add(ed|s)?)\b.{0,30}\b(stato|status|causale|tipologia|voce|opzione|valore|motivo)\b/i,
  colonna: /\b(colonn[ae]|filtr[oi]|ordinament\w+)\b.{0,40}\b(elenco|lista|griglia|tabella|ricerca|export)|\b(elenco|lista|griglia|export)\b.{0,40}\b(colonn[ae]|filtr[oi])/i,
  calcolo: /\b(calcol\w+|formula|soglia|aliquota|percentuale|arrotondament\w+|scont[oi])\b/i,
  permesso: /\b(permess[oi]|autorizzazion\w+|ruol[oi]|abilita\w*|profil[oi])\b/i,
  alert: /\b(alert|avvis[oi]|banner|toast|notifica|warning)\b/i,
};
// A script that changes the database, wherever the repo keeps it: src/main/resources/ddl/DDL_105_x_Changelog.yaml counts too
export const isDbScript = (f) => /\.sql$/i.test(f) || (/\.(xml|ya?ml|json)$/i.test(f) && /changelog|liquibase|\/migrations?\/|(^|\/)d[dm]l[_-]/i.test(f) && !/(^|\/)(application|bootstrap|pom|package|tsconfig|docker)[^/]*$/i.test(f));
// What kind of file a change touched: the base of the template statistics.
export const CATEGORIES = [
  ["changeset Liquibase", (f) => /db\/changelog|\/migrations?\//i.test(f) || (isDbScript(f) && !/\.sql$/i.test(f))],
  ["entità JPA", (f) => /\/(entity|entities|domain|model)\/[^/]+\.java$/.test(f)],
  ["DTO", (f) => /(Dto|DTO|Request|Response)\.java$/.test(f)],
  ["mapper", (f) => /Mapper(Impl)?\.java$/.test(f)],
  ["controller", (f) => /Controller\.java$/.test(f)],
  ["service", (f) => /Service(Impl)?\.java$/.test(f)],
  ["test BE", (f) => /src\/test\/java\//.test(f)],
  ["spec OpenAPI", (f) => /(openapi|swagger)[^/]*\.(ya?ml|json)$|\/(openapi|swagger)\//i.test(f)],
  ["export o report", (f) => /export|excel|xlsx|csv|report|stampa|print|pdf/i.test(f)],
  ["audit o storico", (f) => /audit|envers|storico/i.test(f)],
  ["permessi", (f) => /security|permission|authori[sz]|\broles?\b/i.test(f)],
  ["filtri o ricerca", (f) => /filter|search|ricerca|criteria/i.test(f)],
  ["sistema legacy", (f) => /legacy/i.test(f)],
  ["i18n", (f) => /(^|\/)(locales?|i18n|translations?)\//.test(f)],
  ["client API FE", (f) => /\/api\/.*\.(ts|tsx|js)$|Api\.(ts|js)$|client\.(ts|js)$/.test(f)],
  ["mock MSW", (f) => /(^|\/)mocks?\/|handlers\.(ts|js)$/.test(f)],
  ["stories", (f) => /\.stories\.(t|j)sx?$/.test(f)],
  ["e2e", (f) => /(^|\/)(e2e|cypress|playwright)\//.test(f)],
  ["test FE", (f) => /\.(test|spec)\.(t|j)sx?$/.test(f) && !/(^|\/)(e2e|cypress|playwright)\//.test(f)],
  ["componenti FE", (f) => /\.(tsx|jsx)$/.test(f) && !/\.(test|spec|stories)\./.test(f)],
];
export const categoriesOf = (file) => CATEGORIES.filter(([, test]) => test(file)).map(([name]) => name);

// ---------------- Azure DevOps: see azure.mjs (MCP server of opencode, or the Azure CLI)
export function azureOf(r) {
  const a = r.overrides?.azure ?? r.git?.azure;
  if (!a?.project || !a?.repo || !(a.url || a.org)) return null;
  const url = a.url ?? `https://dev.azure.com/${a.org}`;
  if (![a.project, a.repo].every((x) => /^[\w .()-]+$/.test(x)) || !/^https?:\/\/[\w.:/%-]+$/.test(url)) return null;
  return { url: url.replace(/\/$/, ""), project: a.project, repo: a.repo };
}
export function azureConfigs(root) {
  const stack = loadStack(root);
  return Object.fromEntries(Object.entries(stack.repos ?? {}).map(([n, r]) => [n, azureOf(r)]).filter(([, c]) => c));
}

// ---------------- cases
export const kindsOf = (text) => KINDS.filter((k) => TITLE[k].test(text));
const ticketFrom = (text, kind) => (text ? ticketOf(text, kind) : null);

function classify(c) {
  const titleText = [c.workItem?.title, ...c.prs.map((p) => p.title), ...c.commits.map((x) => x.subject)].filter(Boolean).join(" · ");
  const cats = new Set(c.commits.flatMap((x) => x.files.flatMap(categoriesOf)));
  const kinds = new Set();
  for (const k of KINDS) if (TITLE[k].test(titleText)) kinds.add(k);
  const signals = new Set(c.commits.flatMap((x) => x.signals));
  const fieldShape = (cats.has("changeset Liquibase") ? 2 : 0) + (cats.has("DTO") ? 2 : 0) + (cats.has("entità JPA") ? 1 : 0) + (cats.has("i18n") ? 1 : 0) + (cats.has("componenti FE") ? 1 : 0);
  if (signals.has("campo") || fieldShape >= 5) kinds.add("campo");
  if (signals.has("obbligatorieta") && !kinds.has("campo")) kinds.add("obbligatorieta");
  if (signals.has("modale")) kinds.add("modale");
  if (signals.has("alert") && kinds.size === 0) kinds.add("alert");
  return KINDS.filter((k) => kinds.has(k));
}

function planCases(root) {
  const out = [];
  for (const id of listPlans(root)) {
    let plan, state;
    try { plan = loadPlan(root, id); state = loadState(root, id); } catch { continue; }
    if (!plan?.title) continue;
    const failures = (plan.todos ?? []).map((t) => [t, state.todos?.[t.id]]).filter(([, s]) => s && (s.lastFailure || ["failed", "blocked"].includes(s.status)))
      .map(([t, s]) => `${t.id} (${t.repo}): ${s.lastFailure?.kind ?? s.status}${s.lastFailure?.summary ? ` · ${clip(s.lastFailure.summary, 120)}` : ""}`).slice(0, 4);
    out.push({
      id: `plan:${plan.id}`, source: "plan", plan: plan.id, ticket: /^\d+$/.test(String(plan.id)) ? String(plan.id) : null,
      title: plan.title, why: clip(plan.why ?? "", 200), date: String(plan.history?.at(-1)?.at ?? "").slice(0, 10),
      template: plan.template?.id ?? null, params: plan.template?.params ?? null,
      kinds: KINDS.includes(plan.template?.id) ? [plan.template.id] : [],
      repos: Object.keys(plan.repos ?? {}),
      decisions: (plan.decisions ?? []).map((d) => ({ id: d.id, title: clip(d.title, 120), status: d.status })),
      failures, commits: [], prs: [], reviews: [],
    });
  }
  return out;
}

// The words of the app: key of a translation and what people read, from the Italian files if there are.
const WORDS_FILE = /(^|\/)(locales?|i18n|translations?|lang|messages?)[^/]*(\/|\.).*\.?(json|properties)$|(^|\/)messages[^/]*\.properties$/i, IT = /(^|[/_.-])it([_-]IT)?([/_.-])/i;
async function labelsOf(dir) {
  const r = await git(dir, ["ls-files", "-z", "--", "*.json", "*.properties"]), all = r.out.split("\0").filter((f) => WORDS_FILE.test(f) && !/(^|\/)(test|node_modules|target|dist)\//.test(f)), it = all.filter((f) => IT.test(f)), out = []; let size = 0;
  for (const f of (it.length ? it : all).slice(0, 60)) {
    let text; try { text = fs.readFileSync(path.join(dir, f), "utf8"); } catch { continue; } if ((size += text.length) > 3_000_000) break;
    if (f.endsWith(".json")) { const go = (x, k) => { for (const [a, v] of Object.entries(x)) if (typeof v === "string") { if (v.length < 60) out.push([k ? `${k}.${a}` : a, v]); } else if (v && typeof v === "object" && !Array.isArray(v)) go(v, k ? `${k}.${a}` : a); }; try { go(JSON.parse(text), ""); } catch { /* not a list of labels */ } }
    else for (const m of text.matchAll(/^([\w.-]+)\s*=\s*(.{2,60})$/gm)) out.push([m[1], m[2].trim()]);
  }
  return out.slice(0, 20_000);
}

// A fix that came soon after on the same few files: the thing to look at before doing the same again.
const FIX = /\b(fix|bug|hotfix|bugfix|corre(tt|zion)\w*|errore|regressione|anomalia)\b/i;
export const isFix = (c) => c.workItem?.type === "Bug" || FIX.test(c.title ?? "") || c.commits.some((x) => /^(fix|hotfix|bugfix)\b/i.test(x.subject));
function after(cases) {
  const touched = new Map(), real = cases.filter((c) => c.commits.length); // file → cases, newest first
  for (const c of real) for (const f of new Set(c.commits.flatMap((x) => x.files.map((p) => `${x.repo}:${p}`)))) { const l = touched.get(f); if (l) l.push(c); else touched.set(f, [c]); }
  for (const c of real) { c.fixedBy = []; const r = c.commits[0]?.subject.match(/^Revert "(.+?)"?$/); if (r) for (const x of real) if (x !== c && x.commits.some((k) => k.subject.startsWith(r[1].slice(0, 100)))) x.reverted = true; }
  for (const c of real) {
    if (!isFix(c) || !c.date) continue; const mine = [...new Set(c.commits.flatMap((x) => x.files.map((p) => `${x.repo}:${p}`)))].filter((f) => touched.get(f).length <= 8 && !/(^|[/:])(pom\.xml|package\.json|change-?log[^/]*|.*\.(md|rst|properties|ya?ml))$/i.test(f)); if (!mine.length) continue;
    const n = new Map(); for (const f of mine) for (const x of touched.get(f)) if (x !== c && x.date <= c.date && x.date && Date.parse(c.date) - Date.parse(x.date) <= 45 * 864e5 && x.id !== c.id) (n.get(x) ?? n.set(x, []).get(x)).push(f);
    for (const [x, files] of n) if (files.length / mine.length >= 0.3 && x.fixedBy.length < 3) x.fixedBy.push({ id: c.id, ticket: c.ticket, title: clip(c.title, 140), date: c.date, files: files.slice(0, 3).map((f) => path.basename(f)) });
  }
}

const building = new Map(), breathe = () => new Promise((r) => setImmediate(r)); // opencode is in this process: never one long piece
// client: an Azure backend from azure.mjs (the MCP server inside opencode); default: the Azure CLI. maxAge: Azure is left alone if it answered less than this ago.
export async function buildHistory(root, opts = {}) {
  const key = path.resolve(root), now = building.get(key);
  if (now) { await now.promise.catch(() => {}); if (now.azure || opts.azure === false) return loadHistory(root); return buildHistory(root, opts); }
  const mine = { azure: opts.azure !== false, promise: build(root, opts) }; building.set(key, mine);
  try { return await mine.promise; } finally { building.delete(key); }
}
export const historyBuilding = (root) => building.has(path.resolve(root));
// Old enough to look for news, or written by a version that knew less.
export const historyAge = (h) => (!h || h.version !== VERSION ? Infinity : Date.now() - Date.parse(h.builtAt));

async function build(root, { azure = true, client = null, months = 24, threads = 30, maxAge = 0, onLog = () => {} } = {}) {
  const stack = loadStack(root), prev = loadHistory(root) ?? {};
  const repos = stack.calibrated && Object.keys(stack.repos ?? {}).length ? stack.repos : Object.fromEntries(Object.entries(findRepos(root)).map(([n, p]) => [n, { path: p }]));
  const tickets = Object.values(repos).map((r) => r.git?.ticket).filter(Boolean);
  const ticketKind = tickets.sort((a, b) => tickets.filter((x) => x === b).length - tickets.filter((x) => x === a).length)[0] ?? "AB#";

  // 1. Commits of every repo, grouped by ticket across repos.
  const byKey = new Map(), shaToKey = new Map(), got = { commits: 0, prs: 0, workItems: 0, threads: 0 }, labels = [], errors = [];
  const caseFor = (key, seed = {}) => {
    if (!byKey.has(key)) byKey.set(key, { id: key, source: "git", ticket: null, title: "", date: "", commits: [], prs: [], reviews: [], workItem: null, ...seed });
    return byKey.get(key);
  };
  for (const [name, r] of Object.entries(repos)) {
    const dir = path.resolve(root, r.path ?? name); if (!fs.existsSync(path.join(dir, ".git"))) continue;
    let res; try { res = await aside("commits.mjs", "readCommits", [root, dir, { months }]); } catch (e) { errors.push(`${name}: ${e.message}`); onLog(`${name}: ${e.message}`); continue; }
    got.commits += res.read; onLog(`${name}: ${res.commits.length} commit${res.from === "all" ? "" : res.read ? `, ${res.read} nuovi` : ", nessuno nuovo"}`);
    for (const c of res.commits) { if (c.noisy) continue; const ticket = ticketOf(c.subject, ticketKind), key = ticket ? `t:${ticket}` : `c:${c.sha}`; caseFor(key, { ticket }).commits.push({ repo: name, ...c, ticket }); shaToKey.set(c.sha, key); }
    labels.push(...(await labelsOf(dir)));
  }

  // 2. Azure: what it already said, then the completed PRs that are new.
  const status = { azure: "non usato", via: null, errors };
  const configs = Object.fromEntries(Object.entries(repos).map(([n, r]) => [n, azureOf(r)]).filter(([, c]) => c));
  const memory = Object.keys(configs).length ? new AzureMemory(Object.values(configs)[0], configs) : null, known = memory?.data; memory?.adopt(prev.azureCache);
  const api = azure && memory && memory.age() >= maxAge ? (client ?? cliAzure(root)) : null; let live = false;
  if (memory && !api) status.azure = known.at ? "da memoria" : status.azure;
  if (api) {
    const ready = await api.ready();
    if (!ready.ok) status.azure = `saltato: ${ready.error}`;
    else {
      const bad = []; status.via = api.kind === "mcp" ? `MCP ${api.server}` : "Azure CLI";
      for (const [name, cfg] of Object.entries(configs)) { const r = await memory.readPrs(api, cfg); if (!r.ok) bad.push(`${name} PR: ${r.error}`); else onLog(`${name}: ${r.added ? `${r.added} PR nuove` : "nessuna PR nuova"}`); }
      errors.push(...bad); live = bad.length < Object.keys(configs).length; status.azure = live ? "ok" : `saltato: ${bad[0]}`;
    }
  }
  const shaOf = new Map(); for (const [sha, id] of Object.entries(known?.commitPrs ?? {})) if (id && shaToKey.has(sha) && !shaOf.has(id)) shaOf.set(id, sha);
  const attach = (name, p) => {
    const ticket = ticketFrom(p.title, ticketKind) ?? ticketFrom(p.description, ticketKind) ?? p.branch.match(/(?:^|\/)(\d{3,7})(?:\D|$)/)?.[1] ?? null;
    // Merge commit of a squash merge (az), or the PR that Azure gave for a commit (MCP).
    const viaSha = (p.mergeSha && shaToKey.get(p.mergeSha)) || (shaOf.has(p.id) && shaToKey.get(shaOf.get(p.id))) || null;
    let k;
    if (ticket) k = caseFor(`t:${ticket}`, { ticket }); else if (viaSha && byKey.has(viaSha)) k = byKey.get(viaSha); else k = caseFor(`pr:${name}:${p.id}`);
    // A ticketless commit whose PR has a ticket joins that ticket's case.
    if (ticket && viaSha && viaSha !== k.id && byKey.has(viaSha)) { k.commits.push(...byKey.get(viaSha).commits); for (const c of byKey.get(viaSha).commits) shaToKey.set(c.sha, k.id); byKey.delete(viaSha); }
    if (!k.prs.some((x) => x.id === p.id && x.repo === name)) k.prs.push({ ...p, repo: name });
  };
  if (memory) for (const [name, cfg] of Object.entries(configs)) for (const p of memory.prsOf(cfg)) attach(name, p);

  // 3. Work item titles (they decide the kind of change better than commit subjects).
  if (live) {
    const ids = [...new Set([...byKey.values()].map((c) => Number(c.ticket)).filter((n) => Number.isInteger(n) && n > 0))], r = await memory.readWorkItems(api, Object.values(configs)[0], ids);
    if (!r.ok) errors.push(`work item: ${r.error}`);
  }
  const finish = () => {
    for (const c of byKey.values()) {
      if (c.ticket && known?.workItems[c.ticket]) c.workItem = known.workItems[c.ticket];
      c.title = c.workItem?.title || c.prs[0]?.title || c.commits[0]?.subject || c.id;
      c.date = [...c.commits.map((x) => x.date), ...c.prs.map((p) => p.closed)].filter(Boolean).sort().at(-1) ?? "";
      c.repos = [...new Set([...c.commits.map((x) => x.repo), ...c.prs.map((p) => p.repo)])];
      c.kinds = classify(c);
    }
  };
  finish();

  // 4. Classified changes still without a PR: ask Azure which PR holds their commits (MCP only).
  if (live && api.prsByCommits) {
    const old = new Date(Date.now() - 21 * 864e5).toISOString().slice(0, 10); // a commit of these days may still get its PR
    for (const [name, cfg] of Object.entries(configs)) {
      const shas = [...byKey.values()].filter((c) => c.kinds.length && !c.prs.some((p) => p.repo === name)).flatMap((c) => c.commits.filter((x) => x.repo === name && (!(x.sha in known.commitPrs) || (known.commitPrs[x.sha] === null && x.date > old && Date.now() - Date.parse(known.noPr[x.sha] ?? 0) > 864e5))).map((x) => x.sha)).slice(0, 200);
      for (let i = 0; i < shas.length; i += 50) {
        const r = await api.prsByCommits(cfg, shas.slice(i, i + 50));
        if (!r.ok) { errors.push(`${name} PR per commit: ${r.error}`); break; }
        for (const sha of shas.slice(i, i + 50)) { known.commitPrs[sha] = r.data.byCommit[sha] ?? null; if (!known.commitPrs[sha]) known.noPr[sha] = new Date().toISOString(); }
        memory.addPrs(cfg, r.data.prs);
        for (const p of r.data.prs) {
          const sha = Object.keys(r.data.byCommit).find((k) => r.data.byCommit[k] === p.id), key = sha && shaToKey.get(sha);
          if (key && byKey.has(key) && !byKey.get(key).prs.some((x) => x.id === p.id)) byKey.get(key).prs.push({ ...p, repo: name });
        }
        memory.save();
      }
    }
    finish();
  }

  // 5. Review comments, newest classified cases first: some at a time, the ones already read stay.
  if (live) {
    const wanted = [...byKey.values()].filter((c) => c.kinds.length).sort((a, b) => b.date.localeCompare(a.date)).flatMap((c) => c.prs).filter((p) => !known.threads[p.id] && configs[p.repo]).slice(0, threads);
    for (const p of wanted) { const r = await memory.readThreads(api, configs[p.repo], p.id); if (!r.ok) { errors.push(`commenti PR ${p.id}: ${r.error}`); break; } }
    memory.save();
  }
  for (const c of byKey.values()) c.reviews = c.prs.flatMap((p) => (known?.threads[p.id] ?? []).map((n) => ({ ...n, repo: p.repo, pr: p.id })));

  const cases = [...byKey.values(), ...planCases(root)].sort((a, b) => String(b.date).localeCompare(String(a.date))); await breathe(); after(cases);
  if (memory) Object.assign(got, memory.got);
  await breathe(); const pairs = cases.filter((c) => c.commits.length).map((c) => [tokens(c.title), tokens(c.commits.flatMap((x) => [...(x.names ?? []), ...x.files.map((f) => path.basename(f).replace(/\.\w+$/, ""))]).join(" "))]);
  const history = { version: VERSION, builtAt: new Date().toISOString(), months, ticketKind, status, got, repos: Object.keys(repos), lexicon: learn({ labels, pairs }), cases };
  await breathe(); writeCache(historyFile(root), history);
  return history;
}
// ---------------- what the team usually does, per kind of change
export function kindStats(history, kind) {
  const cases = (history?.cases ?? []).filter((c) => c.source !== "plan" && c.kinds?.includes(kind) && c.commits.some((x) => x.files.length));
  const cat = new Map(), file = new Map();
  for (const c of cases) {
    const seenCat = new Set(), seenFile = new Set();
    for (const x of c.commits) for (const f of x.files) {
      const key = `${x.repo}:${f}`;
      if (!seenFile.has(key)) { seenFile.add(key); file.set(key, (file.get(key) ?? 0) + 1); }
      for (const name of categoriesOf(f)) {
        if (!cat.has(name)) cat.set(name, { name, count: 0, samples: new Map() });
        const e = cat.get(name);
        if (!seenCat.has(name)) { seenCat.add(name); e.count++; }
        e.samples.set(key, (e.samples.get(key) ?? 0) + 1);
      }
    }
  }
  const n = cases.length;
  const split = (key) => { const i = key.indexOf(":"); return { repo: key.slice(0, i), path: key.slice(i + 1) }; };
  return {
    kind, cases: n,
    categories: [...cat.values()].map((e) => ({ name: e.name, count: e.count, share: n ? e.count / n : 0, samples: [...e.samples.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => split(k)) })).sort((a, b) => b.count - a.count),
    files: [...file.entries()].filter(([, v]) => v >= 2).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => ({ ...split(k), count: v, share: n ? v / n : 0 })),
  };
}

// Earlier choices for a template's parameters, from the plans made with it.
export function paramStats(history, templateId) {
  const out = {};
  for (const c of history?.cases ?? []) {
    if (c.source !== "plan" || c.template !== templateId || !c.params) continue;
    for (const [k, v] of Object.entries(c.params)) {
      if (typeof v !== "string" || v.length > 40) continue;
      (out[k] ??= {})[v] = (out[k][v] ?? 0) + 1;
    }
  }
  return Object.fromEntries(Object.entries(out).map(([k, m]) => [k, Object.entries(m).sort((a, b) => b[1] - a[1])]));
}

export function historySummary(history) {
  const cases = history.cases;
  const by = Object.fromEntries(KINDS.map((k) => [k, cases.filter((c) => c.kinds?.includes(k)).length]));
  const notes = cases.filter((c) => c.kinds?.length).flatMap((c) => c.reviews ?? []);
  return {
    cases: cases.length, git: cases.filter((c) => c.source === "git").length, plans: cases.filter((c) => c.source === "plan").length,
    withWorkItem: cases.filter((c) => c.workItem).length, withPr: cases.filter((c) => c.prs?.length).length,
    reviews: notes.length, byKind: by, azure: history.status?.azure, via: history.status?.via, errors: history.status?.errors ?? [],
    reviewSamples: notes.slice(0, 15).map((r) => `${r.repo}: ${r.text}`),
  };
}
