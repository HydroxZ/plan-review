// Takes back everything a plan changed, in all its repos or in none, and can put it back again. It is done with a commit that
// undoes the others: nothing is lost, what the user has in the folder is not touched, nothing goes to Azure. Only the user asks for it.
import { changedFiles, checkpoint, currentBranch, dropShelf, git, refOf, shelve, stashOf, targetBranch } from "./git.mjs";
import { lockHolder, planLock, repoLock, takeLock } from "./hub.mjs";
import { loadOutcome, patchOutcome, repoNames, writeOutcome } from "./outcome.mjs";
import { buildPacket, packetHash } from "./packet.mjs";
import { back } from "./steps.mjs";
import { loadPlan, loadState, repoDir, todoState, updateState } from "./store.mjs";
import { clip, matchesAny, now } from "./util.mjs";

const DBFILE = /changelog|liquibase|\/migrations?\/|\.sql$/i, few = (l) => `${l.slice(0, 3).join(", ")}${l.length > 3 ? ` e altri ${l.length - 3}` : ""}`;
async function planCommits(dir, id, base) { // newest first: every commit the plan made, also those that took a step back
  const ok = base && (await git(dir, ["merge-base", "--is-ancestor", base, "HEAD"])).code === 0, r = await git(dir, ["log", "--format=%H%x1f%s", ...(ok ? [`${base}..HEAD`] : ["-n", "300"])]);
  return r.code === 0 ? r.out.split("\n").filter(Boolean).map((l) => l.split("\x1f")).filter(([, s]) => s.startsWith(`[plan ${id}] `)).map(([sha]) => sha) : [];
}
const filesIn = async (dir, commits) => [...new Set((await Promise.all(commits.map(async (c) => (await git(dir, ["show", "--format=", "--name-only", "--no-renames", "-z", c])).out.split("\0")))).flat().map((x) => x.trim()).filter(Boolean))];

