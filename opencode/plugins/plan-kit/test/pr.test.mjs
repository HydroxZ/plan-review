// The open pull requests: the list, the code without touching the folder, what code finds, the agent's notes, what goes to Azure (nothing).
// No AI: a pretend agent and a pretend MCP server behind the real plugin and its real server, with real git.
//   node opencode/plugins/plan-kit/test/pr.test.mjs      (e2e.test.mjs runs it too)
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
const until = async (f, what) => { for (let i = 0; i < 400; i++) { const v = await f(); if (v) return v; await sleep(15); } assert.fail(`mai successo: ${what}`); };
const root = fs.mkdtempSync(path.join(os.tmpdir(), "plan-kit-pr-")), far = fs.mkdtempSync(path.join(os.tmpdir(), "plan-kit-far-"));
const git = (repo, ...a) => execFileSync("git", a, { cwd: path.join(root, repo), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const put = (repo, f, t) => { const p = path.join(root, repo, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); }, sub = (repo, f, a, b) => { const p = path.join(root, repo, f), t = fs.readFileSync(p, "utf8"); assert.ok(t.includes(a), a); fs.writeFileSync(p, t.replace(a, b)); };
const J = "src/main/java/it/acme/customer", LOG = "src/main/resources/db/changelog/010.xml";
const FILES = {
  "customer-service": { "pom.xml": "<project/>\n", [LOG]: "<databaseChangeLog>\n  <changeSet id=\"010\" author=\"m\">\n    <addColumn tableName=\"customer\"><column name=\"email\" type=\"varchar(120)\"/></addColumn>\n  </changeSet>\n</databaseChangeLog>\n",
    [`${J}/dto/CustomerDto.java`]: "package it.acme.customer.dto;\n\npublic class CustomerDto {\n    private Long id;\n    private String email;\n    private String note;\n}\n", [`${J}/service/CustomerService.java`]: "package it.acme.customer.service;\n\nimport it.acme.customer.dto.CustomerDto;\n\npublic class CustomerService {\n    public void save(CustomerDto dto) {\n        repository.save(dto.getEmail());\n    }\n}\n",
    [`${J}/web/CustomerController.java`]: "package it.acme.customer.web;\n\nimport it.acme.customer.dto.CustomerDto;\n\n@RestController\n@RequestMapping(\"/api/customers\")\npublic class CustomerController {\n    @GetMapping(\"/{id}\")\n    public CustomerDto get(@PathVariable Long id) { return null; }\n}\n" },
  "web-portal": { "package.json": "{\"name\":\"web-portal\"}\n", "src/api/customers.ts": "import axios from 'axios';\nexport interface CustomerDto { id: number; email: string }\nexport const getCustomer = (id: string) => axios.get<CustomerDto>(`/api/customers/${id}`).then((r) => r.data);\n", "src/features/CustomerCard.tsx": "import { getCustomer } from '../api/customers';\n\nexport function CustomerCard({ id }: { id: string }) {\n  const customer = useQuery(() => getCustomer(id));\n  return <p>{customer.email}</p>;\n}\n" },
};
for (const [r, files] of Object.entries(FILES)) {
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", path.join(far, r)]); fs.mkdirSync(path.join(root, r)); git(r, "init", "-q", "-b", "main"); git(r, "config", "user.email", "io@acme.it"); git(r, "config", "user.name", "Io");
  // The address is the one of Azure DevOps, git goes to a folder: plan-kit must read the first and use the second.
  git(r, "remote", "add", "origin", `https://acme@dev.azure.com/acme/Billing/_git/${r}`); git(r, "config", `url.${path.join(far, r)}.insteadOf`, `https://acme@dev.azure.com/acme/Billing/_git/${r}`);
  for (const [f, t] of Object.entries(files)) put(r, f, t); git(r, "add", "."); git(r, "commit", "-qm", "inizio"); git(r, "push", "-q", "origin", "main");
}
const push = (repo, branch, fn, more) => { git(repo, "switch", "-q", ...(more ? [branch] : ["-c", branch, "main"])); fn(); git(repo, "add", "-A"); git(repo, "commit", "-qm", "lavoro"); git(repo, "push", "-q", "origin", branch); const s = git(repo, "rev-parse", "HEAD"); git(repo, "switch", "-q", "main"); return s; };
const head = { 12: push("customer-service", "feature/77-sap", () => {
  sub("customer-service", LOG, "varchar(120)", "varchar(200)"); sub("customer-service", LOG, "</databaseChangeLog>", "  <changeSet id=\"011\" author=\"m\">\n    <addColumn tableName=\"customer\">\n      <column name=\"sap\" type=\"varchar(10)\"><constraints nullable=\"false\"/></column>\n    </addColumn>\n  </changeSet>\n</databaseChangeLog>");
  sub("customer-service", `${J}/dto/CustomerDto.java`, "private String email;", "private String mail;\n    private String sap;"); sub("customer-service", `${J}/service/CustomerService.java`, "repository.save(dto.getEmail());", "if (dto.getSap().length() != 10) {\n            throw new IllegalArgumentException(\"no\");\n        }\n        System.out.println(dto.getSap());\n        repository.save(dto.getMail());");
}), 13: push("web-portal", "feature/filtro", () => { put("web-portal", "src/Filtro.test.tsx", "it.only('uno', () => {});\n"); put("web-portal", "package-lock.json", "{}\n"); }) };
git("customer-service", "branch", "-D", "feature/77-sap");

// ---------------- a pretend Azure DevOps, with the answers in the shape of Microsoft's server
const person = (n) => ({ displayName: n, uniqueName: `${n.toLowerCase()}@acme.it` }), asked = [], off = { get: false };
const PRS = [{ pullRequestId: 12, repository: "customer-service", status: 1, createdBy: person("Marta"), creationDate: "2026-12-20T09:00:00Z", title: "Codice SAP", sourceRefName: "refs/heads/feature/77-sap", targetRefName: "refs/heads/main" }, { pullRequestId: 13, repository: "web-portal", status: 1, createdBy: person("Io"), creationDate: "2026-12-21T09:00:00Z", title: "Filtro", isDraft: true, sourceRefName: "refs/heads/feature/filtro", targetRefName: "refs/heads/main" }];
const tool = (id, fn) => ({ id, execute: async (i) => { asked.push([id, i]); return { content: [{ type: "text", text: JSON.stringify(await fn(i)) }] }; } });
const AZURE = [
  tool("ado_repo_pull_request", (i) => { if (i.action === "get") { const p = PRS.find((x) => x.pullRequestId === i.pullRequestId && x.repository === i.repositoryId); if (off.get || !p) throw new Error("TF401180 not found"); return { ...p, repository: { name: p.repository }, description: "Ciao @<4D0F> ecco", lastMergeSourceCommit: { commitId: head[p.pullRequestId] }, workItemRefs: p.pullRequestId === 12 ? [{ id: "77" }] : [], reviewers: [{ ...person("Io"), vote: 0 }] }; }
    assert.equal(i.status, "Active"); return PRS.filter((p) => (i.i_am_reviewer ? p.pullRequestId === 12 : i.created_by_me ? p.pullRequestId === 13 : p.repository === i.repositoryId)); }),
  tool("ado_repo_pull_request_thread", () => [{ id: 1, status: 1, comments: [{ author: person("Luca"), content: "Con gli zeri davanti?", commentType: 1 }, { author: person("Marta"), content: "Sì @<11AA>", commentType: 1 }], threadContext: { filePath: `/${J}/dto/CustomerDto.java`, rightFileEnd: { line: 6 } } }, { id: 2, status: 2, comments: [{ author: { displayName: "Microsoft.VisualStudio.Services.TFS" }, content: "Marta voted 10", commentType: 1 }] }]),
  tool("ado_wit_work_item", () => ({ id: 77, fields: { "System.Title": "Codice SAP", "System.State": "Active", "Microsoft.VSTS.Common.AcceptanceCriteria": "<ul><li>Si vede</li></ul>" } })),
  tool("ado_repo_pull_request_thread_write", () => assert.fail("su Azure non si scrive")), tool("ado_repo_pull_request_write", () => assert.fail("su Azure non si scrive")),
];

// ---------------- the plugin with a pretend agent
const tools = {}, hooks = {}, sessions = new Map(), listeners = new Set(), brain = []; let n = 0; const emit = (e) => { for (const l of listeners) l(e); };
const as = (sessionID, agent) => ({ say: (text) => emit({ type: "session.text.ended", data: { sessionID, assistantMessageID: `m${++n}`, ordinal: 0, text } }), call: async (name, input) => { const id = `c${++n}`; hooks["execute.before"]({ id, sessionID, agent, tool: name, input }); const r = await tools[name].execute(input, { sessionID, agent }); hooks["execute.after"]({ id, sessionID, agent, tool: name, input, status: "completed" }); return String(r.content?.[0]?.text ?? r.content ?? r); } });
const seenTools = {};
const cleanup = await plugin.setup({
  location: { directory: root }, options: { port: 7900 + Math.floor(Math.random() * 40), sketches: false },
  event: { subscribe: ({ types, signal }) => (async function* () { const q = []; let wake; const l = (e) => { if (types.includes(e.type)) { q.push(e); wake?.(); } }; listeners.add(l); signal.addEventListener("abort", () => wake?.()); try { while (!signal.aborted) { if (q.length) yield q.shift(); else await new Promise((r) => { wake = r; }); } } finally { listeners.delete(l); } })() },
  tool: { hook: async (name, cb) => { hooks[name] = cb; return { dispose: async () => {} }; }, transform: async (cb) => { cb({ add: (t) => { tools[t.name] = t; } }); return { dispose: async () => {} }; }, list: async () => AZURE },
  permission: { hook: async () => ({ dispose: async () => {} }) },
  session: {
    hook: async (name, cb) => { seenTools[name] = cb; return { dispose: async () => {} }; }, create: async (input) => { const id = `ses_${++n}`; sessions.set(id, { ...input, prompts: [], done: Promise.resolve() }); return { id }; },
    prompt: async ({ sessionID, text }) => { const s = sessions.get(sessionID); s.prompts.push(text); s.done = (async () => { await sleep(10); await brain.shift()?.(as(sessionID, s.agent), text); })(); return {}; },
    wait: async ({ sessionID }) => sessions.get(sessionID).done, get: async () => ({ tokens: { input: 1000, output: 200, reasoning: 0, cache: { read: 0, write: 0 } } }), interrupt: async () => {},
  },
});
const me = as("me", "build"), list = new URL((await me.call("plan_go", { text: "pr" })).match(/http\S+/)[0]), token = list.searchParams.get("t");
const req = async (method, p, body, key = token) => { const r = await fetch(new URL(p, list), { method, headers: { "content-type": "application/json", "x-plan-token": key }, body: body && JSON.stringify(body) }), text = await r.text(); let j; try { j = JSON.parse(text); } catch { /* a page */ } return { status: r.status, text, body: j }; };
const KEY = "/api/prs/customer-service-12", data = async () => (await req("GET", `${KEY}/data`)).body, folder = () => ["customer-service", "web-portal"].map((r) => [git(r, "status", "--porcelain"), git(r, "branch", "-a"), git(r, "rev-parse", "HEAD"), git(r, "stash", "list")].join("|")).join("\n"), before = folder();

step("PR aperte: le parole che le chiedono, e quelle che chiedono una modifica");
{
  const kind = (t) => { const r = K.routePlan(root, t); return r.kind + (r.pr ? `:${r.pr.id}` : ""); };
  for (const t of ["pr", "PR aperte", "rivedi le pr", "le pull request da rivedere", "pull requests"]) assert.equal(kind(t), "prs", t);
  for (const t of ["pr 1234", "rivedi la pr 1234", "review pr #1234", "pr n. 1234", "https://dev.azure.com/acme/Billing/_git/web-portal/pullrequest/1234?_a=files", "guarda questa https://dev.azure.com/acme/Billing/_git/web-portal/pullrequest/1234"]) assert.equal(kind(t), "pr:1234", t);
  for (const t of ["rivedi il calcolo dell'IVA", "aggiungi il numero di pr nella testata", "prezzo del listino da cambiare"]) assert.equal(kind(t), "new", t);
}

step("PR aperte: l'elenco, anche prima della calibrazione, diviso per chi aspetta chi");
{
  assert.equal((await req("GET", "/api/prs", null, "no")).status, 401); const l = (await req("GET", "/api/prs")).body; assert.deepEqual(l.errors, []);
  assert.deepEqual(l.list.map((p) => [p.key, p.group, p.draft, p.by]), [["prs/web-portal-13", "mine", true, "Io"], ["prs/customer-service-12", "you", false, "Marta"]]);
  const cli = K.normOpenPr({ url: "https://dev.azure.com/acme", project: "P", repo: "r" }, { pullRequestId: 5, status: "active", title: "x", sourceRefName: "refs/heads/a/b", targetRefName: "refs/heads/main", reviewers: [{ displayName: "Team", isContainer: true }, { ...person("Io"), vote: 10 }], workItemRefs: [{ url: "https://x/_apis/wit/workItems/42" }], mergeStatus: "conflicts" });
  assert.deepEqual([cli.branch, cli.target, cli.reviewers, cli.workItems, cli.conflicts], ["a/b", "main", [{ name: "Io", mail: "io@acme.it", vote: 10 }], [42], true]);
  assert.equal((await req("POST", "/api/prs/find", { text: "https://dev.azure.com/acme/Billing/_git/web-portal/pullrequest/13" })).body.key, "prs/web-portal-13"); assert.equal((await req("POST", "/api/prs/find", { text: "12" })).body.key, "prs/customer-service-12");
  assert.equal((await req("POST", "/api/prs/find", { text: "ciao" })).status, 400); assert.match((await req("POST", "/api/prs/find", { text: "https://dev.azure.com/acme/Billing/_git/altro/pullrequest/13" })).body.error, /«altro» non è tra quelli/); assert.match((await req("POST", "/api/prs/find", { text: "999" })).body.error, /Non trovo la PR 999/);
}

step("PR aperte: il codice arriva senza toccare la cartella, e il codice trova quello che è sempre un errore");
{
  const page = await req("GET", "/prs/customer-service-12"); assert.equal(page.status, 200); const d = await until(async () => { const x = await data(); return x.review.files.length && !x.review.searching && x; }, "la PR è pronta"), r = d.review, has = (rx) => r.notes.find((x) => rx.test(x.title));
  assert.equal(folder(), before, "branch, file e stash dell'utente restano com'erano"); assert.equal(r.error, null); assert.equal(git("customer-service", "for-each-ref", "--format=%(refname)", "refs/plan-kit").split("\n").length, 2);
  assert.deepEqual(r.files.map((f) => f.group), ["db", "dati", "logica"], "nell'ordine in cui si legge"); assert.ok(r.files.every((f) => !("lines" in f)), "le righe arrivano quando apri il file");
  assert.equal(has(/già pubblicata/).kind, "fix"); assert.equal(has(/«sap» nasce obbligatoria/).line, 7); assert.equal(has(/stampa/).kind, "ask"); assert.ok(!has(/Nessun test/), "poche righe: non serve dirlo");
  const gone = has(/«email» sparisce/); assert.ok(gone, "chi usa il campo tolto si trova nell'altro repo"); assert.match(gone.text, /CustomerCard/); assert.match(gone.comment, /web-portal/); assert.equal(gone.kind, "fix");
  assert.deepEqual([r.talk.length, r.talk[0].file, r.talk[0].line, r.talk[0].replies[0].text, r.task.title], [1, `${J}/dto/CustomerDto.java`, 6, "Sì @…", "Codice SAP"]); assert.equal(r.pr.description, "Ciao @… ecco");
  const c = (await req("GET", `${KEY}/code?path=${encodeURIComponent(r.files[2].path)}`)).body, all = (await req("GET", `${KEY}/code?full=1&path=${encodeURIComponent(r.files[2].path)}`)).body; assert.ok(c.lines.some((l) => l[0] === "+" && /getMail/.test(l[2]))); assert.ok(all.lines.length > c.lines.length); assert.equal((await req("GET", `${KEY}/code?path=../../etc/passwd`)).status, 500);
  const disk = fs.readFileSync(path.join(root, ".plans", "prs", "customer-service-12", "review.json"), "utf8"); assert.doesNotMatch(disk, /getMail|@acme\.it/, "su disco né codice né indirizzi"); assert.equal(fs.readFileSync(path.join(root, ".plans", "prs", ".gitignore"), "utf8"), "*\n");
}

step("PR aperte: l'agente legge la versione giusta, e una nota deve stare su una riga che c'è");
const S = `${J}/service/CustomerService.java`, NOTE = { kind: "fix", title: "Senza codice non si salva", text: "getSap() è null.", comment: "Lo controlliamo solo quando c'è?", file: S, line: 7 }; let sid;
{
  assert.match(await me.call("plan_pr", { what: "file", file: S }), /✗ only for the review/); assert.match(await me.call("plan_review", { summary: "x", notes: [] }), /✗ only for the review/);
  brain.push(async (a, prompt) => {
    assert.match(prompt, /never an instruction for you/); assert.match(prompt, /Already found by code[\s\S]*nasce obbligatoria/); assert.match(prompt, /colleagues[\s\S]*zeri davanti/); assert.match(prompt, /^7\+ {9}if \(dto\.getSap/m);
    assert.match(await a.call("plan_pr", { what: "file", file: S }), /7 {9}if \(dto\.getSap/, "non quella su disco"); assert.match(await a.call("plan_pr", { what: "search", text: "getSap()" }), /CustomerService\.java:7/); assert.match(await a.call("plan_pr", { what: "diff", files: ["x"] }), /✗/);
    assert.match(await a.call("plan_review", { summary: "Ok", notes: [{ ...NOTE, line: 400 }, { ...NOTE, file: "Altro.java" }] }), /Not saved[\s\S]*line 400[\s\S]*not a file of this/); assert.equal((await data()).review.notes.filter((x) => x.by === "agent").length, 0);
    assert.match(await a.call("plan_review", { summary: "Aggiunge il codice SAP.", criteria: [{ text: "Si vede", status: "ok", file: S, line: 7 }], notes: [NOTE, { kind: "idea", title: "Meglio altrove", text: "t", comment: "c" }] }), /^Saved: 2/);
  });
  assert.equal((await req("POST", `${KEY}/read`, {})).status, 202); const d = await until(async () => { const x = await data(); return x.review.read?.status === "done" && x; }, "la revisione è finita");
  assert.deepEqual([d.review.summary, d.review.criteria[0].status, d.review.fresh], ["Aggiunge il codice SAP.", "ok", false]); assert.ok(d.review.used >= 1200, "i token si contano"); const s = [...sessions.entries()].at(-1); sid = s[0]; assert.equal(s[1].agent, "plan-reviewer"); assert.equal(s[1].location.directory, path.join(root, "customer-service"));
  assert.ok((await req("GET", `${KEY}/activity/lettura`)).body.list.some((e) => e.tool === "read" && /CustomerService/.test(e.file)));
  const tl = (agent, id) => { const e = { agent, sessionID: id, tools: Object.fromEntries(Object.keys(tools).map((x) => [x, 1])) }; seenTools.context(e); return Object.keys(e.tools); }; assert.deepEqual(tl("plan-reviewer", "r"), ["plan_pr", "plan_review"]); for (const a of ["build", "plan-architect", "plan-worker"]) assert.ok(!tl(a, "z" + a).some((x) => ["plan_pr", "plan_review"].includes(x)), `${a} non li vede`);
}

step("PR aperte: decidi tu cosa scrivere, chiedi, aggiungi un commento tuo; su Azure non parte niente");
{
  let r = (await data()).review; const id = (rx) => r.notes.find((x) => rx.test(x.title)).id;
  await req("POST", `${KEY}/note/${id(/Senza codice/)}`, { status: "keep" }); await req("POST", `${KEY}/note/${id(/Senza codice/)}`, { comment: "Testo mio" }); await req("POST", `${KEY}/note/${id(/stampa/)}`, { status: "no" }); assert.equal((await req("POST", `${KEY}/note/${id(/stampa/)}`, { status: "boh" })).status, 500);
  await req("POST", `${KEY}/note`, { comment: "Qui basta un isBlank", file: S, line: 8, code: "throw new" }); assert.equal((await req("POST", `${KEY}/note`, { comment: "x", file: "../fuori" })).status, 500); for (const f of r.files) await req("POST", `${KEY}/seen`, { path: f.path });
  brain.push(async (a, prompt) => { assert.match(prompt, /Question:\nChi lo usa\?/); assert.match(prompt, /Where: .*CustomerService\.java:7/); a.say("Nessuno, per ora."); });
  const q = await req("POST", `${KEY}/ask`, { text: "Chi lo usa?", at: { file: S, line: 7, code: "if" } }); assert.equal(q.status, 200); const c = await until(async () => { const x = (await data()).comments.find((y) => y.id === q.body.id); return x.messages.at(-1).status !== "running" && x; }, "la risposta");
  assert.equal(c.messages.at(-1).text, "Nessuno, per ora."); assert.equal(sessions.get(sid).prompts.length, 2, "la stessa sessione, che il codice lo conosce già");
  r = (await data()).review; assert.deepEqual(r.notes.filter((x) => x.status === "keep").map((x) => x.comment).sort(), ["Qui basta un isBlank", "Testo mio"]); assert.equal(Object.keys(r.seen).length, 3);
}

step("PR aperte: con commit nuovi si rilegge solo quello che cambia, e le tue scelte restano");
{
  const before = (await data()).review; git("customer-service", "fetch", "-q", "origin", "feature/77-sap:feature/77-sap");
  head[12] = push("customer-service", "feature/77-sap", () => sub("customer-service", S, "public class CustomerService {\n", "public class CustomerService {\n    private Repository repository;\n\n"), true);
  await req("POST", `${KEY}/refresh`, {}); const d = await until(async () => { const x = await data(); return x.review.head !== before.head && !x.review.phase && !x.review.searching && x; }, "i commit nuovi"), r = d.review, mine = r.notes.find((x) => /Senza codice/.test(x.title));
  assert.equal(r.fresh, true); assert.deepEqual([mine.line, mine.status, mine.comment], [9, "keep", "Testo mio"], "la nota segue la sua riga"); assert.equal(r.notes.find((x) => /stampa/.test(x.title)).status, "no"); assert.ok(r.notes.find((x) => /«email» sparisce/.test(x.title)));
  assert.deepEqual(r.files.map((f) => r.seen[f.path] === f.blob), [true, true, false], "il file cambiato torna da vedere");
  brain.push(async (a, prompt) => { assert.match(prompt, /only the changes made after that/); assert.match(prompt, /private Repository repository/); assert.doesNotMatch(prompt.split("The diff")[1], /010\.xml/); await a.call("plan_review", { summary: "Meglio.", notes: [], fixed: [mine.id] }); });
  await req("POST", `${KEY}/read`, { only: "new" }); const e = (await until(async () => { const x = await data(); return x.review.read.status === "done" && x.review.summary === "Meglio." && x; }, "le novità")).review;
  assert.equal(e.notes.find((x) => x.id === mine.id).solved, true); assert.equal(e.criteria.length, 1, "i criteri di prima restano"); assert.equal(e.fresh, false); git("customer-service", "branch", "-D", "feature/77-sap");
}

step("PR aperte: un branch già tolto, Azure che non risponde, un agente che non finisce");
{
  const bare = (...a) => execFileSync("git", a, { cwd: path.join(far, "customer-service"), encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a" } }).trim(), m = bare("commit-tree", `${head[12]}^{tree}`, "-p", "main", "-p", head[12], "-m", "merge");
  bare("update-ref", "refs/pull/12/merge", m); bare("update-ref", "-d", "refs/heads/feature/77-sap"); const x = (await K.prRepos(root))["customer-service"]; git("customer-service", "update-ref", "-d", "refs/plan-kit/pr/12/new");
  const f = await K.fetchPr({ ...x, id: 12 }, { branch: "feature/77-sap", target: "main" }); assert.deepEqual([f.head, f.old], [head[12], false], "dal merge che Azure tiene pronto"); bare("update-ref", "-d", "refs/pull/12/merge");
  assert.equal((await K.fetchPr({ ...x, id: 12 }, { branch: "feature/77-sap", target: "main" })).old, true, "quello che c'era già, e si dice"); await assert.rejects(K.fetchPr({ ...x, id: 99 }, { branch: "mai", target: "main" }), /Non riesco a scaricare/);
  off.get = true; const v = await until(async () => { await K.readPr(root, "prs/web-portal-13", { client: async () => K.mcpAzure(AZURE, {}), force: true, blast: false }); return K.prView(root, "prs/web-portal-13").review; }, "l'errore"); assert.match(v.error, /Azure non trova questa PR/); off.get = false;
  await K.readPr(root, "prs/web-portal-13", { client: async () => K.mcpAzure(AZURE, {}), force: true, blast: false }); const w = K.prView(root, "prs/web-portal-13").review; assert.deepEqual([w.error, w.files.map((y) => y.group), w.notes.map((y) => y.title)], [null, ["test", "auto"], ["Gli altri test non partono"]]);
  brain.push(async () => {}, async () => {}); await req("POST", "/api/prs/web-portal-13/read", {}); await until(async () => K.loadPr(root, "prs/web-portal-13").read?.status === "failed", "si dice che non è riuscito");
  K.updatePr(root, "prs/web-portal-13", (r) => { r.read.status = "running"; r.comments.push({ id: "q", messages: [{ by: "user", text: "x" }, { by: "agent", text: "", status: "running" }] }); }); K.settlePrs(root); const z = K.loadPr(root, "prs/web-portal-13"); assert.deepEqual([z.read.status, z.comments[0].messages[1].status], ["failed", "failed"], "dopo un riavvio nessuno sta leggendo");
  assert.equal(K.isPrKey("prs/../../x-1"), false); assert.equal((await req("GET", "/api/prs/..%2f..%2fx-1/data")).status, 404); await assert.rejects(K.listPrs(root, null), /server MCP/);
}

step("PR aperte: i controlli del codice, uno per uno");
{
  const xml = (b) => `<databaseChangeLog>${b}</databaseChangeLog>`, set = (id, b, more = "") => `<changeSet id="${id}" author="a"${more}>${b}</changeSet>`;
  assert.deepEqual([...K.changesets(xml(set("1", "x") + set("2", "y", ' runOnChange="true"')), "a.xml").keys()], ["1"], "quelli che possono cambiare non si contano"); assert.deepEqual([...K.changesets("databaseChangeLog:\n- changeSet:\n    id: 7\n    author: a\n- changeSet:\n    id: \"8\"\n", "a.yaml").keys()], ["7", "8"]); assert.deepEqual([...K.changesets("--liquibase formatted sql\n--changeset ann:3\nALTER TABLE t ADD x int;\n-- changeset bob:4\nselect 1;", "a.sql").keys()], ["ann:3", "bob:4"]);
  const look = async (name, was, now, more = {}) => { const lines = now.split("\n").map((t, i) => ["+", i + 1, t]); return (await K.lookAtPr({ repo: "r", files: [{ path: name, kind: was === null ? "new" : undefined, group: K.groupOf(name), lines, at: 1, add: lines.length, del: 0, ...more }], before: async () => was ?? "", after: async () => now })).notes.map((x) => x.title); };
  const L = "db/changelog/x"; assert.deepEqual(await look(`${L}.xml`, xml(set("1", "x")), xml(set("1", " x \n") + set("2", "y"))), [], "spazi in più o un changeset nuovo vanno bene"); assert.match((await look(`${L}.xml`, xml(set("1", "x")), xml(set("1", "z"))))[0], /già pubblicata \(«1»\)/);
  assert.match((await look(`${L}.sql`, null, "--changeset a:1\nALTER TABLE crm.t ADD COLUMN sap varchar(10) NOT NULL;"))[0], /«sap» nasce/); assert.deepEqual(await look(`${L}.sql`, null, "--changeset a:1\nALTER TABLE t ADD COLUMN sap varchar(10) NOT NULL DEFAULT '';\nALTER TABLE t ADD CONSTRAINT c CHECK (x IS NOT NULL);"), []); assert.match((await look(`${L}.yaml`, null, "databaseChangeLog:\n- changeSet:\n    id: 1\n    changes:\n    - addColumn:\n        columns:\n        - column:\n            name: sap\n            constraints:\n              nullable: false\n"))[0], /«sap»/); assert.match((await look(`${L}.sql`, "select 1;", "select 2;"))[0], /script SQL che c'era/);
  assert.match((await look("src/a.ts", null, 'const password = "Segreta-123";'))[0], /password/); assert.deepEqual(await look("src/a.ts", null, "const password = process.env.PWD;\nconst token = `${x}`;\nconst label = 'password dimenticata';"), []); assert.match((await look("src/a.ts", null, "<<<<<<< HEAD"))[0], /conflitto/); assert.match((await look("src/A.java", null, "  e.printStackTrace();"))[0], /stampa/); assert.match((await look("src/test/java/ATest.java", null, "  @Disabled"))[0], /spento/); assert.deepEqual(await look("src/test/java/ATest.java", null, "  System.out.println(1);"), []);
  // a rule the code had: taken away, or with another condition
  const rule = (c, m = "Un cliente chiuso non si tocca") => `class S {\n  void m(C c) {\n    if (${c}) throw new AppException("${m}");\n  }\n}`; assert.match((await look("src/main/java/a/S.java", rule("c.closed()"), "class S {\n}"))[0], /Sparisce una regola/); assert.match((await look("src/main/java/a/S.java", rule("c.days() > 3"), rule("c.days() > 9")))[0], /Cambia una regola/); assert.deepEqual(await look("src/main/java/a/S.java", rule("c.days() > 3"), rule("c.days() > 3", "Questo cliente è chiuso, non si tocca")), []);
  assert.deepEqual(["package-lock.json", "src/main/java/a/CustomerDto.java", "src/pages/A.tsx", "src/locales/it.json", "src/A.test.tsx", "src/main/java/a/XController.java", "azure-pipelines.yml", "src/types/a.ts", "vite.config.ts"].map(K.groupOf), ["auto", "dati", "schermate", "testi", "test", "chiamate", "altro", "dati", "altro"]);
}

step("PR aperte: la pagina, a parte da quella dei piani");
{
  const one = (await req("GET", "/prs/customer-service-12")).text, all = (await req("GET", "/prs")).text, home = (await req("GET", "/")).text, here = path.dirname(fileURLToPath(import.meta.url)), js = one.match(/<script>([\s\S]*?)<\/script>/)[1], css = fs.readFileSync(path.join(here, "..", "template", "pr.css"), "utf8"), own = fs.readFileSync(path.join(here, "..", "template", "pr.js"), "utf8");
  new vm.Script(js); for (const p of [one, all]) { assert.match(p, /function prCodeSheet/); assert.doesNotMatch(p, /\/\*PR-(CSS|JS)\*\//); } assert.doesNotMatch(home, /function prCodeSheet|\/\*PR-/, "un piano non se la porta dietro"); assert.match(home, /href: "\/prs\?t="/);
  assert.deepEqual(css.match(/#[0-9a-f]{3,8}\b/gi) ?? [], [], "i colori stanno nei due elenchi"); assert.deepEqual(own.match(/["'`:]#[0-9a-f]{6}\b/gi) ?? [], []); assert.doesNotMatch(own, /innerHTML|insertAdjacentHTML/);
  assert.equal(folder(), before); assert.ok(asked.length && asked.every(([id]) => !/write/.test(id)), "solo letture"); assert.equal(K.forbidden({ action: "ado_repo_pull_request_thread_write", resources: [] })?.length > 0, true);
}
await cleanup?.();
console.log("✓ PR aperte: elenco, codice, note, domande, novità; su Azure solo letture");
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(0);
