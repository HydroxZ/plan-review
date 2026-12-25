// The checks of a step, run together. What only reads runs side by side, what shares a build folder goes in line, what nobody
// knows runs alone at the end. Nobody stops at the first error: the agent gets every problem in one answer. A check that is
// still going well after a failure waits a little, then it is stopped: it runs again at the next try anyway.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sh, hash, clip, jsonc } from "./util.mjs";
import { plansDir } from "./store.mjs";
import { commandProblem } from "./safety.mjs";
import { cleanErrors, errorsText } from "./errors.mjs";

const JVM = /^(?:\S*[\\/])?(mvnw|mvnd|mvn|gradlew|gradle)(?:\.cmd|\.bat)?(?=\s|$)/i, JS = /^(?:(?:npx|yarn|pnpm exec|bunx)\s+(?:--?[\w-]+\s+)*)?(?:\S*[\\/])?(tsc|eslint|vitest|jest|prettier|stylelint)(?:\.cmd)?(?=\s|$)/i;
const WRITES = { tsc: /^(?!.*\s--noEmit\b)|\s(-b|--build)\b/, eslint: /\s--fix/, vitest: /\s(-u|--update|-w|--watch)\b/, jest: /\s(-u|--updateSnapshot|--watch\w*)\b/, prettier: /\s(-w|--write)\b|^(?!.*\s(-c|--check|-l|--list-different)\b)/, stylelint: /\s--fix/ };
const VALUE = /^(-pl|--projects|-f|--file|-P|--activate-profiles|-s|--settings|-gs|-rf|--resume-from|-T|--threads|-p|--project-dir|-x|--exclude-task|--tests)$/;

// → { tool, lane: "read" | "build" | "alone", goals }
export function kindOf(command, dir) {
  let c = String(command).trim(); const script = c.match(/^(?:(?:npm|yarn|pnpm)(?: run)?)\s+([\w:.-]+)$/)?.[1];
  if (script && dir && !JS.test(c)) try { c = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).scripts?.[script]?.trim() || c; } catch { /* no package.json here */ }
  const flat = c.replace(/"[^"]*"/g, "x"); if (/[;&|<>`]|\$\(/.test(flat)) return { tool: "altro", lane: "alone", goals: [] };
  const j = flat.match(JVM), k = !j && flat.match(JS)?.[1].toLowerCase();
  if (k) return { tool: k, lane: WRITES[k].test(flat) ? "alone" : "read", goals: [] };
  if (!j) return { tool: /\bplaywright\b/.test(flat) ? "playwright" : /\bcypress\b/.test(flat) ? "cypress" : "altro", lane: "alone", goals: [] };
  const words = flat.split(/\s+/).slice(1), goals = words.filter((w, i) => !w.startsWith("-") && !VALUE.test(words[i - 1] ?? "")), of = /^g/i.test(j[1]) ? "gradle" : "maven";
  return { tool: `${of} ${goals.map((g) => g.split(":").slice(-2).join(":")).join(" ") || "?"}`.slice(0, 60), lane: goals.length && goals.every((g) => /(^|:)(checkstyle|spotless):check$/.test(g)) ? "read" : "build", goals, of, where: words.map((w, i) => (/^(-pl|--projects|-f|--file|-P|--activate-profiles|-s|--settings)$/.test(w) ? `${w} ${words[i + 1]}` : /^-P\S/.test(w) ? w : "")).filter(Boolean).sort().join(" ") };
}
// "compile" just before "test" of the same modules is time lost: the tests compile first.
const covers = (a, b) => a.of === b.of && a.where === b.where && a.goals.length === 1 && /^(compile|test-compile|:?(\S+:)?(compileJava|classes|testClasses))$/.test(a.goals[0]) && b.goals.length === 1 && /^(test|package|verify|install|:?(\S+:)?(test|check|build))$/.test(b.goals[0]);