// What would go back, repo by repo, and what is in the way. Nothing is touched.
export async function undoPreview(root, id) {
  const plan = loadPlan(root, id), st = loadState(root, id), names = repoNames(root, plan), undone = st.execution.undone, repos = [];
  for (const [repo, info] of Object.entries(st.execution.repos ?? {})) {
    if (!info.branch) continue; const dir = repoDir(root, plan, repo), name = names[repo] ?? repo, x = { repo, name, dir, branch: info.branch, base: info.base }; let on;
    try { on = await currentBranch(dir); } catch { on = ""; }
    if (on !== info.branch) { if (undone ? undone.repos[repo] : plan.todos.some((t) => t.repo === repo && todoState(st, t.id).commit)) repos.push({ ...x, commits: [], files: [], stop: `${name} è su ${on || "un altro branch"}: torna su ${info.branch} e riprova` }); continue; }
    const half = plan.todos.filter((t) => t.repo === repo && todoState(st, t.id).resume).flatMap((t) => t.allowedFiles), dirty = await changedFiles(dir);
    x.half = half.length ? dirty.filter((f) => matchesAny(f, half) && !info.foreign?.includes(f)) : []; // half written when opencode closed: the agent's
    x.commits = undone ? (undone.repos[repo] ? [undone.repos[repo].commit] : []) : await planCommits(dir, id, info.base); x.files = await filesIn(dir, x.commits); if (!x.commits.length && !x.half.length) continue;
    const mine = dirty.filter((f) => x.files.includes(f) && !x.half.includes(f)); if (mine.length) x.stop = `In ${name} hai modifiche non salvate in ${few(mine)}: fanne prima un commit, così non si perdono`;
    const there = (await git(dir, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${info.branch}`])).out; x.pushed = !!there && x.commits.length > 0 && (await git(dir, ["merge-base", "--is-ancestor", x.commits.at(-1), there])).code === 0;
    if (!undone && x.commits.length && info.from !== info.branch) { const to = await refOf(dir, await targetBranch(dir, info)); if (to && (await git(dir, ["merge-base", "--is-ancestor", x.commits[0], to])).code === 0) x.stop = `In ${name} il lavoro è già unito in ${info.from}: da lì si toglie con una PR al contrario`; }
    repos.push(x);
  }
  const touched = plan.todos.filter((t) => ["done", "stale"].includes(todoState(st, t.id).status)).flatMap((t) => todoState(st, t.id).files ?? []);
  return { undone: undone ? { at: undone.at } : undefined, repos, steps: plan.todos.filter((t) => ["done", "stale"].includes(todoState(st, t.id).status)).length, files: repos.reduce((n, r) => n + r.files.length, 0), db: touched.some((f) => DBFILE.test(f)) || undefined, data: plan.data?.length ? true : undefined, prs: Object.values(loadOutcome(root, id)?.prs ?? {}).map((p) => p.id), stops: repos.map((r) => r.stop).filter(Boolean) };
}
export const forPage = (p) => ({ ...p, repos: p.repos.map(({ dir, base, half, commits, files, ...r }) => ({ ...r, commits: commits.length, files })) });

// The same road for both ways: in every repo or in none
async function turn(root, id, { mode, subject, forward }) {
  if (mode === "stage") throw new Error("Con checkpoint «stage» i commit li fai tu: annulla dall'editor");
  if (loadState(root, id).execution.status === "running") throw new Error("Prima ferma il lavoro, o aspetta la pausa");
  const locks = [], take = (name, say) => { const l = takeLock(root, name, { plan: id }); if (!l) throw new Error(say(lockHolder(root, name)?.plan)); locks.push(l); }, tried = [], made = [];
  try {
    take(planLock(id), () => `Il piano ${id} è in lavorazione in un'altra finestra`);
    const p = await undoPreview(root, id); if (!!p.undone !== forward) throw new Error(forward ? "Non c'è niente da rimettere" : "È già tutto annullato"); if (p.stops.length) throw new Error(p.stops.join("\n")); if (!p.repos.length) throw new Error("Il piano non ha ancora cambiato niente");
    for (const dir of [...new Set(p.repos.map((r) => r.dir))].sort()) take(repoLock(dir), (who) => `Un repo è occupato dal piano ${who}`);
    for (const r of p.repos) if (r.half.length) await shelve(r.dir, `plan ${id} lavoro a metà, annullato`, r.half);
    for (const r of p.repos) {
      tried.push(r); r.head = (await git(r.dir, ["rev-parse", "HEAD"])).out;
      for (const sha of r.commits) {
        const out = await git(r.dir, ["-c", "commit.gpgsign=false", "revert", "--no-commit", sha]); if (out.code === 0) continue;
        const clash = (await git(r.dir, ["diff", "--name-only", "--diff-filter=U"])).out.split("\n").filter(Boolean);
        throw new Error(`In ${r.name} le stesse righe sono cambiate dopo il piano${clash.length ? ` (${few(clash)})` : ""}: non posso tornare indietro da solo. È rimasto tutto com'era`);
      }
    }
    for (const r of p.repos) {
      const now = new Set((await git(r.dir, ["diff", "HEAD", "--name-only", "--no-renames", "-z"])).out.split("\0").filter(Boolean)), files = r.files.filter((f) => now.has(f));
      r.commit = files.length ? await checkpoint(r.dir, subject, { files }) : null; if (r.commit) r.commit = (await git(r.dir, ["rev-parse", "HEAD"])).out; await git(r.dir, ["revert", "--quit"]); made.push(r);
    }
    return p;
  } catch (err) {
    for (const r of made) await git(r.dir, ["reset", "-q", "--keep", r.head]);
    for (const r of tried) if (!made.includes(r)) await back(r.dir, r.files);
    throw err;
  } finally { for (const l of locks.reverse()) l(); }
}

export async function undoAll(root, id, { mode = "commit" } = {}) {
  const plan = loadPlan(root, id), p = await turn(root, id, { mode, forward: false, subject: `[plan ${id}] annulla tutto: ${clip(plan.title, 60)}` }), closedAt = loadOutcome(root, id)?.closedAt, at = now();
  for (const r of p.repos) if (r.commit) r.stash = await stashOf(r.dir, r.head, `piano ${id} annullato: ${clip(plan.title, 60)}`); // a copy to take in hand, from the terminal or from IntelliJ
  if (closedAt) patchOutcome(root, id, { closedAt: undefined });
  updateState(root, id, (s) => {
    const { undone, ...execution } = s.execution, was = { todos: s.todos, tests: s.tests, manual: s.manual, execution: { status: execution.status, final: execution.final, problems: execution.problems, finishedAt: execution.finishedAt }, closedAt };
    s.todos = Object.fromEntries(Object.entries(s.todos).map(([t, x]) => [t, { status: x.status === "skipped" ? "skipped" : "pending", attempts: 0, ...(x.usage ? { usage: x.usage } : {}), ...(x.hint ? { hint: x.hint } : {}), ...(x.commit ? { undone: { at } } : {}), updatedAt: at }]));
    s.tests = {}; s.manual = {}; for (const r of Object.values(execution.repos ?? {})) delete r.session; // a new start: nobody remembers code that is no longer there
    s.execution = { ...execution, status: "undone", final: {}, problems: undefined, error: undefined, waiting: undefined, pause: undefined, finishedAt: at, undone: { at, repos: Object.fromEntries(p.repos.filter((r) => r.commit).map((r) => [r.repo, { commit: r.commit, files: r.files.length, stash: r.stash ?? undefined }])), was } };
  });
  writeOutcome(root, id); return { files: p.files, repos: p.repos.length, stash: p.repos.some((r) => r.stash), pushed: p.repos.filter((r) => r.pushed).map((r) => r.branch) };
}

export async function redoAll(root, id, { mode = "commit" } = {}) {
  const plan = loadPlan(root, id), p = await turn(root, id, { mode, forward: true, subject: `[plan ${id}] rimette tutto: ${clip(plan.title, 60)}` }); let closedAt;
  for (const r of p.repos) { const sha = loadState(root, id).execution.undone.repos[r.repo]?.stash; if (sha) await dropShelf(r.dir, sha); } // the work is back: the copy is only clutter
  updateState(root, id, (s) => {
    const { undone, ...execution } = s.execution, was = undone.was; closedAt = was.closedAt;
    // A step whose instructions changed in the meantime has to be done again.
    s.todos = Object.fromEntries(Object.entries(was.todos).filter(([t]) => plan.todos.some((x) => x.id === t)).map(([t, x]) => [t, x.status === "done" && x.packetHash && x.packetHash !== packetHash(buildPacket(plan, t)) ? { ...x, status: "stale" } : x]));
    s.tests = was.tests; s.manual = was.manual; s.execution = { ...execution, ...was.execution, ...(Object.values(s.todos).some((x) => x.status === "stale") || plan.todos.some((t) => !s.todos[t.id]) ? { status: "paused" } : {}) };
  });
  writeOutcome(root, id); if (closedAt && loadState(root, id).execution.status === "done") patchOutcome(root, id, { closedAt });
  return { files: p.files, repos: p.repos.length };
}
export const undoText = (p) => (p.repos.length ? p.repos.map((r) => `${r.name} · ${r.branch}: ${r.files.length === 1 ? "un file torna com'era" : `${r.files.length} file tornano com'erano`}${r.pushed ? " (il branch è già su Azure: lì resta finché non fai push)" : ""}`).join("\n") : "Il piano non ha ancora cambiato niente");
