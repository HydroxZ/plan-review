// Runs the blast radius aside: one at a time per folder, with a time limit that is always kept. Nobody ever waits for it.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bus, loadPlan, loadState } from "./store.mjs";
import { blastPlan, blastKey, loadBlast } from "./blast.mjs";
import { which } from "./util.mjs";

const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), "blast-worker.mjs");
const JOBS = (globalThis[Symbol.for("plan-kit.blast")] ??= new Map()); // root → { queue, now: { id, progress, child, done } }
const jobs = (root) => { const k = path.resolve(root); if (!JOBS.has(k)) JOBS.set(k, { queue: [], now: null }); return JOBS.get(k); };
let node = null;
const nodeBin = async () => (node ??= /^node(\.exe)?$/i.test(path.basename(process.execPath)) ? process.execPath : (await which("node")) ? "node" : ""); // inside opencode execPath is opencode itself

// what: a plan id or { targets }. → the result, or throws; never later than timeoutMs + 15 s.
async function work(root, what, timeoutMs, job) {
  const bin = await nodeBin(), onProgress = (p) => { job.progress = p; if (job.id) bus.emit("blast", { id: job.id, ...p }); };
  if (!bin || !fs.existsSync(WORKER)) return typeof what === "string" ? await blastPlan(root, what, { timeoutMs, onProgress }) : what.code ? await (await import("./places.mjs")).codeAnswer(root, what, { timeoutMs, onProgress }) : what.contract ? await (await import("./contract.mjs")).contractOf(root, what.contract, { timeoutMs, onProgress }) : await (await import("./contract.mjs")).aroundScope(root, what, { timeoutMs, onProgress }); // no node on this PC: here, in small slices
  return await new Promise((resolve, reject) => {
    const child = job.child = spawn(bin, ["--max-old-space-size=2048", WORKER, root, typeof what === "string" ? what : "-", String(timeoutMs)], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", () => {}); child.stdin.end(typeof what === "string" ? "" : JSON.stringify(what));
    let buf = "", err = "", out = null, failed = null;
    const timer = setTimeout(() => { failed = "tempo scaduto"; child.kill("SIGKILL"); }, timeoutMs + 15_000);
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    child.stdout.setEncoding("utf8"); child.stdout.on("data", (d) => { buf += d; for (let i; (i = buf.indexOf("\n")) >= 0;) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { const m = JSON.parse(l); if (m.progress) onProgress(m.progress); else if (m.result) out = m.result; else if (m.error) failed = m.error; } catch { /* not ours */ } } });
    child.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => { clearTimeout(timer); if (out) resolve(typeof what === "string" ? loadBlast(root, what) : out); else reject(new Error(failed ?? (/heap/i.test(err) ? "memoria finita" : `si è fermato (${code})`))); });
  });
}
async function pump(root) {
  const j = jobs(root); if (j.now || !j.queue.length) return;
  const job = j.now = j.queue.shift();
  try {
    const res = await work(root, job.id ?? job.query, job.timeoutMs, job); job.resolve(res);
    if (job.id && res?.missing && (job.round ?? 0) < 8) j.queue.push(Object.assign({ id: job.id, timeoutMs: job.timeoutMs, round: (job.round ?? 0) + 1 }, promised())); // a huge repo, first time: the files already read stay read, go on with the rest
  } catch (err) { job.reject(err); }
  finally { j.now = null; if (job.id) bus.emit("change", { id: job.id }); pump(root); }
}
function enqueue(root, job) {
  const j = jobs(root), same = job.id && (j.queue.find((x) => x.id === job.id) ?? (j.now?.id === job.id ? j.now : null)); if (same) return same;
  Object.assign(job, promised()); j.queue.push(job); pump(root); return job;
}
function promised() { const x = {}; x.done = new Promise((resolve, reject) => Object.assign(x, { resolve, reject })); x.done.catch(() => {}); return x; }

// Is the saved result still about this plan and this code?
export async function blastState(root, id) {
  const res = loadBlast(root, id), key = await blastKey(root, loadPlan(root, id), loadState(root, id));
  return { result: res, fresh: !!res && res.key === key && !res.partial };
}
// Starts it when it is needed and returns at once. → the job, or null when nothing has to be done
export async function refreshBlast(root, id, { force = false, timeoutMs = 90_000 } = {}) {
  if (!(loadPlan(root, id).todos ?? []).length) return null;
  if (!force && (await blastState(root, id)).fresh) return null;
  return enqueue(root, { id: String(id), timeoutMs });
}
export const blastJob = (root, id) => { const j = jobs(root); return j.now?.id === String(id) ? { running: true, ...(j.now.progress ?? {}) } : j.queue.some((x) => x.id === String(id)) ? { running: true, queued: true } : null; };
// For an agent: the answer if it comes soon, else null (it goes on by itself).
export async function waitBlast(job, ms) { let t; const late = new Promise((r) => { t = setTimeout(() => r(null), ms); }); try { return await Promise.race([job.done, late]); } finally { clearTimeout(t); } }
export const askBlast = (root, query, { timeoutMs = 60_000 } = {}) => enqueue(root, { query, timeoutMs });
// Questions of places.mjs, in the same process apart: "trace" | "values" | "roles"
export async function askCode(root, code, args, { timeoutMs = 90_000, wait } = {}) { const job = enqueue(root, { query: { code, args }, timeoutMs }); return wait ? await waitBlast(job, wait) : await job.done; }
export function stopBlast(root) { const j = jobs(root); j.queue.length = 0; j.now?.child?.kill("SIGKILL"); }
