// Good habits asked for by code: first the test that shows the bug, no easier tests, another way after two equal failures,
// the fact a pull request stands on, a note written twice that becomes a rule.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as K from "../lib/index.mjs";

const step = (s) => console.log(`· ${s}`), tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `pk-${p}-`)));
const put = (dir, files) => { for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); } };
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

step("test addolciti: tolti, spenti, con meno verifiche; rinominati e raccolti in uno no");
{
  const T = "src/test/java/it/acme/CustomerServiceTest.java", J = (...m) => `package it.acme;\n\nclass CustomerServiceTest {\n${m.join("\n")}\n}\n`, m = (n, ...b) => `    @Test\n    void ${n}() {\n${b.map((x) => `        ${x}`).join("\n")}\n    }`;
  const one = (was, is, p = T) => K.easier([{ path: p, was, is }]).map((x) => [x.how, x.test ?? x.text, x.was, x.now]);
  const a = m("rejectsEmptyEmail", "assertThrows(X.class, () -> s.save(dto));", "verify(repo, never()).save(any());"), b = m("saves", 'assertEquals("a", s.get());');
  assert.deepEqual(one(J(a, b), J(b)), [["gone", "rejectsEmptyEmail", 2, undefined]]);
  assert.deepEqual(one(J(a, b), J(a.replace("    @Test", "    @Disabled(\"poi\")\n    @Test"), b)), [["off", '@Disabled("poi")', undefined, undefined]]);
  assert.deepEqual(one(J(a, b), J(m("rejectsEmptyEmail", "assertThrows(X.class, () -> s.save(dto));"), b)), [["less", "rejectsEmptyEmail", 2, 1]]);
  assert.deepEqual(one(J(a, b), J(a, m("saves", "assertNotNull(s.get());"))), [["less", "saves", 1, 0]], "assertNotNull al posto del valore");
  assert.deepEqual(one(J(a, b), J(a.replace("rejectsEmptyEmail", "rejectsAnEmptyEmail"), b)), [], "un nome nuovo");
  assert.deepEqual(one(J(a, b), J(`    @ParameterizedTest\n    @MethodSource("cases")\n    void email(String v) {\n        assertEquals(1, v);\n    }`)), [], "più test diventati uno con i casi");
  assert.deepEqual(one(J(a, b), J(m("rejectsEmptyEmail", "refused(dto);"), b, "    void refused(Dto d) {\n        assertThrows(X.class, () -> s.save(d));\n        verify(repo, never()).save(any());\n    }")), [], "le verifiche spostate in un metodo");
  assert.deepEqual(K.easier([{ path: T, was: J(a), is: "" }, { path: "src/main/java/it/acme/CustomerService.java", was: "class CustomerService {}", is: "" }]), [], "tolta anche la classe che provava");
  assert.deepEqual(one(J(a, b), J(a, b, m("altro", "assertTrue(x);"))), []);
  const F = "src/CustomerForm.test.tsx", x = "it('mostra l\\'errore', () => {\n  expect(screen.getByText('Obbligatoria')).toBeInTheDocument();\n  expect(save).toHaveBeenCalledTimes(0);\n});\n", y = "test.each([1, 2])('caso %s', (n) => {\n  expect(n).toEqual(n);\n});\n";
  assert.equal(one(x + y, y, F)[0][0], "gone"); assert.equal(one(x + y, x.replace("it(", "it.skip(") + y, F)[0][0], "off"); assert.deepEqual(one(x, x + "test('nuovo', () => {\n  test.skip(!process.env.URL, 'serve il server');\n  expect(1).toBe(1);\n});\n", F), [], "saltato a condizione non è spento");
  assert.deepEqual(one("const a = 1;\n", "// eslint-disable-next-line no-console\nconst a = 1; // NOSONAR\n", "src/a.ts").map((r) => r[1]), ["eslint-disable-next-line", "NOSONAR"]);
}

