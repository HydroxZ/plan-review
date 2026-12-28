// Git, in place: no worktrees, no merges. One branch per repo, one checkpoint per todo.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export function git(cwd, args, { env, timeoutMs } = {}) {
  return new Promise((resolve) => {
    const child = spawn("git", args, { cwd, windowsHide: true, ...(env && { env: { ...process.env, ...env } }), ...(timeoutMs && { timeout: timeoutMs }) });
    let out = "", err = "";
    for (const s of [child.stdout, child.stderr]) s.setEncoding("utf8"); // a letter with an accent may arrive in two pieces
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => resolve({ code: 127, out: "", err: e.message }));
    child.on("close", (code) => resolve({ code, out: out.replace(/\s+$/, ""), err: err.trim() }));
  });
}

// Many files as they are in a commit, in one go and without touching the folder: → Map path → text. What is not there is left out.
export function filesAt(cwd, ref, files, { timeoutMs = 60_000 } = {}) {
  return new Promise((resolve) => {
    const out = new Map(), list = files.filter((f) => !/[\n\0]/.test(f)); if (!list.length) return resolve(out);
    const child = spawn("git", ["cat-file", "--batch"], { cwd, windowsHide: true, timeout: timeoutMs }), parts = []; child.stdout.on("data", (d) => parts.push(d)); child.stderr.resume(); child.stdin.on("error", () => {}); child.on("error", () => resolve(out));
    child.on("close", () => {
      const buf = Buffer.concat(parts); let p = 0;
      for (const f of list) { const e = buf.indexOf(10, p); if (e < 0) break; const m = buf.toString("utf8", p, e).match(/ (\w+) (\d+)$/); p = e + 1; if (!m || m[1] === "missing") continue; const n = Number(m[2]); if (m[1] === "blob") out.set(f, buf.toString("utf8", p, p + n)); p += n + 1; }
      resolve(out);
    });
    child.stdin.end(list.map((f) => `${ref}:${f}\n`).join(""));
  });
}

