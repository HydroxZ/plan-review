// A request written in the page, from the words to the plan, and what the page gives at the end for the task and the PRs.
// No AI: a pretend agent behind the real plugin and its real server.
//   node opencode/plugins/plan-kit/test/page.test.mjs      (e2e.test.mjs runs it too)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as K from "../lib/index.mjs";
import plugin from "../index.js";

process.env.PLAN_KIT_HOME ??= fs.mkdtempSync(path.join(os.tmpdir(), "plan-kit-home-"));
const step = (name) => console.log(`· ${name}`), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what) => { for (let i = 0; i < 200; i++) { const v = await f(); if (v) return v; await sleep(15); } assert.fail(`mai successo: ${what}`); };
const git = (dir, ...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const root = fs.mkdtempSync(path.join(os.tmpdir(), "plan-kit-page-"));
for (const [r, f] of [["customer-service", "pom.xml"], ["web-portal", "package.json"]]) {
  const d = path.join(root, r); fs.mkdirSync(d); fs.writeFileSync(path.join(d, f), f === "pom.xml" ? "<project/>\n" : "{\"name\":\"web-portal\"}\n");
  git(d, "init", "-q", "-b", "main"); git(d, "config", "user.email", "a@b.c"); git(d, "config", "user.name", "t"); git(d, "add", "."); git(d, "commit", "-qm", "inizio");
}
const PLAN = (id) => ({
  id, workItem: id, title: "Email obbligatoria", why: "Le fatture partono per email.", repos: { "customer-service": "customer-service", "web-portal": "web-portal" },
  acceptance: [{ id: "AC1", text: "Senza email non si salva" }], constraints: [],
  decisions: [{ id: "D1", title: "Il controllo sta nel servizio", covers: ["AC1"], status: "proposed" }, { id: "D2", title: "Import salva anche senza email: cosa faccio?", covers: ["AC1"], status: "proposed" }],
  questions: [{ id: "Q1", decision: "D2", text: "Import salva anche senza email. Cosa faccio?", options: [{ label: "Vale la stessa regola", effect: "le righe senza email si scartano", recommended: true }, { label: "Resta com'è" }] }],
  contracts: [], tests: [], evidence: [], todos: [
    { id: "T1", repo: "customer-service", text: "Il servizio rifiuta", instructions: "x", refs: ["AC1", "D1"], allowedFiles: ["src/**"], doneWhen: [{ run: "git status", label: "compila" }] },
    { id: "T2", repo: "web-portal", text: "Il form chiede", instructions: "x", refs: ["AC1", "D2"], allowedFiles: ["src/**"], doneWhen: [{ run: "git status", label: "tipi" }] }],
});

// ---------------- the plugin with a pretend agent
const tools = {}, hooks = {}, sessions = new Map(), listeners = new Set(), brain = []; let n = 0;
const emit = (e) => { for (const l of listeners) l(e); };
const as = (sessionID, agent) => ({
  say: (text) => emit({ type: "session.text.ended", data: { sessionID, assistantMessageID: `m${++n}`, ordinal: 0, text } }),
  use: (tool, input) => { const id = `c${++n}`; hooks["execute.before"]({ id, sessionID, agent, tool, input }); hooks["execute.after"]({ id, sessionID, agent, tool, input, status: "completed" }); },
  call: async (name, input) => { const id = `c${++n}`; hooks["execute.before"]({ id, sessionID, agent, tool: name, input }); const r = await tools[name].execute(input, { sessionID, agent }); hooks["execute.after"]({ id, sessionID, agent, tool: name, input, status: "completed" }); return String(r.content?.[0]?.text ?? r.content ?? r); },
});
const cleanup = await plugin.setup({
  location: { directory: root }, options: { port: 7950 + Math.floor(Math.random() * 40), sketches: false },
  event: { subscribe: ({ types, signal }) => (async function* () { const q = []; let wake; const l = (e) => { if (types.includes(e.type)) { q.push(e); wake?.(); } }; listeners.add(l); signal.addEventListener("abort", () => wake?.()); try { while (!signal.aborted) { if (q.length) yield q.shift(); else await new Promise((r) => { wake = r; }); } } finally { listeners.delete(l); } })() },
  tool: { hook: async (name, cb) => { hooks[name] = cb; return { dispose: async () => {} }; }, transform: async (cb) => { cb({ add: (t) => { tools[t.name] = t; } }); return { dispose: async () => {} }; }, list: async () => [] },
  permission: { hook: async () => ({ dispose: async () => {} }) },
  session: {
    hook: async () => ({ dispose: async () => {} }), create: async (input) => { const id = `ses_${++n}`; sessions.set(id, { ...input, prompts: [], done: Promise.resolve() }); return { id }; },
    prompt: async ({ sessionID, text }) => { const s = sessions.get(sessionID); s.prompts.push(text); s.done = (async () => { await sleep(10); await brain.shift()?.(as(sessionID, s.agent), text); })(); return {}; },
    wait: async ({ sessionID }) => sessions.get(sessionID).done, get: async () => null, interrupt: async ({ sessionID }) => { sessions.get(sessionID).off = true; },
  },
});
const me = as("me", "build"), home = new URL((await me.call("plan_go", { text: "" })).match(/http\S+/)[0]), token = home.searchParams.get("t");
const req = async (method, p, body, key = token) => { const r = await fetch(new URL(p, home), { method, redirect: "manual", headers: { "content-type": "application/json", "x-plan-token": key }, body: body && JSON.stringify(body) }); const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* a page */ } return { status: r.status, body: j, text, to: r.headers.get("location") }; };

