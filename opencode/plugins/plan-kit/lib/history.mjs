// Similar cases. An index of past changes (git, Azure DevOps, earlier plan-kit plans) and a word
// search over it. No AI and no external service: the architect gets the 2-3 closest cases in short form,
// templates get numbers ("9 of 11 field changes also touched the export").
import fs from "node:fs";
import path from "node:path";
import { git } from "./git.mjs";
import { readJson, writeJson, clip } from "./util.mjs";
import { cliAzure } from "./azure.mjs";
import { ticketOf, loadTeam } from "./bootstrap.mjs";
import { loadStack, findRepos } from "./stack.mjs";
import { listPlans, loadPlan, loadState, planDir } from "./store.mjs";

export const historyFile = (root) => path.join(root, ".plans", "history.json");
export const loadHistory = (root) => readJson(historyFile(root), null);
export const similarFile = (root, id) => path.join(planDir(root, id), "similar.json");
export const loadSimilar = (root, id) => readJson(similarFile(root, id), null);

export const KINDS = ["campo", "obbligatorieta", "modale", "alert", "stato", "colonna", "calcolo", "permesso"];
// Code signals: added or removed lines that match (git -G, extended regex).
const PICKAXE = {
  campo: "addColumn|ADD COLUMN|add_column",
  obbligatorieta: "@NotNull|@NotBlank|addNotNullConstraint|nullable: false|\\.required\\(|nonempty\\(",
  modale: "<(Modal|Dialog|ConfirmDialog|ConfirmModal)\\b",
  alert: "<(Alert|Banner|Callout|MessageBar)\\b|toast\\(|useToast",
  stato: "z\\.(enum|nativeEnum)\\(|CHECK \\(.* IN \\(",
  permesso: "@PreAuthorize|@Secured|@RolesAllowed|hasAnyRole|hasRole\\(",
};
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
// What kind of file a change touched: the base of the template statistics.
export const CATEGORIES = [
  ["changeset Liquibase", (f) => /db\/changelog|liquibase|\/migrations?\//i.test(f)],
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

const MAX_FILES = 40, NOISY = 80;

// ---------------- git
async function gitCommits(dir, repo, { since, ticketKind }) {
  const r = await git(dir, ["log", `--since=${since}`, "-n", "3000", "--no-merges", "--name-only", "--format=@@%H%x09%P%x09%ad%x09%s", "--date=short"]);
  const signals = {};
  for (const k of KINDS) {
    if (!PICKAXE[k]) { signals[k] = new Set(); continue; }
    const p = await git(dir, ["log", `--since=${since}`, "-n", "3000", "--no-merges", "--format=%H", "-G", PICKAXE[k]]);
    signals[k] = new Set(p.out.split("\n").filter(Boolean));
  }
  const out = [];
  for (const block of r.out.split("@@").filter(Boolean)) {
    const [head, ...files] = block.split("\n").map((l) => l.trim()).filter(Boolean);
    const [sha, parents, date, subject = ""] = head.split("\t");
    // The first commit, imports and mass reformatting tell nothing about how a change is made.
    if (!parents || /^(init|initial|import|first commit|reformat|merge)\b/i.test(subject)) continue;
    out.push({
      repo, sha, date, subject: clip(subject, 160), ticket: ticketOf(subject, ticketKind),
      noisy: files.length > NOISY, files: files.length > NOISY ? [] : files.slice(0, MAX_FILES), fileCount: files.length,
      signals: KINDS.filter((k) => signals[k].has(sha)),
    });
  }
  return out;
}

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

// Words of the parameters that name things (entity, field, label, screen, message), not repos or options.
export const paramWords = (params) => Object.entries(params ?? {}).filter(([k, v]) => !/Repo$/.test(k) && typeof v === "string" && v.length > 2 && !/^(sì|si|no|testo|tutti|fe\+be|solo-fe|solo-be)$/i.test(v)).map(([, v]) => v);

export function caseText(c) {
  const files = c.commits.flatMap((x) => x.files.map((f) => path.basename(f).replace(/\.\w+$/, "")));
  // A plan made from a template shares the template's boilerplate with every sibling: only its own words count.
  const planWords = c.source === "plan" ? (c.template ? paramWords(c.params) : [...(c.decisions ?? []).map((d) => d.title), c.why]) : [];
  return [c.title, c.title, c.workItem?.tags, c.workItem?.description, ...c.prs.map((p) => `${p.title} ${p.description ?? ""}`),
    ...c.commits.map((x) => x.subject), ...new Set(files), ...planWords].filter(Boolean).join(" ");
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

// Build or refresh .plans/history.json. Git is read again each time (it is quick); Azure answers are cached.
// client: an Azure backend from azure.mjs (the MCP server inside opencode); default: the Azure CLI.
export async function buildHistory(root, { azure = true, client = null, since = "2.years.ago", threads = 30, onLog = () => {} } = {}) {
  const stack = loadStack(root);
  const prev = loadHistory(root) ?? {};
  const cache = { workItems: {}, threads: {}, prs: {}, commitPrs: {}, ...(prev.azureCache ?? {}) };
  const repos = stack.calibrated && Object.keys(stack.repos ?? {}).length
    ? stack.repos
    : Object.fromEntries(Object.entries(findRepos(root)).map(([n, p]) => [n, { path: p }]));
  const kinds = Object.values(repos).map((r) => r.git?.ticket).filter(Boolean);
  const ticketKind = kinds.sort((a, b) => kinds.filter((x) => x === b).length - kinds.filter((x) => x === a).length)[0] ?? "AB#";

  // 1. Commits of every repo, grouped by ticket across repos.
  const byKey = new Map();
  const keyOf = (ticket, sha) => (ticket ? `t:${ticket}` : `c:${sha}`);
  const caseFor = (key, seed = {}) => {
    if (!byKey.has(key)) byKey.set(key, { id: key, source: "git", ticket: null, title: "", date: "", commits: [], prs: [], reviews: [], workItem: null, ...seed });
    return byKey.get(key);
  };
  const shaToKey = new Map();
  for (const [name, r] of Object.entries(repos)) {
    const dir = path.resolve(root, r.path ?? name);
    if (!fs.existsSync(path.join(dir, ".git"))) continue;
    const commits = await gitCommits(dir, name, { since, ticketKind });
    onLog(`${name}: ${commits.length} commit`);
    for (const c of commits) {
      if (c.noisy) continue;
      const key = keyOf(c.ticket, c.sha);
      caseFor(key, { ticket: c.ticket }).commits.push(c);
      shaToKey.set(c.sha, key);
    }
  }

  // 2. Azure: completed PRs of each repo.
  const status = { azure: "non usato", via: null, errors: [] };
  const configs = Object.fromEntries(Object.entries(repos).map(([n, r]) => [n, azureOf(r)]).filter(([, c]) => c));
  const api = azure && Object.keys(configs).length ? (client ?? cliAzure(root)) : null;
  if (api) {
    const ready = await api.ready();
    if (!ready.ok) status.azure = `saltato: ${ready.error}`;
    else {
      status.azure = "ok"; status.via = api.kind === "mcp" ? `MCP ${api.server}` : "Azure CLI";
      for (const [name, cfg] of Object.entries(configs)) {
        const prs = await api.prs(cfg);
        if (prs.ok) cache.prs[name] = { at: new Date().toISOString(), list: prs.data };
        else status.errors.push(`${name} PR: ${prs.error}`);
      }
      if (status.errors.length === Object.keys(configs).length) status.azure = `saltato: ${status.errors[0]}`;
    }
  }
  const attach = (name, p) => {
    const ticket = ticketFrom(p.title, ticketKind) ?? ticketFrom(p.description, ticketKind) ?? p.branch.match(/(?:^|\/)(\d{3,7})(?:\D|$)/)?.[1] ?? null;
    // Merge commit of a squash merge (az) or a commit → PR answer cached from Azure (MCP).
    const shaOfPr = Object.entries(cache.commitPrs).find(([sha, id]) => id === p.id && shaToKey.has(sha))?.[0];
    const viaSha = (p.mergeSha && shaToKey.get(p.mergeSha)) || (shaOfPr && shaToKey.get(shaOfPr)) || null;
    let k;
    if (ticket) k = caseFor(`t:${ticket}`, { ticket });
    else if (viaSha && byKey.has(viaSha)) k = byKey.get(viaSha);
    else k = caseFor(`pr:${name}:${p.id}`);
    // A ticketless commit whose PR has a ticket joins that ticket's case.
    if (ticket && viaSha && viaSha !== k.id && byKey.has(viaSha)) { k.commits.push(...byKey.get(viaSha).commits); for (const c of byKey.get(viaSha).commits) shaToKey.set(c.sha, k.id); byKey.delete(viaSha); }
    if (!k.prs.some((x) => x.id === p.id && x.repo === name)) k.prs.push({ ...p, repo: name });
  };
  for (const [name, entry] of Object.entries(cache.prs)) if (repos[name]) for (const p of entry.list ?? []) attach(name, p);

  // 3. Work item titles (they decide the kind of change better than commit subjects).
  if (status.azure === "ok") {
    const cfg = Object.values(configs)[0];
    const ids = [...new Set([...byKey.values()].map((c) => Number(c.ticket)).filter((n) => Number.isInteger(n) && n > 0 && !cache.workItems[n]))];
    if (ids.length) {
      const wi = await api.workItems(cfg, ids);
      if (wi.ok) Object.assign(cache.workItems, wi.data); else status.errors.push(`work item: ${wi.error}`);
    }
  }
  const finish = () => {
    for (const c of byKey.values()) {
      if (c.ticket && cache.workItems[c.ticket]) c.workItem = cache.workItems[c.ticket];
      c.title = c.workItem?.title || c.prs[0]?.title || c.commits[0]?.subject || c.id;
      c.date = [...c.commits.map((x) => x.date), ...c.prs.map((p) => p.closed)].filter(Boolean).sort().at(-1) ?? "";
      c.repos = [...new Set([...c.commits.map((x) => x.repo), ...c.prs.map((p) => p.repo)])];
      c.kinds = classify(c);
    }
  };
  finish();

  // 4. Classified changes still without a PR: ask Azure which PR holds their commits (MCP only, cached).
  if (status.azure === "ok" && api.prsByCommits) {
    for (const [name, cfg] of Object.entries(configs)) {
      const shas = [...byKey.values()].filter((c) => c.kinds.length && !c.prs.some((p) => p.repo === name)).flatMap((c) => c.commits.filter((x) => x.repo === name).map((x) => x.sha)).filter((sha) => !(sha in cache.commitPrs)).slice(0, 200);
      for (let i = 0; i < shas.length; i += 50) {
        const r = await api.prsByCommits(cfg, shas.slice(i, i + 50));
        if (!r.ok) { status.errors.push(`${name} PR per commit: ${r.error}`); break; }
        for (const sha of shas.slice(i, i + 50)) cache.commitPrs[sha] = r.data.byCommit[sha] ?? null;
        const list = (cache.prs[name] ??= { at: new Date().toISOString(), list: [] }).list;
        for (const p of r.data.prs) {
          if (!list.some((x) => x.id === p.id)) list.push(p);
          const sha = Object.keys(r.data.byCommit).find((k) => r.data.byCommit[k] === p.id);
          const key = sha && shaToKey.get(sha);
          if (key && byKey.has(key) && !byKey.get(key).prs.some((x) => x.id === p.id)) byKey.get(key).prs.push({ ...p, repo: name });
        }
      }
    }
    finish();
  }

  // 5. Review comments, newest classified cases first; cached per PR.
  if (status.azure === "ok") {
    const wanted = [...byKey.values()].filter((c) => c.kinds.length).sort((a, b) => b.date.localeCompare(a.date)).flatMap((c) => c.prs).filter((p) => !cache.threads[`${p.repo}:${p.id}`] && configs[p.repo]).slice(0, threads);
    for (const p of wanted) {
      const r = await api.threads(configs[p.repo], p.id);
      if (r.ok) cache.threads[`${p.repo}:${p.id}`] = r.data; else { status.errors.push(`commenti PR ${p.id}: ${r.error}`); break; }
    }
  }
  for (const c of byKey.values()) c.reviews = c.prs.flatMap((p) => (cache.threads[`${p.repo}:${p.id}`] ?? []).map((n) => ({ ...n, repo: p.repo, pr: p.id })));

  const cases = [...byKey.values(), ...planCases(root)].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const history = { version: 1, builtAt: new Date().toISOString(), since, ticketKind, status, cases, azureCache: cache };
  writeJson(historyFile(root), history);
  return history;
}

// ---------------- search
const STOP = new Set(("il lo la i gli le un uno una di a da in con su per tra fra e o ed che non del della dei degli delle al allo alla ai agli alle dal dalla dai " +
  "nel nella nei nelle sul sulla sui come anche se piu ma quando dove chi oggi tutti the an of to for on and or with from by is are be this that it as at " +
  "aggiunto aggiunta aggiunti aggiungere aggiunge nuovo nuova nuovi nuove modifica modifiche modificato fix feat chore refactor wip java tsx ts js src main test ab").split(" "));
const stem = (w) => (w.length <= 4 ? w : w.replace(/(azioni|azione|ieta|mente|ita|eta|ivo|iva|ivi|ive|ato|ata|ati|ate|are|ere|ire|io|ia|ie|es|i|e|o|a|s)$/, ""));
const words = (text) => String(text ?? "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w) && !/^\d+$/.test(w));
export function tokens(text) {
  return words(text).map(stem).filter((w) => w.length > 1);
}

export function similar(history, { text = "", kind = null, files = [], exclude = [], limit = 3, glossary = {} } = {}) {
  const cases = (history?.cases ?? []).filter((c) => !exclude.includes(c.id));
  if (!cases.length) return [];
  const q = new Set(tokens(text));
  const shown = new Map(); // stem → the word as the user wrote it, for display
  for (const w of words(text)) if (!shown.has(stem(w))) shown.set(stem(w), w);
  const low = text.toLowerCase();
  for (const [k, v] of Object.entries(glossary ?? {})) if (k && low.includes(k.toLowerCase())) for (const w of tokens(v)) q.add(w);
  const docs = cases.map((c) => tokens(caseText(c)));
  const N = docs.length, avg = docs.reduce((s, d) => s + d.length, 0) / N || 1;
  const df = new Map();
  for (const d of docs) for (const w of new Set(d)) df.set(w, (df.get(w) ?? 0) + 1);
  const names = new Set(files.filter((f) => !/[*?{]/.test(f)).map((f) => path.basename(f).replace(/\.\w+$/, "").toLowerCase()));
  const newest = Date.now(), span = 730 * 864e5;
  return cases.map((c, i) => {
    const tf = new Map();
    for (const w of docs[i]) tf.set(w, (tf.get(w) ?? 0) + 1);
    let score = 0;
    const hit = [];
    for (const w of q) {
      const f = tf.get(w);
      if (!f) continue;
      const n = df.get(w);
      score += Math.log(1 + (N - n + 0.5) / (n + 0.5)) * ((f * 2.2) / (f + 1.2 * (0.25 + (0.75 * docs[i].length) / avg)));
      hit.push(shown.get(w) ?? w);
    }
    const fileHits = c.commits.flatMap((x) => x.files).filter((f) => names.has(path.basename(f).replace(/\.\w+$/, "").toLowerCase())).length;
    score += Math.min(fileHits, 3);
    const sameKind = kind && c.kinds?.includes(kind);
    if (sameKind) score = score * 1.5 + 1.5;
    if (c.source === "plan") score *= 0.8; // a plan says what was meant, a change what was done
    const age = c.date ? newest - Date.parse(c.date) : span;
    if (score > 0) score += 0.3 * Math.max(0, 1 - age / span);
    return { case: c, score: Math.round(score * 100) / 100, hit, sameKind: !!sameKind };
  }).filter((x) => x.hit.length || x.sameKind || x.score >= 1).sort((a, b) => b.score - a.score).slice(0, limit);
}

// Short form for an agent or the page: about 300-450 characters per case.
export function compactCase({ case: c, score, hit }) {
  const files = [...new Set(c.commits.flatMap((x) => x.files))];
  return {
    id: c.id, source: c.source, ticket: c.ticket, title: c.title, date: c.date, kinds: c.kinds, repos: c.repos, score, hit,
    workItem: c.workItem ? { id: c.workItem.id, type: c.workItem.type, state: c.workItem.state, url: c.workItem.url } : null,
    prs: c.prs.map((p) => ({ id: p.id, repo: p.repo, title: p.title, url: p.url })).slice(0, 4),
    commits: c.commits.map((x) => ({ repo: x.repo, sha: x.sha.slice(0, 9), subject: x.subject })).slice(0, 6),
    files: files.slice(0, 12).map((f) => f), fileCount: files.length,
    reviews: (c.reviews ?? []).slice(0, 4),
    plan: c.plan ?? null, template: c.template ?? null, decisions: c.decisions ?? [], failures: c.failures ?? [],
  };
}

export function formatCases(list) {
  if (!list.length) return "nessun caso simile nello storico";
  return list.map((x) => {
    const c = x.case ? compactCase(x) : x;
    const L = [`${c.ticket ? `[${c.ticket}] ` : ""}${c.title} · ${c.kinds?.join("/") || c.source} · ${c.date || "?"} · ${c.repos?.join(", ") || "-"}`];
    const links = [c.workItem && `work item ${c.workItem.url}`, c.prs.length && `PR ${c.prs.map((p) => `${p.id} (${p.repo})`).join(", ")}`].filter(Boolean);
    if (links.length) L.push(`  ${links.join(" · ")}`);
    if (c.commits.length) L.push(`  commit: ${c.commits.slice(0, 3).map((k) => `${k.repo}@${k.sha}`).join(", ")}`);
    if (c.files.length) L.push(`  file: ${c.files.map((f) => path.basename(f)).slice(0, 9).join(", ")}${c.fileCount > 9 ? ` (+${c.fileCount - 9})` : ""}`);
    if (c.reviews.length) L.push(`  review: ${c.reviews.slice(0, 3).map((r) => `«${clip(r.text, 110)}» (${r.repo})`).join(" · ")}`);
    if (c.plan) L.push(`  piano ${c.plan}${c.template ? ` (template ${c.template})` : ""}: ${c.decisions.slice(0, 3).map((d) => `${d.id} ${d.title} [${d.status}]`).join(" · ") || "-"}`);
    if (c.failures.length) L.push(`  problemi: ${c.failures.slice(0, 2).join(" · ")}`);
    if (c.hit?.length) L.push(`  in comune: ${c.hit.slice(0, 6).join(", ")}`);
    else if (c.foundBy) L.push(`  trovato da: ${c.foundBy}`);
    return L.join("\n");
  }).join("\n");
}

// Search for a saved plan and keep the result next to it (not in the plan: no new version, no new hash).
export function similarForPlan(root, plan, { limit = 3 } = {}) {
  const history = loadHistory(root);
  if (!history) return null;
  // From a template the todos are boilerplate: the request is in the title and the parameters.
  // A question has no todos: its own words, the reason and the files of the error
  const places = plan.look ? [...(loadState(root, plan.id).look?.errors?.groups ?? []).flatMap((g) => g.places ?? []), ...(plan.look.rules ?? [])].filter((p) => p.file).slice(0, 6) : [];
  const text = (plan.look ? [plan.title, plan.look.question, plan.look.cause] : plan.template ? [plan.title, ...paramWords(plan.template.params)] : [plan.title, plan.why, ...(plan.todos ?? []).map((t) => t.text)]).filter(Boolean).join(" ");
  const files = [...(plan.todos ?? []).flatMap((t) => t.allowedFiles ?? []), ...places.map((p) => p.file)];
  const list = similar(history, { text, kind: plan.template?.id ?? null, files, exclude: [`plan:${plan.id}`], limit, glossary: loadTeam(root)?.glossary });
  const saved = { plan: plan.id, at: new Date().toISOString(), indexAt: history.builtAt, cases: list.map(compactCase) };
  fs.mkdirSync(planDir(root, plan.id), { recursive: true });
  writeJson(similarFile(root, plan.id), saved);
  return saved;
}

// Work items found by Azure's own text search (MCP search_workitem): older or ticketless cases that the
// local index does not hold. Known ones are added from the index; unknown ones as "work item only".
export async function addAzureMatches(root, saved, client, text, { max = 2 } = {}) {
  if (!client?.search || !saved) return saved;
  const cfg = Object.values(azureConfigs(root))[0];
  if (!cfg) return saved;
  const r = await client.search(cfg, clip(text, 200), 6);
  if (!r.ok) return { ...saved, azureError: r.error };
  const history = loadHistory(root);
  const have = new Set(saved.cases.map((c) => String(c.ticket)));
  const extra = [];
  for (const w of r.data) {
    if (extra.length >= max || have.has(String(w.id))) continue;
    const known = history?.cases.find((c) => String(c.ticket) === String(w.id) && c.source !== "plan");
    const c = known ?? { id: `wi:${w.id}`, source: "azure", ticket: String(w.id), title: w.title, date: "", commits: [], prs: [], reviews: [], repos: [], workItem: { ...w } };
    if (!known) c.kinds = classify(c);
    extra.push({ ...compactCase({ case: c, score: 0, hit: [] }), foundBy: "ricerca Azure" });
    have.add(String(w.id));
  }
  const out = { ...saved, cases: [...saved.cases, ...extra] };
  if (saved.plan) writeJson(similarFile(root, saved.plan), out);
  return out;
}

// Review notes from the similar cases of a plan, for the workers of one repo.
export function lessonsFor(root, planId, repo, max = 4) {
  const s = loadSimilar(root, planId);
  const notes = (s?.cases ?? []).flatMap((c) => (c.reviews ?? []).filter((r) => r.repo === repo).map((r) => `${r.text}${r.file ? ` (${r.file})` : ""}`));
  return [...new Set(notes)].slice(0, max);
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
