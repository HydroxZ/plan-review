// The rules of the domain found in the code, the similar cases, and the memory that never downloads twice. Imported by e2e.test.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.PLAN_KIT_HOME ??= fs.mkdtempSync(path.join(os.tmpdir(), "plan-kit-home-"));
const K = await import("../lib/index.mjs"), F = await import("../lib/facts.mjs"), { readFile } = await import("../lib/reading.mjs"), step = (t) => console.log("·", t);
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim(), write = (d, f, t) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); };
const J = (text) => F.factsJava(text, "src/main/java/app/X.java").facts, only = (l, k) => l.filter((x) => x.k === k);

step("regole nel Java: il rifiuto, con la sua condizione detta in parole");
{
  const l = J(`package app;
class ContractService {
  static final int MAX_DISCOUNT = 30; static final int PAGE_SIZE = 50;
  // Solo se il contratto è attivo si può rinnovare
  void close(Contract c, User u) {
    if (c.getStatus() == ContractStatus.CLOSED && c != null) {
      throw new BusinessException("Il contratto è già chiuso");
    }
    if (c.getAmount().compareTo(BigDecimal.ZERO) <= 0) throw new BusinessException("contract.amount.positive");
    if (!u.getOffice().equals(c.getOffice()))
      throw new BusinessException(ErrorCode.OTHER_OFFICE);
    try { save(c); } catch (Exception e) { throw new ServiceException("Errore nel salvataggio del contratto", e); }
    repo.findById(1L).orElseThrow(() -> new ContractNotFoundException("Contratto non trovato con questo id"));
    Assert.isTrue(c.getEnd().isAfter(c.getStart()), "La fine deve venire dopo l'inizio");
  }
  boolean canRenew(Contract c) { return c.getStatus() == ContractStatus.ACTIVE && c.getDebt().compareTo(LIMIT) < 0; }
  boolean isSaveButtonEnabled() { return a > 1 && b > 2; }
  private static final Map<S, Set<S>> ALLOWED = Map.of(S.DRAFT, Set.of(S.ACTIVE, S.CANCELLED), S.ACTIVE, Set.of(S.CLOSED));
}`);
  const msg = only(l, "msg"); assert.deepEqual(msg.map((x) => x.t || x.m), ["Il contratto è già chiuso", "contract.amount.positive", "OTHER_OFFICE", "La fine deve venire dopo l'inizio"], "niente errori tecnici, niente «non trovato»");
  assert.equal(msg[0].w, "c.status = CLOSED", "il controllo del null non è la regola"); assert.equal(msg[0].l, 7); assert.equal(msg[0].e, "ContractService"); assert.equal(msg[1].w, "c.amount <= 0"); assert.equal(msg[2].w, "u.office != c.office".replace("!=", "≠")); assert.match(msg[3].w, /non \(?c\.end dopo c\.start/);
  assert.deepEqual(only(l, "const").map((x) => [x.t, x.v]), [["max discount", "30"]], "la pagina di un elenco non è una regola"); assert.deepEqual(only(l, "state").map((x) => [x.v, x.to]), [["DRAFT", ["ACTIVE", "CANCELLED"]], ["ACTIVE", ["CLOSED"]]]);
  assert.deepEqual(only(l, "method").map((x) => [x.t, x.w]), [["can renew", "c.status = ACTIVE e c.debt < LIMIT"]]); assert.deepEqual(only(l, "note").map((x) => x.t), ["Solo se il contratto è attivo si può rinnovare"]);
  const en = F.factsJava(`enum ErrorCode { OTHER_OFFICE("Il contratto è di un altro ufficio"), X("k"); }`, "ErrorCode.java"); assert.equal(en.codes.OTHER_OFFICE, "Il contratto è di un altro ufficio");
  const t = F.factsJava(`class ContractTest { @Test void rejectsAContractThatIsAlreadyClosed() {} @Test void loadsTheList() {} @Test @DisplayName("Non permette sconti oltre il 30%") void x() {} }`, "src/test/java/ContractTest.java").facts; assert.deepEqual(t.map((x) => x.t).sort(), ["Non permette sconti oltre il 30%", "rejects a contract that is already closed"]);
}
step("regole nelle validazioni, nella pagina e nel database");
{
  const l = J(`record ContractDto(@NotBlank(message = "La causale serve sempre") @Size(max = 10) String reason, @Min(1) int days) {}\nclass E { @Column(name = "reason", length = 12, nullable = false) private String reason; void m(@NotNull String p) {} }`), f = only(l, "field");
  assert.deepEqual(f.map((x) => [x.f, x.c, x.v ?? null, x.s ?? "be"]), [["reason", "required", null, "be"], ["reason", "max", "10", "be"], ["days", "from", "1", "be"], ["reason", "required", null, "db"], ["reason", "max", "12", "db"]], "il parametro di un metodo non è un campo"); assert.equal(f[0].t, "La causale serve sempre");
  const T = F.factsTs(`export const contractSchema = z.object({ reason: z.string().min(1, "Scrivi la causale del contratto").max(12), note: z.string().optional() }).refine((v) => v.end > v.start, { message: "La fine deve venire dopo l'inizio" });
export function ContractForm() { return <><Button disabled={contract.status === "CLOSED" || !canEdit}>Rinnova</Button><Button disabled={isLoading}>Salva</Button></>; }`, "src/ContractForm.tsx").facts;
  assert.deepEqual(only(T, "field").map((x) => [x.f, x.c, x.v ?? null]), [["reason", "required", null], ["reason", "max", "12"], ["note", "optional", null]]); const r = only(T, "msg"); assert.equal(r[0].t, "La fine deve venire dopo l'inizio"); assert.equal(r[0].w, "vale solo: v.end > v.start");
  assert.deepEqual(only(T, "ui").map((x) => [x.t, x.w]), [["Rinnova", "contract.status = CLOSED o non canEdit"]], "un pulsante fermo mentre carica non è una regola");
  const S = F.factsSql(`CREATE TABLE crm.contract (id int, discount int CHECK (discount <= 30), UNIQUE (office_id, code));\nCREATE FUNCTION f() ... IF NEW.end_date < NEW.start_date THEN RAISE EXCEPTION 'La fine viene prima dell''inizio'; END IF;\nSIGNAL SQLSTATE '75001' SET MESSAGE_TEXT = 'Un contratto chiuso non si riapre';`, "x.sql").facts;
  assert.deepEqual(S.map((x) => [x.k, x.c ?? null, x.t ?? x.v]), [["field", "check", "discount <= 30"], ["msg", null, "La fine viene prima dell'inizio"], ["msg", null, "Un contratto chiuso non si riapre"], ["field", "unique", "officeId, code"]].map((x) => x), "Postgres e Db2"); assert.equal(S[0].e, "contract"); assert.equal(S[1].w, "NEW.end_date < NEW.start_date");
  const Y = readFile("rules:\n  - id: no-direct-balance\n    languages: [java]\n    message: Il saldo si cambia solo dal servizio dei movimenti\n    pattern: $X.setBalance(...)\n", "semgrep/domain.yml"); assert.deepEqual(Y.r.map((x) => [x.k, x.t]), [["lint", "Il saldo si cambia solo dal servizio dei movimenti"]]);
}
step("un cambiamento che toglie o cambia una regola si vede");
{
  const A = `class S { static final int MAX_DAYS = 30; void m(C c) { if (c.getStatus() == St.CLOSED) throw new E1Exception("Il contratto è già chiuso"); if (c.days() > MAX_DAYS) throw new E1Exception("Troppi giorni di ritardo sul contratto"); } }`, at = (after, before = A) => K.rulesDelta([{ path: "src/main/java/S.java", before, after }]).map((d) => [d.how, d.text, d.was, d.now ?? null]);
  assert.deepEqual(at(A), []); assert.deepEqual(at(A.replace('if (c.getStatus() == St.CLOSED) throw new E1Exception("Il contratto è già chiuso"); ', "")), [["gone", "Il contratto è già chiuso", "c.status = CLOSED", null]]);
  assert.deepEqual(at(A.replace("== St.CLOSED", "== St.SUSPENDED")), [["changed", "Il contratto è già chiuso", "c.status = CLOSED", "c.status = SUSPENDED"]]); assert.deepEqual(at(A.replace("= 30", "= 60")), [["changed", "max days: 30", "max days: 30", "max days: 60"]]);
  const Z = (x) => ({ path: "src/form.ts", before: "const s = z.object({ email: z.string().max(80).nullish() });", after: `const s = z.object({ email: z.string()${x} });` }); assert.deepEqual(K.rulesDelta([Z(".max(80).min(1)")]), [], "da facoltativo a obbligatorio non si perde niente"); assert.equal(K.rulesDelta([Z(".max(20)")])[0].how, "changed");
  assert.deepEqual(at(A.replace("Il contratto è già chiuso", "Questo contratto risulta chiuso")), [], "solo il testo riscritto"); assert.deepEqual(K.rulesDelta([{ path: "src/main/java/S.java", before: A, after: "class S {}" }, { path: "src/main/java/T.java", before: "", after: A.replace("class S", "class T") }]).filter((d) => d.how === "gone"), [], "spostata in un altro file");
}

// ---------- a small workspace: Italian work, English code
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "plan-kit-domain-"))), be = path.join(root, "customer-service"), fe = path.join(root, "web-portal"), P = "src/main/java/com/acme/";
for (const d of [be, fe]) { fs.mkdirSync(d, { recursive: true }); git(d, "init", "-q", "-b", "main"); git(d, "config", "user.email", "t@t"); git(d, "config", "user.name", "t"); }
write(be, "pom.xml", "<project/>"); write(fe, "package.json", '{"name":"web","dependencies":{"react":"18"}}'); const commit = (d, m) => { git(d, "add", "-A"); git(d, "commit", "-qm", m, "--allow-empty"); }; commit(be, "base"); commit(fe, "base");
const cust = (extra = "") => `package com.acme;\nclass CustomerService {\n  void save(Customer c) {\n    if (c.getStatus() == Status.CLOSED) throw new BusinessException("customer.closed");\n    if (c.getVat().length() != 11) throw new BusinessException("La partita IVA ha undici cifre");\n  }\n${extra}}\n`;
write(be, P + "CustomerService.java", cust()); write(be, P + "CustomerDto.java", "record CustomerDto(@NotBlank @Size(max = 10) String vat, String name) {}\n"); write(be, P + "CustomerExport.java", "class CustomerExport { String vat; }\n"); write(be, "src/main/resources/messages_it.properties", "customer.closed=Un cliente chiuso non si può modificare\n"); commit(be, "AB#101 Aggiunta la partita IVA al cliente");
write(fe, "src/customer/CustomerForm.tsx", `const schema = z.object({ vat: z.string().max(12) });\nexport const CustomerForm = () => <Field label={t("customer.vat")} name="vat" />;\n`); write(fe, "src/i18n/it.json", '{"customer":{"vat":"Partita IVA","warehouse":"Magazzino"}}'); commit(fe, "AB#101 Partita IVA nella scheda cliente");
write(be, P + "CustomerService.java", cust("  // vat\n")); commit(be, "Fix partita IVA con gli spazi");
write(be, P + "StockService.java", 'class StockService { void pick(int n) { if (n > 5) throw new BusinessException("Non si prelevano più di cinque pezzi alla volta"); } }\n'); commit(be, "AB#102 Limite di prelievo dal magazzino");
write(be, P + "OrderList.java", "class OrderList { String customer; }\n"); commit(be, "Elenco clienti più veloce");
for (let i = 0; i < 6; i++) { write(be, `docs/n${i}.md`, "x"); commit(be, `Note di rilascio ${i}`); }

