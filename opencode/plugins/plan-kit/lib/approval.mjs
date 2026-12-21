// The user's explicit "yes" to a plan. It covers what the user decides on (goal, criteria, constraints,
// decisions, contracts, scope of each todo), not how a todo is checked: fixing a command needs no new yes.
import { loadPlan, savePlan } from "./store.mjs";
import { hash, now } from "./util.mjs";

export function approvalHash(plan) {
  const pick = (list, keys) => (list ?? []).map((x) => Object.fromEntries(keys.map((k) => [k, x[k] ?? null])));
  return hash({
    title: plan.title, repos: plan.repos,
    acceptance: pick(plan.acceptance, ["id", "text"]),
    constraints: pick(plan.constraints, ["id", "text"]),
    decisions: pick(plan.decisions, ["id", "title", "status"]),
    contracts: pick(plan.contracts, ["id", "body"]),
    todos: pick(plan.todos, ["id", "repo", "text", "allowedFiles", "verifyOnly"]),
  });
}

export const isApproved = (plan) => !!plan.approval && plan.approval.hash === approvalHash(plan);

// null when approved, else the reason to show.
export function approvalProblem(plan) {
  if (isApproved(plan)) return null;
  return plan.approval
    ? `Piano da riapprovare: è cambiato dopo l'ok dato alla v${plan.approval.version}`
    : "Piano da approvare: aprilo e premi «Approva piano»";
}

export const stamp = (plan, by) => ({ version: plan.version, at: now(), by, hash: approvalHash(plan) });

// problems: what else stops the plan (readiness without the approval itself).
export function approvePlan(root, id, { by = "user", problems = [] } = {}) {
  const plan = loadPlan(root, id);
  if (problems.length) throw new Error(`Non si può ancora approvare:\n${problems.join("\n")}`);
  plan.approval = stamp(plan, by);
  savePlan(root, plan);
  return plan;
}
