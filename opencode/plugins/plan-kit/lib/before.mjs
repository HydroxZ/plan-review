// What the other plans changed in the same files, so a new one knows it and does not break it. Read from the plans on this
// PC and from outcome.json, which is committed; the lines are recognised with git blame. No AI.
import fs from "node:fs";
import path from "node:path";
import { git } from "./git.mjs";
import { loadOutcome, outcomeFile, workItemOf } from "./outcome.mjs";
import { listPlans, loadPlan, loadState, planFile, repoDir, stateFile } from "./store.mjs";
import { clip, matchesAny } from "./util.mjs";

const SEEN = new Map(), stamp = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
// One plan in short, read again only when it changes
function workOf(root, id) {
  const key = path.join(path.resolve(root), id), at = [planFile(root, id), stateFile(root, id), outcomeFile(root, id)].map(stamp).join(), had = SEEN.get(key); if (had?.at === at) return had.work;
  let work = null;
  try {
    const plan = loadPlan(root, id), state = loadState(root, id), o = loadOutcome(root, id), past = new Map((o?.done ?? []).map((d) => [d.id, d]));
    const steps = (plan.todos ?? []).flatMap((t) => { const s = state.todos?.[t.id], d = past.get(t.id), live = ["done", "stale"].includes(s?.status); return live || (d && !s) ? [{ id: t.id, repo: t.repo, dir: repoDir(root, plan, t.repo), text: t.text, files: (live ? s.files : d.files) ?? d?.files ?? [], commit: s?.commit ?? d?.commit, refs: t.refs ?? [] }] : []; });
    if (steps.length) work = { plan: String(id), title: plan.title, ticket: workItemOf(plan), at: o?.closedAt ?? state.execution?.finishedAt ?? o?.finishedAt ?? null, open: !o?.closedAt, prs: Object.fromEntries(Object.entries(o?.prs ?? {}).map(([r, x]) => [r, x.id])), steps, decisions: new Map((plan.decisions ?? []).filter((d) => d.status === "approved" && d.approvedBy !== "template").map((d) => [d.id, d.title])) };
  } catch { /* a plan that cannot be read says nothing */ }
  SEEN.set(key, { at, work }); return work;
}
export const worksIn = (root, id, dir) => listPlans(root).filter((x) => String(x) !== String(id)).map((x) => workOf(root, x)).filter(Boolean).map((w) => ({ ...w, steps: w.steps.filter((s) => !dir || s.dir === path.resolve(dir)) })).filter((w) => w.steps.length);

// The earlier works on the files this plan will touch, those not closed yet first
export function beforeOf(root, plan, { repo, limit = 6 } = {}) {
  const out = new Map();
  for (const r of new Set((plan.todos ?? []).map((t) => t.repo))) {
    if (repo && r !== repo) continue; let dir; try { dir = repoDir(root, plan, r); } catch { continue; }
    const mine = plan.todos.filter((t) => t.repo === r), may = mine.flatMap((t) => t.allowedFiles ?? []);
    for (const w of worksIn(root, plan.id, dir)) {
      const hit = w.steps.map((s) => ({ ...s, files: s.files.filter((f) => matchesAny(f, may)) })).filter((s) => s.files.length); if (!hit.length) continue;
      const files = [...new Set(hit.flatMap((s) => s.files))], had = out.get(w.plan), said = [...new Set(hit.flatMap((s) => s.refs))].map((d) => w.decisions.get(d)).filter(Boolean);
      const x = had ?? { plan: w.plan, title: w.title, at: w.at, open: w.open, files: [], steps: [], decisions: [], todos: [] }; out.set(w.plan, x);
      x.files.push(...files.map((f) => ({ repo: r, path: f }))); x.steps.push(...hit.map((s) => s.text)); x.decisions = [...new Set([...x.decisions, ...said])]; x.todos.push(...mine.filter((t) => files.some((f) => matchesAny(f, t.allowedFiles ?? []))).map((t) => t.id));
    }
  }
  return [...out.values()].sort((a, b) => b.open - a.open || Date.parse(b.at ?? 0) - Date.parse(a.at ?? 0)).slice(0, limit);
}
export const beforeText = (list) => list.map((w) => `- plan ${w.plan} «${clip(w.title, 100)}»${w.open ? " (not closed yet)" : ""}: ${clip(w.steps.join("; "), 220)}. Files: ${w.files.slice(0, 5).map((f) => f.path.split("/").pop()).join(", ")}${w.files.length > 5 ? ` and ${w.files.length - 5} more` : ""}${w.decisions.length ? `. Decided: ${clip(w.decisions.join("; "), 240)}` : ""}`);

