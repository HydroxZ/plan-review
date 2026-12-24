// Templates: a plan built by code from a few parameters. The agent only extracts the parameters
// from the request and fills in what the template cannot know (exact files, edge cases).
//
// Placeholders in any string:  {{param}}  {{param|snake}}  {{be.compile}}  {{fe.components.modal.name}}  {{repo.be}}
// Filters: snake, kebab, pascal, camel, upper, lower, title
// Derived values: "derive": { "sqlType": [ { "if": {...}, "value": "..." }, { "value": "fallback" } ] }
// Conditions on any item:      "if": { "param": "required", "eq": "sì" } | { "param", "in": [] } | { "param", "ne" }
//                              | { "param", "set": true } | { "stack": "fe.e2e" } | { "all": [] } | { "any": [] } | { "not": {} }
import fs from "node:fs";
import { loadHistory, kindStats, paramStats } from "./history.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readJson, now, matchesAny } from "./util.mjs";
import { loadStack, profileOf } from "./stack.mjs";

const BUILTIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "templates");

export function listTemplates(root) {
  const out = new Map();
  for (const dir of [BUILTIN, path.join(root, ".plans", "templates")]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json") && !x.endsWith(".example.json"))) {
      const t = readJson(path.join(dir, f));
      if (t?.id) out.set(t.id, { ...t, source: dir === BUILTIN ? "plan-kit" : "team" });
    }
  }
  return [...out.values()];
}

export const loadTemplate = (root, id) => {
  const t = listTemplates(root).find((x) => x.id === id);
  if (!t) throw new Error(`Template "${id}" non trovato. Disponibili: ${listTemplates(root).map((x) => x.id).join(", ")}`);
  return t;
};

