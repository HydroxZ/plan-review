// The questions that are not a change (why a value, how a rule works, an error, a list, a slow query) and the four templates that
// come with a table to check. No AI: a real git workspace, a fake database and a fake Dynatrace behind the real plugin.
//   node opencode/plugins/plan-kit/test/look.test.mjs      (e2e.test.mjs runs it too)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { inflateRawSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import * as K from "../lib/index.mjs";
import plugin from "../index.js";

process.env.PLAN_KIT_HOME ??= fs.mkdtempSync(path.join(os.tmpdir(), "plan-kit-home-"));
const step = (name) => console.log(`· ${name}`), J = "src/main/java/it/acme/customer", F = "src/features/customer";
const git = (dir, ...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
const write = (root, files) => { for (const [f, t] of Object.entries(files)) { const p = path.join(root, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); } };

export const REPOS = {
  "customer-service": {
    "pom.xml": "<project/>\n",
    "src/main/resources/db/changelog/changes/010-status.sql": "ALTER TABLE crm.customer ADD CONSTRAINT ck_status CHECK (status IN ('ACTIVE', 'CLOSED', 'PROSPECT'));\n",
    [J + "/model/CustomerStatus.java"]: "package it.acme.customer.model;\n\npublic enum CustomerStatus {\n    ACTIVE,\n    CLOSED,\n    PROSPECT;\n}\n",
    [J + "/model/Customer.java"]: "package it.acme.customer.model;\n\nimport jakarta.persistence.*;\nimport java.time.LocalDateTime;\n\n@Entity\n@Table(name = \"customer\", schema = \"crm\")\npublic class Customer {\n    @Id\n    private Long id;\n    private String name;\n    @Column(name = \"email\")\n    private String email;\n    @Enumerated(EnumType.STRING)\n    private CustomerStatus status;\n    @Column(name = \"updated_at\")\n    private LocalDateTime updatedAt;\n}\n",
    [J + "/dto/CustomerDto.java"]: "package it.acme.customer.dto;\n\nimport it.acme.customer.model.CustomerStatus;\n\npublic class CustomerDto {\n    private Long id;\n    private String name;\n    private String email;\n    private CustomerStatus status;\n}\n",
    [J + "/assembler/CustomerAssembler.java"]: "package it.acme.customer.assembler;\n\nimport it.acme.customer.dto.CustomerDto;\nimport it.acme.customer.model.Customer;\n\npublic class CustomerAssembler {\n    public CustomerDto toDto(Customer c) {\n        CustomerDto dto = new CustomerDto();\n        dto.setId(c.getId());\n        dto.setEmail(c.getEmail());\n        dto.setStatus(c.getStatus());\n        return dto;\n    }\n}\n",
    [J + "/service/CustomerService.java"]: "package it.acme.customer.service;\n\nimport it.acme.customer.dto.CustomerDto;\nimport it.acme.customer.model.Customer;\nimport it.acme.customer.model.CustomerStatus;\n\npublic class CustomerService {\n    private final CustomerRepository repository;\n\n    public void save(Long id, CustomerDto dto) {\n        Customer customer = repository.findById(id).orElseThrow();\n        customer.setName(dto.getName());\n        customer.setEmail(dto.getEmail().trim());\n        repository.save(customer);\n    }\n\n    public boolean canOrder(Customer c) {\n        switch (c.getStatus()) {\n            case ACTIVE: return true;\n            case CLOSED: return false;\n            case PROSPECT: return false;\n            default: return true;\n        }\n    }\n}\n",
    [J + "/batch/SapImportJob.java"]: "package it.acme.customer.batch;\n\nimport it.acme.customer.model.Customer;\nimport org.springframework.scheduling.annotation.Scheduled;\n\npublic class SapImportJob {\n    private final CustomerRepository repository;\n\n    @Scheduled(cron = \"0 0 2 * * *\")\n    public void run() {\n        for (SapRow row : client.read()) {\n            apply(row);\n        }\n    }\n\n    private void apply(SapRow row) {\n        Customer customer = repository.findBySapCode(row.code());\n        customer.setEmail(row.mail());\n        repository.save(customer);\n    }\n}\n",
    [J + "/web/CustomerController.java"]: "package it.acme.customer.web;\n\nimport it.acme.customer.dto.CustomerDto;\nimport it.acme.customer.service.CustomerService;\n\n@RestController\n@RequestMapping(\"/api/customers\")\npublic class CustomerController {\n    private final CustomerService service;\n\n    @GetMapping(\"/{id}\")\n    public CustomerDto get(@PathVariable Long id) { return null; }\n\n    @PreAuthorize(\"hasAnyRole('ADMIN', 'BACKOFFICE')\")\n    @PutMapping(\"/{id}\")\n    public void put(@PathVariable Long id, @RequestBody CustomerDto dto) {\n        service.save(id, dto);\n    }\n\n    @PreAuthorize(\"hasRole('ADMIN')\")\n    @DeleteMapping(\"/{id}\")\n    public void delete(@PathVariable Long id) { }\n}\n",
  },
  "web-portal": {
    "package.json": "{\"name\":\"web-portal\"}\n", "tsconfig.json": "{\"compilerOptions\":{\"baseUrl\":\"src\"}}\n",
    "src/types/customer.ts": "import { z } from 'zod';\n\nexport const customerSchema = z.object({\n  id: z.number(),\n  name: z.string(),\n  email: z.string().nullish(),\n  status: z.enum(['ACTIVE', 'CLOSED', 'PROSPECT']),\n});\nexport type CustomerDto = z.infer<typeof customerSchema>;\n",
    "src/api/customers.ts": "import axios from 'axios';\nimport { customerSchema } from '../types/customer';\n\nexport const getCustomer = (id: string) => axios.get(`/api/customers/${id}`).then((r) => customerSchema.parse(r.data));\nexport const saveCustomer = (id: string, dto: unknown) => axios.put(`/api/customers/${id}`, dto);\n",
    [F + "/CustomerCard.tsx"]: "import { useEffect, useState } from 'react';\nimport { getCustomer } from '../../api/customers';\n\nexport function CustomerCard({ id }: { id: string }) {\n  const [customer, setCustomer] = useState<any>();\n  useEffect(() => { getCustomer(id).then(setCustomer); }, [id]);\n  return <p>Email: {customer?.email}</p>;\n}\n",
    [F + "/StatusFilter.tsx"]: "const options = [\n  { value: 'ACTIVE', label: 'Attivo' },\n  { value: 'CLOSED', label: 'Chiuso' },\n];\nexport const StatusFilter = () => <Select options={options} />;\n",
    "src/pages/CustomerDetailPage.tsx": "import { CustomerCard } from '../features/customer/CustomerCard';\n\nexport function CustomerDetailPage({ id }: { id: string }) {\n  return <CustomerCard id={id} />;\n}\n",
    "src/routes.tsx": "import { Route } from 'react-router-dom';\nimport { CustomerDetailPage } from './pages/CustomerDetailPage';\n\nexport const routes = <Route path=\"/clienti/:id\" element={<CustomerDetailPage id=\"1\" />} />;\n",
    "src/locales/it.json": "{\n  \"customer\": {\n    \"status\": {\n      \"active\": \"Attivo\",\n      \"closed\": \"Chiuso\",\n      \"prospect\": \"Potenziale\"\n    }\n  }\n}\n",
  },
};

export function workspace({ crlf = false } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "plan-kit-look-")));
  for (const [r, files] of Object.entries(REPOS)) { const dir = path.join(root, r); write(dir, crlf ? Object.fromEntries(Object.entries(files).map(([f, t]) => [f, t.replace(/\n/g, "\r\n")])) : files); for (const c of [["init", "-q", "-b", "main"], ["config", "user.email", "g@acme.it"], ["config", "user.name", "g"], ["config", "core.autocrlf", "false"], ["add", "-A"], ["commit", "-qm", "Email presa da SAP di notte (#4702)"]]) git(dir, ...c); }
  const cs = path.join(root, "customer-service"), service = path.join(cs, J, "service/CustomerService.java"); // the change that brought the error
  fs.writeFileSync(service, fs.readFileSync(service, "utf8").replace("setName(dto.getName())", "setName(dto.getName().trim())")); git(cs, "commit", "-qam", "Spazi tolti da nome ed email del cliente (#4702)");
  const d = JSON.parse(fs.readFileSync(fileURLToPath(new URL("../templates/stack.example.json", import.meta.url)), "utf8")).defaults;
  write(root, { ".plans/stack.json": JSON.stringify({ calibrated: true, repos: { "customer-service": { role: "be", path: "customer-service", be: d.be }, "web-portal": { role: "fe", path: "web-portal", fe: d.fe } } }) });
  return root;
}

