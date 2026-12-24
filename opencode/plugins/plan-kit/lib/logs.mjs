// Errors: from a stack trace the user pastes, or from the team's logs through the Dynatrace MCP server. Code asks, groups the same
// error once, finds the line in the repos and its last change. What is kept has no emails, long numbers or tokens in it.
// Reading logs is paid by the gigabyte: every search has a time window and a limit on what it may scan.
import fs from "node:fs";
import path from "node:path";
import { git } from "./git.mjs";
import { findRepos, loadStack } from "./stack.mjs";
import { tableOf } from "./tabular.mjs";
import { clip } from "./util.mjs";

export const LOOKS_DQL = /^\s*(fetch\s+[\w.]+|timeseries\s|describe\s+[\w.]+)/i;
export const isLogTool = (name) => /(^|[_.:/-])(execute|exec|run)[_-]?dql([_-]|$)|dynatrace\w*[_.:/-]\w*(execute|exec|run)[_-]?(dql|query)([_-]|$)|(^|[_.:/-])dynatrace[_.:/-]query$/i.test(String(name));
const STEPS = /^(filter|filterOut|search|dedup|sort|limit|fields|fieldsAdd|fieldsKeep|fieldsRemove|fieldsRename|fieldsFlatten|fieldsSnapshot|fieldsSummary|parse|summarize|makeTimeseries|lookup|join|joinNested|append|expand|traverse)$/;
export const MAX_GB = 50; // the most the settings may allow
export const DEFAULT_GB = 1; // what one search may read, when the settings do not say
export const capGB = (n) => Math.min(Math.max(1, Math.floor(Number(n)) || DEFAULT_GB), MAX_GB);
// A query of an agent on the logs → null, else what to change. Only commands that read, a time window, a limit on what is scanned.
export function dqlProblem(dql, { maxGB = DEFAULT_GB } = {}) {
  const bare = String(dql ?? "").replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, " ").trim(); if (!bare) return "the query is empty";
  if (!/^(fetch|timeseries|data|describe|metrics|smartscape\w*)\b/i.test(bare)) return "only queries that read: fetch, timeseries, data, describe";
  const odd = [...bare.matchAll(/\|\s*([A-Za-z]\w*)/g)].map((m) => m[1]).find((x) => !STEPS.test(x)); if (odd) return `"${odd}" is not a command that only reads`;
  const fetches = [...bare.matchAll(/\bfetch\s+[^|\]]*/gi)].map((m) => m[0]).filter((f) => !/^fetch\s+dt\.entity/i.test(f));
  let sum = 0; // every fetch of a query has its own limit: together they stay under the cap
  for (const f of fetches) { if (!/\b(from|timeframe)\s*:/.test(f)) return `logs are paid by the gigabyte: add a window, for example fetch logs, from:now()-2h, scanLimitGBytes:${maxGB}`; const gb = Number(f.match(/\bscanLimitGBytes\s*:\s*(\d+)(?![\d.])/)?.[1]); if (!gb || (sum += gb) > maxGB) return `logs are paid by the gigabyte: add scanLimitGBytes, at most ${maxGB} in the whole query${fetches.length > 1 ? ": one fetch per query" : ""}`; }
  return null;
}

// ---------- what may stay on disk
export const tidy = (s) => String(s ?? "").replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, "***").replace(/\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi, "$1 ***").replace(/((?:password|passwd|pwd|secret|token|api[_-]?key)["']?\s*[=:]\s*["']?)[^\s"',;&]+/gi, "$1***").replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "xxx@xxx").replace(/\b[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]\b/gi, "XXXXXX00X00X000X").replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g, "XX00…").replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, "…").replace(/(?<!\d)(?!\d{5,8}\s?(?:ms|s|sec|[KMG]?B|bytes?)\b)\d{5,}/g, (d) => "0".repeat(Math.min(d.length, 8)));

