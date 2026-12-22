// The orchestrator. Plain code, no AI.
// One agent session per repo works through that repo's todos in order, in place (no worktrees).
// After each todo the agent calls plan_report: the gate runs at once, and the agent gets either
// the next todo or only the error to fix. Repos run in parallel; a todo that needs another
// repo's todo waits for the next wave.
import { startFeed, putFeed } from "./activity.mjs";
import { loadPlan, loadState, updateState, setTodo, todoState, repoDir, startRun, appendRunLog, finishRun, saveProposal } from "./store.mjs";
import { validatePlan, formatErrors } from "./validate.mjs";
import { buildPacket, packetHash, unitPrompt, stepText, retryPrompt } from "./packet.mjs";
import { runGate, runFinalChecks } from "./gate.mjs";
import { prepareRepo, checkpoint, shelve, changedFiles, diffNames } from "./git.mjs";
import { matchesAny, now, clip, byId } from "./util.mjs";
import { loadStack, exampleText } from "./stack.mjs";
import { loadTeam, teamForUnit } from "./bootstrap.mjs";
import { lessonsFor } from "./history.mjs";
import { approvalProblem } from "./approval.mjs";
import { verifyAcceptance, writeOutcome } from "./outcome.mjs";
import { runContractCheck } from "./contract.mjs";
import { businessRulesFor } from "./insight.mjs";

const RUNNABLE = new Set(["pending", "stale", "running"]);
const SATISFIED = new Set(["done", "skipped"]);

// approval: false leaves out the user's explicit yes (used when giving it).
export function readiness(plan, { approval = true } = {}) {
  const problems = [];
  const v = validatePlan(plan);
  if (!v.ok) problems.push(`Il piano non è valido:\n${formatErrors(v)}`);
  const open = (plan.decisions ?? []).filter((d) => (d.status ?? "proposed") === "proposed").map((d) => d.id);
  if (open.length) problems.push(`Decisioni ancora da approvare: ${open.join(", ")}`);
  // Placeholders a template could not fill ("⟨…⟩") must be completed before anyone writes code.
  const gaps = [...(plan.contracts ?? []), ...(plan.todos ?? [])].filter((x) => JSON.stringify(x).includes("⟨")).map((x) => x.id);
  if (gaps.length) problems.push(`Da completare prima di eseguire: ${gaps.join(", ")}`);
  if (!plan.todos?.length) problems.push("Nessun passo da eseguire: il piano è ancora da completare");
  if (approval && !problems.length) { const a = approvalProblem(plan); if (a) problems.push(a); }
  return problems;
}

// wave(t) = highest wave of its dependencies, +1 when the dependency is in another repo.
export function planWaves(plan, ids) {
  const set = new Set(ids);
  const memo = new Map();
  const wave = (id) => {
    if (memo.has(id)) return memo.get(id);
    memo.set(id, 0);
    const t = byId(plan.todos, id);
    let w = 0;
    for (const d of t.dependsOn ?? []) {
      if (!set.has(d)) continue;
      const dt = byId(plan.todos, d);
      w = Math.max(w, wave(d) + (dt.repo !== t.repo ? 1 : 0));
    }
    memo.set(id, w);
    return w;
  };
  const out = [];
  for (const id of ids) {
    const w = wave(id);
    (out[w] ??= new Map());
    const repo = byId(plan.todos, id).repo;
    if (!out[w].has(repo)) out[w].set(repo, []);
    out[w].get(repo).push(id);
  }
  return out.filter(Boolean).map((m) => [...m.entries()].map(([repo, todoIds]) => ({ repo, todoIds })));
}

/**
 * executor.work({ unit, signal }) → resolves when the agent session has ended.
 * The agent (or a test double) calls unit.report({ todo, status, summary, contractChange }) after each todo.
 */