const STACK = `2026-12-24 09:11:01,123 ERROR [http-nio-8080-exec-1] i.a.c.w.ErrorHandler - Salvataggio fallito per mario.rossi@acme.it
java.lang.NullPointerException: Cannot invoke "String.trim()" because the return value of "it.acme.customer.dto.CustomerDto.getEmail()" is null
\tat it.acme.customer.service.CustomerService.save(CustomerService.java:13)
\tat it.acme.customer.web.CustomerController.put(CustomerController.java:17)
\tat org.springframework.web.servlet.FrameworkServlet.service(FrameworkServlet.java:885)`;

// ======================= 1. pieces without opencode
step("route: una domanda non è una modifica");
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "plan-kit-route-")), of = (t) => { const r = K.routePlan(root, t); return r.about ?? r.kind; };
  for (const [text, want] of [["perché il cliente 125 ha la email vuota?", "capire"], ["#4821 perché il totale è zero", "capire"], ["come funziona lo sconto", "capire"], ["errore quando salvo un cliente", "errore"], ["c'è questo errore nei log", "errore"], [STACK, "errore"],
    ["mi serve un elenco di clienti senza email", "elenco"], ["estrai le fatture aperte", "elenco"], ["quanti clienti sono sospesi", "elenco"], ["lento l'elenco ordini", "lento"], ["perché la pagina ordini è lenta?", "lento"], ["la ricerca clienti è lenta", "lento"],
    ["Elenco clienti: aggiungi la colonna codice SAP", "new"], ["aggiungi il campo codice SAP", "new"], ["togliere l'errore sul salvataggio", "new"], ["calibra", "calibra"]]) assert.equal(of(text), want, text);
}

