// Where a plan is in its life, in words for the page: decide → follow → close → done, plus the archive and the
// look back at a finished plan ("col senno di poi"). No AI in here.
import { isLook } from "./look.mjs";
import fs from "node:fs";
import { listPlans, loadPlan, loadState, savePlan, todoState, repoDir } from "./store.mjs";
import { isApproved } from "./approval.mjs";
import { acceptanceStatus, loadOutcome, patchOutcome, repoNames, workItemOf } from "./outcome.mjs";
import { questionsOf } from "./questions.mjs";
import { git, refOf, targetBranch } from "./git.mjs";
import { readiness } from "./run.mjs";
import { now, clip } from "./util.mjs";
import { usageView } from "./usage.mjs";

export function momentOf(plan, state, outcome) {
  if (isLook(plan)) return "look"; // a question: there is nothing to approve
  if (!isApproved(plan)) return "decide";
  const run = state.execution?.status ?? "idle";
  if (outcome?.closedAt && ["idle", "done"].includes(run)) return "done";
  return run === "done" ? "close" : "follow";
}

// Low risk, one repo, nothing to decide, no database and no API: one screen and one yes.
export function isShort(plan) {
  return plan.risk === "low" && Object.keys(plan.repos ?? {}).length === 1 && (plan.todos ?? []).length <= 4 &&
    !questionsOf(plan).some((q) => q.open) && !(plan.questions ?? []).length && !plan.data?.length && !plan.cases && !plan.roles &&
    !(plan.contracts ?? []).some((c) => ["db", "api", "event", "permission"].includes(c.kind) || c.breaking) &&
    !readiness(plan, { approval: false }).length;
}

