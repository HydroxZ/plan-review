// What agents receive. One session per repo: the shared context once, then one todo at a time.
import { hash, byId, clip } from "./util.mjs";
import { casesText, rolesText } from "./look.mjs";
import { errorsText, looksLikePc } from "./errors.mjs";

// Everything a todo depends on. Its hash decides what must run again after a plan change.
export function buildPacket(plan, todoId) {
  const t = byId(plan.todos, todoId);
  if (!t) throw new Error(`Voce ${todoId} non trovata`);
  const refs = new Set(t.refs ?? []);
  const contracts = (plan.contracts ?? []).filter((c) => refs.has(c.id) || c.producer === t.id || c.consumers?.includes(t.id));
  return {
    plan: plan.id,
    todo: t.id,
    repo: t.repo,
    text: t.text,
    instructions: t.instructions ?? "",
    hint: t.hint ?? "",
    constraints: (plan.constraints ?? []).map((v) => ({ id: v.id, text: v.text })),
    decisions: (plan.decisions ?? []).filter((d) => refs.has(d.id) && d.status !== "rejected")
      .map((d) => ({ id: d.id, title: d.title, why: clip(d.why, 400) })),
    acceptance: (plan.acceptance ?? []).filter((a) => refs.has(a.id)).map((a) => ({ id: a.id, text: a.text })),
    contracts: contracts.map((c) => ({ id: c.id, kind: c.kind, title: c.title, body: c.body, role: c.producer === t.id ? "produce" : "consume" })),
    allowedFiles: t.allowedFiles ?? [],
    read: t.read ?? [],
    doneWhen: t.doneWhen ?? [],
    ...(t.redFirst ? { redFirst: t.redFirst } : {}),
    model: t.model,
    ...(plan.cases && refs.has(plan.cases.id) ? { cases: plan.cases } : {}), ...(plan.roles && refs.has(plan.roles.id) ? { roles: plan.roles } : {}),
  };
}

export const packetHash = (packet) => hash({ ...packet, hint: undefined, model: undefined });

// One todo, as sent when it is its turn.
export function stepText(packet) {
  const L = [`## ${packet.todo} · ${packet.text}`];
  if (packet.instructions) L.push(packet.instructions);
  if (packet.hint) L.push(`Note from the reviewer: ${packet.hint}`);
  const refs = [...packet.decisions.map((d) => d.id), ...packet.contracts.map((c) => c.id), ...packet.acceptance.map((a) => a.id)];
  if (refs.length) L.push(`Follows: ${refs.join(", ")}`);
  L.push(`Edit only: ${packet.allowedFiles.join(", ")}`);
  if (packet.read.length) L.push(`Start from: ${packet.read.join(", ")}`);
  if (packet.redFirst) L.push("It is a bug: first call plan_report with ONLY the test that shows it (it must fail today), then correct the code.");
  if (packet.doneWhen.length) L.push(`Checked by: ${packet.doneWhen.map((d) => d.label ?? d.run).join(" · ")}`);
  return L.join("\n");
}

// First message of a repo session: shared context once, the list, and the first todo.
export function unitPrompt(plan, repo, todoIds, { cwd, example, versions, team, lessons, business, found, before } = {}) {
  const packets = todoIds.map((id) => buildPacket(plan, id));
  const decisions = new Map(), contracts = new Map(), acceptance = new Map();
  for (const p of packets) {
    for (const d of p.decisions) decisions.set(d.id, d);
    for (const c of p.contracts) contracts.set(c.id, c);
    for (const a of p.acceptance) acceptance.set(a.id, a);
  }
  const L = [`# Plan ${plan.id} · repo ${repo}${cwd ? ` (${cwd})` : ""}`, plan.title];
  if (plan.why) L.push(`Why: ${plan.why}`);
  L.push(`\n## Constraints (all mandatory)\n${(plan.constraints ?? []).map((v) => `- ${v.id}: ${v.text}`).join("\n") || "- none"}`);
  if (decisions.size) L.push(`\n## Decisions\n${[...decisions.values()].map((d) => `- ${d.id}: ${d.title}${d.why ? ` — ${d.why}` : ""}`).join("\n")}`);
  if (acceptance.size) L.push(`\n## Acceptance criteria\n${[...acceptance.values()].map((a) => `- ${a.id}: ${a.text}`).join("\n")}`);
  const cases = packets.find((p) => p.cases)?.cases, roles = packets.find((p) => p.roles)?.roles;
  if (cases) L.push(`\n## Cases (approved by the user: every row becomes a case of one parametrized test, with these values)`, casesText(cases));
  if (roles) L.push(`\n## Who may do what (approved by the user)`, rolesText(roles));
  if (contracts.size) {
    L.push(`\n## Contracts (fixed — if one cannot work, report status "blocked" with contractChange; never work around it)`);
    for (const c of contracts.values()) L.push(`### ${c.id} · ${c.title ?? c.kind}\n\`\`\`\n${c.body}\n\`\`\``);
  }
  if (team) L.push(`\n## Team conventions (follow them)\n${team}`);
  if (lessons?.length) L.push(`\n## Reviewers asked for these on similar past changes (get them right first time)\n${lessons.map((x) => `- ${x}`).join("\n")}`);
  if (business?.length) L.push(`\n## Business rules confirmed by the team (never break them)\n${business.map((x) => `- ${x}`).join("\n")}`);
  if (found?.length) L.push(`\n## Rules already in the code about this (keep them true; change one only if your todo or a decision says so)\n${found.map((x) => `- ${x}`).join("\n")}`);
  if (before?.length) L.push(`\n## Earlier work in these same files (it must keep working: add to it, do not rewrite or remove it unless your todo says so)\n${before.join("\n")}`);
  if (versions && Object.keys(versions).length) L.push(`\n## Versions in this repo (write code for these, not for what you remember)\n${Object.entries(versions).map(([k, v]) => `${k} ${v}`).join(" · ")}`);
  if (example) L.push(`\n## Reference: how this team did the same kind of change\n${example}`);
  L.push(`\n## Your todos, in this order\n${packets.map((p) => `- ${p.todo}: ${p.text}`).join("\n")}`);
  L.push(`\n## How to work
- One todo at a time. Edit only the paths listed for the current todo.
- Read with plan_file: several files in one call, only the parts you need (method names, a word, "120-160").
- Then ONE call: plan_report { plan: "${plan.id}", todo, status: "done", summary (max 3 lines), edits: [all the changes] }.
  It writes them, runs every check and answers with the next todo or with all the errors to fix. Wait for it.
- plan_report runs compiler, linter and tests: do not run them yourself, unless its answer is not enough to understand a failure.
- Do not commit, push or switch branches. No refactors outside the todo.
- When the tool says everything is done, stop.`);
  L.push(`\n${stepText(packets[0])}`);
  return L.join("\n");
}