step("tabelle: ogni forma in cui risponde un collegamento");
{
  const t = (x) => K.tableOf({ content: [{ type: "text", text: x }] });
  assert.deepEqual(K.tableOf({ output: { columns: [{ name: "a" }, { name: "b" }], rows: [[1, "x"], [2, null]] } }).rows, [{ a: 1, b: "x" }, { a: 2, b: null }]);
  assert.deepEqual(t("[{'a': 1, 'b': None, 'c': Decimal('1.5'), 'f': \"O'Neil\"}]").rows, [{ a: 1, b: null, c: K.tableOf({ content: [{ type: "text", text: "[{'c': Decimal('1.5')}]" }] }).rows[0].c, f: "O'Neil" }]);
  assert.equal(t("| a | b |\n|---|---|\n| 1 | x |\n| 2 | y |").rows.length, 2); assert.equal(t("a,b\n1,x\n2,\"y, z\"").rows[1].b, "y, z"); assert.deepEqual(t("[]").rows, []);
  assert.equal(t("Ecco:\n```json\n[{\"a\": 1}]\n```").rows[0].a, 1); assert.throws(() => t("ERROR: relation \"x\" does not exist"));
}

step("excel: zeri davanti, formule come testo, date del fuso di qui");
{
  const unzip = (b) => { const out = {}; let i = 0; while (b.readUInt32LE(i) === 0x04034b50) { const size = b.readUInt32LE(i + 18), n = b.readUInt16LE(i + 26), x = b.readUInt16LE(i + 28), name = b.toString("utf8", i + 30, i + 30 + n), from = i + 30 + n + x; out[name] = inflateRawSync(b.subarray(from, from + size)).toString("utf8"); i = from + size; } return out; };
  const day = new Date(2026, 0, 1), f = unzip(K.xlsx([{ name: "Clienti: attivi/2026", columns: [{ label: "Codice" }, { label: "Importo", format: "money" }, { label: "Quando", format: "date" }], rows: [["00123", "12.50", day.toISOString()], ["=SOMMA(A1)", null, "2026-01-01"]] }])), s = f["xl/worksheets/sheet1.xml"];
  assert.match(s, /00123/); assert.match(s, /inlineStr|t="s"/); assert.doesNotMatch(s, /<f>/, "una cella che comincia con = resta testo"); assert.match(s, /<v>12\.5<\/v>/);
  assert.equal((s.match(/<v>46023<\/v>/g) ?? []).length, 2, "mezzanotte di qui, scritta in UTC, resta il primo gennaio"); assert.doesNotMatch(f["xl/workbook.xml"], /name="[^"]*[:/]/); assert.match(f["xl/styles.xml"], /cellStyles/);
}

