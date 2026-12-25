// Deterministic checks: evidence, tests and rule trials. Cached on the repo state, so a second
// click on an unchanged repo costs nothing.
import fs from "node:fs";
import path from "node:path";
import { updateState, loadState, repoDir } from "./store.mjs";
import { git } from "./git.mjs";
import { sh, tail, hash, now, globToRegExp, which, byId } from "./util.mjs";
import { runSemgrep } from "./rules.mjs";
import { commandProblem, onlyLooks } from "./safety.mjs";
import { cleanErrors, errorsText } from "./errors.mjs";
import { missing } from "./runner.mjs";
import { isApproved } from "./approval.mjs";

async function repoKey(dir) {
  const head = (await git(dir, ["rev-parse", "HEAD"])).out;
  const dirty = (await git(dir, ["status", "--porcelain"])).out;
  return hash(head + dirty);
}

// Where to run something for a repo: the repo itself (plan-kit works in place).
export function workDirFor(root, plan, repo) {
  return repoDir(root, plan, repo);
}

function walk(dir, rx, out = [], base = dir, depth = 0) {
  if (depth > 12 || out.length > 2000) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === ".git" || e.name === "node_modules" || e.name === "target" || e.name === "build") continue;
    const full = path.join(dir, e.name);
    const rel = path.relative(base, full).split(path.sep).join("/");
    if (e.isDirectory()) walk(full, rx, out, base, depth + 1);
    else if (rx.test(rel)) out.push(rel);
  }
  return out;
}

async function checkOne(root, plan, ev) {
  const dir = workDirFor(root, plan, ev.repo ?? Object.keys(plan.repos)[0]);
  if (ev.type === "file" || ev.type === "grep") {
    const files = walk(dir, globToRegExp(ev.path));
    if (!files.length) return { status: "fail", detail: `nessun file per ${ev.path}` };
    if (ev.type === "file") return { status: "ok", detail: files.slice(0, 3).join(", ") };
    const rx = new RegExp(ev.pattern);
    for (const f of files) {
      const lines = fs.readFileSync(path.join(dir, f), "utf8").split("\n");
      const i = lines.findIndex((l) => rx.test(l));
      if (i !== -1) return { status: "ok", detail: `${f}:${i + 1}` };
    }
    return { status: "fail", detail: `"${ev.pattern}" non trovato in ${files.length} file` };
  }
  if (ev.type === "cmd") {
    const no = commandProblem(ev.run);
    if (no) return { status: "fail", detail: `Non eseguito: ${no}` };
    if (!isApproved(plan) && !onlyLooks(ev.run)) return { status: "skipped", detail: "Parte solo dopo il tuo ok al piano" };
    const r = await sh(ev.run, { cwd: dir, timeoutMs: 5 * 60_000 });
    return { status: r.code === 0 ? "ok" : "fail", detail: tail(r.out, 8, 600) };
  }
  if (ev.type === "workitem") {
    if (!(await which("az"))) return { status: "skipped", detail: "Azure CLI non installata" };
    const r = await sh(`az boards work-item show --id ${Number(ev.workItem)} -o json`, { cwd: dir, timeoutMs: 60_000 });
    if (r.code !== 0) return { status: "fail", detail: tail(r.out, 4, 400) };
    try { return { status: "ok", detail: `stato: ${JSON.parse(r.out.slice(r.out.indexOf("{"))).fields["System.State"]}` }; }
    catch { return { status: "fail", detail: "risposta di az non leggibile" }; }
  }
  return { status: "skipped", detail: "nessun controllo automatico: affermazione dell'agente" };
}

export async function checkEvidence(root, plan, { ids, force = false } = {}) {
  const list = (plan.evidence ?? []).filter((e) => !ids?.length || ids.includes(e.id));
  const keys = {};
  const prev = loadState(root, plan.id).checks;
  const results = {};
  for (const ev of list) {
    const repo = ev.repo ?? Object.keys(plan.repos)[0];
    keys[repo] ??= await repoKey(workDirFor(root, plan, repo));
    const key = hash({ ev, repo: keys[repo], ...(ev.type === "cmd" ? { ok: isApproved(plan) } : {}) });
    if (!force && prev[ev.id]?.key === key) { results[ev.id] = prev[ev.id]; continue; }
    results[ev.id] = { ...(await checkOne(root, plan, ev)), key, at: now() };
  }
  updateState(root, plan.id, (s) => { Object.assign(s.checks, results); });
  return results;
}

export async function runTest(root, plan, testId) {
  const t = byId(plan.tests, testId);
  if (!t?.run) throw new Error(`Test ${testId} senza comando "run"`);
  const no = commandProblem(t.run) ?? (isApproved(plan) ? null : "prima approva il piano: i suoi comandi partono solo dopo il tuo ok");
  if (no) throw new Error(`Test non eseguito: ${no}`);
  const dir = workDirFor(root, plan, t.repo ?? Object.keys(plan.repos)[0]);
  updateState(root, plan.id, (s) => { s.tests[testId] = { ...(s.tests[testId] ?? {}), status: "running", at: now() }; });
  const r = await sh(t.run, { cwd: dir, timeoutMs: (t.timeoutSec ?? 900) * 1000 });
  const res = { status: r.code === 0 ? "ok" : "fail", excerpt: r.code === 0 ? tail(r.out, 4) : missing(r.code, r.out) ?? errorsText(cleanErrors(r.out, { dir }), { lang: "it", max: 2400 }), ms: r.ms, at: now(), where: path.relative(root, dir) || "." };
  updateState(root, plan.id, (s) => { s.tests[testId] = res; });
  return res;
}

export async function trialRule(root, plan, ruleId) {
  const r = byId(plan.rules, ruleId);
  if (!r) throw new Error(`Regola ${ruleId} non trovata`);
  if (r.engine !== "semgrep") return { status: "agent", detail: "le regole ESLint si provano con l'agente plan-checker" };
  const dir = workDirFor(root, plan, r.repo ?? Object.keys(plan.repos)[0]);
  const res = await runSemgrep([r], dir, ["."]);
  const out = res.skipped
    ? { status: "skipped", detail: res.skipped, at: now() }
    : { status: res.count === 0 ? "ok" : "warn", count: res.count, detail: res.count === 0 ? "0 violazioni" : `${res.count} violazioni`, excerpt: res.excerpt, at: now() };
  updateState(root, plan.id, (s) => { s.rules[ruleId] = out; });
  return out;
}