// ---------- a stack trace: Java, or JavaScript when the names are still readable
export function parseStack(text) {
  const t = String(text ?? "").replace(/\\n/g, "\n").replace(/\\t/g, "\t"), errors = [], frames = [];
  for (const m of t.matchAll(/(Caused by:\s*)?((?:[a-zA-Z_$][\w$]*\.)+[A-Z][\w$]*(?:Exception|Error|Throwable|Fault|Failure)[\w$]*)(?::[ \t]*([^\n]*))?/g)) errors.push({ at: m.index, cause: !!m[1], name: m[2], message: (m[3] ?? "").trim() });
  if (!errors.length) for (const m of t.matchAll(/\b((?:Type|Reference|Range|Syntax|Zod|Axios|Network|Chunk\w*)?Error)\b:?[ \t]*([^\n]*)/g)) { errors.push({ at: m.index, name: m[1], message: m[2].trim() }); break; }
  for (const m of t.matchAll(/^\s*at\s+(?:[\w.@-]+\/+)*([\w.$]+)\.([\w$<>]+)\(([\w$]+\.(?:java|kt)):(\d+)\)/gm)) { const cls = m[1].replace(/\$\$?.*$/, ""); frames.push({ at: m.index, java: true, cls, method: m[2].replace(/^lambda\$(\w+)\$\d+$/, "$1"), path: `${cls.split(".").slice(0, -1).join("/")}/${m[3]}`, line: Number(m[4]) }); }
  for (const m of t.matchAll(/^\s*at\s+(?:async\s+)?(?:([\w.$<>[\] ]+?)\s+\()?(?:webpack(?:-internal)?:\/\/\/?|https?:\/\/[^/\s)]+\/|\/|file:\/\/\/)?((?:[\w.@()-]+\/)*[\w.@-]+\.(?:tsx?|jsx?|mjs))(?:\?[^:)\s]*)?:(\d+)(?::\d+)?\)?/gm)) frames.push({ at: m.index, method: m[1] ?? "", path: m[2].replace(/^(\.\/|_N_E\/)/, ""), line: Number(m[3]) });
  frames.sort((a, b) => a.at - b.at);
  const cause = errors.filter((e) => e.cause).at(-1) ?? errors[0] ?? null, own = cause?.cause ? frames.filter((f) => f.at > cause.at) : frames;
  return { name: cause?.name ?? null, message: cause?.message ?? "", outer: cause && errors[0] !== cause ? errors[0].name : undefined, frames: [...own, ...frames.filter((f) => !own.includes(f))].map(({ at, ...f }) => f) };
}

