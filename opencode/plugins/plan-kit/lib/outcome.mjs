// What a finished run leaves behind: criteria with their proof, measures, a file to commit
// (outcome.json, read by the drift check on other machines and in CI) and the closing texts.
import fs from "node:fs";
import path from "node:path";
import { loadPlan, loadState, updateState, planDir, repoDir } from "./store.mjs";
import { readJson, writeJson, now, clip } from "./util.mjs";
import { changedFiles } from "./git.mjs";
import { runTest } from "./checks.mjs";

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
export async function verifyAcceptance(root, id, { signal, onLog = () => {} } = {}) {
  const plan = loadPlan(root, id);
  for (const t of (plan.tests ?? []).filter(runnable)) {
    if (signal?.aborted) break;
    const dir = repoDir(root, plan, t.repo ?? Object.keys(plan.repos)[0]);
    const before = new Set(await changedFiles(dir));
    onLog(`criteri · ${t.id} ${clip(t.text, 70)}`);
    const had = listShots(dir);
    const r = await runTest(root, plan, t.id);
    const shots = collectShots(root, id, t.id, dir, had);
    if (shots.length) updateState(root, id, (s) => { s.tests[t.id].shots = shots; });
    onLog(`criteri · ${t.id} ${r.status === "ok" ? "✓" : "✗"}${shots.length ? ` · ${shots.length} immagini` : ""}`);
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
  const out = {
    plan: plan.id, title: plan.title, version: plan.version, status: state.execution?.status, updatedAt: now(),
    approval: plan.approval ? { version: plan.approval.version, at: plan.approval.at, by: plan.approval.by } : null,
    repos: Object.fromEntries(Object.entries(state.execution?.repos ?? {}).map(([r, i]) => [r, { branch: i.branch }])),
    done: (plan.todos ?? []).filter((t) => ["done", "stale"].includes(state.todos?.[t.id]?.status))
      .map((t) => ({ id: t.id, repo: t.repo, refs: t.refs ?? [], allowedFiles: t.allowedFiles, files: state.todos[t.id].files ?? [] })),
    acceptance: acceptanceStatus(plan, state).map(({ id: a, status }) => ({ id: a, status })),
    metrics: metricsOf(plan, state).total,
  };
  writeJson(outcomeFile(root, id), out);
  return out;
}

// ---------------- closing texts: written here, posted by the user
const MARK = { ok: "✓", fail: "✗", manual: "○ da provare a mano" };
export function closingTexts(root, id) {
  const plan = loadPlan(root, id), state = loadState(root, id);
  const acc = acceptanceStatus(plan, state);
  const ticket = /^\d+$/.test(String(plan.id)) ? `AB#${plan.id}` : plan.id;
  const decisions = (plan.decisions ?? []).filter((d) => d.status === "approved");
  const open = (plan.assumptions ?? []).filter((a) => a.kind === "check" && !a.checked);
  const accLines = acc.map((a) => `- ${MARK[a.status]} ${a.id}: ${a.text}${a.byHand ? " (provato a mano)" : a.tests.length && a.status === "ok" ? ` (${a.tests.join(", ")})` : ""}`);
  const prs = {};
  for (const repo of Object.keys(plan.repos ?? {})) {
    const todos = (plan.todos ?? []).filter((t) => t.repo === repo && ["done", "stale"].includes(state.todos?.[t.id]?.status));
    if (!todos.length) continue;
    const refs = new Set(todos.flatMap((t) => t.refs ?? []));
    const L = [`# ${plan.title}`, "", ticket, "", plan.why ? `${plan.why}\n` : "", "## Cosa cambia", ...todos.map((t) => `- ${t.text}`)];
    const ds = decisions.filter((d) => refs.has(d.id));
    if (ds.length) L.push("", "## Decisioni", ...ds.map((d) => `- **${d.title}**${d.why ? `: ${d.why}` : ""}`));
    const cs = (plan.contracts ?? []).filter((c) => refs.has(c.id) || todos.some((t) => c.producer === t.id || c.consumers?.includes(t.id)));
    if (cs.length) L.push("", "## Contratti", ...cs.map((c) => `**${c.title ?? c.id}**\n\`\`\`\n${c.body}\n\`\`\``));
    L.push("", "## Criteri di accettazione", ...accLines);
    const proof = [...new Set(todos.flatMap((t) => state.todos[t.id].proof ?? []))];
    if (proof.length) L.push("", "## Controlli passati", ...proof.map((p) => `- ${p}`));
    if (open.length) L.push("", "## Da guardare in review", ...open.map((a) => `- [ ] ${a.text}`));
    prs[repo] = { branch: state.execution?.repos?.[repo]?.branch ?? null, text: L.filter((x) => x !== "").join("\n").replace(/\n(## )/g, "\n\n$1") + "\n" };
  }
  const workItem = [`**${plan.title}**`, "", ...accLines, "", ...Object.entries(prs).map(([r, p]) => `${r}: branch \`${p.branch ?? "?"}\``),
    ...(decisions.length ? ["", "Decisioni:", ...decisions.map((d) => `- ${d.title}`)] : [])].join("\n") + "\n";
  return { prs, workItem };
}
export function writeClosing(root, id) {
  const c = closingTexts(root, id);
  const dir = path.join(planDir(root, id), "closing");
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  const put = (name, text) => { const f = path.join(dir, name); fs.writeFileSync(f, text); files.push(f); };
  for (const [repo, p] of Object.entries(c.prs)) put(`pr-${repo.replace(/[^\w.-]/g, "_")}.md`, p.text);
  put("work-item.md", c.workItem);
  return { ...c, files };
}