// What stops the work and what the user can answer. choices: ids understood by the page and by resolveStop().
export function stopsOf(root, plan, state) {
  const out = [], ex = state.execution ?? {}, names = repoNames(root, plan);
  for (const t of plan.todos ?? []) {
    const ts = todoState(state, t.id), f = ts.failure;
    const prop = (state.proposals ?? []).find((p) => p.status === "open" && p.target === t.id);
    if (!["failed", "blocked"].includes(ts.status)) continue;
    const base = { todo: t.id, proposal: prop?.id, output: f?.excerpt }, fresh = ts.saved ? ["fresh"] : [];
    if (prop) out.push({ ...base, title: `«${t.text}»: c'è una correzione pronta`, text: prop.title, choices: ["apply", "skip"] });
    else if (ts.status === "blocked") out.push({ ...base, title: `«${t.text}» aspetta una tua decisione`, text: ts.blocked?.reason, choices: ["fix", "retry", ...fresh, "skip"] });
    else if (["incomplete", "error"].includes(f?.kind)) out.push({ ...base, title: `«${t.text}» si è interrotto`, text: `${f.kind === "error" ? "La sessione dell'agente è caduta." : "L'agente si è fermato senza chiudere il passo."}${ts.saved ? " Il lavoro fatto è al sicuro: riprendo da lì." : ""}`, choices: ["resume", ...fresh, "skip"] });
    else if (f?.kind === "allowlist") out.push({ ...base, title: `«${t.text}» deve toccare ${f.files.length === 1 ? "un file non previsto" : `${f.files.length} file non previsti`}`, text: `${f.files.slice(0, 4).join(", ")}${f.files.length > 4 ? "…" : ""}. Lo aggiungo al piano?${ts.saved ? " Il lavoro fatto è al sicuro." : ""}`, choices: ["allow", "retry", ...fresh, "skip"] });
    else if (f?.kind === "empty") out.push({ ...base, title: `«${t.text}»: l'agente dice fatto, ma non ha cambiato niente`, text: "Se il lavoro c'era già, salta il passo. Altrimenti riprova con una nota.", choices: ["retry", "skip"] });
    else if (f?.kind === "tests") out.push({ ...base, title: `«${t.text}» rende i test più facili`, text: `Per far passare i controlli l'agente ha tolto o alleggerito ${f.list?.[0]?.clean?.n === 1 ? "un test" : "dei test"}. Se è quello che vuoi, va avanti così.`, choices: ["retry", "tests", "fix", ...fresh, "skip"] });
    else if (f?.kind === "red") out.push({ ...base, title: `«${t.text}»: il bug non si vede in un test`, text: f.passes ? "Il test passa già sul codice di oggi: forse la causa è un'altra." : "Il test non arriva a controllare niente.", choices: ["retry", "nored", "fix", "skip"] });
    else if (f?.kind === "tool") out.push({ ...base, output: undefined, title: `«${t.text}»: un controllo non parte su questo PC`, text: `${f.excerpt}. Sistemato il PC, riprova: il lavoro fatto è al sicuro.`, choices: ["retry", "skip"] });
    else out.push({ ...base, title: `«${t.text}» non passa il controllo`, text: f?.command ? `${f.list?.length > 1 ? "Non passano" : "Non passa"} «${f.label ?? (t.doneWhen ?? []).find((d) => d.run === f.command)?.label ?? clip(f.command, 80)}», dopo ${ts.attempts === 1 ? "un tentativo" : `${ts.attempts ?? 0} tentativi`}.` : f?.kind === "rules" ? "Il codice scritto viola una regola di dominio." : f?.excerpt ? clip(f.excerpt, 200) : "L'agente si è fermato prima di finire.", choices: ["fix", "retry", ...fresh, "skip"] });
  }
  if (ex.status === "running") return out;
  if (ex.status === "interrupted" && !ex.problems?.length) out.push({ title: "Il lavoro si è interrotto a metà", text: "opencode è stato chiuso mentre gli agenti lavoravano. I passi finiti restano; quello a metà riprende da dove era.", choices: ["resume"] });
  for (const p of ex.problems ?? (ex.error ? [{ kind: "error", text: ex.error }] : [])) {
    const name = names[p.repo] ?? p.repo, files = p.files ?? [], list = `${files.slice(0, 4).join(", ")}${files.length > 4 ? ` e altri ${files.length - 4}` : ""}`;
    if (p.kind === "dirty") out.push({ repo: p.repo, title: `${name}: ci sono modifiche tue in file che il piano deve toccare`, text: `${list}. Cosa ne faccio?`, choices: ["aside", "keep", "run"] });
    else if (p.kind === "branch") out.push({ repo: p.repo, title: `${name}: le tue modifiche impediscono il cambio di branch`, text: list, output: p.text, choices: ["aside", "run"] });
    else if (p.kind === "already") { const b = p.branches[0], when = b.at ? new Date(b.at).toLocaleDateString("it-IT", { day: "numeric", month: "long" }) : ""; out.push({ repo: p.repo, title: `${name}: c'è già del lavoro per questo task`, text: `${b.branch}: ${b.commits === 1 ? "un commit" : `${b.commits} commit`}${b.who ? `, l'ultimo di ${b.who}` : ""}${when ? ` del ${when}` : ""}.${p.branches.length > 1 ? ` Ci sono anche ${p.branches.slice(1).map((x) => x.branch).join(", ")}.` : ""}`, choices: ["onit", "apart"] }); }
    else out.push({ title: "Il lavoro non è partito", text: `${p.repo ? `${name}: ` : ""}${p.text}`, choices: ["run"] });
  }
  for (const [repo, f] of Object.entries(ex.final ?? {})) out.push({ title: `${names[repo] ?? repo}: ${f.kind === "tool" ? "un controllo finale non parte su questo PC" : "il controllo finale non passa"}`, text: f.label ?? f.command, output: f.excerpt, choices: ["run"] });
  if (ex.status === "needs-attention" && !out.length) for (const a of acceptanceStatus(plan, state).filter((x) => x.status === "fail")) out.push({ title: "Un test dice che non funziona ancora", text: a.text, output: a.tests.map((t) => state.tests?.[t]?.excerpt).filter(Boolean).join("\n"), choices: ["run", "proofs"] });
  return out;
}

// ---------- col senno di poi: later commits on the files that realise an approved decision
export async function laterTouches(root, id) {
  const plan = loadPlan(root, id), o = loadOutcome(root, id);
  if (!o?.closedAt) return [];
  const since = o.finishedAt ?? o.closedAt, ticket = workItemOf(plan), decisions = new Map((plan.decisions ?? []).filter((d) => d.status === "approved").map((d) => [d.id, d]));
  const found = new Map();
  for (const repo of new Set((o.done ?? []).map((d) => d.repo))) {
    let dir; try { dir = repoDir(root, plan, repo); } catch { continue; }
    if (!fs.existsSync(dir)) continue;
    const todos = o.done.filter((d) => d.repo === repo && d.files?.length);
    const files = [...new Set(todos.flatMap((d) => d.files))];
    const ref = files.length ? await refOf(dir, o.prs?.[repo]?.target ?? (await targetBranch(dir, { branch: o.repos?.[repo]?.branch }))) : null;
    if (!ref) continue;
    const log = await git(dir, ["log", ref, `--since=${since}`, "--no-merges", "-n", "200", "--name-only", "--format=%x1e%H%x1f%cI%x1f%s", "--", ...files]);
    if (log.code !== 0) continue;
    // The plan's own commits, also when squashed by the PR.
    const own = [`[plan ${id}]`, ...(o.prs?.[repo] ? [`PR ${o.prs[repo].id}:`, `PR ${o.prs[repo].id} `] : [])];
    const isTicket = ticket ? new RegExp(`(^|\\D)${ticket}(\\D|$)`) : null;
    for (const block of log.out.split("\x1e").filter((x) => x.trim())) {
      const [head, ...names] = block.trim().split("\n"), [sha, date, subject] = head.split("\x1f");
      if (own.some((x) => subject.includes(x)) || isTicket?.test(subject) || subject.includes(plan.title)) continue;
      const hit = names.filter((n) => files.includes(n));
      const ds = [...new Set(todos.filter((t) => t.files.some((f) => hit.includes(f))).flatMap((t) => t.refs ?? []))].filter((r) => decisions.has(r));
      if (hit.length) found.set(sha, { repo, sha: sha.slice(0, 9), date, subject: clip(subject, 160), files: hit, decisions: ds.map((d) => ({ id: d, title: decisions.get(d).title })) });
    }
  }
  const seen = Date.parse(o.review?.until ?? 0);
  return [...found.values()].filter((t) => t.decisions.length).sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).map((t) => ({ ...t, fresh: !(Date.parse(t.date) <= seen) }));
}

export async function reviewPlan(root, id, answer) {
  if (!["holds", "update", null].includes(answer)) throw new Error("Risposta sconosciuta");
  const touches = await laterTouches(root, id);
  return patchOutcome(root, id, { review: answer ? { answer, at: now(), until: touches[0]?.date ?? now() } : undefined });
}

// «Va aggiornata»: a new plan that starts from the old decisions. The old one stays as it was, with the answer noted.
export async function followUp(root, id) {
  const old = loadPlan(root, id), touches = (await laterTouches(root, id)).filter((t) => t.fresh);
  const ids = listPlans(root), base = String(id).replace(/-\d+$/, "");
  let n = 2; while (ids.includes(`${base}-${n}`)) n++;
  const hit = new Set(touches.flatMap((t) => t.decisions.map((d) => d.id)));
  const plan = {
    id: `${base}-${n}`, version: 1, status: "draft", follows: String(id), title: `Aggiornamento: ${old.title.replace(/^Aggiornamento: /, "")}`,
    why: touches.length ? `Dopo il piano ${id} il codice è cambiato: ${touches.slice(0, 3).map((t) => t.subject).join("; ")}.` : `Aggiorna le scelte del piano ${id}.`,
    risk: old.risk, links: old.links ?? [], ...(workItemOf(old) ? { workItem: workItemOf(old) } : {}), repos: old.repos, acceptance: [], constraints: old.constraints ?? [],
    decisions: (old.decisions ?? []).filter((d) => d.status === "approved").map(({ approvedBy, ...d }) => ({ ...d, covers: (d.covers ?? []).filter((c) => (old.constraints ?? []).some((v) => v.id === c)), ...(hit.has(d.id) ? { status: "proposed" } : { approvedBy: approvedBy ?? "user" }) })),
    contracts: [], todos: [], tests: [], rules: [], assumptions: [], evidence: [],
    history: [{ version: 1, at: now(), by: "user", reason: `parte dal piano ${id}`, ops: [] }],
  };
  savePlan(root, plan);
  await reviewPlan(root, id, "update");
  patchOutcome(root, id, { review: { ...loadOutcome(root, id).review, plan: plan.id } });
  return { plan, touches };
}

// ---------- archive: chip is the state, todo is what the user has to do
const GROUP = { look: "done", decide: "now", follow: "now", close: "now", done: "done" };
export async function archive(root) {
  const items = await Promise.all(listPlans(root).map(async (id) => {
    try {
      const plan = loadPlan(root, id), state = loadState(root, id), outcome = loadOutcome(root, id), m = momentOf(plan, state, outcome);
      let group = GROUP[m], chip, text, todo, at = plan.history?.at(-1)?.at;
      if (m === "look") { group = plan.look.answer || plan.extracts?.length ? "done" : "now"; chip = plan.look.answer || plan.extracts?.length ? "Risposta" : "In corso"; text = plan.look.answer || plan.look.question; }
      else if (m === "decide") {
        const q = questionsOf(plan).filter((x) => x.open).length;
        chip = "Tocca a te"; text = q ? `Aspetta ${q === 1 ? "una risposta" : `${q} risposte`}` : plan.todos?.length || plan.data?.length ? "Aspetta il tuo ok" : "Da completare"; todo = q ? "Rispondi" : plan.todos?.length || plan.data?.length ? "Approva" : "Completa";
      } else if (m === "follow") {
        const stops = stopsOf(root, plan, state).length, done = (plan.todos ?? []).filter((t) => ["done", "skipped"].includes(todoState(state, t.id).status)).length, steps = `${done} ${done === 1 ? "passo" : "passi"} su ${(plan.todos ?? []).length}`;
        if (state.execution?.status === "undone") { group = "done"; chip = "Annullato"; text = "Tutto è tornato com'era prima del piano"; at = state.execution.undone?.at ?? at; } else {
        chip = stops ? "Tocca a te" : state.execution?.status === "running" ? "In corso" : "Fermo"; text = state.execution?.status === "paused" ? `In pausa: ${steps}` : state.execution?.status === "interrupted" ? `Interrotto a metà: ${steps}` : stops ? "Un passo aspetta una risposta" : steps; at = state.execution?.startedAt ?? at; todo = stops ? "Rispondi" : state.execution?.status && state.execution.status !== "idle" ? "Riprendi" : "Parti"; }
      } else if (m === "close") { const left = acceptanceStatus(plan, state).filter((a) => a.status !== "ok").length; chip = "Tocca a te"; todo = left ? "Prova" : "Chiudi"; text = !left ? "Finito: restano il task e le PR" : left === 1 ? "Finito: manca una prova" : `Finito: mancano ${left} prove`; at = state.execution?.finishedAt ?? at; }
      else {
        const late = (await laterTouches(root, id)).filter((t) => t.fresh); at = outcome.closedAt;
        if (late.length) { group = "look"; chip = "Da rivedere"; todo = "Rivedi"; text = `Un'altra modifica ha toccato questa scelta: ${late[0].subject}`; }
        else { chip = "Fatto"; text = plan.why || plan.acceptance?.[0]?.text || ""; }
      }
      return { id, title: plan.title, text: clip(text, 160), chip, todo, group, at, tokens: usageView(root, plan, state)?.total.sum, words: clip([id, ...Object.values(plan.template?.params ?? {})].join(" "), 400) };
    } catch (err) { return { id, title: `Piano ${id}`, text: `Non leggibile: ${clip(err.message, 100)}`, chip: "Errore", group: "now", words: id }; }
  }));
  const order = { now: 0, look: 1, done: 2 };
  return items.sort((a, b) => order[a.group] - order[b.group] || Date.parse(b.at ?? 0) - Date.parse(a.at ?? 0));
}
