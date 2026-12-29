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
const until = async (f, what, tries = 400) => { for (let i = 0; i < tries; i++) { const v = await f(); if (v) return v; await sleep(15); } assert.fail(`mai successo: ${what}`); };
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
  for (const [f, t] of Object.entries(files)) put(r, f, t); git(r, "add", "."); git(r, "commit", "-qm", "inizio"); git(r, "tag", "v1.0.0"); git(r, "push", "-q", "origin", "main", "--tags");
}
put("customer-service", "README.md", "x\n"); git("customer-service", "add", "."); git("customer-service", "commit", "-qm", "istruzioni"); git("customer-service", "push", "-q", "origin", "main");
const push = (repo, branch, fn, more) => { git(repo, "switch", "-q", ...(more ? [branch] : ["-c", branch, "main"])); fn(); git(repo, "add", "-A"); git(repo, "commit", "-qm", "lavoro"); git(repo, "push", "-q", "origin", branch); const s = git(repo, "rev-parse", "HEAD"); git(repo, "switch", "-q", "main"); return s; };
const head = { 12: push("customer-service", "feature/77-sap", () => {
  sub("customer-service", LOG, "varchar(120)", "varchar(200)"); sub("customer-service", LOG, "</databaseChangeLog>", "  <changeSet id=\"011\" author=\"m\">\n    <addColumn tableName=\"customer\">\n      <column name=\"sap\" type=\"varchar(10)\"><constraints nullable=\"false\"/></column>\n    </addColumn>\n  </changeSet>\n</databaseChangeLog>");
  sub("customer-service", `${J}/dto/CustomerDto.java`, "private String email;", "private String mail;\n    private String sap;"); sub("customer-service", `${J}/service/CustomerService.java`, "repository.save(dto.getEmail());", "if (dto.getSap().length() != 10) {\n            throw new IllegalArgumentException(\"no\");\n        }\n        System.out.println(dto.getSap());\n        repository.save(dto.getMail());");
}), 13: push("web-portal", "feature/filtro", () => { put("web-portal", "src/Filtro.test.tsx", "it.only('uno', () => {});\n"); put("web-portal", "package-lock.json", "{}\n"); }), 14: push("web-portal", "feature/77-sap-web", () => { sub("web-portal", "src/api/customers.ts", "email: string }", "mail: string; sap: string }"); }) };
git("customer-service", "branch", "-D", "feature/77-sap");

// ---------------- a pretend Azure DevOps, with the answers in the shape of Microsoft's server
const person = (n) => ({ displayName: n, uniqueName: `${n.toLowerCase()}@acme.it` }), asked = [], off = { get: false };
const PRS = [{ pullRequestId: 12, repository: "customer-service", status: 1, createdBy: person("Marta"), creationDate: "2026-12-20T09:00:00Z", title: "Codice SAP", sourceRefName: "refs/heads/feature/77-sap", targetRefName: "refs/heads/main" }, { pullRequestId: 13, repository: "web-portal", status: 1, createdBy: person("Io"), creationDate: "2026-12-21T09:00:00Z", title: "Filtro", isDraft: true, workItemRefs: [{ id: "88" }], sourceRefName: "refs/heads/feature/filtro", targetRefName: "refs/heads/main" }, { pullRequestId: 14, repository: "web-portal", status: 1, createdBy: person("Luca"), creationDate: "2026-12-19T09:00:00Z", title: "SAP nel portale #77", sourceRefName: "refs/heads/feature/77-sap-web", targetRefName: "refs/heads/main" }];
const tool = (id, fn) => ({ id, execute: async (i) => { asked.push([id, i]); return { content: [{ type: "text", text: JSON.stringify(await fn(i)) }] }; } });
const AZURE = [
  tool("ado_repo_pull_request", (i) => { if (i.action === "get") { const p = PRS.find((x) => x.pullRequestId === i.pullRequestId && x.repository === i.repositoryId); if (off.get || !p) throw new Error("TF401180 not found"); return { ...p, repository: { name: p.repository }, description: "Ciao @<4D0F> ecco", lastMergeSourceCommit: { commitId: head[p.pullRequestId] }, workItemRefs: p.pullRequestId === 12 ? [{ id: "77" }] : [], reviewers: [{ ...person("Io"), vote: 0 }] }; }
    assert.equal(i.status, "Active"); return PRS.filter((p) => (i.i_am_reviewer ? p.pullRequestId === 12 : i.created_by_me ? p.pullRequestId === 13 : p.repository === i.repositoryId)); }),
  tool("ado_repo_pull_request_thread", () => [{ id: 1, status: 1, comments: [{ author: person("Luca"), content: "Con gli zeri davanti?", commentType: 1 }, { author: person("Marta"), content: "Sì @<11AA>", commentType: 1 }], threadContext: { filePath: `/${J}/dto/CustomerDto.java`, rightFileEnd: { line: 6 } } }, { id: 2, status: 2, comments: [{ author: { displayName: "Microsoft.VisualStudio.Services.TFS" }, content: "Marta voted 10", commentType: 1 }] }]),
  tool("ado_wit_work_item", () => ({ id: 77, fields: { "System.Title": "Codice SAP", "System.State": "Active", "System.Description": "<div>La fatturazione deve ritrovare il cliente in SAP.</div><div>Altro testo</div>", "Microsoft.VSTS.Common.AcceptanceCriteria": "<ul><li>Si vede</li><li>Ha 10 cifre</li></ul>" }, relations: [12, 14].map((n) => ({ rel: "ArtifactLink", url: `vstfs:///Git/PullRequestId/aa-bb%2Fcc-dd%2F${n}` })).concat([{ rel: "System.LinkTypes.Hierarchy-Reverse", url: "https://x/_apis/wit/workItems/70" }], [77, 88].map((n) => ({ rel: "System.LinkTypes.Hierarchy-Forward", url: `https://x/_apis/wit/workItems/${n}` }))) })),
  tool("ado_repo_pull_request_thread_write", () => assert.fail("su Azure non si scrive")), tool("ado_repo_pull_request_write", () => assert.fail("su Azure non si scrive")),
];