step("regole: trovate con parole italiane nel codice inglese, unite tra i livelli, con quello che non coincide");
{
  const r = await K.askReading(root, { text: "Aggiungere la PEC al cliente", want: ["files", "rules"] }); assert.ok(r.rules.some((x) => x.t === "Un cliente chiuso non si può modificare" && x.w === "c.status = CLOSED"), `il testo vero, non la chiave: ${JSON.stringify(r.rules.map((x) => x.t))}`);
  assert.ok(!r.rules.some((x) => /cinque pezzi/.test(x.t)), "il magazzino non c'entra"); assert.match(r.files[0][0], /Customer/);
  const v = await K.askReading(root, { text: "partita IVA cliente", entities: ["Customer"], fields: ["vat"], want: ["rules"] }), f = v.rules.find((x) => x.k === "field"); assert.match(f.differ, /massimo 10 nel backend, 12 nella pagina/); assert.ok(f.where.some((w) => w.side === "fe") && f.where.some((w) => w.side === "be"));
  const again = await K.askReading(root, { text: "cliente", want: ["rules"] }); assert.equal(again.read, 0, "la seconda volta non rilegge i file"); write(be, P + "StockService.java", "class StockService {}\n"); assert.equal((await K.askReading(root, { text: "magazzino", want: ["rules"] })).read, 1, "solo quello cambiato"); git(be, "checkout", "-q", "--", ".");
  assert.equal((await K.askReading(root, { text: "Customer", entities: ["Customer"], want: ["rules"], all: true })).rules.length >= 3, true); const none = await K.askReading(root, { text: "astronave", want: ["rules"] }); assert.equal(none.rules.length, 0); assert.match(K.formatRules(none), /none about this in \d+ files/);
}
step("storico: la seconda volta non rilegge niente, poi solo i commit nuovi");
let h = await K.buildHistory(root, { azure: false }); const first = h.got.commits;
{
  assert.ok(first >= 10); h = await K.buildHistory(root, { azure: false }); assert.equal(h.got.commits, 0); assert.match(K.newsText(h), /niente di nuovo/);
  write(be, P + "InvoiceService.java", "class InvoiceService {}\n"); commit(be, "AB#103 Scadenza delle fatture"); h = await K.buildHistory(root, { azure: false }); assert.equal(h.got.commits, 1); assert.match(K.newsText(h), /Scaricato ora: 1 commit\. Il resto c'era già/);
  fs.rmSync(K.historyFile(root)); h = await K.buildHistory(root, { azure: false }); assert.equal(h.got.commits, 0, "perso l'indice, i commit letti restano"); assert.ok(h.cases.some((c) => c.ticket === "103")); const [a, b] = await Promise.all([K.buildHistory(root, { azure: false }), K.buildHistory(root, { azure: false })]); assert.equal(a.builtAt, b.builtAt, "due richieste insieme: un lavoro solo");
}
step("casi simili: quelli giusti, con il perché, e niente quando non c'è niente");
{
  const s = K.similar(h, { text: "Aggiungere il codice fiscale al cliente accanto alla partita IVA" }); assert.equal(s[0].case.ticket, "101"); assert.equal(s[0].grade, "molto", JSON.stringify([s[0].cover, s[0].hit])); assert.ok(s[0].case.fixedBy.some((f) => /spazi/.test(f.title)), "la correzione arrivata dopo");
  assert.ok(!s.some((x) => /rilascio/.test(x.case.title))); assert.deepEqual(K.similar(h, { text: "Cambiare il logo in alto" }), []);
  assert.equal(K.similar(h, { text: "customer warehouse limit" })[0].case.ticket, "102", "una parola inglese trova quella italiana"); assert.equal(K.similar(h, { text: "Modifica generica", files: ["StockService.java"] })[0].case.ticket, "102", "gli stessi file bastano");
  assert.match(K.formatCases(s), /molto simile[\s\S]*corretto poco dopo: «Fix partita IVA con gli spazi»/);
}
const plan = { id: "900", version: 1, status: "draft", title: "Aggiungere il codice fiscale al cliente accanto alla partita IVA", why: "Serve in fattura", repos: { "customer-service": "customer-service", "web-portal": "web-portal" }, acceptance: [], constraints: [], decisions: [], contracts: [{ id: "C1", kind: "api", title: "Cliente", body: '{ "vat": "...", "fiscalCode": "..." }' }], todos: [{ id: "T1", repo: "customer-service", text: "Codice fiscale nel cliente", allowedFiles: [P + "CustomerDto.java", P + "CustomerService.java"], doneWhen: [] }], history: [{ version: 1, at: K.now(), by: "t", ops: [] }] };
step("un piano: regole e casi accanto, voti che contano anche dopo, gli agenti li ricevono");
{
  K.savePlan(root, plan); const near = await K.aroundPlan(root, "900"); assert.ok(near.domain.rules.some((r) => /cliente chiuso/.test(r.t))); assert.equal(near.sim.cases[0].ticket, "101"); const d = K.planData(root, "900"); assert.ok(d.domain.rules.length && d.similar.cases.length);
  const { found } = K.rulesForUnit(root, plan, "customer-service"); assert.ok(found.some((x) => /Un cliente chiuso.*CustomerService\.java:4/.test(x))); assert.match(K.unitPrompt(plan, "customer-service", ["T1"], { found }), /## Rules already in the code about this[\s\S]*cliente chiuso/);
  const id = near.domain.rules.find((r) => /cliente chiuso/.test(r.t)).id; K.setBusinessRule(root, id, "rejected", { plan: "900" }); assert.ok(!K.rulesForPlan(root, plan).rules.some((r) => r.id === id), "tolta dall'utente"); assert.ok(!(await K.askReading(root, { text: "cliente chiuso", want: ["rules"] })).rules.some((r) => r.id === id), "e non torna nei prossimi piani"); K.setBusinessRule(root, id, "proposed"); K.hideRule(root, "900", id); assert.ok(!K.rulesForPlan(root, plan).rules.some((r) => r.id === id) && K.rulesForPlan(root, { ...plan, id: "none" }) === null); K.updateState(root, "900", (s) => { s.rulesOff = []; }); assert.ok(K.rulesForPlan(root, plan).rules.some((r) => r.id === id));
  const v = K.voteCase(root, plan, "t:101", false); assert.ok(!v.cases.some((c) => c.ticket === "101")); assert.ok(!K.similar(h, { text: plan.title, votes: K.votesOf(root, "901", plan.title) }).some((x) => x.case.ticket === "101" && x.grade === "molto" && x.score > 20)); const up = K.voteCase(root, plan, "t:101", true); assert.equal(up.cases[0].voted, true);
}
step("un passo che toglie una regola: l'agente lo spiega una volta, poi si va avanti e resta scritto");
{
  const p = { ...plan, id: "902", title: "Modificare i clienti chiusi", acceptance: [{ id: "AC1", text: "Si modifica" }], contracts: [], todos: [{ id: "T1", repo: "customer-service", text: "Via il divieto", refs: ["AC1"], allowedFiles: [P + "CustomerService.java"], doneWhen: [{ run: "git diff --check", label: "compila" }] }] }; K.savePlan(root, p); K.approvePlan(root, "902", { problems: K.readiness(K.loadPlan(root, "902"), { approval: false }) });
  const said = [], file = path.join(be, P + "CustomerService.java"), executor = { work: async ({ unit }) => { unit.saw({ tool: "edit", input: { path: file }, status: "running" }); fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/.*Status\.CLOSED.*\n/, "")); said.push(await unit.report({ todo: "T1", status: "done", summary: "fatto" })); said.push(await unit.report({ todo: "T1", status: "done", summary: "lo chiede la richiesta" })); } };
  const ran = await K.runPlan({ root, id: "902", executor }); assert.match(said[0] ?? JSON.stringify([ran, K.loadState(root, "902").todos, K.loadState(root, "902").execution]).slice(0, 1500), /rules that were already in the code:[\s\S]*Un cliente chiuso|customer\.closed/); assert.match(said[1], /T1 passed/); const t = K.loadState(root, "902").todos.T1; assert.equal(t.status, "done"); assert.equal(t.rulesMoved.length, 1); assert.match(K.closingTexts(root, "902").prs["customer-service"].text, /## Regole cambiate\n- Non vale più: /); git(be, "checkout", "-q", "main");
}
step("una pagina con tutte le regole su qualcosa, senza AI");
{
  const r = await K.rulesPage(root, "Customer"); assert.equal(r.id, "regole-customer"); assert.ok(r.n >= 3); const p = K.loadPlan(root, r.id); assert.match(p.look.answer, new RegExp(`Ho trovato ${r.n} regole`)); assert.equal(K.momentOf(p, K.loadState(root, r.id), null), "look"); assert.ok(K.validatePlan(p, root).ok, JSON.stringify(K.validatePlan(p, root))); assert.equal((await K.rulesPage(root, "Customer")).id, r.id, "la stessa pagina, riletta");
  assert.deepEqual(["regole Customer", "le regole di business sulla chiusura del contratto", "regole"].map((t) => K.routePlan(root, t).text), ["Customer", "chiusura del contratto", ""]); assert.equal(K.routePlan(root, "aggiungi le regole di validazione al form").kind, "new");
}
step("calibrare di nuovo: niente da rifare, solo le novità");
{
  assert.equal(K.calibrationState(root).done, false); K.saveStack(root, (await K.scanWorkspace(root)).stack); K.saveTeam(root, { common: ["Testi in italiano"] }); const s = K.calibrationState(root); assert.equal(s.done, true); assert.deepEqual(s.added, []);
  assert.match(await K.refreshCalibration(root), /Era già calibrato[\s\S]*non ho riscaricato nulla[\s\S]*da capo/); const n = path.join(root, "order-service"); fs.mkdirSync(n); git(n, "init", "-q"); write(n, "pom.xml", "<project/>"); assert.deepEqual(K.calibrationState(root).added, ["order-service"]); assert.match(K.calibrationNotes(root), /Sono nuovi solo questi repo: order-service/); fs.rmSync(n, { recursive: true });
  assert.equal(K.keepFresh(root), "", "è fresco: non parte niente"); assert.equal(K.historyBuilding(root), false);
}
fs.rmSync(root, { recursive: true, force: true });
console.log("✓ regole del dominio, casi simili, novità senza riscaricare");
