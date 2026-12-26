// One step after it was done: what it really changed, and how to take it back.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { git, changedFiles, currentBranch, checkpoint } from "./git.mjs";
import { takeLock, lockHolder, repoLock } from "./hub.mjs";
import { loadPlan, loadState, repoDir, todoState, updateState } from "./store.mjs";
import { byId, clip, now } from "./util.mjs";

const MAX_TEXT = 1_500_000, MAX_LINES = 600, MAX_FILES = 60;

// git output up to a size, then git is stopped: a generated file must not fill the memory.
export function some(dir, args) {
  return new Promise((resolve) => {
    const child = spawn("git", ["-c", "core.quotepath=off", ...args], { cwd: dir, windowsHide: true }); let out = "", cut = false;
    child.stdout.setEncoding("utf8"); child.stdout.on("data", (d) => { if (cut) return; out += d; if (out.length > MAX_TEXT) { cut = true; out = out.slice(0, MAX_TEXT); child.kill(); } });
    child.stderr.resume(); child.on("error", () => resolve({ out: "", cut })); child.on("close", () => resolve({ out, cut }));
  });
}
// The commits of a step, oldest first. A step done again has more than one; one taken back no longer counts.
async function commitsOf(dir, id, tid, base) {
  const r = await git(dir, ["log", "--format=%H%x1f%s", ...(base ? [`${base}..HEAD`] : ["-n", "300"])]), out = []; let was = [];
  if (r.code !== 0) return out;
  for (const l of r.out.split("\n").filter(Boolean).reverse()) {
    const [sha, s] = l.split("\x1f");
    if (s.startsWith(`[plan ${id}] ${tid}: `)) out.push(sha); else if (s.startsWith(`[plan ${id}] annulla ${tid}: `)) out.length = 0;
    else if (s.startsWith(`[plan ${id}] annulla tutto: `)) was = out.splice(0); else if (s.startsWith(`[plan ${id}] rimette tutto: `)) out.push(...was);
  }
  return out;
}
// A line of code as it is, indentation included (clip() would trim it).
const row = (l) => { const s = l.replace(/\r$/, ""); return s.length > 400 ? s.slice(0, 399) + "…" : s; };
export function parseDiff(text, { max = MAX_LINES } = {}) {
  const files = [];
  for (const part of text.split(/^diff --git /m).slice(1)) {
    const lines = part.split("\n"), f = { path: "", add: 0, del: 0, lines: [], more: 0 }; let n = 0, inside = false;
    for (const l of lines) {
      if (!inside) {
        if (l.startsWith("rename from ")) f.from = l.slice(12); else if (l.startsWith("rename to ")) f.path = l.slice(10);
        else if (l.startsWith("new file")) f.kind = "new"; else if (l.startsWith("deleted file")) f.kind = "gone"; else if (l.startsWith("Binary files")) f.binary = true;
        else if (l.startsWith("--- a/")) f.path ||= l.slice(6).replace(/\t$/, ""); else if (l.startsWith("+++ b/")) f.path = l.slice(6).replace(/\t$/, "");
      }
      const h = l.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/);
      if (h) { inside = true; n = Number(h[1]); f.at ??= n; if (f.lines.length < max) f.lines.push(["@", n, clip(h[2], 100)]); continue; }
      if (!inside || !/^[-+ ]/.test(l)) continue;
      if (l[0] === "+") f.add++; else if (l[0] === "-") f.del++;
      if (f.lines.length < max) f.lines.push([l[0], l[0] === "-" ? null : n, row(l.slice(1))]); else f.more++;
      if (l[0] !== "-") n++;
    }
    f.path ||= lines[0].match(/ b\/(.*)$/)?.[1] ?? "";
    files.push(f);
  }
  return files;
}
// Generated files and lockfiles last: they are long and nobody reads them.
export const dull = (f) => /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$|\.(snap|min\.js|map)$|(^|\/)generated\//.test(f);

// → { repo, dir, branch, commits, files: [{ path, add, del, lines: [[sign, line, text]], more }], cut }
export async function stepDiff(root, id, tid) {
  const plan = loadPlan(root, id), t = byId(plan.todos, tid); if (!t) throw new Error("passo sconosciuto");
  const dir = repoDir(root, plan, t.repo), st = loadState(root, id), ts = todoState(st, tid), info = st.execution.repos?.[t.repo] ?? {};
  const commits = ts.commit ? await commitsOf(dir, id, tid, info.base && (await git(dir, ["merge-base", "--is-ancestor", info.base, "HEAD"])).code === 0 ? info.base : null) : [];
  let texts = [];
  if (commits.length) for (const sha of commits) texts.push(await some(dir, ["show", "--format=", "-M", "--no-ext-diff", "--no-textconv", sha]));
  else if (ts.commit) texts.push(await some(dir, ["show", "--format=", "-M", "--no-ext-diff", "--no-textconv", ts.commit])); // on another branch
  else if (ts.files?.length || ["running", "done"].includes(ts.status)) texts.push(await some(dir, ["diff", "HEAD", "-M", "--no-ext-diff", "--no-textconv", "--", ...(ts.files?.length ? ts.files : t.allowedFiles.map((g) => `:(glob)${g}`))]));
  const files = texts.flatMap((x) => parseDiff(x.out)).sort((a, b) => dull(a.path) - dull(b.path));
  return { repo: t.repo, dir, branch: info.branch, commits: commits.map((c) => c.slice(0, 9)), files: files.slice(0, MAX_FILES), moreFiles: Math.max(0, files.length - MAX_FILES), cut: texts.some((x) => x.cut) };
}

