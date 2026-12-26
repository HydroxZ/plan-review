// Checks a plan without any AI. Returns short messages, so an agent can fix them cheaply.
import { commandProblem } from "./safety.mjs";
import { dataProblems } from "./dml.mjs";
import { lookProblems, gridProblems } from "./look.mjs";
import { redCheck } from "./proof.mjs";
const COLLECTIONS = ["acceptance", "constraints", "decisions", "contracts", "todos", "tests", "rules", "assumptions", "evidence", "questions", "data", "extracts"];

export function validatePlan(plan) {
  const errors = [];
  const warnings = [];
  const err = (path, msg) => errors.push({ path, msg });
  const warn = (path, msg) => warnings.push({ path, msg });

  if (!plan || typeof plan !== "object") return { ok: false, errors: [{ path: "", msg: "il piano non è un oggetto JSON" }], warnings };
  for (const k of ["id", "title"]) if (!plan[k]) err(k, "obbligatorio");
  if (!Number.isInteger(plan.version) || plan.version < 1) err("version", "intero ≥ 1");
  if (!plan.repos || !Object.keys(plan.repos).length) err("repos", "dichiara almeno un repo: { nome: percorso relativo }");

  const ids = new Map();
  for (const c of COLLECTIONS) {
    const list = plan[c] ?? [];
    if (!Array.isArray(list)) { err(c, "deve essere una lista"); continue; }
    list.forEach((item, i) => {
      if (!item?.id) return err(`${c}[${i}]`, "manca id");
      if (ids.has(item.id)) err(`${c}/${item.id}`, `id duplicato (già in ${ids.get(item.id)})`);
      ids.set(item.id, c);
    });
  }
  for (const k of ["cases", "roles"]) if (plan[k]?.id) ids.set(plan[k].id, k);
  const exists = (ref) => ids.has(ref);
  const repos = new Set(Object.keys(plan.repos ?? {}));

  for (const a of plan.acceptance ?? []) if (!a.text) err(`acceptance/${a.id}`, "manca text");
  for (const v of plan.constraints ?? []) if (!v.text) err(`constraints/${v.id}`, "manca text");
  for (const d of plan.decisions ?? []) {
    if (!d.title) err(`decisions/${d.id}`, "manca title");
    if (!["proposed", "approved", "rejected", "superseded"].includes(d.status ?? "proposed")) err(`decisions/${d.id}/status`, "proposed|approved|rejected|superseded");
    for (const r of d.covers ?? []) if (!exists(r)) err(`decisions/${d.id}/covers`, `riferimento sconosciuto ${r}`);
  }
  for (const q of plan.questions ?? []) {
    const p = `questions/${q.id}`;
    if (!q.text) err(p, "manca text: la domanda in parole semplici");
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.some((o) => !o?.label)) err(`${p}/options`, "almeno due { label, effect }");
    // An answer may remove the decision it came from (e.g. "resta facoltativo"): then the question stays, answered.
    if (q.answer === undefined && !(plan.decisions ?? []).some((d) => d.id === q.decision)) err(`${p}/decision`, `decisione sconosciuta ${q.decision}`);
    if (!plan.template && q.options?.some((o) => o.set || o.ask)) err(`${p}/options`, "set e ask valgono solo nei piani da template: usa ops");
  }
  for (const c of plan.contracts ?? []) {
    if (!c.body) err(`contracts/${c.id}`, "manca body: il contratto deve essere esatto");
    if (c.producer && !exists(c.producer)) err(`contracts/${c.id}/producer`, `voce sconosciuta ${c.producer}`);
    for (const r of c.consumers ?? []) if (!exists(r)) err(`contracts/${c.id}/consumers`, `voce sconosciuta ${r}`);
  }

  const todos = plan.todos ?? [];
  if (!todos.length && !plan.data?.length && !plan.look) warn("todos", "nessuna voce da eseguire");
  for (const t of todos) {
    const p = `todos/${t.id}`;
    if (!t.text) err(p, "manca text");
    if (!repos.has(t.repo)) err(`${p}/repo`, `repo "${t.repo}" non in plan.repos`);
    if (!t.allowedFiles?.length) err(`${p}/allowedFiles`, "serve almeno un glob: è il perimetro dell'agente");
    if (!t.doneWhen?.length) warn(`${p}/doneWhen`, "senza comandi il controllo automatico non verifica nulla");
    for (const d of t.doneWhen ?? []) if (!d.run) err(`${p}/doneWhen`, "ogni voce vuole { run, label? }");
    if (t.redFirst && !redCheck(t)) err(`${p}/redFirst`, "serve un comando che lancia test in doneWhen, oppure { run }");
    for (const r of t.refs ?? []) if (!exists(r)) err(`${p}/refs`, `riferimento sconosciuto ${r}`);
    for (const r of t.dependsOn ?? []) if (!todos.some((x) => x.id === r)) err(`${p}/dependsOn`, `voce sconosciuta ${r}`);
  }
  if (plan.look?.kind === "errore" && todos.length && !todos.some((t) => t.redFirst)) warn("todos", "corregge un errore ma nessun passo lo mostra prima con un test: redFirst, oppure di' nel why perché non conviene");
  const cycle = findCycle(todos);
  if (cycle) err("todos", `dipendenze circolari: ${cycle.join(" → ")}`);

  for (const t of plan.tests ?? []) {
    for (const r of t.covers ?? []) if (!exists(r)) err(`tests/${t.id}/covers`, `riferimento sconosciuto ${r}`);
    if (t.repo && !repos.has(t.repo)) err(`tests/${t.id}/repo`, `repo "${t.repo}" sconosciuto`);
  }
  for (const s of plan.screens ?? []) {
    if (!s.id || !s.title || !Array.isArray(s.items)) { err("screens", "ogni schermata vuole { id, title, items }"); continue; }
    for (const i of s.items) if (!i.label || !["field", "button", "alert", "modal", "text", "list"].includes(i.kind) || !["same", "new", "changed", "removed"].includes(i.state ?? "same")) err(`screens/${s.id}`, "items: { kind: field|button|alert|modal|text|list, label, state: same|new|changed|removed }");
  }
  for (const r of plan.rules ?? []) {
    if (!["semgrep", "eslint"].includes(r.engine)) err(`rules/${r.id}/engine`, "semgrep|eslint");
    if (!r.config) err(`rules/${r.id}/config`, "manca la configurazione della regola");
    if (r.repo && !repos.has(r.repo)) err(`rules/${r.id}/repo`, `repo "${r.repo}" sconosciuto`);
  }
  for (const e of plan.evidence ?? []) {
    if (!["file", "grep", "cmd", "workitem", "none"].includes(e.type ?? "none")) err(`evidence/${e.id}/type`, "file|grep|cmd|workitem|none");
    if ((e.type === "file" || e.type === "grep") && !e.path) err(`evidence/${e.id}`, "manca path");
    if (e.type === "grep" && !e.pattern) err(`evidence/${e.id}`, "manca pattern");
    if (e.type === "cmd" && !e.run) err(`evidence/${e.id}`, "manca run");
  }
  if (Array.isArray(plan.data)) for (const [p, m] of dataProblems(plan)) err(p, m);
  for (const [p, m] of [...lookProblems(plan), ...gridProblems(plan)]) err(p, m);
  for (const c of planCommands(plan)) { const no = commandProblem(c.run); if (no) err(c.path, no); }
  for (const a of plan.acceptance ?? []) {
    const covered = todos.some((t) => t.refs?.includes(a.id)) || (plan.tests ?? []).some((t) => t.covers?.includes(a.id));
    if (!covered) warn(`acceptance/${a.id}`, "nessuna voce o test lo copre");
  }
  return { ok: errors.length === 0, errors, warnings };
}

