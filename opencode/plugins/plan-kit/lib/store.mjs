// Where plan files live and how they are read and written.
//
// <root>/.plans/<id>/plan.json          current plan (the only file agents write, through plan_patch)
// <root>/.plans/<id>/versions/vN.json   every approved version, never changed
// <root>/.plans/<id>/state.json         runtime state: todo status, checks, runs index
// <root>/.plans/<id>/runs/<runId>.json  one agent or command run: log, report
// <root>/.plans/<id>/proposals/<p>.json plan changes proposed by an agent, waiting for the user
// <root>/.plans/<id>/activity/<key>.json what each agent did, for the page
// <root>/.plans/<id>/comments.json      comments left on the page and the agent's answers
// <root>/.plans/<id>/plan.html          static render, works without the runner
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { readJson, writeJson, now, rid, clip } from "./util.mjs";

// Shared by every copy of the plugin in this process: see hub.mjs.
export const bus = (globalThis[Symbol.for("plan-kit.bus")] ??= new EventEmitter());
bus.setMaxListeners(100);

export const plansDir = (root) => path.join(root, ".plans");
export const planDir = (root, id) => path.join(plansDir(root), String(id));
export const planFile = (root, id) => path.join(planDir(root, id), "plan.json");
export const stateFile = (root, id) => path.join(planDir(root, id), "state.json");

export function listPlans(root) {
  const dir = plansDir(root);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((d) => fs.existsSync(path.join(dir, d, "plan.json")));
}

export function loadPlan(root, id) {
  const file = planFile(root, id);
  if (!fs.existsSync(file)) throw new Error(`Piano ${id} non trovato in ${file}`);
  return readJson(file);
}

export function savePlan(root, plan) {
  writeJson(planFile(root, plan.id), plan);
  writeJson(path.join(planDir(root, plan.id), "versions", `v${plan.version}.json`), plan);
  bus.emit("change", { id: plan.id, kind: "plan" });
}

export function listVersions(root, id) {
  const dir = path.join(planDir(root, id), "versions");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).map((f) => Number(f.match(/^v(\d+)\.json$/)?.[1])).filter(Boolean).sort((a, b) => a - b);
}

export const loadVersion = (root, id, v) => readJson(path.join(planDir(root, id), "versions", `v${v}.json`));

const emptyState = () => ({
  todos: {}, checks: {}, tests: {}, rules: {}, runs: [], proposals: [],
  execution: { status: "idle" }, sessions: {},
});

export function loadState(root, id) {
  return { ...emptyState(), ...readJson(stateFile(root, id), {}) };
}

// Read-modify-write in one synchronous step, so parallel workers in the same process never lose updates.
export function updateState(root, id, fn) {
  const state = loadState(root, id);
  const out = fn(state) ?? state;
  writeJson(stateFile(root, id), out);
  bus.emit("change", { id, kind: "state" });
  return out;
}

export function todoState(state, todoId) {
  return state.todos[todoId] ?? { status: "pending", attempts: 0 };
}

export function setTodo(root, id, todoId, patch) {
  return updateState(root, id, (s) => { s.todos[todoId] = { ...todoState(s, todoId), ...patch, updatedAt: now() }; });
}

// ---- runs: one record per agent session or deterministic command started for a plan
export function startRun(root, id, { kind, target, label, sessionID }) {
  const run = { id: rid("run"), kind, target, label, sessionID, status: "running", startedAt: now(), log: [] };
  writeJson(path.join(planDir(root, id), "runs", `${run.id}.json`), run);
  updateState(root, id, (s) => {
    s.runs.unshift({ id: run.id, kind, target, label, status: "running", startedAt: run.startedAt });
    s.runs = s.runs.slice(0, 200);
  });
  return run;
}

export function loadRun(root, id, runId) {
  return readJson(path.join(planDir(root, id), "runs", `${runId}.json`), null);
}

export function appendRunLog(root, id, runId, line) {
  const file = path.join(planDir(root, id), "runs", `${runId}.json`);
  const run = readJson(file, null);
  if (!run) return;
  run.log.push({ at: now(), line: clip(line, 300) });
  if (run.log.length > 400) run.log = run.log.slice(-400);
  writeJson(file, run);
  bus.emit("log", { id, runId, line: clip(line, 300) });
}

export function finishRun(root, id, runId, { status, summary, findings, report, sessionID }) {
  const file = path.join(planDir(root, id), "runs", `${runId}.json`);
  const run = readJson(file, null);
  if (!run) return null;
  Object.assign(run, { status, summary: clip(summary, 1500), findings, report, finishedAt: now() });
  if (sessionID) run.sessionID = sessionID;
  writeJson(file, run);
  updateState(root, id, (s) => {
    const r = s.runs.find((x) => x.id === runId);
    if (r) Object.assign(r, { status, summary: clip(summary, 240), finishedAt: run.finishedAt });
  });
  return run;
}

// ---- proposals: plan changes an agent suggests; the user applies or rejects them
export function saveProposal(root, id, { title, rationale, ops, source, target, comment }) {
  const p = { id: rid("prop"), title: clip(title, 160), rationale: clip(rationale, 2000), ops, source, target, comment, status: "open", at: now() };
  writeJson(path.join(planDir(root, id), "proposals", `${p.id}.json`), p);
  updateState(root, id, (s) => { s.proposals.unshift({ id: p.id, title: p.title, status: "open", target, at: p.at }); });
  return p;
}

export const loadProposal = (root, id, pid) => readJson(path.join(planDir(root, id), "proposals", `${pid}.json`), null);

export function closeProposal(root, id, pid, status) {
  const file = path.join(planDir(root, id), "proposals", `${pid}.json`);
  const p = readJson(file, null);
  if (!p) return null;
  p.status = status;
  writeJson(file, p);
  updateState(root, id, (s) => { const x = s.proposals.find((q) => q.id === pid); if (x) x.status = status; });
  return p;
}

export function repoDir(root, plan, repo) {
  const rel = plan.repos?.[repo];
  if (rel === undefined) throw new Error(`Repo "${repo}" non dichiarato in plan.repos`);
  return path.resolve(root, rel);
}