const W = (js) => `node -e "${js}"`; // one line for sh and for cmd
const world = (name, todo, more = {}) => {
  const root = tmp(name), dir = path.join(root, "app"); put(dir, { "src/Service.js": "exports.max = 10;\n", "test/Service.test.js": "it('dieci', () => { expect(max).toBe(10); expect(min).toBe(1); });\n" });
  // A pretend vitest: it fails with the words of the real one while the code does not hold what the test wants.
  put(dir, { "node_modules/.bin/vitest.js": `const fs=require("fs"),t=fs.readdirSync("test").map((f)=>[f,fs.readFileSync("test/"+f,"utf8")]),c=fs.readFileSync("src/Service.js","utf8");let bad="";for(const [f,x] of t){for(const m of x.matchAll(/it\\('([^']+)'[^]*?toBe\\((\\d+)\\)/g))if(!c.includes("max = "+m[2]))bad+=" FAIL  test/"+f+" > "+m[1]+"\\nAssertionError: expected 10 to be "+m[2]+" // Object.is equality\\n ❯ test/"+f+":1:20\\n\\n"}process.stdout.write(bad+(bad?"\\n Test Files  1 failed\\n":" ok\\n"));process.exit(bad?1:0)`, "node_modules/.bin/vitest": '#!/bin/sh\nexec node "$(dirname "$0")/vitest.js" "$@"\n', "node_modules/.bin/vitest.cmd": '@node "%~dp0vitest.js" %*\r\n', ".gitignore": "node_modules\n" }); fs.chmodSync(path.join(dir, "node_modules/.bin/vitest"), 0o755);
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.email", "t@t.it"); git(dir, "config", "user.name", "t"); git(dir, "add", "."); git(dir, "commit", "-qm", "inizio");
  const plan = { id: "7", version: 1, title: "Il massimo è 20", why: "x", repos: { app: "app" }, acceptance: [{ id: "AC1", text: "va" }], constraints: [], decisions: [], contracts: [], todos: [{ id: "T1", repo: "app", text: "Il massimo", refs: ["AC1"], allowedFiles: ["src/**", "test/**"], doneWhen: [{ run: "npx vitest run", label: "test" }], ...todo }], ...more };
  K.savePlan(root, plan); K.approvePlan(root, "7", { problems: K.readiness(K.loadPlan(root, "7"), { approval: false }) }); return { root, dir, T1: () => K.loadState(root, "7").todos.T1 };
};
const run = async (w, ...reports) => { const said = []; await K.runPlan({ root: w.root, id: "7", executor: { work: async ({ unit }) => { for (const r of reports) { if (unit.finished) break; said.push(await unit.report({ todo: "T1", status: "done", summary: "s", ...r })); } } } }); return said; };
const TEST = { file: "test/bug.test.js", text: "it('venti', () => { expect(max).toBe(20); });\n" }, OLD = { file: "test/Service.test.js", old: "toBe(10)", new: "toBe(20)" }, FIX = { file: "src/Service.js", old: "max = 10", new: "max = 20" };