// ---------- strings
const words = (s) => String(s ?? "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9À-ÿ]+/).filter(Boolean);
const FILTERS = {
  snake: (s) => words(s).map((w) => w.toLowerCase()).join("_"),
  kebab: (s) => words(s).map((w) => w.toLowerCase()).join("-"),
  pascal: (s) => words(s).map((w) => w[0].toUpperCase() + w.slice(1)).join(""),
  camel: (s) => { const p = FILTERS.pascal(s); return p ? p[0].toLowerCase() + p.slice(1) : p; },
  upper: (s) => String(s).toUpperCase(),
  lower: (s) => String(s).toLowerCase(),
  title: (s) => { const t = String(s); return t ? t[0].toUpperCase() + t.slice(1) : t; },
};

function lookup(ctx, key) {
  const parts = key.split(".");
  let cur = ctx;
  for (const p of parts) { if (cur == null) return undefined; cur = cur[p]; }
  return cur;
}

// Returns { value, missing[] }. A string that is only "{{x}}" keeps the type of x (arrays, objects).
function renderString(str, ctx, missing, depth = 0) {
  // Stack values may hold placeholders themselves (e.g. globs with {{entity|pascal}}): render them too.
  const again = (v) => (typeof v === "string" && v.includes("{{") && depth < 3 ? renderString(v, ctx, missing, depth + 1) : v);
  const whole = str.match(/^\{\{\s*([\w.]+)(?:\|(\w+))?\s*\}\}$/);
  if (whole) {
    const v = lookup(ctx, whole[1]);
    if (v === undefined || v === null) { missing.push(whole[1]); return `⟨${whole[1]}?⟩`; }
    const val = Array.isArray(v) ? v.map(again) : again(v);
    return whole[2] ? FILTERS[whole[2]](val) : val;
  }
  return str.replace(/\{\{\s*([\w.]+)(?:\|(\w+))?\s*\}\}/g, (_, key, filter) => {
    const v = lookup(ctx, key);
    if (v === undefined || v === null) { missing.push(key); return `⟨${key}?⟩`; }
    const s = typeof v === "object" ? JSON.stringify(v) : String(again(v));
    return filter ? FILTERS[filter](s) : s;
  });
}

export function evalCond(c, ctx) {
  if (!c) return true;
  if (c.all) return c.all.every((x) => evalCond(x, ctx));
  if (c.any) return c.any.some((x) => evalCond(x, ctx));
  if (c.not) return !evalCond(c.not, ctx);
  if (c.stack) return !!lookup(ctx, c.stack);
  const v = lookup(ctx, c.param);
  if ("eq" in c) return v === c.eq;
  if ("ne" in c) return v !== c.ne;
  if ("in" in c) return c.in.includes(v);
  if ("nin" in c) return !c.nin.includes(v);
  if ("set" in c) return c.set ? v !== undefined && v !== null && v !== "" : !v;
  return !!v;
}

function renderDeep(node, ctx, missing) {
  if (typeof node === "string") return renderString(node, ctx, missing);
  if (Array.isArray(node)) return node.filter((x) => !(x && typeof x === "object" && "if" in x && !evalCond(x.if, ctx))).map((x) => renderDeep(x, ctx, missing)).flat();
  if (node && typeof node === "object") {
    // { "if": ..., "value": x } inside a list: a conditional value.
    if ("value" in node && Object.keys(node).every((k) => k === "if" || k === "value")) return renderDeep(node.value, ctx, missing);
    const out = {};
    for (const [k, v] of Object.entries(node)) if (k !== "if") out[k] = renderDeep(v, ctx, missing);
    return out;
  }
  return node;
}

// ---------- parameters
export function resolveParams(tpl, given, ctx) {
  const params = { ...given };
  const missing = [];
  for (const p of tpl.params ?? []) {
    if (p.if && !evalCond(p.if, { ...ctx, ...params })) continue;
    let v = params[p.id];
    if ((v === undefined || v === "") && p.default !== undefined) v = renderString(String(p.default), { ...ctx, ...params }, []);
    if (p.options && v !== undefined && v !== "" && !p.options.includes(v)) {
      missing.push({ id: p.id, label: p.label, options: p.options, problem: `"${v}" non è tra le opzioni` });
      continue;
    }
    if ((v === undefined || v === "") && p.required) { missing.push({ id: p.id, label: p.label, example: p.example, options: p.options, help: p.help }); continue; }
    if (v !== undefined) params[p.id] = v;
  }
  return { params, missing };
}

// ---------- instantiate
export function instantiate(root, templateId, { id, params: given = {}, title } = {}) {
  const tpl = loadTemplate(root, templateId);
  const stack = loadStack(root);
  const roleNames = (role) => Object.entries(stack.repos ?? {}).filter(([, r]) => r.role === role || r.role === "fullstack").map(([n]) => n);
  const auto = {};
  for (const role of ["be", "fe"]) { const names = roleNames(role); if (names.length === 1) auto[`${role}Repo`] = names[0]; }
  const base = { ...auto, ...given };
  const { params, missing } = resolveParams(tpl, base, { stack });
  if (!id) missing.unshift({ id: "id", label: "Id del piano (es. numero del work item)" });
  const history = loadHistory(root);
  if (missing.length) {
    // What the team chose for the same question in earlier plans: a hint, never an automatic answer.
    const past = paramStats(history, tpl.id);
    for (const m of missing) if (past[m.id]?.length) {
      const total = past[m.id].reduce((s, [, n]) => s + n, 0);
      m.history = past[m.id].slice(0, 3).map(([v, n]) => `${v} ${n}/${total}`).join(", ");
    }
    return { missing, template: { id: tpl.id, title: tpl.title } };
  }

  const profile = (role) => profileOf(stack, params[`${role}Repo`], role);
  const ctx = { ...params, be: profile("be"), fe: profile("fe"), repo: { be: params.beRepo, fe: params.feRepo } };
  // Derived values: the first case whose "if" holds (cases without "if" always hold).
  for (const [key, cases] of Object.entries(tpl.derive ?? {})) {
    const hit = cases.find((c) => evalCond(c.if, ctx));
    ctx[key] = hit ? renderString(String(hit.value), ctx, []) : "";
  }
  const unresolved = [];
  const body = renderDeep(tpl.plan, ctx, unresolved);

  // Repos actually used by the remaining todos.
  const repoOf = (r) => (r === "be" ? params.beRepo : r === "fe" ? params.feRepo : r);
  const todos = (body.todos ?? []).map((t) => ({ ...t, repo: repoOf(t.repo) }));
  const repos = {};
  for (const t of todos) repos[t.repo] = stack.repos?.[t.repo]?.path ?? t.repo;
  for (const t of [...(body.tests ?? []), ...(body.rules ?? [])]) if (t.repo) t.repo = repoOf(t.repo);
  for (const e of body.evidence ?? []) if (e.repo) e.repo = repoOf(e.repo);
  for (const a of body.anchors ?? []) if (a.repo) a.repo = repoOf(a.repo);

  // Files the team's own example touched that the template does not: added to the main todo of the repo.
  for (const [repo, extra] of Object.entries(stack.templateExtras?.[tpl.id] ?? {})) {
    const main = todos.find((t) => t.repo === repo && t.main) ?? todos.find((t) => t.repo === repo);
    if (!main) continue;
    const files = [].concat(extra.allowedFiles ?? extra ?? []);
    main.allowedFiles = [...new Set([...(main.allowedFiles ?? []), ...files])];
    main.read = [...new Set([...(main.read ?? []), ...files.filter((f) => !/[*?{]/.test(f))])];
    if (extra.note) main.instructions = `${main.instructions ?? ""} ${extra.note}`.trim();
  }
  for (const t of todos) delete t.main;
  // Drop commands whose stack value is unknown; keep the todo, flag it.
  const warnings = [];
  for (const t of todos) {
    const before = t.doneWhen?.length ?? 0;
    t.doneWhen = (t.doneWhen ?? []).filter((d) => d.run && !String(d.run).includes("⟨"));
    if (t.doneWhen.length < before) warnings.push(`${t.id}: ${before - t.doneWhen.length} comandi di verifica tolti (manca il profilo dello stack)`);
    t.allowedFiles = (t.allowedFiles ?? []).flat().filter(Boolean);
    t.read = (t.read ?? []).flat().filter((r) => r && !String(r).includes("⟨"));
  }
  // Remove references to items that conditions removed.
  const ids = new Set([...todos, ...(body.decisions ?? []), ...(body.contracts ?? []), ...(body.acceptance ?? []), ...(body.constraints ?? []), ...(body.tests ?? []), body.cases ?? {}, body.roles ?? {}].map((x) => x.id));
  const keep = (list) => (list ?? []).filter((r) => ids.has(r));
  for (const t of todos) { t.refs = keep(t.refs); t.dependsOn = keep(t.dependsOn); }
  for (const d of body.decisions ?? []) d.covers = keep(d.covers);
  for (const c of body.contracts ?? []) { c.consumers = keep(c.consumers); if (c.producer && !ids.has(c.producer)) delete c.producer; }
  for (const t of body.tests ?? []) t.covers = keep(t.covers);

  const finalChecks = {};
  for (const [role, list] of Object.entries(body.finalChecks ?? {})) {
    const repo = repoOf(role);
    if (!repos[repo]) continue;
    const ok = (list ?? []).filter((d) => d.run && !String(d.run).includes("⟨"));
    if (ok.length) finalChecks[repo] = ok;
  }

  const plan = {
    id: String(id),
    version: 1,
    status: "draft",
    title: title ?? body.title,
    why: body.why,
    risk: body.risk ?? "low",
    links: body.links ?? [],
    template: { id: tpl.id, params, calibrated: !!stack.calibrated && stack.calibrated !== false },
    repos,
    acceptance: body.acceptance ?? [],
    constraints: body.constraints ?? [],
    decisions: (body.decisions ?? []).map(({ auto: a, ...d }) => ({ ...d, status: a ? "approved" : "proposed", ...(a ? { approvedBy: "template" } : {}) })),
    contracts: body.contracts ?? [],
    impact: (body.impact ?? []).map((i) => ({ ...i, repo: repoOf(i.repo) })).filter((i) => repos[i.repo]),
    todos,
    tests: body.tests ?? [],
    rules: body.rules ?? [],
    assumptions: [
      ...(body.assumptions ?? []),
      ...(tpl.checklist ?? []).filter((c) => typeof c === "string" || evalCond(c.if, ctx))
        .map((c, i) => ({ id: `C${i + 1}`, kind: "check", text: renderString(typeof c === "string" ? c : c.text, ctx, []) })),
    ],
    evidence: body.evidence ?? [],
    anchors: body.anchors ?? [],
    finalChecks,
    ...(body.screens?.length ? { screens: body.screens } : {}), ...(body.cases ? { cases: body.cases } : {}), ...(body.roles ? { roles: body.roles } : {}),
    history: [{ version: 1, at: now(), by: `template ${tpl.id}`, reason: "piano generato dal template", ops: [] }],
  };
  // Questions in plain words, only for the decisions still open.
  const openD = new Set(plan.decisions.filter((d) => d.status === "proposed").map((d) => d.id));
  const questions = (body.questions ?? []).filter((q) => openD.has(q.decision));
  if (questions.length) plan.questions = questions;
  // What the team's past changes of this kind usually touched and this plan does not: a check, with the numbers.
  const stats = kindStats(history, tpl.id);
  if (stats.cases >= 3) {
    const notCovered = (sample) => !todos.some((t) => t.repo === sample.repo && matchesAny(sample.path, t.allowedFiles ?? []));
    const extra = stats.categories.filter((c) => c.share >= 0.5 && c.samples.length && c.samples.every(notCovered)).slice(0, 4);
    extra.forEach((c, i) => plan.assumptions.push({
      id: `H${i + 1}`, kind: "check", source: "history",
      text: `Storico: in ${c.count} modifiche su ${stats.cases} di questo tipo avete toccato anche ${c.name} (es. ${c.samples[0].repo}/${c.samples[0].path}). Serve anche qui?`,
    }));
  }
  const gaps = [...new Set(unresolved.filter((k) => k.startsWith("be.") || k.startsWith("fe.")))];
  if (gaps.length) warnings.push(`Profilo dello stack incompleto: ${gaps.join(", ")} → /plan calibra`);
  if (!stack.calibrated) warnings.push("Profilo dello stack non calibrato: uso i default Spring Boot + React");
  return { plan, warnings, next: tpl.next ? renderString(tpl.next, ctx, []) : undefined, template: { id: tpl.id, title: tpl.title } };
}
