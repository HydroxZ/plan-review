// plan-kit · opencode plugin
// Deterministic work (validation, packets, gate, merge, HTML) runs here as plain code.
// Agents are only started for what needs judgment: drafting the plan, writing code, checks, fixes, answers.
//
// Written against @opencode/plugin 2.6.x (Plugin = { id, setup(ctx) }). Plugin.define is the identity
// function, so a plain object is exported and no dependency is needed.
import fs from "node:fs";
import path from "node:path";
import * as K from "./lib/index.mjs";

const SECTIONS = ["summary", "acceptance", "constraints", "decisions", "contracts", "impact", "todos", "tests", "data", "look", "cases", "roles", "extracts", "rules", "evidence", "assumptions", "anchors", "state"];

function parseModel(spec) {
  if (!spec || typeof spec !== "string" || !spec.includes("/")) return undefined;
  const [providerID, ...rest] = spec.split("/");
  return { providerID, id: rest.join("/") };
}

function describeCall(e) {
  const input = e.input && typeof e.input === "object" ? e.input : {};
  const arg = input.filePath ?? input.path ?? input.pattern ?? input.command ?? input.query ?? input.url ?? input.plan ?? "";
  const mark = e.status === "error" ? " ✗" : "";
  return `${e.tool}${arg ? " " + String(arg).slice(0, 140) : ""}${mark}`;
}

const text = (content) => ({ content: typeof content === "string" ? content : JSON.stringify(content) });

