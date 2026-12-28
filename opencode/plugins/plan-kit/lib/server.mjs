// Local runner: serves the live HTML and the actions behind its buttons.
// Listens on 127.0.0.1 only, needs a random token, and rejects other hosts and origins.
import http from "node:http";
import { randomBytes } from "node:crypto";
import { bus, planDir, loadPlan, loadState, updateState, todoState, loadRun, loadProposal, closeProposal } from "./store.mjs";
import { planData, renderHtml, archiveHtml, reportHtml, askHtml, writeFeedback, writeStatic } from "./render.mjs";
import { writeReport, reportText } from "./report.mjs";
import { noteProblem } from "./ledger.mjs";
import { answerQuestion } from "./questions.mjs";
import { archive, laterTouches, reviewPlan, followUp } from "./journey.mjs";
import { publishPreview, publishPlan, closePlan, refreshPrs } from "./publish.mjs";
import { azureOrCli } from "./azure.mjs";
import { loadFeed } from "./activity.mjs";
import { addComment, replyComment, resolveComment, settleComments } from "./comments.mjs";
import { patchPlan } from "./patch.mjs";
import { todoAction, readiness } from "./run.mjs";
import { approvePlan } from "./approval.mjs";
import { setManual, writeOutcome } from "./outcome.mjs";
import { runContractCheck } from "./contract.mjs";
import { saveCounts } from "./dml.mjs";
import { aroundPlan, askReading, followPlan, hideRule, rulesForUnit, setBusinessRule } from "./domain.mjs";
import fs from "node:fs";
import path from "node:path";
import { checkEvidence, runTest, trialRule } from "./checks.mjs";
import { exportRules } from "./rules.mjs";
import { buildPacket, unitPrompt, stepText } from "./packet.mjs";
import { loadTeam, teamForUnit } from "./bootstrap.mjs";
import { lessonsFor, voteCase } from "./similar.mjs";
import { repoDir } from "./store.mjs";
import { stepDiff, undoStep } from "./steps.mjs";
import { forPage, redoAll, undoAll, undoPreview } from "./undo.mjs";
import { setLevel } from "./level.mjs";
import { editorsOf, openInIdea } from "./editor.mjs";
import { refreshBlast, stopBlast } from "./blast-run.mjs";
import { loadStack } from "./stack.mjs";
import { staleSketches } from "./sketch.mjs";
import { momentOf } from "./journey.mjs";
import { loadOutcome } from "./outcome.mjs";
import { prApi } from "./pr-api.mjs";
import { savedPrs } from "./pr.mjs";
import { askToLeave } from "./open.mjs";

/**
 * agent (optional, given by the opencode plugin):
 *   start({ id, kind, target, text }) → runId      kind: check | fix | alt | update
 *   comment({ id, cid }) → void                    answers a comment, live · stopComment({ cid })
 *   run({ id, only }) → void                       starts the orchestrator
 *   stop({ id }) → void
 *   ask({ text }) → { key } | { plan }             a request written in the page · reask, stopAsk, askView, asks
 *   say({ id, todo, text }) → true when the agent at work got it
 *   pr: { read({ key, only }), ask({ key, cid }), stop({ key }) }   an open pull request (pr.mjs)
 *   azure() → an azure.mjs client over opencode's MCP server, or null
 */