// ---------- the same check, quicker. npx is left out when the tool is in the repo; TypeScript reads again only what changed (its memory is in .plans/cache)
const upTo = (dir, rel) => { for (let d = path.resolve(dir), i = 0; i < 5; i++, d = path.dirname(d)) { const f = path.join(d, rel); if (fs.existsSync(f)) return f; if (path.dirname(d) === d) break; } return null; };
export function tune(command, { dir, root, files = [] } = {}) {
  const m = command.match(/^(?:npx|yarn|pnpm exec)\s+(tsc|eslint|vitest|jest|prettier|stylelint)(?=\s|$)/), win = process.platform === "win32", bin = m && upTo(dir, path.join("node_modules", ".bin", m[1] + (win ? ".cmd" : "")));
  const run = bin ? path.relative(path.resolve(dir), bin) + command.slice(m[0].length) : command; if (!JS.test(command) || !/(^|[\s\\/])tsc(\.cmd)?\s/.test(command) || WRITES.tsc.test(command)) return [run];
  const at = run.match(/\s(?:-p|--project)\s+("[^"]*"|\S+)/), want = (at?.[1] ?? ".").replace(/"/g, ""), base = at ? run.replace(at[0], "") : run, list = projects(dir, want, files);
  let v = 0; try { v = parseInt(JSON.parse(fs.readFileSync(upTo(dir, path.join("node_modules", "typescript", "package.json")), "utf8")).version, 10); } catch { /* not installed here: as it is */ }
  const memory = root && v >= 4 && !/--(incremental|tsBuildInfoFile)\b/.test(command);
  return list.map((p) => `${base} -p ${/\s/.test(p) ? `"${p}"` : p}${memory ? ` --incremental --tsBuildInfoFile "${path.join(plansDir(root), "cache", `tsc-${hash(`${path.resolve(dir)}|${p}`)}.tsbuildinfo`)}"` : ""}`);
}
// A tsconfig that only points to others ("files": [], "references"), as Vite makes it, checks nothing by itself: the ones it points to are checked.
function projects(dir, want, files) {
  try {
    const at = path.resolve(dir, want), file = fs.statSync(at).isDirectory() ? path.join(at, "tsconfig.json") : at, c = jsonc(fs.readFileSync(file, "utf8")), home = path.dirname(file);
    if (!c.references?.length || !(Array.isArray(c.files) && !c.files.length) || c.include?.length) return [want];
    const refs = c.references.map((r) => path.resolve(home, r.path)).map((f) => (/\.json$/.test(f) ? f : path.join(f, "tsconfig.json"))).filter((f) => fs.existsSync(f)), near = refs.filter((f) => path.dirname(f) === home && !/\.(node|e2e|cypress)\.json$/.test(f)), far = refs.filter((f) => path.dirname(f) !== home && (!files.length || files.some((x) => path.resolve(dir, x).startsWith(path.dirname(f) + path.sep))));
    const out = [...near, ...far].slice(0, 6).map((f) => path.relative(path.resolve(dir), f)); return out.length ? out : [want];
  } catch { return [want]; }
}

// ---------- how many at the same time, for all the repos together
const ROOM = Math.min(4, Math.max(2, Math.floor((os.availableParallelism?.() ?? os.cpus().length) / 2))), queue = []; let busy = 0;
const enter = () => new Promise((go) => { if (busy < ROOM) { busy++; go(); } else queue.push(go); }), leave = () => { const next = queue.shift(); if (next) next(); else busy--; };

// The PC, not the code: the agent cannot put it right, and must not try.
const MISSING = /is not recognized as an internal or external command|non è riconosciuto come comando interno|(^|\n)[^\n]*: (command )?not found\s*($|\n)|JAVA_HOME (is not|environment variable is not)|No compiler is provided in this environment|could not determine executable to run/i;
export const missing = (code, out) => (code === 127 || MISSING.test(String(out).slice(0, 4000)) ? clip(String(out).split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 2).join(" "), 240) || "comando non trovato" : null);

/**
 * jobs: [{ label, command, timeoutMs }] or [{ label, run: async () => ({ ok, excerpt, command }) }]
 * onCheck({ label, status: running | ok | error | skip, excerpt, ms }) · onStat({ tool, ok, ms, codes }) · patience: ms left to the others after a failure
 * → { ok, passed: [label], left: [label], failed: [{ label, tool, command, exit, clean, excerpt, missing }] }
 */