step("bug: prima il test da solo, che deve fallire; poi la correzione");
{
  const w = world("rosso", { redFirst: true }); assert.match(K.stepText(K.buildPacket(K.loadPlan(w.root, "7"), "T1")), /ONLY the test that shows it/);
  const said = await run(w, { edits: [TEST, FIX] }, { edits: [{ ...TEST, text: "it('dieci', () => { expect(max).toBe(10); });\n" }] }, { edits: [{ file: TEST.file, old: "toBe(10)", new: "toBe(20)" }] }, { edits: [FIX, OLD] });
  assert.match(said[0], /First the test alone/); assert.match(said[1], /passes on today's code/); assert.match(said[2], /Good: the test fails[\s\S]*expected 10 to be 20/); assert.match(said[3], /T1 passed/);
  const t = w.T1(); assert.equal(t.status, "done"); assert.deepEqual(t.red.tests, ["dieci"]); assert.match(t.red.why, /expected 10 to be 20/); assert.equal(git(w.dir, "log", "--oneline", "feature/7").split("\n").length, 2, "un commit solo");
  assert.ok(K.loadFeed(w.root, "7", "T1").some((e) => e.red && e.status === "ok"));
  const v = world("rosso2", { redFirst: true }), s2 = await run(v, { edits: [TEST] }, { edits: [FIX, OLD, { file: TEST.file, old: "expect(max).toBe(20);", new: "" }] }); assert.match(s2[1], /Test non addolciti[\s\S]*venti/, "il test del bug non si svuota dopo");
}
step("bug: se il test non lo mostra decide l'utente");
{
  const w = world("rosso3", { redFirst: true }), same = { edits: [{ ...TEST, text: "it('dieci', () => { expect(max).toBe(10); });\n" }] }; await run(w, same, { edits: [] }, { edits: [] }); assert.equal(w.T1().failure.kind, "red");
  const stop = K.stopsOf(w.root, K.loadPlan(w.root, "7"), K.loadState(w.root, "7"))[0]; assert.match(stop.title, /il bug non si vede/); assert.ok(stop.choices.includes("nored")); K.todoAction(w.root, "7", "T1", "retry", { nored: true });
  const said = await run(w, { edits: [FIX, OLD, { file: TEST.file, remove: true }] }); assert.match(said[0], /T1 passed/);
  assert.ok(!K.validatePlan({ ...K.loadPlan(w.root, "7"), todos: [{ ...K.loadPlan(w.root, "7").todos[0], redFirst: true, doneWhen: [{ run: "git diff --check" }] }] }).ok);
}
step("un test tolto per passare: il passo non passa, e l'utente può dire che va bene");
{
  const w = world("facile"), soft = { edits: [FIX, { file: "test/Service.test.js", text: "it('dieci', () => {});\n" }] }, said = await run(w, soft, { edits: [] }, { edits: [], premise: { assumed: "a", found: "b" } });
  assert.match(said[0], /Test non addolciti[\s\S]*never made easier/); const t = w.T1(); assert.equal(t.failure.kind, "tests"); const stop = K.stopsOf(w.root, K.loadPlan(w.root, "7"), K.loadState(w.root, "7"))[0]; assert.match(stop.title, /rende i test più facili/); assert.ok(stop.choices.includes("tests"));
  K.todoAction(w.root, "7", "T1", "retry", { tests: true }); assert.match((await run(w, { edits: [] }))[0], /T1 passed/);
  const q = world("muto"), s = await run(q, { edits: [OLD, { file: "src/Service.js", old: "max = 10", new: "max = 20; // eslint-disable-line" }] }); assert.match(s[0], /T1 passed/); assert.equal(q.T1().quiet[0].text, "eslint-disable-line", "al primo colpo passa, ma resta scritto");
}
step("due tentativi fermati dallo stesso motivo: prima cosa davano per scontato");
{
  const w = world("strada"), said = await run(w, { edits: [OLD] }, { edits: [{ file: "src/Service.js", old: "max = 10", new: "max = 12" }] }, { edits: [{ file: "src/Service.js", old: "max = 12", new: "max = 20" }] }, { edits: [{ file: "src/Service.js", old: "max = 12", new: "max = 20" }], premise: { assumed: "Che il valore arrivasse da fuori", found: "È scritto in Service.js" } });
  assert.doesNotMatch(said[0], /took for granted/); assert.match(said[1], /Two tries stopped for the same reason/); assert.match(said[2], /Nothing was checked\. First premise/); assert.match(said[3], /T1 passed/); assert.equal(w.T1().turn.found, "È scritto in Service.js"); assert.ok(K.loadFeed(w.root, "7", "T1").some((e) => e.kind === "turn" && /da fuori/.test(e.assumed)));
  assert.ok(K.sameCause(["a|1|x"], ["a|1|x"])); assert.ok(!K.sameCause(["a", "b", "c", "d", "e"], ["a"]), "da cinque errori a uno: va avanti"); assert.ok(!K.sameCause(["a"], ["b"]));
}
step("la stessa nota in due PR: riconosciuta, e la regola va provata sul codice sbagliato vero");
{
  const root = tmp("ripete"), dir = path.join(root, "app"), F = "src/main/java/it/acme/S.java", BAD = (n) => `package it.acme;\n\nclass S {\n    void a(Dto dto) {\n        repo.save(dto.get${n}().trim());\n    }\n}\n`, heads = [];
  put(dir, { "a.txt": "a" }); git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.email", "t@t.it"); git(dir, "config", "user.name", "t"); for (const n of ["Email", "Name"]) { put(dir, { [F]: BAD(n) }); git(dir, "add", "."); git(dir, "commit", "-qm", n); heads.push(git(dir, "rev-parse", "HEAD")); }
  const note = (id, w, more = {}) => ({ id, by: "agent", kind: "fix", status: "keep", title: `${w} può essere null e trim() va in errore`, text: `Se manca ${w} il salvataggio si rompe`, comment: "Controlliamo null prima di trim()", file: F, line: 5, code: `repo.save(dto.get${w}().trim());`, ...more });
  const pr = (id, i, notes) => ({ repo: "app", id, head: heads[i], at: `2026-12-2${i}T00:00:00Z`, notes }), A = pr(1, 0, [note("A1", "Email"), note("A2", "x", { title: "Manca il permesso", text: "Chiunque può chiamarla" })]), B = pr(2, 1, [note("B1", "Name")]);
  for (const r of [A, B]) put(root, { [`.plans/prs/app-${r.id}/review.json`]: JSON.stringify(r) });
  const rep = K.repeatsOf(root, "prs/app-2", B); assert.equal(rep.length, 1); assert.deepEqual(rep[0].seen.map((s) => s.pr), [2, 1]); assert.equal(K.repeatsOf(root, "prs/app-1", { ...A, notes: [A.notes[1]] }).length, 0); assert.equal(K.repeatsOf(root, "prs/app-2", { ...B, notes: [{ ...B.notes[0], status: "open" }] }).length, 0, "solo quelle tenute");
  assert.match(await K.rulePrompt(dir, B, B.notes[0], rep[0].seen), /pull request 2 · src\/main[\s\S]*5 {9}repo\.save\(dto\.getName\(\)\.trim\(\)\);[\s\S]*pull request 1/);
  const seen = rep[0].seen, good = "class Good {\n    void a(Dto dto) {\n        if (dto.getName() != null) {\n            repo.save(dto.getName().strip());\n        }\n    }\n}\n", yml = (p) => `- id: trim-senza-null\n  languages: [java]\n  severity: WARNING\n  message: Controlla null prima di trim()\n  pattern: ${p}`;
  await assert.rejects(K.savePrRule(root, dir, { repo: "app", rule: { title: "x", config: "niente" }, seen }), /it must start with/);
  if (await K.semgrepReady()) {
    await assert.rejects(K.savePrRule(root, dir, { repo: "app", rule: { title: "Niente trim su un getter", config: yml("$D.getName().trim()"), good }, seen }), /pull request 1, .*finds nothing/); await assert.rejects(K.savePrRule(root, dir, { repo: "app", rule: { title: "x", config: yml("repo.save(...)"), good }, seen }), /right version/); await assert.rejects(K.savePrRule(root, dir, { repo: "app", rule: { title: "x", config: "- id: a\n  languages: [java]\n  message: x\n  severity: WARNING", good }, seen }), /does not accept/);
    assert.match(await K.savePrRule(root, dir, { repo: "app", rule: { title: "Niente trim su un getter", config: yml("$D.$G().trim()"), good }, seen }), /the rule holds/); const [r] = K.loadPrRules(root); assert.deepEqual([r.proof.tried, r.proof.quiet, r.proof.found.map((x) => x.ok), r.today.n], [true, true, [true, true], 1]); assert.equal(K.repeatsOf(root, "prs/app-2", B)[0].rule, r.id);
    const files = [{ path: F, group: "logica", lines: [["+", 5, "        repo.save(dto.getName().trim());"]] }]; assert.deepEqual(await K.rulesOnPr(root, "app", files, async () => BAD("Name")), [], "spenta non parla"); K.setPrRule(root, r.id, "on"); const hit = await K.rulesOnPr(root, "app", files, async () => BAD("Name")); assert.deepEqual([hit[0].file, hit[0].line], [F, 5]); assert.deepEqual(await K.rulesOnPr(root, "app", [{ ...files[0], lines: [["+", 1, "package it.acme;"]] }], async () => BAD("Name")), [], "solo sulle righe nuove");
  } else { console.log("  (semgrep non c'è: la prova della regola è saltata)"); assert.match(await K.savePrRule(root, dir, { repo: "app", rule: { title: "Niente trim", config: yml("$D.$G().trim()"), good }, seen }), /Saved/); assert.equal(K.loadPrRules(root)[0].proof.tried, false); }
}
console.log("✓ buone abitudini: prima il bug, test veri, cambio strada, note che diventano regole");