// Every command of the plan that plan-kit runs by itself.
export function planCommands(plan) {
  return [
    ...(plan.todos ?? []).flatMap((t) => (t.doneWhen ?? []).map((d) => ({ path: `todos/${t.id}/doneWhen`, repo: t.repo, run: d.run }))),
    ...(plan.todos ?? []).filter((t) => t.redFirst?.run).map((t) => ({ path: `todos/${t.id}/redFirst`, repo: t.repo, run: t.redFirst.run })),
    ...Object.entries(plan.finalChecks ?? {}).flatMap(([repo, l]) => (l ?? []).map((d) => ({ path: `finalChecks/${repo}`, repo, run: d.run }))),
    ...(plan.tests ?? []).map((t) => ({ path: `tests/${t.id}/run`, repo: t.repo, run: t.run })),
    ...(plan.evidence ?? []).filter((e) => e.type === "cmd").map((e) => ({ path: `evidence/${e.id}/run`, repo: e.repo, run: e.run })),
  ].filter((c) => c.run);
}

function findCycle(todos) {
  const deps = new Map(todos.map((t) => [t.id, t.dependsOn ?? []]));
  const seen = new Map();
  const visit = (id, stack) => {
    if (seen.get(id) === 1) return [...stack.slice(stack.indexOf(id)), id];
    if (seen.get(id) === 2) return null;
    seen.set(id, 1);
    for (const d of deps.get(id) ?? []) { const c = visit(d, [...stack, id]); if (c) return c; }
    seen.set(id, 2);
    return null;
  };
  for (const t of todos) { const c = visit(t.id, []); if (c) return c; }
  return null;
}

export function formatErrors(result, max = 15) {
  const lines = result.errors.slice(0, max).map((e) => `✗ ${e.path}: ${e.msg}`);
  if (result.errors.length > max) lines.push(`… altri ${result.errors.length - max} errori`);
  lines.push(...result.warnings.slice(0, 5).map((w) => `~ ${w.path}: ${w.msg}`));
  return lines.join("\n");
}
