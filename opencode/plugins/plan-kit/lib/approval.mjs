// The user's explicit "yes" to a plan. It covers what the user decides on (goal, criteria, constraints,
// decisions, contracts, scope of each todo, data to clean) and every command plan-kit will run: an agent that changes one needs a new yes.
import { loadPlan, savePlan } from "./store.mjs";
import { planCommands } from "./validate.mjs";
import { hash, now } from "./util.mjs";

// v 1: approvals given before commands were part of the yes. They stay valid until the plan is approved again.
export function approvalHash(plan, v = 2) {
  const pick = (list, keys) => (list ?? []).map((x) => Object.fromEntries(keys.map((k) => [k, x[k] ?? null])));
  return hash({
    title: plan.title, repos: plan.repos,
    acceptance: pick(plan.acceptance, ["id", "text"]),
    constraints: pick(plan.constraints, ["id", "text"]),
    decisions: pick(plan.decisions, ["id", "title", "status"]),
    contracts: pick(plan.contracts, ["id", "body"]),
    todos: pick(plan.todos, ["id", "repo", "text", "allowedFiles", "verifyOnly"]),
    ...(v >= 2 ? { commands: planCommands(plan) } : {}),
    ...(plan.data?.length ? { data: plan.data } : {}), // what will be written in a database
    ...(plan.cases ? { cases: plan.cases } : {}), ...(plan.roles ? { roles: plan.roles } : {}),
  });
}

export const isApproved = (plan) => !!plan.approval && plan.approval.hash === approvalHash(plan, plan.approval.v ?? 1);

// null when approved, else the reason to show.
export function approvalProblem(plan) {
  if (isApproved(plan)) return null;
  return plan.approval
    ? `Piano da riapprovare: è cambiato dopo l'ok dato alla v${plan.approval.version}`
    : "Piano da approvare: aprilo e premi «Approva piano»";
}

export const stamp = (plan, by) => ({ version: plan.version, at: now(), by, v: 2, hash: approvalHash(plan) });

// problems: what else stops the plan (readiness without the approval itself).
export function approvePlan(root, id, { by = "user", problems = [] } = {}) {
  const plan = loadPlan(root, id);
  if (problems.length) throw new Error(`Non si può ancora approvare:\n${problems.join("\n")}`);
  plan.approval = stamp(plan, by);
  savePlan(root, plan);
  return plan;
}