// ---------- lines an earlier plan wrote and this step takes away
const WORD = /[\p{L}\p{N}_$]{2,}/gu, words = (l) => l.match(WORD) ?? [], DULL = /^\s*(import\b|package\b|export \* |\/\/|\/?\*|#|--)/;
// A line that only grows (one more argument, one more condition) or moves is still there: its words are all in the new ones.
function goneLines(text) {
  const out = []; let file = null, hunk = null; const files = new Map();
  for (const l of text.split("\n")) {
    if (l.startsWith("diff --git ")) { file = null; hunk = null; } else if (!hunk && l.startsWith("--- a/")) { file = l.slice(6).replace(/\t$/, ""); files.set(file, []); }
    else if (l.startsWith("@@ ")) { hunk = { n: Number(l.match(/^@@ -(\d+)/)?.[1]), del: [], add: [] }; if (file) files.get(file).push(hunk); }
    else if (hunk && l[0] === "-") { hunk.del.push([hunk.n + hunk.del.length, l.slice(1).replace(/\r$/, "")]); } else if (hunk && l[0] === "+") hunk.add.push(l.slice(1));
  }
  const news = [...files.values()].flat().flatMap((h) => h.add).map((l) => new Set(words(l)));
  for (const [f, hunks] of files) for (const h of hunks) { const near = new Set(h.add.flatMap(words)); for (const [n, l] of h.del) { const w = words(l); if (w.length < 2 || DULL.test(l) || w.every((x) => near.has(x)) || news.some((s) => w.every((x) => s.has(x)))) continue; out.push({ file: f, n, text: l.trim() }); } }
  return out;
}
// → [{ plan, title, repo, file, n, lines, step, decision }]
export async function takenAway(dir, files, works, { mode = "commit" } = {}) {
  if (mode === "stage" || !works.length || !files.length) return []; // without commits nobody knows whose line it was
  const r = await git(dir, ["-c", "core.quotepath=off", "diff", "HEAD", "-U0", "-w", "--no-renames", "--no-ext-diff", "--no-textconv", "--", ...files.slice(0, 60).map((f) => `:(literal)${f}`)], { timeoutMs: 30_000 }); if (r.code !== 0) return [];
  const gone = goneLines(r.out).slice(0, 400), by = new Map(); for (const g of gone) by.set(g.file, [...(by.get(g.file) ?? []), g]);
  const whose = (sha, subject, file) => { for (const w of works) { const s = w.steps.find((x) => x.commit && sha.startsWith(x.commit)) ?? w.steps.find((x) => subject.startsWith(`[plan ${w.plan}] ${x.id}: `)); if (s) return [w, s]; if (subject.startsWith(`[plan ${w.plan}] `) || (/^\d{3,}$/.test(w.ticket ?? "") && new RegExp(`(^|\\D)${w.ticket}(\\D|$)`).test(subject)) || Object.values(w.prs).some((n) => new RegExp(`\\bPR ${n}\\b`).test(subject))) return [w, w.steps.find((x) => x.files.includes(file))]; } return null; };
  const out = new Map();
  for (const [file, list] of [...by].slice(0, 30)) {
    const b = await git(dir, ["blame", "--porcelain", ...list.flatMap((g) => ["-L", `${g.n},${g.n}`]), "HEAD", "--", file], { timeoutMs: 20_000 }); if (b.code !== 0) continue;
    const subject = new Map(), at = new Map(); let sha = null; for (const l of b.out.split("\n")) { const m = l.match(/^([0-9a-f]{40,64}) \d+ (\d+)/); if (m) { sha = m[1]; at.set(Number(m[2]), sha); } else if (l.startsWith("summary ")) subject.set(sha, l.slice(8)); }
    for (const g of list) { const s = at.get(g.n), who = s && whose(s, subject.get(s) ?? "", file); if (!who) continue; const [w, step] = who, k = `${w.plan}|${file}`, x = out.get(k) ?? { plan: w.plan, title: w.title, file, n: 0, lines: [], step: step?.text, decision: (step?.refs ?? []).map((d) => w.decisions.get(d)).find(Boolean) }; x.n++; if (x.lines.length < 4) x.lines.push(clip(g.text, 160)); out.set(k, x); }
  }
  return [...out.values()].slice(0, 8);
}
export const takenLines = (list) => list.map((x) => `${x.file}: ${x.n === 1 ? "a line" : `${x.n} lines`} written for plan ${x.plan} «${clip(x.title, 80)}»${x.decision ? ` (decided: ${clip(x.decision, 140)})` : ""}: ${x.lines.map((l) => `\`${l}\``).join(" ")}`);
