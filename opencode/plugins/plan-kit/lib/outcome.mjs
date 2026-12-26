// What a finished run leaves behind: criteria with their proof, measures, a file to commit
// (outcome.json, read by the drift check on other machines and in CI) and the closing texts.
import fs from "node:fs";
import path from "node:path";
import { bus, loadPlan, loadState, updateState, planDir, repoDir } from "./store.mjs";
import { dataView } from "./dml.mjs";
import { readJson, writeJson, now, clip } from "./util.mjs";
import { changedFiles } from "./git.mjs";
import { runTest } from "./checks.mjs";
import { loadStack } from "./stack.mjs";
import { usageView } from "./usage.mjs";

const runnable = (t) => t.run && !String(t.run).includes("⟨");

// ---------------- acceptance criteria
// ok: every test that covers it is green · fail: one is red · manual: nothing automatic proves it yet
export function acceptanceStatus(plan, state) {
  return (plan.acceptance ?? []).map((a) => {
    const tests = (plan.tests ?? []).filter((t) => t.covers?.includes(a.id));
    const auto = tests.filter(runnable);
    const st = auto.map((t) => state.tests?.[t.id]?.status);
    const byHand = state.manual?.[a.id];
    const status = st.includes("fail") ? "fail"
      : byHand ? "ok"
        : auto.length && auto.length === tests.length && st.every((x) => x === "ok") ? "ok" : "manual";
    return { id: a.id, text: a.text, status, byHand: byHand?.at ?? null, tests: tests.map((t) => t.id), shots: auto.flatMap((t) => state.tests?.[t.id]?.shots ?? []) };
  });
}

export function setManual(root, id, criterion, ok) {
  return updateState(root, id, (s) => {
    s.manual ??= {};
    if (ok) s.manual[criterion] = { at: now() }; else delete s.manual[criterion];
  });
}

// Pictures Playwright or Cypress wrote during the test, copied next to the plan.
function listShots(dir) {
  const found = new Map();
  const walk = (d, depth = 0) => {
    if (depth > 6 || found.size > 500 || !fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f, depth + 1);
      else if (/\.(png|jpe?g)$/i.test(e.name)) { const st = fs.statSync(f); if (st.size < 4_000_000) found.set(f, st.mtimeMs); }
    }
  };
  for (const d of ["test-results", "cypress/screenshots", "e2e/test-results"]) walk(path.join(dir, d));
  return found;
}
function collectShots(root, id, testId, dir, before) {
  const found = [...listShots(dir)].filter(([f, m]) => before.get(f) !== m).map(([f]) => f);
  const out = path.join(planDir(root, id), "shots");
  return found.slice(0, 4).map((f, i) => {
    fs.mkdirSync(out, { recursive: true });
    const name = `${String(testId).replace(/[^\w-]/g, "_")}-${i + 1}${path.extname(f).toLowerCase()}`;
    fs.copyFileSync(f, path.join(out, name));
    return name;
  });
}

// The plan's own tests, once, after everything is written. One at a time: e2e tests share ports.
export async function verifyAcceptance(root, id, { signal, onLog = () => {}, onCheck = () => {} } = {}) {
  const plan = loadPlan(root, id);
  for (const t of (plan.tests ?? []).filter(runnable)) {
    if (signal?.aborted) break;
    const dir = repoDir(root, plan, t.repo ?? Object.keys(plan.repos)[0]);
    const before = new Set(await changedFiles(dir));
    onLog(`criteri · ${t.id} ${clip(t.text, 70)}`);
    onCheck({ label: t.text, status: "running" });
    const had = listShots(dir);
    const r = await runTest(root, plan, t.id);
    const shots = collectShots(root, id, t.id, dir, had);
    if (shots.length) updateState(root, id, (s) => { s.tests[t.id].shots = shots; });
    onLog(`criteri · ${t.id} ${r.status === "ok" ? "✓" : "✗"}${shots.length ? ` · ${shots.length} immagini` : ""}`);
    onCheck({ label: t.text, status: r.status === "ok" ? "ok" : "error", ...(r.status === "ok" ? {} : { excerpt: r.excerpt }) });
    const left = (await changedFiles(dir)).filter((f) => !before.has(f));
    if (left.length) onLog(`attenzione: ${t.id} ha lasciato file nel repo (${left.slice(0, 3).join(", ")}): mettili nel .gitignore`);
  }
  return acceptanceStatus(plan, loadState(root, id));
}