export async function runChecks(jobs, { dir, root, files = [], allowed, signal, patience = 30_000, onLog = () => {}, onCheck = () => {}, onStat = () => {} } = {}) {
  const list = jobs.map((j) => ({ ...j, ...(j.run ? { tool: j.tool ?? "altro", lane: "read", goals: [] } : kindOf(j.command, dir)), done: null })), stop = new AbortController(), abort = () => stop.abort(); let timer = null;
  signal?.addEventListener?.("abort", abort, { once: true }); if (signal?.aborted) abort();
  const close = (j, state, extra = {}) => { j.done = state; Object.assign(j, extra); onCheck({ label: j.label, status: { ok: "ok", bad: "error", left: "skip" }[state], ...(state === "bad" ? { excerpt: errorsText(j.clean, { lang: "it", max: 2400 }) || j.excerpt } : {}), ...(j.ms != null ? { ms: j.ms } : {}) }); };
  const failed = () => { timer ??= patience === Infinity ? null : setTimeout(abort, Math.max(patience, 0)); timer?.unref?.(); };
  async function one(j, also = []) { // also: the ones this run answers for
    if (stop.signal.aborted) { for (const x of [...also, j]) close(x, "left"); return false; }
    for (const x of [...also, j]) onCheck({ label: x.label, status: "running" });
    await enter();
    try {
      onLog(`controllo · ${[...also, j].map((x) => x.label).join(" + ")}`);
      let r; if (j.run) { const t = Date.now(), x = await j.run(stop.signal); r = { code: x.ok ? 0 : 1, out: x.excerpt ?? "", ms: Date.now() - t, own: x }; } else { const no = commandProblem(j.command); if (no) r = { code: 126, out: no, ms: 0 }; else { r = { code: 0, out: "", ms: 0 }; for (const c of tune(j.command, { dir, root, files })) { const x = await sh(c, { cwd: dir, timeoutMs: j.timeoutMs ?? 900_000, signal: stop.signal }); r = { code: r.code || x.code, out: r.out + x.out, ms: r.ms + x.ms }; } } }
      if (r.code && stop.signal.aborted && !/\[plan-kit\] timeout/.test(r.out)) { for (const x of [...also, j]) close(x, "left"); return false; }
      if (!r.code) { for (const x of also) close(x, "ok"); close(j, "ok", { ms: r.ms }); onStat({ tool: j.tool, ok: true, ms: r.ms }); return true; }
      const late = /\[plan-kit\] timeout dopo (\d+)/.exec(r.out), gone = j.run ? null : missing(r.code, r.out), clean = j.run ? r.own.clean ?? { n: 1, groups: [], rest: r.out } : cleanErrors(r.out, { dir, mine: files, allowed }), who = also.length && /COMPILATION ERROR|Compilation failure|Execution failed for task ':?\S*[cC]ompile/.test(r.out) ? also[0] : j;
      if (late) clean.late = Number(late[1]);
      for (const x of also) if (x !== who) close(x, "ok"); close(who, "bad", { ms: r.ms, clean, exit: r.code, excerpt: errorsText(clean, { lang: "it" }), ...(gone ? { gone } : {}) }); if (who !== j) close(j, "left");
      onStat({ tool: who.tool, ok: false, ms: r.ms, codes: [...new Set((clean.groups ?? []).map((g) => g.code ?? (g.tests ? "test" : "")).filter(Boolean))].slice(0, 12) }); onLog(`✗ ${who.label} (exit ${r.code})`); failed(); return false;
    } finally { leave(); }
  }
  const reads = list.filter((j) => j.lane === "read"), builds = list.filter((j) => j.lane === "build"), alone = list.filter((j) => j.lane === "alone");
  await Promise.all([...reads.map((j) => one(j)), (async () => { let fine = true; for (let i = 0; i < builds.length; i++) { if (!fine) { close(builds[i], "left"); continue; } const next = builds[i + 1]; if (next && covers(builds[i], next)) { fine = await one(next, [builds[i]]); i++; } else fine = await one(builds[i]); } })()]);
  let fine = !list.some((j) => j.done === "bad"); for (const j of alone) { if (!fine) close(j, "left"); else fine = await one(j); }
  clearTimeout(timer); signal?.removeEventListener?.("abort", abort);
  const bad = list.filter((j) => j.done === "bad");
  return { ok: !bad.length && !signal?.aborted, passed: list.filter((j) => j.done === "ok").map((j) => j.label), left: list.filter((j) => j.done === "left").map((j) => j.label), failed: bad.map(({ label, tool, command, exit, clean, excerpt, gone }) => ({ label, tool, command, exit, clean, excerpt, ...(gone ? { missing: gone } : {}) })) };
}
