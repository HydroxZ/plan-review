// The name of the branch from what a plan touches, the works that were there before, everything taken back and put back.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as K from "../lib/index.mjs";

const step = (s) => console.log(`· ${s}`), git = (d, ...a) => execFileSync("git", a, { cwd: d, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (d, f, t) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); }, read = (d, f) => fs.readFileSync(path.join(d, f), "utf8");
function repo(root, name, files) { const d = path.join(root, name); for (const [f, t] of Object.entries(files)) write(d, f, t); git(d, "init", "-q", "-b", "main"); git(d, "config", "user.email", "io@x.it"); git(d, "config", "user.name", "Io"); git(d, "config", "core.autocrlf", "false"); git(d, "add", "-A"); git(d, "commit", "-qm", "inizio"); return d; }
const T = (id, repo, more = {}) => ({ id, repo, text: `Aggiungi ${id}`, refs: ["AC1"], allowedFiles: ["src/**"], doneWhen: [{ run: "node -e 0", label: "ok" }], ...more });
const plan = (id, todos, more = {}) => ({ id, version: 1, title: `Piano ${id}`, why: "y", repos: { be: "be", fe: "fe" }, acceptance: [{ id: "AC1", text: "a" }], constraints: [], decisions: [], contracts: [], todos, ...more });
const put = (root, p) => { write(root, `.plans/${p.id}/plan.json`, JSON.stringify(p)); K.approvePlan(root, p.id); };
const agent = (work, told = []) => ({ work: async ({ unit }) => { told.push(unit.prompt); for (let r = ""; !/Stop now/.test(r);) { const t = unit.currentId; work[t]?.(unit); r = await unit.report({ todo: t, status: "done", summary: "s" }); told.push(r); if (told.length > 40) throw new Error("gira a vuoto"); } } });

{
  step("patch, minor, major: da cosa tocca il piano");
  const lv = (more, r = "be") => { const x = K.levelOf(plan("1", [T("T1", "be", { allowedFiles: ["src/main/java/A.java"] }), T("T2", "fe")], more), r); assert.ok(x.why); return x.level; }, api = (m) => ({ contracts: [{ id: "C", kind: "api", title: "x", body: "GET /x", producer: "T1", ...m }] }), db = (body) => ({ contracts: [{ id: "C", kind: "db", title: "x", producer: "T1", body }] });
  assert.equal(lv(api()), "minor"); assert.equal(lv(api({ breaking: true })), "major"); assert.equal(lv(api({ breaking: true }), "fe"), "minor", "chi lo usa soltanto non rompe nessuno");
  assert.equal(lv(db("- addColumn:\n    tableName: c\n  rollback:\n    - dropColumn:\n        tableName: c\n")), "minor", "il modo di tornare indietro non conta"); assert.equal(lv(db("ALTER TABLE c ADD x INT;\n--rollback ALTER TABLE c DROP COLUMN x;")), "minor"); assert.equal(lv(db("ALTER TABLE c DROP COLUMN x")), "major"); assert.equal(lv(db("- renameColumn:")), "major");
  const ob = (p) => ({ template: { id: "obbligatorieta", params: { direction: "diventa obbligatorio", ...p } } }); assert.equal(lv(ob({})), "major"); assert.equal(lv(ob({ otherClients: "no" })), "minor"); assert.equal(lv(ob({}), "fe"), "minor"); assert.equal(lv(ob({ direction: "diventa facoltativo" })), "minor");
  assert.equal(lv({ title: "Correggi il totale" }), "patch"); assert.equal(lv({ title: "L'email diventa obbligatoria", ...api() }), "major"); assert.equal(lv({ title: "L'email diventa obbligatoria", ...api() }, "fe"), "minor"); assert.equal(K.levelOf(plan("1", [T("T1", "be", { redFirst: { run: "x" } })]), "be").level, "patch");
  assert.equal(K.branchName(K.PATTERN, { id: "4821", level: "major" }), "major/4821"); assert.equal(K.branchName("feature/{id}", { id: "4821", level: "major" }), "feature/4821", "chi ha il suo nome lo tiene");
}