// Our lines among those of the libraries, with the code and its last change
const reposOf = (root) => { const s = loadStack(root); return Object.entries({ ...findRepos(root), ...Object.fromEntries(Object.entries(s.repos ?? {}).filter(([, r]) => r.path).map(([n, r]) => [n, r.path])) }).map(([name, rel]) => ({ name, dir: path.resolve(root, rel) })).filter((x, i, l) => fs.existsSync(x.dir) && l.findIndex((y) => y.dir === x.dir) === i); };
const around = (l, line) => { const from = Math.max(0, line - 3), part = l.slice(from, line + 2).map((y) => y.replace(/\t/g, "    ").trimEnd()), pad = Math.min(...part.filter(Boolean).map((y) => y.match(/^ */)[0].length)); return part.map((y, i) => ({ l: from + i + 1, t: y.slice(pad, pad + 160) })); };
export async function locate(root, frames, { max = 3 } = {}) {
  const out = [], list = frames.slice(0, 60), wanted = [...new Set(list.map((f) => f.path))].filter((p) => !/node_modules|^(java|javax|jakarta|sun|jdk|org\/(springframework|hibernate|apache|postgresql|eclipse|junit)|com\/(sun|zaxxer|fasterxml|ibm\/db2)|io\/(netty|undertow|micrometer))\//.test(p)); if (!wanted.length) return out;
  const found = new Map(); for (const r of reposOf(root)) { const ls = await git(r.dir, ["ls-files", "--", ...wanted.map((p) => `:(glob)**/${p}`), ...wanted.map((p) => p)]); for (const f of ls.out.split("\n").filter(Boolean)) { const p = wanted.find((w) => f === w || f.endsWith(`/${w}`)); if (p && !found.has(p)) found.set(p, { r, f }); } }
  for (const x of list) {
    const hit = found.get(x.path); if (!hit || out.length >= max) continue; if (out.some((y) => y.file === hit.f && y.method === x.method)) continue;
    const abs = path.join(hit.r.dir, hit.f); let text = ""; try { text = fs.readFileSync(abs, "utf8"); } catch { continue; } const l = text.split("\n");
    // The version in production may be older: the line must still be inside the method it names
    const name = x.method.replace(/^.*\./, ""), heads = name && !/^</.test(name) ? l.map((y, i) => (new RegExp(`\\b${name.replace(/\$/g, "\\$")}\\s*(=|\\()`).test(y) && !/^\s*(return|if|while|\.|\*|\/\/)/.test(y) && !/;\s*$/.test(y) ? i + 1 : 0)).filter(Boolean) : [], above = heads.filter((h) => h <= x.line).at(-1), moved = heads.length > 0 && !above, line = moved ? heads[0] : Math.min(x.line, l.length);
    const blame = await git(hit.r.dir, ["blame", "-L", `${line},${line}`, "--porcelain", "--", hit.f]), sha = blame.out.match(/^([0-9a-f]{40})/)?.[1], when = Number(blame.out.match(/^author-time (\d+)/m)?.[1]), log = await git(hit.r.dir, ["log", "-3", "--format=%h%x09%as%x09%s", "--", hit.f]);
    out.push({ repo: hit.r.name, file: hit.f, line, method: x.method, moved: moved || undefined, code: around(l, line), last: sha && !/^0+$/.test(sha) ? { sha: sha.slice(0, 8), date: when ? new Date(when * 1000).toISOString().slice(0, 10) : "", subject: clip(blame.out.match(/^summary (.*)$/m)?.[1] ?? "", 120) } : null, recent: log.out.split("\n").filter(Boolean).map((y) => { const [h, d, s] = y.split("\t"); return { sha: h, date: d, subject: clip(s, 120) }; }) });
  }
  return out;
}

// ---------- Dynatrace
const str = (s) => `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]+/g, " ")}"`;
// 24 → 24h, 0.5 → 30m
const windowOf = (hours) => { const h = Number(hours) > 0 ? Math.min(Number(hours), 24 * 14) : 24; return Number.isInteger(h) ? `${h}h` : `${Math.max(1, Math.round(h * 60))}m`; };
export function errorsQuery({ text, service, hours = 24, maxGB = DEFAULT_GB, front = false, limit = 200 } = {}) {
  const from = `from:now()-${windowOf(hours)}, scanLimitGBytes:${capGB(maxGB)}`;
  if (front) return [`fetch user.events, ${from}`, "| filter isNotNull(exception.message)", ...(text ? [`| filter contains(exception.message, ${str(text)}, caseSensitive:false)`] : []), "| fields timestamp = start_time, content = exception.message, stack = exception.stack_trace, service = dt.rum.application.entity", "| sort timestamp desc", `| limit ${limit}`].join("\n");
  return [`fetch logs, ${from}`, `| filter ${["ERROR", "SEVERE", "FATAL", "CRITICAL"].map((l) => `loglevel == "${l}"`).join(" or ")}`,
    ...(text ? [`| filter contains(content, ${str(text)}, caseSensitive:false) or contains(exception.message, ${str(text)}, caseSensitive:false)`] : []),
    ...(service ? [`| filter ${["service.name", "k8s.deployment.name", "k8s.container.name", "dt.process.name", "log.source"].map((f) => `contains(${f}, ${str(service)}, caseSensitive:false)`).join(" or ")}`] : []),
    "| fields timestamp, content, stack = exception.stack_trace, service = coalesce(service.name, k8s.deployment.name, dt.process.name, log.source), trace_id", "| sort timestamp desc", `| limit ${limit}`].join("\n");
}
export function logTools(tools, prefer) {
  const all = (tools ?? []).filter((t) => isLogTool(t.id ?? t.name) || (prefer && String(t.id ?? t.name).toLowerCase().includes(String(prefer).toLowerCase()))).map((t) => { const p = t.input?.properties ?? {}; return { tool: t, id: String(t.id ?? t.name), key: ["dqlStatement", "dqlQuery", "dqlQueryString", "dql", "query", "statement"].find((k) => p[k]) ?? Object.keys(p).find((k) => /dql|query/i.test(k)) ?? "dqlStatement", limit: p.recordLimit ? "recordLimit" : p.maxResultRecords ? "maxResultRecords" : null }; });
  const named = prefer && all.filter((x) => x.id.toLowerCase().includes(String(prefer).toLowerCase())); return named?.length ? named : all;
}
// cut: the search stopped at the cap, so what it found is only a part. The server says it, or the bytes read do.
export async function readLogs(one, dql, context, { limit = 200, timeoutMs = 120_000, maxGB = DEFAULT_GB } = {}) {
  const no = dqlProblem(dql, { maxGB }); if (no) throw new Error(no);
  let timer; const late = new Promise((_, bad) => { timer = setTimeout(() => bad(new Error(`${one.id} non ha risposto in ${Math.round(timeoutMs / 1000)} secondi. Se opencode ti sta chiedendo un permesso, rispondi lì e riprova.`)), timeoutMs); });
  try {
    const r = await Promise.race([one.tool.execute({ [one.key]: dql, ...(one.limit ? { [one.limit]: limit } : {}) }, context), late]), said = [].concat(r?.content ?? r ?? []).map((c) => (typeof c === "string" ? c : c?.text ?? "")).join("\n");
    if (r?.isError) throw new Error(clip(said, 300)); const gb = Number(said.match(/Scanned Bytes:\**\s*([\d.,]+)\s*GB/i)?.[1]?.replace(",", ".")) || undefined;
    const cut = gb >= maxGB * 0.95 || /scan[\s_-]?limit[^\n]{0,80}(reach|exceed|hit|stop)|(reach|exceed|hit|stop)[^\n]{0,80}scan[\s_-]?limit/i.test(said.replace(/```json[\s\S]*?```/g, "")) || undefined;
    if (/\(0 records\)|no records|No Data/i.test(said) && !/```json/.test(said)) return { rows: [], gb, cut };
    return { rows: tableOf(r).rows, gb, cut };
  } finally { clearTimeout(timer); }
}
// The same error counts once: same exception at the same line of ours, or the same words
const HEAD = /^[\d\-T:.,Z+\s[\]]*(?:\b(?:ERROR|SEVERE|FATAL|CRITICAL)\b)?[\s:\]-]*/;
const plainLine = (s) => tidy(String(s).split("\n")[0].replace(HEAD, "")).replace(/'[^']*'|"[^"]*"/g, "«…»").replace(/\d+/g, "#").trim().slice(0, 160);
export function groupErrors(rows, own = () => true) {
  const by = new Map();
  for (const r of rows) {
    const low = Object.fromEntries(Object.entries(r).map(([k, v]) => [k.toLowerCase(), v])), content = String(low.content ?? low.message ?? ""), s = parseStack([content, low.stack ?? ""].join("\n")), top = s.frames.find(own) ?? s.frames[0];
    const key = s.name ? `${s.name}|${top ? `${top.path}:${top.method}` : plainLine(s.message)}` : plainLine(content), at = String(low.timestamp ?? ""), g = by.get(key) ?? by.set(key, { n: 0, first: at, last: at, services: new Set(), name: s.name, message: tidy(clip(s.message || content.split("\n")[0].replace(HEAD, ""), 240)), frames: s.frames.slice(0, 40), trace: low.trace_id || undefined }).get(key);
    g.n++; if (at && at < g.first) g.first = at; if (at > g.last) g.last = at; if (low.service) g.services.add(String(low.service)); if (!g.frames.length && s.frames.length) g.frames = s.frames.slice(0, 40);
  }
  return [...by.values()].map((g) => ({ ...g, services: [...g.services].slice(0, 4) })).sort((a, b) => b.n - a.n);
}

// → { groups: [{ name, message, n, first, last, services, places }], dql, via, gb } · { choose } · { none }
export async function findErrors(root, { stack, text, service, hours, front, via }, { tools, context, prefer, maxGB, timeoutMs } = {}) {
  if (stack) { const s = parseStack(stack); return { pasted: true, groups: [{ name: s.name, message: tidy(clip(s.message, 240)), outer: s.outer, n: 1, services: [], places: await locate(root, s.frames) }] }; }
  const list = logTools(tools, prefer); if (!list.length) return { none: "Dynatrace" };
  const one = via ? list.find((x) => x.id === via) : list.length === 1 ? list[0] : null; if (!one) return { choose: list.map((x) => x.id) };
  const dql = errorsQuery({ text, service, hours, front, maxGB }), { rows, gb, cut } = await readLogs(one, dql, context, { timeoutMs, maxGB: capGB(maxGB) }), all = groupErrors(rows), groups = [];
  for (const g of all.slice(0, 8)) { const { frames, ...x } = g; groups.push({ ...x, places: await locate(root, frames, { max: 2 }) }); }
  return { groups, more: Math.max(0, all.length - groups.length), read: rows.length, full: rows.length >= 200 || undefined, dql, via: one.id, gb, cut, maxGB: capGB(maxGB), hours: Number(hours) > 0 ? Number(hours) : 24 };
}
export function formatLogs(r) {
  if (r.none) return "No Dynatrace MCP server in opencode: ask the user to paste the stack trace.";
  if (r.choose) return `More than one connection: ${r.choose.join(", ")}. Ask the user which one, then call again with via.`;
  const cut = r.cut ? `The search stopped at the cap of ${r.maxGB} GB: this is only a part of the last ${r.hours} hours. Ask for fewer hours (0.5 is half an hour) around the moment of the error, do not widen, and say it in look.open.` : "";
  if (!r.groups.length) return cut || `No errors found in the last ${r.hours} hours. Widen hours, or change text or service.`;
  return [r.pasted ? "Pasted stack trace:" : `${r.read} log lines, ${r.groups.length + r.more} different errors, last ${r.hours} h${r.full ? " (only the latest 200 lines: narrow it)" : ""}${r.gb ? `, ${r.gb} GB read` : ""}`, ...(cut ? [cut] : []),
    ...r.groups.map((g, i) => [`${i + 1}. ${g.name ?? "error"}: ${g.message}${r.pasted ? "" : ` · ${g.n} times, last ${g.last}${g.services.length ? ` · ${g.services.join(", ")}` : ""}`}`, ...g.places.map((p) => `   ${p.repo}/${p.file}:${p.line} in ${p.method}${p.moved ? " (the line moved since that version)" : ""}${p.last ? ` · last change ${p.last.date} ${p.last.sha} «${p.last.subject}»` : ""}`), ...(g.places.length ? [] : ["   no line of these repos in the trace"])].join("\n"))].join("\n");
}
