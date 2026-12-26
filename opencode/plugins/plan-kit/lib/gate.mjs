// The gate: deterministic checks after each todo. No AI, no trust.
//   1. only allowed files changed   2. every "doneWhen" command and the approved Semgrep rules pass, all together (runner.mjs)
//
// doneWhen commands may use placeholders, filled with the files the todo changed, so the checks stay
// small and fast. A command whose placeholder is empty is skipped (nothing of that kind changed).
//   {files} {javaFiles} {tsFiles} {modules} {javaTests}
import fs from "node:fs";
import path from "node:path";
import { changedFiles, modulesOf } from "./git.mjs";
import { clip, matchesAny } from "./util.mjs";
import { approvedRules, runSemgrep, semgrepReady } from "./rules.mjs";
import { runChecks } from "./runner.mjs";
import { easierInStep, easierJob } from "./easier.mjs";
import { isTest } from "./codeindex.mjs";

const q = (list) => list.map((f) => `"${f}"`).join(" ");

export function placeholders(dir, files) {
  const java = files.filter((f) => f.endsWith(".java") && fs.existsSync(path.join(dir, f)));
  const ts = files.filter((f) => /\.(tsx?|jsx?|mjs)$/.test(f) && fs.existsSync(path.join(dir, f)));
  const tests = new Set();
  for (const f of java) {
    const name = path.basename(f, ".java");
    if (/(Test|IT|Tests)$/.test(name)) tests.add(name);
    else tests.add(`${name}*Test`);
  }
  return {
    files: q(files.filter((f) => fs.existsSync(path.join(dir, f)))),
    javaFiles: q(java),
    tsFiles: q(ts),
    modules: modulesOf(java, (p) => fs.existsSync(path.join(dir, p))).filter((m) => m !== ".").join(","),
    javaTests: [...tests].join(","),
  };
}

export function fillCommand(run, values) {
  let skipped = null;
  const out = run.replace(/\{(files|javaFiles|tsFiles|modules|javaTests)\}/g, (_, k) => {
    if (!values[k]) skipped = k;
    return values[k] ?? "";
  });
  return { command: out, skipped };
}

// Why it did not pass, from one or more checks: excerpt for the page, list for the agent (retryPrompt).
function failure(kind, res) {
  const f = res.failed[0], tool = res.failed.find((x) => x.missing);
  return { kind: tool ? "tool" : kind, label: res.failed.map((x) => x.label).join(", "), command: f.command, exit: f.exit, list: res.failed, passed: res.passed, left: res.left,
    excerpt: tool ? `Sul PC non parte «${tool.label}»: ${tool.missing}` : clip(res.failed.length === 1 ? f.excerpt : res.failed.map((x) => `${x.label}\n${x.excerpt}`).join("\n\n"), 5000) };
}

