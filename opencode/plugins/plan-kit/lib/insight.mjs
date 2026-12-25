// Things plan-kit works out for the reader from what it already has: what changes on a screen, risky files,
// template ideas from the history. No AI in here.
import fs from "node:fs";
import path from "node:path";
import { loadHistory, categoriesOf } from "./history.mjs";
import { tokens } from "./words.mjs";
import { listTemplates } from "./template.mjs";
import { writeJson, matchesAny } from "./util.mjs";

// ---------------- what changes on the screens: the page says it in words
// plan.screens: [{ id, title, items: [{ kind: field|button|alert|modal|text, label, was, state: same|new|changed|removed, note }] }]
export function screensOf(plan) {
  if (plan.screens?.length) return plan.screens;
  const p = plan.template?.params;
  if (!p?.screen || p.layers === "solo-be") return [];
  const rest = { kind: "field", label: "altri campi", state: "same" };
  const one = (...items) => [{ id: "S1", title: p.screen, sketch: true, items }];
  switch (plan.template.id) {
    case "campo": return one(rest, { kind: "field", label: p.label, state: "new", required: p.required === "sì", note: p.type }, { kind: "button", label: "Salva", state: "same" });
    case "obbligatorieta": return one(rest, { kind: "field", label: p.label, state: "changed", required: p.direction === "diventa obbligatorio", note: p.direction }, { kind: "button", label: "Salva", state: "same" });
    case "alert": {
      const a = { kind: "alert", label: p.message, state: "new", note: p.placement };
      return p.placement === "in cima alla pagina" ? one(a, rest) : one(rest, a);
    }
    case "modale": return one(rest, { kind: "button", label: p.trigger, state: "same" }, { kind: "modal", label: p.title, state: "new", note: [p.body, p.confirmLabel].filter(Boolean).join(" · ") });
    case "stato": return p.screen ? one(rest, { kind: "field", label: p.label, state: "changed", note: `si può scegliere anche «${p.valueLabel}»` }, { kind: "button", label: "Salva", state: "same" }) : [];
    case "colonna": return one(...(p.what !== "colonna" ? [{ kind: "field", label: `Filtro: ${p.label}`, state: "new" }] : []), { kind: "list", label: p.screen, state: "same", columns: [{ label: "…" }, { label: "…" }, ...(p.what !== "filtro" ? [{ label: p.label, state: "new" }] : []), { label: "…" }] }, ...(p.inExport === "sì" ? [{ kind: "button", label: "Esporta", state: "changed", note: `nel file c'è anche «${p.label}»` }] : []));
    default: return [];
  }
}

// ---------------- risky files: often changed, often fixed, often commented on in review
const FIX = /\b(fix|bug|hotfix|corre\w+|errore|regressione|anomalia)\b/i;
export function riskMap(root, plan, { limit = 10 } = {}) {
  const h = loadHistory(root);
  if (!h) return null;
  const globs = {};
  for (const t of plan.todos ?? []) (globs[t.repo] ??= []).push(...(t.allowedFiles ?? []));
  const files = new Map();
  for (const c of h.cases) {
    const fix = FIX.test(c.title ?? "") || c.workItem?.type === "Bug";
    for (const x of c.commits ?? []) for (const f of x.files) {
      if (!globs[x.repo] || !matchesAny(f, globs[x.repo])) continue;
      const k = `${x.repo}/${f}`;
      const e = files.get(k) ?? { repo: x.repo, file: f, changes: 0, fixes: 0, reviews: 0 };
      e.changes++; if (fix) e.fixes++;
      e.reviews += (c.reviews ?? []).filter((r) => r.repo === x.repo && r.file === path.basename(f)).length;
      files.set(k, e);
    }
  }
  return [...files.values()].map((e) => ({ ...e, score: e.changes + 3 * e.fixes + 2 * e.reviews })).filter((e) => e.fixes || e.reviews || e.changes > 1)
    .sort((a, b) => b.score - a.score).slice(0, limit);
}

// ---------------- template ideas: groups of past changes no template covers
export function templateIdeas(root, { min = 3 } = {}) {
  const h = loadHistory(root);
  if (!h) return null;
  const todo = h.cases.filter((c) => c.source !== "plan" && !c.kinds?.length && c.commits?.length)
    .map((c) => ({ c, cats: new Set(c.commits.flatMap((x) => x.files.flatMap(categoriesOf))), words: new Set(tokens(c.title)) })).filter((x) => x.cats.size);
  const groups = [];
  const jac = (a, b) => { const i = [...a].filter((x) => b.has(x)).length; return i / (a.size + b.size - i); };
  for (const x of todo) {
    const g = groups.find((q) => jac(q.items[0].cats, x.cats) >= 0.6 && [...x.words].some((w) => q.items[0].words.has(w)));
    if (g) g.items.push(x); else groups.push({ items: [x] });
  }
  return groups.filter((g) => g.items.length >= min).sort((a, b) => b.items.length - a.items.length).slice(0, 5).map(({ items }) => {
    const n = items.length, cats = {}, words = {};
    for (const i of items) { for (const k of i.cats) cats[k] = (cats[k] ?? 0) + 1; for (const w of i.words) words[w] = (words[w] ?? 0) + 1; }
    const often = (m) => Object.entries(m).filter(([, v]) => v / n >= 0.6).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}/${n}`);
    return { count: n, touches: often(cats), words: often(words), cases: items.slice(0, 4).map(({ c }) => ({ ticket: c.ticket, title: c.title, date: c.date, commits: c.commits.slice(0, 3).map((x) => `${x.repo}@${x.sha.slice(0, 9)}`) })) };
  });
}

// Saves a template an agent wrote, after checks that need no AI.
export function saveTemplate(root, tpl) {
  const e = [];
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(tpl?.id ?? "")) e.push("id: minuscole, numeri e trattini");
  if (listTemplates(root).some((t) => t.id === tpl?.id && t.source !== "team")) e.push(`id: ${tpl.id} è un template di plan-kit, scegli un altro nome`);
  for (const k of ["title", "description"]) if (!tpl?.[k]) e.push(`manca ${k}`);
  if (!Array.isArray(tpl?.params) || tpl.params.some((p) => !p.id || !p.label)) e.push("params: lista di { id, label }");
  if (!tpl?.plan?.title || !tpl.plan.todos?.length) e.push("plan: servono title e todos");
  for (const t of tpl?.plan?.todos ?? []) if (!t.id || !["be", "fe"].includes(t.repo) || !t.text || !t.allowedFiles?.length) e.push(`todos/${t.id ?? "?"}: servono id, repo (be|fe), text, allowedFiles`);
  if (!e.length) {
    const known = new Set([...tpl.params.map((p) => p.id), ...Object.keys(tpl.derive ?? {}), "beRepo", "feRepo"]);
    for (const m of JSON.stringify(tpl.plan).matchAll(/\{\{\s*([\w.]+)/g)) if (!/^(be|fe)\./.test(m[1]) && !known.has(m[1])) e.push(`segnaposto sconosciuto {{${m[1]}}}`);
  }
  if (e.length) throw new Error([...new Set(e)].join("\n"));
  const f = path.join(root, ".plans", "templates", `${tpl.id}.json`);
  writeJson(f, tpl);
  return f;
}
