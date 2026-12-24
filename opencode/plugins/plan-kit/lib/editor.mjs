// Which editor opens a file, and how: Java in IntelliJ, frontend in VS Code, unless the team says otherwise.
// VS Code has a link that works everywhere. IntelliJ's own link often does nothing on Windows, so plan-kit starts it.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findRepos, loadStack } from "./stack.mjs";

const KNOWN = ["vscode", "vscode-insiders", "cursor", "idea"], pick = (x, or) => (KNOWN.includes(x) ? x : or);
// config "editor": one name for all, or { be, fe }
export const editorsOf = (conf) => (typeof conf === "string" ? { be: pick(conf, "idea"), fe: pick(conf, "vscode") } : { be: pick(conf?.be, "idea"), fe: pick(conf?.fe, "vscode") });

// repo → "be" | "fe", for the files whose name does not tell (yaml, sql, json…)
export function sidesOf(root, repos) {
  const stack = loadStack(root), has = (dir, l) => l.some((f) => fs.existsSync(path.join(dir, f)));
  return Object.fromEntries(Object.entries(repos).map(([n, rel]) => { const r = stack.repos?.[n]?.role, dir = path.resolve(root, rel); return [n, r === "be" || r === "fe" ? r : has(dir, ["pom.xml", "build.gradle", "build.gradle.kts"]) ? "be" : "fe"]; }));
}
export const sideOf = (file, repoSide) => (/\.(java|kt|kts|groovy|gradle)$|(^|\/)pom\.xml$/i.test(file) ? "be" : /\.([cm]?[jt]sx?|css|scss|less|html|vue|mdx)$/i.test(file) ? "fe" : repoSide ?? "fe");

// The IntelliJ on this PC: the one in the settings, in the PATH, of the Toolbox, or installed in the usual places. → a program, never a script to interpret
const NAME = /^idea(64)?(\.exe|\.sh)?$/i;
export function findIdea({ configured, platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const win = platform === "win32", file = (f) => { try { return fs.statSync(f).isFile() ? f : null; } catch { return null; } }, list = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
  if (configured && NAME.test(path.basename(configured)) && file(configured)) return configured;
  const names = win ? ["idea64.exe", "idea.exe"] : ["idea", "idea.sh"];
  for (const d of String(env.PATH ?? env.Path ?? "").split(win ? ";" : ":").filter(Boolean)) for (const n of names) if (file(path.join(d, n))) return path.join(d, n);
  // newest first: "IntelliJ IDEA 2026.2" before "2025.3"
  const inside = (dir, rx, rest) => list(dir).filter((x) => rx.test(x)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map((x) => path.join(dir, x, ...rest)).find(file);
  if (win) {
    const local = env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    for (const s of list(path.join(local, "JetBrains", "Toolbox", "scripts")).filter((x) => /^idea.*\.(cmd|bat)$/i.test(x)).sort()) { // the script only says where the program is
      let text = ""; try { text = fs.readFileSync(path.join(local, "JetBrains", "Toolbox", "scripts", s), "utf8"); } catch { /* next */ }
      const exe = text.match(/"([^"\r\n]*idea64\.exe)"/i)?.[1]; if (exe && file(exe)) return exe;
    }
    for (const d of [path.join(local, "Programs"), ...[env.ProgramFiles, env["ProgramFiles(x86)"]].filter(Boolean).map((p) => path.join(p, "JetBrains"))]) { const exe = inside(d, /^IntelliJ IDEA/i, ["bin", "idea64.exe"]); if (exe) return exe; }
    return null;
  }
  const tool = file(path.join(home, ".local/share/JetBrains/Toolbox/scripts/idea")); if (tool) return tool;
  if (platform === "darwin") for (const d of ["/Applications", path.join(home, "Applications")]) { const app = inside(d, /^IntelliJ IDEA.*\.app$/i, ["Contents", "MacOS", "idea"]); if (app) return app; }
  return null;
}

// Opens a file of a repo in IntelliJ, inside the project it belongs to. Only files of the repos, only when the user clicks.
export async function openInIdea(root, { repo, file, line }, { ideaPath, repos = {}, find = findIdea } = {}) {
  const rel = { ...findRepos(root), ...repos }[repo]; if (rel === undefined) throw new Error("Repo sconosciuto");
  const dir = fs.realpathSync(path.resolve(root, rel)); let abs;
  try { abs = fs.realpathSync(path.resolve(dir, String(file))); } catch { throw new Error("Il file non c'è più: forse è su un altro branch"); }
  const inside = path.relative(dir, abs); if (!inside || inside.startsWith("..") || path.isAbsolute(inside) || !fs.statSync(abs).isFile()) throw new Error("File fuori dal repo");
  const exe = find({ configured: ideaPath }); if (!exe) throw new Error("Non trovo IntelliJ su questo PC: scrivi dov'è in .plans/config.json, per esempio \"ideaPath\": \"C:/Program Files/JetBrains/IntelliJ IDEA/bin/idea64.exe\"");
  // The project: the repo, or the folder of all the repos, whichever was opened in IntelliJ before.
  const project = [dir, fs.realpathSync(root)].find((d) => fs.existsSync(path.join(d, ".idea"))), n = Math.trunc(Number(line));
  const args = [...(project ? [project] : []), ...(n > 0 ? ["--line", String(n)] : []), abs];
  await new Promise((resolve, reject) => { const c = spawn(exe, args, { detached: true, stdio: "ignore" }); c.once("error", (e) => reject(new Error(`IntelliJ non parte: ${e.message}`))); c.once("spawn", () => { c.unref(); resolve(); }); });
  return { exe, args };
}