// mine(files): of the files changed in the repo, those that belong to this todo (the user may be working there too).
// extra: files the checks themselves wrote (reports, generated code): never part of the commit, unless the todo may write them.
// tests: { free, hard, base } see easier.mjs; free: the user said the tests may change · red: the check of the test that showed the bug (proof.mjs)
export async function runGate({ plan, todo, dir, root, tests = {}, red, mode = "commit", mine = (l) => l, onLog = () => {}, onCheck = () => {}, onStat, signal, patience, allowEmpty = false }) {
  const start = await changedFiles(dir, { mode });
  const files = mine(start);
  const outside = files.filter((f) => !matchesAny(f, todo.allowedFiles));
  if (outside.length) {
    onLog(`gate ✗ file fuori perimetro: ${outside.join(", ")}`);
    onCheck({ label: "Solo i file previsti", status: "error", excerpt: `Non previsti: ${outside.join(", ")}` });
    return { ok: false, files, failure: { kind: "allowlist", files: outside, excerpt: `Consentiti per ${todo.id}: ${todo.allowedFiles.join(", ")}` } };
  }
  // "Done" with nothing changed proves nothing. Exceptions: a todo that only verifies, or one done before
  // that a plan change put back in the queue and that may already be right.
  if (!files.length && !todo.verifyOnly && !allowEmpty) {
    onLog("gate ✗ nessun file modificato");
    onCheck({ label: "Qualcosa è cambiato", status: "error", excerpt: "Nessun file modificato" });
    return { ok: false, files, failure: { kind: "empty", excerpt: `${todo.id} is reported done but no file changed. Make the change. If the code already does this, report status "blocked" and say where.` } };
  }
  onLog(`gate · ${files.length} file modificati, tutti nel perimetro`);
  onCheck({ label: "Solo i file previsti", status: "ok" });
  const values = placeholders(dir, files), jobs = [];
  for (const step of todo.doneWhen ?? []) {
    const { command, skipped } = fillCommand(step.run, values), label = step.label ?? step.run;
    if (skipped) onLog(`gate · ${label}: saltato, nessun file per {${skipped}}`); else jobs.push({ label, command, timeoutMs: (step.timeoutSec ?? 900) * 1000 });
  }
  if (red && files.length) { const { command, skipped } = fillCommand(red.run, values); if (!skipped && !jobs.some((j) => j.command === command)) jobs.push({ label: red.label ?? "Il test del bug", command, timeoutMs: 900_000 }); }
  let easy = []; const watch = !tests.free && files.length > 0 && (tests.hard || files.some(isTest)); if (watch) jobs.push(easierJob(dir, files, mode, { ...tests, onFound: (l) => { easy = l; } }));
  const rules = approvedRules(plan, "semgrep", todo.repo);
  if (rules.length && files.length) {
    if (!(await semgrepReady())) onLog("gate · regole Semgrep saltate: semgrep non installato");
    else jobs.push({ label: "regole di dominio", tool: "semgrep", command: "semgrep (regole approvate)", run: (stop) => runSemgrep(rules, dir, files.filter((f) => fs.existsSync(path.join(dir, f))), { signal: stop }) });
  }
  const res = await runChecks(jobs, { dir, root, files, allowed: todo.allowedFiles, signal, patience, onLog: (l) => onLog(`gate · ${l}`), onCheck, onStat });
  if (!res.ok) { onLog(`gate ✗ ${res.failed.map((x) => x.label).join(", ") || "interrotto"}`); return { ok: false, files, failure: res.failed.length ? failure(res.failed.every((x) => x.tool === "semgrep") ? "rules" : res.failed.every((x) => x.tool === "tests") ? "tests" : "command", res) : { kind: "error", excerpt: "Controlli interrotti" } }; }
  if (files.length && !watch) easy = await easierInStep(dir, files, mode).catch(() => []); // nothing to stop for: a silenced warning is only told
  onLog("gate ✓");
  const made = (await changedFiles(dir, { mode })).filter((f) => !start.includes(f));
  const wanted = made.filter((f) => matchesAny(f, todo.allowedFiles));
  return { ok: true, files: [...files, ...wanted], extra: made.filter((f) => !wanted.includes(f)), ran: res.passed, quiet: easy.filter((x) => x.how === "mute"), empty: files.length === 0 };
}

// Heavier checks once per repo at the end (full build, all tests): plan.finalChecks[repo].
export async function runFinalChecks({ plan, repo, dir, root, onLog = () => {}, onCheck = () => {}, onStat, signal }) {
  const jobs = (plan.finalChecks?.[repo] ?? []).map((s) => ({ label: s.label ?? s.run, command: s.run, timeoutMs: (s.timeoutSec ?? 1800) * 1000 }));
  const res = await runChecks(jobs, { dir, root, signal, patience: Infinity, onLog: (l) => onLog(`controllo finale · ${l}`), onCheck, onStat });
  return res.failed.length ? { ok: false, failure: failure("final", res) } : { ok: true };
}
