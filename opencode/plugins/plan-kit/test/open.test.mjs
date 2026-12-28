// The page without opencode: opened by itself, taken over when opencode starts, closed when nobody uses it.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as K from "../lib/index.mjs";

process.env.PLAN_KIT_HOME ??= fs.mkdtempSync(path.join(os.tmpdir(), "plan-kit-home-"));
const step = (s) => console.log(`· ${s}`), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), until = async (f, what) => { for (let i = 0; i < 200; i++) { const v = await f(); if (v) return v; await sleep(50); } assert.fail(what); };
const root = fs.mkdtempSync(path.join(os.tmpdir(), "plan kit aperta ")), port = 8300 + Math.floor(Math.random() * 400); fs.mkdirSync(path.join(root, ".plans", "prs"), { recursive: true }); fs.writeFileSync(path.join(root, ".plans", "config.json"), JSON.stringify({ port }));
fs.writeFileSync(path.join(root, ".plans", "prs", "elenco.json"), JSON.stringify({ at: "2026-12-28T10:00:00Z", list: [{ key: "prs/a-1", id: 1, title: "Una PR", group: "you", repo: "a" }] }));
const token = K.pageKey(root), shown = [], show = async (u) => { shown.push(u); return true; };

step("la pagina si apre anche a opencode chiuso, con piani e PR già lette, sempre allo stesso indirizzo");
const a = await K.openPage(root, { show }); assert.equal(a.agents, false); assert.equal(a.url, `http://127.0.0.1:${port}/?t=${token}`); const home = await (await fetch(a.url)).text(); assert.match(home, /Una PR/);
const b = await K.openPage(root, { show, page: "prs" }); assert.equal(b.url, `http://127.0.0.1:${port}/prs?t=${token}`, "la seconda volta usa quella che c'è"); assert.equal(shown.length, 2);
assert.equal((await fetch(`http://127.0.0.1:${port}/api/hello`)).status, 401, "senza chiave non si sa nemmeno che c'è"); assert.equal(await K.askToLeave(port, "sbagliata"), false);

step("quando parte opencode prende lui l'indirizzo; un altro opencode invece non lo toglie a nessuno");
const agent = { azure: () => null }, s = await K.startServer({ root, port, token, agent, blast: false }); assert.equal(s.port, port); assert.deepEqual(await K.findPage(port, token), { port, agents: true });
const s2 = await K.startServer({ root, port, token, agent, blast: false }); assert.notEqual(s2.port, port); await s2.close(); assert.equal((await K.openPage(root, { show })).agents, true); await s.close();

step("da sola si chiude quando nessuno la guarda");
let left = false; await K.startServer({ root, port, token, blast: false, idleMs: 200, onLeave: () => { left = true; } }); await until(() => left, "si chiude"); assert.equal(await K.findPage(port, token), null);

step("l'icona per Windows: percorsi con gli spazi, e dentro .opencode se la cartella è un repo");
assert.match(K.launcher(), /^@echo off\r\n[\s\S]*node "%~dp0\.opencode\\plugins\\plan-kit\\bin\\plan\.mjs" open --root "%~dp0\."\r\n/); assert.match(K.launcher({ up: true }), /node "%~dp0plugins\\plan-kit\\bin\\plan\.mjs" open --root "%~dp0\.\."/);
console.log("✓ aprire la pagina senza opencode");