export default {
  id: "plan-kit",
  async setup(ctx) {
    // Options: opencode config ("options" of the plugin entry) or .plans/config.json, the file wins.
    // opencode loads this plugin once per folder, also inside each repo where an agent works: all copies use one root and one hub.
    const base = ctx.options?.root ? path.resolve(ctx.location.directory, ctx.options.root) : K.findRoot(ctx.location.directory);
    const o = { ...(ctx.options ?? {}), ...K.readJson(path.join(base, ".plans", "config.json"), {}) };
    const root = o.root && o.root !== ctx.options?.root ? path.resolve(ctx.location.directory, o.root) : base;
    const opts = {
      parallel: o.parallel ?? 3,          // repos worked on at the same time
      maxAttempts: o.maxAttempts ?? 3,    // gate failures per todo before giving up (or escalating)
      rollAfter: o.rollAfter ?? 6,        // todos per agent session, then a fresh session
      branch: o.branch ?? "auto",         // "auto" | "current" | a name like "feature/{id}"; {tipo}: patch, minor or major
      branchPattern: o.branchPattern ?? K.PATTERN,
      checkpoint: o.checkpoint ?? "commit", // "commit" (one per todo) | "stage" (git add only)
      acceptance: o.acceptance ?? true,   // run the plan's own tests at the end
      azureWrite: o.azureWrite === true,  // off unless the team turns it on: then the page's button may push, open draft PRs and comment
      port: o.port ?? 7420,
      blast: o.blast === false ? false : { timeoutMs: (Number(o.blast?.timeout) || 90) * 1000 }, // seconds; it runs aside and nothing waits for it
      editor: o.editor,                   // default { be: "idea", fe: "vscode" }; or one for all: "vscode" | "vscode-insiders" | "cursor" | "idea"
      ideaPath: o.ideaPath,               // only when IntelliJ is not found by itself
      logs: { via: o.logs?.via, maxGB: K.capGB(o.logs?.maxGB) }, // Dynatrace: which MCP tool, and how many GB one search may read
      tools: o.tools !== "all",           // every agent sees only the plan_* tools it needs: fewer tokens in every request
      database: o.database ?? {},         // { postgres, db2 }: name of the MCP tool or server that counts, when there is more than one
      sketches: o.sketches !== false,     // a small drawing of every step before the yes; false: only with the button
      models: o.models ?? {}, // { worker, escalate, checker, fixer, guide, sketch, reviewer } as "provider/model"
    };

    // sessionID → { planId, kind, target, runId, onLog, report }
    K.hubOf(root).branch = { branch: opts.branch, pattern: opts.branchPattern };
    const hub = K.hubOf(root), { tracked, executions, again } = hub; // executions: planId → AbortController · again: to run once more
    const started = new Set(); // executions this copy started: they end with it
    let lastContext = null;  // context of the latest plan_* call: the page's buttons reach the MCP server through it
    let ownServer = null;
    if (!executions.size) K.settleExecutions(root); // left half done by an opencode that was closed

    const calls = hub.calls, oops = (err) => { K.noteProblem(root, err); K.bus.emit("toast", { level: "error", text: err.message }); };
    // ---------- what the agents do, live on the page (no extra tokens). key(): the feed to write to, now.
    function feedFor({ id, key, dir }) {
      const words = new Map(); // message part → { key, text, timer }
      const flush = (k, w) => { clearTimeout(w.timer); w.timer = null; if (w.text.trim()) K.putFeed(root, id, w.key, { id: k, kind: "say", text: K.clip(w.text, 4000) }); };
      return {
        say({ assistantMessageID: m, ordinal = 0, delta, text: whole }) {
          const k = `w-${m}-${ordinal}`;
          if (!words.has(k)) words.set(k, { key: key(), text: "", timer: null });
          const w = words.get(k);
          if (!w.key) return;
          w.text = whole ?? w.text + delta;
          if (whole != null) flush(k, w); else w.timer ??= setTimeout(() => flush(k, w), 60);
        },
        tool(e, status) {
          const at = calls.get(e.id) ?? key(); // a call belongs to the step where it started
          if (status === "running") calls.set(e.id, at); else calls.delete(e.id);
          const entry = at && K.toolEntry({ id: e.id ?? `${e.tool}-${Date.now()}`, tool: String(e.tool), input: e.input, status, dir });
          if (entry) K.putFeed(root, id, at, entry);
        },
      };
    }

    // The story of a request, before and after its plan exists: what was read, and the words when it started from the page.
    const askFeed = (a) => {
      const parts = new Map();
      return {
        say({ assistantMessageID: m, ordinal = 0, delta, text: whole }) { const k = `w-${m}-${ordinal}`, t = whole ?? (parts.get(k) ?? "") + delta; parts.set(k, t); if (t.trim() && a.page) K.putAsk(root, a, { id: k, kind: "say", text: K.clip(t, 4000) }); },
        tool(e, status) { const entry = K.toolEntry({ id: e.id ?? `${e.tool}-${Date.now()}`, tool: String(e.tool), input: e.input, status, dir: root }); if (entry) K.putAsk(root, a, entry); },
      };
    };
    const asked = (sessionID, text) => { const a = K.newAsk({ text }); a.feed = askFeed(a); hub.asks.set(sessionID, a); return a; };
    const born = (id, context) => { const t = tracked.get(context?.sessionID), a = t?.ask ?? hub.asks.get(context?.sessionID); if (!K.bornAsk(root, a, id)) return; if (t) { t.planId = id; K.rememberSession(root, context.sessionID, { planId: id, kind: "plan" }); } };

    // ---------- sessions
    async function openSession({ agent, title, cwd, prompt, permissions, model, info }) {
      const s = await ctx.session.create({ agent, title, location: { directory: cwd }, permissions, model: parseModel(model) });
      tracked.set(s.id, { ...info, report: null });
      K.rememberSession(root, s.id, { planId: info.planId, kind: info.kind, target: info.target, runId: info.runId });
      await ctx.session.prompt({ sessionID: s.id, text: prompt });
      return s.id;
    }
    async function continueSession(sessionID, prompt, info) {
      tracked.set(sessionID, { ...(tracked.get(sessionID) ?? {}), ...info, report: null, last: null, busy: 0 });
      await ctx.session.prompt({ sessionID, text: prompt });
    }
    async function waitFor(sessionID, signal) {
      const stop = () => ctx.session.interrupt({ sessionID }).catch(() => {});
      signal?.addEventListener?.("abort", stop, { once: true });
      try { await ctx.session.wait({ sessionID }); } finally { signal?.removeEventListener?.("abort", stop); await count(sessionID); }
      return tracked.get(sessionID)?.report ?? null;
    }

    // opencode says when a session is over, but at times late or never. What counts: the work is saved, or the last words are written and nothing follows.
    async function finished(sessionID, { done, quietMs = 20_000 } = {}) {
      let over = false; const real = waitFor(sessionID).finally(() => { over = true; }); real.catch(() => {});
      const seen = (async () => { while (!over) { await new Promise((r) => setTimeout(r, 300)); const t = tracked.get(sessionID); if (done?.() || (t?.last && !t.busy && Date.now() - t.last > quietMs)) { if (!over) count(sessionID)?.catch?.(() => {}); return t?.report ?? null; } } return real; })();
      return { report: await Promise.race([real, seen]), real };
    }

    // One session per repo (and per rollover). The worker may edit only the unit's paths;
    // the gate checks each todo's own paths afterwards, whatever happens here.
    const executorFor = (planId) => ({
      async work({ unit, signal }) {
        const permissions = [
          { action: "edit", resource: "*", effect: "deny" },
          ...unit.allowedFiles.flatMap((g) => [
            { action: "edit", resource: g, effect: "allow" },
            { action: "edit", resource: path.join(unit.dir, g), effect: "allow" },
          ]),
        ];
        const info = { planId, kind: "worker", target: unit.repo, unit, onLog: unit.log, feed: feedFor({ id: planId, key: () => unit.currentId, dir: unit.dir }) };
        let sid = null;
        if (unit.again) { // the conversation of before: only what is new goes to it
          try { if (ctx.session.get) { const r = await ctx.session.get({ sessionID: unit.again }); if (!r || r.error) throw new Error("not there"); } K.rememberSession(root, unit.again, { planId, kind: "worker", target: unit.repo }); await continueSession(unit.again, unit.prompt, info); sid = unit.again; }
          catch { tracked.delete(unit.again); unit.log("la conversazione di prima non c'è più: ne apro una nuova"); unit.prompt = await unit.fullPrompt(); }
        }
        sid ??= await openSession({ agent: "plan-worker", title: `plan ${planId} · ${unit.repo}`, cwd: unit.dir, prompt: unit.prompt, permissions, model: unit.model ?? opts.models.worker, info });
        unit.sessionID = sid;
        await waitFor(sid, signal);
        while (!signal?.aborted) {
          const say = await unit.quiet(); // stopped without closing the step: ask once, then the checks decide
          if (!say) break;
          await ctx.session.prompt({ sessionID: sid, text: say });
          await waitFor(sid, signal);
        }
      },
    });

    // The Azure DevOps MCP server configured in opencode, called from inside the running tool call:
    // its answers reach plan-kit's code, not the model. Null when it is not configured (then: Azure CLI).
    const adoClient = async (context) => {
      try { const list = await ctx.tool.list?.(); return list?.length ? K.mcpAzure(list, context) : null; } catch { return null; }
    };

    // The past changes stay fresh by themselves: only what is new since the last time, aside.
    const keepFresh = (client) => K.keepFresh(root, { client, onDone: () => K.bus.emit("change", { kind: "history" }) });

    // The search of a clean-up, run by this code through the database's MCP server: no tokens, and the rows stay out of the model.
    const countData = async ({ id, bid, via, remember }, context = lastContext) => {
      const r = await K.countData(root, id, bid, { tools: (await ctx.tool.list?.()) ?? [], context, via, remember, prefer: opts.database });
      if (r.via) { K.writeStatic(root, id); K.bus.emit("change", { id }); }
      return r;
    };

    // Questions answered by code: the path of a value, the errors in the logs, where a list of values is written, who may do what…
    const lookAt = async ({ id, what, args = {}, via, page = false }, context = lastContext) => {
      const tools = async () => (await ctx.tool.list?.()) ?? [], db = async () => ({ tools: await tools(), context, via, prefer: opts.database }), say = (r, text) => (page ? r : text), keep = (patch) => { if (id) { K.saveLook(root, id, patch); K.bus.emit("change", { id }); } };
      const wait = page ? 25_000 : 60_000, slow = "Still reading the code: go on, and ask again in a minute.";
      switch (what) {
        case "trace": { const r = await K.askCode(root, "trace", args, { wait }); if (!r) return say({ busy: true }, slow); if (!r.spots) keep({ trace: { ...r, at: K.now() } }); return say(r, K.formatCode("trace", r)); }
        case "value": { const r = await K.readValue(root, id, args, { ...(await db()), reveal: page }); if (!page) K.bus.emit("change", { id }); return say(r, page ? "" : K.formatValue(r)); }
        case "errors": { const r = await K.findErrors(root, { ...args, via }, { tools: await tools(), context, prefer: opts.logs.via, maxGB: opts.logs.maxGB }); if (r.groups) keep({ errors: { ...r, at: K.now() } }); return say(r, K.formatLogs(r)); }
        case "values": {
          const old = id ? K.loadState(root, id).places : null, ask = args.name || args.values ? args : { name: old?.name, values: old?.values, add: old?.add }, r = await K.askCode(root, "values", ask, { wait }); if (!r) return say({ busy: true }, slow);
          if (!id) return K.formatCode("values", r); K.updateState(root, id, (s) => { s.places = { ...r, at: K.now() }; });
          const plan = K.loadPlan(root, id), ops = !page && !K.isApproved(plan) && plan.template?.id === "stato" ? K.placesOps(plan, r) : []; if (ops.length) { K.patchPlan(root, id, ops, { by: "plan-kit", reason: "i file dove va scritto il valore nuovo" }); K.writeStatic(root, id); }
          K.bus.emit("change", { id }); return say(r, `${K.formatCode("values", r)}${ops.length ? "\nThe files are already in the steps of the plan (allowedFiles, read)." : ""}`);
        }
        case "roles": { const r = await K.askCode(root, "roles", args, { wait }); if (!r) return say({ busy: true }, slow); return say(r, K.formatCode("roles", r)); }
        case "slow": { const r = await K.slowQuery(root, id, args, await db()); K.bus.emit("change", { id }); return say(r, K.formatSlow(r)); }
        case "extract": { const list = K.loadPlan(root, id).extracts ?? [], out = []; if (!list.length) return say({}, "This plan has no lists."); for (const x of list.filter((y) => !args.id || y.id === args.id)) { const r = await K.countExtract(root, id, x.id, { ...(await db()), preview: page }); if (page) { K.bus.emit("change", { id }); return r; } out.push(K.formatExtract(x, r)); if (r.choose || r.none) break; } K.bus.emit("change", { id }); return out.join("\n"); }
        case "excel": if (!page) return "Only the user makes the file, from the page."; return await K.buildExcel(root, id, args.id, await db());
        default: throw new Error(`what: trace | value | errors | values | roles | slow | extract`);
      }
    };

    // ---------- agent actions behind the HTML buttons
    const agentApi = {
      count: countData, look: lookAt,
      async about() { let list = []; try { list = (await ctx.tool.list?.()) ?? []; } catch { /* idem */ } const has = (rx) => (list.some((t) => rx.test(t.name ?? t.id ?? "")) ? "collegato" : "non collegato"); return { opencode: ctx.version ?? ctx.app?.version, azure: has(/wit_|repo_.*pull|azure/i), database: list.some((t) => K.isDbTool(t.name ?? t.id ?? "")) ? "collegato" : "non collegato", logs: list.some((t) => K.isLogTool(t.name ?? t.id ?? "")) ? "collegato" : "non collegato" }; },
      async start({ id, kind, target, text: note, touches }) {
        const plan = K.loadPlan(root, id);
        const LABEL = { check: "Verifica", fix: "Correzione del piano", alt: "Alternativa a", update: "Aggiornamento dal piano", cover: "Punti fuori dal piano", solve: "Preparo la modifica" };
        const label = `${LABEL[kind] ?? kind} ${target ?? ""}`.trim();
        const run = K.startRun(root, id, { kind, target, label });
        const onLog = (line) => K.appendRunLog(root, id, run.id, line);
        const info = { planId: id, kind, target, runId: run.id, onLog, feed: feedFor({ id, key: () => run.id, dir: root }) };
        let agent = "plan-checker", model = opts.models.checker, prompt;
        const head = `Plan ${id} v${plan.version}. Read only what you need with plan_get (start with section "summary").`;

        if (kind === "cover") {
          agent = "plan-fixer"; model = opts.models.fixer;
          const res = K.loadBlast(root, id), ok = new Set(K.loadState(root, id).blastOk ?? []), list = (res?.targets ?? []).flatMap((t) => t.points.filter((p) => ["out", "check"].includes(p.status) && !ok.has(K.pointKey(t, p))).map((p) => `- ${p.repo}/${p.file}:${p.line} ${p.name}: ${p.use} ${t.name}${t.field ? `.${t.field}` : ""}${p.status === "check" ? " (uncertain link)" : ""}`));
          prompt = `${head}\nThe code uses what this plan changes in places no todo covers:\n${list.slice(0, 30).join("\n")}${list.length > 30 ? `\n(and ${list.length - 30} more)` : ""}\nLook at each one (only those lines). For those that must change, propose ONE plan change with plan_propose: widen allowedFiles of the todo that already does that work, or add a small todo; never touch contracts. Leave out those that work as they are. Then plan_report: status "ok", summary in Italian: which places are now covered and which need nothing, and why.`;
        } else if (kind === "check") {
          prompt = `${head}\nVerify item ${target}${note ? `: ${note}` : ""}.\nUse read/grep/glob and the allowed commands. Do not edit files.\nFinish with plan_report: status "ok" or "fail", summary of at most 5 lines, findings with file:line.`;
        } else if (kind === "fix" || kind === "alt") {
          agent = "plan-fixer"; model = opts.models.fixer;
          const ts = K.todoState(K.loadState(root, id), target);
          const failure = ts.failure ?? ts.lastFailure;
          prompt = kind === "fix"
            ? `${head}\nTodo ${target} needs a plan change.\n${ts.blocked ? `Worker blocked: ${ts.blocked.reason}\n` : ""}${failure?.list ? `Checks that failed:\n${K.failuresText(failure, { head: false, room: 2600 }).join("\n")}\n` : failure ? `Gate failure (${failure.kind}):\n\`\`\`\n${failure.excerpt ?? (failure.files ?? []).join("\n")}\n\`\`\`\n` : ""}${note ? `Reviewer note: ${note}\n` : ""}Find the cause in the plan (packet scope, allowed files, doneWhen, contract, dependency). Propose the smallest fix with plan_propose, then plan_report.`
            : `${head}\nPropose one alternative to decision ${target}${note ? ` (${note})` : ""}. Use plan_propose with ops that change the decision and every contract or todo it affects. Then plan_report.`;
        } else if (kind === "update") {
          agent = "plan-architect"; model = opts.models.architect;
          prompt = `${K.playbook("completa", { id, follows: target, text: note || "allinea il piano al codice di oggi", url: "(la pagina è già aperta)", touches: (touches ?? []).map((t) => `- ${t.repo}@${t.sha} ${t.subject}: ${t.files.join(", ")}`).join("\n") || "- nessun commit trovato" })}\nThen plan_report, status "ok".`;
        } else if (kind === "solve") {
          agent = "plan-architect"; model = opts.models.architect;
          prompt = `${K.playbook("risolvi", { id, text: note || "quello che serve per risolvere", url: "(la pagina è già aperta)" })}\nThen plan_report, status "ok".`;
        } else {
          throw new Error(`azione agente sconosciuta: ${kind}`);
        }
        const sid = await openSession({ agent, title: `plan ${id} · ${kind} ${target ?? ""}`, cwd: root, prompt, model, info });
        waitFor(sid).then(() => finishIfOpen(id, run.id, sid)).catch((e) => K.finishRun(root, id, run.id, { status: "failed", summary: e.message }));
        return run.id;
      },
      // A word from the user to the agent at work, read at its next step; also a note, if the todo has to start again.
      async say({ id, todo, text }) {
        K.updateState(root, id, (s) => { const t = K.todoState(s, todo); s.todos[todo] = { ...t, hint: [t.hint, text].filter(Boolean).join("\n").slice(-4000) }; });
        const at = [...tracked].find(([, t]) => t.kind === "worker" && t.planId === id && t.unit && !t.unit.closed && t.unit.currentId === todo && t.unit.sessionID);
        K.putFeed(root, id, todo, { kind: "you", text: K.clip(text, 4000), waits: !at || undefined });
        if (!at) return false;
        await ctx.session.prompt({ sessionID: at[0], delivery: "steer", text: `Message from the user, about ${todo}:\n${text}\n\nFollow it now, within the files allowed for ${todo}; the contracts stay as they are (if it needs another contract, report "blocked" with contractChange). Then go on and close ${todo} with plan_report as usual.` });
        return true;
      },
      async run({ id, only, step }) {
        if (executions.has(id)) { again.add(id); return null; } // e.g. a step unblocked while the other repo works
        const ac = new AbortController();
        executions.set(id, ac); started.add(ac);
        try {
          return await K.runPlan({
            root, id, executor: executorFor(id), only, step, signal: ac.signal,
            parallel: opts.parallel, maxAttempts: opts.maxAttempts, rollAfter: opts.rollAfter,
            branch: opts.branch, branchPattern: opts.branchPattern, checkpointMode: opts.checkpoint, acceptance: opts.acceptance,
            model: opts.models.worker, escalateModel: opts.models.escalate,
          });
        } finally {
          executions.delete(id); started.delete(ac);
          K.writeStatic(root, id);
          K.bus.emit("change", { id, kind: "blast" });
          if (again.delete(id) && !ac.signal.aborted) agentApi.run({ id }).catch(oops);
        }
      },
      async stop({ id }) { again.delete(id); executions.get(id)?.abort(); },
      azure: () => (lastContext ? adoClient(lastContext) : null),
    };

    // ---------- live answers: opencode streams the text, the page shows it while it is written
    let listening = null;
    function listen() {
      if (hub.listening || !ctx.event?.subscribe) return; // one copy listens for all: opencode sends every session's events to each
      const ac = listening = hub.listening = new AbortController();
      (async () => {
        while (!ac.signal.aborted) {
          try {
            for await (const e of ctx.event.subscribe({ types: ["session.text.delta", "session.text.ended"], signal: ac.signal })) {
              const { live, feed } = tracked.get(e.data?.sessionID) ?? {};
              const t0 = tracked.get(e.data?.sessionID); if (t0) t0.last = e.type === "session.text.ended" ? Date.now() : null;
              feed?.say(e.data);
              if (!feed) hub.asks.get(e.data?.sessionID)?.feed.say(e.data);
              if (e.type === "session.text.ended") heard(e.data?.sessionID, true);
              if (!live) continue;
              const { assistantMessageID: m, ordinal = 0, delta, text: whole } = e.data;
              if (live.message !== m) { live.message = m; live.parts = []; } // only the last message is the answer
              live.parts[ordinal] = whole ?? (live.parts[ordinal] ?? "") + delta;
              live.send();
            }
          } catch { /* the stream broke: listen again */ }
          if (!ac.signal.aborted) await new Promise((r) => setTimeout(r, 1000));
        }
      })();
    }
    const DOING = { read: (i) => `Leggo ${path.basename(String(i.filePath ?? i.path ?? "un file"))}`, grep: () => "Cerco nel codice", glob: () => "Cerco nel codice", plan_get: () => "Guardo il piano", plan_propose: () => "Preparo la modifica", plan_example: () => "Guardo come avete già fatto", plan_pr: (i) => (i.what === "search" ? "Cerco nel codice" : i.file ? `Leggo ${path.basename(String(i.file))}` : "Rileggo le modifiche") };
    const answering = new Map(); // comment id → { sid, stopped }

    agentApi.comment = async ({ id, cid }) => {
      const c = K.openAnswer(root, id, cid), job = { sid: null, stopped: false };
      answering.set(cid, job);
      const live = { message: null, parts: [], timer: null, doing: null };
      const now = () => live.parts.filter(Boolean).join("\n\n");
      const push = () => { live.timer = null; K.bus.emit("note", { id, comment: cid, text: now(), doing: live.doing }); };
      live.send = () => { live.timer ??= setTimeout(push, 40); };
      live.step = (e) => { const d = DOING[e.tool]; if (d) { live.doing = d(e.input && typeof e.input === "object" ? e.input : {}); live.parts = []; live.send(); } };
      const info = { planId: id, kind: "comment", comment: cid, live, proposals: [], onLog: null };
      const how = ctx.event?.subscribe ? "" : "\n\n(Send the answer with plan_report, status \"answer\", in summary.)";
      const moment = () => K.momentOf(K.loadPlan(root, id), K.loadState(root, id), K.loadOutcome(root, id));
      let status = "failed", answer = "";
      try {
        const old = K.loadState(root, id).sessions?.[cid];
        if (old) try { await continueSession(old, K.commentPrompt(root, id, { ...c, messages: c.messages.slice(0, -1) }, { moment: moment(), continued: true }) + how, info); job.sid = old; } catch { /* session gone: a new one reads the thread */ }
        if (!job.sid) {
          job.sid = await openSession({ agent: "plan-guide", title: `plan ${id} · commento ${c.n}`, cwd: root, model: opts.models.guide, info, prompt: K.commentPrompt(root, id, { ...c, messages: c.messages.slice(0, -1) }, { moment: moment() }) + how });
          K.updateState(root, id, (s) => { s.sessions = { ...(s.sessions ?? {}), [cid]: job.sid }; });
        }
        if (job.stopped) await ctx.session.interrupt({ sessionID: job.sid }).catch(() => {});
        const { report } = await finished(job.sid, { done: () => job.stopped });
        await new Promise((r) => setTimeout(r, 120)); // the last words may still be on their way
        // No stream in this opencode, or the agent used plan_report: same answer, all at once.
        answer = now() || report?.summary || (info.proposals.length ? "Ho preparato la modifica." : "");
        status = job.stopped ? "stopped" : answer ? "done" : "failed";
      } finally {
        clearTimeout(live.timer);
        answering.delete(cid);
        K.closeAnswer(root, id, cid, { text: answer, status, proposals: info.proposals });
        K.bus.emit("note", { id, comment: cid, text: answer, status });
      }
    };
    // A request written in the page: a session of its own, with the same instructions /plan gives. It becomes a plan, an answer, or a question back.
    const running = async (a, sid) => { try { await finished(sid, { quietMs: 30_000, done: () => a.stopped }); await new Promise((r) => setTimeout(r, 120)); K.endAsk(root, a, a.stopped ? "stopped" : "ok"); } catch (err) { K.endAsk(root, a, "failed", err.message); } if (a.plan) K.writeStatic(root, a.plan); };
    agentApi.ask = async ({ text }) => {
      const r = K.routePlan(root, text);
      if (r.kind === "archive") throw new Error("Scrivi cosa ti serve");
      if (r.id && !(r.kind === "revise" && r.text)) return { plan: r.id };
      const a = K.newAsk({ text, page: true }); a.feed = askFeed(a);
      const sid = await openSession({ agent: "plan-architect", title: `richiesta · ${K.clip(a.text, 60)}`, cwd: root, model: opts.models.architect, info: { kind: "plan", planId: r.id, feed: a.feed, ask: a },
        prompt: `Chiama plan_go con text uguale a questo, senza cambiarlo:\n\n${a.text}\n\nPoi fai solo quello che ti risponde. L'utente ti legge da una pagina, non da opencode: se ti manca qualcosa, chiudi con una domanda sola, in parole semplici.` });
      a.sid = sid; hub.asks.set(sid, a); running(a, sid);
      return { key: a.key };
    };
    const askOf = (key) => [...hub.asks.values()].find((a) => a.key === key);
    agentApi.askView = (key) => { const a = askOf(key); return a?.page ? K.askView(a) : null; };
    agentApi.asks = () => [...hub.asks.values()].filter((a) => a.page && !a.plan && a.status !== "stopped").map((a) => ({ key: a.key, text: a.text, at: a.at, status: a.status })).reverse();
    agentApi.reask = async ({ key, text }) => {
      const a = askOf(key); if (!a?.page) throw new Error("Questa richiesta non c'è più: scrivila di nuovo"); if (a.status === "running") throw new Error("Sta ancora lavorando");
      Object.assign(a, { status: "running", stopped: false, reply: "" }); K.putAsk(root, a, { kind: "you", text: K.clip(text, 4000) });
      await continueSession(a.sid, text, {}); running(a, a.sid);
    };
    agentApi.stopAsk = async ({ key }) => { const a = askOf(key); if (!a?.page) return; a.stopped = true; await ctx.session.interrupt({ sessionID: a.sid }).catch(() => {}); };
    agentApi.stopComment = async ({ cid }) => {
      const job = answering.get(cid);
      if (!job) return;
      job.stopped = true;
      if (job.sid) await ctx.session.interrupt({ sessionID: job.sid }).catch(() => {});
    };

    // ---------- a pull request: one agent reads it and leaves its notes; the questions go on in the same session, which already knows the code
    const prJobs = (hub.prJobs ??= new Map()); // key → { sid, stopped }
    const prDir = (key) => path.resolve(root, K.findRepos(root)[K.loadPr(root, key)?.repo] ?? ".");
    agentApi.pr = {
      async read({ key, only }) {
        if (prJobs.has(key)) return; const r = K.loadPr(root, key); if (!r?.head) throw new Error("Il codice della PR non è ancora pronto: riprova tra un momento");
        const job = { sid: null, stopped: false }, mode = only === "new" && r.read?.sha ? "new" : "all", t0 = Date.now(); prJobs.set(key, job);
        K.setRead(root, key, { status: "running", at: K.now(), mode, saved: false, error: undefined }); K.startFeed(root, key, "lettura"); let status = "failed", error;
        try {
          job.sid = await openSession({ agent: "plan-reviewer", title: `PR ${r.id} · ${K.clip(r.pr.title, 50)}`, cwd: prDir(key), model: opts.models.reviewer ?? opts.models.checker, prompt: await K.prPrompt(root, key, { only: mode }), info: { planId: key, kind: "review", target: key, feed: feedFor({ id: key, key: () => "lettura", dir: prDir(key) }) } });
          if (job.stopped) await ctx.session.interrupt({ sessionID: job.sid }).catch(() => {});
          const done = () => job.stopped || !!K.loadPr(root, key).read.saved; await finished(job.sid, { done, quietMs: 45_000 }); if (!done()) { const t = tracked.get(job.sid); if (t) t.last = null; await ctx.session.prompt({ sessionID: job.sid, text: "Nothing was saved: send the review now with plan_review." }); await finished(job.sid, { done, quietMs: 45_000 }); }
          status = K.loadPr(root, key).read.saved ? "done" : job.stopped ? "stopped" : "failed";
        } catch (e) { error = e.message; } finally {
          prJobs.delete(key); K.setRead(root, key, { status, error, ms: Date.now() - t0, session: job.sid, ...(status === "done" ? { sha: r.head } : {}) });
        }
      },
      async ask({ key, cid }) {
        const r = K.loadPr(root, key), c = r.comments.find((x) => x.id === cid), job = { sid: null, stopped: false }, live = { message: null, parts: [], timer: null, doing: null }; prJobs.set(`${key}|${cid}`, job);
        const text = () => live.parts.filter(Boolean).join("\n\n"); live.send = () => { live.timer ??= setTimeout(() => { live.timer = null; K.bus.emit("note", { id: key, comment: cid, text: text(), doing: live.doing }); }, 40); };
        live.step = (e) => { const d = DOING[e.tool]; if (d) { live.doing = d(e.input && typeof e.input === "object" ? e.input : {}); live.parts = []; live.send(); } };
        const info = { planId: key, kind: "comment", target: key, live, onLog: null, feed: null }; let status = "failed", answer = "";
        try {
          if (r.read?.session) try { await continueSession(r.read.session, K.askPrompt(root, key, c, { first: false }), info); job.sid = r.read.session; } catch { /* the session is gone: a new one */ }
          job.sid ??= await openSession({ agent: "plan-reviewer", title: `PR ${r.id} · domanda`, cwd: prDir(key), model: opts.models.reviewer ?? opts.models.checker, info, prompt: K.askPrompt(root, key, c, { first: true }) });
          if (r.read?.session !== job.sid) K.setRead(root, key, { session: job.sid }); if (job.stopped) await ctx.session.interrupt({ sessionID: job.sid }).catch(() => {});
          const { real } = await finished(job.sid, { done: () => job.stopped, quietMs: 6000 }); await new Promise((x) => setTimeout(x, 120)); answer = text(); status = job.stopped ? "stopped" : answer ? "done" : "failed";
          real.then(() => { const more = text(); if (status === "done" && more.length > answer.length) K.endAskPr(root, key, cid, { text: more, status }); }).catch(() => {}); // it had something to add
        } finally { clearTimeout(live.timer); prJobs.delete(`${key}|${cid}`); K.endAskPr(root, key, cid, { text: answer, status }); K.bus.emit("note", { id: key, comment: cid, text: answer, status }); }
      },
      // The same note in more than one review: the agent writes the rule, code proves it before it is saved
      async rule({ key, nid }) {
        const k = `${key}|regola`; if (prJobs.has(k)) return; const r = K.loadPr(root, key), n = r?.notes.find((x) => x.id === nid), rep = r && K.repeatsOf(root, key, r).find((x) => x.note === nid); if (!n || !rep) throw new Error("Questa nota c'è in una PR sola");
        const job = { sid: null, stopped: false }; prJobs.set(k, job); K.setRuling(root, key, { note: nid, seen: rep.seen }); K.startFeed(root, key, "regola"); let error;
        try {
          job.sid = await openSession({ agent: "plan-reviewer", title: `Regola · ${K.clip(n.title, 50)}`, cwd: prDir(key), model: opts.models.reviewer ?? opts.models.checker, prompt: await K.rulePrompt(K.prHome(root, key) ?? prDir(key), r, n, rep.seen), info: { planId: key, kind: "review", target: key, feed: feedFor({ id: key, key: () => "regola", dir: prDir(key) }) } });
          if (job.stopped) await ctx.session.interrupt({ sessionID: job.sid }).catch(() => {}); await finished(job.sid, { done: () => job.stopped, quietMs: 45_000 });
          if (!job.stopped && !K.loadPrRules(root).some((x) => x.seen.some((s) => s.note === nid))) error = "Non sono riuscito a scrivere una regola che trovi l'errore";
        } catch (e) { error = e.message; } finally { prJobs.delete(k); K.setRuling(root, key, error ? { note: nid, seen: [], error } : null); }
      },
      async stop({ key }) { for (const [k, job] of prJobs) if (k === key || k.startsWith(`${key}|`)) { job.stopped = true; if (job.sid) await ctx.session.interrupt({ sessionID: job.sid }).catch(() => {}); } },
    };

    function finishIfOpen(planId, runId, sessionID) {
      const run = K.loadRun(root, planId, runId);
      if (run?.status === "running") K.finishRun(root, planId, runId, { status: "done", summary: "(l'agente non ha inviato un report)", sessionID });
    }

    // ---------- one drawing per step, all with one agent and one call. Never needed to approve or to work.
    agentApi.show = async ({ id, again = false }) => {
      const list = K.staleSketches(root, id, { again }); if (!list.length || hub.sketching.has(id)) return null;
      hub.sketching.add(id); K.bus.emit("change", { id, kind: "sketch" });
      try {
        const sid = await openSession({ agent: "plan-sketch", title: `plan ${id} · schizzi`, cwd: root, model: opts.models.sketch ?? opts.models.guide, info: { planId: id, kind: "show" }, prompt: K.sketchPrompt(root, id, list) });
        await waitFor(sid);
        return sid;
      } finally { K.markTried(root, id, list); hub.sketching.delete(id); K.writeStatic(root, id); K.bus.emit("change", { id, kind: "sketch" }); }
    };
    agentApi.sketching = (id) => hub.sketching.has(id);

    // ---------- tokens: what every session of a plan used (see usage.mjs)
    const said = (id) => K.bus.emit("change", { id, kind: "usage" });
    async function count(sessionID) { // a session of plan-kit
      const t = tracked.get(sessionID); if (!t?.planId) return;
      try { if (K.recordUsage(root, t.planId, sessionID, { kind: t.kind, target: t.target }, await usageOf(sessionID))) said(t.planId); } catch { /* a number missing, never the work */ }
    }
    async function follow(name, input, context) { // the user's session, after each plan_* call
      const sid = context?.sessionID; if (!sid || tracked.has(sid) || name === "plan_go") return;
      try {
        const total = await usageOf(sid), was = K.recallSession(root, sid); if (!total) return;
        if (was?.planId) { if (K.recordUsage(root, was.planId, sid, { kind: was.kind, target: was.target }, total)) said(was.planId); return; }
        const id = String((name === "plan_from_template" ? input.id : typeof input.plan === "object" ? input.plan?.id : input.plan) ?? ""), known = id && fs.existsSync(path.join(root, ".plans", id, "plan.json"));
        if ((known || hub.meter.has(sid)) && hub.meter.settle(sid, known ? id : null, total)) said(hub.meter.planOf(sid));
      } catch { /* idem */ }
    }
    const waits = new Map(), soon = (sid, ms, job) => { clearTimeout(waits.get(sid)); const t = setTimeout(() => { waits.delete(sid); job().catch(() => {}); }, ms); t.unref?.(); waits.set(sid, t); };
    function heard(sid, ended) { // words or tools of a session: the end of a turn of the user's one, or a subagent of a session we follow
      if (!sid || tracked.has(sid)) return;
      if (hub.meter.has(sid)) { if (ended) soon(sid, 1000, async () => { if (hub.meter.settle(sid, null, await usageOf(sid), { idle: true })) said(hub.meter.planOf(sid)); }); return; }
      if (hub.kin.get(sid) === null || (!hub.meter.at.size && !tracked.size)) return;
      soon(sid, 1500, async () => {
        const total = await usageOf(sid); if (!hub.kin.has(sid)) hub.kin.set(sid, total?.parentID ?? null);
        const up = hub.kin.get(sid), t = up && tracked.get(up); if (!up) return;
        if (t?.planId) { if (K.recordUsage(root, t.planId, sid, { kind: t.kind, sub: true }, total)) said(t.planId); } else if (hub.meter.child(sid, up, total)) said(hub.meter.planOf(up));
      });
    }
    // Session totals from opencode; null when this version does not give them.
    async function usageOf(sessionID) {
      try {
        const r = await ctx.session.get?.({ sessionID }), s = r?.tokens ? r : r?.data, t = s?.tokens;
        return t ? { parentID: s.parentID,  input: t.input ?? 0, output: (t.output ?? 0) + (t.reasoning ?? 0), cache: (t.cache?.read ?? 0) + (t.cache?.write ?? 0), cost: Number(s.cost) || 0 } : null;
      } catch { return null; }
    }

    const ensureServer = async () => {
      listen();
      if (!hub.server) {
        K.settlePlanning(root);
        const mine = hub.server = K.startServer({ root, port: opts.port, token: K.pageKey(root), agent: agentApi, azureWrite: opts.azureWrite, blast: opts.blast, editor: opts.editor, ideaPath: opts.ideaPath, sketches: opts.sketches, checkpoint: opts.checkpoint, onError: () => {} });
        try { ownServer = await mine; } catch (err) { if (hub.server === mine) hub.server = null; throw err; }
      }
      return await hub.server;
    };

    const startRun = async ({ id, only }) => {
      const problems = K.readiness(K.loadPlan(root, id)), s = await ensureServer();
      if (problems.length) return `Non posso partire:\n${problems.join("\n")}\nPagina: ${s.url(id)}`;
      agentApi.run({ id, only }).catch(oops);
      return `Esecuzione avviata. Segui qui: ${s.url(id)}`;
    };
    const statusText = (id) => {
      const p = K.loadPlan(root, id), s = K.loadState(root, id);
      return [`${p.id} v${p.version} · esecuzione: ${s.execution.status}`, ...(p.todos ?? []).map((t) => {
        const ts = K.todoState(s, t.id);
        return `${t.id} ${ts.status}${ts.attempts ? ` (${ts.attempts} tent.)` : ""}${ts.failure ? ` ← ${ts.failure.kind}${ts.failure.command ? `: ${ts.failure.command}` : ""}` : ""}${ts.blocked ? ` ← bloccato: ${K.clip(ts.blocked.reason, 120)}` : ""}`;
      })].join("\n");
    };
    const completeText = async (id, note, url) => {
      const { follows } = K.loadPlan(root, id), touches = await K.laterTouches(root, follows);
      return K.playbook("completa", { id, follows, text: note, url, touches: touches.slice(0, 8).map((t) => `- ${t.repo}@${t.sha} ${t.subject}: ${t.files.join(", ")}`).join("\n") || "- nessun commit trovato" });
    };
    const closeText = (id) => `✓ ${K.writeClosing(root, id).files.map((f) => path.relative(root, f)).join(", ")}\nSu Azure li mette l'utente.`;

    // ---------- guard: applies to plan-kit's agents only, never loosens anything
    await ctx.permission?.hook?.("evaluate", (e) => {
      if (!tracked.has(e.sessionID) && !String(e.agent ?? "").startsWith("plan-")) return;
      const why = K.forbidden(e);
      if (why) { e.effect = "deny"; e.message = why; }
    });

    // ---------- tool activity → live log in the HTML (no extra tokens)
    await ctx.tool.hook("execute.before", (e) => {
      // A query to a database is read before it leaves. Throwing refuses that call alone.
      const why = tracked.has(e.sessionID) || String(e.agent ?? "").startsWith("plan-") ? K.sqlCallProblem(e, { maxGB: opts.logs.maxGB }) : null; if (why) throw new Error(why);
      try { const t = tracked.get(e.sessionID); if (t) { t.last = null; t.busy = (t.busy ?? 0) + 1; } t?.unit?.saw({ ...e, status: "running" }); (t?.feed ?? hub.asks.get(e.sessionID)?.feed)?.tool(e, "running"); } catch { /* the page must never stop the work */ }
    });
    await ctx.tool.hook("execute.after", (e) => {
      const t = tracked.get(e.sessionID); if (!t) heard(e.sessionID); else t.busy = Math.max(0, (t.busy ?? 0) - 1);
      try { t?.unit?.saw(e); (t?.feed ?? hub.asks.get(e.sessionID)?.feed)?.tool(e, e.status === "error" ? "error" : "ok"); } catch { /* idem */ }
      if (t) try { const f = e.input?.filePath ?? e.input?.path, seen = (t.seen ??= new Set()), again = e.tool === "read" && !!f && seen.has(f); if (e.tool === "read" && f) seen.add(f); K.noteTool(root, { kind: t.kind ?? "altro", tool: K.toolName(e.tool), back: K.sizeOf(e), sent: JSON.stringify(e.input ?? "").length, again }); } catch { /* only numbers */ }
      t?.live?.step(e);
      if (t?.onLog && !String(e.tool).startsWith("plan_")) t.onLog(describeCall(e));
    });

    // A report from a session nobody is following: opencode was restarted, or the user finished the step by hand.
    async function late(input, context) {
      const was = K.recallSession(root, context?.sessionID), again = "To resume the work the user writes /plan <id> riprendi, or presses «Riprendi» in the page.";
      if (was && was.kind !== "worker") {
        if (was.runId && K.loadRun(root, was.planId, was.runId)) K.finishRun(root, was.planId, was.runId, { status: { fail: "fail", blocked: "blocked", answer: "answer" }[input.status] ?? "ok", summary: input.summary, findings: (input.findings ?? []).slice(0, 20), report: input, sessionID: context.sessionID });
        return "Report salvato. Hai finito: non aggiungere altro.";
      }
      const id = was?.planId ?? K.planOfReport(root, input);
      if (!id) return `Not recorded: I cannot tell which plan this is about. Call plan_report again with plan and todo. ${again}`;
      if (!input.todo) return `Not recorded: say which todo of plan ${id} you finished (todo: "T2").`;
      if (!["done", "blocked"].includes(input.status)) return `Not recorded: for a todo the status is "done" or "blocked".`;
      const { text: said, done } = await K.lateReport({ root, id, input, maxAttempts: opts.maxAttempts, mode: opts.checkpoint });
      K.writeStatic(root, id);
      if (!done) return said;
      const rest = K.loadPlan(root, id).todos.some((x) => !["done", "skipped"].includes(K.todoState(K.loadState(root, id), x.id).status));
      await ensureServer();
      agentApi.run({ id }).catch(oops);
      return `✓ ${input.todo} recorded and committed. ${rest ? "The other todos go on by themselves, with their own agents." : "The final checks are running."} Stop now.`;
    }

    // ---------- every agent sees only the plan_* tools it needs. Definitions travel with every request: 34 of them cost more than most
    // prompts, also in the chats that have nothing to do with a plan. Without this hook opencode lists them all in its own catalog.
    const NEEDS = { "plan-worker": ["plan_report", "plan_file"], "plan-checker": ["plan_get", "plan_report", "plan_file"], "plan-fixer": ["plan_get", "plan_propose", "plan_report", "plan_file"], "plan-guide": ["plan_get", "plan_propose", "plan_look", "plan_blast", "plan_file"], "plan-sketch": ["plan_show"], "plan-reviewer": ["plan_pr", "plan_review"] };
    const RARE = ["plan_calibrate", "plan_history", "plan_team_write", "plan_template_save", "plan_template_ideas", "plan_legacy_save", "plan_drift", "plan_metrics", "plan_validate", "plan_show", "plan_pr", "plan_review"]; // for calibra, impara, legacy, drift and the pull requests only
    let lean = false;
    if (opts.tools) try {
      await ctx.session.hook?.("context", (e) => {
        const agent = String(e.agent ?? ""), used = hub.used?.get(e.sessionID), keep = NEEDS[agent] ?? (used === "all" ? null : agent === "plan-architect" || used ? "base" : ["plan_go", "plan_look", "plan_blast"]); if (!keep) return;
        for (const n of Object.keys(e.tools ?? {})) if (n.startsWith("plan_") && (keep === "base" ? RARE.includes(n) : !keep.includes(n))) delete e.tools[n];
      });
      lean = !!ctx.session.hook;
    } catch { /* an older opencode: the tools stay in its catalog */ }

    // ---------- tools
    await ctx.tool.transform((editor) => {
      const add = (name, description, properties, required, execute) => editor.add({
        name, description, ...(lean ? { options: { codemode: false } } : {}),
        input: { type: "object", properties, required, additionalProperties: false },
        execute: async (input, context) => {
          lastContext = context ?? lastContext; if (context?.sessionID && !hub.used?.has(context.sessionID)) (hub.used ??= new Map()).set(context.sessionID, "base");
          try { return text(await execute(input ?? {}, context)); }
          catch (err) { K.noteProblem(root, err, name); return text(`✗ ${err.message}`); }
          finally { await follow(name, input ?? {}, context); }
        },
      });
      const planProp = { plan: { type: "string", description: "Plan id, e.g. the work item number" } };

      add("plan_go", "Entry point of /plan: give it the user's text as it is; it opens, runs or answers by itself, or returns the instructions to follow.",
        { text: { type: "string" } }, ["text"],
        async ({ text: t }, context) => {
          const r = K.routePlan(root, t), s = await ensureServer(), url = s.url(r.id);
          if (context?.sessionID && !tracked.has(context.sessionID)) hub.meter.begin(context.sessionID, r.kind === "new" ? null : r.id ?? null, await usageOf(context.sessionID));
          if (["new", "ask"].includes(r.kind) && context?.sessionID && !tracked.has(context.sessionID)) asked(context.sessionID, t);
          if (["new", "ask"].includes(r.kind)) keepFresh(await adoClient(context));
          if (["calibra", "impara", "legacy", "drift"].includes(r.kind)) (hub.used ??= new Map()).set(context?.sessionID, "all");
          const done = (x) => `${x}\n\nRiporta questo all'utente così com'è e fermati.`;
          switch (r.kind) {
            case "archive": return done(`Tutti i piani: ${url}`);
            case "prs": return done(`Le PR aperte: ${s.page("prs")}`);
            case "report": return done(`Il referto, solo numeri: ${s.page("referto")}`);
            case "pr": { // asked by name: the agent starts by itself
              const azure = () => K.azureOrCli(root, () => adoClient(context)), key = await K.findPrKey(root, r.pr, await azure()); await K.readPr(root, key, { client: azure, blast: opts.blast !== false, force: true });
              const v = K.prView(root, key).review; if (v.error) return done(v.error); if (v.read?.status !== "done" && v.read?.status !== "running") agentApi.pr.read({ key }).catch((e) => K.bus.emit("toast", { level: "error", text: `✗ ${e.message}` }));
              return done(`PR ${v.id}, «${v.pr.title}»: ${v.files.length} file. ${v.read?.status === "done" ? "L'ho già letta" : "La sto leggendo"}: ${s.page(key)}`);
            }
            case "open": {
              K.writeStatic(root, r.id);
              const p = K.loadPlan(root, r.id), what = { look: "la risposta è nella pagina", decide: "aspetta le tue risposte e il tuo ok", follow: "in lavorazione", close: "finito, da controllare", done: "chiuso: scheda del piano" }[K.momentOf(p, K.loadState(root, r.id), K.loadOutcome(root, r.id))];
              if (p.follows && !p.todos?.length) return completeText(r.id, "allinea il piano al codice di oggi", url);
              return done(`${p.title}: ${what}\n${url}`);
            }
            case "status": return done(`${statusText(r.id)}\n${url}`);
            case "run": return done(await startRun(r));
            case "close": return done(closeText(r.id));
            case "fix": return K.playbook("correggi", { id: r.id, 1: r.args[0], 2: r.args[1] || "nessuna", url });
            case "revise": if (K.loadPlan(root, r.id).follows && !K.loadPlan(root, r.id).todos?.length) return completeText(r.id, r.text, url);
              if (K.isLook(K.loadPlan(root, r.id))) return K.playbook("risolvi", { ...r, url });
              return K.playbook("modifica", { ...r, url });
            case "ask": return K.playbook(r.about, { text: r.text });
            case "new": return `${K.loadStack(root).calibrated ? "" : "I repo non sono ancora calibrati: a fine lavoro ricorda all'utente di lanciare una volta /plan calibra.\n\n"}${K.playbook("nuovo", { text: r.text })}`;
            case "rules": if (!r.text) return done("Dimmi su cosa, con il nome che usa il codice o con le vostre parole. Per esempio: /plan regole Customer"); {
              const { id, n, total, late } = await K.rulesPage(root, r.text); K.writeStatic(root, id); return done(late ? `Sto leggendo le regole nel codice, la prima volta ci vuole un po': compaiono qui da sole. ${s.url(id)}` : n ? `${n === 1 ? "Una regola" : `${n} regole`} su «${r.text}», con il punto del codice dove sono scritte: ${s.url(id)}` : `In ${total} file non trovo regole con queste parole. Prova con il nome della classe o della tabella, per esempio: /plan regole Customer`);
            }
            default: {
              if (r.kind === "legacy" && !r.args[0]) return done("Dimmi l'entità, per esempio: /plan legacy Customer");
              const again = r.kind === "calibra" && /^(da capo|tutto|di nuovo tutto|rifai)\b/i.test(r.text ?? ""), was = r.kind === "calibra" && !again ? K.calibrationState(root) : null;
              if (was?.done && !was.added.length && !r.text) return done(await K.refreshCalibration(root, { client: await adoClient(context) }));
              if (r.kind === "calibra") return `${K.playbook("calibra")}${again ? "" : K.calibrationNotes(root)}${r.text && !again ? `\n\nNote dell'utente: ${r.text}` : ""}`;
              return `${K.playbook(r.kind, { 1: r.args?.[0] ?? "" })}${r.text && r.kind === "calibra" ? `\n\nNote dell'utente: ${r.text}` : ""}`;
            }
          }
        });

      // ---------- the reviewer's two tools: the version of the PR, which is not the one on disk, and its notes
      const prOf = (context) => { const t = tracked.get(context?.sessionID) ?? K.recallSession(root, context?.sessionID); if (!K.isPrKey(t?.target)) throw new Error("only for the review of a pull request"); return t.target; };
      add("plan_pr", "Read the version of the code in the pull request you are reviewing (the folder on disk is on another branch). diff: files not shown in the prompt. file: lines from..to of a file. search: an exact text in the whole repo.",
        { what: { type: "string", enum: ["diff", "file", "search"] }, files: { type: "array", items: { type: "string" } }, file: { type: "string" }, from: { type: "number" }, to: { type: "number" }, text: { type: "string" } }, ["what"],
        (input, context) => K.prLook(root, prOf(context), input));
      const PLACE = { file: { type: "string" }, line: { type: "number", description: "line in the new version, inside the diff" } };
      add("plan_review", "Send the review: once, with everything. It is saved on the user's page, nothing goes to Azure.",
        {
          summary: { type: "string", description: "What the pull request does and whether it holds, 1-3 plain sentences" },
          why: { type: "string", description: "Why it exists, one plain sentence, only if somebody wrote it. Leave it out otherwise" },
          draw: { type: "string", description: "The change in a few lines of plain text, at most 12 lines of 84 characters" },
          criteria: { type: "array", items: { type: "object", properties: { text: { type: "string" }, status: { type: "string", enum: ["ok", "missing", "unclear"] }, note: { type: "string" }, ...PLACE }, required: ["text", "status"] } },
          notes: { type: "array", items: { type: "object", properties: { kind: { type: "string", enum: ["fix", "ask", "idea"] }, title: { type: "string" }, text: { type: "string" }, comment: { type: "string" }, ...PLACE }, required: ["kind", "title", "text", "comment"] } },
          fixed: { type: "array", items: { type: "string" } },
          holds: { type: "object", description: "The one fact the change is safe because of. file and line: the line that shows it, anywhere in the pull request's version; leave them out if you could not find one", properties: { fact: { type: "string" }, file: { type: "string" }, line: { type: "number" }, note: { type: "string", description: "When there is no line: how to check it" } }, required: ["fact"] },
          about: { type: "array", description: "What changes in each file that matters, for a map: 3 to 8 plain words each, no names of functions", items: { type: "object", properties: { file: { type: "string" }, text: { type: "string" } }, required: ["file", "text"] } },
          cleared: { type: "array", description: "Risks you checked and that are fine, a few words each, at most 5", items: { type: "string" } },
          rule: { type: "object", description: "Only when the user asks for a rule", properties: { title: { type: "string" }, config: { type: "string" }, good: { type: "string" }, impossible: { type: "string" } }, required: ["title"] },
        }, ["summary", "notes"],
        (input, context) => K.saveReview(root, prOf(context), input));

      add("plan_get", "Read part of a plan. Prefer small sections: summary first, then only the ids you need.",
        { ...planProp, section: { type: "string", enum: SECTIONS }, ids: { type: "array", items: { type: "string" } } }, ["plan"],
        ({ plan, section, ids }) => {
          if (section === "state") {
            const p = K.loadPlan(root, plan), s = K.loadState(root, plan);
            return (p.todos ?? []).map((t) => { const ts = K.todoState(s, t.id); return `${t.id} ${ts.status}${ts.failure ? ` (${ts.failure.kind})` : ""}`; }).join("\n");
          }
          return K.slicePlan(K.loadPlan(root, plan), { section, ids });
        });

      add("plan_write", "Create a new plan (version 1). The full plan JSON as described in the plan-architect instructions. Returns validation errors to fix, if any.",
        { plan: { type: "object", description: "The whole plan object" } }, ["plan"],
        async ({ plan }, context) => {
          plan.version = 1;
          delete plan.approval; // only the user approves
          plan.status ??= "draft";
          for (const d of plan.decisions ?? []) d.status ??= "proposed";
          for (const q of plan.questions ?? []) for (const k of ["answer", "at", "undo"]) delete q[k]; // only the user answers
          for (const r of plan.rules ?? []) r.status ??= "proposed";
          const v = K.validatePlan(plan);
          if (!v.ok) return `Non salvato. Correggi:\n${K.formatErrors(v)}`;
          let existing = null;
          try { existing = K.loadPlan(root, plan.id); } catch {}
          if (existing && (existing.history?.length || existing.version > 1)) return `Il piano ${plan.id} esiste già con modifiche: usa plan_patch.`;
          plan.history = [{ version: 1, at: K.now(), by: "plan-architect", reason: "prima stesura", ops: [] }];
          K.savePlan(root, plan); born(plan.id, context);
          const sql = K.writeData(root, plan.id).length;
          // Now the files are known: the rules they hold and what similar changes touched, before anybody approves
          const near = plan.todos?.length ? await K.aroundPlan(root, plan.id, { wait: 12_000 }) : null, teach = K.teachText(near?.sim?.teach);
          K.writeStatic(root, plan.id);
          return `✓ piano ${plan.id} v1 salvato${sql ? ` · ${sql} script in .plans/${plan.id}/dati: li lancia l'utente, dalla pagina` : ""}${v.warnings.length ? `\n${K.formatErrors(v)}` : ""}${near?.domain?.rules?.length ? `\n${K.formatRules(near.domain, { max: 10 })}` : ""}${teach.length ? `\nDai casi simili (aggiungi quello che serve con plan_patch, o lascialo):\n- ${teach.join("\n- ")}` : ""}`;
        });

      add("plan_patch", "Change a plan with small operations; creates a new version. ops: {op:set|merge, path:'todos/T2/allowedFiles', value} | {op:add, collection, item} | {op:remove, collection, id}.",
        { ...planProp, ops: { type: "array", items: { type: "object" } }, reason: { type: "string" } }, ["plan", "ops", "reason"],
        ({ plan, ops, reason }, context) => {
          const r = K.patchPlan(root, plan, ops, { by: context?.agent ?? "agent", reason });
          K.writeStatic(root, plan);
          return `✓ v${r.plan.version}${r.effects.stale.length ? ` · da rifare: ${r.effects.stale.join(", ")}` : ""}`;
        });

      add("plan_propose", "Propose a plan change for the user to approve (does not apply it). Same ops as plan_patch.",
        { ...planProp, title: { type: "string" }, rationale: { type: "string" }, ops: { type: "array", items: { type: "object" } }, target: { type: "string" } },
        ["plan", "title", "rationale", "ops"],
        ({ plan, title, rationale, ops, target }, context) => {
          const next = K.applyOps(K.loadPlan(root, plan), ops);
          const v = K.validatePlan(next);
          if (!v.ok) return `Proposta non valida, correggi:\n${K.formatErrors(v)}`;
          const t = tracked.get(context?.sessionID), inNote = t?.kind === "comment" && t.planId === String(plan);
          const p = K.saveProposal(root, plan, { title, rationale, ops, source: context?.agent ?? "agent", ...(inNote ? { comment: t.comment } : { target }) });
          if (inNote) { // a new version of the change takes the place of the earlier ones in the same thread
            for (const x of K.loadState(root, plan).proposals) if (x.status === "open" && x.id !== p.id && K.loadProposal(root, plan, x.id)?.comment === t.comment) K.closeProposal(root, plan, x.id, "replaced");
            t.proposals.splice(0, Infinity, p.id);
          }
          return `✓ proposta ${p.id} in attesa dell'utente`;
        });

      add("plan_report", "Report the outcome. Workers: after EACH todo, { todo, status: done|blocked } — the answer is the next todo or the error to fix. Checkers: ok|fail + findings. ",
        {
          plan: { type: "string", description: "Workers: the plan id" },
          todo: { type: "string", description: "Workers: the todo you just finished, e.g. T2" },
          status: { type: "string", enum: ["done", "blocked", "ok", "fail", "answer"] },
          summary: { type: "string", description: "At most 5 lines (answers: up to 15)" },
          findings: { type: "array", items: { type: "object", properties: { text: { type: "string" }, file: { type: "string" }, severity: { type: "string" } } } },
          edits: { type: "array", description: "Workers: all the changes of the todo, written before the checks run. { file, old, new } replaces a text found once (all: true for every place) · { file, after | before, add } puts lines next to a line found once · { file, text } a new file · { file, imports: [\"a.b.C\"] } for Java · { file, remove: true }", items: { type: "object", properties: { file: { type: "string" }, old: { type: "string" }, new: { type: "string" }, all: { type: "boolean" }, after: { type: "string" }, before: { type: "string" }, add: { type: "string" }, text: { type: "string" }, imports: { type: "array", items: { type: "string" } }, remove: { type: "boolean" } }, required: ["file"] } },
          take: { type: "string", description: "Workers: the ready lines to write, when the todo gives them: \"all\" or \"1-6,9\"" },
          premise: { type: "object", description: "Workers, only when asked after two tries stopped by the same reason: what both took for granted, and what you found when you checked it", properties: { assumed: { type: "string" }, found: { type: "string" } } },
          contractChange: { type: "object", properties: { contract: { type: "string" }, body: { type: "string" }, reason: { type: "string" } } },
        }, ["status", "summary"],
        async (input, context) => {
          const t = tracked.get(context?.sessionID);
          if (!t || t.unit?.closed) return await late(input, context);
          t.report = input;
          if (t.kind === "worker" && t.unit) { t.unit.meter(context.sessionID, await usageOf(context.sessionID)); await count(context.sessionID); }
          if (t.kind === "worker" && t.unit) return await t.unit.report(input); // runs the gate, answers with the next step
          if (t.runId && t.kind !== "worker") {
            K.finishRun(root, t.planId, t.runId, {
              status: { ok: "ok", fail: "fail", answer: "answer", done: "ok", blocked: "blocked" }[input.status] ?? input.status,
              summary: input.summary, findings: (input.findings ?? []).slice(0, 20), report: input, sessionID: context.sessionID,
            });
          }
          return "Report salvato. Hai finito: non aggiungere altro.";
        });

      add("plan_file", "Read files cheaply: an outline (declarations with line numbers) or, with show, only the parts you ask for: names of methods, fields or functions, \"imports\", lines \"120-160\", a JSON key, or any word (the lines around it). Several files in one call. Small files come whole.",
        { files: { type: "array", items: { type: "object", properties: { path: { type: "string" }, show: { type: "array", items: { type: "string" } } }, required: ["path"] } }, like: { type: "string", description: "Only when a todo offers it: the field to copy the new one from" } }, [],
        async ({ files = [], like }, context) => {
          const u = tracked.get(context?.sessionID)?.unit, dir = u?.dir ?? (path.resolve(context?.directory ?? ctx.location.directory).startsWith(path.resolve(root)) ? path.resolve(context?.directory ?? ctx.location.directory) : root);
          if (like) return u ? await u.readyLines(String(like)) : "Only for the todos of a plan.";
          return files.length ? K.showFiles(dir, files) : "Say which files: files: [{ path, show }]";
        });

      add("plan_templates", "List the plan templates (recurring change types) and their parameters. Use one whenever the request fits: it is much cheaper than writing a plan.",
        {}, [],
        () => K.listTemplates(root).map((t) => `${t.id} — ${t.title}${t.source === "team" ? " (team)" : ""}\n  quando: ${t.description}\n  parametri: ${(t.params ?? []).map((p) => `${p.id}${p.required ? "*" : ""}${p.options ? ` [${p.options.join(" | ")}]` : ""}${p.default !== undefined && p.default !== "" ? ` = ${p.default}` : ""}`).join(", ")}`).join("\n\n"));

      add("plan_from_template", "Create a plan from a template with the parameters you extracted from the request. If parameters are missing it lists them: ask the user, then call again. Saves version 1 and returns what is still open.",
        { template: { type: "string" }, id: { type: "string", description: "Plan id, e.g. the work item number" }, params: { type: "object" }, title: { type: "string" } },
        ["template", "id", "params"],
        async ({ template, id, params, title }, context) => {
          const r = K.instantiate(root, template, { id, params, title });
          if (r.missing) return `Mancano dei parametri. Chiedili all'utente (una domanda sola, con le opzioni; dove c'è lo storico, proponi la scelta più frequente):\n${r.missing.map((m) => `- ${m.id}: ${m.label}${m.options ? ` [${m.options.join(" | ")}]` : ""}${m.example ? ` (es. ${m.example})` : ""}${m.history ? ` · nei piani passati: ${m.history}` : ""}${m.problem ? ` — ${m.problem}` : ""}`).join("\n")}`;
          let existing = null;
          try { existing = K.loadPlan(root, r.plan.id); } catch {}
          if (existing && (existing.version > 1 || existing.history?.length > 1)) return `Il piano ${r.plan.id} esiste già con modifiche: usa plan_patch.`;
          const v = K.validatePlan(r.plan);
          if (!v.ok) return `Template non valido con questi parametri:\n${K.formatErrors(v)}`;
          K.savePlan(root, r.plan); born(r.plan.id, context);
          K.writeStatic(root, r.plan.id);
          const open = r.plan.decisions.filter((d) => d.status === "proposed").map((d) => `${d.id}: ${d.title}`);
          const gaps = [...r.plan.contracts, ...r.plan.todos].filter((x) => JSON.stringify(x).includes("⟨")).map((x) => x.id);
          const near = await K.aroundPlan(root, r.plan.id, { client: await adoClient(context) });
          const fromHistory = r.plan.assumptions.filter((a) => a.source === "history").map((a) => `${a.id}: ${a.text}`);
          return [
            `✓ piano ${r.plan.id} v1 dal template ${template}: ${r.plan.todos.map((t) => t.id).join(", ")}`,
            open.length ? `Decisioni per l'utente:\n- ${open.join("\n- ")}` : "Nessuna decisione aperta: le scelte standard sono già approvate dal template.",
            gaps.length ? `Da completare con plan_patch: ${gaps.join(", ")} (testi tra ⟨ ⟩)` : "",
            r.warnings.length ? `Avvisi:\n- ${r.warnings.join("\n- ")}` : "",
            fromHistory.length ? `Dallo storico (verifiche aggiunte al piano):\n- ${fromHistory.join("\n- ")}` : "",
            K.formatAround(near),
            r.next ? `Prima di tutto: ${r.next}` : "",
            "Ora: cerca solo ciò che il template non sa (file esatti della schermata, casi particolari) e aggiungilo con plan_patch.",
          ].filter(Boolean).join("\n");
        });

      add("plan_calibrate", "Bootstrap: scan the workspace repos (build, tests, Liquibase, forms, design system, versions, conventions, docs, git, Azure) and suggest example commits per template. With examples, also previews the files those examples touch that the template does not (extras). save=true writes .plans/stack.json with the examples, extras and overrides you pass.",
        {
          save: { type: "boolean" },
          examples: { type: "object", description: "{ template: { repo: sha } }" },
          extras: { type: "object", description: "{ template: { repo: [paths or globs] } } confirmed by the user" },
          overrides: { type: "object", description: "{ repo: { be|fe: {...} } } hand corrections" },
          repos: { type: "object", description: "Optional { name: relative path } if auto-detection misses some" },
        },
        [],
        async ({ save, examples, extras, overrides, repos }) => {
          const { stack, candidates, scanned } = await K.scanWorkspace(root, repos ?? K.findRepos(root));
          if (examples) stack.examples = K.mergeStack(stack.examples ?? {}, examples);
          if (extras) stack.templateExtras = K.mergeStack(stack.templateExtras ?? {}, Object.fromEntries(Object.entries(extras).map(([t, byRepo]) => [t, Object.fromEntries(Object.entries(byRepo).map(([r, f]) => [r, { allowedFiles: [].concat(f) }]))])));
          for (const [repo, ov] of Object.entries(overrides ?? {})) if (stack.repos[repo]) stack.repos[repo].overrides = K.mergeStack(stack.repos[repo].overrides ?? {}, ov);
          if (save) K.saveStack(root, stack);
          const L = [save ? "✓ .plans/stack.json salvato" : "Anteprima (save=true per salvare)"];
          for (const name of scanned) {
            const r = stack.repos[name], c = r.conventions ?? {}, g = r.git ?? {};
            L.push(`\n## ${name} (${r.role}) · ${Object.entries(r.versions ?? {}).map(([k, v]) => `${k} ${v}`).join(", ")}`);
            if (r.be) {
              L.push(`build: ${r.be.compile} · test: ${r.be.unitTest}${r.be.checkstyle ? " · checkstyle" : ""}`);
              L.push(`liquibase: ${r.be.liquibase ? `${r.be.liquibase.master} (${r.be.liquibase.format}${c.be?.liquibase?.namePattern ? `, nomi ${c.be.liquibase.namePattern}` : ""}${c.be?.liquibase?.authors?.length ? `, autore ${c.be.liquibase.authors[0]}` : ""})` : "non trovato"} · validazione: ${r.be.validation ?? "?"} · DTO *${r.be.dtoSuffix}${r.be.mapstruct ? " · MapStruct" : ""}${r.be.lombok ? " · Lombok" : ""}`);
              if (c.be) L.push(`package ${c.be.basePackage ?? "?"} (${c.be.layout ?? "?"}) · ${c.be.entities.length} entità: ${c.be.entities.slice(0, 12).join(", ")} · ${c.be.endpointCount} endpoint · ruoli: ${c.be.roles.slice(0, 8).join(", ") || "-"}\nerrori: ${c.be.errorHandling.advice[0] ?? "nessun ControllerAdvice"} ${c.be.errorHandling.types.join(", ")} · messaggi: ${c.be.validationMessages.slice(0, 2).join(" | ") || "-"} · test: ${c.be.tests.libs.join(", ")}${c.be.openapi ? " · OpenAPI" : ""}${c.be.messaging.length ? ` · ${c.be.messaging.join(", ")}` : ""}`);
            }
            if (r.fe) {
              L.push(`${r.fe.packageManager} · tipi: ${r.fe.typecheck ?? "-"} · lint: ${r.fe.lint ?? "-"} · test: ${r.fe.unitTest ?? "-"} · e2e: ${r.fe.e2e ?? "-"}`);
              L.push(`form: ${r.fe.forms ?? "?"} + ${r.fe.schema ?? "?"} · i18n: ${r.fe.i18n?.files?.join(", ") || "?"}${c.fe?.i18n ? ` (chiavi ${c.fe.i18n.style}, es. ${c.fe.i18n.sample.slice(0, 3).join(", ")})` : ""} · feature: ${r.fe.featureRoot ?? "?"}`);
              if (c.fe) L.push(`design system: ${c.fe.designSystem ?? "?"} → ${c.fe.dsComponents.slice(0, 12).join(", ")}\nfeature: ${c.fe.features.slice(0, 12).join(", ")} · rotte: ${c.fe.routes.length} · API: ${c.fe.api.join(", ") || "-"} · stato: ${c.fe.state.join(", ") || "-"} · guard: ${c.fe.guards.join(", ") || "-"}`);
            }
            L.push(`git: ticket ${g.ticket ?? "?"} · conventional ${g.conventionalCommits ?? 0}% · branch ${g.branchPrefixes?.join(", ") || "-"}${g.azure ? ` · Azure ${g.azure.org}/${g.azure.project}` : ""}`);
            if (c.keyFiles?.length) L.push(`DA LEGGERE: ${c.keyFiles.map((f) => `${f.path} (${f.kb}KB)`).join(", ")}`);
            if (c.docs?.length) L.push(`altri documenti: ${c.docs.filter((d) => !c.keyFiles.some((k) => k.path === d.path)).slice(0, 15).map((d) => d.path).join(", ") || "-"}`);
          }
          const cand = Object.entries(candidates).filter(([, list]) => list.length).map(([tpl, list]) => `${tpl}: ${list.slice(0, 3).map((e) => `${e.ticket ? `[${e.ticket}] ` : ""}${Object.entries(e.commits).map(([r, sha]) => `${r}@${sha}`).join(" + ")} «${e.subjects.join(" / ")}»`).join(" · ")}`);
          if (cand.length) L.push(`\n## Commit di esempio candidati (verifica con plan_example)\n${cand.join("\n")}`);
          if (examples) {
            const extraLines = [];
            for (const [tpl, byRepo] of Object.entries(examples)) for (const [repo, sha] of Object.entries(byRepo)) {
              const r = stack.repos[repo];
              if (!r) continue;
              const role = r.role === "fullstack" ? "be" : r.role;
              const files = await K.exampleExtras(path.resolve(root, r.path), sha, K.roleGlobs(K.profileOf(stack, repo, role), role));
              if (files.length) extraLines.push(`${tpl} · ${repo}: ${files.join(", ")}`);
            }
            L.push(`\n## File toccati dagli esempi ma non coperti dal template (proponili come extras)\n${extraLines.join("\n") || "nessuno: il template copre già tutto"}`);
          }
          L.push(`\nEsempi registrati: ${JSON.stringify(stack.examples ?? {})}${stack.templateExtras ? ` · extras: ${JSON.stringify(stack.templateExtras)}` : ""}`);
          return L.join("\n");
        });

      add("plan_history", "Build or refresh the index of past changes used to find similar cases: commits of every repo (last 2 years) grouped by ticket and, through the Azure DevOps MCP server (or the Azure CLI), completed PRs, work item titles and PR review comments. Azure data goes to plan-kit directly, not through you. Only what is new since the last time is read, also after a new installation. Returns counts per kind of change, what such changes usually touch, and sample review comments.",
        { azure: { type: "boolean", description: "Default true" }, threads: { type: "number", description: "Max new PRs whose review comments are read (default 30)" } }, [],
        async ({ azure = true, threads = 30 }, context) => {
          const h = await K.buildHistory(root, { azure, threads, client: azure ? await adoClient(context) : null });
          const s = K.historySummary(h);
          const L = [K.newsText(h), `✓ .plans/history.json · ${s.cases} casi (${s.git} da git, ${s.plans} piani) · ${s.withWorkItem} con work item · ${s.withPr} con PR · ${s.reviews} commenti di review · Azure: ${s.azure}${s.via ? ` (${s.via})` : ""}`];
          if (s.errors.length) L.push(`Errori Azure: ${s.errors.slice(0, 3).join(" · ")}`);
          L.push(`Per tipo: ${Object.entries(s.byKind).map(([k, n]) => `${k} ${n}`).join(", ")}`);
          for (const kind of K.KINDS) {
            const st = K.kindStats(h, kind);
            if (st.cases < 2) continue;
            L.push(`${kind} (${st.cases}): ${st.categories.slice(0, 8).map((c) => `${c.name} ${c.count}`).join(", ")}${st.files.length ? ` · file frequenti: ${st.files.slice(0, 4).map((f) => `${f.path.split("/").pop()} ${f.count}`).join(", ")}` : ""}`);
          }
          if (s.reviewSamples.length) L.push(`Commenti di review (candidati per team.json):\n- ${s.reviewSamples.join("\n- ")}`);
          return L.join("\n");
        });

      add("plan_similar", "What is already there about a request, or about a plan: past changes like it (work item, PRs, files, review comments, what had to be fixed afterwards), the rules of the domain already in the code, and the files it is probably about. No AI. If you already know some files, pass them: the cases become much more precise. With plan, the result is saved next to the plan (page and workers read it).",
        { text: { type: "string" }, plan: { type: "string" }, files: { type: "array", items: { type: "string" }, description: "file names or paths you already know will change" }, kind: { type: "string", enum: K.KINDS }, limit: { type: "number" } }, [],
        async ({ text, plan, files = [], kind, limit = 3 }, context) => {
          if (!plan && !text) return "Passa text o plan.";
          const client = await adoClient(context), note = keepFresh(client);
          return K.formatAround(plan ? await K.aroundPlan(root, plan, { client, limit }) : await K.aroundText(root, text, { client, kind, files, limit }), { files: !plan && !files.length }) + note;
        });

      add("plan_rules", "Rules of the domain written in the code about an entity or a request, found without AI: refusals with their condition, limits, allowed changes of state, constraints of the database, validations, tests, and what Semgrep or ESLint already check. text: names the code uses (class, table, field) or words of the domain, in Italian too.",
        { text: { type: "string", description: "e.g. Customer, or: chiusura contratto" }, fields: { type: "array", items: { type: "string" } }, all: { type: "boolean", description: "every rule of the entity, not only the closest" } }, ["text"],
        async ({ text, fields = [], all = false }) => K.formatRules(await K.askReading(root, { text, entities: /^\S+$/.test(text) ? [text] : [], fields, all, want: ["rules"] }), { max: all ? 60 : 20 }));

      add("plan_team_write", "Save the team knowledge distilled from the repos: { common: [lines], be: [lines], fe: [lines], glossary: { term: meaning }, decisions: [{ id, title, source, repos }] }. Short lines that change the code an agent would write; limits are enforced.",
        { team: { type: "object" } }, ["team"],
        ({ team }) => {
          try { K.saveTeam(root, team); } catch (err) { return `Non salvato:\n${err.message}`; }
          return `✓ .plans/team.json · ${team.common?.length ?? 0} comuni, ${team.be?.length ?? 0} BE, ${team.fe?.length ?? 0} FE, ${Object.keys(team.glossary ?? {}).length} termini, ${team.decisions?.length ?? 0} decisioni`;
        });

      add("plan_team", "Read the team knowledge (conventions, glossary, decisions already taken). Use it before planning.", { role: { type: "string", enum: ["be", "fe", "all"] } }, [],
        ({ role }) => {
          const t = K.loadTeam(root);
          if (!t) return "Nessuna conoscenza del team: lancia /plan calibra.";
          const part = (k) => (t[k]?.length ? `## ${k}\n${t[k].map((l) => `- ${l}`).join("\n")}` : "");
          return [part("common"), role !== "fe" ? part("be") : "", role !== "be" ? part("fe") : "",
            Object.keys(t.glossary ?? {}).length ? `## glossario\n${Object.entries(t.glossary).map(([k, v]) => `${k} = ${v}`).join("; ")}` : "",
            t.decisions?.length ? `## decisioni del team\n${t.decisions.map((d) => `${d.id}: ${d.title}${d.source ? ` (${d.source})` : ""}`).join("\n")}` : ""].filter(Boolean).join("\n\n");
        });

      add("plan_example", "Show a commit as the agents would see it (subject, files, short diff), to judge whether it is a good example for a template.",
        { repo: { type: "string" }, sha: { type: "string" } }, ["repo", "sha"],
        async ({ repo, sha }) => {
          const stack = K.loadStack(root);
          const rel = stack.repos?.[repo]?.path ?? K.findRepos(root)[repo];
          if (rel === undefined) return `Repo ${repo} sconosciuto`;
          return (await K.exampleText(path.resolve(root, rel), sha, 3000)) ?? `Commit ${sha} non trovato in ${repo}`;
        });

      add("plan_workitem", "Read an Azure DevOps work item in compact form (title, state, description, acceptance criteria, children). Uses the Azure DevOps MCP server of opencode, else the Azure CLI. Prefer it to the raw MCP tools: same data, far fewer tokens.",
        { id: { type: "number" } }, ["id"],
        async ({ id }, context) => {
          const cfg = Object.values(K.azureConfigs(root))[0] ?? null;
          const client = (await adoClient(context)) ?? K.cliAzure(root);
          const r = await client.workItem(cfg, id);
          if (!r.ok) return `✗ ${client.kind === "mcp" ? "MCP Azure DevOps" : "az"}: ${r.error}`;
          const w = r.data;
          return {
            id: w.id, type: w.type, title: w.title, state: w.state, tags: w.tags, url: w.url,
            description: K.clip(w.descriptionFull, 2500), acceptance: K.clip(w.acceptance, 2000), children: w.children,
          };
        });

      add("plan_registry", "Active and superseded decisions of all plans, optionally for one repo. Read it before proposing decisions.",
        { repo: { type: "string" } }, [],
        ({ repo }) => K.decisionRegistry(root, { repo }).map((d) => `${d.plan}/${d.id} [${d.status}] ${d.title} (${d.repos.join(", ")})`).join("\n") || "nessuna decisione registrata");

      add("plan_open", "Open the interactive HTML of a plan: returns its local URL.", planProp, ["plan"],
        async ({ plan }, context) => {
          const s = await ensureServer(), sid = context?.sessionID;
          if (!hub.asks.get(sid)?.page) hub.asks.delete(sid); // written in opencode: the story of the request ends when the page opens
          K.writeStatic(root, plan); return `Apri: ${s.url(plan)}`;
        });

      add("plan_run", "Start executing an approved plan (one isolated worker per todo, automatic gate and merge). Returns at once; progress is in the HTML.",
        { ...planProp, only: { type: "array", items: { type: "string" } } }, ["plan"],
        ({ plan, only }) => startRun({ id: plan, only }));

      add("plan_status", "Compact status of a plan and of its execution.", planProp, ["plan"],
        ({ plan }) => statusText(plan));

      add("plan_validate", "Validate a plan.", planProp, ["plan"],
        ({ plan }) => { const v = K.validatePlan(K.loadPlan(root, plan)); return v.ok ? `✓ valido${v.warnings.length ? "\n" + K.formatErrors(v) : ""}` : K.formatErrors(v); });

      add("plan_check", "Run the deterministic evidence checks of a plan (cached on repo state).", { ...planProp, force: { type: "boolean" } }, ["plan"],
        async ({ plan, force }) => {
          const res = await K.checkEvidence(root, K.loadPlan(root, plan), { force });
          return Object.entries(res).map(([k, v]) => `${k} ${v.status}: ${K.clip(v.detail, 140)}`).join("\n") || "nessuna prova da controllare";
        });

      add("plan_contract", "Check that what the Java DTOs of the plan become in JSON passes the zod schemas that parse it, and that forms send what the backend takes (no AI). Each difference comes with its fix.", planProp, ["plan"],
        async ({ plan }) => K.formatContract(await K.runContractCheck(root, plan, { wait: 25_000 })));

      add("plan_count", "Run the search of the plan's data clean-ups (\"data\") on the team's database, through its MCP server: how many rows each rule finds. No AI, read only, values covered. via: which connection, only when it asks.", { ...planProp, via: { type: "string" } }, ["plan"],
        async ({ plan, via }, context) => {
          const list = K.loadPlan(root, plan).data ?? []; if (!list.length) return "This plan has no data to clean.";
          for (const b of list) {
            const r = await countData({ id: plan, bid: b.id, via, remember: true }, context);
            if (r.none) return `No MCP connection for ${r.none} in opencode: the user counts by hand from the page. Go on.`;
            if (r.choose) return `More than one connection for ${b.db}: ${r.choose.join(", ")}. Ask the user which one (a test database rather than production), then call again with via.`;
          }
          return K.formatCounts(root, plan);
        });

      add("plan_look", "Answers about code, database and logs worked out by code, not by reading files. what: trace (args {dto,field} | {entity,field} | {table,column} | {text:'label on the page'}: from the page to the column, and who writes it) · value (args {value:'id of the row'}: is it empty, its shape) · errors (args {stack} pasted, or {text,service,hours,front} from Dynatrace) · values (args {name:'JavaEnum',add:'NEW'} or {values:[…]}: every place that lists them) · roles (args {path}: who may call what) · slow (args {db,sql}: indexes and scans) · extract (counts the plan's lists). plan: saves the result in its page.",
        { ...planProp, what: { type: "string", enum: ["trace", "value", "errors", "values", "roles", "slow", "extract"] }, args: { type: "object" }, via: { type: "string" } }, ["what"],
        ({ plan, what, args, via }, context) => lookAt({ id: plan, what, args, via }, context));

      add("plan_format", "How to write a plan from scratch: topic plan (the JSON and the rules), data (clean-up of rows in a database). Only when no template fits.", { topic: { type: "string", enum: ["plan", "data"] } }, ["topic"],
        ({ topic }) => K.playbook(topic === "data" ? "formato-dati" : "formato"));

      add("plan_blast", "Who uses what a plan changes (no AI): from Java DTO and endpoint to the React calls, components and pages, and which of those places the plan leaves out. Give plan; or ask about one thing: dto (+field), endpoint (\"GET /customers/{id}\"), or repo+file+symbol. Works on big repos; if it takes long it goes on aside.",
        { plan: { type: "string" }, dto: { type: "string" }, field: { type: "string" }, endpoint: { type: "string" }, repo: { type: "string" }, file: { type: "string" }, symbol: { type: "string" } }, [],
        async ({ plan, dto, field, endpoint, repo, file, symbol }) => {
          if (opts.blast === false) return "Blast radius is off in .plans/config.json";
          const ask = dto || endpoint || file, wait = 25_000;
          if (!ask && !plan) return "Give plan, or dto, or endpoint, or repo and file.";
          const job = ask ? K.askBlast(root, { targets: [{ kind: dto ? "dto" : endpoint ? "endpoint" : file.endsWith(".java") ? "java" : "front", name: dto ?? endpoint ?? symbol ?? path.basename(file).replace(/\.\w+$/, ""), field, repo, file }] }, opts.blast) : await K.refreshBlast(root, plan, opts.blast);
          const res = job ? await K.waitBlast(job, wait) : K.loadBlast(root, plan);
          if (res) return K.formatBlast(res);
          const p = job?.progress; return `Still looking${p?.total ? ` (${p.done} of ${p.total} files read)` : ""}: it goes on by itself. Go on with your work and call plan_blast again later.`;
        });

      add("plan_close", "Write the PR descriptions and the work item comment of a finished plan. Sends nothing: only the user does, from the page.", planProp, ["plan"],
        ({ plan }) => closeText(plan));

      add("plan_show", "Save the small drawings of what each todo is about to do. items: [{ todo, say: one sentence, draw: plain text }].",
        { ...planProp, items: { type: "array", items: { type: "object", properties: { todo: { type: "string" }, say: { type: "string" }, draw: { type: "string" } }, required: ["todo", "say", "draw"] } } }, ["plan", "items"],
        ({ plan, items }) => { const r = K.saveSketches(root, plan, items); K.bus.emit("change", { id: plan, kind: "sketch" }); return r.errors.length ? `Saved: ${r.saved.join(", ") || "none"}. Fix and send again only these:\n${r.errors.join("\n")}` : "✓ salvati. Hai finito: non aggiungere altro."; });

      add("plan_metrics", "Time, failed attempts and tokens of a plan: per todo, and per kind of work (planning, steps, checks, comments).", planProp, ["plan"],
        ({ plan }) => {
          const m = K.metricsOf(K.loadPlan(root, plan), K.loadState(root, plan));
          const f = (r) => `${r.ms != null ? `${Math.round(r.ms / 1000)} s` : "-"} · ${r.fails} falliti · ${r.tokens != null ? `${r.tokens} token` : "token non disponibili"}`;
          return [...m.rows.map((r) => `${r.id} ${r.status}: ${f(r)}`), `passi: ${f(m.total)}`, K.formatUsage(K.usageView(root, K.loadPlan(root, plan), K.loadState(root, plan)))].join("\n");
        });

      add("plan_template_ideas", "Groups of past changes that no template covers, with what they touch and example commits. Needs plan_history.", {}, [],
        () => { const g = K.templateIdeas(root); return !g ? "Nessuno storico: chiama prima plan_history." : !g.length ? "Nessun gruppo di almeno 3 modifiche simili fuori dai template." : g; });

      add("plan_template_save", "Save a team template in .plans/templates after the user agreed. Checked before saving.", { template: { type: "object" } }, ["template"],
        ({ template }) => `✓ ${path.relative(root, K.saveTemplate(root, template))}`);

      add("plan_legacy_save", "Propose sentences for rules of old code that plan_rules could not read (their meaning is spread over many lines): [{ entity, text (Italian, one sentence), repo, file, line }]. The user confirms them in the plan page; only confirmed ones reach the workers.",
        { rules: { type: "array", items: { type: "object" } } }, ["rules"],
        ({ rules }) => { const r = K.proposeBusinessRules(root, rules); return `✓ ${r.added.length} proposte${r.refused.length ? `\nRifiutate:\n${r.refused.join("\n")}` : ""}`; });

      add("plan_drift", "List approved decisions touched by the changes between base and HEAD (no AI).", { base: { type: "string" } }, [],
        async ({ base }) => K.driftMarkdown(await K.driftReport(root, { base: base ?? "origin/main" })));
    });

    // A page left open on a plan in progress finds opencode again by itself.
    if (path.resolve(ctx.location.directory) === path.resolve(root) && K.pageExpected(root)) ensureServer().catch(() => {});

    return async () => {
      for (const ac of started) ac.abort();
      if (listening) { listening.abort(); if (hub.listening === listening) hub.listening = null; }
      if (ownServer) { const mine = ownServer; ownServer = hub.server = null; await mine.close(); }
    };
  },
};
