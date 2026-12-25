// «Il referto»: how plan-kit is doing on this PC, to read and, if the user wants, to send to who looks after it.
// Built from counts only: no code, no names of files, repos, people or tickets, no data. What cannot be said without them is not said.
//   reportData(root, { days, about }) → { lines, parts: [{ title, note, head, rows }] } · reportText(data) → the same thing to copy
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listPlans, loadPlan, loadState, plansDir } from "./store.mjs";
import { ledgerSince } from "./ledger.mjs";
import { roundTokens, usageView } from "./usage.mjs";
import { loadStack } from "./stack.mjs";
import { readJson } from "./util.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)), secs = (ms) => (ms == null ? "–" : ms < 9500 ? `${(ms / 1000).toFixed(1).replace(".", ",")} s` : ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`), pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : "–"), many = (n, one, more) => `${n} ${n === 1 ? one : more}`, SIDE = { be: "backend", fe: "frontend", fullstack: "backend e frontend" }, KIND = { worker: "passi", check: "verifiche", fix: "correzioni", alt: "correzioni", comment: "commenti", show: "schizzi", pr: "PR", plan: "piano" };
// opencode's own name of a tool, in plain words
const TOOL = { read: "file letti interi", plan_file: "parti di file", grep: "ricerche nel codice", glob: "ricerche di file", shell: "comandi", bash: "comandi", edit: "modifiche", write: "file nuovi", patch: "modifiche", plan_report: "controlli e passo dopo", plan_get: "pezzi del piano", plan_pr: "codice delle PR" };
// Names everybody knows; a rule or a goal of the team has a name of its own and is only counted
const OWN = /^(TS\d+|test|prettier|(@typescript-eslint|react|react-hooks|react-refresh|jsx-a11y|import|import-x|unused-imports|prettier|testing-library|@tanstack\/query|jest|vitest|storybook)\/[a-z-]+|no-[a-z-]+|eqeqeq|prefer-[a-z-]+|(Missing|Unused|Redundant|Avoid|Final|Hidden|Line|Method|Parameter|Need|Empty|Whitespace|Indentation|Import|Custom|Magic|Naming|Javadoc|Member|Local|Constant|Type|Left|Right|Newline|Operator|Generic|Paren|Upper|Array|Design|Simplify|Inner|Multiple|One|Illegal|Declaration|Visibility|Boolean|Cyclomatic|NPath|Nested|Return|String|Equals|Covariant|Modifier|Regexp|File|Todo)\w*)$/;

