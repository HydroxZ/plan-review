// Plan changes as small operations. Every applied patch makes a new version and keeps the old one.
//
//   { op: "set",    path: "todos/T2/allowedFiles", value: ["src/**"] }
//   { op: "merge",  path: "decisions/D1", value: { status: "approved" } }
//   { op: "add",    collection: "todos", item: { id: "T9", ... } }
//   { op: "remove", collection: "todos", id: "T3" }
import { loadPlan, savePlan, updateState } from "./store.mjs";
import { validatePlan, formatErrors } from "./validate.mjs";
import { buildPacket, packetHash } from "./packet.mjs";
import { now, clip } from "./util.mjs";
import { writeData } from "./dml.mjs";
import { isApproved, stamp } from "./approval.mjs";

export function applyOps(plan, ops) {
  const next = structuredClone(plan);
  for (const op of ops) {
    if (/^\/?(id|version|history|approval)(\/|$)|^\/?questions\/[^/]+\/(answer|undo|at)$/.test(String(op.path ?? op.collection ?? ""))) throw new Error(`"${op.path ?? op.collection}" non si modifica con una patch`);
    if (op.op === "add") {
      next[op.collection] ??= [];
      if (next[op.collection].some((x) => x.id === op.item?.id)) throw new Error(`${op.collection}/${op.item?.id} esiste già`);
      next[op.collection].push(op.item);
    } else if (op.op === "remove") {
      const list = next[op.collection] ?? [];
      const i = list.findIndex((x) => x.id === op.id);
      if (i === -1) throw new Error(`${op.collection}/${op.id} non trovato`);
      list.splice(i, 1);
    } else if (op.op === "set" || op.op === "merge") {
      const { parent, key } = resolve(next, op.path);
      if (op.op === "merge") parent[key] = { ...(parent[key] ?? {}), ...op.value };
      else if (op.value === undefined || op.value === null) delete parent[key];
      else parent[key] = op.value;
    } else throw new Error(`operazione sconosciuta: ${op.op}`);
  }
  return next;
}

// "todos/T2/doneWhen" → the todos item with id T2, field doneWhen.
function resolve(obj, path) {
  const parts = String(path).split("/").filter(Boolean);
  if (!parts.length) throw new Error("path vuoto");
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (Array.isArray(cur)) {
      const item = cur.find((x) => x.id === p) ?? cur[Number(p)];
      if (!item) throw new Error(`${parts.slice(0, i + 1).join("/")} non trovato`);
      cur = item;
    } else {
      if (cur[p] === undefined) cur[p] = {};
      cur = cur[p];
    }
  }
  const key = parts.at(-1);
  if (Array.isArray(cur)) {
    const idx = cur.findIndex((x) => x.id === key);
    if (idx === -1) throw new Error(`${path} non trovato`);
    return { parent: cur, key: idx };
  }
  return { parent: cur, key };
}

export function describeOp(op) {
  if (op.op === "add") return `+ ${op.collection}/${op.item?.id}`;
  if (op.op === "remove") return `− ${op.collection}/${op.id}`;
  const v = JSON.stringify(op.value);
  return `${op.op === "merge" ? "≈" : "="} ${op.path}: ${v.length > 80 ? v.slice(0, 79) + "…" : v}`;
}

// Old and new text of each change, short, for the version line in the page.
function changesOf(plan, next, ops) {
  const show = (v) => (v === undefined ? null : clip(typeof v === "string" ? v : JSON.stringify(v), 240));
  const at = (p, path) => { try { const { parent, key } = resolve(structuredClone(p), path); return parent[key]; } catch { return undefined; } };
  return ops.slice(0, 20).map((op) => {
    if (op.op === "add") return { path: `${op.collection}/${op.item?.id}`, before: null, after: show(op.item?.text ?? op.item?.title ?? op.item) };
    if (op.op === "remove") { const x = at(plan, `${op.collection}/${op.id}`); return { path: `${op.collection}/${op.id}`, before: show(x?.text ?? x?.title ?? x), after: null }; }
    const only = (v) => (op.op === "merge" && v && typeof v === "object" ? Object.fromEntries(Object.keys(op.value ?? {}).map((k) => [k, v[k]])) : v);
    return { path: op.path, before: show(only(at(plan, op.path))), after: show(only(at(next, op.path))) };
  });
}

// Loads, applies, validates, saves as version N+1 and updates the runtime state.
// byUser: the user made this change in the page, so an approval already given stays valid.
export function patchPlan(root, id, ops, { by = "user", reason = "", byUser = false } = {}) {
  if (!ops?.length) throw new Error("nessuna modifica");
  const plan = loadPlan(root, id);
  const next = applyOps(plan, ops);
  // An approval given in the page is the user's own choice, not a template default.
  if (byUser) for (const op of ops) { const m = /^\/?decisions\/([^/]+)\/status$/.exec(op.path ?? ""); if (m) { const d = next.decisions.find((x) => x.id === m[1]); if (d) d.approvedBy = "user"; } }
  return commitPlan(root, plan, next, { by, reason, byUser, ops: ops.map(describeOp), changes: changesOf(plan, next, ops) });
}

// Validates and saves a changed plan as the next version.
export function commitPlan(root, plan, next, { by = "user", reason = "", byUser = false, ops = [], changes = [] } = {}) {
  const check = validatePlan(next);
  if (!check.ok) {
    const e = new Error(`Modifica rifiutata: il piano non sarebbe valido\n${formatErrors(check)}`);
    e.validation = check;
    throw e;
  }
  next.version = (plan.version ?? 1) + 1;
  next.history = [...(plan.history ?? []), { version: next.version, at: now(), by, reason, ops, changes }];
  if (byUser && isApproved(plan)) next.approval = stamp(next, by);
  savePlan(root, next);
  const effects = refreshAfterChange(root, next);
  writeData(root, next.id);
  return { plan: next, effects };
}

// After any change: work whose packet changed must run again; nothing else does.
export function refreshAfterChange(root, plan) {
  const effects = { stale: [], reset: [], removed: [] };
  const ids = new Set((plan.todos ?? []).map((t) => t.id));
  updateState(root, plan.id, (s) => {
    for (const [todoId, ts] of Object.entries(s.todos)) {
      if (!ids.has(todoId)) { if (ts.status !== "removed") { ts.status = "removed"; effects.removed.push(todoId); } continue; }
      const h = packetHash(buildPacket(plan, todoId));
      if (ts.packetHash === h) continue;
      if (ts.status === "done") { ts.status = "stale"; effects.stale.push(todoId); }
      else if (["failed", "blocked"].includes(ts.status)) {
        Object.assign(ts, { status: "pending", attempts: 0, failure: undefined, blocked: undefined });
        effects.reset.push(todoId);
      }
    }
  });
  return effects;
}

export function currentHashes(plan) {
  return Object.fromEntries((plan.todos ?? []).map((t) => [t.id, packetHash(buildPacket(plan, t.id))]));
}