step("una richiesta scritta nella pagina diventa un piano, e la pagina la racconta");
{
  assert.equal((await req("POST", "/api/ask", { text: "x" }, "sbagliata")).status, 401); assert.equal((await req("POST", "/api/ask", { text: "  " })).status, 400);
  let go; const wait = new Promise((r) => { go = r; });
  brain.push(async (a, prompt) => {
    assert.match(prompt, /#4821 rendi obbligatoria l'email/); assert.match(await a.call("plan_go", { text: "#4821 rendi obbligatoria l'email" }), /./);
    a.say("Guardo il salvataggio."); a.use("read", { path: path.join(root, "customer-service", "pom.xml") }); await wait;
    assert.match(await a.call("plan_write", { plan: PLAN("4821") }), /✓ piano 4821/); a.use("grep", { pattern: "email" });
    assert.ok(K.loadState(root, "4821").planning, "mentre lo scrive la pagina lo sa");
  });
  const { status, body: { key } } = await req("POST", "/api/ask", { text: "#4821 rendi obbligatoria l'email" }); assert.equal(status, 202);
  const a = await until(async () => { const x = (await req("GET", `/api/ask/${key}`)).body; return x.list.some((e) => e.tool === "read") && x.list.some((e) => e.kind === "say") && x; }, "si vede cosa legge");
  assert.equal(a.status, "running"); assert.equal(a.plan, null); assert.match((await req("GET", `/ask/${key}?t=${token}`)).text, /Guardo il salvataggio/); assert.match((await req("GET", `/?t=${token}`)).text, /rendi obbligatoria/);
  go(); const done = await until(async () => { const x = (await req("GET", `/api/ask/${key}`)).body; return x.status === "done" && x; }, "il piano c'è"); assert.equal(done.plan, "4821");
  const r = await req("GET", `/ask/${key}?t=${token}`); assert.equal(r.status, 302); assert.match(r.to, /^\/plans\/4821\?t=/);
  const s = K.loadState(root, "4821"); assert.equal(s.request.text, "#4821 rendi obbligatoria l'email"); assert.equal(s.planning, undefined);
  const feed = (await req("GET", "/api/plans/4821/activity/piano")).body, { list } = feed; assert.ok(list.some((e) => e.tool === "read") && list.some((e) => e.tool === "grep") && list.some((e) => e.kind === "say"), "il racconto passa al piano");
  assert.deepEqual((await req("POST", "/api/ask", { text: "4821" })).body, { plan: "4821" }, "un piano che c'è già si apre e basta");
}

step("se manca qualcosa l'agente lo chiede, e la risposta riprende la stessa sessione");
{
  brain.push(async (a) => a.say("Quali clienti: solo quelli attivi?"));
  const { key } = (await req("POST", "/api/ask", { text: "mi serve un elenco dei clienti" })).body, before = sessions.size;
  const a = await until(async () => { const x = (await req("GET", `/api/ask/${key}`)).body; return x.status === "reply" && x; }, "ha chiesto"); assert.match(a.reply, /solo quelli attivi/);
  brain.push(async (x, text) => { assert.match(text, /sì, attivi/); x.say("Va bene."); });
  assert.equal((await req("POST", `/api/ask/${key}/say`, { text: "sì, attivi" })).status, 202);
  const b = await until(async () => { const x = (await req("GET", `/api/ask/${key}`)).body; return x.status === "reply" && x.list.length === 3 && x; }, "ha ripreso"); assert.deepEqual(b.list.map((e) => e.kind), ["say", "you", "say"]); assert.equal(sessions.size, before);
  brain.push(async () => { throw new Error("modello non raggiungibile"); }); await req("POST", `/api/ask/${key}/say`, { text: "e poi?" }); assert.match((await until(async () => { const x = (await req("GET", `/api/ask/${key}`)).body; return x.status === "failed" && x; }, "il guasto si vede")).error, /non raggiungibile/);
  let free; brain.push(() => new Promise((r) => { free = r; })); await req("POST", `/api/ask/${key}/say`, { text: "ancora" }); await until(() => free, "è partita"); await req("POST", `/api/ask/${key}/stop`); free(); await until(async () => (await req("GET", `/api/ask/${key}`)).body.status === "stopped", "si è fermata");
  assert.equal((await req("GET", "/api/ask/mai-vista")).status, 404); assert.equal((await req("GET", `/ask/mai-vista?t=${token}`)).to, `/?t=${token}`);
}

step("una richiesta scritta in opencode: la pagina ricorda la domanda, e il racconto finisce quando si apre");
{
  const u = as("utente", "plan-architect"); await u.call("plan_go", { text: "#4900 togli il fax" }); u.use("read", { path: path.join(root, "web-portal", "package.json") }); u.say("una frase solo per opencode");
  assert.match(await u.call("plan_write", { plan: { ...PLAN("4900"), title: "Via il fax" } }), /✓ piano 4900/); await u.call("plan_open", { plan: "4900" }); u.use("read", { path: path.join(root, "customer-service", "pom.xml") });
  const s = K.loadState(root, "4900"), list = K.loadFeed(root, "4900", "piano"); assert.equal(s.request.text, "#4900 togli il fax"); assert.equal(s.planning, undefined);
  assert.equal(list.filter((e) => e.tool === "read").length, 1, "dopo l'apertura la sessione dell'utente non si racconta più"); assert.ok(!list.some((e) => e.kind === "say"));
  K.updateState(root, "4900", (x) => { x.planning = { key: "vecchia", at: K.now() }; }); K.settlePlanning(root); assert.equal(K.loadState(root, "4900").planning, undefined, "dopo un riavvio nessuno sta scrivendo");
}

step("alla fine: comando, pagina della PR con i branch già scelti, testi e link del task, senza scrivere su Azure");
{
  K.answerQuestion(root, "4821", "Q1", 0); K.patchPlan(root, "4821", [{ op: "set", path: "decisions/D1/status", value: "approved" }, { op: "set", path: "decisions/D2/status", value: "approved" }], { by: "user", reason: "ok" });
  const dir = path.join(root, "customer-service"), azure = (repo) => ({ azure: { org: "acme", project: "Billing Area", repo } }), f = path.join(root, ".plans", "stack.json");
  fs.writeFileSync(f, JSON.stringify({ ...(fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {}), repos: { "customer-service": { role: "be", git: azure("customer-service") }, "web-portal": { role: "fe", git: azure("web-portal") } } }));
  for (const r of ["customer-service", "web-portal"]) git(path.join(root, r), "switch", "-qc", "feature/4821");
  K.updateState(root, "4821", (s) => { s.todos = { T1: { status: "done", proof: ["✓ compila"] }, T2: { status: "done" } }; s.execution = { status: "done", repos: { "customer-service": { branch: "feature/4821", base: "main" }, "web-portal": { branch: "feature/4821", base: "main" } } }; });
  const c = await K.publishPreview(root, "4821"), l = c.links["customer-service"];
  assert.equal(l.push, "git push -u origin feature/4821"); assert.equal(l.pushed, false); assert.equal(l.create, "https://dev.azure.com/acme/Billing%20Area/_git/customer-service/pullrequestcreate?sourceRef=feature%2F4821&targetRef=main"); assert.equal(c.ticketUrl, "https://dev.azure.com/acme/Billing%20Area/_workitems/edit/4821");
  git(dir, "update-ref", "refs/remotes/origin/feature/4821", "HEAD"); const again = await K.publishPreview(root, "4821"); assert.equal(again.links["customer-service"].pushed, true); assert.equal(again.links["web-portal"].pushed, false); assert.equal(again.hash, c.hash, "i link non cambiano i testi riletti");
  assert.match(c.prs["web-portal"].text, /cosa faccio\?\*\* Vale la stessa regola: le righe senza email si scartano/, "la scelta si legge con la sua risposta"); assert.match(c.workItem, /Backend: branch feature\/4821/); assert.doesNotMatch(c.workItem, /bozza|\bT1\b|\bD2\b/);
}

step("la prima pagina dice cosa fare, non solo che tocca a te");
{
  const todo = async (id) => (await K.archive(root)).find((x) => x.id === id).todo;
  assert.equal(await todo("4900"), "Rispondi"); K.answerQuestion(root, "4900", "Q1", 1); K.patchPlan(root, "4900", [{ op: "set", path: "decisions/D1/status", value: "approved" }], { by: "user", reason: "ok" }); assert.equal(await todo("4900"), "Approva");
  K.approvePlan(root, "4821", { by: "user" }); K.updateState(root, "4821", (s) => { s.todos = { T1: { status: "done" }, T2: { status: "done" } }; s.execution = { ...s.execution, status: "done" }; s.manual = {}; }); assert.equal(await todo("4821"), "Prova");
  K.setManual(root, "4821", "AC1", true); assert.equal(await todo("4821"), "Chiudi");
}

step("la pagina: un file solo, che non chiede niente fuori");
{
  const page = fs.readFileSync(new URL("../template/plan.html", import.meta.url), "utf8"), js = page.slice(page.lastIndexOf("<script>") + 8, page.lastIndexOf("</script>"));
  new vm.Script(js); assert.doesNotMatch(page, /(?:src|href)="https?:|url\(["']?https?:|@import/); assert.match(page, /default-src 'none'/);
  // two themes: outside the lists at the top nobody writes a colour of its own
  const css = page.slice(page.indexOf("*{box-sizing"), page.indexOf("</style>")).replace(/url\([^)]*\)/g, ""), names = (t) => [...t.matchAll(/(--[\w-]+):/g)].map((m) => m[1]).filter((x) => !/^--(mono|serif)$/.test(x)).sort(), [light, dark] = [...page.matchAll(/:root\{([^}]*)\}/g)].map((m) => names(m[1]));
  assert.deepEqual(css.match(/#[0-9a-f]{3,8}\b/gi) ?? [], []); assert.deepEqual(js.match(/["'`:]#[0-9a-f]{6}\b/gi) ?? [], []); assert.match(page, /prefers-color-scheme:dark/); assert.deepEqual(dark, light, "ogni colore ha la sua versione scura");
}

step("cosa cambia nella schermata si dice a parole, senza disegnarla");
{
  const p = { template: { id: "stato", params: { screen: "Scheda", label: "Stato", valueLabel: "Sospeso" } } }, i = K.screensOf(p)[0].items.find((x) => x.state === "changed"); assert.equal(i.label, "Stato"); assert.match(i.note, /anche «Sospeso»/); assert.doesNotMatch(fs.readFileSync(new URL("../template/plan.html", import.meta.url), "utf8"), /function sketch\(|class: "bt"/);
}
await cleanup?.();
console.log("✓ richieste dalla pagina, chiusura con task e PR");
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(0);
