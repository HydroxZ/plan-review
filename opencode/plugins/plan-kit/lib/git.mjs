// Git, in place: no worktrees, no merges. One branch per repo, one checkpoint per todo.
import { spawn } from "node:child_process";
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
    if (x === "R" || x === "C") i++; // -z puts the old name of a rename in the next part
    if (isOwn(file)) continue;
    if (mode === "stage" && y === " " && x !== "?") continue; // fully staged: an earlier todo
    files.add(file);
  }
  return [...files];
}

export async function currentBranch(dir) {
  return (await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).out;
}

// branch: "auto" (on main/master/develop/release* create the plan branch, else stay),
// "current" (always stay) or a name pattern like "feature/{id}".
export async function prepareRepo(dir, { planId, branch = "auto", pattern = "feature/{id}" }) {
  const dirty = await changedFiles(dir);
  if (dirty.length) {
    throw new Error(`modifiche non committate (${dirty.slice(0, 3).join(", ")}${dirty.length > 3 ? "…" : ""}): fai commit o stash prima, così ogni modifica ha un autore`);
  }
  const cur = await currentBranch(dir);
  const base = await must(dir, ["rev-parse", "HEAD"]);
  const protectedBranch = /^(main|master|develop|release.*)$/.test(cur);
  let target = cur;
  if (branch !== "current" && (branch !== "auto" || protectedBranch)) {
    target = (branch === "auto" ? pattern : branch).replace("{id}", planId);
  }
  if (target !== cur) {
    const exists = (await git(dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${target}`])).code === 0;
    await must(dir, exists ? ["switch", target] : ["switch", "-c", target]);
  }
  return { branch: target, base, from: cur };
}

async function identityArgs(dir) {
  // No signing prompt can block an unattended run.
  const base = ["-c", "commit.gpgsign=false"];
  const has = (await git(dir, ["config", "user.email"])).code === 0;
  return has ? base : [...base, "-c", "user.name=plan-kit", "-c", "user.email=plan-kit@localhost"];
}

// Closes a todo: a commit, or (mode "stage") just `git add`, so the next todo's changes stand apart.
export async function checkpoint(dir, message, { mode = "commit", files } = {}) {
  const spec = files?.length ? ["--", ...files] : ["--", ".", ...excludeSpecs()];
  await must(dir, ["add", "-A", ...spec]);
  if (mode === "stage") return null;
  const staged = await git(dir, ["diff", "--cached", "--quiet"]);
  if (staged.code === 0) return null;
  await must(dir, [...(await identityArgs(dir)), "commit", "--no-verify", "-m", message]);
  return await must(dir, ["rev-parse", "--short", "HEAD"]);
}

// A todo that failed for good: its changes go to a named stash, the tree is clean for the next one.
export async function shelve(dir, message, files) {
  if (!files?.length) return null;
  const r = await git(dir, ["stash", "push", "--include-untracked", "-m", message, "--", ...files]);
  if (r.code !== 0) return null;
  return (await git(dir, ["stash", "list", "-1", "--format=%gd"])).out || "stash@{0}";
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
