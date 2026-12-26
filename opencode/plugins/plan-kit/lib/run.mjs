// The orchestrator. Plain code, no AI.
// One agent session per repo works through that repo's todos in order, in place (no worktrees).
// After each todo the agent calls plan_report: the gate runs at once, and the agent gets either
// the next todo or only the error to fix. Repos run in parallel; a todo that needs another
// repo's todo waits for the next wave.
import { startFeed, putFeed, toolEntry } from "./activity.mjs";
import { listPlans, loadPlan, loadState, updateState, setTodo, todoState, repoDir, startRun, appendRunLog, finishRun, saveProposal } from "./store.mjs";
import { validatePlan, formatErrors } from "./validate.mjs";
import { buildPacket, packetHash, unitPrompt, stepText, retryPrompt, failuresText } from "./packet.mjs";
import { runGate, runFinalChecks, placeholders, fillCommand } from "./gate.mjs";
import { runChecks } from "./runner.mjs";
import { errorsText } from "./errors.mjs";
import { RED, TURN, TURN_FIRST, causesOf, keepTests, keptTexts, notTests, redCheck, redVerdict, sameCause } from "./proof.mjs";
import { deltaLines, rulesOfStep } from "./rulekeep.mjs";
import { beforeOf, beforeText, takenAway, takenLines, worksIn } from "./before.mjs";
import { branchName, higher, levelNow, levelOfCode, PATTERN } from "./level.mjs";
import fs from "node:fs";
import path from "node:path";
import { git, prepareRepo, earlierBranches, checkpoint, shelve, unshelve, dropShelf, findShelf, currentBranch, changedFiles, diffNames } from "./git.mjs";
import { takeLock, lockHolder, planLock, repoLock, interrupted } from "./hub.mjs";
import { matchesAny, now, clip, byId } from "./util.mjs";
import { loadStack, exampleText } from "./stack.mjs";
import { loadTeam, teamForUnit } from "./bootstrap.mjs";
import { lessonsFor } from "./similar.mjs";
import { approvalProblem } from "./approval.mjs";
import { verifyAcceptance, workItemOf, writeOutcome } from "./outcome.mjs";
import { runContractCheck } from "./contract.mjs";
import { gridGaps } from "./look.mjs";
import { askCode } from "./blast-run.mjs";
import { rulesForUnit } from "./domain.mjs";
import { noteCheck, noteCount, flushLedger } from "./ledger.mjs";
import { outlineText, textOf, safePath } from "./outline.mjs";
import { applyEdits, badText } from "./edits.mjs";
import { propose, takeLines, twinText } from "./twin.mjs";
import { isTest } from "./codeindex.mjs";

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
  problems.push(...gridGaps(plan));
  if (!plan.todos?.length && !plan.data?.length) problems.push("Nessun passo da eseguire: il piano è ancora da completare");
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
export async function runPlan(options) {
  const { root, id } = options, locks = [];
  const problems = readiness(loadPlan(root, id));
  if (problems.length) throw new Error(problems.join("\n"));
  const mine = takeLock(root, planLock(id), { plan: id });
  if (!mine) throw new Error(`Il piano ${id} è già in lavorazione in un'altra finestra di opencode`);
  locks.push(mine);
  try { return await execute(options, locks); }
  catch (err) {
    // Never leave a plan "running" with nobody working on it.
    updateState(root, id, (s) => { interrupted(s); s.execution.problems = [{ kind: "error", text: clip(err.message, 600) }]; });
    throw err;
  } finally { for (const release of locks.reverse()) release(); }
}

// Branches made by the other plans in this repo: { branch: where it started }.
function branchesOfOthers(root, id, dir) {
  const out = {};
  for (const other of listPlans(root)) {
    if (other === String(id)) continue;
    try {
      const p = loadPlan(root, other);
      for (const [repo, i] of Object.entries(loadState(root, other).execution?.repos ?? {})) if (i.branch && i.from && i.from !== i.branch && repoDir(root, p, repo) === dir) out[i.branch] = i.from;
    } catch { /* unreadable plan */ }
  }
  return out;
}