export async function runPlan({ root, id, executor, parallel = 3, only, maxAttempts = 3, signal, onLog = () => {},
  branch = "auto", branchPattern = "feature/{id}", checkpointMode = "commit", rollAfter = 6, model, escalateModel, acceptance = true }) {
  const plan = loadPlan(root, id);
  const problems = readiness(plan);
  if (problems.length) throw new Error(problems.join("\n"));
  const stack = loadStack(root);

  const execRun = startRun(root, id, { kind: "execution", target: "plan", label: `Esecuzione piano v${plan.version}` });
  const log = (line) => { appendRunLog(root, id, execRun.id, line); onLog(line); };
  updateState(root, id, (s) => {
    s.execution = { ...s.execution, status: "running", runId: execRun.id, version: plan.version, startedAt: now(), repos: s.execution.repos ?? {}, final: {}, error: undefined };
    for (const t of plan.todos) s.todos[t.id] ??= { status: "pending", attempts: 0 };
    for (const ts of Object.values(s.todos)) if (ts.status === "running") ts.status = "pending";
  });

  // What can run now: runnable, and every dependency either satisfied or itself running now.
  const st0 = loadState(root, id);
  let selected = plan.todos.filter((t) => (!only?.length || only.includes(t.id)) && RUNNABLE.has(todoState(st0, t.id).status)).map((t) => t.id);
  for (let changed = true; changed;) {
    changed = false;
    for (const tid of [...selected]) {
      const t = byId(plan.todos, tid);
      const ok = (t.dependsOn ?? []).every((d) => selected.includes(d) || SATISFIED.has(todoState(st0, d).status));
      if (!ok) { selected = selected.filter((x) => x !== tid); changed = true; log(`${tid} attende: dipende da una voce non pronta`); }
    }
  }

  // Prepare each repo once: clean tree, right branch.
  const dirs = {};
  for (const repo of new Set(selected.map((tid) => byId(plan.todos, tid).repo))) {
    try {
      dirs[repo] = repoDir(root, plan, repo);
      const prev = loadState(root, id).execution.repos?.[repo];
      const r = await prepareRepo(dirs[repo], { planId: id, branch, pattern: branchPattern });
      updateState(root, id, (s) => { s.execution.repos[repo] = { branch: r.branch, base: prev?.base ?? r.base, from: prev?.from ?? r.from }; });
      log(`${repo} · branch ${r.branch}${r.from !== r.branch ? ` (creato da ${r.from})` : ""}`);
    } catch (err) {
      log(`${repo} ✗ ${err.message}`);
      updateState(root, id, (s) => { s.execution.error = `${repo}: ${err.message}`; });
      selected = selected.filter((tid) => byId(plan.todos, tid).repo !== repo);
    }
  }

  const waves = planWaves(plan, selected);
  log(`avvio · ${selected.length} voci · ${waves.length} ondate · repo in parallelo: max ${parallel}`);
  const touched = new Set();
  for (const [w, units] of waves.entries()) {
    if (signal?.aborted) break;
    if (waves.length > 1) log(`ondata ${w + 1}: ${units.map((u) => `${u.repo} (${u.todoIds.join(", ")})`).join(" · ")}`);
    const queue = [...units];
    const workers = Array.from({ length: Math.min(parallel, queue.length) }, async () => {
      while (queue.length && !signal?.aborted) {
        const u = queue.shift();
        const did = await runUnit(u);
        if (did) touched.add(u.repo);
      }
    });
    await Promise.all(workers);
  }

  async function runUnit({ repo, todoIds }) {
    const dir = dirs[repo];
    const run = startRun(root, id, { kind: "worker", target: repo, label: `${repo} · ${todoIds.join(", ")}` });
    const ulog = (line) => { appendRunLog(root, id, run.id, line); log(`${repo} · ${line}`); };
    // The team's own earlier change of the same kind, if calibration recorded one.
    const sha = plan.template?.id ? stack.examples?.[plan.template.id]?.[repo] : null;
    const example = sha ? await exampleText(dir, sha) : null;
    const versions = stack.repos?.[repo]?.versions;
    const role = stack.repos?.[repo]?.role;
    // Team conventions: common lines, this repo's role, glossary terms the work mentions.
    const team = teamForUnit(loadTeam(root), role, plan, todoIds);
    const lessons = lessonsFor(root, id, repo);
    const business = businessRulesFor(root, plan).filter((r) => r.status === "confirmed").map((r) => r.text);
    const unit = new Unit({ root, id, plan, repo, dir, todoIds, maxAttempts, mode: checkpointMode, log: ulog, example, versions, team, lessons, business,
      model: byId(plan.todos, todoIds[0]).model ?? model, escalateModel, rollAfter });
    let completed = 0;
    try {
      // One session at a time; a new one after rollAfter todos, or for an escalated todo.
      for (let round = 0; round <= todoIds.length * 2 + 1; round++) {
        unit.start();
        if (!unit.prompt) break;
        ulog(`sessione ${round + 1}${unit.model ? ` · modello ${unit.model}` : ""} · da ${unit.currentId}`);
        await executor.work({ unit, signal });
        if (signal?.aborted || !unit.handoff) break;
        unit.handoff = false;
      }
      completed = unit.completed;
      await unit.close(signal);
      finishRun(root, id, run.id, { status: unit.allDone ? "ok" : "needs-attention", summary: unit.summary(), sessionID: unit.sessionID });
    } catch (err) {
      ulog(`errore: ${clip(err.message, 200)}`);
      await unit.close(signal, err);
      finishRun(root, id, run.id, { status: "failed", summary: err.message, sessionID: unit.sessionID });
    }
    return completed > 0;
  }

  // Heavier checks once per touched repo, then the plan's tests: one feed for all of them.
  if (touched.size) startFeed(root, id, "final");
  const finalCheck = (group) => (c) => putFeed(root, id, "final", { id: `${group}-${c.label}`, kind: "check", ...c, label: `${group}: ${c.label}` });
  for (const repo of touched) {
    if (signal?.aborted) break;
    const res = await runFinalChecks({ plan, repo, dir: dirs[repo], onLog: (l) => log(`${repo} · ${l}`), onCheck: finalCheck(repo), signal });
    if (!res.ok) { log(`${repo} ✗ controllo finale: ${res.failure.command}`); updateState(root, id, (s) => { s.execution.final[repo] = { ...res.failure, at: now() }; }); }
  }

  // Everything written: do the plan's own tests prove the criteria, and do BE and FE agree?
  const before = loadState(root, id);
  const complete = plan.todos.every((t) => SATISFIED.has(todoState(before, t.id).status)) && !Object.keys(before.execution.final ?? {}).length;
  let red = [];
  if (complete && !signal?.aborted) {
    const testsGreen = (plan.tests ?? []).filter((t) => t.run).every((t) => before.tests?.[t.id]?.status === "ok");
    if (acceptance && (touched.size || !testsGreen)) red = (await verifyAcceptance(root, id, { signal, onLog: log, onCheck: finalCheck("Prova") })).filter((a) => a.status === "fail").map((a) => a.id);
    if (red.length) log(`criteri non soddisfatti: ${red.join(", ")}`);
    try { const c = runContractCheck(root, id); if (c.open) log(`contratto BE/FE · ${c.open} differenze sui campi del piano`); } catch (err) { log(`contratto BE/FE non controllato: ${clip(err.message, 120)}`); }
  }

  // Reconciliation: what changed in each repo against what the plan allowed.
  const s = loadState(root, id);
  const reconcile = {};
  for (const [repo, info] of Object.entries(s.execution.repos ?? {})) {
    const dir = dirs[repo] ?? repoDir(root, plan, repo);
    const files = await diffNames(dir, info.base);
    const allowed = plan.todos.filter((t) => t.repo === repo).flatMap((t) => t.allowedFiles);
    reconcile[repo] = { files: files.length, outOfPlan: files.filter((f) => !matchesAny(f, allowed)), branch: info.branch };
  }
  const statuses = plan.todos.map((t) => todoState(s, t.id).status);
  const finalFailed = Object.keys(s.execution.final ?? {}).length > 0;
  const status = signal?.aborted ? "stopped" : statuses.every((x) => SATISFIED.has(x)) && !finalFailed && !red.length && !s.execution.error ? "done" : "needs-attention";
  updateState(root, id, (st) => { st.execution = { ...st.execution, status, finishedAt: now(), reconcile }; });
  const counts = statuses.reduce((a, x) => ((a[x] = (a[x] ?? 0) + 1), a), {});
  const summary = `${status} · ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ")}`;
  log(summary);
  finishRun(root, id, execRun.id, { status: status === "done" ? "ok" : status, summary });
  writeOutcome(root, id);
  return { status, counts, reconcile };
}