export function startServer({ root, port = 7420, token = randomBytes(12).toString("hex"), agent = null, azureWrite = false, blast = true, editor, ideaPath, sketches = true, checkpoint = "commit", onError = console.error, idleMs = 0, onLeave = null }) {
  const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
  const html = (res, body) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); res.end(body); };
  const readBody = (req) => new Promise((resolve, reject) => {
    let size = 0, buf = "";
    req.on("data", (d) => { size += d.length; if (size > 1_000_000) { reject(new Error("body troppo grande")); req.destroy(); } else buf += d; });
    req.on("end", () => { try { resolve(buf ? JSON.parse(buf) : {}); } catch (e) { reject(e); } });
  });
  const background = (p) => p.catch((err) => { onError(err); noteProblem(root, err, "pagina"); bus.emit("toast", { level: "error", text: err.message }); });

  const live = { live: true, token, api: "", agents: !!agent, azureWrite, editor: editorsOf(editor) };
  // The MCP server of opencode when it can write, else the Azure CLI when someone is logged in.
  const azureClient = (o) => azureOrCli(root, () => agent?.azure?.(), o);
  const resume = (id, more = {}) => { if (agent) background(agent.run({ id, ...more })); return !!agent; };
  // The blast radius follows the plan by itself, aside: a page opened, a plan changed, a step finished.
  const later = new Map(), look = (id, wait = 1200) => { if (!blast) return; clearTimeout(later.get(id)); const t = setTimeout(() => { later.delete(id); refreshBlast(root, id, typeof blast === "object" ? blast : {}).then((j) => j?.done).catch(() => {}); }, wait); t.unref?.(); later.set(id, t); };
  // The rules of the code about the plan and the cases like it: the same way, only when the plan changed what it is about.
  const rules = new Map(), follow = (id, wait = 1500) => { clearTimeout(rules.get(id)); const t = setTimeout(() => { rules.delete(id); followPlan(root, id).catch(() => {}); }, wait); t.unref?.(); rules.set(id, t); };
  const onChange = (e) => { if (e.kind === "plan" || e.kind === "blast") look(String(e.id)); if (e.kind === "plan") follow(String(e.id)); };
  bus.on("change", onChange);
  // The drawings of the steps: only for a plan someone is looking at, complete, not approved yet. Aside, and nobody waits for them.
  const drawing = new Map(), draw = (id) => { if (!agent?.show || !sketches || agent.sketching?.(id)) return; clearTimeout(drawing.get(id)); const t = setTimeout(() => { drawing.delete(id); try { const plan = loadPlan(root, id); if (momentOf(plan, loadState(root, id), loadOutcome(root, id)) === "decide" && !readiness(plan, { approval: false }).length && staleSketches(root, id).length) agent.show({ id }).catch(onError); } catch { /* gone meanwhile */ } }, 2500); t.unref?.(); drawing.set(id, t); };
  const page = (id) => { draw(id); return { ...planData(root, id), sketching: !!agent?.sketching?.(id) }; };

  if (agent) settleComments(root);
  const prs = prApi({ root, live, agent, azureClient, background, json, html, readBody, ideaPath, blast });
  let actualPort = port, last = Date.now(), out = null, idle = null;
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://127.0.0.1:${actualPort}`);
      const host = (req.headers.host ?? "").split(":")[0];
      if (!["127.0.0.1", "localhost"].includes(host)) return json(res, 403, { error: "host non consentito" });
      const origin = req.headers.origin;
      if (origin && origin !== `http://127.0.0.1:${actualPort}` && origin !== `http://localhost:${actualPort}`) return json(res, 403, { error: "origine non consentita" });
      const t = req.headers["x-plan-token"] ?? url.searchParams.get("t");
      if (t !== token) return json(res, 401, { error: "token mancante o errato" });

      const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
      const method = req.method; last = Date.now();
      if (parts[0] === "api" && parts[1] === "hello") return json(res, 200, { planKit: true, agents: !!agent });
      if (parts[0] === "api" && parts[1] === "leave" && method === "POST") { if (agent) return json(res, 409, { error: "qui ci sono gli agenti" }); json(res, 200, { ok: true }); setTimeout(() => out.close().then(() => onLeave?.()), 50); return; } // opencode is here: the address is its own

      if (method === "GET" && parts.length === 0) {
        return html(res, archiveHtml(await archive(root), { token, asks: agent?.asks?.() ?? [], openPrs: savedPrs(root), agents: !!agent?.ask }));
      }
      if (method === "GET" && parts[0] === "plans" && parts[1]) {
        look(parts[1], 50);
        return html(res, renderHtml(page(parts[1]), live));
      }
      if (method === "GET" && parts[0] === "api" && parts[1] === "events") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
        const send = (type) => (data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
        const on = ["change", "log", "toast", "note", "work", "blast", "ask"].map((type) => [type, send(type)]);
        for (const [type, fn] of on) bus.on(type, fn);
        const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
        req.on("close", () => { clearInterval(ping); for (const [type, fn] of on) bus.off(type, fn); });
        return res.write(": ok\n\n");
      }
      if (parts[0] === "ask" && parts[1] && method === "GET") { // a request that has no plan yet
        const a = agent?.askView?.(parts[1]); if (a && !a.plan) return html(res, askHtml(a, live));
        res.writeHead(302, { location: `/${a?.plan ? `plans/${encodeURIComponent(a.plan)}` : ""}?t=${token}` }); return res.end();
      }
      if (parts[0] === "api" && parts[1] === "ask") {
        if (!agent?.ask) return json(res, 501, { error: "Per iniziare da qui serve opencode aperto. Altrimenti scrivi /plan e la richiesta in opencode" });
        if (method === "GET") { const a = agent.askView(parts[2]); return json(res, a ? 200 : 404, a ?? { error: "richiesta non trovata" }); }
        const body = await readBody(req), text = String(body.text ?? "").trim();
        if (parts[3] === "stop") { await agent.stopAsk({ key: parts[2] }); return json(res, 200, { ok: true }); }
        if (!text) return json(res, 400, { error: "Scrivi cosa ti serve" });
        if (!parts[2]) return json(res, 202, await agent.ask({ text }));
        await agent.reask({ key: parts[2], text }); return json(res, 202, { ok: true });
      }
      if (parts[0] === "referto" && method === "GET") { const { data } = writeReport(root, { about: (await agent?.about?.()) ?? {} }); return html(res, reportHtml(data, reportText(data), live)); }
      if (await prs(req, res, url, parts)) return;
      if (parts[0] !== "api" || parts[1] !== "plans" || !parts[2]) return json(res, 404, { error: "non trovato" });
      const id = parts[2];
      const rest = parts.slice(3);

      if (method === "GET") {
        if (rest[0] === "data") return json(res, 200, page(id));
        if (rest[0] === "publish") return json(res, 200, await publishPreview(root, id));
        if (rest[0] === "later") {
          background(azureClient().then((c) => refreshPrs(root, id, c)));
          return json(res, 200, { touches: await laterTouches(root, id) });
        }
        if (rest[0] === "undo") return json(res, 200, forPage(await undoPreview(root, id)));
        if (rest[0] === "diff" && rest[1]) return json(res, 200, await stepDiff(root, id, rest[1]));
        if (rest[0] === "activity" && rest[1]) return json(res, 200, { list: loadFeed(root, id, rest[1]) });
        if (rest[0] === "runs" && rest[1]) return json(res, 200, loadRun(root, id, rest[1]) ?? {});
        if (rest[0] === "packets" && rest[1]) {
          const plan = loadPlan(root, id);
          const packet = buildPacket(plan, rest[1]);
          const repoTodos = plan.todos.filter((t) => t.repo === packet.repo).map((t) => t.id);
          const shared = unitPrompt(plan, packet.repo, [packet.todo, ...repoTodos.filter((t) => t !== packet.todo)], { versions: loadStack(root).repos?.[packet.repo]?.versions, team: teamForUnit(loadTeam(root), loadStack(root).repos?.[packet.repo]?.role, plan, repoTodos), lessons: lessonsFor(root, id, packet.repo), ...rulesForUnit(root, plan, packet.repo) });
          const step = stepText(packet);
          return json(res, 200, { packet, step, shared, chars: step.length, sharedChars: shared.length });
        }
        if (rest[0] === "proposals" && rest[1]) return json(res, 200, loadProposal(root, id, rest[1]) ?? {});
        if (rest[0] === "shots" && /^[\w-]+\.(png|jpe?g)$/.test(rest[1] ?? "")) {
          const f = path.join(planDir(root, id), "shots", rest[1]);
          if (!fs.existsSync(f)) return json(res, 404, { error: "non trovato" });
          res.writeHead(200, { "content-type": rest[1].endsWith("png") ? "image/png" : "image/jpeg", "cache-control": "no-store" });
          return res.end(fs.readFileSync(f));
        }
        return json(res, 404, { error: "non trovato" });
      }
      if (method !== "POST") return json(res, 405, { error: "metodo non consentito" });
      const body = await readBody(req);

      switch (rest[0]) {
        case "patch": {
          const out = patchPlan(root, id, body.ops, { by: "user", byUser: true, reason: body.reason ?? "modifiche dall'HTML" });
          writeStatic(root, id);
          return json(res, 200, { version: out.plan.version, effects: out.effects });
        }
        case "proposals": {
          const p = loadProposal(root, id, rest[1]);
          if (!p || p.status !== "open") return json(res, 404, { error: "proposta non aperta" });
          if (rest[2] === "apply") {
            const out = patchPlan(root, id, p.ops, { by: p.source ?? "agent", byUser: true, reason: `proposta: ${p.title}` });
            closeProposal(root, id, p.id, "applied");
            writeStatic(root, id);
            return json(res, 200, { version: out.plan.version, effects: out.effects });
          }
          closeProposal(root, id, p.id, "rejected");
          return json(res, 200, { ok: true });
        }
        case "approve": {
          const plan = approvePlan(root, id, { by: "user", problems: readiness(loadPlan(root, id), { approval: false }) });
          writeStatic(root, id);
          return json(res, 200, { version: plan.version, running: body.run ? resume(id) : false });
        }
        case "answer": {
          const out = answerQuestion(root, id, rest[1], body.option, { value: body.value });
          writeStatic(root, id);
          return json(res, 200, { version: out.plan.version, effects: out.effects });
        }
        // The answer to a step that stopped: change the plan if needed, then go on with the work.
        case "resolve": {
          if (["aside", "keep"].includes(body.choice)) { // the user's own changes, found in the way
            const p = loadState(root, id).execution?.problems?.find((x) => x.repo === body.repo && x.files?.length);
            if (!p) return json(res, 409, { error: "Non serve più: riprova" });
            updateState(root, id, (s) => { s.execution.repos = { ...s.execution.repos, [p.repo]: { ...s.execution.repos?.[p.repo], dirty: { choice: body.choice, files: p.files } } }; });
            return json(res, 200, { running: resume(id) });
          }
          if (["onit", "apart"].includes(body.choice)) { // work for this ticket that was already on another branch
            const p = loadState(root, id).execution?.problems?.find((x) => x.repo === body.repo && x.kind === "already"); if (!p) return json(res, 409, { error: "Non serve più: riprova" });
            updateState(root, id, (s) => { s.execution.repos = { ...s.execution.repos, [p.repo]: { ...s.execution.repos?.[p.repo], already: { choice: body.choice, branch: p.branches[0].branch } } }; });
            return json(res, 200, { running: resume(id) });
          }
          if (body.choice === "resume" && !rest[1]) body.choice = "run";
          const plan = loadPlan(root, id), tid = rest[1], f = todoState(loadState(root, id), tid).failure;
          if (body.choice !== "run" && !plan.todos.some((t) => t.id === tid)) return json(res, 404, { error: "passo sconosciuto" });
          if (body.choice === "allow") {
            const t = plan.todos.find((x) => x.id === tid);
            if (f?.kind !== "allowlist") return json(res, 409, { error: "Il passo non è più fermo per questo" });
            patchPlan(root, id, [{ op: "set", path: `todos/${tid}/allowedFiles`, value: [...new Set([...t.allowedFiles, ...f.files])] }], { by: "user", byUser: true, reason: `${tid} può toccare anche ${f.files.slice(0, 3).join(", ")}` });
          } else if (body.choice === "apply") {
            const p = loadProposal(root, id, body.proposal);
            if (!p || p.status !== "open") return json(res, 404, { error: "proposta non aperta" });
            patchPlan(root, id, p.ops, { by: p.source ?? "agent", byUser: true, reason: `proposta: ${p.title}` });
            closeProposal(root, id, p.id, "applied");
          } else if (!["retry", "resume", "fresh", "skip", "run", "tests", "nored"].includes(body.choice)) return json(res, 400, { error: "scelta sconosciuta" });
          if (body.choice !== "run") todoAction(root, id, tid, body.choice === "skip" ? "skip" : "retry", { hint: body.hint, fresh: body.choice === "fresh", tests: body.choice === "tests", nored: body.choice === "nored" });
          writeStatic(root, id);
          return json(res, 200, { running: resume(id) });
        }
        case "publish": {
          if (!azureWrite) return json(res, 403, { error: "Scrittura su Azure spenta. Si accende con \"azureWrite\": true in .plans/config.json" });
          const client = await azureClient({ write: true });
          const out = await publishPlan(root, id, { client, expect: body.hash, onLog: (text) => bus.emit("toast", { text }) });
          writeStatic(root, id);
          return json(res, 200, out);
        }
        case "close":
          closePlan(root, id);
          return json(res, 200, { ok: true });
        case "review": {
          if (body.answer !== "update") { await reviewPlan(root, id, body.answer ?? null); return json(res, 200, { ok: true }); }
          const { plan, touches } = await followUp(root, id);
          writeStatic(root, plan.id);
          const runId = agent ? await agent.start({ id: plan.id, kind: "update", target: id, touches }) : null;
          return json(res, 200, { plan: plan.id, runId });
        }
        case "comments": {
          const cid = rest[1], answer = (c) => { if (agent) background(agent.comment({ id, cid: c })); return !!agent; };
          if (!cid) { const c = addComment(root, id, body); return json(res, 200, { id: c.id, n: c.n, answering: answer(c.id) }); }
          if (rest[2] === "reply") { replyComment(root, id, cid, body.text); return json(res, 200, { answering: answer(cid) }); }
          if (rest[2] === "retry") return json(res, agent ? 200 : 501, agent ? { answering: answer(cid) } : { error: "Per una risposta apri la pagina da opencode" });
          if (rest[2] === "stop") { await agent?.stopComment({ cid }); return json(res, 200, { ok: true }); }
          if (rest[2] === "resolve") { resolveComment(root, id, cid, body.resolved); return json(res, 200, { ok: true }); }
          return json(res, 404, { error: "azione sconosciuta" });
        }
        case "manual":
          if (!loadPlan(root, id).acceptance?.some((a) => a.id === rest[1])) return json(res, 404, { error: "criterio sconosciuto" });
          setManual(root, id, rest[1], !!body.ok);
          writeOutcome(root, id);
          return json(res, 200, { ok: true });
        case "sketches":
          if (!agent?.show) return json(res, 409, { error: "gli agenti si avviano da opencode" });
          background(agent.show({ id, again: true }));
          return json(res, 202, { ok: true });
        case "contract":
          return json(res, 200, await runContractCheck(root, id, { wait: 25_000 }));
        case "look": { // what the page asks again: a value to show, the rows of a list, the file
          if (!agent?.look) return json(res, 409, { error: "serve opencode aperto" });
          const r = await agent.look({ id, what: rest[1], args: body.args ?? {}, via: body.via, page: true });
          if (!r?.buffer) return json(res, 200, r ?? {});
          res.writeHead(200, { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-length": r.buffer.length, "content-disposition": `attachment; filename="${r.file}"`, "x-file-name": encodeURIComponent(r.file), "cache-control": "no-store" }); return res.end(r.buffer);
        }
        case "counts": { // what the search found: run through the MCP server, or pasted by the user
          if (rest[2] === "run") return agent?.count ? json(res, 200, await agent.count({ id, bid: rest[1], via: body.via })) : json(res, 409, { error: "il conteggio automatico c'è solo con opencode aperto" });
          const r = saveCounts(root, id, rest[1], String(body.text ?? ""));
          return json(res, 200, { found: r.found, total: r.total });
        }
        case "business": {
          const r = body.status === "off" ? hideRule(root, id, rest[1]) : setBusinessRule(root, rest[1], body.status, { plan: id }); // off: only for this plan
          bus.emit("change", { id });
          return json(res, 200, r);
        }
        case "todo":
          todoAction(root, id, rest[1], body.action, { hint: body.hint });
          return json(res, 200, { ok: true });
        case "check":
          background(checkEvidence(root, loadPlan(root, id), { ids: body.ids, force: !!body.force }));
          return json(res, 202, { ok: true });
        case "test":
          background(runTest(root, loadPlan(root, id), rest[1]));
          return json(res, 202, { ok: true });
        case "rule":
          background(trialRule(root, loadPlan(root, id), rest[1]));
          return json(res, 202, { ok: true });
        case "rules-export": {
          const plan = loadPlan(root, id);
          return json(res, 200, { written: exportRules(plan, (r) => repoDir(root, plan, r)) });
        }
        case "feedback":
          return json(res, 200, { file: writeFeedback(root, id, body) });
        case "similar": {
          if (rest[1]) { const saved = voteCase(root, loadPlan(root, id), rest[1], body.good ?? null); bus.emit("change", { id }); return json(res, 200, saved ?? {}); } // «Utile» or «Non c'entra»
          const { sim: saved } = await aroundPlan(root, id, { client: agent?.azure ? await agent.azure() : null, limit: body.limit ?? 3, force: true });
          if (!saved) return json(res, 409, { error: "Nessuno storico: lancia /plan calibra" });
          bus.emit("change", { id });
          return json(res, 200, saved);
        }
        case "rules": { const q = String(body.text ?? "").trim().slice(0, 200); if (!q) return json(res, 400, { error: "scrivi cosa cercare" }); const r = await Promise.race([askReading(root, { text: q, entities: /^\S+$/.test(q) ? [q] : [], want: ["rules"], limit: 40 }), new Promise((ok) => setTimeout(() => ok({ late: true, rules: [] }), 60_000).unref?.())]); return json(res, 200, r); }
        case "agent":
          if (!agent) return json(res, 501, { error: "Agenti disponibili solo con il runner avviato da opencode" });
          return json(res, 202, { runId: await agent.start({ id, kind: body.kind, target: body.target, text: body.text }) });
        case "run":
          if (!agent) return json(res, 501, { error: "L'esecuzione parte solo dal runner avviato da opencode" });
          background(agent.run({ id, only: body.only, step: !!body.step }));
          return json(res, 202, { ok: true });
        case "open": // Java files: the page cannot start IntelliJ, this process can
          await openInIdea(root, body, { ideaPath, repos: loadPlan(root, id).repos });
          return json(res, 200, { ok: true });
        case "pause":
          if (loadState(root, id).execution.status !== "running") return json(res, 409, { error: "Adesso non sta lavorando" });
          updateState(root, id, (s) => { s.execution.pause = body.on === false ? undefined : true; });
          return json(res, 200, { ok: true });
        case "say": {
          const text = String(body.text ?? "").trim().slice(0, 4000), t = loadPlan(root, id).todos?.find((x) => x.id === rest[1]);
          if (!text || !t) return json(res, 400, { error: "Scrivi qualcosa per l'agente" });
          if (["done", "skipped"].includes(todoState(loadState(root, id), t.id).status)) return json(res, 409, { error: "Il passo è già finito: annullalo o commenta il piano" });
          return json(res, 200, { delivered: !!(await agent?.say({ id, todo: t.id, text })) });
        }
        case "level": { const out = await setLevel(root, id, rest[1], body.level); writeStatic(root, id); return json(res, 200, out); }
        case "redo": { const out = await redoAll(root, id, { mode: checkpoint }); writeStatic(root, id); look(id); return json(res, 200, out); }
        case "undo": {
          if (!rest[1]) { const out = await undoAll(root, id, { mode: checkpoint }); writeStatic(root, id); look(id); return json(res, 200, out); }
          const out = await undoStep(root, id, rest[1], { note: body.note, mode: checkpoint });
          writeStatic(root, id); look(id);
          return json(res, 200, { ...out, running: body.run ? resume(id) : false });
        }
        case "blast": {
          if (rest[1] === "ok") { updateState(root, id, (s) => { const set = new Set(s.blastOk ?? []); for (const k of body.keys ?? []) if (body.ok === false) set.delete(k); else set.add(String(k).slice(0, 400)); s.blastOk = [...set].slice(-500); }); return json(res, 200, { ok: true }); }
          background(refreshBlast(root, id, { force: true }).then((j) => j?.done));
          return json(res, 202, { ok: true });
        }
        case "stop":
          if (!agent) return json(res, 501, { error: "runner senza agenti" });
          await agent.stop({ id });
          return json(res, 200, { ok: true });
        default:
          return json(res, 404, { error: "azione sconosciuta" });
      }
    } catch (err) {
      noteProblem(root, err, "pagina"); return json(res, err.validation ? 422 : 500, { error: err.message, validation: err.validation });
    }
  });

  return new Promise((resolve, reject) => {
    let tries = 0; const asked = new Set();
    server.keepAliveTimeout = 65_000; // a page left still for some seconds never meets a connection that is being closed
    const listen = () => server.listen(actualPort, "127.0.0.1");
    server.on("error", (err) => {
      if (err.code === "EADDRINUSE" && agent && !asked.has(actualPort)) { asked.add(actualPort); askToLeave(actualPort, token).then((left) => { if (!left) { tries++; actualPort++; } setTimeout(listen, left ? 300 : 0); }); }
      else if (err.code === "EADDRINUSE" && tries++ < 10) { actualPort++; listen(); }
      else reject(err);
    });
    server.on("listening", () => { if (agent) server.unref(); if (idleMs) { idle = setInterval(() => { if (Date.now() - last > idleMs) server.getConnections((e, n) => { if (!e && !n) out.close().then(() => onLeave?.()); }); }, Math.min(idleMs, 60_000)); } resolve(out = {
      port: actualPort, token,
      url: (id) => `http://127.0.0.1:${actualPort}/${id ? `plans/${encodeURIComponent(id)}` : ""}?t=${token}`,
      page: (p) => `http://127.0.0.1:${actualPort}/${p}?t=${token}`,
      close: () => { clearInterval(idle); bus.off("change", onChange); for (const t of [...later.values(), ...rules.values()]) clearTimeout(t); stopBlast(root); server.closeAllConnections?.(); return new Promise((r) => server.close(() => r())); },
    }); });
    listen();
  });
}