async function execute({ root, id, executor, parallel = 3, only, maxAttempts = 3, signal, onLog = () => {},
  branch = "auto", branchPattern = PATTERN, checkpointMode = "commit", rollAfter = 6, model, escalateModel, acceptance = true, step = false }, locks) {
  const plan = loadPlan(root, id);
  const stack = loadStack(root);

  const execRun = startRun(root, id, { kind: "execution", target: "plan", label: `Esecuzione piano v${plan.version}` });
  const log = (line) => { appendRunLog(root, id, execRun.id, line); onLog(line); };
  updateState(root, id, (s) => {
    s.execution = { ...s.execution, status: "running", runId: execRun.id, version: plan.version, startedAt: now(), repos: s.execution.repos ?? {}, final: {}, error: undefined, problems: undefined, undone: undefined, waiting: undefined, pause: step || undefined };
    for (const t of plan.todos) s.todos[t.id] ??= { status: "pending", attempts: 0 };
    for (const ts of Object.values(s.todos)) if (ts.status === "running") Object.assign(ts, { status: "pending", resume: true });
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

  // Prepare each repo once: ours alone, on the right branch, and with every change already there given to someone.
  const dirs = {}, spare = {};
  const drop = (repo) => { selected = selected.filter((tid) => byId(plan.todos, tid).repo !== repo); };
  const problem = (p) => { log(`${p.repo} ✗ ${p.text}`); updateState(root, id, (s) => { (s.execution.problems ??= []).push(p); }); drop(p.repo); };
  const wanted = [...new Set(selected.map((tid) => byId(plan.todos, tid).repo))].map((repo) => { try { return { repo, dir: repoDir(root, plan, repo) }; } catch (err) { problem({ repo, kind: "error", text: err.message }); return null; } }).filter(Boolean);
  for (const { repo, dir } of wanted.sort((a, b) => (a.dir < b.dir ? -1 : 1))) { // always the same order: two plans never wait for each other
    if (signal?.aborted) break;
    if (!fs.existsSync(dir)) { problem({ repo, kind: "error", text: `cartella non trovata: ${dir}` }); continue; }
    const release = await waitRepo(dir, repo);
    if (!release) break;
    locks.push(release);
    const st = loadState(root, id), prev = st.execution.repos?.[repo], answer = prev?.dirty;
    const todos = selected.map((tid) => byId(plan.todos, tid)).filter((t) => t.repo === repo);
    const dirty = await changedFiles(dir, { mode: checkpointMode });
    const own = dirty.filter((f) => todos.some((t) => todoState(st, t.id).resume && matchesAny(f, t.allowedFiles))); // half written when opencode closed
    const inTheWay = dirty.filter((f) => !own.includes(f) && matchesAny(f, todos.flatMap((t) => t.allowedFiles)));
    const say = (l) => `${l.slice(0, 3).join(", ")}${l.length > 3 ? "…" : ""}`;
    let aside = prev?.aside, adopted = [];
    if (answer?.choice === "aside") {
      const files = answer.files.filter((f) => dirty.includes(f) && !own.includes(f)), sha = await shelve(dir, `modifiche tue prima del piano ${id}`, files);
      if (files.length && !sha) { problem({ repo, kind: "dirty", files, text: `non riesco a mettere da parte ${say(files)}` }); continue; }
      if (sha) { aside = [...(aside ?? []), { sha, files }]; log(`${repo} · modifiche tue messe da parte: ${say(files)}`); }
    } else if (answer?.choice === "keep") adopted = inTheWay;
    const left = (await changedFiles(dir, { mode: checkpointMode })).filter((f) => !own.includes(f));
    const open = left.filter((f) => inTheWay.includes(f) && !adopted.includes(f));
    updateState(root, id, (s) => { s.execution.repos[repo] = { ...s.execution.repos[repo], dirty: undefined, ...(aside ? { aside } : {}) }; });
    if (open.length) { problem({ repo, kind: "dirty", files: open, text: `modifiche non committate in file che il piano deve toccare: ${say(open)}` }); continue; }
    try {
      const lv = levelNow(plan, st, repo), others = branchesOfOthers(root, id, dir), name = branchName(branch === "auto" ? branchPattern : branch, { id, level: lv.level });
      // Work for the same ticket that is already on another branch: the user says if this goes on from there.
      let already = prev?.already;
      if (!already) {
        const found = await earlierBranches(dir, { branch, name, ticket: workItemOf(plan), prev, others }), full = found.filter((b) => b.commits), empty = found.find((b) => !b.commits);
        if (full.length) { const b = full[0]; problem({ repo, kind: "already", branches: full, text: `c'è già del lavoro su ${b.branch}` }); continue; }
        if (empty) already = { choice: empty.here ? "onit" : "apart", branch: empty.branch };
      }
      const r = await prepareRepo(dir, { branch, name, prev, others, already });
      const same = prev?.branch === r.branch;
      dirs[repo] = dir; spare[repo] = { files: new Set(left), adopted: new Set(adopted) };
      const foreign = left.filter((f) => !adopted.includes(f));
      updateState(root, id, (s) => { s.execution.repos[repo] = { ...s.execution.repos[repo], branch: r.branch, level: (same && prev.level) || lv.level, already: undefined, base: (same && prev.base) || r.base, from: (same && prev.from) || r.from, foreign: foreign.length ? foreign.slice(0, 50) : undefined }; });
      log(`${repo} · branch ${r.branch}${r.from !== r.branch ? ` (creato da ${r.from})` : ""}${own.length ? ` · riprendo ${say(own)}` : ""}${foreign.length ? ` · lascio stare le modifiche tue: ${say(foreign)}` : ""}`);
    } catch (err) { problem({ repo, kind: left.length ? "branch" : "error", files: left, text: clip(err.message, 400) }); }
  }

  async function waitRepo(dir, repo) {
    for (let told = false; !signal?.aborted;) {
      const release = takeLock(root, repoLock(dir), { plan: id });
      if (release) { if (told) updateState(root, id, (s) => { s.execution.waiting = undefined; }); return release; }
      if (!told) { const plan = lockHolder(root, repoLock(dir))?.plan; log(`${repo} · occupato dal piano ${plan}: aspetto`); updateState(root, id, (s) => { s.execution.waiting = { repo, plan }; }); told = true; }
      await new Promise((r) => setTimeout(r, 400));
    }
    return null;
  }

  const pausing = () => !!loadState(root, id).execution.pause; // the user asked to stop after the current step
  const waves = planWaves(plan, selected);
  log(`avvio · ${selected.length} voci · ${waves.length} ondate · repo in parallelo: max ${parallel}`);
  const touched = new Set();
  for (const [w, units] of waves.entries()) {
    if (signal?.aborted || (w && pausing())) break;
    if (waves.length > 1) log(`ondata ${w + 1}: ${units.map((u) => `${u.repo} (${u.todoIds.join(", ")})`).join(" · ")}`);
    const queue = [...units];
    const workers = Array.from({ length: Math.min(parallel, queue.length) }, async () => {
      while (queue.length && !signal?.aborted && (step || !pausing())) {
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
    const { business, found } = rulesForUnit(root, plan, repo);
    const before = beforeText(beforeOf(root, { ...plan, todos: plan.todos.filter((t) => todoIds.includes(t.id)) }, { repo }));
    const unit = new Unit({ root, id, plan, repo, dir, todoIds, maxAttempts, mode: checkpointMode, spare: spare[repo], log: ulog, example, versions, team, lessons, business, found, before, role,
      model: byId(plan.todos, todoIds[0]).model ?? model, escalateModel, rollAfter });
    let completed = 0;
    try {
      // One session at a time; a new one after rollAfter todos, or for an escalated todo.
      for (let round = 0; round <= todoIds.length * 2 + 1; round++) {
        await unit.start();
        if (!unit.prompt) break;
        ulog(`sessione ${round + 1}${unit.model ? ` · modello ${unit.model}` : ""} · da ${unit.currentId}`);
        await executor.work({ unit, signal });
        if (signal?.aborted || !unit.handoff || pausing()) break;
        unit.handoff = false;
      }
      completed = unit.completed;
      await unit.close(signal);
      finishRun(root, id, run.id, { status: unit.allDone ? "ok" : "needs-attention", summary: unit.summary(), sessionID: unit.sessionID });
    } catch (err) {
      ulog(`errore: ${clip(err.message, 200)}`);
      await unit.close(signal, err);
      finishRun(root, id, run.id, { status: "failed", summary: err.message, sessionID: unit.sessionID });
    } finally { unit.closed = true; } // a later report from its session goes through lateReport
    return completed > 0;
  }

  // Heavier checks once per touched repo, then the plan's tests: one feed for all of them.
  const paused = pausing() && plan.todos.some((t) => RUNNABLE.has(todoState(loadState(root, id), t.id).status)); // with nothing left to do there is nothing to pause
  if (paused) touched.clear();
  if (touched.size) startFeed(root, id, "final");
  const finalCheck = (group) => (c) => putFeed(root, id, "final", { id: `${group}-${c.label}`, kind: "check", ...c, label: `${group}: ${c.label}` });
  for (const repo of touched) {
    if (signal?.aborted) break;
    const res = await runFinalChecks({ plan, repo, dir: dirs[repo], root, onStat: (x) => noteCheck(root, { ...x, where: stack.repos?.[repo]?.role }), onLog: (l) => log(`${repo} · ${l}`), onCheck: finalCheck(repo), signal });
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
    try { const p = loadState(root, id).places; if (p?.add) { const r = await askCode(root, "values", { name: p.name, values: p.values, add: p.add }, { wait: 20_000 }); if (r) { updateState(root, id, (s) => { s.places = { ...r, at: now() }; }); const left = r.places.filter((x) => x.sure && !x.test && !x.done).length; if (left) log(`«${p.add}» · manca ancora in ${left === 1 ? "un posto" : `${left} posti`}`); } } } catch { /* the page says when it was last looked at */ }
    try { const c = await runContractCheck(root, id, { wait: 20_000 }); if (c?.open) log(`contratto BE/FE · ${c.open === 1 ? "una differenza" : `${c.open} differenze`} sui campi del piano`); } catch (err) { log(`contratto BE/FE non controllato: ${clip(err.message, 120)}`); }
  }

  // Does the name of the branch still tell the truth, now that the code is there?
  if (!signal?.aborted) for (const repo of touched) { const i = loadState(root, id).execution.repos?.[repo]; if (!i?.base) continue; const real = higher(i.level, await levelOfCode(dirs[repo], i.base).catch(() => null)); updateState(root, id, (s) => { s.execution.repos[repo].real = real; }); if (real) log(`${repo} · il codice è ${real.level}: ${real.why}`); }

  // Reconciliation: what changed in each repo against what the plan allowed.
  const s = loadState(root, id);
  const reconcile = {};
  for (const [repo, info] of Object.entries(s.execution.repos ?? {})) {
    if (!info.base) continue;
    const dir = dirs[repo] ?? repoDir(root, plan, repo);
    const files = await diffNames(dir, info.base);
    const allowed = plan.todos.filter((t) => t.repo === repo).flatMap((t) => t.allowedFiles);
    const foreign = info.foreign ?? [];
    reconcile[repo] = { files: files.length, outOfPlan: files.filter((f) => !matchesAny(f, allowed) && !foreign.includes(f)), branch: info.branch };
  }
  const statuses = plan.todos.map((t) => todoState(s, t.id).status);
  const finalFailed = Object.keys(s.execution.final ?? {}).length > 0;
  const status = signal?.aborted ? "stopped" : statuses.every((x) => SATISFIED.has(x)) && !finalFailed && !red.length && !s.execution.problems?.length ? "done" : paused && !statuses.some((x) => ["failed", "blocked"].includes(x)) && !s.execution.problems?.length ? "paused" : "needs-attention";
  updateState(root, id, (st) => { st.execution = { ...st.execution, status, waiting: undefined, pause: undefined, finishedAt: now(), reconcile }; });
  const counts = statuses.reduce((a, x) => ((a[x] = (a[x] ?? 0) + 1), a), {});
  const summary = `${status} · ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ")}`;
  log(summary);
  finishRun(root, id, execRun.id, { status: status === "done" ? "ok" : status, summary });
  writeOutcome(root, id); flushLedger(root);
  return { status, counts, reconcile };
}

// One repo, its todos in order, one agent session.
class Unit {
  constructor({ root, id, plan, repo, dir, todoIds, maxAttempts = 3, mode = "commit", spare, log = () => {}, example, versions, team, lessons, business, found, before, role, model, escalateModel, rollAfter = 6 }) {
    Object.assign(this, { root, id, plan, repo, dir, todoIds, maxAttempts, mode, log, example, versions, team, lessons, business, found, before, role, escalateModel, rollAfter });
    this.spare = spare ?? { files: new Set(), adopted: new Set() }; // files in the repo that are not the agent's
    this.trace = null; // what the agent touched in this todo; null = unknown
    this.baseModel = model;
    this.model = model;
    this.pendingModel = null;
    this.escalated = new Set();
    this.handoff = false;
    this.completed = 0;
    this.quietFor = null;
    this.byItself = 0;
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

  // ---------- the conversation with the agent: kept on disk, so after a stop the same one goes on from the point it was at
  get sessionID() { return this.sid; }
  set sessionID(id) {
    this.sid = id; if (!id || !this.told) return;
    const same = this.again === id; this.talk({ id, at: now(), ...(same ? {} : { told: this.told, allowed: this.allowedFiles, model: this.model ?? null, head: this.head, done: 0, total: undefined }), todo: this.currentId });
  }
  talk(patch) { updateState(this.root, this.id, (s) => { const r = s.execution.repos?.[this.repo]; if (r) r.session = patch ? { ...r.session, ...patch } : undefined; }); }
  shape(tid) { return packetHash({ ...buildPacket(this.plan, tid), allowedFiles: undefined }); } // what the agent was told about a step
  async sameTalk(list) {
    const w = loadState(this.root, this.id).execution.repos?.[this.repo]?.session; if (!w?.id || w.done >= this.rollAfter || !list.slice(0, this.rollAfter - w.done).every((t) => w.told?.[t] === this.shape(t))) return null;
    return !w.head || (await git(this.dir, ["merge-base", "--is-ancestor", w.head, "HEAD"])).code === 0 ? w : null;
  }
  // Only what is new for who was already there: why it stopped, the user's note, what others changed in the meantime.
  async goOn(w, tid, p, back) {
    const log = w.head ? (await git(this.dir, ["log", "--no-merges", "--name-only", "--format=%x1e%s", `${w.head}..HEAD`])).out.split("\x1e").map((x) => x.trim().split("\n")).filter(([s]) => s && !s.startsWith(`[plan ${this.id}] `)) : [], others = [...new Set(log.flatMap(([, ...f]) => f.filter(Boolean)))], more = byId(this.plan.todos, tid).allowedFiles.filter((f) => !w.allowed?.includes(f));
    const L = [w.todo === tid ? `Go on with ${tid} from where you stopped: «${p.text}». It is the same conversation, what you read and decided still holds.${back.files.length ? ` Your changes are in the repo: ${back.files.slice(0, 20).join(", ")}.` : back.text}` : `Go on in this same conversation. Next:\n${stepText(p)}${await this.around(p)}${back.text}`];
    if (others.length) L.push(`Changed by someone else in the meantime, read them again if you need them: ${others.slice(0, 20).join(", ")}${others.length > 20 ? ` and ${others.length - 20} more` : ""}.`);
    if (more.length) L.push(`The user now lets you change also: ${more.join(", ")}. Send those changes inside plan_report (edits).`);
    const f = this.previousFailure(tid); if (f) L.push(f.trim()); if (p.hint) L.push(`Note from the user: ${p.hint}`);
    L.push(`Then call plan_report for ${tid}.`); return L.join("\n");
  }

  async start() {
    this.sessionID = undefined; this.again = null;
    this.sessionDone = 0;
    this.model = this.pendingModel ?? this.baseModel;
    this.limit = this.pendingModel ? 1 : this.rollAfter;
    this.pendingModel = null;
    const first = this.currentId;
    if (!first) { this.prompt = null; return; }
    const { p, back } = await this.begin(first), rest = this.todoIds.filter((t) => t !== first && !SATISFIED.has(this.state(t).status)), list = [first, ...rest].slice(0, this.limit), was = this.rounds ? null : await this.sameTalk(list);
    this.rounds = (this.rounds ?? 0) + 1; this.told = Object.fromEntries(list.map((t) => [t, this.shape(t)])); this.head = (await git(this.dir, ["rev-parse", "HEAD"])).out;
    this.fullPrompt = async () => { this.again = null; this.sessionDone = 0; return await this.wholePrompt(first, list, p, back); };
    if (!was) { this.prompt = await this.fullPrompt(); return; }
    this.again = was.id; this.model = was.model ?? undefined; this.sessionDone = was.done; if (was.total) this.meters = { [was.id]: was.total };
    this.log(`${first} · riprende la stessa conversazione, da dove si era fermata`); this.prompt = await this.goOn(was, first, p, back);
  }
  async wholePrompt(first, list, p, back) {
    const prompt = unitPrompt(this.plan, this.repo, list, { cwd: this.dir, example: this.example, versions: this.versions, team: this.team, lessons: this.lessons, business: this.business, found: this.found, before: this.before });
    return prompt + (p.hint ? `\nNote from the reviewer: ${p.hint}` : "") + await this.around(p) + back.text + this.previousFailure(first);
  }
  async begin(tid) {
    const p = buildPacket(this.plan, tid);
    const ts = this.state(tid);
    if (ts.hint) p.hint = ts.hint;
    if (this.trace) this.trace = { files: new Set(), shells: [] };
    const back = await this.restore(tid, ts);
    setTodo(this.root, this.id, tid, { status: "running", startedAt: now(), packetHash: packetHash(p), attempts: 0, failure: undefined, resume: undefined, ...back.state });
    this.log(`${tid} · ${clip(p.text, 80)}${back.files.length ? " · riprende il lavoro già fatto" : ""}`);
    startFeed(this.root, this.id, tid); if (this.sid) this.talk({ todo: tid });
    return { p, back };
  }
  // The work of an earlier attempt goes back in the repo: the agent continues it instead of starting over.
  async restore(tid, ts) {
    let files = ts.resume ? this.mine(await changedFiles(this.dir, { mode: this.mode }), tid) : [], sha = ts.saved?.sha, state = {}, lost = null;
    if (!files.length && ts.resume) sha ??= await findShelf(this.dir, `plan ${this.id} ${tid} `); // set aside just before opencode closed
    if (!files.length && sha) {
      if (await unshelve(this.dir, sha)) { files = this.mine(await changedFiles(this.dir, { mode: this.mode }), tid); state = { saved: undefined, restored: sha }; }
      else { lost = sha; state = { saved: undefined }; this.log(`${tid} · il lavoro messo da parte non si applica più: si riparte da capo (${sha.slice(0, 9)})`); }
    }
    const text = files.length ? `\n\nYour earlier work on ${tid} is already in the repo: ${files.slice(0, 20).join(", ")}. Read it and go on from there, do not start over.`
      : lost ? `\n\nAn earlier attempt at ${tid} no longer applies cleanly. To see it: git show ${lost}` : "";
    return { files, text, state };
  }
  previousFailure(tid) {
    const f = this.state(tid).lastFailure, x = this.state(tid).turn;
    return (x?.assumed ? `\nAn earlier try took this for granted: «${x.assumed}». Checked, it found: «${x.found}».` : "") + (f ? `\nPrevious run of ${tid} failed (${f.kind}): ${f.list ? failuresText(f, { room: 1200, head: false }).join("\n") : clip(f.excerpt ?? (f.files ?? []).join(", "), 600)}` : "");
  }
  // After a todo is over (passed, failed or blocked): next one, or hand off to a fresh session.
  async advance(prefix) {
    this.sessionDone++; if (this.sid) this.talk({ done: this.sessionDone });
    if (this.currentId && loadState(this.root, this.id).execution.pause) return `${prefix}\nStop now: the user wants to look at the work before you go on.`;
    if (this.currentId && this.sessionDone >= this.limit) {
      this.handoff = true;
      return `${prefix}\nStop now: a fresh session continues with the next todos.`;
    }
    return await this.next(prefix);
  }
  async next(prefix) {
    const nid = this.currentId;
    if (!nid) return `${prefix}\nAll todos of ${this.repo} are finished. Stop now.`;
    const { p, back } = await this.begin(nid);
    return `${prefix}\nNext:\n${stepText(p)}${await this.around(p)}${back.text}${this.previousFailure(nid)}`;
  }

  // ---------- what the agent would go and look for first: the files of the step in short, and for a new field the lines ready to take
  async stepFiles(p) {
    const ls = await git(this.dir, ["ls-files", "-z", "-c", "-o", "--exclude-standard"]), all = ls.code === 0 ? [...new Set(ls.out.split("\0"))].filter((f) => f && (matchesAny(f, p.read) || matchesAny(f, p.allowedFiles)) && fs.existsSync(path.join(this.dir, f))) : [];
    const start = all.filter((f) => matchesAny(f, p.read)), may = all.filter((f) => matchesAny(f, p.allowedFiles) && !start.includes(f)); return { start, may };
  }
  async around(p) {
    this.lines = null;
    try {
      const { start, may } = await this.stepFiles(p), entity = String(this.plan.template?.params?.entity ?? "").toLowerCase().replace(/\W/g, ""), near = may.length > 30 ? (entity.length > 2 ? may.filter((f) => f.toLowerCase().replace(/[^a-z0-9/]/g, "").includes(entity)) : []) : may, list = [...start, ...near.sort((a, b) => isTest(a) - isTest(b))], out = [], rest = []; let left = 6000;
      for (const f of list.slice(0, 40)) { let t; try { t = textOf(fs.readFileSync(safePath(this.dir, f))).replace(/\r\n/g, "\n"); } catch { continue; } if (t.length > 1_500_000 || t.includes("\u0000")) continue; const n = t.split("\n").length, body = t.length <= 1500 ? `whole\n${t.trim()}` : `outline\n${outlineText(f, t, { max: Math.min(2600, Math.max(700, left - 200)) })}`; if (out.length >= 8 || body.length > left) { rest.push(`${f} (${n})`); continue; } out.push(`### ${f} · ${n} lines, ${body}`); left -= body.length; }
      const twin = await this.twin(p, null, [...start, ...may]);
      return (out.length ? `\n\n## Its files now (an outline gives line numbers and declarations; plan_file shows the parts you need, more files in one call)\n${out.join("\n")}${rest.length ? `\nAlso there: ${rest.slice(0, 20).join(", ")}${rest.length > 20 ? ` and ${rest.length - 20} more` : ""}` : ""}` : "") + (twin ? `\n\n${twinText(twin)}` : "");
    } catch { return ""; } // it only saves time: the agent looks by itself
  }
  // A new field like one that is already there. like: the name the agent chose; without it the one written in the plan, or the names to choose from.
  async twin(p, like, files) {
    const x = this.plan.template?.id === "campo" ? this.plan.template.params ?? {} : null; if (!x?.field || (!like && !this.main(p.todo))) return null; files ??= Object.values(await this.stepFiles(p)).flat();
    const t = propose({ dir: this.dir, files, field: x.field, type: x.type || "testo", label: x.label, column: x.column, maxLength: Number(x.maxLength) || undefined, required: /^s/i.test(x.required ?? ""), like: like || x.like || undefined }); if (t?.items) { t.items = t.items.filter((i) => matchesAny(i.file, p.allowedFiles)); if (!t.items.length) return null; t.items.forEach((i, k) => { i.n = k + 1; }); this.lines = { todo: p.todo, items: t.items }; } return t;
  }
  main(tid) { const t = byId(this.plan.todos, tid); return t.main || !this.plan.todos.some((y) => y.repo === t.repo && y.main); }
  async readyLines(like) { const cur = this.currentId, t = cur && await this.twin(buildPacket(this.plan, cur), like); return t?.items ? twinText(t) : `Nothing to copy from «${like}» in the files of this todo.`; }
  // The changes that came inside the report. → what to tell the agent when something could not be written, or null
  async write(cur, { edits = [], take }) {
    const allowed = byId(this.plan.todos, cur).allowedFiles, done = [], bad = []; let parts = [];
    if (take && !/^none$/i.test(take)) { if (this.lines?.todo !== cur) bad.push({ n: "take", file: "-", why: "there are no ready lines for this todo: send edits" }); else parts.push(() => takeLines(this.dir, this.lines.items, take, { allowed })); }
    if (edits.length) parts.push(() => applyEdits(this.dir, edits, { allowed }));
    for (const f of parts) { const r = await f(); done.push(...r.done); bad.push(...r.bad); }
    for (const [i, d] of done.entries()) { this.saw({ tool: "edit", input: { path: d.file }, status: "completed" }); const e = toolEntry({ id: `r${Date.now().toString(36)}-${i}`, tool: d.tool === "write" ? "write" : "edit", input: { path: d.file, oldString: d.old, newString: d.text, content: d.text }, status: "ok", dir: this.dir }); putFeed(this.root, this.id, cur, e); }
    if (take && done.length) this.lines = null; noteCount(this.root, "modifiche nel report", done.length); if (bad.length) noteCount(this.root, "modifiche da rifare", bad.length);
    return bad.length ? badText({ done, bad }, { step: cur }) : null;
  }

  // ---------- whose change is it? The user may work in the repo while the agent does.
  // Told by the plugin at every tool call of the agent.
  saw({ tool, input, status }) {
    this.trace ??= { files: new Set(), shells: [] };
    const i = input && typeof input === "object" ? input : {}, rel = (f) => path.relative(this.dir, path.resolve(this.dir, f)).replace(/\\/g, "/");
    if (["edit", "write"].includes(tool) && (i.path ?? i.filePath)) this.trace.files.add(rel(String(i.path ?? i.filePath)));
    if (tool === "patch") for (const m of String(i.patchText ?? "").matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)) this.trace.files.add(rel(m[1].trim()));
    if (!["edit", "write", "patch", "read", "grep", "glob"].includes(tool) && !tool.startsWith("plan_")) { // a shell, or something we do not know
      if (status === "running") this.trace.shells.push([Date.now(), Infinity]);
      else { const w = this.trace.shells.findLast((x) => x[1] === Infinity); if (w) w[1] = Date.now(); else this.trace.shells.push([Date.now() - 60_000, Date.now()]); }
    }
  }
  mine(files, tid) {
    const allowed = byId(this.plan.todos, tid).allowedFiles, fresh = [];
    const out = files.filter((f) => {
      if (this.trace?.files.has(f)) return true;
      const inside = matchesAny(f, allowed);
      if (this.spare.files.has(f)) return inside && this.spare.adopted.has(f);
      if (inside || !this.trace) return true;
      let at; try { at = fs.statSync(path.join(this.dir, f)).mtimeMs; } catch { return this.trace.shells.length > 0; } // deleted: by a command, or by the user
      if (this.trace.shells.some(([a, b]) => at >= a - 1500 && at <= b + 1500)) return true;
      fresh.push(f);
      return false;
    });
    this.leave(fresh, "modifiche non dell'agente, lasciate dove sono");
    return out;
  }
  // From now on these files are nobody's business: not checked, not committed, not set aside.
  leave(files, why) {
    if (!files.length) return;
    for (const f of files) this.spare.files.add(f);
    this.log(`${why}: ${files.slice(0, 3).join(", ")}${files.length > 3 ? "…" : ""}`);
    updateState(this.root, this.id, (s) => { const r = s.execution.repos?.[this.repo]; if (r) r.foreign = [...new Set([...(r.foreign ?? []), ...files])].slice(0, 50); });
  }
  async setAside(tid, why, files) {
    const own = (files ?? this.mine(await changedFiles(this.dir, { mode: this.mode }), tid)).filter((f) => !this.spare.files.has(f) || this.spare.adopted.has(f));
    const sha = await shelve(this.dir, `plan ${this.id} ${tid} ${why}`, own), old = this.state(tid).restored;
    if (sha && old) await dropShelf(this.dir, old); // the new one holds the same work and more
    return sha ? { stash: sha, saved: { sha, files: own.slice(0, 50) }, restored: undefined } : { stash: null };
  }

  // The session ended and the current todo was not reported. → what to tell the agent, or null to give up.
  // Asked once, then the checks decide: a step that is done must not be lost for a missing report.
  async quiet() {
    const cur = this.currentId, t = cur && byId(this.plan.todos, cur);
    if (!cur || this.handoff || this.state(cur).status !== "running") return null;
    if (this.quietFor !== cur && !this.byItself) { this.quietFor = cur; return `You stopped before closing ${cur}. If it is complete call plan_report { plan: "${this.id}", todo: "${cur}", status: "done", summary }; otherwise finish it first.`; }
    if (!t.doneWhen?.length || !this.mine(await changedFiles(this.dir, { mode: this.mode }), cur).length) return null;
    this.byItself++;
    this.log(`${cur} · nessun report dall'agente: decide il controllo`);
    const reply = await this.report({ todo: cur, status: "done", summary: "Chiuso dal controllo: l'agente non ha mandato il report." });
    return /Stop now/.test(reply) ? null : reply;
  }

  // Session totals read at each report; the growth since the last one belongs to the current todo.
  meter(sessionID, total) {
    const cur = this.currentId;
    if (!cur || !total) return;
    const last = this.meters?.[sessionID] ?? {};
    (this.meters ??= {})[sessionID] = total; if (sessionID === this.sid) this.talk({ total });
    const u = this.state(cur).usage ?? {};
    setTodo(this.root, this.id, cur, { usage: Object.fromEntries(["input", "output", "cache", "cost"].map((k) => [k, (u[k] ?? 0) + Math.max(0, (total[k] ?? 0) - (last[k] ?? 0))])) });
  }

  // Called by plan_report. Returns the text the agent reads.
  async report({ todo, status, summary, contractChange, edits, take, premise }) {
    const cur = this.currentId;
    if (!cur) return `All todos of ${this.repo} are finished. Stop now.`;
    if (todo && todo !== cur) return `${SATISFIED.has(this.state(todo).status) ? `${todo} is already done.` : `The current todo is ${cur}, not ${todo}.`} Finish ${cur} and report it.\n${stepText(buildPacket(this.plan, cur))}`;
    const t = byId(this.plan.todos, cur);
    setTodo(this.root, this.id, cur, { report: { status, summary: clip(summary, 600) } });

    const feed = (e) => putFeed(this.root, this.id, cur, e), tryNo = (this.state(cur).attempts ?? 0) + 1;
    if (status === "blocked") {
      feed({ kind: "end", status: "blocked", text: clip(summary, 600) });
      const { stash, ...kept } = await this.setAside(cur, "bloccata");
      let proposal;
      if (contractChange?.contract && contractChange?.body) {
        proposal = saveProposal(this.root, this.id, {
          title: `${cur} chiede di cambiare il contratto ${contractChange.contract}`, rationale: contractChange.reason ?? summary,
          ops: [{ op: "set", path: `contracts/${contractChange.contract}/body`, value: contractChange.body }], source: `worker ${this.repo}`, target: cur,
        });
      }
      setTodo(this.root, this.id, cur, { ...kept, status: "blocked", blocked: { reason: clip(summary, 600), proposal: proposal?.id, stash } });
      this.log(`${cur} bloccata: ${clip(summary, 140)}`);
      return await this.advance(`${cur} is blocked and waits for the user.`);
    }

    // Twice the same reason: first what both tries took for granted.
    const ask = this.state(cur).turn; if (ask && !ask.assumed) {
      if (premise?.assumed && premise?.found) { const turn = { assumed: clip(premise.assumed, 300), found: clip(premise.found, 300) }; setTodo(this.root, this.id, cur, { turn }); feed({ kind: "turn", ...turn }); this.log(`${cur} · cambia strada: dava per scontato ${clip(turn.assumed, 100)}`); }
      else if ((ask.n ?? 0) < 2) { setTodo(this.root, this.id, cur, { turn: { n: (ask.n ?? 0) + 1 } }); return TURN_FIRST; }
    }
    const red = this.state(cur).redOff ? null : redCheck(t), shown = this.state(cur).red, sure = shown && Object.keys(shown.files).every((f) => fs.existsSync(path.join(this.dir, f)));
    if (red && !sure) return await this.showBug(cur, t, red, { edits, feed });
    if (edits?.length || take) { const no = await this.write(cur, { edits: edits ?? [], take }); if (no) return no; }
    const gate = await runGate({ plan: this.plan, todo: t, dir: this.dir, root: this.root, mode: this.mode, red, tests: { free: !!this.state(cur).testsFree, hard: tryNo > 1, base: red ? await keptTexts(this.dir, shown.files) : {} }, mine: (l) => this.mine(l, cur), onLog: this.log, onCheck: (c) => feed({ id: `c${tryNo}-${c.label}`, kind: "check", ...c }), onStat: (x) => noteCheck(this.root, { ...x, where: this.role }), allowEmpty: !!this.state(cur).doneBefore });
    if (gate.ok) {
      // A rule the code had and now has not, or has different: the agent says once if it is on purpose, and the user reads it at the end.
      const moved = await rulesOfStep(this.dir, gate.files, this.mode).catch(() => []), label = "Regole che c'erano già", lines = moved.map((d) => (d.how === "gone" ? `Tolta: ${d.text}` : `Cambiata: ${d.text}. Prima: ${d.was}. Ora: ${d.now}`)).join("\n");
      if (moved.length && !this.state(cur).rulesAsked) {
        setTodo(this.root, this.id, cur, { rulesAsked: true }); feed({ id: `c${tryNo}-${label}`, kind: "check", label, status: "error", excerpt: lines }); this.log(`${cur} · ${moved.length} regole già nel codice cambiano: chiedo conferma all'agente`);
        return `The checks pass, but your change touches rules that were already in the code:\n- ${deltaLines(moved).join("\n- ")}\nIf the todo or a decision asks for this, call plan_report again for ${cur} with status done and say in the summary which rule changes and why. Otherwise put them back first, then report.`;
      }
      // The same for what an earlier plan wrote in these files: it is never taken away in silence.
      const works = worksIn(this.root, this.id, this.dir), taken = await takenAway(this.dir, gate.files, works, { mode: this.mode }).catch(() => []), label2 = "Lavori di prima", said = taken.map((x) => `Piano ${x.plan}, ${x.title}: ${x.n === 1 ? "tolta una riga" : `tolte ${x.n} righe`} in ${x.file.split("/").pop()}\n${x.lines.join("\n")}`).join("\n");
      if (taken.length && !this.state(cur).worksAsked) {
        setTodo(this.root, this.id, cur, { worksAsked: true }); feed({ id: `c${tryNo}-${label2}`, kind: "check", label: label2, status: "error", excerpt: said }); this.log(`${cur} · toglie righe scritte dal piano ${[...new Set(taken.map((x) => x.plan))].join(", ")}: chiedo conferma all'agente`);
        return `The checks pass, but your change takes away lines that an earlier plan added:\n- ${takenLines(taken).join("\n- ")}\nWhat they do must keep working. If the todo or a decision asks to remove it, or the same behaviour is now written elsewhere, call plan_report again for ${cur} with status done and say so in the summary. Otherwise put them back first, then report.`;
      }
      if (this.state(cur).worksAsked) feed({ id: `c${tryNo}-${label2}`, kind: "check", label: label2, status: "ok", ...(taken.length ? { excerpt: said } : {}) });
      if (this.state(cur).rulesAsked) feed({ id: `c${tryNo}-${label}`, kind: "check", label, status: "ok", ...(moved.length ? { excerpt: lines } : {}) });
      const sha = await checkpoint(this.dir, `[plan ${this.id}] ${cur}: ${clip(t.text, 60)}`, { mode: this.mode, files: gate.files });
      const old = this.state(cur).restored;
      if (old) await dropShelf(this.dir, old);
      this.leave(gate.extra, "file creati dai controlli, non committati");
      setTodo(this.root, this.id, cur, { status: "done", doneBefore: true, rulesAsked: undefined, worksAsked: undefined, worksMoved: taken.length ? taken : undefined, tried: undefined, quiet: gate.quiet?.length ? gate.quiet.map((x) => ({ file: x.file, line: x.line, text: x.text })) : undefined, rulesMoved: moved.length ? moved : undefined, proof: (gate.ran ?? []).map((x) => `✓ ${x}`), ...(gate.files.length ? { files: gate.files } : {}), ...(sha ? { commit: sha } : {}), finishedAt: now(), failure: undefined, lastFailure: undefined, blocked: undefined, hint: undefined, saved: undefined, restored: undefined });
      feed({ kind: "end", status: "done", text: clip(summary, 600), files: gate.files.length, ...(sha ? { commit: sha } : {}) });
      this.completed++;
      this.log(`${cur} fatta · ${gate.files.length} file${sha ? ` · commit ${sha}` : ""}`);
      return await this.advance(`✓ ${cur} passed${gate.ran?.length ? ` (${gate.ran.join(", ")})` : ""}.`);
    }

    const attempts = this.state(cur).attempts + 1;
    setTodo(this.root, this.id, cur, { attempts, fails: (this.state(cur).fails ?? 0) + 1 });
    if (gate.failure.kind === "tool") { // a command that is not on this PC: no attempt of the agent can help
      const { stash, ...kept } = await this.setAside(cur, "fallita", gate.files);
      setTodo(this.root, this.id, cur, { ...kept, status: "failed", failure: { ...gate.failure, stash, at: now() } });
      feed({ kind: "end", status: "failed", text: `${gate.failure.excerpt}. Il lavoro fatto è al sicuro: sistemato il PC, riprovando si riparte da lì.` });
      this.log(`${cur} ferma: ${gate.failure.excerpt}`);
      return `A check cannot start on this PC: ${clip(gate.failure.excerpt, 200)}. It is not your fault and nothing you write can fix it. Stop now.`;
    }
    if (attempts < this.maxAttempts) {
      this.log(`${cur} · controllo fallito (${gate.failure.kind}), tentativo ${attempts + 1}/${this.maxAttempts}`);
      const causes = causesOf(gate.failure), again = !this.state(cur).turn && sameCause(this.state(cur).tried, causes); setTodo(this.root, this.id, cur, { tried: causes, ...(again ? { turn: { n: 0 } } : {}) });
      if (again) this.log(`${cur} · due tentativi fermati dallo stesso motivo: chiedo cosa davano per scontato`);
      return retryPrompt(gate.failure, this.state(cur).hint) + (again ? TURN : "");
    }
    // A stronger model gets one fresh try at this todo alone, if configured.
    if (this.escalateModel && this.escalateModel !== this.model && !this.escalated.has(cur)) {
      this.escalated.add(cur);
      const { stash } = await this.setAside(cur, "prima dell'escalation", gate.files); // the stronger model starts clean
      setTodo(this.root, this.id, cur, { status: "pending", attempts: 0, tried: undefined, saved: undefined, restored: undefined, lastFailure: { ...gate.failure, stash } });
      this.pendingModel = this.escalateModel;
      this.handoff = true;
      this.log(`${cur} passa al modello ${this.escalateModel}`);
      return `${cur} goes to another session. Stop now.`;
    }
    const { stash, ...kept } = await this.setAside(cur, "fallita", gate.files);
    setTodo(this.root, this.id, cur, { ...kept, status: "failed", failure: { ...gate.failure, stash, at: now() } });
    feed({ kind: "end", status: "failed", text: `Dopo ${attempts} tentativi il controllo non passa. Il lavoro fatto è al sicuro: riprovando si riparte da lì.` });
    this.log(`${cur} fallita dopo ${attempts} tentativi${stash ? ` · modifiche in ${stash}` : ""}`);
    return await this.advance(`${cur} failed too many times; its changes were set aside. Do not touch it again.`);
  }

  // A bug is shown before it is corrected: only the test, run on today's code, and it has to fail.
  async showBug(cur, t, red, { edits, feed }) {
    const label = "Il test mostra il bug", id = `red-${this.state(cur).redTries ?? 0}`, named = (edits ?? []).map((e) => String(e?.file ?? "").replace(/\\/g, "/")); if (notTests(named).length) return RED.only;
    if (edits?.length) { const no = await this.write(cur, { edits }); if (no) return no; }
    const files = this.mine(await changedFiles(this.dir, { mode: this.mode }), cur), code = notTests(files), tests = files.filter((f) => !code.includes(f)); if (code.length) return RED.apart(code); if (!tests.length) return RED.none;
    const { command, skipped } = fillCommand(red.run, placeholders(this.dir, tests)); feed({ id, kind: "check", label, status: "running" });
    const res = skipped ? { ok: false, failed: [] } : await runChecks([{ label, command, timeoutMs: (red.timeoutSec ?? 900) * 1000 }], { dir: this.dir, root: this.root, files: tests, onLog: (l) => this.log(`prova del bug · ${l}`) }), says = redVerdict(res), f = res.failed[0], why = clip(errorsText(f?.clean, { lang: "it", max: 700 }) || f?.excerpt || "", 700);
    if (says === "shows") {
      setTodo(this.root, this.id, cur, { red: { at: now(), files: await keepTests(this.dir, tests), tests: [...new Set((f.clean?.groups ?? []).flatMap((g) => g.tests ?? []))].slice(0, 6), why } });
      feed({ id, kind: "check", label, status: "ok", red: true, excerpt: why }); this.log(`${cur} · il test mostra il bug: ora la correzione`); return RED.shows(clip(errorsText(f.clean, { lang: "en", max: 1200 }) || f.excerpt, 1200));
    }
    feed({ id, kind: "check", label, status: "error", excerpt: says === "passes" ? "Il test passa già oggi: non mostra il bug" : says === "tool" ? f.missing : why || "Il test non è partito" });
    const n = (this.state(cur).redTries ?? 0) + 1; setTodo(this.root, this.id, cur, { redTries: n }); if (says === "pc") return RED.pc(f); if (says !== "tool" && n < this.maxAttempts) return says === "passes" ? RED.passes : RED.broken(f);
    const { stash, ...kept } = await this.setAside(cur, "fallita", files), fail = says === "tool" ? { kind: "tool", label, command, excerpt: `Sul PC non parte «${label}»: ${f.missing}` } : { kind: "red", label, command, excerpt: says === "passes" ? "Il test passa già sul codice di oggi" : why, passes: says === "passes" || undefined };
    setTodo(this.root, this.id, cur, { ...kept, status: "failed", failure: { ...fail, stash, at: now() } }); feed({ kind: "end", status: "failed", text: "Non sono riuscito a mostrare il bug con un test." }); this.log(`${cur} ferma: ${clip(fail.excerpt, 140)}`);
    return says === "tool" ? `A check cannot start on this PC: ${clip(f.missing, 200)}. It is not your fault. Stop now.` : await this.advance(`${cur}: the bug could not be shown with a test. The user decides. Do not touch it again.`);
  }

  // After the session ended: a todo left running means the agent stopped without reporting.
  async close(signal, err) {
    const cur = this.currentId;
    if (!cur || this.state(cur).status !== "running") return;
    const { stash, ...kept } = await this.setAside(cur, signal?.aborted ? "interrotta" : "incompleta");
    if (signal?.aborted) { setTodo(this.root, this.id, cur, { ...kept, status: "pending", resume: undefined }); return; }
    if (this.again) this.talk(null); // taken up again and stopped once more: the next time a new conversation
    setTodo(this.root, this.id, cur, { ...kept, status: "failed", failure: { kind: err ? "error" : "incomplete", excerpt: err ? clip(err.message, 1500) : "L'agente si è fermato senza chiudere il passo.", stash, at: now() } });
  }
  summary() {
    const s = loadState(this.root, this.id);
    return this.todoIds.map((t) => `${t} ${todoState(s, t).status}`).join(" · ");
  }
}

// A report from a session no execution is following (opencode was restarted, or the user finished the step by hand):
// the same checks, the same commit. → { text, done }
export async function lateReport({ root, id, input, maxAttempts, mode }) {
  const plan = loadPlan(root, id), t = byId(plan.todos, input.todo);
  if (!t) return { text: `Plan ${id} has no todo ${input.todo ?? "(missing)"}. Its todos: ${plan.todos.map((x) => x.id).join(", ")}` };
  const problems = readiness(plan);
  if (problems.length) return { text: problems.join("\n") };
  const st = loadState(root, id), ts = todoState(st, t.id), info = st.execution.repos?.[t.repo];
  if (SATISFIED.has(ts.status)) return { text: `${t.id} is already done. Stop now.` };
  const waits = (t.dependsOn ?? []).filter((d) => !SATISFIED.has(todoState(st, d).status));
  if (waits.length) return { text: `${t.id} needs ${waits.join(", ")} first.` };
  const dir = repoDir(root, plan, t.repo), locks = [];
  for (const name of [planLock(id), repoLock(dir)]) {
    const l = takeLock(root, name, { plan: id });
    if (!l) { for (const x of locks) x(); return { text: `Another agent is working on this now (plan ${lockHolder(root, name)?.plan}). Do not touch the files. Stop now.` }; }
    locks.push(l);
  }
  try {
    const on = await currentBranch(dir);
    if (!info?.branch || info.branch !== on) return { text: `${t.repo} is on ${on}, the plan works on ${info?.branch ?? "a branch not created yet"}. Nothing was recorded: the user resumes with /plan ${id} riprendi.` };
    const unit = new Unit({ root, id, plan, repo: t.repo, dir, todoIds: [t.id], maxAttempts, mode, role: loadStack(root).repos?.[t.repo]?.role, spare: { files: new Set(info.foreign ?? []), adopted: new Set() } });
    unit.limit = 1; unit.sessionDone = 0;
    if (ts.saved && !unit.mine(await changedFiles(dir, { mode }), t.id).length && (await unshelve(dir, ts.saved.sha))) setTodo(root, id, t.id, { saved: undefined, restored: ts.saved.sha });
    setTodo(root, id, t.id, { status: "running", startedAt: ts.startedAt ?? now(), packetHash: packetHash(buildPacket(plan, t.id)), failure: undefined, blocked: undefined });
    let text;
    try { text = await unit.report(input); }
    finally { if (unit.state(t.id).status === "running") setTodo(root, id, t.id, { status: "pending", resume: true }); }
    return { text, done: unit.state(t.id).status === "done" };
  } finally { for (const x of locks) x(); }
}

// User actions on one todo, from the HTML or a command.
export function todoAction(root, id, todoId, action, { hint, fresh = false, tests = false, nored = false } = {}) {
  const repo = fresh ? byId(loadPlan(root, id).todos, todoId)?.repo : null;
  return updateState(root, id, (s) => {
    const ts = todoState(s, todoId);
    if (action === "retry") Object.assign(ts, { status: "pending", attempts: 0, lastFailure: ts.failure ?? ts.lastFailure, failure: undefined, blocked: undefined, hint: hint || ts.hint, tried: undefined, turn: undefined, redTries: undefined, ...(fresh ? { saved: undefined, restored: undefined, red: undefined } : {}), ...(tests ? { testsFree: true } : {}), ...(nored ? { redOff: true } : {}) });
    else if (action === "skip") Object.assign(ts, { status: "skipped", skippedAt: now() });
    else if (action === "unskip") Object.assign(ts, { status: "pending" });
    else throw new Error(`azione sconosciuta ${action}`);
    s.todos[todoId] = ts; if (repo && s.execution.repos?.[repo]) delete s.execution.repos[repo].session; // from scratch: also who does it
    if (s.execution.status === "done") s.execution.status = "needs-attention";
  });
}
