// opencode loads the plugin once per folder: a session that works in a repo gets its own copy, with its own memory.
// Everything those copies must agree on lives here: the root folder, who is working, which session does what.
// Sessions and locks are also on disk, so a restart or a second opencode window does not lose the work.
import fs from "node:fs";
import path from "node:path";
import { hash, now, readJson, writeJson } from "./util.mjs";
import { listPlans, loadPlan, loadState, plansDir, todoState, updateState, finishRun } from "./store.mjs";

const HUBS = (globalThis[Symbol.for("plan-kit.hubs")] ??= new Map());

// The folder that holds the repos: the nearest one, going up, where plan-kit is installed or has its plans.
export function findRoot(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".plans")) || fs.existsSync(path.join(d, ".opencode", "plugins", "plan-kit"))) return d;
    if (path.dirname(d) === d) return path.resolve(dir);
  }
}

// tracked: sessionID → what it works on · executions: planId → AbortController · server, api: of the first copy that needs them
export function hubOf(root) {
  const key = process.platform === "win32" ? path.resolve(root).toLowerCase() : path.resolve(root);
  if (!HUBS.has(key)) HUBS.set(key, { tracked: new Map(), calls: new Map(), executions: new Map(), again: new Set(), adopted: new Map(), server: null, api: null, listening: null });
  return HUBS.get(key);
}

// ---------- sessions on disk: after a restart a report still finds its plan
const sessionsFile = (root) => path.join(plansDir(root), "sessions.json");
export function rememberSession(root, sessionID, info) {
  const all = Object.entries({ ...readJson(sessionsFile(root), {}), [sessionID]: { ...info, at: now() } });
  writeJson(sessionsFile(root), Object.fromEntries(all.slice(-200)));
}
export const recallSession = (root, sessionID) => readJson(sessionsFile(root), {})[sessionID] ?? null;

// ---------- locks: one execution per plan, one plan at a time in a repo, across windows and processes
const BEAT = 5000, STALE = 45_000;
const lockFile = (root, name) => path.join(plansDir(root), "locks", `${hash(name)}.json`);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const held = (globalThis[Symbol.for("plan-kit.locks")] ??= new Map()); // file → timer

// → the holder { plan, pid } when someone alive has it, else null
export function lockHolder(root, name) {
  const file = lockFile(root, name);
  try {
    const l = JSON.parse(fs.readFileSync(file, "utf8"));
    if (l.pid === process.pid) return held.has(file) ? l : null;
    return alive(l.pid) && Date.now() - fs.statSync(file).mtimeMs < STALE ? l : null;
  } catch { return null; }
}
// → a function that releases the lock, or null when it is taken
export function takeLock(root, name, info) {
  const file = lockFile(root, name);
  if (lockHolder(root, name)) return null;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try { fs.rmSync(file, { force: true }); fs.writeFileSync(file, JSON.stringify({ ...info, name, pid: process.pid, at: now() }), { flag: "wx" }); }
  catch { return null; } // another window was faster
  const timer = setInterval(() => { try { const t = new Date(); fs.utimesSync(file, t, t); } catch { /* the folder is gone */ } }, BEAT);
  timer.unref?.();
  held.set(file, timer);
  return () => { clearInterval(timer); held.delete(file); fs.rmSync(file, { force: true }); };
}
export const planLock = (id) => `plan ${id}`;
export const repoLock = (dir) => `repo ${process.platform === "win32" ? dir.toLowerCase() : dir}`;

// ---------- plans left "running" by an opencode that is no longer there: the page must say so, and the work goes on from where it was
export function settleExecutions(root) {
  const out = [];
  for (const id of listPlans(root)) {
    try {
      if (loadState(root, id).execution?.status !== "running" || lockHolder(root, planLock(id))) continue;
      for (const r of loadState(root, id).runs.filter((x) => x.status === "running")) finishRun(root, id, r.id, { status: "stopped", summary: "Interrotto: opencode è stato chiuso" });
      updateState(root, id, interrupted);
      out.push(id);
    } catch { /* an unreadable plan is shown as such in the archive */ }
  }
  return out;
}
// The files a step had half written are still in the repo: `resume` says they are its own.
export function interrupted(s) {
  for (const [tid, t] of Object.entries(s.todos)) if (t.status === "running") Object.assign(s.todos[tid], { status: "pending", resume: true });
  s.execution = { ...s.execution, status: "interrupted", waiting: undefined, finishedAt: now() };
}

// The plan in progress a session without a record may be talking about: the one named, or the only one that has that todo open.
export function planOfReport(root, { plan, todo }) {
  if (plan) return listPlans(root).includes(String(plan)) ? String(plan) : null;
  const open = listPlans(root).filter((id) => { try {
    const p = loadPlan(root, id), s = loadState(root, id);
    return p.approval && !["idle", "done"].includes(s.execution?.status) && p.todos?.some((t) => t.id === todo) && !["done", "skipped"].includes(todoState(s, todo).status);
  } catch { return false; } });
  return open.length === 1 ? open[0] : null;
}