// ---------------- measures
export function metricsOf(plan, state) {
  const rows = (plan.todos ?? []).map((t) => {
    const s = state.todos?.[t.id] ?? {};
    const ms = s.startedAt && s.finishedAt ? Math.max(0, Date.parse(s.finishedAt) - Date.parse(s.startedAt)) : null;
    return { id: t.id, repo: t.repo, status: s.status ?? "pending", ms, fails: s.fails ?? 0, tokens: s.usage ? s.usage.input + s.usage.output + s.usage.cache : null, cost: s.usage?.cost ?? null };
  });
  const sum = (k) => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
  return { rows, total: { ms: sum("ms"), fails: sum("fails"), tokens: rows.some((r) => r.tokens != null) ? sum("tokens") : null, cost: rows.some((r) => r.cost) ? sum("cost") : null } };
}

// ---------------- outcome.json: to commit
export const outcomeFile = (root, id) => path.join(planDir(root, id), "outcome.json");
export const loadOutcome = (root, id) => readJson(outcomeFile(root, id), null);
export function writeOutcome(root, id) {
  const plan = loadPlan(root, id), state = loadState(root, id);
  const past = loadOutcome(root, id) ?? {};
  const out = {
    plan: plan.id, title: plan.title, version: plan.version, status: state.execution?.status, updatedAt: now(),
    approval: plan.approval ? { version: plan.approval.version, at: plan.approval.at, by: plan.approval.by } : null,
    repos: Object.fromEntries(Object.entries(state.execution?.repos ?? {}).map(([r, i]) => [r, { branch: i.branch, level: i.level }])),
    done: (plan.todos ?? []).filter((t) => ["done", "stale"].includes(state.todos?.[t.id]?.status))
      .map((t) => ({ id: t.id, repo: t.repo, refs: t.refs ?? [], allowedFiles: t.allowedFiles, files: state.todos[t.id].files ?? [], commit: state.todos[t.id].commit })),
    acceptance: acceptanceStatus(plan, state).map(({ id: a, status }) => ({ id: a, status })),
    metrics: metricsOf(plan, state).total, usage: usageView(root, plan, state) ?? undefined,
    finishedAt: state.execution?.finishedAt ?? past.finishedAt,
    ...Object.fromEntries(["closedAt", "prs", "review"].filter((k) => past[k]).map((k) => [k, past[k]])),
  };
  writeJson(outcomeFile(root, id), out);
  return out;
}
// closedAt, prs, review: what happens after the execution. Kept in the file to commit, so every PC sees it.
export function patchOutcome(root, id, patch) {
  const out = { ...(loadOutcome(root, id) ?? writeOutcome(root, id)), ...patch };
  writeJson(outcomeFile(root, id), out);
  bus.emit("change", { id, kind: "outcome" });
  return out;
}