// The steps that were built on this one, near and far.
export function dependents(plan, tid) {
  const out = new Set([tid]);
  for (let n = -1; n !== out.size;) { n = out.size; for (const t of plan.todos ?? []) if ((t.dependsOn ?? []).some((d) => out.has(d))) out.add(t.id); }
  out.delete(tid); return [...out];
}

// Takes a step back with a commit that undoes it: nothing is lost, and what is already pushed stays valid.
// The steps built on it go back in the queue. Only the user can ask for it.
export async function undoStep(root, id, tid, { note, mode = "commit" } = {}) {
  const plan = loadPlan(root, id), t = byId(plan.todos, tid), st = loadState(root, id), ts = todoState(st, tid), info = st.execution.repos?.[t?.repo];
  if (!t) throw new Error("passo sconosciuto");
  if (st.execution.status === "running") throw new Error("Prima ferma il lavoro, o aspetta la pausa");
  if (ts.status !== "done" && ts.status !== "stale" || !ts.commit) throw new Error(mode === "stage" ? "Con checkpoint «stage» non ci sono commit da annullare: fallo dall'editor" : "Questo passo non ha un commit da annullare");
  const dir = repoDir(root, plan, t.repo), release = takeLock(root, repoLock(dir), { plan: id });
  if (!release) throw new Error(`Il repo è occupato dal piano ${lockHolder(root, repoLock(dir))?.plan}`);
  try {
    const on = await currentBranch(dir); if (on !== info?.branch) throw new Error(`${t.repo} è su ${on}, il piano lavora su ${info?.branch}: cambia branch e riprova`);
    const commits = await commitsOf(dir, id, tid, info.base); if (!commits.length) throw new Error("Non trovo il commit di questo passo sul branch");
    const files = [...new Set((await Promise.all(commits.map(async (c) => (await git(dir, ["show", "--format=", "--name-only", "--no-renames", "-z", c])).out.split("\0")))).flat().map((x) => x.trim()).filter(Boolean))];
    const mine = (await changedFiles(dir)).filter((f) => files.includes(f)); if (mine.length) throw new Error(`Hai modifiche non committate in ${mine.slice(0, 3).join(", ")}: salvale prima, così non si perdono`);
    for (const sha of [...commits].reverse()) {
      const r = await git(dir, ["-c", "commit.gpgsign=false", "revert", "--no-commit", sha]);
      if (r.code === 0) continue;
      await back(dir, files);
      const later = (plan.todos ?? []).filter((x) => x.repo === t.repo && x.id !== tid && Date.parse(todoState(st, x.id).finishedAt ?? 0) > Date.parse(ts.finishedAt ?? 0) && (todoState(st, x.id).files ?? []).some((f) => files.includes(f)));
      throw new Error(later.length ? `«${later.at(-1).text}» ha cambiato le stesse righe: annulla prima quello` : "Le stesse righe sono cambiate dopo questo passo: non posso annullarlo da solo. Il repo è rimasto com'era");
    }
    const sha = await checkpoint(dir, `[plan ${id}] annulla ${tid}: ${clip(t.text, 60)}`, { files });
    await git(dir, ["revert", "--quit"]);
    const after = dependents(plan, tid).filter((x) => todoState(st, x).status === "done");
    updateState(root, id, (s) => {
      s.todos[tid] = { status: "pending", attempts: 0, undone: { at: now(), commit: sha }, ...(note ? { hint: note } : {}), updatedAt: now() };
      for (const x of after) s.todos[x] = { ...s.todos[x], status: "stale", updatedAt: now() };
      s.execution = { ...s.execution, status: "paused", finishedAt: now() }; delete s.execution.repos[t.repo].session; // who wrote it remembers code that is no longer there
    });
    return { commit: sha, files: files.length, again: after };
  } finally { release(); }
}
export async function back(dir, files) {
  await git(dir, ["revert", "--quit"]);
  const known = (await git(dir, ["ls-tree", "-r", "--name-only", "-z", "HEAD", "--", ...files])).out.split("\0").filter(Boolean), lit = (f) => `:(literal)${f}`;
  if (known.length) await git(dir, ["restore", "--source=HEAD", "--staged", "--worktree", "--", ...known.map(lit)]);
  for (const f of files.filter((x) => !known.includes(x))) { await git(dir, ["rm", "-q", "--cached", "--ignore-unmatch", "--", lit(f)]); fs.rmSync(path.join(dir, f), { force: true }); }
}