// One repo, its todos in order, one agent session.
class Unit {
  constructor({ root, id, plan, repo, dir, todoIds, maxAttempts, mode, log, example, versions, team, lessons, business, model, escalateModel, rollAfter = 6 }) {
    Object.assign(this, { root, id, plan, repo, dir, todoIds, maxAttempts, mode, log, example, versions, team, lessons, business, escalateModel, rollAfter });
    this.baseModel = model;
    this.model = model;
    this.pendingModel = null;
    this.escalated = new Set();
    this.handoff = false;
    this.completed = 0;
    this.sessionID = undefined;
    this.allowedFiles = [...new Set(todoIds.flatMap((tid) => byId(plan.todos, tid).allowedFiles))];
  }
  state(tid) { return todoState(loadState(this.root, this.id), tid); }
  get currentId() {
    const s = loadState(this.root, this.id);
    for (const tid of this.todoIds) {
      const st = todoState(s, tid).status;
      if (SATISFIED.has(st) || st === "failed" || st === "blocked") continue;
      const deps = byId(this.plan.todos, tid).dependsOn ?? [];
      if (deps.every((d) => SATISFIED.has(todoState(s, d).status))) return tid;
    }
    return null;
  }
  get finished() { return this.currentId === null; }
  get allDone() { const s = loadState(this.root, this.id); return this.todoIds.every((t) => SATISFIED.has(todoState(s, t).status)); }

