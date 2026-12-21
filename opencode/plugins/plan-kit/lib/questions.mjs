// Questions in plain words instead of technical decisions. The user answers in the page; the answer changes the
// plan by code: template plans are rebuilt with the new parameter, keeping what was edited after the template.
//
// plan.questions: [{ id, text, decision: "D1", options: [{ label, effect, recommended, set, ask, ops }], answer, at }]
//   set: template parameters · ask: { param, label } a value typed by the user · ops: patch operations (plans without template)
// A proposed decision without a question becomes one by itself (id = the decision's id).
import { loadPlan } from "./store.mjs";
import { applyOps, commitPlan } from "./patch.mjs";
import { instantiate, loadTemplate, evalCond } from "./template.mjs";
import { loadStack } from "./stack.mjs";
import { now, stableJson, byId } from "./util.mjs";

const eq = (a, b) => stableJson(a ?? null) === stableJson(b ?? null);
const matches = (set, params) => !!set && Object.entries(set).every(([k, v]) => params?.[k] === v);

export function questionsOf(plan) {
  const own = (plan.questions ?? []).map((q) => {
    const found = q.answer ?? q.options.findIndex((o) => matches(o.set, plan.template?.params));
    const pick = found >= 0 ? found : Math.max(0, q.options.findIndex((o) => o.recommended));
    const o = q.options[pick];
    return { id: q.id, text: q.text, detail: q.detail, decision: q.decision, open: q.answer === undefined, pick, value: o?.ask ? plan.template?.params?.[o.ask.param] ?? "" : undefined,
      options: q.options.map(({ label, effect, recommended, ask }) => ({ label, effect, recommended, ask })) };
  });
  const asked = new Set(own.map((q) => q.decision));
  const rest = (plan.decisions ?? []).filter((d) => !asked.has(d.id) && ((d.status ?? "proposed") === "proposed" || (d.status === "approved" && d.approvedBy === "user"))).map((d) => ({
    id: d.id, text: d.title, detail: d.why, decision: d.id, open: d.status !== "approved", pick: 0,
    options: [{ label: "Sì, va bene così", effect: d.rejected ? `Scartata: ${d.rejected}` : "" }, { label: "No, proponimi un'alternativa", effect: "Un agente ne prepara una e te la mostra qui.", alt: true }],
  }));
  return [...own, ...rest];
}

// ---------- rebuild from the template
function prune(tpl, params, stack) {
  const p = { ...params };
  for (let again = true; again;) {
    again = false;
    for (const d of tpl.params ?? []) if (d.if && p[d.id] !== undefined && !evalCond(d.if, { ...p, stack })) { delete p[d.id]; again = true; }
  }
  return p;
}
const LISTS = ["acceptance", "constraints", "decisions", "contracts", "todos", "tests", "rules", "assumptions", "evidence"];

// Three-way merge: old template output, new template output, the plan as it is now.
function mergeItem(old, cur, next, path, clashes) {
  const out = {};
  for (const k of new Set([...Object.keys(next), ...Object.keys(cur)])) {
    if (eq(cur[k], old[k])) out[k] = next[k];
    else if (eq(next[k], old[k])) out[k] = cur[k];
    else if (Array.isArray(next[k]) && Array.isArray(cur[k])) out[k] = [...next[k], ...cur[k].filter((x) => ![...(old[k] ?? []), ...next[k]].some((y) => eq(x, y)))];
    else { out[k] = next[k]; if (!eq(cur[k], next[k])) clashes.push(`${path}/${k}`); }
    if (out[k] === undefined) delete out[k];
  }
  return out;
}
export function rebuild(root, plan, set) {
  const tpl = loadTemplate(root, plan.template.id), stack = loadStack(root);
  const make = (params) => {
    const r = instantiate(root, tpl.id, { id: plan.id, params: prune(tpl, params, stack) });
    if (r.missing) throw new Error(`Manca: ${r.missing.map((m) => m.label).join(", ")}`);
    return r.plan;
  };
  const old = make(plan.template.params), next = make({ ...plan.template.params, ...set });
  const out = structuredClone(plan), clashes = [];
  for (const k of ["title", "why", "risk"]) if (eq(plan[k], old[k])) out[k] = next[k];
  for (const k of ["repos", "impact", "finalChecks", "anchors", "screens"]) if (eq(plan[k], old[k]) || k === "repos") { if (next[k] === undefined) delete out[k]; else out[k] = k === "repos" ? { ...next[k], ...Object.fromEntries(Object.entries(plan.repos).filter(([r]) => r in next.repos || !(r in old.repos))) } : next[k]; }
  for (const c of LISTS) {
    const was = old[c] ?? [], cur = plan[c] ?? [], will = next[c] ?? [];
    const items = will.filter((n) => byId(cur, n.id) || !byId(was, n.id)).map((n) => {
      const o = byId(was, n.id), x = byId(cur, n.id);
      if (!x) return n;
      if (c === "decisions") return o && o.title === n.title ? { ...n, ...x } : n; // another choice: nothing approved carries over
      return mergeItem(o ?? {}, x, n, `${c}/${n.id}`, clashes);
    });
    out[c] = [...items, ...cur.filter((x) => !byId(was, x.id) && !byId(will, x.id))];
  }
  out.template = { ...plan.template, params: next.template.params };
  // Answered questions stay visible, so an answer can be changed later.
  const kept = (plan.questions ?? []).filter((q) => q.answer !== undefined || byId(next.questions, q.id));
  out.questions = [...kept, ...(next.questions ?? []).filter((q) => !byId(kept, q.id))].sort((a, b) => a.id.localeCompare(b.id, "it", { numeric: true }));
  if (clashes.length) {
    const id = "RIC1", text = `Dopo la risposta il template ha riscritto testi modificati a mano, ricontrollali: ${clashes.join(", ")}`;
    out.assumptions = [...(out.assumptions ?? []).filter((a) => a.id !== id), { id, kind: "check", text }];
  }
  return out;
}

