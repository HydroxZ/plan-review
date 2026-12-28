// HTML is never written by an agent: the template plus the plan data, joined here.
import fs from "node:fs";
import { loadTeam } from "./bootstrap.mjs";
import { loadSimilar } from "./similar.mjs";
import { isApproved } from "./approval.mjs";
import { acceptanceStatus, metricsOf, closingTexts, loadOutcome, repoNames, workItemOf } from "./outcome.mjs";
import { questionsOf } from "./questions.mjs";
import { momentOf, isShort, stopsOf } from "./journey.mjs";
import { screensOf, riskMap } from "./insight.mjs";
import { businessRulesFor, rulesForPlan } from "./domain.mjs";
import { commentsView } from "./comments.mjs";
import { loadBlast } from "./blast.mjs";
import { findRepos } from "./stack.mjs";
import { sidesOf } from "./editor.mjs";
import { blastJob } from "./blast-run.mjs";
import { usageView } from "./usage.mjs";
import { sketchView } from "./sketch.mjs";
import { dataView } from "./dml.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadPlan, loadState, listVersions, loadProposal, planDir, loadRun } from "./store.mjs";
import { validatePlan } from "./validate.mjs";
import { readiness } from "./run.mjs";
import { buildPacket, packetHash } from "./packet.mjs";
import { beforeOf } from "./before.mjs";
import { branchesView } from "./level.mjs";
import { writeJson } from "./util.mjs";

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "template"), TEMPLATE = path.join(HERE, "plan.html");

export function planData(root, id) {
  const plan = loadPlan(root, id);
  const state = loadState(root, id);
  const packets = {};
  for (const t of plan.todos ?? []) {
    try { const p = buildPacket(plan, t.id); packets[t.id] = { hash: packetHash(p), size: JSON.stringify(p).length }; } catch {}
  }
  const proposals = state.proposals.filter((p) => p.status === "open").map((p) => loadProposal(root, id, p.id)).filter(Boolean);
  const exec = state.execution?.runId ? loadRun(root, id, state.execution.runId) : null;
  const outcome = loadOutcome(root, id);
  return {
    plan, state, packets, proposals, outcome,
    moment: momentOf(plan, state, outcome),
    short: isShort(plan),
    questions: questionsOf(plan),
    comments: commentsView(root, id),
    stops: stopsOf(root, plan, state),
    names: repoNames(root, plan), ticket: workItemOf(plan),
    versions: listVersions(root, id),
    validation: validatePlan(plan),
    readiness: readiness(plan),
    executionLog: exec?.log?.slice(-30) ?? [],
    approved: isApproved(plan),
    canApprove: !readiness(plan, { approval: false }).length,
    acceptance: acceptanceStatus(plan, state),
    metrics: metricsOf(plan, state),
    usage: usageView(root, plan, state), sketches: sketchView(root, plan),
    data: dataView(root, plan, state),
    screens: screensOf(plan),
    risk: riskMap(root, plan),
    branches: branchesView(root, plan, state), before: beforeOf(root, plan),
    blast: loadBlast(root, id), blastJob: blastJob(root, id),
    sides: sidesOf(root, { ...findRepos(root), ...plan.repos }),
    dirs: Object.fromEntries(Object.entries({ ...findRepos(root), ...plan.repos }).map(([n, rel]) => [n, path.resolve(root, rel).replace(/\\/g, "/")])),
    businessRules: businessRulesFor(root, plan).filter((r) => !r.found), domain: rulesForPlan(root, plan),
    closing: (plan.todos ?? []).some((t) => state.todos?.[t.id]?.status === "done") ? closingTexts(root, id) : null,
    similar: loadSimilar(root, id),
    team: (() => { const t = loadTeam(root); return t ? { lines: (t.common?.length ?? 0) + (t.be?.length ?? 0) + (t.fe?.length ?? 0), decisions: t.decisions?.length ?? 0, updatedAt: t.updatedAt } : null; })(),
    generatedAt: new Date().toISOString(),
  };
}

export function renderHtml(data, { live = false, token = "", api = "", prs = false, ...rest } = {}) {
  // The pages of the pull requests are the same page with two files more: a plan never carries them.
  const part = (f) => (prs ? fs.readFileSync(path.join(HERE, f), "utf8") : ""), tpl = fs.readFileSync(TEMPLATE, "utf8").replace("/*PR-CSS*/", () => part("pr.css")).replace("/*PR-JS*/", () => part("pr.js"));
  const json = JSON.stringify({ ...data, live, token, api, ...rest }).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  return tpl.replace("__PLAN_DATA__", () => json);
}

// Static copy next to the plan: opens without the runner (buttons then copy commands).
export function writeStatic(root, id) {
  const file = path.join(planDir(root, id), "plan.html");
  fs.writeFileSync(file, renderHtml({ ...planData(root, id), dirs: undefined, sides: undefined, blastJob: undefined }, { live: false })); // no paths of this PC in a file people pass around
  return file;
}

// The archive uses the same page, with the list instead of a plan.
export const archiveHtml = (items, { token = "", asks = [], openPrs = null, agents = false } = {}) => renderHtml({ archive: items, asks, openPrs, agents }, { live: true, token });
// A request written in the page, until it has a plan.
export const askHtml = (ask, live) => renderHtml({ ask }, live);

// How plan-kit is doing: numbers only (report.mjs).
export const reportHtml = (report, text, live) => renderHtml({ report, text }, live);

export function writeFeedback(root, id, feedback) {
  const file = path.join(planDir(root, id), "feedback.json");
  writeJson(file, feedback);
  return file;
}

// The open pull requests, and one of them.
export const prsHtml = (live) => renderHtml({ prs: true }, { ...live, prs: true });
export const prHtml = (view, live) => renderHtml(view, { ...live, prs: true });
