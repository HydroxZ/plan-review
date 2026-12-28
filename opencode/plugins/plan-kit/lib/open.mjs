// Opens plan-kit's page from outside opencode, without AI: the one opencode keeps ready, or one on its own when opencode is closed
// (plans, pull requests already read, history: everything but the agents). When opencode starts it takes the address over.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pageKey } from "./hub.mjs";
import { readJson } from "./util.mjs";

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "plan.mjs"), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ask = async (port, token, what, method = "GET") => { try { const r = await fetch(`http://127.0.0.1:${port}/api/${what}`, { method, headers: { "x-plan-token": token }, signal: AbortSignal.timeout(2500) }); return r.ok ? await r.json() : null; } catch { return null; } };
export const askToLeave = async (port, token) => !!(await ask(port, token, "leave", "POST"))?.ok;
// The page of this folder, among the ports plan-kit may have taken. The one with the agents comes first.
export async function findPage(port, token) {
  const all = (await Promise.all(Array.from({ length: 11 }, async (_, i) => { const r = await ask(port + i, token, "hello"); return r?.planKit ? { port: port + i, agents: r.agents } : null; }))).filter(Boolean);
  return all.find((x) => x.agents) ?? all[0] ?? null;
}
// rundll32 hands the address to the default browser without a shell, so the "&" and "?" in it stay as they are.
export function browse(url) {
  const [cmd, args] = process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  return new Promise((resolve) => { const c = spawn(cmd, args, { stdio: "ignore", detached: true, windowsHide: true }); c.once("error", () => resolve(false)); c.once("spawn", () => { c.unref(); resolve(true); }); });
}
export async function openPage(root, { page = "", show = browse } = {}) {
  const token = pageKey(root), port = Number(readJson(path.join(root, ".plans", "config.json"), {}).port) || 7420; let at = await findPage(port, token);
  if (!at) {
    spawn(process.execPath, [CLI, "serve", "--alone", "--root", root, "--port", String(port)], { cwd: root, detached: true, stdio: "ignore", windowsHide: true }).unref();
    for (let i = 0; i < 40 && !at; i++) { await sleep(200); at = await findPage(port, token); }
    if (!at) throw new Error(`La pagina non parte. Per vedere perché: node "${CLI}" serve --root "${root}"`);
  }
  const url = `http://127.0.0.1:${at.port}/${page}?t=${token}`; return { url, agents: at.agents, shown: show ? await show(url) : false };
}
// The file to double-click on Windows. up: it stands inside .opencode, when the folder itself is a git repo.
export const launcher = ({ up = false } = {}) => ["@echo off", "rem Apre la pagina di plan-kit: piani e PR. Non usa l'AI.", "title plan-kit", `node "%~dp0${up ? "" : ".opencode\\"}plugins\\plan-kit\\bin\\plan.mjs" open --root "%~dp0${up ? ".." : "."}"`, "if errorlevel 1 pause", ""].join("\r\n");
