// What each step is about to do, in ten lines: drawn by one agent for all the steps at once, with the skill "show-me" when it
// is installed. Kept beside the plan, not in it: a new drawing never changes what the user approved. Drawn again only when a step changes.
import path from "node:path";
import { loadPlan, loadState, planDir, todoState } from "./store.mjs";
import { hash, now, readJson, writeJson } from "./util.mjs";

const LINES = 12, WIDTH = 84;
export const sketchFile = (root, id) => path.join(planDir(root, id), "sketches.json");
export const loadSketches = (root, id) => readJson(sketchFile(root, id), {});
const contractsOf = (plan, t) => (plan.contracts ?? []).filter((c) => c.producer === t.id || (c.consumers ?? []).includes(t.id));
export const sketchKey = (plan, t) => hash({ text: t.text, files: t.allowedFiles, done: (t.doneWhen ?? []).map((d) => d.label ?? d.run), contracts: contractsOf(plan, t).map((c) => c.body) });

// Steps without a drawing of what they are now. tried: asked once and nothing came, so it is not asked again by itself.
export function staleSketches(root, id, { again = false } = {}) {
  const plan = loadPlan(root, id), state = loadState(root, id), all = loadSketches(root, id);
  return (plan.todos ?? []).filter((t) => { if (JSON.stringify(t).includes("⟨") || todoState(state, t.id).status !== "pending") return false; const k = sketchKey(plan, t); return again || (all[t.id]?.key !== k && all[t.id]?.tried !== k); });
}
export function markTried(root, id, list) {
  const plan = loadPlan(root, id), all = loadSketches(root, id);
  for (const t of list) { const k = sketchKey(plan, t); if (all[t.id]?.key !== k) all[t.id] = { ...all[t.id], tried: k }; }
  writeJson(sketchFile(root, id), all);
}
// A drawing is a few lines of plain text: → { draw, wrong }
export function cleanDraw(text) {
  const draw = String(text ?? "").replace(/^\s*```.*\n?|\n?```\s*$/g, "").replace(/\t/g, "  ").replace(/\r/g, "").replace(/^\n+|\s+$/g, ""), rows = draw.split("\n");
  const wrong = /^(graph|flowchart|sequenceDiagram|stateDiagram|classDiagram)\b|^\s*<(!doctype|html|body|svg|table|div)\b/i.test(draw) ? "plain text only, no Mermaid and no HTML" : rows.length > LINES || rows.some((r) => r.length > WIDTH) ? `at most ${LINES} lines of ${WIDTH} characters` : null;
  return { draw, wrong };
}
// items: [{ todo, say, draw }] → { saved, errors }
export function saveSketches(root, id, items) {
  const plan = loadPlan(root, id), all = loadSketches(root, id), errors = [], saved = [];
  for (const x of items ?? []) {
    const t = (plan.todos ?? []).find((y) => y.id === x.todo); if (!t) { errors.push(`${x.todo}: no such todo`); continue; }
    const { draw, wrong } = cleanDraw(x.draw), say = String(x.say ?? "").trim();
    if (!say || !draw) errors.push(`${t.id}: say and draw are both needed`);
    else if (wrong) errors.push(`${t.id}: ${wrong}`);
    else { all[t.id] = { key: sketchKey(plan, t), say: say.length > 160 ? `${say.slice(0, 159)}…` : say, draw, at: now() }; saved.push(t.id); }
  }
  writeJson(sketchFile(root, id), all); return { saved, errors };
}
export function sketchPrompt(root, id, list) {
  const plan = loadPlan(root, id);
  return [`Plan ${id}: ${plan.title}`, plan.why ? `Why: ${plan.why}` : "", ...(plan.constraints ?? []).map((v) => `Always: ${v.text}`), "",
    ...list.flatMap((t) => [`## ${t.id} · ${t.repo} (${plan.repos?.[t.repo] ?? t.repo}/)`, t.text, `files: ${(t.allowedFiles ?? []).slice(0, 8).join(", ")}`, `done when: ${(t.doneWhen ?? []).map((d) => d.label ?? d.run).join(" · ")}`, ...contractsOf(plan, t).map((c) => `contract ${c.title ?? c.id}:\n${c.body}`), ""]),
    `Draw ${list.map((t) => t.id).join(", ")} with ONE call of plan_show (plan: "${id}"), then stop.`].filter((x) => x !== null).join("\n");
}
// For the page: only what still says the truth about its step
export function sketchView(root, plan) {
  const all = loadSketches(root, plan.id);
  return Object.fromEntries((plan.todos ?? []).filter((t) => all[t.id]?.draw).map((t) => [t.id, { say: all[t.id].say, draw: all[t.id].draw, old: all[t.id].key !== sketchKey(plan, t) || undefined }]));
}