  start() {
    this.sessionID = undefined;
    this.sessionDone = 0;
    this.model = this.pendingModel ?? this.baseModel;
    this.limit = this.pendingModel ? 1 : this.rollAfter;
    this.pendingModel = null;
    const first = this.currentId;
    if (!first) { this.prompt = null; return; }
    this.begin(first);
    const rest = this.todoIds.filter((t) => t !== first && !SATISFIED.has(this.state(t).status));
    const prompt = unitPrompt(this.plan, this.repo, [first, ...rest].slice(0, this.limit), { cwd: this.dir, example: this.example, versions: this.versions, team: this.team, lessons: this.lessons, business: this.business });
    this.prompt = prompt + this.previousFailure(first);
  }
  begin(tid) {
    const p = buildPacket(this.plan, tid);
    const ts = this.state(tid);
    if (ts.hint) p.hint = ts.hint;
    setTodo(this.root, this.id, tid, { status: "running", startedAt: now(), packetHash: packetHash(p), attempts: 0, failure: undefined });
    this.log(`${tid} · ${clip(p.text, 80)}`);
    startFeed(this.root, this.id, tid);
    return p;
  }
  previousFailure(tid) {
    const f = this.state(tid).lastFailure;
    return f ? `\nPrevious run of ${tid} failed (${f.kind}): ${clip(f.excerpt ?? (f.files ?? []).join(", "), 600)}` : "";
  }
  // After a todo is over (passed, failed or blocked): next one, or hand off to a fresh session.
  advance(prefix) {
    this.sessionDone++;
    if (this.currentId && this.sessionDone >= this.limit) {
      this.handoff = true;
      return `${prefix}\nStop now: a fresh session continues with the next todos.`;
    }
    return this.next(prefix);
  }
  next(prefix) {
    const nid = this.currentId;
    if (!nid) return `${prefix}\nAll todos of ${this.repo} are finished. Stop now.`;
    const p = this.begin(nid);
    return `${prefix}\nNext:\n${stepText(p)}${this.previousFailure(nid)}`;
  }

  // Session totals read at each report; the growth since the last one belongs to the current todo.
  meter(sessionID, total) {
    const cur = this.currentId;
    if (!cur || !total) return;
    const last = this.meters?.[sessionID] ?? {};
    (this.meters ??= {})[sessionID] = total;
    const u = this.state(cur).usage ?? {};
    setTodo(this.root, this.id, cur, { usage: Object.fromEntries(["input", "output", "cache", "cost"].map((k) => [k, (u[k] ?? 0) + Math.max(0, (total[k] ?? 0) - (last[k] ?? 0))])) });
  }

