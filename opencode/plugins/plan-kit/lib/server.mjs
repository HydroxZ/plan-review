// Local runner: serves the live HTML and the actions behind its buttons.
// Listens on 127.0.0.1 only, needs a random token, and rejects other hosts and origins.
import http from "node:http";
import { randomBytes } from "node:crypto";
import { bus, planDir, loadPlan, loadState, updateState, todoState, loadRun, loadProposal, closeProposal } from "./store.mjs";
import { planData, renderHtml, archiveHtml, writeFeedback, writeStatic } from "./render.mjs";
import { answerQuestion } from "./questions.mjs";
import { archive, laterTouches, reviewPlan, followUp } from "./journey.mjs";
import { publishPreview, publishPlan, closePlan, refreshPrs } from "./publish.mjs";
import { cliAzure } from "./azure.mjs";
import { loadFeed } from "./activity.mjs";
import { addComment, replyComment, resolveComment, settleComments } from "./comments.mjs";
import { patchPlan } from "./patch.mjs";
import { todoAction, readiness } from "./run.mjs";
import { approvePlan } from "./approval.mjs";
import { setManual, writeOutcome } from "./outcome.mjs";
import { runContractCheck } from "./contract.mjs";
import { setBusinessRule, businessRulesFor } from "./insight.mjs";
import fs from "node:fs";
import path from "node:path";
import { checkEvidence, runTest, trialRule } from "./checks.mjs";
import { exportRules } from "./rules.mjs";
import { buildPacket, unitPrompt, stepText } from "./packet.mjs";
import { loadTeam, teamForUnit } from "./bootstrap.mjs";
import { similarForPlan, lessonsFor } from "./history.mjs";
import { repoDir } from "./store.mjs";
import { loadStack } from "./stack.mjs";

/**
 * agent (optional, given by the opencode plugin):
 *   start({ id, kind, target, text }) → runId      kind: check | fix | alt | update
 *   comment({ id, cid }) → void                    answers a comment, live · stopComment({ cid })
 *   run({ id, only }) → void                       starts the orchestrator
 *   stop({ id }) → void
 *   azure() → an azure.mjs client over opencode's MCP server, or null
 */
