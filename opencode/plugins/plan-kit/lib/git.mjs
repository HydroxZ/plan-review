// Git, in place: no worktrees, no merges. One branch per repo, one checkpoint per todo.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export function git(cwd, args, { env, timeoutMs } = {}) {
  return new Promise((resolve) => {
    const child = spawn("git", args, { cwd, ...(env && { env: { ...process.env, ...env } }), ...(timeoutMs && { timeout: timeoutMs }) });
    let out = "", err = "";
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
    const child = spawn("git", ["cat-file", "--batch"], { cwd, timeout: timeoutMs }), parts = []; child.stdout.on("data", (d) => parts.push(d)); child.stderr.resume(); child.stdin.on("error", () => {}); child.on("error", () => resolve(out));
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

const PROTECTED = /^(main|master|develop|release.*)$/;
const has = async (dir, ref) => (await git(dir, ["rev-parse", "--verify", "--quiet", ref])).code === 0;

// Puts the repo on the plan's branch. Uncommitted changes stay where they are (git refuses only when they are in the way).
// branch: "auto" (on main/master/develop/release* create the plan branch, else stay),
// "current" (always stay) or a name pattern like "feature/{id}".
// prev: { branch, base, from } of an earlier execution of this plan: go back there.
// others: { branch: from } of the other plans: never build on top of their work.
export async function prepareRepo(dir, { planId, branch = "auto", pattern = "feature/{id}", prev, others = {} }) {
  const cur = await currentBranch(dir);
  let target = cur, start = null, from = cur;
  if (branch !== "current") {
    if (prev?.branch && (await has(dir, `refs/heads/${prev.branch}`))) target = prev.branch;
    else if (branch !== "auto" || PROTECTED.test(cur) || cur in others) target = (branch === "auto" ? pattern : branch).replace("{id}", planId);
  }
  if (target !== cur) {
    if (await has(dir, `refs/heads/${target}`)) await must(dir, ["switch", target]);
    else {
      if (others[cur] && others[cur] !== cur && (await has(dir, `refs/heads/${others[cur]}`))) { start = others[cur]; from = start; }
      await must(dir, ["switch", "-c", target, ...(start ? ["--no-track", start] : [])]);
    }
  }
  return { branch: target, base: await must(dir, ["rev-parse", "HEAD"]), from };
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