  // Called by plan_report. Returns the text the agent reads.
  async report({ todo, status, summary, contractChange }) {
    const cur = this.currentId;
    if (!cur) return `All todos of ${this.repo} are finished. Stop now.`;
    if (todo && todo !== cur) return `The current todo is ${cur}, not ${todo}. Finish ${cur} and report it.`;
    const t = byId(this.plan.todos, cur);
    setTodo(this.root, this.id, cur, { report: { status, summary: clip(summary, 600) } });

    const feed = (e) => putFeed(this.root, this.id, cur, e), tryNo = (this.state(cur).attempts ?? 0) + 1;
    if (status === "blocked") {
      feed({ kind: "end", status: "blocked", text: clip(summary, 600) });
      const files = await changedFiles(this.dir, { mode: this.mode });
      const stash = await shelve(this.dir, `plan ${this.id} ${cur} bloccata`, files);
      let proposal;
      if (contractChange?.contract && contractChange?.body) {
        proposal = saveProposal(this.root, this.id, {
          title: `${cur} chiede di cambiare il contratto ${contractChange.contract}`, rationale: contractChange.reason ?? summary,
          ops: [{ op: "set", path: `contracts/${contractChange.contract}/body`, value: contractChange.body }], source: `worker ${this.repo}`, target: cur,
        });
      }
      setTodo(this.root, this.id, cur, { status: "blocked", blocked: { reason: clip(summary, 600), proposal: proposal?.id, stash } });
      this.log(`${cur} bloccata: ${clip(summary, 140)}`);
      return this.advance(`${cur} is blocked and waits for the user.`);
    }

    const gate = await runGate({ plan: this.plan, todo: t, dir: this.dir, mode: this.mode, onLog: this.log, onCheck: (c) => feed({ id: `c${tryNo}-${c.label}`, kind: "check", ...c }), allowEmpty: !!this.state(cur).doneBefore });
    if (gate.ok) {
      const sha = await checkpoint(this.dir, `[plan ${this.id}] ${cur}: ${clip(t.text, 60)}`, { mode: this.mode });
      setTodo(this.root, this.id, cur, { status: "done", doneBefore: true, proof: (gate.ran ?? []).map((x) => `✓ ${x}`), ...(gate.files.length ? { files: gate.files } : {}), ...(sha ? { commit: sha } : {}), finishedAt: now(), failure: undefined, lastFailure: undefined, blocked: undefined, hint: undefined });
      feed({ kind: "end", status: "done", text: clip(summary, 600), files: gate.files.length, ...(sha ? { commit: sha } : {}) });
      this.completed++;
      this.log(`${cur} fatta · ${gate.files.length} file${sha ? ` · commit ${sha}` : ""}`);
      return this.advance(`✓ ${cur} passed${gate.ran?.length ? ` (${gate.ran.join(", ")})` : ""}.`);
    }

    const attempts = this.state(cur).attempts + 1;
    setTodo(this.root, this.id, cur, { attempts, fails: (this.state(cur).fails ?? 0) + 1 });
    if (attempts < this.maxAttempts) {
      this.log(`${cur} · controllo fallito (${gate.failure.kind}), tentativo ${attempts + 1}/${this.maxAttempts}`);
      return retryPrompt(gate.failure, this.state(cur).hint);
    }
    // A stronger model gets one fresh try at this todo alone, if configured.
    if (this.escalateModel && this.escalateModel !== this.model && !this.escalated.has(cur)) {
      this.escalated.add(cur);
      const stash = await shelve(this.dir, `plan ${this.id} ${cur} prima dell'escalation`, gate.files);
      setTodo(this.root, this.id, cur, { status: "pending", attempts: 0, lastFailure: { ...gate.failure, stash } });
      this.pendingModel = this.escalateModel;
      this.handoff = true;
      this.log(`${cur} passa al modello ${this.escalateModel}`);
      return `${cur} goes to another session. Stop now.`;
    }
    const stash = await shelve(this.dir, `plan ${this.id} ${cur} fallita`, gate.files);
    setTodo(this.root, this.id, cur, { status: "failed", failure: { ...gate.failure, stash, at: now() } });
    feed({ kind: "end", status: "failed", text: `Dopo ${attempts} tentativi il controllo non passa. Ho messo da parte le modifiche.` });
    this.log(`${cur} fallita dopo ${attempts} tentativi${stash ? ` · modifiche in ${stash}` : ""}`);
    return this.advance(`${cur} failed too many times; its changes were set aside. Do not touch it again.`);
  }

  // After the session ended: a todo left running means the agent stopped without reporting.
  async close(signal, err) {
    const cur = this.currentId;
    if (!cur || this.state(cur).status !== "running") return;
    const files = await changedFiles(this.dir, { mode: this.mode });
    if (signal?.aborted) {
      const stash = await shelve(this.dir, `plan ${this.id} ${cur} interrotta`, files);
      setTodo(this.root, this.id, cur, { status: "pending", lastFailure: stash ? { kind: "stopped", excerpt: `modifiche in ${stash}` } : undefined });
      return;
    }
    const stash = await shelve(this.dir, `plan ${this.id} ${cur} incompleta`, files);
    setTodo(this.root, this.id, cur, { status: "failed", failure: { kind: err ? "error" : "incomplete", excerpt: err ? clip(err.message, 1500) : "L'agente si è fermato senza chiudere la voce.", stash, at: now() } });
  }
  summary() {
    const s = loadState(this.root, this.id);
    return this.todoIds.map((t) => `${t} ${todoState(s, t).status}`).join(" · ");
  }
}

// User actions on one todo, from the HTML or a command.
export function todoAction(root, id, todoId, action, { hint } = {}) {
  return updateState(root, id, (s) => {
    const ts = todoState(s, todoId);
    if (action === "retry") Object.assign(ts, { status: "pending", attempts: 0, lastFailure: ts.failure ?? ts.lastFailure, failure: undefined, blocked: undefined, hint: hint || ts.hint });
    else if (action === "skip") Object.assign(ts, { status: "skipped", skippedAt: now() });
    else if (action === "unskip") Object.assign(ts, { status: "pending" });
    else throw new Error(`azione sconosciuta ${action}`);
    s.todos[todoId] = ts;
    if (s.execution.status === "done") s.execution.status = "needs-attention";
  });
}