// ---------------- closing texts: written here, sent only when the user presses the button (publish.mjs)
const MARK = { ok: "✓", fail: "✗", manual: "○" };
export const workItemOf = (plan) => String(plan.workItem ?? String(plan.id).match(/^(\d+)(-\d+)?$/)?.[1] ?? "") || null;
// "Backend" and "Frontend" when there is one of each, else the repo's own name.
export function repoNames(root, plan) {
  const stack = loadStack(root), names = Object.keys(plan.repos ?? {}), p = plan.template?.params ?? {};
  const role = (r) => ({ be: "Backend", fe: "Frontend" })[stack.repos?.[r]?.role ?? (r === p.beRepo ? "be" : r === p.feRepo ? "fe" : "")];
  return Object.fromEntries(names.map((r) => [r, role(r) && names.filter((x) => role(x) === role(r)).length === 1 ? role(r) : r]));
}
// prs: { repo: { id, url } }, known only after the PRs exist: the comment then links them.
export function closingTexts(root, id, { prs: made = {} } = {}) {
  const plan = loadPlan(root, id), state = loadState(root, id), names = repoNames(root, plan);
  const acc = acceptanceStatus(plan, state), ticket = workItemOf(plan);
  const decisions = (plan.decisions ?? []).filter((d) => d.status === "approved");
  const open = (plan.assumptions ?? []).filter((a) => a.kind === "check" && !a.checked);
  // A choice still written as a question reads with the answer the user gave.
  const answerOf = (d) => { const q = /\?\s*$/.test(d.title) && (plan.questions ?? []).find((x) => x.decision === d.id && x.answer !== undefined), o = q && q.options?.[q.answer]; return o ? `${o.label}${o.effect ? `: ${o.effect}` : ""}` : ""; };
  const accLines = acc.map((a) => `- ${MARK[a.status]} ${a.text}${a.status === "manual" ? " (da provare)" : a.status === "fail" ? " (test rosso)" : a.byHand ? " (provato a mano)" : " (test)"}`);
  const prs = {};
  for (const repo of Object.keys(plan.repos ?? {})) {
    const todos = (plan.todos ?? []).filter((t) => t.repo === repo && ["done", "stale"].includes(state.todos?.[t.id]?.status));
    if (!todos.length) continue;
    const refs = new Set(todos.flatMap((t) => t.refs ?? [])), info = state.execution?.repos?.[repo] ?? {};
    const words = (x) => String(x).replace(/ ?\((?:[A-Z]{1,3}\d+(?:, )?)+\)/g, ""); // plan ids mean nothing in a PR
    const part = (title, lines) => (lines.length ? [`## ${title}\n${lines.join("\n")}`] : []);
    const cs = (plan.contracts ?? []).filter((c) => refs.has(c.id) || todos.some((t) => c.producer === t.id || c.consumers?.includes(t.id)));
    const parts = [
      ...(ticket ? [`Ticket #${ticket}`] : []), ...(plan.why ? [plan.why] : []),
      ...part("Cosa cambia", todos.map((t) => `- ${t.text}`)),
      ...part("Perché così", decisions.filter((d) => refs.has(d.id)).map((d) => `- **${d.title}**${answerOf(d) ? ` ${answerOf(d)}` : d.why ? `: ${words(d.why)}` : ""}`)),
      ...part("Come è stato provato", [...accLines, ...[...new Set(todos.flatMap((t) => state.todos[t.id].proof ?? []))].map((x) => `- ${x}`)]),
      ...part("Regole cambiate", todos.flatMap((t) => state.todos[t.id].rulesMoved ?? []).map((d) => (d.how === "gone" ? `- Non vale più${d.less ? " in un punto" : ""}: ${d.text}` : `- ${d.text}: prima ${d.was}, ora ${d.now}`))),
      ...part("Lavori di prima toccati", todos.flatMap((t) => state.todos[t.id].worksMoved ?? []).map((x) => `- ${x.title} (piano ${x.plan}): ${x.n === 1 ? "tolta una riga" : `tolte ${x.n} righe`} in \`${x.file.split("/").pop()}\``)),
      ...part("Da guardare in review", open.map((a) => `- [ ] ${a.text}`)),
      ...part("Accordi", cs.map((c) => `**${c.title ?? c.id}**\n\`\`\`\n${c.body}\n\`\`\``)),
    ];
    // Azure accepts 4000 characters: the last parts go first.
    let cut = false;
    while (parts.join("\n\n").length > 3900 && parts.length > 1) { parts.pop(); cut = true; }
    prs[repo] = { name: names[repo], title: `${plan.title}${Object.keys(plan.repos).length > 1 ? ` · ${names[repo]}` : ""}`.slice(0, 390), branch: info.branch ?? null, steps: todos.length, cut, text: parts.join("\n\n").slice(0, 3950) + "\n" };
  }
  const where = Object.entries(prs).map(([r, p]) => `- ${p.name}: ${made[r]?.url ? `[PR ${made[r].id}](${made[r].url})` : p.branch ? `branch ${p.branch}` : r}`);
  const block = (title, lines) => (lines.length ? [`**${title}**\n${lines.join("\n")}`] : []);
  const workItem = [`**${plan.title}: ${acc.every((a) => a.status === "ok") ? "fatto" : "da completare"}**`, ...block("Cosa funziona", accLines), ...block("Script sui dati", dataView(root, plan, state).map((b) => `- ${b.title}: ${b.counts ? `${b.counts.found} righe da correggere` : "righe ancora da contare"} in ${b.table}. I valori di prima restano in ${b.sql?.copia ?? "una tabella a parte"}`)), ...block("Cosa abbiamo deciso", decisions.filter((d) => d.approvedBy !== "template").map((d) => `- ${d.title}${answerOf(d) ? ` ${answerOf(d)}` : ""}`)), ...block("Dove", where)].join("\n\n") + "\n";
  return { ticket, prs, workItem };
}
export function writeClosing(root, id) {
  const c = closingTexts(root, id);
  const dir = path.join(planDir(root, id), "closing");
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  const put = (name, text) => { const f = path.join(dir, name); fs.writeFileSync(f, text); files.push(f); };
  for (const [repo, p] of Object.entries(c.prs)) put(`pr-${repo.replace(/[^\w.-]/g, "_")}.md`, `# ${p.title}\n\n${p.text}`);
  put("work-item.md", c.workItem);
  return { ...c, files };
}