export function startServer({ root, port = 7420, token = randomBytes(12).toString("hex"), agent = null, azureWrite = false, onError = console.error }) {
  const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
  const html = (res, body) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); res.end(body); };
  const readBody = (req) => new Promise((resolve, reject) => {
    let size = 0, buf = "";
    req.on("data", (d) => { size += d.length; if (size > 1_000_000) { reject(new Error("body troppo grande")); req.destroy(); } else buf += d; });
    req.on("end", () => { try { resolve(buf ? JSON.parse(buf) : {}); } catch (e) { reject(e); } });
  });
  const background = (p) => p.catch((err) => { onError(err); bus.emit("toast", { level: "error", text: err.message }); });

  const live = { live: true, token, api: "", agents: !!agent, azureWrite };
  // The MCP server of opencode when it can write, else the Azure CLI when someone is logged in.
  const azureClient = async ({ write = false } = {}) => {
    const mcp = await agent?.azure?.();
    if (mcp && (!write || mcp.canWrite)) return mcp;
    const cli = cliAzure(root);
    return (await cli.ready()).ok ? cli : null;
  };
  const resume = (id) => { if (agent) background(agent.run({ id })); return !!agent; };

  if (agent) settleComments(root);
  let actualPort = port;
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
      const method = req.method;

      if (method === "GET" && parts.length === 0) {
        return html(res, archiveHtml(await archive(root), { token }));
      }
      if (method === "GET" && parts[0] === "plans" && parts[1]) {
        return html(res, renderHtml(planData(root, parts[1]), live));
      }
      if (method === "GET" && parts[0] === "api" && parts[1] === "events") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
        const send = (type) => (data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
        const on = ["change", "log", "toast", "note", "work"].map((type) => [type, send(type)]);
        for (const [type, fn] of on) bus.on(type, fn);
        const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
        req.on("close", () => { clearInterval(ping); for (const [type, fn] of on) bus.off(type, fn); });
        return res.write(": ok\n\n");
      }
      if (parts[0] !== "api" || parts[1] !== "plans" || !parts[2]) return json(res, 404, { error: "non trovato" });
      const id = parts[2];
      const rest = parts.slice(3);

      if (method === "GET") {
        if (rest[0] === "data") return json(res, 200, planData(root, id));
        if (rest[0] === "publish") return json(res, 200, await publishPreview(root, id));
        if (rest[0] === "later") {
          background(azureClient().then((c) => refreshPrs(root, id, c)));
          return json(res, 200, { touches: await laterTouches(root, id) });
        }
        if (rest[0] === "activity" && rest[1]) return json(res, 200, { list: loadFeed(root, id, rest[1]) });
        if (rest[0] === "runs" && rest[1]) return json(res, 200, loadRun(root, id, rest[1]) ?? {});
        if (rest[0] === "packets" && rest[1]) {
          const plan = loadPlan(root, id);
          const packet = buildPacket(plan, rest[1]);
          const repoTodos = plan.todos.filter((t) => t.repo === packet.repo).map((t) => t.id);
          const shared = unitPrompt(plan, packet.repo, [packet.todo, ...repoTodos.filter((t) => t !== packet.todo)], { versions: loadStack(root).repos?.[packet.repo]?.versions, team: teamForUnit(loadTeam(root), loadStack(root).repos?.[packet.repo]?.role, plan, repoTodos), lessons: lessonsFor(root, id, packet.repo), business: businessRulesFor(root, plan).filter((r) => r.status === "confirmed").map((r) => r.text) });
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
          } else if (!["retry", "resume", "fresh", "skip", "run"].includes(body.choice)) return json(res, 400, { error: "scelta sconosciuta" });
          if (body.choice !== "run") todoAction(root, id, tid, body.choice === "skip" ? "skip" : "retry", { hint: body.hint, fresh: body.choice === "fresh" });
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
        case "contract":
          return json(res, 200, runContractCheck(root, id));
        case "business": {
          const r = setBusinessRule(root, rest[1], body.status);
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
          const saved = similarForPlan(root, loadPlan(root, id), { limit: body.limit ?? 3 });
          if (!saved) return json(res, 409, { error: "Nessuno storico: lancia /plan calibra" });
          bus.emit("change", { id });
          return json(res, 200, saved);
        }
        case "agent":
          if (!agent) return json(res, 501, { error: "Agenti disponibili solo con il runner avviato da opencode" });
          return json(res, 202, { runId: await agent.start({ id, kind: body.kind, target: body.target, text: body.text }) });
        case "run":
          if (!agent) return json(res, 501, { error: "L'esecuzione parte solo dal runner avviato da opencode" });
          background(agent.run({ id, only: body.only }));
          return json(res, 202, { ok: true });
        case "stop":
          if (!agent) return json(res, 501, { error: "runner senza agenti" });
          await agent.stop({ id });
          return json(res, 200, { ok: true });
        default:
          return json(res, 404, { error: "azione sconosciuta" });
      }
    } catch (err) {
      return json(res, err.validation ? 422 : 500, { error: err.message, validation: err.validation });
    }
  });

  return new Promise((resolve, reject) => {
    let tries = 0;
    const listen = () => server.listen(actualPort, "127.0.0.1");
    server.on("error", (err) => {
      if (err.code === "EADDRINUSE" && tries++ < 10) { actualPort++; listen(); }
      else reject(err);
    });
    server.on("listening", () => resolve({
      port: actualPort, token,
      url: (id) => `http://127.0.0.1:${actualPort}/${id ? `plans/${encodeURIComponent(id)}` : ""}?t=${token}`,
      close: () => new Promise((r) => server.close(() => r())),
    }));
    listen();
  });
}