// Undo of a list of ops, so another answer can start from the plan as it was.
function inverse(plan, ops) {
  const out = [];
  let cur = plan;
  for (const op of ops) {
    if (op.op === "add") out.unshift({ op: "remove", collection: op.collection, id: op.item.id });
    else if (op.op === "remove") out.unshift({ op: "add", collection: op.collection, item: byId(cur[op.collection], op.id) });
    else {
      const v = String(op.path).split("/").filter(Boolean).reduce((o, k) => (Array.isArray(o) ? byId(o, k) : o?.[k]), cur);
      out.unshift({ op: "set", path: op.path, value: v ?? null });
    }
    cur = applyOps(cur, [op]);
  }
  return out;
}

// Only the page (or the CLI) calls this: the answers belong to the user.
export function answerQuestion(root, id, qid, option, { value } = {}) {
  const plan = loadPlan(root, id);
  const view = byId(questionsOf(plan), qid);
  if (!view) throw new Error(`Domanda ${qid} non trovata`);
  if (!Number.isInteger(option) || !view.options[option]) throw new Error("Risposta sconosciuta");
  const q = byId(plan.questions, qid);
  let next = plan, label = view.options[option].label;
  if (!q) {
    if (option !== 0) throw new Error("Per un'alternativa serve un agente");
    next = structuredClone(plan);
  } else {
    const o = q.options[option], set = { ...(o.set ?? {}) };
    if (o.ask) {
      const v = String(value ?? "").trim();
      if (!v) throw new Error(`Scrivi: ${o.ask.label}`);
      set[o.ask.param] = v; label += ` (${v})`;
    }
    if (q.undo?.length) next = applyOps(next, q.undo);
    if (Object.keys(set).length && plan.template) next = rebuild(root, next, set);
    else next = structuredClone(next);
    const undo = o.ops?.length ? inverse(next, o.ops) : undefined;
    if (o.ops?.length) next = applyOps(next, o.ops);
    const nq = byId(next.questions, qid);
    nq.answer = option; nq.at = now();
    if (undo) nq.undo = undo; else delete nq.undo;
  }
  const d = byId(next.decisions, view.decision);
  if (d && d.status !== "approved") Object.assign(d, { status: "approved", approvedBy: "user" });
  if (eq(next.decisions, plan.decisions) && eq(next.questions?.map((x) => [x.id, x.answer]), plan.questions?.map((x) => [x.id, x.answer])) && eq(next.template, plan.template)) return { plan, effects: { stale: [], reset: [], removed: [] } };
  const texts = (p) => Object.fromEntries(["decisions", "contracts"].flatMap((c) => (p[c] ?? []).map((x) => [`${c}/${x.id}`, x.title && c === "decisions" ? x.title : x.body])));
  const a = texts(plan), b = texts(next);
  const changes = [{ path: view.text, before: null, after: label }, ...[...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).map((k) => ({ path: k, before: a[k] ?? null, after: b[k] ?? null }))];
  return commitPlan(root, plan, next, { by: "user", byUser: true, reason: `${view.text} → ${label}`, ops: [`risposta ${qid}: ${label}`], changes });
}