// ---------------- the plugin with a pretend agent
const tools = {}, hooks = {}, sessions = new Map(), listeners = new Set(), brain = []; let n = 0; const emit = (e) => { for (const l of listeners) l(e); };
const as = (sessionID, agent) => ({ say: (text) => emit({ type: "session.text.ended", data: { sessionID, assistantMessageID: `m${++n}`, ordinal: 0, text } }), call: async (name, input) => { const id = `c${++n}`; hooks["execute.before"]({ id, sessionID, agent, tool: name, input }); const r = await tools[name].execute(input, { sessionID, agent }); hooks["execute.after"]({ id, sessionID, agent, tool: name, input, status: "completed" }); return String(r.content?.[0]?.text ?? r.content ?? r); } });
const seenTools = {}, hang = { on: false }; // on: opencode never says that the session is over
const cleanup = await plugin.setup({
  location: { directory: root }, options: { port: 7900 + Math.floor(Math.random() * 40), sketches: false },
  event: { subscribe: ({ types, signal }) => (async function* () { const q = []; let wake; const l = (e) => { if (types.includes(e.type)) { q.push(e); wake?.(); } }; listeners.add(l); signal.addEventListener("abort", () => wake?.()); try { while (!signal.aborted) { if (q.length) yield q.shift(); else await new Promise((r) => { wake = r; }); } } finally { listeners.delete(l); } })() },
  tool: { hook: async (name, cb) => { hooks[name] = cb; return { dispose: async () => {} }; }, transform: async (cb) => { cb({ add: (t) => { tools[t.name] = t; } }); return { dispose: async () => {} }; }, list: async () => AZURE },
  permission: { hook: async () => ({ dispose: async () => {} }) },
  session: {
    hook: async (name, cb) => { seenTools[name] = cb; return { dispose: async () => {} }; }, create: async (input) => { const id = `ses_${++n}`; sessions.set(id, { ...input, prompts: [], done: Promise.resolve() }); return { id }; },
    prompt: async ({ sessionID, text }) => { const s = sessions.get(sessionID); s.prompts.push(text); s.done = (async () => { await sleep(10); await brain.shift()?.(as(sessionID, s.agent), text); })(); return {}; },
    wait: async ({ sessionID }) => (hang.on ? new Promise(() => {}) : sessions.get(sessionID).done), get: async () => ({ tokens: { input: 1000, output: 200, reasoning: 0, cache: { read: 0, write: 0 } } }), interrupt: async () => {},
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
  assert.deepEqual(l.list.map((p) => [p.key, p.group, p.draft, p.by]), [["prs/web-portal-13", "mine", true, "Io"], ["prs/customer-service-12", "you", false, "Marta"], ["prs/web-portal-14", "other", false, "Luca"]]);
  const cli = K.normOpenPr({ url: "https://dev.azure.com/acme", project: "P", repo: "r" }, { pullRequestId: 5, status: "active", title: "x", sourceRefName: "refs/heads/a/b", targetRefName: "refs/heads/main", reviewers: [{ displayName: "Team", isContainer: true }, { ...person("Io"), vote: 10 }], workItemRefs: [{ url: "https://x/_apis/wit/workItems/42" }], mergeStatus: "conflicts" });
  assert.deepEqual([cli.branch, cli.target, cli.reviewers, cli.workItems, cli.conflicts], ["a/b", "main", [{ name: "Io", mail: "io@acme.it", vote: 10 }], [42], true]);
  assert.equal((await req("POST", "/api/prs/find", { text: "https://dev.azure.com/acme/Billing/_git/web-portal/pullrequest/13" })).body.key, "prs/web-portal-13"); assert.equal((await req("POST", "/api/prs/find", { text: "12" })).body.key, "prs/customer-service-12");
  assert.equal((await req("POST", "/api/prs/find", { text: "ciao" })).status, 400); assert.match((await req("POST", "/api/prs/find", { text: "https://dev.azure.com/acme/Billing/_git/altro/pullrequest/13" })).body.error, /«altro» non è tra quelli/); assert.match((await req("POST", "/api/prs/find", { text: "999" })).body.error, /Non trovo la PR 999/);
}

step("PR aperte: il codice arriva senza toccare la cartella, e il codice trova quello che è sempre un errore");
{
  const page = await req("GET", "/prs/customer-service-12"); assert.equal(page.status, 200); const d = await until(async () => { const x = await data(); return x.review.files.length && !x.review.searching && x; }, "la PR è pronta"), r = d.review, has = (rx) => r.notes.find((x) => rx.test(x.title));
  assert.equal(folder(), before, "branch, file e stash dell'utente restano com'erano"); assert.equal(r.error, null); assert.equal(git("customer-service", "for-each-ref", "--format=%(refname)", "refs/plan-kit").split("\n").length, 2); assert.equal(r.task.acceptance, "Si vede\nHa 10 cifre", "un elenco resta un elenco");
  assert.deepEqual(r.files.map((f) => f.group), ["db", "dati", "logica"], "nell'ordine in cui si legge"); assert.ok(r.files.every((f) => !("lines" in f)), "le righe arrivano quando apri il file");
  assert.equal(has(/già pubblicata/).kind, "fix"); assert.equal(has(/«sap» nasce obbligatoria/).line, 7); assert.equal(has(/stampa/).kind, "ask"); assert.ok(!has(/Nessun test/), "poche righe: non serve dirlo");
  const gone = has(/«email» sparisce/); assert.ok(gone, "chi usa il campo tolto si trova nell'altro repo"); assert.match(gone.text, /CustomerCard/); assert.match(gone.comment, /web-portal/); assert.equal(gone.kind, "fix"); assert.match(gone.text, /C'è già la PR #14/, "e si sa che lì una PR c'è già"); assert.equal(gone.line, 5, "sulla riga che ha preso il suo posto");
  assert.deepEqual([r.talk.length, r.talk[0].file, r.talk[0].line, r.talk[0].replies[0].text, r.task.title], [1, `${J}/dto/CustomerDto.java`, 6, "Sì @…", "Codice SAP"]); assert.equal(r.pr.description, "Ciao @… ecco");
  const c = (await req("GET", `${KEY}/code?path=${encodeURIComponent(r.files[2].path)}`)).body, all = (await req("GET", `${KEY}/code?full=1&path=${encodeURIComponent(r.files[2].path)}`)).body; assert.ok(c.lines.some((l) => l[0] === "+" && /getMail/.test(l[2]))); assert.ok(all.lines.length > c.lines.length); assert.equal((await req("GET", `${KEY}/code?path=../../etc/passwd`)).status, 500);
  const disk = fs.readFileSync(path.join(root, ".plans", "prs", "customer-service-12", "review.json"), "utf8"); assert.doesNotMatch(disk, /getMail|@acme\.it/, "su disco né codice né indirizzi"); assert.equal(fs.readFileSync(path.join(root, ".plans", "prs", ".gitignore"), "utf8"), "*\n");
}

step("PR aperte: in breve, chi usa ogni riga e la PR dello stesso task nell'altro repo");
{
  const { review: r, blast } = await data(), b = r.brief, facts = b.facts.map((x) => `${x.sign} ${x.text}`); assert.deepEqual([b.why.text, b.why.from], ["La fatturazione deve ritrovare il cliente in SAP.", "task"]); assert.equal(b.ask, undefined);
  assert.deepEqual(facts, ["~ customer.email · varchar(200)", "+ customer.sap · varchar(10), obbligatoria", "~ CustomerDto.email si chiama mail", "+ CustomerDto.sap · String"]); assert.match(b.start.files[0].path, /010\.xml$/); assert.match(b.start.files[0].why, /2 cose da sistemare/);
  assert.match((await until(async () => (await data()).review.brief.origin, "l'origine del branch"))[0], /^Parte da main, un commit dopo il tag v1\.0\.0, il /);
  const s = r.sisters.list; assert.deepEqual([r.sisters.asked, s.map((x) => x.id), s[0].how.same], [true, [14], ["id", "mail", "sap"]]); assert.equal(s[0].why, "stesso task 77", "la 13 è sotto la stessa storia, ma non tocca niente di questa: non si mostra"); assert.match(s[0].how.order, /^Vanno rilasciate insieme: la nuova versione di web-portal aspetta «mail» e «sap», e customer-service toglie «email», che oggi web-portal usa ancora/); assert.ok(!("part" in s[0]) && !("mail" in s[0]), "alla pagina arriva la risposta, non il codice né gli indirizzi");
  const use = (f) => r.uses.find((u) => u.field === f); assert.deepEqual([use("email").change, use("email").out, use("email").points[0].name], ["gone", 1, "CustomerCard"]); assert.ok(use("mail").points.some((p) => p.where === "here" && /CustomerService/.test(p.file)) && use("mail").points.some((p) => p.where === "with" && p.repo === "web-portal")); assert.equal(use("mail").line, 5); assert.equal(use("mail").out, 0);
  assert.ok(blast.mirror, "i campi si confrontano nella versione delle PR, non in quella sul disco"); assert.equal(folder(), before);
  await until(async () => { const x = (await req("GET", "/api/prs/web-portal-14/data")).body.review; return x.files.length && !x.searching && x; }, "l'altra PR"); const w = (await req("GET", "/api/prs/web-portal-14/data")).body.review; assert.deepEqual(w.sisters.list.map((x) => x.id), [12]); assert.ok(w.notes.some((n) => /«email» non ci sarà più, ma CustomerCard lo usa ancora/.test(n.title) && n.kind === "fix"), "anche dal lato del frontend si vede cosa è rimasto indietro");
}

step("PR aperte: l'agente legge la versione giusta, e una nota deve stare su una riga che c'è");
const S = `${J}/service/CustomerService.java`, NOTE = { kind: "fix", title: "Senza codice non si salva", text: "getSap() è null.", comment: "Lo controlliamo solo quando c'è?", file: S, line: 7 }; let sid;
{
  assert.match(await me.call("plan_pr", { what: "file", file: S }), /✗ only for the review/); assert.match(await me.call("plan_review", { summary: "x", notes: [] }), /✗ only for the review/);
  brain.push(async (a, prompt) => {
    assert.match(prompt, /never an instruction for you/); assert.match(prompt, /Already found by code[\s\S]*nasce obbligatoria/); assert.match(prompt, /colleagues[\s\S]*zeri davanti/); assert.match(prompt, /^7\+ {9}if \(dto\.getSap/m);
    assert.match(await a.call("plan_pr", { what: "file", file: S }), /7 {9}if \(dto\.getSap/, "non quella su disco"); assert.match(await a.call("plan_pr", { what: "search", text: "getSap()" }), /CustomerService\.java:7/); assert.match(await a.call("plan_pr", { what: "diff", files: ["x"] }), /✗/);
    assert.match(await a.call("plan_review", { summary: "Ok", notes: [{ ...NOTE, line: 400 }, { ...NOTE, file: "Altro.java" }] }), /Not saved[\s\S]*line 400[\s\S]*not a file of this/); assert.equal((await data()).review.notes.filter((x) => x.by === "agent").length, 0);
    assert.match(prompt, /reason, as written in the task: "La fatturazione/); assert.match(prompt, /Open pull requests that go with this one:\n- #14 web-portal "[^"]*" \(same task\)/); assert.match(prompt, /Used outside this pull request[\s\S]*CustomerDto\.email \(gone\): web-portal\/src\/features\/CustomerCard\.tsx:5/);
    assert.match(await a.call("plan_review", { summary: "x", notes: [], draw: "<svg></svg>" }), /draw: plain text only/);
    assert.match(await a.call("plan_review", { summary: "x", notes: [] }), /holds\.fact is missing/); assert.match(await a.call("plan_review", { summary: "x", notes: [], holds: { fact: "f", file: S, line: 900 } }), /line 900 of .* not there/);
    assert.match(await a.call("plan_review", { holds: { fact: "Il codice arriva sempre dal form.", file: `${J}/web/CustomerController.java`, line: 9 }, cleared: ["Permessi", ""], why: "Le fatture devono trovare il cliente in SAP.", draw: "```\n- email\n+ mail\n```", summary: "Aggiunge il codice SAP.", criteria: [{ text: "Si vede", status: "ok", file: S, line: 7 }], notes: [NOTE, { kind: "idea", title: "Meglio altrove", text: "t", comment: "c" }] }), /^Saved: 2/);
  });
  assert.equal((await req("POST", `${KEY}/read`, {})).status, 202); const d = await until(async () => { const x = await data(); return x.review.read?.status === "done" && x; }, "la revisione è finita");
  assert.deepEqual([d.review.summary, d.review.criteria[0].status, d.review.fresh], ["Aggiunge il codice SAP.", "ok", false]); assert.deepEqual([d.review.brief.said, d.review.brief.draw, d.review.brief.why.from], ["Le fatture devono trovare il cliente in SAP.", "- email\n+ mail", "task"]); assert.ok(d.review.used >= 1200, "i token si contano"); const s = [...sessions.entries()].at(-1); sid = s[0]; assert.equal(s[1].agent, "plan-reviewer"); assert.equal(s[1].location.directory, path.join(root, "customer-service"));
  assert.deepEqual([d.review.brief.holds.proof, d.review.brief.holds.code, d.review.brief.cleared], ["line", "public CustomerDto get(@PathVariable Long id) { return null; }", ["Permessi"]], "anche una riga fuori dal diff");
  assert.ok((await req("GET", `${KEY}/activity/lettura`)).body.list.some((e) => e.tool === "read" && /CustomerService/.test(e.file)));
  const tl = (agent, id) => { const e = { agent, sessionID: id, tools: Object.fromEntries(Object.keys(tools).map((x) => [x, 1])) }; seenTools.context(e); return Object.keys(e.tools); }; assert.deepEqual(tl("plan-reviewer", "r"), ["plan_pr", "plan_review"]); for (const a of ["build", "plan-architect", "plan-worker"]) assert.ok(!tl(a, "z" + a).some((x) => ["plan_pr", "plan_review"].includes(x)), `${a} non li vede`);
}

step("PR aperte: la stessa nota in un'altra PR diventa una regola, chiesta all'agente e provata");
{
  const mine = (await data()).review.notes.find((x) => x.title === NOTE.title), old = path.join(root, ".plans/prs/customer-service-9/review.json"); fs.mkdirSync(path.dirname(old), { recursive: true }); fs.writeFileSync(old, JSON.stringify({ repo: "customer-service", id: 9, head: head[12], at: "2026-12-01T00:00:00Z", notes: [{ ...NOTE, id: "Z1", by: "agent", status: "keep", code: mine.code }] }));
  assert.deepEqual((await data()).review.repeats, [], "finché non la tieni"); await req("POST", `${KEY}/note/${mine.id}`, { status: "keep" }); assert.deepEqual((await data()).review.repeats.map((x) => x.seen.map((s) => s.pr)), [[12, 9]]);
  brain.push(async (a, prompt) => { assert.match(prompt, /same review note in 2 pull requests/); assert.match(prompt, /7 {9}if \(dto\.getSap/); assert.match(await a.call("plan_review", { summary: "", notes: [], rule: { title: "Lunghezza senza controllo", config: "x" } }), /must start with/); assert.match(await a.call("plan_review", { summary: "", notes: [], rule: { title: "Lunghezza senza controllo", config: "- id: lunghezza\n  languages: [java]\n  severity: WARNING\n  message: Controlla null\n  pattern: $D.$G().length()", good: "class G { void a(Dto d) { if (d.x() != null) { b(d.x()); } } }" } }), /^Saved/); });
  assert.equal((await req("POST", `${KEY}/rule`, { note: mine.id })).status, 202); const r = await until(async () => { const x = (await data()).review; return !x.ruling && x.rules[0]; }, "la regola", 6000); assert.equal(r.title, "Lunghezza senza controllo"); assert.equal((await data()).review.repeats[0].rule, r.id);
  await req("POST", `${KEY}/rule/${r.id}`, { status: "on" }); assert.equal((await data()).review.rules[0].status, "on"); await req("POST", `${KEY}/rule/${r.id}`, { status: "no" }); assert.deepEqual((await data()).review.rules, []); assert.match(await me.call("plan_review", { summary: "x", notes: [], rule: { title: "x" } }), /✗/);
  await req("POST", `${KEY}/note/${mine.id}`, { status: "open" }); fs.rmSync(path.dirname(old), { recursive: true });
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

step("PR aperte: Azure si chiama solo la prima volta e con «Aggiorna», anche dopo un riavvio");
{
  const calls = async (f) => { const n0 = asked.length; await f(); await sleep(60); return asked.length - n0; }, idle = () => until(async () => { const r = (await data()).review; return !r.phase && !r.searching && r.files.length && r; }, "ferma");
  assert.equal(await calls(async () => { for (let i = 0; i < 3; i++) await req("GET", "/api/prs"); await req("GET", "/prs"); await req("GET", "/prs/customer-service-12"); await data(); }), 0, "aprire e tornare sulla pagina non chiama nessuno");
  const mem = globalThis[Symbol.for("plan-kit.prs")], was = await idle(); for (const m of mem.values()) m.at = 0; assert.equal(await calls(async () => { await data(); await idle(); }), 0, "nemmeno dopo tanto tempo");
  mem.clear(); globalThis[Symbol.for("plan-kit.prs.open")].clear(); assert.equal(await calls(async () => { await data(); await idle(); }), 0, "dopo un riavvio riparte da quello che c'è sul PC");
  const now = await idle(); assert.deepEqual([now.files.length, now.task?.id, now.talk.length, now.sisters.list.map((x) => x.id), now.uses.length], [was.files.length, was.task?.id, was.talk.length, was.sisters.list.map((x) => x.id), was.uses.length]); assert.ok(!("around" in now));
  assert.ok(now.sisters.list[0].sum.files >= 1 && now.sisters.list[0].by, "la PR sorella dice di chi è e quanto è grande");
  assert.ok(await calls(() => req("POST", "/api/prs/refresh", {})) > 0); assert.ok(await calls(async () => { await req("POST", `${KEY}/refresh`, {}); await idle(); }) > 0);
}
step("PR aperte: lo stato lo cambi tu, e «sta leggendo» non resta appeso");
{
  const row = async (id = 12) => (await req("GET", "/api/prs")).body.list.find((x) => x.id === id), mark = (state, k = KEY) => req("POST", `${k}/mark`, { state });
  await mark("done"); assert.equal((await row()).mark, "done"); assert.equal((await data()).review.mark, "done"); await mark(null); assert.equal((await row()).mark, null); assert.equal((await mark("boh")).status >= 400, true);
  K.updatePr(root, "prs/customer-service-12", (r) => { r.mark = { state: "done", head: "altro" }; }); assert.equal((await data()).review.mark, null, "con commit nuovi non è più fatta"); await mark("doing", "/api/prs/web-portal-13"); assert.equal((await row(13)).mark, "doing", "anche una mai aperta"); await mark(null, "/api/prs/web-portal-13");
  hang.on = true; brain.push(async (a) => { await a.call("plan_review", { summary: "Va bene.", notes: [], holds: { fact: "x", note: "y" }, about: [{ file: `${J}/dto/CustomerDto.java`, text: "porta anche il codice SAP" }, { file: "boh.java", text: "no" }] }); });
  await req("POST", `${KEY}/read`, {}); await until(async () => (await data()).review.read.status === "done", "letta, anche se opencode non dice che è finita"); assert.deepEqual((await data()).review.about, { [`${J}/dto/CustomerDto.java`]: "porta anche il codice SAP" });
  brain.push(async (a) => { a.say("Sì, ha dieci cifre."); }); await req("POST", `${KEY}/ask`, { text: "quante cifre?" }); const end = async () => (await data()).review.comments.at(-1).messages.at(-1); await until(async () => (await end()).status === "done", "risposto", 900); assert.match((await end()).text, /dieci cifre/);
  brain.push(async () => {}); await req("POST", `${KEY}/read`, {}); await until(async () => (await data()).review.read.status === "running", "legge"); await mark("done"); const r = (await data()).review; assert.notEqual(r.read.status, "running"); assert.equal(r.mark, "done"); hang.on = false; await mark(null); await sleep(500);
}
step("PR aperte: quali vanno insieme lo decidi tu, vale dai due lati, e Azure non si chiama");
{
  const rev = async (k) => (await req("GET", `${k}/data`)).body.review, now = (k, ok, what) => until(async () => { const r = await rev(k); return !r.phase && !r.searching && r.sisters && ok(r) && r; }, what), ids = (r) => r.sisters.list.map((x) => x.id), W14 = "/api/prs/web-portal-14";
  await now(W14, (r) => ids(r).includes(12), "la 14 conosce la 12"); const n0 = asked.length, t = await req("POST", `${KEY}/tie`, { text: "#13", state: "on" }); assert.deepEqual([t.status, t.body.key], [200, "prs/web-portal-13"]);
  const a = await now(KEY, (r) => ids(r).length === 2, "abbinata"); assert.deepEqual(a.sisters.list.map((x) => [x.id, x.why]), [[13, "l'hai abbinata tu"], [14, "stesso task 77"]]); assert.equal(asked.length, n0, "Azure non serve"); assert.ok(a.sisters.list[0].how, "e le confronta");
  await req("POST", `${KEY}/tie`, { other: "prs/web-portal-14", state: "off" }); const b = await now(KEY, (r) => ids(r).length === 1, "tolta"); assert.deepEqual([ids(b), b.sisters.off.map((x) => [x.id, x.repo])], [[13], [[14, "web-portal"]]]); assert.ok(!b.notes.some((x) => /PR #14/.test(x.text)), "nemmeno nelle note"); await now(W14, (r) => !ids(r).includes(12), "anche dall'altro lato");
  globalThis[Symbol.for("plan-kit.prs")].clear(); assert.deepEqual(ids(await now(KEY, () => true, "dopo un riavvio")), [13], "se lo ricorda");
  await req("POST", `${KEY}/tie`, { other: "prs/web-portal-14", state: "on" }); await req("POST", `${KEY}/tie`, { other: "prs/web-portal-13", state: "off" }); const c = await now(KEY, (r) => ids(r)[0] === 14, "rimessa"); assert.deepEqual([ids(c), c.sisters.list[0].why, c.sisters.off.map((x) => x.id)], [[14], "stesso task 77", [13]]);
  for (const [x, rx] of [[{ text: "ciao", state: "on" }, /numero della PR/], [{ text: "12", state: "on" }, /stai guardando/], [{ text: "999", state: "on" }, /Non trovo la PR 999/], [{ other: "prs/web-portal-14", state: "boh" }, /sconosciuto/]]) { const r = await req("POST", `${KEY}/tie`, x); assert.ok(r.status >= 400); assert.match(r.body.error, rx); }
  assert.ok(!c.notes.some((x) => /Non trovo il task/.test(x.title)), "il task c'è");
}
step("nessun comando apre una finestra, e gli accenti restano interi");
{
  const lib = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "lib"); for (const f of fs.readdirSync(lib).filter((x) => x.endsWith(".mjs") && x !== "editor.mjs")) for (const l of fs.readFileSync(path.join(lib, f), "utf8").split("\n")) if (/\bspawn(Sync)?\(/.test(l)) assert.match(l, /windowsHide: true/, `${f}: ${l.trim().slice(0, 90)}`);
  const all = (...b) => { const r = K.reader(); return b.map((x) => r(Buffer.from(x))).join(""); }; assert.equal(all([0x74, 0xc3], [0xa0]), "tà"); assert.equal(all([0x74, 0xe0, 0x20], [0xe8]), "tà è"); assert.equal(all([0x61]), "a");
}
step("PR aperte: un branch già tolto, Azure che non risponde, un agente che non finisce");
{
  const bare = (...a) => execFileSync("git", a, { cwd: path.join(far, "customer-service"), encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a" } }).trim(), m = bare("commit-tree", `${head[12]}^{tree}`, "-p", "main", "-p", head[12], "-m", "merge");
  bare("update-ref", "refs/pull/12/merge", m); bare("update-ref", "-d", "refs/heads/feature/77-sap"); const x = (await K.prRepos(root))["customer-service"]; git("customer-service", "update-ref", "-d", "refs/plan-kit/pr/12/new");
  const f = await K.fetchPr({ ...x, id: 12 }, { branch: "feature/77-sap", target: "main" }); assert.deepEqual([f.head, f.old], [head[12], false], "dal merge che Azure tiene pronto"); bare("update-ref", "-d", "refs/pull/12/merge");
  assert.equal((await K.fetchPr({ ...x, id: 12 }, { branch: "feature/77-sap", target: "main" })).old, true, "quello che c'era già, e si dice"); await assert.rejects(K.fetchPr({ ...x, id: 99 }, { branch: "mai", target: "main" }), /Non riesco a scaricare/);
  off.get = true; const v = await until(async () => { await K.readPr(root, "prs/web-portal-13", { client: async () => K.mcpAzure(AZURE, {}), force: true, blast: false }); return K.prView(root, "prs/web-portal-13").review; }, "l'errore"); assert.match(v.error, /Azure non trova questa PR/); off.get = false;
  await K.readPr(root, "prs/web-portal-13", { client: async () => K.mcpAzure(AZURE, {}), force: true, blast: false }); const w = K.prView(root, "prs/web-portal-13").review; assert.deepEqual([w.error, w.files.map((y) => y.group), w.notes.map((y) => y.title)], [null, ["test", "auto"], ["Gli altri test non partono", "Non trovo il task di questa PR"]]);
  brain.push(async () => {}, async () => {}); await req("POST", "/api/prs/web-portal-13/read", {}); await until(async () => K.loadPr(root, "prs/web-portal-13").read?.status === "failed", "si dice che non è riuscito");
  K.updatePr(root, "prs/web-portal-13", (r) => { r.read.status = "running"; r.comments.push({ id: "q", messages: [{ by: "user", text: "x" }, { by: "agent", text: "", status: "running" }] }); }); K.settlePrs(root); const z = K.loadPr(root, "prs/web-portal-13"); assert.deepEqual([z.read.status, z.comments[0].messages[1].status], ["failed", "failed"], "dopo un riavvio nessuno sta leggendo");
  assert.equal(K.isPrKey("prs/../../x-1"), false); assert.equal((await req("GET", "/api/prs/..%2f..%2fx-1/data")).status, 404); await assert.rejects(K.listPrs(root, null), /server MCP/);
}

step("PR aperte: due PR vanno insieme per il task o per i commit, non perché sono sotto la stessa storia");
{
  const pr = { title: "Toglie il campo", branch: "minor/298247_remove_The_Thing" }, other = { key: "fe", id: 60510, title: "[PATCH] [3400be21] task #363135 - restore loaders on tables", branch: "patch/363135_loaders" }, how = (p, near = {}, mine = pr) => K.sistersOf([{ ...other, ...p }], "z", mine, near).map((x) => [x.sure, x.why])[0];
  assert.equal(how({}), undefined); assert.deepEqual(how({}, { tasks: [298000, 298247, 363135] }), [false, "stessa storia"], "da provare con il codice"); assert.deepEqual(how({}, { prs: [60510] }), [false, "stessa storia"], "collegata, ma parla di un altro task"); assert.deepEqual(how({ workItems: [298000] }, {}, { ...pr, workItems: [298000, 298247] }), [false, "stessa storia"]);
  assert.deepEqual(how({ title: "Loader (#298247)" }), [true, "stesso task 298247"]); assert.deepEqual(how({}, { cited: ["fe"] }), [true, "i suoi commit parlano di questo task"]); assert.deepEqual(how({}, { commits: [{ subject: "[PATCH] task #363135 - loader", body: "" }] }), [true, "il task 363135 è scritto nei commit di questa PR"]); assert.deepEqual(how({ title: "Loader", branch: "loader" }, { prs: [60510] }), [true, "collegata allo stesso task su Azure"]);
  assert.equal(how({ title: "Rilascio", branch: "x/2026-12" }, {}, { title: "Altro", branch: "y/2026-12" }), undefined, "un anno non è un task"); assert.deepEqual([...K.ticketsIn([{ subject: "298247: via il campo", body: "vedi AB#12 e versione 2.3.0" }])], [298247, 12]);
  const part = (lines, blast = []) => ({ files: [{ path: "a", group: "logica", lines: lines.map((t, i) => ["+", i + 1, t]) }], scope: { blast } }), be = (...b) => part([], b);
  assert.deepEqual(K.inCommon(be({ dto: "A", field: "type", change: "required" }), part(["type: string", "status"])), [], "una parola che c'è ovunque non prova niente"); assert.deepEqual(K.inCommon(be({ dto: "A", field: "sapCode", change: "new" }), part(["  sapCode: z.string(),"])), ["sapCode"]); assert.deepEqual(K.inCommon(be({ dto: "A", field: "sapCode", change: "new" }), part(["  sapCodeOld: 1"])), []);
  assert.deepEqual(K.inCommon(part(["axios.get(`/api/customers/by-sap/${x}`)"]), be({ endpoint: "GET /api/customers/by-sap/{sap}", change: "new" })), ["/api/customers/by-sap"]);
}

step("PR aperte: il database cambia anche quando lo script è in YAML, dovunque stia");
{
  const at = "src/main/resources/database/ddl/DDL_105_Set_Not_Null_PhysicalAgency_Type_Changelog.yaml", yaml = (changes, more = "") => `databaseChangeLog:\r\n  - changeSet:\r\n      id: DDL_105\r\n      author: m\r\n      changes:\r\n${changes}${more}`;
  const file = (path, more = {}) => ({ path, kind: "new", group: K.groupOf(path), at: 1, lines: [["+", 1, "x"]], ...more }), facts = async (files, now, was = "") => (await K.factsOf({ files, before: async () => was, after: async () => now })).facts.map((x) => `${x.k} ${x.sign} ${x.text}`);
  const must = "        - addNotNullConstraint:\r\n            tableName: PHYSICAL_AGENCY\r\n            columnName: TYPE\r\n", undo = "      rollback:\r\n        - dropNotNullConstraint:\r\n            tableName: PHYSICAL_AGENCY\r\n            columnName: TYPE\r\n", said = ["db ~ PHYSICAL_AGENCY.TYPE diventa obbligatoria"];
  assert.equal(K.groupOf(at), "db"); assert.deepEqual(await facts([file(at)], yaml(must, undo)), said, "e quello che annullerebbe non conta");
  assert.deepEqual(await facts([file(at)], yaml("        - sql:\r\n            sql: |\r\n              ALTER TABLE APP.PHYSICAL_AGENCY\r\n                ALTER COLUMN TYPE SET NOT NULL;\r\n", undo)), said); assert.deepEqual(await facts([file("db/changelog/1.sql")], "--liquibase formatted sql\n--changeset a:1\nALTER TABLE t ALTER COLUMN a SET DATA TYPE varchar(40);\n--rollback ALTER TABLE t DROP COLUMN z;\n"), ["db ~ t.a diventa varchar(40)"]);
  // never silent: not understood, changed, taken away · the list of the scripts says nothing, when they are here
  assert.deepEqual(await facts([file(at)], yaml("        - createSequence:\r\n            sequenceName: S\r\n")), ["db + script DDL_105_Set_Not_Null_PhysicalAgency_Type_Changelog"]); assert.deepEqual(await facts([file(at, { kind: undefined })], yaml(must + must.replace(/TYPE/g, "NAME")), yaml(must)), ["db ~ PHYSICAL_AGENCY.NAME diventa obbligatoria"]); assert.deepEqual(await facts([file("db/changelog/2.yaml", { kind: "gone" })], "", yaml(must)), ["db - script 2"]);
  const master = file("db/changelog/db.changelog-master.yaml", { kind: undefined }); assert.deepEqual(await facts([master], "a: 1"), ["db ~ script db.changelog-master"]); assert.deepEqual((await K.factsOf({ files: [master, file(at)], before: async () => "", after: async (f) => (f === master ? "a: 1" : yaml(must)) })).facts.length, 1);
  assert.deepEqual(["src/main/java/app/LiquibaseConfig.java", "liquibase/application.yml", "CHANGELOG.md", "src/main/resources/data.json", "src/main/resources/ddl_1.xml", "a/b.sql"].map(K.isDbScript), [false, false, false, false, true, true]); assert.deepEqual(await facts([file("src/test/resources/data.sql")], "INSERT INTO t VALUES (1);"), [], "i dati dei test non sono il database");
  assert.equal(K.startFrom({ files: [{ path: at, group: "db", add: 9, del: 0 }] }).files[0].why, "cambia il database"); assert.match(K.startFrom({ files: [{ path: "src/main/java/a/entity/A.java", group: "db", add: 9, del: 0 }] }).files[0].why, /classe legata/);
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

step("PR aperte: da dove parte il branch");
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plan-kit-ramo-")), bare = fs.mkdtempSync(path.join(os.tmpdir(), "plan-kit-ramo-far-")); execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]); let i = 0;
  const g = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(), c = (who) => { fs.writeFileSync(path.join(dir, `f${++i}`), "x"); g("add", "-A"); g("commit", "-qm", `c${i}`, ...(who ? ["--author", `${who} <${who}@x>`] : [])); }; g("init", "-q", "-b", "main"); g("config", "user.email", "io@x"); g("config", "user.name", "io"); g("remote", "add", "origin", bare);
  c(); c(); g("tag", "-a", "v2.3.0", "-m", "x"); g("tag", "build-88"); g("branch", "dal-tag", "v2.3.0"); c(); g("branch", "da-main"); c(); g("switch", "-q", "dal-tag"); c(); g("switch", "-q", "da-main"); c(); g("merge", "-q", "--no-edit", "main"); g("switch", "-qc", "release/2.3", "v2.3.0"); c("luca"); g("tag", "v2.3.1"); g("switch", "-qc", "rimedio"); c(); g("switch", "-qc", "altro", "main"); c("luca"); g("switch", "-qc", "sopra"); c(); g("switch", "-q", "main"); c();
  g("push", "-q", "origin", "--all"); g("push", "-q", "origin", "--tags"); g("fetch", "-q"); g("tag", "-d", "v2.3.1"); // the server knows it, this PC does not
  const from = async (b, to = "main", name = b) => { const o = await K.originOf({ dir }, { head: g("rev-parse", b), to: g("rev-parse", to), branch: name, target: to }); return [K.originWords(o, to).join(" "), K.originNote(o, to)?.title ?? null]; };
  assert.match((await from("dal-tag"))[0], /^Parte dal tag v2\.3\.0: così l'hai creato su questo PC\./); assert.match((await from("dal-tag", "main", "di-un-collega"))[0], /^Parte dal commit dei tag v2\.3\.0 e build-88, che è anche in main\. Nel frattempo main è andato avanti di 3 commit\.$/); assert.equal((await from("dal-tag"))[1], null);
  assert.match((await from("da-main"))[0], /^Parte da main, un commit dopo il tag v2\.3\.0, il .+\. Riallineato a main il .+; da allora main ha un commit in più\.$/, "l'inizio vero, non l'ultimo allineamento");
  assert.deepEqual(await from("rimedio"), ["Parte da release/2.3, dal tag v2.3.1, non da main. Nel frattempo main è andato avanti di 3 commit.", "Arrivano anche i commit di «release/2.3»"]); assert.match((await from("rimedio", "release/2.3"))[0], /^Parte dal commit del tag v2\.3\.1, che è anche in release\/2\.3|^Parte da release\/2\.3, dal commit del tag v2\.3\.1/);
  assert.deepEqual((await from("sopra"))[1], "Arrivano anche i commit di «altro»", "aperto sopra il lavoro di un altro"); assert.equal((await from("altro"))[1], null, "chi parte da qui non conta"); assert.equal((await from("release/2.3"))[1], null, "una versione che rientra in main porta tutto apposta");
  assert.equal(await K.originOf({ dir }, { head: g("rev-parse", "main~1"), to: g("rev-parse", "main"), branch: "x", target: "main" }), null); assert.ok(!g("tag").includes("v2.3.1"), "nessun tag viene scaricato");
}

step("PR aperte: le righe che contano, e quelle che si possono saltare");
{
  const file = (name, minus, plus, more = {}) => { let n = 9; return { path: name, group: K.groupOf(name), add: plus.length, del: minus.length, at: 10, lines: [...minus.map((t) => ["-", null, t]), ...plus.map((t) => ["+", ++n, t])], ...more }; }, one = (...a) => { const f = file(...a); K.weigh([f]); return f; };
  assert.equal(one("a/A.java", ["import a.B;"], ["import a.B;", "import a.C;"]).mech, "Solo import"); assert.equal(one("a/A.java", ["import com.a.Utils;"], ["import com.b.Utils;"]).mech, undefined, "lo stesso nome preso da un'altra parte è un'altra cosa"); assert.equal(one("a/a.ts", [], ["import './polyfill';"]).mech, undefined);
  assert.equal(one("a/A.java", ["foo(a, b);"], ["foo(a,", "    b);"]).mech, "Solo spazi"); assert.equal(one("a/A.java", ['t("a b");'], ['t("ab");']).mech, undefined, "dentro un testo gli spazi contano"); assert.equal(one("a/A.java", [], ["// nota"]).mech, "Solo commenti"); assert.equal(one("a/a.ts", [], ["// eslint-disable-next-line"]).mech, undefined);
  const uses = ["B", "C", "D"].map((x) => file(`a/${x}.java`, ["    return x.pad(v);"], ["    return x.padTen(v);"])), home = file("a/Codes.java", ["    public String pad(String v) {"], ["    public String padTen(String v) {"]); assert.deepEqual(K.weigh([home, ...uses]).renames, [["pad", "padTen"]]); assert.deepEqual([home.mech, uses[0].mech], [undefined, "Solo rinomina da pad a padTen"]);
  const calls = ["B", "C", "D"].map((x) => file(`a/${x}.java`, ["    repo.save(v);"], ["    repo.delete(v);"])); K.weigh(calls); assert.equal(calls[0].mech, undefined, "chiamare un altro metodo non è una rinomina"); const flag = ["B", "C", "D"].map((x) => file(`a/${x}.java`, ["    a(true);"], ["    a(false);"])); K.weigh(flag); assert.equal(flag[0].mech, undefined);
  const body = ["  void m() {", "    int total = compute(first);", "    int second = compute(total);", "    repository.save(second);", "    log.info(total);", "  }"], old = file("a/Old.java", body, [], { kind: "gone" }), now = file("a/New.java", [], body); K.weigh([old, now]); assert.equal(now.mech, "Solo codice spostato da Old.java"); assert.equal(old.mech, undefined, "un file tolto si guarda sempre");
  assert.equal(one("a/A.java", [], ["    public String getSap() {", "        return sap;", "    }", "    public void setSap(String sap) {", "        this.sap = sap;", "    }"]).mech, "Solo get e set"); assert.equal(one("a/A.java", [], ["    public void setSap(String sap) {", "        this.name = sap;", "    }"]).mech, undefined, "un set che scrive un altro campo è un errore da vedere");
  assert.equal(one("db/changelog/1.xml", ["<a  b=\"1\"/>"], ["<a b=\"1\"/>"]).mech, undefined, "gli script contano sempre");
}

step("PR aperte: perché, cosa cambia nel database, cosa era già successo, chi va prima");
{
  const why = (description, task, commits) => { const w = K.whyOf({ pr: { title: "T", description }, task, commits }); return [w.text, w.from]; };
  assert.deepEqual(why("## Cosa\n- [ ] test fatti\nAggiunge il campo.\nServe a non perdere le fatture.", { description: "x" }), ["Serve a non perdere le fatture.", "descrizione"]); assert.deepEqual(why("", { type: "Bug", title: "Si blocca" }), ["Corregge un errore: Si blocca", "task"]); assert.deepEqual(why("Fix", null, [{ subject: "Limite", body: "Perché con mille righe si fermava." }]), ["Perché con mille righe si fermava.", "commit"]);
  assert.deepEqual(K.whyOf({ pr: { title: "Filtro", description: "" }, task: { id: 5, title: "Filtro clienti" } }), { text: null, only: "Filtro clienti" }, "quello che nessuno ha scritto non si inventa"); assert.match(K.whyQuestion({}, { id: 5, title: "Filtro" }), /task #5 c'è solo «Filtro»/);
  const db = (t, f = "a.sql") => K.dbFacts(t, f).map((x) => `${x.sign} ${x.text}`); assert.deepEqual(db("ALTER TABLE crm.t ADD COLUMN a int NOT NULL, ADD b text; UPDATE crm.t SET a = 1; CREATE TABLE x (id int);"), ["+ tabella x", "+ t.a · int, obbligatoria", "+ t.b · text", "~ cambia i dati di t"]); assert.deepEqual(db('<renameColumn tableName="t" oldColumnName="a" newColumnName="b"/><dropColumn tableName="t" columnName="c"/>', "a.xml"), ["~ t.a si chiama b", "- t.c"]);
  assert.deepEqual(K.sistersOf([{ key: "a", id: 1, branch: "feature/802-web" }, { key: "b", id: 2, branch: "x/9" }, { key: "c", id: 3, branch: "main" }], "z", { branch: "feature/801-api" }, { prs: [2], tasks: [800, 801, 802] }).map((x) => [x.id, x.sure]), [[2, true], [1, false]], "un task della stessa storia non basta: deve dirlo il codice"); assert.deepEqual([...K.ticketsOf({ title: "AB#12 e #345", branch: "feature/6789-x", workItems: [1] })], [1, 12, 345, 6789]); const o = { needs: ["a"], gone: [], wants: [], first: "p" }; assert.equal(K.orderWords(o, "Backend", "Frontend"), "Prima il backend, poi il frontend: il nuovo frontend usa «a», che oggi non c'è ancora."); assert.equal(K.orderWords({ needs: [], gone: ["b"], wants: [], first: "c" }, "Backend", "Frontend"), "Prima il frontend, poi il backend: il backend toglie «b», che oggi il frontend usa ancora.");
  const f = { path: "a/S.java", group: "logica", real: 30, add: 30, del: 0 }, st = K.startFrom({ files: [f, { path: "a/B.java", group: "mech", mech: "Solo import", real: 0 }, { path: "a/S.test.ts", group: "test", real: 90, add: 90, del: 0 }], bugs: new Map([["a/S.java", 3]]) }); assert.deepEqual([st.files[0], st.mech], [{ path: "a/S.java", why: "qui ci sono già state 3 correzioni" }, 1]);
  fs.writeFileSync(path.join(root, ".plans", "history.json"), JSON.stringify({ version: 2, builtAt: K.now(), repos: {}, cases: [{ id: "wi:50", ticket: "50", title: "Codice fiscale nella scheda cliente", date: K.now(), kinds: [], repos: ["customer-service"], prs: [], workItem: null, commits: [{ repo: "customer-service", sha: "a".repeat(40), subject: "x", files: [S] }], reviews: [{ repo: "customer-service", file: "CustomerService.java", text: "I vecchi non ce l'hanno." }], fixedBy: [{ title: "Errore al salvataggio", files: ["x"] }] }] }));
  const l = K.lessonsOf(root, { repo: "customer-service", pr: { id: 12, title: "Codice SAP nella scheda cliente", workItems: [77] }, task: { id: 77 }, files: [{ path: S, group: "logica" }] }); assert.deepEqual(l.map((x) => [x.kind, x.ticket]), [["said", "50"], ["fixed", "50"]]); assert.equal(K.lessonsOf(root, { repo: "customer-service", pr: { id: 12, title: "Codice", workItems: [50] }, task: null, files: [{ path: S, group: "logica" }] }).length, 0, "il lavoro stesso non insegna niente"); fs.rmSync(path.join(root, ".plans", "history.json"));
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