step("log: solo lettura, con un tetto ai GB; persone coperte; errori uguali contati una volta");
{
  for (const q of ["fetch logs", "fetch logs, from:now()-2h", "fetch logs, from:now()-2h, scanLimitGBytes:2", "fetch logs, from:now()-2h, scanLimitGBytes:1.5", "fetch logs, from:now()-2h, scanLimitGBytes:1 | append [fetch logs, from:now()-1d, scanLimitGBytes:1]", "delete logs", ""]) assert.ok(K.dqlProblem(q), q);
  for (const q of [K.errorsQuery({ text: 'a "b"', service: "billing" }), K.errorsQuery({ front: true, text: "x" }), K.errorsQuery({ hours: 0.5 })]) { assert.equal(K.dqlProblem(q), null, q); assert.match(q, /scanLimitGBytes:1\b/, "di base un GB"); }
  assert.match(K.errorsQuery({ hours: 0.5 }), /now\(\)-30m/); assert.deepEqual([undefined, 0, "x", 1, 7.9, 999].map(K.capGB), [1, 1, 1, 1, 7, 50]); assert.equal(K.dqlProblem(K.errorsQuery({ hours: 9999, maxGB: 999 }), { maxGB: 50 }), null);
  assert.match(K.errorsQuery({ text: 'x" | delete', service: "a" }), /x\\"/, "le virgolette del testo non chiudono la query");
  assert.equal(K.sqlCallProblem({ tool: "dynatrace_execute_dql", input: { dqlStatement: "fetch logs, from:now()-2h, scanLimitGBytes:1 | limit 3" } }), null); assert.match(K.sqlCallProblem({ tool: "dynatrace_execute_dql", input: { dqlStatement: "fetch logs, from:now()-2h, scanLimitGBytes:5" } }), /at most 1 /); assert.equal(K.sqlCallProblem({ tool: "dynatrace_execute_dql", input: { dqlStatement: "fetch logs, from:now()-2h, scanLimitGBytes:5" } }, { maxGB: 7 }), null); assert.ok(K.sqlCallProblem({ tool: "dynatrace_execute_dql", input: { dqlStatement: "fetch logs" } }));
  const t = K.tidy("mario.rossi@acme.it 123456789 Bearer abcdefghijkl password=segreta RSSMRA80A01H501U timeout 30000 ms"); assert.doesNotMatch(t, /mario|123456789|abcdefgh|segreta|RSSMRA/); assert.match(t, /30000 ms/);
  const p = K.parseStack(STACK); assert.equal(p.name, "java.lang.NullPointerException"); assert.deepEqual([p.frames[0].line, p.frames[1].line], [13, 17]);
  const c = K.parseStack("it.acme.X: a\n\tat it.acme.A.b(A.java:1)\nCaused by: java.sql.SQLException: b\n\tat it.acme.C.d(C.java:9)"); assert.equal(c.name, "java.sql.SQLException", "conta la causa, non l'involucro"); assert.equal(c.frames[0].line, 9);
  const js = K.parseStack("TypeError: Cannot read properties of undefined (reading 'email')\n    at CustomerCard (webpack:///./src/features/customer/CustomerCard.tsx?:7:30)"); assert.equal(js.frames[0].line, 7);
}

step("query lenta: filtri, collegamenti e ordine letti dalla query");
{
  const [i, c] = K.readQuery("SELECT i.id FROM crm.invoice i JOIN crm.customer c ON c.id = i.customer_id WHERE i.status = 'OPEN' AND i.issued >= '2026-06-01' ORDER BY i.issued DESC").tables;
  assert.deepEqual([i.name, i.eq, i.join, i.range, i.order], ["crm.invoice", ["status"], ["customer_id"], ["issued"], ["issued"]]); assert.deepEqual([c.eq, c.join], [[], ["id"]]);
  assert.deepEqual(K.readQuery("select a.x, b.y from t1 a, t2 as b where a.id = b.aid and a.k in (1,2)").tables.map((t) => [t.name, t.eq, t.join]), [["t1", ["k"], ["id"]], ["t2", [], ["aid"]]]);
}

step("Windows: con le righe finite in CRLF le ricerche trovano le stesse cose");
{
  const [unix, win] = [workspace(), workspace({ crlf: true })]; assert.match(fs.readFileSync(path.join(win, "web-portal/src/types/customer.ts"), "utf8"), /\r\n/);
  for (const [code, args] of [["trace", { dto: "CustomerDto", field: "email" }], ["trace", { text: "Email" }], ["values", { name: "CustomerStatus", add: "SUSPENDED" }], ["roles", { path: "/customers" }]]) { const [a, b] = [K.formatCode(code, await K.askCode(unix, code, args, { wait: 60_000 })), K.formatCode(code, await K.askCode(win, code, args, { wait: 60_000 }))]; assert.ok(a.length > 100, code); assert.equal(b, a, code); }
  const [p] = await K.locate(win, K.parseStack(STACK.replace(/\n/g, "\r\n")).frames); assert.equal(p.line, 13); assert.ok(p.code.every((c) => !c.t.includes("\r")));
}

// ======================= 2. with the plugin, a database and Dynatrace
const root = workspace(), asked = [], tools = {}, hooks = {}, made = []; let cap = 500, short = false;
const people = Array.from({ length: 1240 }, (_, i) => ({ sap_code: String(i + 1).padStart(6, "0"), name: `Persona ${i + 1}`, changed: "2026-12-21 02:00:03" }));
const answer = (sql) => {
  if (/^\s*explain/i.test(sql)) return [{ "QUERY PLAN": [{ Plan: { "Node Type": "Seq Scan", "Schema": "crm", "Relation Name": "invoice", "Plan Rows": 90, "Total Cost": 1858 } }] }];
  if (/pg_indexes|pg_index/i.test(sql)) return [{ table_name: "invoice", index_name: "invoice_pkey", cols: "CREATE UNIQUE INDEX invoice_pkey ON crm.invoice USING btree (id)" }];
  if (/pg_class|reltuples/i.test(sql)) return [{ table_name: "invoice", row_count: 60000 }];
  if (/triggers/i.test(sql)) return [{ name: "trg_customer_audit" }];
  if (/count\(\*\)/i.test(sql)) { const n = /WHERE email = /.test(sql) ? 1 : /WHERE status = /.test(sql) ? 885 : short ? 1300 : people.length; return [{ n }]; }
  if (/FROM crm\.customer WHERE id/i.test(sql)) return /id\D+999\b/.test(sql) ? [] : [{ email: /id\D+125\b/.test(sql) ? null : "mario.rossi@acme.it", status: "CLOSED", updated_at: "2026-12-21T02:00:03" }];
  const from = Number(sql.match(/OFFSET (\d+)/i)?.[1] ?? 0), n = Number(sql.match(/(?:LIMIT|FETCH (?:FIRST|NEXT)) (\d+)/i)?.[1] ?? 1e9); return people.slice(from, from + Math.min(n, cap));
};
const db = { id: "pg_collaudo_query", name: "query", options: { namespace: "pg_collaudo" }, description: "Run a read-only SQL query on PostgreSQL", input: { type: "object", properties: { sql: { type: "string" } } }, execute: async ({ sql }) => { asked.push(sql); return { content: [{ type: "text", text: JSON.stringify(answer(sql)) }] }; } };
const logs = [1, 2, 3].map((i) => ({ timestamp: `2026-12-24T09:1${i}:01Z`, content: STACK.replace("mario.rossi", `persona${i}`), service: "customer-service" })).concat([1, 2].map((i) => ({ timestamp: "2026-12-24T08:00:00Z", content: `2026-12-24 08:00:00 ERROR SapClient - Timeout dopo 30000 ms (richiesta 88123${i}5)`, service: "customer-service" })));
const dt = { id: "dynatrace_execute_dql", name: "execute_dql", options: { namespace: "dynatrace" }, description: "Get data from Grail with DQL", input: { properties: { dqlStatement: { type: "string" }, recordLimit: { type: "number" } } }, execute: async ({ dqlStatement }) => { asked.push(dqlStatement); return { content: [{ type: "text", text: `- **Scanned Bytes:** 1.84 GB (Session total: 1.84 GB)\n\n\`\`\`json\n${JSON.stringify(logs)}\n\`\`\`\n` }] }; } };
const hook = (kind) => async (name, cb) => { hooks[`${kind}.${name}`] = cb; return { dispose: async () => {} }; };
const ctx = {
  location: { directory: root }, options: { port: 7950 + Math.floor(Math.random() * 40), logs: { maxGB: 7 } }, permission: { hook: hook("permission") }, event: { subscribe: () => (async function* () {})() },
  tool: { hook: hook("tool"), transform: async (cb) => { cb({ add: (t) => { tools[t.name] = t; } }); return { dispose: async () => {} }; }, list: async () => [db, dt, ...Object.values(tools).map((t) => ({ ...t, id: t.name }))] },
  session: { hook: hook("session"), create: async (i) => { made.push(i); return { id: `s${made.length}` }; }, prompt: async () => {}, wait: () => new Promise(() => {}), get: async () => null, interrupt: async () => {} },
};
const cleanup = await plugin.setup(ctx), T = async (name, input = {}) => { const r = await tools[name].execute(input, { sessionID: "me", agent: "plan-architect" }); return String(r.content?.[0]?.text ?? r.content ?? r); };
const page = async (id) => { const [, base, token] = (await T("plan_open", { plan: id })).match(/(http:\/\/[^/]+)\/plans\/[^?]+\?t=(\w+)/); return (what, body = {}) => fetch(`${base}/api/plans/${id}/${what}`, { method: "POST", headers: { "content-type": "application/json", "x-plan-token": token, origin: base }, body: JSON.stringify(body) }); };
const onDisk = () => fs.readdirSync(path.join(root, ".plans"), { recursive: true }).map(String).filter((f) => /\.(json|html|md)$/.test(f)).map((f) => fs.readFileSync(path.join(root, ".plans", f), "utf8")).join("\n");

step("perché questo dato: dalla pagina alla colonna, chi lo scrive, cosa c'è davvero");
{
  assert.match(await T("plan_go", { text: "perché il cliente 125 ha la email vuota?" }), /plan_look trace/);
  await T("plan_write", { plan: { id: "5001", title: "Email vuota", repos: { "customer-service": "customer-service", "web-portal": "web-portal" }, look: { kind: "dato", question: "Perché il cliente 125 ha l'email vuota?", db: "postgres" } } });
  const t = await T("plan_look", { plan: "5001", what: "trace", args: { dto: "CustomerDto", field: "email" } });
  for (const rx of [/\/clienti\/:id/, /CustomerCard\.tsx:7/, /GET \/api\/customers\/\{id\}/, /CustomerAssembler\.toDto/, /crm\.customer, colonna email/, /SapImportJob\.apply .*ogni giorno alle 2:00/, /CustomerService\.save .*PUT \/api\/customers\/\{id\}/, /updated_at/]) assert.match(t, rx);
  assert.match(await T("plan_look", { plan: "5001", what: "value", args: { value: "125" } }), /^NULL/); assert.match(await T("plan_look", { plan: "5001", what: "value", args: { value: "999" } }), /No row/);
  const v = await T("plan_look", { plan: "5001", what: "value", args: { value: "126" } }); assert.doesNotMatch(v, /mario|acme/, "all'agente arriva la forma, non il valore"); assert.match(v, /covered/); assert.match(v, /trg_customer_audit/);
  assert.match(await T("plan_look", { plan: "5001", what: "value", args: { value: "126", table: "crm.customer", column: "status", key: "id" } }), /«CLOSED» · 885/, "un valore che hanno in tanti è un codice: si legge");
  await assert.rejects(async () => { const r = await T("plan_look", { plan: "5001", what: "value", args: { value: "1", table: "crm.customer; DROP TABLE x", column: "email", key: "id" } }); if (/non valido/.test(r)) throw new Error(r); });
  await T("plan_look", { plan: "5001", what: "value", args: { value: "126" } }); const api = await page("5001"), shown = await (await api("look/value")).json(); assert.equal(shown.value, "mario.rossi@acme.it", "chi guarda la pagina lo può vedere"); assert.doesNotMatch(onDisk(), /mario\.rossi/, "ma non resta scritto");
  assert.equal(K.momentOf(K.loadPlan(root, "5001"), K.loadState(root, "5001"), K.loadOutcome(root, "5001")), "look"); assert.ok(asked.every((q) => /^\s*(select|explain|with|fetch)/i.test(q)), "solo letture");
  assert.ok(K.validatePlan(K.loadPlan(root, "5001"), root).errors.length === 0); assert.equal((await api("approve", {})).ok, false, "una risposta non si approva");
}

step("errore: dai log alla riga, con l'ultima modifica");
{
  await T("plan_write", { plan: { id: "5002", title: "Errore", repos: { "customer-service": "customer-service" }, look: { kind: "errore", question: "Perché non si salva?" } } });
  const t = await T("plan_look", { plan: "5002", what: "errors", args: { service: "customer", hours: 24 } }); assert.match(t, /5 log lines, 2 different errors, last 24 h, 1\.84 GB/); assert.match(t, /3 times/); assert.match(t, /CustomerService\.java:13 in save · last change .*«Email presa da SAP/); assert.match(t, /30000 ms/); assert.doesNotMatch(t, /persona\d/);
  assert.doesNotMatch(t, /stopped at the cap/); const q = asked.at(-1); assert.equal(K.dqlProblem(q, { maxGB: 7 }), null); assert.match(q, /scanLimitGBytes:\s*7\b/, "il tetto è quello delle impostazioni");
  // An agent that writes its own query meets the same cap; a search that reaches it says it saw only a part
  const byHand = (gb) => hooks["tool.execute.before"]({ id: "c", sessionID: "s", agent: "plan-architect", tool: "dynatrace_execute_dql", input: { dqlStatement: `fetch logs, from:now()-2h, scanLimitGBytes:${gb}` } }); byHand(7); assert.throws(() => byHand(8), /at most 7/);
  const small = await K.findErrors(root, { service: "customer", hours: 24 }, { tools: [dt] }); assert.equal(small.cut, true); assert.match(K.formatLogs(small), /stopped at the cap of 1 GB.*fewer hours/);
  const empty = { ...dt, execute: async () => ({ content: [{ type: "text", text: "- **Scanned Bytes:** 1.00 GB\n\n**Query Results**: (0 records)" }] }) }, none = K.formatLogs(await K.findErrors(root, { hours: 24 }, { tools: [empty] })); assert.match(none, /only a part/); assert.doesNotMatch(none, /No errors found/, "non dire che non c'è niente se ne ha letto un pezzo");
  const said = { ...dt, execute: async () => ({ content: [{ type: "text", text: "Warning: the scan limit was reached, results are partial\n```json\n[]\n```" }] }) }; assert.equal((await K.findErrors(root, {}, { tools: [said] })).cut, true, "anche se il server non dice i GB");
  const g = K.loadState(root, "5002").look.errors.groups[0]; assert.equal(g.places[0].code.find((c) => c.l === 13).t, "    customer.setEmail(dto.getEmail().trim());", "il codice tiene i rientri"); assert.doesNotMatch(onDisk(), /persona\d@/);
  assert.match(await T("plan_look", { plan: "5002", what: "errors", args: { stack: STACK } }), /CustomerController\.java:17 in put/);
  await T("plan_history", {}); assert.match(await T("plan_similar", { plan: "5002" }), /#4702/, "il lavoro già fatto sugli stessi file"); assert.ok(K.loadSimilar(root, "5002").cases.length);
  const n = made.length, go = await (await page("5002"))("agent", { kind: "solve" }); assert.equal(go.ok, true, await go.text()); assert.equal(made.length, n + 1); assert.equal(made.at(-1).agent, "plan-architect", "la risposta diventa un piano da approvare");
}

step("elenco: l'agente vede righe coperte, l'Excel ha quelle vere e tutte");
{
  await T("plan_write", { plan: { id: "5003", title: "Clienti senza email", repos: { "customer-service": "customer-service" }, look: { kind: "elenco", question: "Quali clienti non hanno l'email?" }, extracts: [{ id: "X1", db: "postgres", title: "Clienti senza email", filters: ["Email mancante"], sql: "SELECT c.sap_code, c.name, c.updated_at AS changed FROM crm.customer c WHERE c.email IS NULL ORDER BY c.sap_code", columns: [{ name: "sap_code", label: "Codice SAP", format: "text" }, { name: "name", label: "Cliente" }, { name: "changed", label: "Ultima modifica", format: "datetime" }] }] } });
  const t = await T("plan_look", { plan: "5003", what: "extract" }); assert.match(t, /1240 rows/); assert.doesNotMatch(t, /Persona|000001/);
  const api = await page("5003"), rows = await (await api("look/extract", { args: { id: "X1" } })).json(); assert.equal(rows.rows[0][1], "Persona 1");
  const f = await api("look/excel", { args: { id: "X1" } }); assert.match(f.headers.get("content-type"), /spreadsheet/); const b = Buffer.from(await f.arrayBuffer()); assert.equal(b.readUInt32LE(0), 0x04034b50);
  const n = b.readUInt16LE(26), size = b.readUInt32LE(18); assert.ok(n && size); assert.doesNotMatch(onDisk(), /Persona \d/);
  short = true; const bad = await api("look/excel", { args: { id: "X1" } }); assert.equal(bad.ok, false, "se il collegamento non dà tutte le righe il file non si fa"); short = false;
  assert.ok(K.lookProblems({ look: { kind: "elenco", question: "x" }, extracts: [{ id: "X1", db: "postgres", title: "x", sql: "DELETE FROM a", columns: [{ name: "a", label: "A" }] }] }).length);
}

step("query lenta: come la legge il database e l'indice da provare, senza lanciarla");
{
  await T("plan_write", { plan: { id: "5004", title: "Lenta", repos: { "customer-service": "customer-service" }, look: { kind: "lento", question: "Perché è lento?", db: "postgres" } } });
  const from = asked.length, t = await T("plan_look", { plan: "5004", what: "slow", args: { db: "postgres", sql: "SELECT i.id FROM crm.invoice i WHERE i.status = 'OPEN' ORDER BY i.issued DESC" } }); assert.match(t, /Seq Scan/); assert.match(t, /missing: ix_invoice_status_issued\(status, issued\)/);
  for (const q of asked.slice(from)) if (/FROM crm\.invoice/i.test(q)) { assert.match(q, /^\s*explain/i); assert.doesNotMatch(q, /analyze/i, "EXPLAIN ANALYZE la lancerebbe davvero"); }
}

const R = { beRepo: "customer-service", feRepo: "web-portal" };
step("un valore nuovo: tutti i posti che elencano i valori, nei passi e di nuovo alla fine");
{
  const t = await T("plan_from_template", { template: "stato", id: "5005", params: { ...R, enumName: "CustomerStatus", label: "Stato cliente", value: "SUSPENDED", valueLabel: "Sospeso", screen: "Scheda cliente", effect: "non può fare ordini", dbCheck: "sì", why: "x" } }); assert.match(t, /what: "values"/);
  const v = await T("plan_look", { plan: "5005", what: "values", args: { name: "CustomerStatus", add: "SUSPENDED" } }); for (const f of ["010-status.sql", "CustomerStatus.java", "CustomerService.java", "customer.ts", "it.json", "StatusFilter.tsx"]) assert.ok(v.includes(f), f); assert.match(v, /already without PROSPECT/);
  const todos = K.loadPlan(root, "5005").todos; assert.ok(todos.find((x) => x.repo === "customer-service" && x.read?.some((f) => f.endsWith("CustomerService.java")))); assert.ok(todos.find((x) => x.repo === "web-portal" && x.allowedFiles.includes("src/types/customer.ts")));
  const p = K.loadState(root, "5005").places; assert.ok(p.places.filter((x) => x.sure).every((x) => !x.done)); fs.appendFileSync(path.join(root, "web-portal/src/types/customer.ts"), "// 'SUSPENDED'\n");
  fs.writeFileSync(path.join(root, "web-portal/src/types/customer.ts"), REPOS["web-portal"]["src/types/customer.ts"].replace("'PROSPECT'", "'PROSPECT', 'SUSPENDED'"));
  const again = await T("plan_look", { plan: "5005", what: "values" }); assert.equal(K.loadState(root, "5005").places.places.find((x) => x.file === "src/types/customer.ts").done, true, again); git(path.join(root, "web-portal"), "checkout", "-q", ".");
  const j = await K.blastPlan(root, "5005", { timeoutMs: 60_000 }), e = j.targets.find((x) => x.name === "CustomerStatus"), of = (n) => e.points.find((x) => x.name === n)?.status;
  assert.equal(of("CustomerDto"), "same", "chi ha solo un campo di quel tipo non cambia"); assert.notEqual(of("CustomerService") ?? "in", "same", "chi sceglie per valore invece sì");
}

step("un calcolo: i casi diventano la regola, e senza casi non si parte");
{
  await T("plan_from_template", { template: "calcolo", id: "5006", params: { ...R, name: "Sconto", entity: "Order", now: "5% sopra 1.000 €", after: "7% sopra 1.000 €", why: "x" } }); const no = await (await page("5006"))("approve", {}); assert.equal(no.ok, false, "senza casi non si approva"); assert.match(await no.text(), /almeno due casi/);
  await T("plan_patch", { plan: "5006", reason: "casi", ops: [{ op: "set", path: "cases/inputs", value: ["Importo"] }, { op: "set", path: "cases/rows", value: [{ id: "K1", in: ["1.000,00 €"], before: "0%", after: "0%" }, { id: "K2", in: ["1.000,01 €"], before: "5%", after: "7%" }] }] });
  const plan = K.loadPlan(root, "5006"); assert.deepEqual(K.gridProblems(plan), []); assert.match(K.casesText(plan.cases), /1\.000,01 € \| 5% \| 7%/);
  const be = plan.todos.find((x) => x.repo === "customer-service"); assert.match(K.unitPrompt(plan, "customer-service", [be.id]), /1\.000,01 €/, "chi scrive il codice riceve i casi");
}

step("un permesso: la griglia dice chi può, oggi e dopo");
{
  await T("plan_from_template", { template: "permesso", id: "5007", params: { ...R, role: "BACKOFFICE", action: "eliminare un cliente", entity: "Customer", screen: "Scheda cliente", why: "x" } });
  const t = await T("plan_look", { plan: "5007", what: "roles", args: { path: "/customers" } }); assert.match(t, /PUT \/api\/customers\/\{id\} → ADMIN, BACKOFFICE/); assert.match(t, /DELETE \/api\/customers\/\{id\} → ADMIN ·/); assert.match(t, /GET \/api\/customers\/\{id\} → no rule found/);
  await T("plan_patch", { plan: "5007", reason: "griglia", ops: [{ op: "set", path: "roles/roles", value: ["ADMIN", "BACKOFFICE"] }, { op: "set", path: "roles/rows", value: [{ id: "P1", action: "Eliminare un cliente", api: "DELETE /api/customers/{id}", before: ["ADMIN"], after: ["ADMIN", "BACKOFFICE"] }] }] });
  assert.match(K.rolesText(K.loadPlan(root, "5007").roles), /ADMIN → ADMIN, BACKOFFICE/); const bad = await T("plan_patch", { plan: "5007", reason: "x", ops: [{ op: "set", path: "roles/rows", value: [{ id: "P1", action: "x", before: ["ADMIN"], after: ["NESSUNO"] }] }] }).catch((e) => e.message); assert.match(bad, /NESSUNO/);
}

step("una colonna: schizzo dell'elenco e passi");
{
  await T("plan_from_template", { template: "colonna", id: "5008", params: { ...R, screen: "Elenco clienti", entity: "Customer", field: "sapCode", label: "Codice SAP", what: "colonna e filtro", sortable: "sì", inExport: "sì", why: "x" } });
  const list = K.screensOf(K.loadPlan(root, "5008"))[0].items.find((x) => x.kind === "list"); assert.ok(list.columns.some((c) => /Codice SAP/.test(c.label ?? c) && (c.state ?? "new") === "new"), JSON.stringify(list)); assert.ok(K.loadPlan(root, "5008").acceptance.some((a) => /export/i.test(a.text)));
}

step("token: ogni agente vede solo gli strumenti che usa");
{
  const see = async (agent, sessionID = "x") => { const e = { agent, sessionID, tools: Object.fromEntries(["read", ...Object.keys(tools)].map((n) => [n, {}])) }; await hooks["session.context"](e); return Object.keys(e.tools); };
  assert.deepEqual(await see("plan-worker"), ["read", "plan_report", "plan_file"]); assert.deepEqual((await see("plan-sketch")).slice(1), ["plan_show"]); assert.ok((await see("plan-checker")).length <= 4);
  const a = await see("plan-architect"); assert.ok(a.includes("plan_write") && a.includes("plan_look") && !a.includes("plan_calibrate")); assert.ok((await see("build", "altra")).length <= 5, "chi non usa i piani non li paga");
  assert.ok(Object.values(tools).every((t) => t.options?.codemode === false)); assert.match(await T("plan_format", { topic: "data" }), /rules/);
  const size = (names) => names.filter((n) => tools[n]).reduce((s, n) => s + JSON.stringify({ d: tools[n].description, i: tools[n].input }).length, 0); console.log("  strumenti di chi scrive codice:", Math.round(size(await see("plan-worker")) / 3.6), "token su", Math.round(size(Object.keys(tools)) / 3.6)); assert.ok(size(await see("plan-worker")) * 5 < size(Object.keys(tools)));
}
await cleanup?.();
console.log("✓ domande, errori, elenchi, query lente, quattro template, token");
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(0);