async function must(cwd, args) {
  const r = await git(cwd, args);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} (${cwd}): ${r.err || r.out}`);
  return r.out;
}

// Files plan-kit itself writes: never part of a todo, never committed by plan-kit.
export const OWN = [".plans/"];
const isOwn = (f) => OWN.some((p) => f === p.slice(0, -1) || f.startsWith(p));
const excludeSpecs = () => OWN.map((p) => `:(exclude)${p.slice(0, -1)}`);

// Changed files, from `git status`. mode "stage": only what is not staged yet (the current todo).
export async function changedFiles(dir, { mode = "commit" } = {}) {
  const st = await git(dir, ["status", "--porcelain", "-uall", "-z"]);
  const files = new Set();
  const parts = st.out.split("\0").filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    const [x, y] = [entry[0], entry[1]];
    const file = entry.slice(3);
    // -z puts the old name of a rename in the next part: a file moved away has changed too.
    const old = x === "R" || x === "C" ? parts[++i] : null;
    if (old && x === "R" && mode !== "stage" && !isOwn(old)) files.add(old);
    if (isOwn(file)) continue;
    if (mode === "stage" && y === " " && x !== "?") continue; // fully staged: an earlier todo
    files.add(file);
  }
  return [...files];
}

export async function currentBranch(dir) {
  return (await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).out;
}

export const PROTECTED = /^(main|master|develop|release.*)$/;
const has = async (dir, ref) => (await git(dir, ["rev-parse", "--verify", "--quiet", ref])).code === 0;

// Puts the repo on the plan's branch. Uncommitted changes stay where they are (git refuses only when they are in the way).
// branch: "auto" (on main/master/develop/release* create the plan branch, else stay),
// "current" (always stay) or a name like "feature/{id}". name: how the plan branch is called, already filled in.
// already: { choice: "onit" | "apart", branch }: the user's answer about work that was already there for the same ticket.
// prev: { branch, base, from } of an earlier execution of this plan: go back there.
// others: { branch: from } of the other plans: never build on top of their work.
const wanted = (cur, { branch, name, others }) => (branch === "current" || (branch === "auto" && !PROTECTED.test(cur) && !(cur in others)) ? cur : name);
export async function prepareRepo(dir, { branch = "auto", name, prev, others = {}, already }) {
  const cur = await currentBranch(dir);
  let target = wanted(cur, { branch, name, others }), start = null, from = cur;
  if (branch !== "current" && prev?.branch && (await has(dir, `refs/heads/${prev.branch}`))) target = prev.branch;
  else if (target !== cur && already?.choice === "onit") target = already.branch;
  else if (target !== cur && already?.choice === "apart") for (let n = 2, free = target; (await has(dir, `refs/heads/${target}`)) || (await has(dir, `refs/remotes/origin/${target}`)); n++) target = `${free}-${n}`;
  if (target !== cur && already?.choice === "onit") from = others[cur] ?? cur;
  if (target !== cur) {
    if (await has(dir, `refs/heads/${target}`)) await must(dir, ["switch", target]);
    else if (already?.choice === "onit" && (await has(dir, `refs/remotes/origin/${target}`))) await must(dir, ["switch", "-c", target, "--track", `origin/${target}`]);
    else {
      if (others[cur] && others[cur] !== cur && (await has(dir, `refs/heads/${others[cur]}`))) { start = others[cur]; from = start; }
      await must(dir, ["switch", "-c", target, ...(start ? ["--no-track", start] : [])]);
    }
  }
  return { branch: target, base: await must(dir, ["rev-parse", "HEAD"]), from };
}

// Is there work for this ticket on a branch the plan did not make? Asked only when a new branch is about to be made.
// Azure is only read, and a server that does not answer never stops the work. → [{ branch, commits, who, at }], the newest first
export async function earlierBranches(dir, { branch = "auto", name, ticket, prev, others = {}, timeoutMs = 8000 }) {
  const cur = await currentBranch(dir); if (prev?.branch || wanted(cur, { branch, name, others }) === cur) return [];
  const env = { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" }, num = /^\d{3,}$/.test(ticket ?? "") ? new RegExp(`(^|\\D)${ticket}(\\D|$)`) : null, ours = (b) => !PROTECTED.test(b) && b !== cur && (b === name || !!num?.test(b)), list = (r) => r.out.split("\n").filter(Boolean);
  if ((await git(dir, ["remote", "get-url", "origin"])).code === 0) {
    const far = list(await git(dir, ["ls-remote", "--heads", "origin", `*${num ? ticket : name}*`], { env, timeoutMs })).map((l) => l.split("\t")[1]?.replace("refs/heads/", "")).filter((b) => b && ours(b)).slice(0, 5);
    if (far.length) await git(dir, ["fetch", "--quiet", "--no-tags", "origin", ...far.map((b) => `+refs/heads/${b}:refs/remotes/origin/${b}`)], { env, timeoutMs: timeoutMs * 4 });
  }
  const refs = new Map(); for (const r of list(await git(dir, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes/origin"]))) { const b = r.replace(/^refs\/(heads|remotes\/origin)\//, ""); if (ours(b)) refs.set(b, [...(refs.get(b) ?? []), r]); }
  const out = [];
  for (const [b, rs] of refs) {
    const n = Number((await git(dir, ["rev-list", "--count", ...rs, `^${cur}`])).out) || 0; if (!n && b !== name) continue;
    const here = !n && (await git(dir, ["rev-parse", rs[0]])).out === (await git(dir, ["rev-parse", "HEAD"])).out; // just made, nothing in it yet
    const [who, at] = (await git(dir, ["log", "-1", "--format=%an%x1f%cI", ...rs])).out.split("\x1f"); out.push({ branch: b, commits: n, who, at, ...(here ? { here } : {}) });
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 5);
}

async function identityArgs(dir) {
  // No signing prompt can block an unattended run.
  const base = ["-c", "commit.gpgsign=false"];
  const has = (await git(dir, ["config", "user.email"])).code === 0;
  return has ? base : [...base, "-c", "user.name=plan-kit", "-c", "user.email=plan-kit@localhost"];
}

// Closes a todo with a commit of these files and nothing else (mode "stage": just `git add`), so what the user
// or a check left in the repo stays out. files: undefined = everything that changed.
export async function checkpoint(dir, message, { mode = "commit", files } = {}) {
  if (files && !files.length) return null;
  const spec = ["--", ...(files ? files.map(lit) : [".", ...excludeSpecs()])];
  // A moved file is already out of the index under its old name: add would not find it, commit does.
  const add = files ? files.filter((f) => fs.existsSync(path.join(dir, f))) : null;
  const gone = files ? files.filter((f) => !add.includes(f)) : [];
  if (!files) await must(dir, ["add", "-A", ...spec]);
  else {
    if (add.length) await must(dir, ["add", "-A", "--", ...add.map(lit)]);
    if (gone.length) await must(dir, ["rm", "-q", "--cached", "--ignore-unmatch", "--", ...gone.map(lit)]);
  }
  if (mode === "stage") return null;
  if ((await git(dir, ["diff", "--cached", "--quiet", ...spec])).code === 0) return null;
  await must(dir, [...(await identityArgs(dir)), "commit", "--no-verify", "-m", message, ...(files ? ["--only", ...spec] : [])]);
  return await must(dir, ["rev-parse", "--short", "HEAD"]);
}
const lit = (f) => `:(literal)${f}`;

// Work set aside goes to a named stash, known by its commit: stash@{0} means another one as soon as someone stashes again.
export async function shelve(dir, message, files) {
  if (!files?.length) return null;
  const top = async () => (await git(dir, ["rev-parse", "--verify", "--quiet", "refs/stash"])).out;
  const before = await top();
  const push = () => git(dir, ["stash", "push", "--include-untracked", "-m", message, "--", ...files.map(lit)]);
  let r = await push();
  // The old name of a moved file is unknown to stash while the move is staged.
  if (r.code !== 0) { await git(dir, ["reset", "-q", "--", ...files.map(lit)]); r = await push(); }
  const after = await top();
  return r.code === 0 && after && after !== before ? after : null;
}
// The same for work that was committed and has just been taken back: the difference between that commit and now, as a stash.
// It is written straight in git, so the folder and what the user has in it are not touched. → sha or null
export async function stashOf(dir, was, message) {
  try {
    const me = await identityArgs(dir), at = await must(dir, ["rev-parse", "HEAD"]), index = await must(dir, [...me, "commit-tree", `${at}^{tree}`, "-p", at, "-m", `index: ${message}`]);
    const sha = await must(dir, [...me, "commit-tree", `${was}^{tree}`, "-p", at, "-p", index, "-m", `On ${await currentBranch(dir)}: ${message}`]); await must(dir, [...me, "stash", "store", "-m", `On ${await currentBranch(dir)}: ${message}`, sha]); return sha;
  } catch { return null; } // one copy more: the undo is good also without it
}
// Puts it back, to go on from there. False when it no longer fits: the repo is left as it was, the stash stays.
export async function unshelve(dir, sha) {
  const before = await changedFiles(dir);
  if ((await git(dir, ["stash", "apply", sha])).code === 0) return true;
  const mine = (await changedFiles(dir)).filter((f) => !before.includes(f));
  const known = mine.length ? (await git(dir, ["ls-tree", "-r", "--name-only", "-z", "HEAD", "--", ...mine])).out.split("\0").filter(Boolean) : [];
  if (known.length) await git(dir, ["restore", "--source=HEAD", "--staged", "--worktree", "--", ...known.map(lit)]);
  for (const f of mine.filter((x) => !known.includes(x))) { await git(dir, ["rm", "-q", "--cached", "--ignore-unmatch", "--", lit(f)]); fs.rmSync(path.join(dir, f), { force: true }); }
  return false;
}
// The newest stash with this text in its name: for work set aside just before opencode closed.
export async function findShelf(dir, text) {
  for (const l of (await git(dir, ["stash", "list", "--format=%H%x1f%gs"])).out.split("\n")) { const [sha, name] = l.split("\x1f"); if (name?.includes(text)) return sha; }
  return null;
}
// Its work is in a commit now: the stash is only clutter.
export async function dropShelf(dir, sha) {
  const i = (await git(dir, ["stash", "list", "--format=%H"])).out.split("\n").indexOf(sha);
  if (i >= 0) await git(dir, ["stash", "drop", "-q", `stash@{${i}}`]);
}

export async function diffNames(repoDir, from, to) {
  const args = to ? ["diff", "--name-only", `${from}...${to}`] : ["diff", "--name-only", from];
  const r = await git(repoDir, args);
  return r.code === 0 ? r.out.split("\n").filter(Boolean).filter((f) => !isOwn(f)) : [];
}

export async function diffText(repoDir, from, to, file) {
  return (await git(repoDir, ["diff", `${from}...${to}`, "--", file])).out;
}

// Nearest Maven/Gradle module of each file (for `-pl`), relative to the repo root.
export function modulesOf(files, exists) {
  const mods = new Set();
  for (const f of files) {
    let dir = path.posix.dirname(f);
    while (dir && dir !== ".") {
      if (exists(`${dir}/pom.xml`) || exists(`${dir}/build.gradle`) || exists(`${dir}/build.gradle.kts`)) { mods.add(dir); break; }
      dir = path.posix.dirname(dir);
    }
    if (!dir || dir === ".") mods.add(".");
  }
  return [...mods];
}

// The branch a PR goes to: where the plan's branch started, or the remote's default branch.
export async function targetBranch(dir, { branch, from } = {}) {
  if (from && from !== branch) return from;
  const head = await git(dir, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  return head.code === 0 ? head.out.replace(/^origin\//, "") : "main";
}
// The most complete view of a branch this clone has: the remote one, else the local one.
export async function refOf(dir, branch) {
  for (const r of [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`]) if ((await git(dir, ["rev-parse", "--verify", "--quiet", r])).code === 0) return r;
  return null;
}
