// Drift: does a change touch code that an approved decision protects? Cheap, no AI.
// Anchors come from plan.anchors plus the files of every todo already done. "Done" is known from state.json
// (this machine) or from outcome.json, which is committed: other machines and CI only have the second.
import fs from "node:fs";
import { listPlans, loadPlan, loadState, repoDir } from "./store.mjs";
import { diffNames, diffText } from "./git.mjs";
import { matchesAny } from "./util.mjs";
import { loadTeam } from "./bootstrap.mjs";
import { loadOutcome } from "./outcome.mjs";

function anchorsOf(plan, state, outcome) {
  const approved = new Map((plan.decisions ?? []).filter((d) => d.status === "approved").map((d) => [d.id, d]));
  const out = [];
  for (const a of plan.anchors ?? []) if (approved.has(a.decision)) out.push({ ...a, paths: [].concat(a.path ?? a.paths ?? []) });
  for (const t of plan.todos ?? []) {
    const past = outcome?.done?.find((d) => d.id === t.id);
    if (state.todos?.[t.id]?.status !== "done" && !past) continue;
    for (const ref of t.refs ?? []) if (approved.has(ref)) out.push({ decision: ref, repo: t.repo, paths: [...new Set([...t.allowedFiles, ...(past?.files ?? [])])], via: t.id });
  }
  return out.map((a) => ({ ...a, title: approved.get(a.decision)?.title }));
}

export async function driftReport(root, { base = "origin/main", head = "HEAD", repoOverride = {} } = {}) {
  const hits = [];
  const diffCache = new Map();
  for (const id of listPlans(root)) {
    const plan = loadPlan(root, id);
    const anchors = anchorsOf(plan, loadState(root, id), loadOutcome(root, id));
    for (const a of anchors) {
      const dir = repoOverride[a.repo] ?? (plan.repos?.[a.repo] !== undefined ? repoDir(root, plan, a.repo) : null);
      if (!dir || !fs.existsSync(dir)) continue;
      if (!diffCache.has(dir)) diffCache.set(dir, await diffNames(dir, base, head));
      const files = diffCache.get(dir).filter((f) => matchesAny(f, a.paths));
      if (!files.length) continue;
      let contentMatch = null;
      if (a.pattern) {
        const rx = new RegExp(a.pattern);
        for (const f of files) {
          const lines = (await diffText(dir, base, head, f)).split("\n").filter((l) => /^[+-][^+-]/.test(l));
          if (lines.some((l) => rx.test(l))) { contentMatch = f; break; }
        }
        if (!contentMatch) continue; // the anchor names a pattern and the diff does not touch it
      }
      hits.push({ plan: id, decision: a.decision, title: a.title, repo: a.repo, files, via: a.via, contentMatch });
    }
  }
  // One line per plan + decision.
  const merged = new Map();
  for (const h of hits) {
    const k = `${h.plan}/${h.decision}`;
    const cur = merged.get(k);
    if (cur) cur.files = [...new Set([...cur.files, ...h.files])];
    else merged.set(k, { ...h });
  }
  return [...merged.values()];
}

export function driftMarkdown(hits) {
  if (!hits.length) return "### plan-kit · decisioni\nNessuna decisione approvata toccata da questa modifica. ✓\n";
  const L = ["### plan-kit · decisioni toccate", "Questa modifica tocca codice protetto da decisioni approvate:", ""];
  for (const h of hits) {
    const files = h.files.slice(0, 4).map((f) => `\`${f}\``).join(", ") + (h.files.length > 4 ? ` +${h.files.length - 4}` : "");
    L.push(`- **${h.decision}** ${h.title ?? ""} · piano ${h.plan} · ${h.repo}: ${files}`);
  }
  L.push("", "Se la logica è cambiata di proposito, aggiorna il piano (nuova versione della decisione).",
    "Altrimenti controlla che la decisione sia ancora rispettata: `/plan-drift` in opencode fa l'analisi con l'agente solo su questi file.");
  return L.join("\n") + "\n";
}

// Active decisions across all plans, per repo: a new plan reads this before deciding anything.
export function decisionRegistry(root, { repo } = {}) {
  const out = [];
  // Decisions the team already took before plan-kit (from ADRs and docs, via the bootstrap).
  for (const d of loadTeam(root)?.decisions ?? []) {
    if (repo && d.repos?.length && !d.repos.includes(repo)) continue;
    out.push({ plan: "team", id: d.id, title: d.title, status: "approved", repos: d.repos ?? [], source: d.source });
  }
  for (const id of listPlans(root)) {
    const plan = loadPlan(root, id);
    const all = [...new Set((plan.todos ?? []).map((t) => t.repo))];
    for (const d of plan.decisions ?? []) {
      if (d.status !== "approved" && d.status !== "superseded") continue;
      const own = [...new Set((plan.todos ?? []).filter((t) => t.refs?.includes(d.id)).map((t) => t.repo))];
      const rs = own.length ? own : all;
      if (repo && !rs.includes(repo)) continue;
      out.push({ plan: id, id: d.id, title: d.title, status: d.status, supersededBy: d.supersededBy, repos: rs });
    }
  }
  return out;
}
