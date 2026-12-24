// The clean-up scripts on a real PostgreSQL, in memory. Not part of the plugin and needs PGlite (npm i @electric-sql/pglite anywhere):
//   node test/dml-postgres.mjs <folder with node_modules>
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { dataProblems, dataScripts, readCounts } from "../lib/dml.mjs";
import { readOnlyProblem, rowsOf } from "../lib/db.mjs";

const { PGlite } = await import(pathToFileURL(createRequire(path.resolve(process.argv[2] ?? ".", "x.js")).resolve("@electric-sql/pglite")).href);
const db = new PGlite(), run = (sql) => db.exec(sql), rows = async (sql) => (await db.query(sql)).rows;
await run(`CREATE SCHEMA crm; CREATE TABLE crm.customer (id bigint PRIMARY KEY, email varchar(100), status char(1), country text, lang text);
INSERT INTO crm.customer VALUES (1,' Mario@ACME.it','A','IT','it'), (2,'info@bianchi,it','A','IT','it'), (3,'n/a','A','IT','it'), (4,'ok@ok.it','A','IT','it'), (5,'senza','A','IT','it'),
  (6,' X@Y.it ','X','IT','it'), (7,'a@b.it ','A','Italia',NULL), (8,NULL,'A','Francia','fr'), (9,' O''Neil,x@A.it','A','IT','it')`);
const all = () => rows("SELECT id, email, country, lang FROM crm.customer ORDER BY id"), before = await all();
const count = async (plan, b) => {
  const sql = dataScripts(plan, b).cerca, list = (await run(sql)).at(-1).rows, pasted = readCounts(b, list.map((r) => `${r.regola}\t${r.righe}\t${r.esempio ?? ""}`).join("\n"));
  assert.equal(readOnlyProblem(sql.replace(/^SET.*$/m, "")), null); assert.deepEqual(rowsOf(b, { output: list }), pasted, "incollato o letto dal database, è lo stesso conteggio"); return pasted;
};
const b = { id: "B1", db: "postgres", table: "crm.customer", key: ["id"], only: "status <> 'X'", rules: [
  { id: "R1", text: "spazi e maiuscole", column: "email", fix: ["trim", "lower"] }, { id: "R2", text: "virgola", column: "email", fix: "replace", from: ",", to: "." },
  { id: "R3", text: "finti", column: "email", fix: "clear", values: ["n/a", "-"] }, { id: "R4", text: "paese", column: "country", fix: "map", values: { Italia: "IT", Francia: "FR" } },
  { id: "R5", text: "lingua", column: "lang", fix: "fill", value: "it", where: "lang IS NULL AND country = 'Italia'" }], leave: [{ id: "L1", text: "manca la chiocciola", column: "email", where: "email NOT LIKE '%@%'" }] };
const plan = { id: "4907", data: [b] }; assert.deepEqual(dataProblems(plan), []);
const c = await count(plan, b); assert.deepEqual([c.found, c.total, c.rows.L1.n, c.rows.R5.n], [6, 9, 1, 1]);

const stops = async (sql, why) => { await assert.rejects(run(sql), why); await run("ROLLBACK").catch(() => {}); assert.deepEqual(await all(), before, "non resta niente a metà"); assert.equal((await rows("SELECT to_regclass('crm.bonifica_4907_b1') x"))[0].x, null); };
await stops(dataScripts(plan, b).correggi, /Piu di 0 righe/);
await stops(dataScripts(plan, b, { max: c.found - 1 }).correggi, /Piu di 5 righe/);
await stops(dataScripts(plan, { ...b, leave: [], rules: [{ id: "R1", text: "x", column: "email", fix: "custom", where: "email LIKE '%@%'", expr: "email || ''" }] }, { max: 99 }).correggi, /Restano righe sbagliate/);

const s = dataScripts(plan, b, { max: c.found }); await run(s.correggi); let now = await all();
assert.deepEqual(now.map((r) => r.email), ["mario@acme.it", "info@bianchi.it", null, "ok@ok.it", "senza", " X@Y.it ", "a@b.it", null, "o'neil.x@a.it"]);
assert.deepEqual([now[6].country, now[6].lang, now[7].country], ["IT", "it", "FR"], "una regola guarda la riga com'era all'inizio");
assert.deepEqual((await run(s.verifica)).at(-1).rows.map((r) => Number(r.righe)), [0, 6]);
await assert.rejects(run(s.correggi), /already exists/); await run("ROLLBACK");
await run("UPDATE crm.customer SET email = 'nuova@acme.it' WHERE id = 1"); await run(s["torna-indietro"]); now = await all();
assert.equal(now[0].email, "nuova@acme.it", "chi è cambiato dopo resta com'è"); assert.deepEqual(now.slice(1), before.slice(1));
for (const q of Object.values(s.elenco)) await run(q);

// Two rules on one column: the second does not undo the first, and sees what the first left
const d = { id: "B2", db: "postgres", table: "crm.customer", key: ["id"], rules: [{ id: "R1", text: "a", column: "lang", fix: "fill", value: "it", where: "lang IS NULL AND country = 'IT'" }, { id: "R2", text: "b", column: "lang", fix: "fill", value: "en" },
  { id: "R3", text: "c", column: "email", fix: ["trim", "lower"] }, { id: "R4", text: "d", column: "email", fix: "clear", values: ["n/a"] }] };
await run("UPDATE crm.customer SET lang = NULL WHERE id IN (1, 7); UPDATE crm.customer SET email = ' N/A ' WHERE id = 4");
await run(dataScripts({ id: "49" }, d, { max: (await count({ id: "49" }, d)).found }).correggi); now = await all(); assert.deepEqual([now[0].lang, now[6].lang, now[3].email], ["it", "en", null]);

// Key of two columns, quoted names, quotes and accents in the values
await run(`CREATE TABLE righe ("Ordine" int, riga int, nota text, PRIMARY KEY ("Ordine", riga)); INSERT INTO righe VALUES (1,1,'dell''ordine '), (1,2,'ok'), (2,1,NULL)`);
const e = { id: "B3", db: "postgres", table: "righe", key: ['"Ordine"', "riga"], rules: [{ id: "R1", text: "a", column: "nota", fix: "replace", from: "l'o", to: "l’o" }, { id: "R2", text: "b", column: "nota", fix: "trim" }] }, note = async () => (await rows("SELECT nota FROM righe ORDER BY 1")).map((r) => r.nota);
const f = dataScripts({ id: "a-b" }, e, { max: (await count({ id: "a-b" }, e)).found }); await run(f.correggi); assert.ok((await note()).includes("dell’ordine")); await run(f["torna-indietro"]); assert.ok((await note()).includes("dell'ordine "));
console.log("✓ script di bonifica su PostgreSQL");
