// Small helpers shared by every plan-kit module. No dependencies.
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The user's own folder, outside the repos: the key of the page, what Azure already answered.
export const homeDir = () => process.env.PLAN_KIT_HOME ?? path.join(os.homedir(), ".plan-kit");
// Lets the rest of the program run, when a long piece of work has held it for a while: const rest = breather(); … await rest();
export const breather = (ms = 25) => { let at = performance.now(); return async () => { if (performance.now() - at < ms) return; await new Promise((r) => setImmediate(r)); at = performance.now(); }; };
export const now = () => new Date().toISOString();
export const rid = (prefix = "r") => `${prefix}-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;

export function hash(value) {
  const text = typeof value === "string" ? value : stableJson(value);
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

// JSON with sorted keys, so equal objects give equal hashes.
export function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (err) { if (fallback !== undefined && err.code === "ENOENT") return fallback; throw err; }
}

// tsconfig and friends: JSON with comments and commas at the end.
export const jsonc = (t) => JSON.parse(t.replace(/"(?:[^"\\]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === '"' ? m : "")).replace(/,(\s*[}\]])/g, "$1"));
export const writeJson = (file, data) => writeText(file, JSON.stringify(data, null, 2) + "\n");
// The big files nobody reads by hand: one line. mode: 0o600 for what stays private to the user.
export const writeCache = (file, data, { mode } = {}) => writeText(file, JSON.stringify(data), mode);
function writeText(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, mode ? { mode } : undefined);
  // Windows refuses the rename while someone (editor, antivirus) is reading the file: wait a moment and retry.
  for (let i = 0; ; i++) {
    try { return fs.renameSync(tmp, file); }
    catch (err) { if (i >= 20 || !["EPERM", "EACCES", "EBUSY"].includes(err.code)) throw err; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); }
  }
}

// Keep the end of long output: errors are usually at the bottom.
export function tail(text, maxLines = 40, maxChars = 4000) {
  const lines = String(text ?? "").replace(/\r/g, "").split("\n");
  let out = lines.slice(-maxLines).join("\n");
  if (out.length > maxChars) out = "…" + out.slice(-maxChars);
  else if (lines.length > maxLines) out = `…(${lines.length - maxLines} righe omesse)\n` + out;
  return out.trim();
}

export function clip(text, max = 600) {
  const s = String(text ?? "").trim();
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

// Glob → RegExp. Supports **, *, ? and {a,b}. Paths use "/".
const globCache = new Map();
export function globToRegExp(glob) {
  if (globCache.has(glob)) return globCache.get(glob);
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        const slash = glob[i + 2] === "/";
        re += slash ? "(?:.*/)?" : ".*";
        i += slash ? 2 : 1;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") {
      const end = glob.indexOf("}", i);
      if (end > i) { re += `(?:${glob.slice(i + 1, end).split(",").map(escapeRe).join("|")})`; i = end; }
      else re += "\\{";
    } else re += escapeRe(c);
  }
  const rx = new RegExp(`^${re}$`);
  globCache.set(glob, rx);
  return rx;
}
const escapeRe = (s) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&");

export const toPosix = (p) => p.split(path.sep).join("/");
export const matchesAny = (file, globs = []) => globs.some((g) => globToRegExp(g).test(toPosix(file)));

// The fixed part of a glob, before its first wildcard: "src/a/**" → "src/a/".
export function staticPrefix(glob) {
  const i = glob.search(/[*?{]/);
  return i === -1 ? glob : glob.slice(0, i);
}

// Two glob lists may touch the same files when one static prefix starts the other.
export function globsOverlap(a = [], b = []) {
  return a.some((x) => b.some((y) => {
    const px = staticPrefix(x), py = staticPrefix(y);
    return px.startsWith(py) || py.startsWith(px);
  }));
}

// Bytes to text, piece by piece. Many tools on Windows (az, Maven, npm) do not write UTF-8 but the PC's own letters: what is not UTF-8 is read that way.
export function reader() {
  let utf = new TextDecoder("utf-8", { fatal: true }), old = null;
  return (b) => { if (old) return old.decode(b, { stream: true }); try { return utf.decode(b, { stream: true }); } catch { old = new TextDecoder("windows-1252"); return old.decode(b, { stream: true }); } };
}
// Runs a command line through the shell. Never throws on a non-zero exit.
export function sh(command, { cwd, timeoutMs = 10 * 60_000, env, signal } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const win = process.platform === "win32";
    const child = spawn(command, { cwd, shell: true, detached: !win, windowsHide: true, env: { ...process.env, ...env } });
    let ended = false;
    const end = (r) => { if (ended) return; ended = true; clearTimeout(timer); signal?.removeEventListener?.("abort", kill); resolve({ ...r, ms: Date.now() - started }); };
    let out = "";
    const add = (d) => { out += d; if (out.length > 400_000) out = out.slice(-200_000); };
    for (const s of [child.stdout, child.stderr]) { const read = reader(); s.on("data", (d) => add(read(d))); }
    // The whole tree: the shell alone would leave Maven or npm running, and us waiting for them.
    const kill = () => {
      try { if (win) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }).on("error", () => child.kill()); else process.kill(-child.pid, "SIGTERM"); } catch { try { child.kill(); } catch {} }
      setTimeout(() => { if (ended) return; if (!win) try { process.kill(-child.pid, "SIGKILL"); } catch {} end({ code: 124, out }); }, 2000).unref?.();
    };
    const timer = setTimeout(() => { out += `\n[plan-kit] timeout dopo ${timeoutMs / 1000}s`; kill(); }, timeoutMs);
    signal?.addEventListener?.("abort", kill, { once: true });
    child.on("error", (err) => end({ code: 127, out: String(err.message) }));
    child.on("close", (code) => end({ code: code ?? 1, out }));
  });
}

export async function which(bin) {
  const r = await sh(process.platform === "win32" ? `where ${bin}` : `command -v ${bin}`);
  return r.code === 0;
}

export function byId(list = [], id) { return list.find((x) => x.id === id); }