export function reportData(root, { days = 30, about = {} } = {}) {
  const led = ledgerSince(root, days), from = Date.now() - days * 864e5, parts = [], lines = [], use = new Map(), steps = { n: 0, first: 0, later: 0, failed: 0, blocked: 0, ms: [], tokens: [] }; let plans = 0, total = 0;
  for (const id of listPlans(root)) try {
    const plan = loadPlan(root, id), st = loadState(root, id), when = Date.parse(st.execution?.startedAt ?? plan.history?.at(-1)?.at ?? 0); if (!(when >= from)) continue; plans++; const u = usageView(root, plan, st);
    for (const g of u?.groups ?? []) { const x = use.get(g.name) ?? { n: 0, input: 0, output: 0, cache: 0 }; for (const k of ["n", "input", "output", "cache"]) x[k] += g[k] ?? 0; use.set(g.name, x); total += g.sum; }
    for (const t of plan.todos ?? []) { const s = st.todos?.[t.id]; if (!s || ["pending", "skipped", "running"].includes(s.status ?? "pending")) continue; steps.n++; if (s.status === "failed") steps.failed++; else if (s.status === "blocked") steps.blocked++; else if (s.fails) steps.later++; else steps.first++; if (s.startedAt && s.finishedAt) steps.ms.push(Date.parse(s.finishedAt) - Date.parse(s.startedAt)); const sum = u?.steps?.[t.id]?.sum; if (sum) steps.tokens.push(sum); }
  } catch { /* a plan that cannot be read does not count */ }
  const mid = (l) => (l.length ? [...l].sort((a, b) => a - b)[l.length >> 1] : null), T = (c) => Math.round(c / 3.6);
  lines.push(plans ? `${many(plans, "piano", "piani")} negli ultimi ${days} giorni, ${many(steps.n, "passo", "passi")}.` : `Nessun piano negli ultimi ${days} giorni.`);

  if (use.size) { const rows = [...use].map(([name, x]) => [name, x.n, roundTokens(x.input), roundTokens(x.cache), roundTokens(x.output), pct(x.input + x.output + x.cache, total)]).sort((a, b) => parseInt(b[5]) - parseInt(a[5])); lines.push(`I token vanno soprattutto in «${rows[0][0].toLowerCase()}» (${rows[0][5]}).`); parts.push({ title: "Dove vanno i token", head: ["", "Sessioni", "Letti", "Dalla memoria", "Scritti", "Quota"], rows }); }
  if (steps.n) { parts.push({ title: "I passi", head: ["", "Quanti"], rows: [["Fatti al primo colpo", `${steps.first} (${pct(steps.first, steps.n)})`], ["Fatti dopo una correzione", steps.later], ["Non riusciti", steps.failed], ["In attesa di una risposta", steps.blocked], ["Durata di un passo, a metà classifica", secs(mid(steps.ms))], ["Token di un passo, a metà classifica", steps.tokens.length ? roundTokens(mid(steps.tokens)).replace(/ di$/, "") : "–"], ["Modifiche mandate insieme al report", led.counts["modifiche nel report"] ?? 0], ["Di queste, da rifare perché il testo non combaciava", led.counts["modifiche da rifare"] ?? 0]] }); if (steps.first / steps.n < 0.6 && steps.n > 4) lines.push(`Solo ${pct(steps.first, steps.n)} dei passi va bene al primo colpo.`); }

  const by = new Map(); let read = 0, waste = 0, again = 0;
  for (const [k, x] of Object.entries(led.tools)) { const [kind, tool] = k.split("|"), key = `${TOOL[tool] ?? tool.replace(/_/g, " ")}|${KIND[kind] ?? "altro"}`, y = by.get(key) ?? { n: 0, back: 0, sent: 0, again: 0 }; y.n += x.n; y.back += x.back ?? 0; y.sent += x.sent ?? 0; y.again += x.again ?? 0; by.set(key, y); read += x.back ?? 0; waste += x.waste ?? 0; again += x.again ?? 0; }
  if (by.size) { const rows = [...by].sort((a, b) => b[1].back + b[1].sent - a[1].back - a[1].sent).slice(0, 14).map(([k, x]) => [k.split("|")[0], k.split("|")[1], x.n, roundTokens(T(x.back)), roundTokens(T(x.sent)), pct(x.back, read)]); parts.push({ title: "Cosa riempie la memoria degli agenti", note: "Stima dai caratteri: quello che ogni strumento ha riportato, e quello che l'agente ha scritto per usarlo.", head: ["Strumento", "Dove", "Volte", "Riportati", "Scritti", "Quota"], rows }); if (again) lines.push(`Un file già letto è stato riletto ${again === 1 ? "una volta" : `${again} volte`} (circa ${roundTokens(T(waste)).replace(/ di$/, "")} token).`); }

  const checks = Object.entries(led.checks).map(([k, x]) => { const [w, tool] = k.split("|"); return { w: SIDE[w] ?? "altro", tool: tool === "altro" ? "altri comandi" : /^(maven|gradle) /.test(tool) && !/^\w+ (clean |test-compile |compile |test |verify |install |package |build |check |compileJava |checkstyle:check |spotless:check |liquibase:\w+ )+$/.test(`${tool} `) ? `${tool.split(" ")[0]} altro` : tool, ...x }; }).sort((a, b) => b.ms - a.ms);
  if (checks.length) { parts.push({ title: "I controlli", head: ["Controllo", "Dove", "Volte", "Non passati", "In media", "Il più lungo"], rows: checks.slice(0, 16).map((x) => [x.tool, x.w, x.n, x.bad ? `${x.bad} (${pct(x.bad, x.n)})` : 0, secs(x.ms / x.n), secs(x.max)]) }); const worst = [...checks].filter((x) => x.bad).sort((a, b) => b.bad - a.bad)[0], slow = [...checks].sort((a, b) => b.ms / b.n - a.ms / a.n)[0]; if (worst) lines.push(`Il controllo che non passa più spesso è ${worst.tool}: ${worst.bad} volte su ${worst.n}.`); if (slow.ms / slow.n > 20_000) lines.push(`Il più lento è ${slow.tool}, ${secs(slow.ms / slow.n)} in media.`); }
  const codes = new Map(); for (const [c, n] of Object.entries(led.codes)) { const k = c === "test" ? "un test" : OWN.test(c) ? c : "regole vostre"; codes.set(k, (codes.get(k) ?? 0) + n); }
  if (codes.size) parts.push({ title: "Gli errori più frequenti", head: ["Errore", "Volte"], rows: [...codes].sort((a, b) => b[1] - a[1]).slice(0, 12) });

  const stack = loadStack(root), repos = Object.values(stack.repos ?? {}), big = (n) => (n > 5000 ? "più di 5000 file" : n > 1000 ? "1000-5000 file" : n > 200 ? "200-1000 file" : "meno di 200 file"); let version = "?"; try { version = readJson(path.join(HERE, "..", "package.json")).version; } catch { /* idem */ }
  parts.push({ title: "Questo PC", head: ["", ""], rows: [["plan-kit", version], ["opencode", about.opencode ?? "–"], ["Node", process.version], ["Sistema", `${{ win32: "Windows", darwin: "Mac", linux: "Linux" }[process.platform] ?? process.platform} ${os.release().split(".").slice(0, 3).join(".")}`], ["Processori e memoria", `${os.cpus().length}, ${Math.round(os.totalmem() / 2 ** 30)} GB`], ...repos.map((r, i) => [`Repo ${i + 1}`, [SIDE[r.role] ?? r.role ?? "altro", r.be?.buildTool, r.be?.multiModule ? "a moduli" : null, r.fe?.packageManager, r.fe?.unitTest ? (/vitest/.test(r.fe.unitTest) ? "vitest" : "jest") : null, big(r.files ?? 0)].filter(Boolean).join(", ")]), ["Azure", about.azure ?? "–"], ["Database", about.database ?? "–"], ["Dynatrace", about.logs ?? "–"]] });
  if (led.problems.length) { lines.push(led.problems.length === 1 ? "plan-kit ha avuto un errore suo." : `plan-kit ha avuto ${led.problems.length} errori suoi.`); parts.push({ title: "Errori di plan-kit", note: "Il testo è senza percorsi, nomi e numeri.", head: ["Quando", "Punto", "Errore"], rows: led.problems.slice(-12).reverse().map((p) => [p.at.replace("T", " "), [p.line, p.where].filter(Boolean).join(" "), `${p.name}: ${p.text}`]) }); }
  return { at: new Date().toISOString().slice(0, 16).replace("T", " "), days, lines, parts, empty: !plans && !by.size && !checks.length };
}
export function reportText(d) {
  const L = [`Referto di plan-kit, ${d.at} (ultimi ${d.days} giorni)`, "", ...d.lines.map((l) => `- ${l}`)];
  for (const p of d.parts) { const rows = p.rows.map((r) => r.map(String)), w = p.head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length))), row = (r) => `  ${r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(Math.min(w[i], 52)))).join("  ")}`.trimEnd(); L.push("", p.title, ...(p.head.some(Boolean) && p.head.length > 2 ? [row(p.head)] : []), ...rows.map(row)); }
  return `${L.join("\n")}\n`;
}
export function writeReport(root, opts) { const d = reportData(root, opts), file = path.join(plansDir(root), "cache", "referto.txt"); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, reportText(d)); return { data: d, file }; }
