// What a plan costs in tokens: the session that wrote it, the agents of its steps, checks, fixes, comments, sketches.
// opencode gives the total of a session, and a total only grows: the last one of each session stays on disk, so reading
// it twice, or after a restart, never counts it twice. No tokens are spent to count tokens.
import fs from "node:fs";
import path from "node:path";
import { planDir } from "./store.mjs";
import { readJson, writeJson, now } from "./util.mjs";

const KEYS = ["input", "output", "cache", "cost"];
export const usageFile = (root, id) => path.join(planDir(root, id), "usage.json");
export const loadUsage = (root, id) => readJson(usageFile(root, id), { sessions: {} });
const less = (a, b) => Object.fromEntries(KEYS.map((k) => [k, Math.max(0, (a?.[k] ?? 0) - (b?.[k] ?? 0))]));
const plus = (a, b) => Object.fromEntries(KEYS.map((k) => [k, (a?.[k] ?? 0) + (b?.[k] ?? 0)]));
const any = (x) => KEYS.some((k) => x[k] > 0);

function put(root, id, sid, info, change) {
  if (!fs.existsSync(planDir(root, id))) return false; // the plan is not there yet, or no longer
  const u = loadUsage(root, id), old = u.sessions[sid], next = { ...old, ...info, at: now(), used: change(old?.used) };
  if (old && KEYS.every((k) => (old.used?.[k] ?? 0) === next.used[k]) && old.last?.input === next.last?.input) return false;
  u.sessions[sid] = next; writeJson(usageFile(root, id), u); return true;
}
// A session opened by plan-kit: all of it belongs to the plan.
export const recordUsage = (root, id, sid, info, total) => (total ? put(root, id, sid, info, (old) => Object.fromEntries(KEYS.map((k) => [k, Math.max(old?.[k] ?? 0, total[k] ?? 0)]))) : false);

// The user's own session: only the part spent on this plan. It may have done other things before, or go on with another ticket.
export class Meter {
  constructor(root) { this.root = root; this.at = new Map(); } // sessionID → { last, plan, wait, idle, kids: Map(child → last) }
  has(sid) { return this.at.has(sid); }
  planOf(sid) { return this.at.get(sid)?.plan ?? null; }
  // The user wrote /plan: from here on the tokens are of this plan (null: it has no number yet)
  begin(sid, plan, total) {
    const m = this.at.get(sid); if (!total) return;
    if (m && !m.idle && m.plan) this.settle(sid, m.plan, total);
    this.at.set(sid, { last: total, plan: plan ?? null, wait: null, idle: false, kids: new Map() });
  }
  // What was used since the last time goes to the plan; before the plan exists it waits
  settle(sid, plan, total, { idle = false } = {}) {
    if (!total) return false;
    let m = this.at.get(sid);
    if (!m) { const seen = plan && loadUsage(this.root, plan).sessions[sid]; m = { last: seen?.last ?? total, plan: plan ?? null, wait: null, idle: false, kids: new Map() }; this.at.set(sid, m); }
    const used = plus(less(total, m.last), m.wait); m.last = total; m.idle = idle; if (plan) m.plan = String(plan);
    if (!m.plan) { m.wait = used; return false; }
    m.wait = null; return any(used) ? put(this.root, m.plan, sid, { kind: "plan", last: total }, (old) => plus(old, used)) : false;
  }
  // A subagent of a session we follow: its own total, on the same plan
  child(sid, parent, total) {
    const m = this.at.get(parent); if (!m || !total) return false;
    const used = plus(less(total, m.kids.get(sid)?.last), m.kids.get(sid)?.wait), k = { last: total, wait: null }; m.kids.set(sid, k);
    if (!m.plan) { k.wait = used; return false; }
    return any(used) ? put(this.root, m.plan, sid, { kind: "plan", sub: true }, (old) => plus(old, used)) : false;
  }
}

// ---------- for the page
const GROUP = { plan: "Scrivere il piano", worker: "Fare i passi", check: "Verifiche degli agenti", fix: "Correzioni e proposte", alt: "Correzioni e proposte", cover: "Correzioni e proposte", update: "Correzioni e proposte", comment: "Risposte ai commenti", show: "Schizzi dei passi" };
const sumOf = (x) => x.input + x.output + x.cache;
// → { total, groups: [{ name, n, …}], steps: { T1: … } } or null when opencode gives no numbers
export function usageView(root, plan, state) {
  const all = Object.values(loadUsage(root, plan.id).sessions).filter((s) => s.used), steps = {};
  for (const t of plan.todos ?? []) { const u = state.todos?.[t.id]?.usage; if (u) steps[t.id] = { ...u, sum: sumOf(u) }; }
  if (!all.length) { // plans made before this count: at least the steps
    const u = Object.values(steps).reduce(plus, null); if (!u) return null;
    return { partial: true, total: { ...u, sum: sumOf(u) }, groups: [{ name: GROUP.worker, n: Object.keys(steps).length, ...u, sum: sumOf(u) }], steps };
  }
  const groups = new Map();
  for (const s of all) { const name = GROUP[s.kind] ?? "Altro", g = groups.get(name) ?? { name, n: 0, ...plus() }; groups.set(name, { ...g, ...plus(g, s.used), n: g.n + 1 }); }
  const order = [...new Set(Object.values(GROUP)), "Altro"], total = all.map((s) => s.used).reduce(plus, null);
  return { total: { ...total, sum: sumOf(total), sessions: all.length }, groups: [...groups.values()].map((g) => ({ ...g, sum: sumOf(g) })).sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name)), steps };
}
export const roundTokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(".", ",")} milioni di` : n >= 1000 ? `${Math.round(n / 1000)} mila` : String(n));
export function formatUsage(v) {
  if (!v) return "Token non disponibili: questa versione di opencode non li fornisce.";
  const f = (x) => `${roundTokens(x.sum)} token (${roundTokens(x.input)} letti, ${roundTokens(x.output)} scritti, ${roundTokens(x.cache)} dalla cache${x.cost ? `, $${x.cost.toFixed(2)}` : ""})`;
  return [`totale: ${f(v.total)}`, ...v.groups.map((g) => `${g.name}: ${f(g)} · ${g.n} ${g.n === 1 ? "sessione" : "sessioni"}`)].join("\n");
}