{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "plan-kit-undo-")), be = repo(root, "be", { "src/A.java": "class A {\n  int uno() { return 1; }\n  int due() { return 2; }\n}\n", "altro.txt": "x\n" }), fe = repo(root, "fe", { "src/a.ts": "export const a = 1;\n" });
  const st = (id) => K.loadState(root, id), run = (id, work, told) => K.runPlan({ root, id, executor: agent(work, told) });
  const A1 = "class A {\n  int uno() { return 1; }\n  int due() { return 2; }\n  boolean clienteBloccato(Cliente cliente) { return cliente.scaduto(); }\n}\n";
  step("annulla tutto: tutti i repo, le modifiche dell'utente restano, si può rimettere");
  put(root, plan("4790", [T("T1", "be", { text: "Aggiungi il blocco dei clienti scaduti", refs: ["AC1", "D1"] }), T("T2", "fe", { dependsOn: ["T1"] })], { title: "Blocco clienti", decisions: [{ id: "D1", title: "Chi è scaduto non ordina", status: "approved", covers: [] }] }));
  const one = { T1: () => { write(be, "src/A.java", A1); write(be, "src/Nuovo.java", "class Nuovo {}\n"); }, T2: () => write(fe, "src/a.ts", "export const a = 2;\n") };
  assert.equal((await run("4790", one)).status, "done"); assert.equal(git(be, "branch", "--show-current"), "minor/4790");
  write(be, "altro.txt", "mia\n"); write(be, "src/Mio.java", "class Mio {}\n");
  let p = await K.undoPreview(root, "4790"); assert.deepEqual([p.steps, p.files, p.repos.map((r) => r.files.length), p.stops], [2, 3, [2, 1], []]);
  write(fe, "src/a.ts", "mia\n"); await assert.rejects(K.undoAll(root, "4790"), /modifiche non salvate in src\/a\.ts/); assert.ok(fs.existsSync(path.join(be, "src/Nuovo.java")), "o tutti i repo o nessuno"); git(fe, "checkout", "-q", "src/a.ts");
  await K.undoAll(root, "4790"); assert.ok(!fs.existsSync(path.join(be, "src/Nuovo.java"))); assert.equal(git(be, "diff", "main", "--stat", "--", "src"), ""); assert.equal(read(fe, "src/a.ts"), "export const a = 1;\n");
  assert.equal(git(be, "status", "--porcelain", "-uall"), "M altro.txt\n?? src/Mio.java", "le modifiche mie restano"); assert.equal(st("4790").execution.status, "undone"); assert.equal(K.momentOf(K.loadPlan(root, "4790"), st("4790"), null), "follow"); assert.equal((await K.archive(root))[0].chip, "Annullato"); assert.deepEqual(K.stopsOf(root, K.loadPlan(root, "4790"), st("4790")), []); assert.equal(K.loadOutcome(root, "4790").done.length, 0);
  assert.match(git(be, "stash", "list"), /^stash@\{0\}: On minor\/4790: piano 4790 annullato: Blocco clienti$/); assert.deepEqual(git(be, "stash", "show", "--name-only", "stash@{0}").split("\n"), ["src/A.java", "src/Nuovo.java"], "solo le modifiche del piano, non le mie");
  const copy = path.join(root, "copia"); git(be, "worktree", "add", "-q", "--detach", copy); git(copy, "stash", "apply", "-q"); assert.equal(read(copy, "src/A.java"), A1); assert.ok(fs.existsSync(path.join(copy, "src/Nuovo.java"))); git(be, "worktree", "remove", "--force", copy);
  await assert.rejects(K.undoAll(root, "4790"), /già tutto annullato/);
  await K.redoAll(root, "4790"); assert.equal(read(be, "src/A.java"), A1); assert.equal(st("4790").execution.status, "done"); assert.equal(st("4790").execution.undone, undefined); assert.equal(git(be, "stash", "list"), "", "rimesso il lavoro, la copia non serve"); assert.equal(K.loadOutcome(root, "4790").done.length, 2); await assert.rejects(K.redoAll(root, "4790"), /niente da rimettere/);
  assert.equal((await K.stepDiff(root, "4790", "T1")).files.length, 2, "dopo aver rimesso, il passo mostra ancora cosa ha cambiato");
  step("annulla tutto: in mezzo ci sono passi già annullati, e dopo si riparte da capo");
  fs.rmSync(path.join(be, "src/Mio.java")); await K.undoStep(root, "4790", "T2"); await K.undoAll(root, "4790"); assert.equal(read(fe, "src/a.ts"), "export const a = 1;\n"); assert.equal((await run("4790", one)).status, "done"); assert.equal(st("4790").execution.undone, undefined);
  await K.undoAll(root, "4790"); assert.ok(!fs.existsSync(path.join(be, "src/Nuovo.java"))); await K.redoAll(root, "4790");
  step("annulla tutto: chi ha cambiato le stesse righe dopo non perde niente, in nessun repo");
  write(fe, "src/a.ts", "export const a = 3; // mio\n"); git(fe, "commit", "-qam", "mio"); const heads = [be, fe].map((d) => git(d, "rev-parse", "HEAD"));
  await assert.rejects(K.undoAll(root, "4790"), /stesse righe sono cambiate dopo il piano \(src\/a\.ts\)/); assert.deepEqual([be, fe].map((d) => git(d, "rev-parse", "HEAD")), heads); assert.equal(git(fe, "status", "--porcelain"), ""); assert.equal(git(be, "status", "--porcelain", "-uno"), "M altro.txt"); assert.ok(fs.existsSync(path.join(be, "src/Nuovo.java"))); git(fe, "reset", "-q", "--hard", "HEAD~1");
  git(be, "stash", "-q", "-u"); git(be, "switch", "-q", "main"); assert.match((await K.undoPreview(root, "4790")).stops[0], /è su main: torna su minor\/4790/);
  step("lavoro già unito: non si toglie da qui"); git(be, "merge", "-q", "--ff-only", "minor/4790"); git(be, "switch", "-q", "minor/4790"); await assert.rejects(K.undoAll(root, "4790"), /già unito in main/);
  git(be, "switch", "-q", "main"); git(fe, "switch", "-q", "main"); git(fe, "merge", "-q", "--ff-only", "minor/4790");

  step("i lavori di prima: l'agente li conosce, e non li toglie in silenzio");
  put(root, plan("4821", [T("T1", "be", { text: "Aggiungi il motivo" })])); const told = []; assert.deepEqual(K.beforeOf(root, K.loadPlan(root, "4821")).map((w) => [w.plan, w.open, w.files.length, w.decisions]), [["4790", true, 2, ["Chi è scaduto non ordina"]]]); assert.equal(K.planData(root, "4821").before.length, 1);
  await run("4821", { T1: () => write(be, "src/A.java", "class A {\n  int uno() { return 1; }\n  int due() { return 2; }\n  String motivo() { return null; }\n}\n") }, told);
  assert.match(told[0], /Earlier work in these same files[\s\S]*plan 4790 «Blocco clienti»[\s\S]*Chi è scaduto non ordina/); assert.match(told[1], /takes away lines that an earlier plan added[\s\S]*plan 4790[\s\S]*clienteBloccato/); assert.equal(told.length, 3, "lo chiede una volta sola");
  const w = st("4821").todos.T1.worksMoved; assert.deepEqual(w.map((x) => [x.plan, x.n, x.decision]), [["4790", 1, "Chi è scaduto non ordina"]]); assert.match(K.closingTexts(root, "4821").prs.be.text, /## Lavori di prima toccati\n- Blocco clienti \(piano 4790\): tolta una riga in `A\.java`/);
  step("una riga che cresce o si sposta non è una riga tolta"); await K.undoAll(root, "4821"); const quiet = [];
  await run("4821", { T1: () => write(be, "src/A.java", "class A {\n  boolean clienteBloccato(Cliente cliente, String motivo) { return cliente.scaduto(); }\n  int uno() { return 1; }\n  int due() { return 2; }\n}\n") }, quiet); assert.equal(quiet.length, 2); assert.equal(st("4821").todos.T1.worksMoved, undefined);

  step("un branch dello stesso ticket c'è già: decide l'utente");
  git(be, "switch", "-q", "main"); const far = path.join(root, "far.git"); execFileSync("git", ["init", "-q", "--bare", "-b", "main", far]); git(be, "remote", "add", "origin", far); git(be, "push", "-q", "origin", "main");
  const clone = path.join(root, "..", path.basename(root) + "-marta"); execFileSync("git", ["clone", "-q", far, clone]); git(clone, "switch", "-qc", "feature/5000-sconto"); write(clone, "src/Sconto.java", "class Sconto {}\n"); git(clone, "add", "-A"); git(clone, "-c", "user.name=Marta", "-c", "user.email=m@x.it", "commit", "-qm", "sconto"); git(clone, "push", "-q", "origin", "feature/5000-sconto");
  put(root, plan("5000", [T("T1", "be")])); const five = { T1: () => write(be, "src/B.java", "class B {}\n") }; assert.equal((await run("5000", five)).status, "needs-attention"); assert.equal(git(be, "branch", "--show-current"), "main", "niente si muove prima della risposta");
  const s = K.stopsOf(root, K.loadPlan(root, "5000"), st("5000"))[0]; assert.match(s.text, /^feature\/5000-sconto: un commit, l'ultimo di Marta/); assert.deepEqual(s.choices, ["onit", "apart"]);
  const choose = (choice) => K.updateState(root, "5000", (x) => { x.execution.repos.be = { ...x.execution.repos.be, already: { choice, branch: "feature/5000-sconto" } }; });
  choose("onit"); assert.equal((await run("5000", five)).status, "done"); assert.equal(git(be, "branch", "--show-current"), "feature/5000-sconto"); assert.ok(fs.existsSync(path.join(be, "src/Sconto.java"))); assert.equal(st("5000").execution.repos.be.from, "main");
  await K.undoAll(root, "5000"); assert.ok(fs.existsSync(path.join(be, "src/Sconto.java")), "il lavoro di Marta resta"); assert.ok(!fs.existsSync(path.join(be, "src/B.java")));
  git(be, "switch", "-q", "main"); git(be, "branch", "minor/5001"); write(be, "c.txt", "c"); git(be, "add", "-A"); git(be, "commit", "-qm", "avanti"); put(root, plan("5001", [T("T1", "be")])); await run("5001", five); assert.equal(git(be, "branch", "--show-current"), "minor/5001-2", "un branch vecchio e già unito non si riusa: resterebbe indietro");

  step("il nome dice minor, il codice è major: si dice, e il branch cambia nome");
  git(be, "switch", "-q", "main"); write(be, "src/ClienteDto.java", "public class ClienteDto {\n  private String nome;\n  private String email;\n}\n"); git(be, "add", "-A"); git(be, "commit", "-qm", "dto"); put(root, plan("6000", [T("T1", "be")]));
  await run("6000", { T1: () => write(be, "src/ClienteDto.java", "public class ClienteDto {\n  private String nome;\n}\n") }); assert.deepEqual(st("6000").execution.repos.be.real, { level: "major", why: "ClienteDto non ha più «email»" });
  assert.deepEqual(K.branchesView(root, K.loadPlan(root, "6000"), st("6000")).map((b) => [b.name, b.level, b.made, b.choose]), [["minor/6000", "minor", true, true]]); await K.setLevel(root, "6000", "be", "major"); assert.equal(git(be, "branch", "--show-current"), "major/6000"); assert.equal(st("6000").execution.repos.be.real, undefined);
  await K.undoAll(root, "6000"); assert.match(read(be, "src/ClienteDto.java"), /email/); await K.redoAll(root, "6000"); git(be, "push", "-q", "origin", "major/6000"); assert.equal((await K.undoPreview(root, "6000")).repos[0].pushed, true); await assert.rejects(K.setLevel(root, "6000", "be", "patch"), /già su Azure/);
  fs.rmSync(clone, { recursive: true, force: true }); console.log("✓ branch, lavori di prima, annulla tutto");
}

{
  step("dopo un errore riprende la stessa conversazione: riceve solo cosa è successo, non tutto il passo");
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "plan-kit-again-"))), be = repo(root, "be", { "src/a.txt": "uno\n", "b.txt": "b\n", "check.mjs": "import fs from 'node:fs'; if (/rotto/.test(fs.readFileSync('src/a.txt','utf8'))) { console.error('riga rotta'); process.exit(1); }\n" }), st = () => K.loadState(root, "7000");
  put(root, plan("7000", [T("T1", "be", { text: "Aggiungi la riga", instructions: "ISTRUZIONI LUNGHE", doneWhen: [{ run: "node check.mjs", label: "ok" }] }), T("T2", "be", { dependsOn: ["T1"] })], { repos: { be: "be" } }));
  let n = 0; const got = [], alive = new Set(), go = (...acts) => K.runPlan({ root, id: "7000", executor: { work: async ({ unit }) => { let sid = unit.again; if (sid && !alive.has(sid)) { sid = null; unit.prompt = await unit.fullPrompt(); } sid ??= `s${++n}`; alive.add(sid); unit.sessionID = sid; got.push([sid, unit.prompt]); for (const a of acts) { const r = await a(unit); if (/Stop now/.test(r ?? "")) break; } } } });
  const bad = (u) => { write(be, "src/a.txt", "uno\nrotto\n"); return u.report({ status: "done", summary: "s", premise: { assumed: "x", found: "y" } }); }, last = () => got.at(-1);
  await go(bad, bad, bad); assert.equal(st().todos.T1.status, "failed"); assert.equal(read(be, "src/a.txt"), "uno\n"); assert.match(last()[1], /ISTRUZIONI LUNGHE/);
  write(be, "b.txt", "altri\n"); git(be, "commit", "-qam", "un altro"); K.todoAction(root, "7000", "T1", "retry", { hint: "usa due" });
  let seen; const good = (u) => { seen = read(be, "src/a.txt"); write(be, "src/a.txt", "uno\ndue\n"); return u.report({ status: "done", summary: "s" }); }; const drop = async () => { throw new Error("rete"); };
  await go(good, drop); const [sid, text] = last(); assert.equal(sid, "s1", "la stessa conversazione"); assert.equal(seen, "uno\nrotto\n", "con il lavoro di prima nel repo"); assert.match(text, /^Go on with T1 from where you stopped[\s\S]*src\/a\.txt[\s\S]*someone else in the meantime[^\n]*b\.txt[\s\S]*riga rotta[\s\S]*usa due/); assert.doesNotMatch(text, /ISTRUZIONI LUNGHE|How to work/); assert.ok(text.length < 900, String(text.length));
  step("se si ferma ancora, o non c'è più, o l'utente vuole ricominciare: conversazione nuova");
  assert.equal(st().todos.T2.failure.kind, "error"); assert.equal(st().execution.repos.be.session, undefined, "ripresa e caduta di nuovo: non si insiste"); K.todoAction(root, "7000", "T2", "retry"); await go(drop); assert.equal(last()[0], "s2"); assert.match(last()[1], /How to work/);
  alive.clear(); K.todoAction(root, "7000", "T2", "retry"); await go(drop); assert.equal(last()[0], "s3", "la conversazione non c'è più"); assert.match(last()[1], /How to work/);
  K.todoAction(root, "7000", "T2", "retry", { fresh: true }); await go(drop); assert.equal(last()[0], "s4"); K.patchPlan(root, "7000", [{ op: "set", path: "todos/T2/instructions", value: "altro" }], { by: "user", byUser: true, reason: "x" }); K.todoAction(root, "7000", "T2", "retry"); await go((u) => { write(be, "src/c.txt", "c\n"); return u.report({ status: "done", summary: "s" }); }); assert.equal(last()[0], "s5", "il passo è cambiato: lo rilegge tutto"); assert.equal(st().execution.status, "done");
  console.log("✓ riprende da dove era");
}