// A retry sends only what failed: all of it, so one answer can fix everything.
export function retryPrompt(failure, hint) {
  const L = failure.list ? failuresText(failure) : [`Check failed (${failure.kind}). Fix only this, then call plan_report again for the same todo.`];
  if (failure.files?.length) L.push(`Files outside the allowed paths: ${failure.files.join(", ")} — undo only what you changed there, by editing; the user may have work in them: never use git checkout, restore or clean.`);
  if (!failure.list && failure.excerpt) L.push("```\n" + failure.excerpt + "\n```");
  if (hint) L.push(`Note from the reviewer: ${hint}`);
  return L.join("\n");
}
export function failuresText({ list, passed = [], left = [] }, { room = 4200, head = true } = {}) {
  const max = Math.max(900, Math.floor(room / list.length)), L = head ? [`Checks failed: ${list.map((x) => x.label).join(", ")}.${passed.length ? ` Passed: ${passed.join(", ")}.` : ""}${left.length ? ` Not run yet: ${left.join(", ")}.` : ""} Fix everything below together, then call plan_report again for the same todo.`] : [];
  for (const x of list) L.push(`${list.length > 1 || !head ? `${x.label}${x.clean?.rest != null ? ` · \`${clip(x.command, 160)}\`` : ""}\n` : x.clean?.rest != null ? `Command: \`${clip(x.command, 160)}\`\n` : ""}${x.clean?.late ? `Stopped after ${Math.round(x.clean.late / 60)} minutes without an end.\n` : ""}\`\`\`\n${errorsText(x.clean, { lang: "en", max }) || x.excerpt || `(no output, exit code ${x.exit})`}\n\`\`\``);
  if (list.some((x) => x.tool === "tests")) L.push("A test is never made easier to get a green check: put back what was there and correct the code. If the plan really asks for this behaviour to go away, report the todo \"blocked\" and say which test and why: the user decides.");
  if (list.some((x) => looksLikePc(x.clean))) L.push(`This looks like the PC (a service that is not running, a download), not your code. If your change has nothing to do with it do not work around it: report the todo "blocked" and say what is missing.`);
  return L;
}

// Read-only slices of the plan for agents.
export function slicePlan(plan, { section, ids } = {}) {
  if (!section || section === "summary") {
    return {
      id: plan.id, version: plan.version, status: plan.status, title: plan.title, why: plan.why,
      template: plan.template, repos: plan.repos,
      acceptance: (plan.acceptance ?? []).map((a) => `${a.id}: ${a.text}`),
      constraints: (plan.constraints ?? []).map((v) => `${v.id}: ${v.text}`),
      decisions: (plan.decisions ?? []).map((d) => `${d.id} [${d.status ?? "proposed"}]: ${d.title}`),
      contracts: (plan.contracts ?? []).map((c) => `${c.id} (${c.kind}): ${c.title ?? ""}`),
      ...(plan.look ? { look: plan.look } : {}), ...(plan.cases ? { cases: casesText(plan.cases) } : {}), ...(plan.roles ? { roles: rolesText(plan.roles) } : {}), ...(plan.extracts?.length ? { extracts: plan.extracts.map((x) => `${x.id} ${x.title}`) } : {}),
      todos: (plan.todos ?? []).map((t) => `${t.id} [${t.repo}]: ${t.text}${t.dependsOn?.length ? ` ← ${t.dependsOn.join(",")}` : ""}`),
      tests: (plan.tests ?? []).map((t) => `${t.id}: ${t.text}`),
      ...(plan.data?.length ? { data: plan.data.map((b) => `${b.id} [${b.db}] ${b.table}: ${(b.rules ?? []).map((r) => r.text).join("; ")}`) } : {}),
      rules: (plan.rules ?? []).map((r) => `${r.id} (${r.engine}) [${r.status ?? "proposed"}]`),
    };
  }
  const list = plan[section];
  if (!Array.isArray(list)) return plan[section];
  return ids?.length ? list.filter((x) => ids.includes(x.id)) : list;
}
