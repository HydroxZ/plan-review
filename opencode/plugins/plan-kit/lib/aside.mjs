// Runs one exported function in a Node process of its own, so long readings never hold opencode. One JSON line per message.
//   await aside("commits.mjs", "readCommits", [root, dir, {}], { onProgress })
// Where Node is not there (opencode has its own runtime) the function runs here.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { which } from "./util.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)), ALLOWED = { "commits.mjs": ["readCommits"], "reading.mjs": ["readCode"] };
let node = null;
export const nodeBin = async () => (node ??= /^node(\.exe)?$/i.test(path.basename(process.execPath)) ? process.execPath : (await which("node")) ? "node" : "");

export async function aside(file, name, args, { onProgress = () => {}, timeoutMs = 10 * 60_000 } = {}) {
  if (!ALLOWED[file]?.includes(name)) throw new Error("funzione sconosciuta");
  const run = async () => (await import(`./${file}`))[name](...args.slice(0, -1), { ...args.at(-1), onProgress }), bin = await nodeBin(); if (!bin) return run();
  return await new Promise((resolve, reject) => {
    const child = spawn(bin, ["--max-old-space-size=2048", fileURLToPath(import.meta.url), file, name], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"], cwd: HERE }); let buf = "", err = "", out, failed = null;
    const timer = setTimeout(() => { failed = "tempo scaduto"; child.kill("SIGKILL"); }, timeoutMs); timer.unref?.();
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8"); child.stdin.on("error", () => {}); child.stdin.end(JSON.stringify(args));
    child.stdout.setEncoding("utf8"); child.stdout.on("data", (d) => { buf += d; for (let i; (i = buf.indexOf("\n")) >= 0;) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { const m = JSON.parse(l); if ("progress" in m) onProgress(m.progress); else if ("result" in m) out = m; else if (m.error) failed = m.error; } catch { /* not ours */ } } });
    child.stderr.on("data", (d) => { err = (err + d).slice(-1500); });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => { clearTimeout(timer); if (out) resolve(out.result); else reject(new Error(failed ?? `si è fermato (${code}) ${err.split("\n").at(-2) ?? ""}`.trim())); });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const say = (x) => process.stdout.write(JSON.stringify(x) + "\n"), [file, name] = process.argv.slice(2);
  try {
    if (!ALLOWED[file]?.includes(name)) throw new Error("funzione sconosciuta");
    let text = ""; process.stdin.setEncoding("utf8"); for await (const d of process.stdin) text += d; const args = JSON.parse(text);
    say({ result: await (await import(`./${file}`))[name](...args.slice(0, -1), { ...args.at(-1), onProgress: (progress) => say({ progress }) }) ?? null });
  } catch (e) { say({ error: String(e?.message ?? e).slice(0, 400) }); process.exitCode = 1; }
}
