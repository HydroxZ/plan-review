// The gate: deterministic checks after each todo. No AI, no trust.
//   1. only allowed files changed   2. every "doneWhen" command passes   3. approved Semgrep rules pass
//
// doneWhen commands may use placeholders, filled with the files the todo changed, so the checks stay
// small and fast. A command whose placeholder is empty is skipped (nothing of that kind changed).
//   {files} {javaFiles} {tsFiles} {modules} {javaTests}
import fs from "node:fs";
import path from "node:path";
import { changedFiles, modulesOf } from "./git.mjs";
import { matchesAny, sh, tail } from "./util.mjs";
import { approvedRules, runSemgrep } from "./rules.mjs";
import { commandProblem } from "./safety.mjs";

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

// mine(files): of the files changed in the repo, those that belong to this todo (the user may be working there too).
// extra: files the checks themselves wrote (reports, generated code): never part of the commit, unless the todo may write them.
export async function runGate({ plan, todo, dir, mode = "commit", mine = (l) => l, onLog = () => {}, onCheck = () => {}, signal, allowEmpty = false }) {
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
  const values = placeholders(dir, files);
  const ran = [];
  for (const step of todo.doneWhen ?? []) {
    const { command, skipped } = fillCommand(step.run, values);
    const label = step.label ?? step.run;
    if (skipped) { onLog(`gate · ${label}: saltato, nessun file per {${skipped}}`); continue; }
    onLog(`gate · ${label}`);
    onCheck({ label, status: "running" });
    const no = commandProblem(command);
    const r = no ? { code: 126, out: no } : await sh(command, { cwd: dir, timeoutMs: (step.timeoutSec ?? 900) * 1000, signal });
    if (r.code !== 0) {
      onLog(`gate ✗ ${label} (exit ${r.code})`);
      onCheck({ label, status: "error", excerpt: tail(r.out, 20, 2000) });
      return { ok: false, files, failure: { kind: "command", command, exit: r.code, excerpt: tail(r.out) } };
    }
    onCheck({ label, status: "ok" });
    ran.push(label);
  }
  const rules = approvedRules(plan, "semgrep", todo.repo);
  if (rules.length && files.length) {
    const sg = await runSemgrep(rules, dir, files.filter((f) => fs.existsSync(path.join(dir, f))));
    if (sg.skipped) onLog(`gate · regole Semgrep saltate: ${sg.skipped}`);
    else if (!sg.ok) {
      onLog(`gate ✗ ${sg.count} violazioni delle regole di dominio`);
      onCheck({ label: "Regole di dominio", status: "error", excerpt: sg.excerpt });
      return { ok: false, files, failure: { kind: "rules", command: "semgrep (regole approvate)", excerpt: sg.excerpt } };
    }
    else { ran.push("regole di dominio"); onCheck({ label: "Regole di dominio", status: "ok" }); }
  }
  onLog("gate ✓");
  const made = (await changedFiles(dir, { mode })).filter((f) => !start.includes(f));
  const wanted = made.filter((f) => matchesAny(f, todo.allowedFiles));
  return { ok: true, files: [...files, ...wanted], extra: made.filter((f) => !wanted.includes(f)), ran, empty: files.length === 0 };
}

// Heavier checks once per repo at the end (full build, all tests): plan.finalChecks[repo].
export async function runFinalChecks({ plan, repo, dir, onLog = () => {}, onCheck = () => {}, signal }) {
  for (const step of plan.finalChecks?.[repo] ?? []) {
    const label = step.label ?? step.run;
    onLog(`controllo finale · ${label}`);
    onCheck({ label, status: "running" });
    const no = commandProblem(step.run);
    const r = no ? { code: 126, out: no } : await sh(step.run, { cwd: dir, timeoutMs: (step.timeoutSec ?? 1800) * 1000, signal });
    onCheck({ label, status: r.code === 0 ? "ok" : "error", ...(r.code === 0 ? {} : { excerpt: tail(r.out, 20, 2000) }) });
    if (r.code !== 0) return { ok: false, failure: { kind: "final", command: step.run, exit: r.code, excerpt: tail(r.out) } };
  }
  return { ok: true };
}
