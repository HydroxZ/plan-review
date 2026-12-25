// What an agent is doing, step by step, for the page: words, files read, edits with their diff, checks.
// One feed per key (a todo id, or "final-<repo>"), kept in .plans/<id>/activity/<key>.json. Costs no tokens.
//
// entry: { id, kind, at, ... }
//   say   { text }                                       what the agent writes
//   tool  { tool, file, detail, status, diff }           status: running | ok | error · diff: { add, del, lines }
//   check { label, status, excerpt }                     a check run by code
//   end   { status, text, files, commit }                how the step finished
import fs from "node:fs";
import path from "node:path";
import { bus, planDir } from "./store.mjs";
import { readJson, writeJson, now, clip, rid } from "./util.mjs";

const MAX = 400, feeds = new Map(); // root|id|key → { list, timer }
export const isFeedKey = (k) => /^[\w.-]{1,80}$/.test(k ?? "") && !/^\.+$/.test(k);
const file = (root, id, key) => path.join(planDir(root, id), "activity", `${key}.json`);
const mem = (root, id, key) => {
  const k = `${root}|${id}|${key}`;
  if (!feeds.has(k)) feeds.set(k, { list: readJson(file(root, id, key), []), timer: null });
  return feeds.get(k);
};
export const loadFeed = (root, id, key) => (isFeedKey(key) ? mem(root, id, key).list : []);
export function startFeed(root, id, key) {
  if (!isFeedKey(key)) return;
  const f = mem(root, id, key); f.list = [];
  bus.emit("work", { id, key, reset: true });
}
// Adds an entry, or changes the one with the same id.
export function putFeed(root, id, key, entry) {
  if (!isFeedKey(key)) return null;
  const f = mem(root, id, key), at = f.list.findIndex((x) => x.id === entry.id);
  const e = at < 0 ? { id: rid("a"), at: now(), ...entry } : { ...f.list[at], ...entry };
  if (at < 0) { f.list.push(e); if (f.list.length > MAX) f.list.shift(); } else f.list[at] = e;
  bus.emit("work", { id, key, entry: e });
  f.timer ??= setTimeout(() => { f.timer = null; if (fs.existsSync(planDir(root, id))) writeJson(file(root, id, key), f.list); }, 400);
  f.timer.unref?.();
  return e;
}

// ---------- edits as a small diff, from what the agent asked to write
export function diffOf(tool, input = {}) {
  let lines = [];
  if (tool === "edit") {
    const a = String(input.oldString ?? "").split("\n"), b = String(input.newString ?? "").split("\n");
    let s = 0, e = 0;
    while (s < a.length && s < b.length && a[s] === b[s]) s++;
    while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
    lines = [...a.slice(Math.max(0, s - 2), s).map((x) => " " + x), ...a.slice(s, a.length - e).map((x) => "-" + x), ...b.slice(s, b.length - e).map((x) => "+" + x), ...a.slice(a.length - e, a.length - e + 2).map((x) => " " + x)];
  } else if (tool === "write") lines = String(input.content ?? "").replace(/\n$/, "").split("\n").map((x) => "+" + x);
  else if (tool === "patch") lines = String(input.patchText ?? "").split("\n").filter((l) => /^[-+ ]/.test(l) && !/^(\+\+\+|---)/.test(l) || l.startsWith("***") && /File:/.test(l)).map((l) => (l.startsWith("***") ? " " + l.replace(/^\*+ /, "") : l));
  else return undefined;
  const count = (c) => lines.filter((l) => l[0] === c).length;
  return { add: count("+"), del: count("-"), lines: lines.slice(0, 80).map((l) => (l.length > 220 ? l.slice(0, 219) + "…" : l)), more: Math.max(0, lines.length - 80) };
}
const SILENT = new Set(["plan_report", "todowrite", "todo", "plan_go"]);
// One tool call as an entry. dir: where the agent works, to show short paths.
export function toolEntry({ id, tool, input, status, dir }) {
  if (SILENT.has(tool)) return null;
  const i = input && typeof input === "object" ? input : {}, pr = tool === "plan_pr", many = tool === "plan_file" && Array.isArray(i.files) ? i.files.map((x) => (typeof x === "string" ? x : x?.path)).filter(Boolean) : null, p = i.path ?? i.filePath ?? (pr ? i.file : undefined); // plan_pr reads and searches the version of a PR: to who looks it is the same thing
  const short = (x) => { const r = dir && path.isAbsolute(x) ? path.relative(dir, x) : x; return clip(r.replace(/\\/g, "/"), 200); };
  const patched = tool === "patch" ? [...String(i.patchText ?? "").matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((m) => m[1]) : [];
  if (many) return { id: `t-${id}`, kind: "tool", tool: "read", status, file: many.slice(0, 6).map((f) => short(String(f))).join(", ") || undefined, detail: i.like ? `righe pronte da ${clip(String(i.like), 60)}` : undefined };
  return { id: `t-${id}`, kind: "tool", tool: pr ? { file: "read", search: "grep" }[i.what] ?? tool : tool, status, file: p ? short(String(p)) : patched.length ? patched.map(short).join(", ") : undefined, detail: clip(String(i.command ?? i.pattern ?? i.query ?? (pr ? i.text : "") ?? ""), 200) || undefined, diff: status === "error" ? undefined : diffOf(tool, i) };
}
