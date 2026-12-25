// From the output of a check to the reason why it failed: file, line, message, and nothing else.
// The same message in many places is said once. What no reader below knows is shortened, never lost: noise out, the end kept.
//   cleanErrors(output, { dir, mine, allowed }) → { groups: [{ msg, code, tests, diff, at: [{ f, l, src, out }] }], n, more } or { rest: "…" }
//   errorsText(clean, { lang }) → the text for the agent ("en") or for the page ("it")
import fs from "node:fs";
import path from "node:path";
import { clip, matchesAny } from "./util.mjs";

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;
// No colours; of a line written over itself (progress bars) only the last version.
const plain = (s) => { const t = String(s ?? "").replace(ANSI, "").replace(/\r+\n/g, "\n"); return t.includes("\r") ? t.split("\n").map((l) => l.slice(l.lastIndexOf("\r") + 1)).join("\n") : t; };
const one = (s, max = 420) => clip(String(s).replace(/\s+/g, " ").trim(), max);

// ---------- where: every tool writes paths in its own way (/C:/x, C:\x, file:///x, from the root or not)
function places(dir, mine) {
  const slash = (p) => String(p).replace(/\\/g, "/").replace(/^file:\/\/\/?(?=[A-Za-z]:|\/)/, "").replace(/^\/(?=[A-Za-z]:\/)/, "").replace(/^\.\//, ""), home = slash(dir ?? "").replace(/\/$/, "");
  const rel = (p) => {
    const s = slash(p), win = /^[A-Za-z]:\//.test(s), under = home && (win ? s.toLowerCase().startsWith(home.toLowerCase() + "/") : s.startsWith(home + "/"));
    return under ? s.slice(home.length + 1) : (win || s.startsWith("/") ? mine.find((f) => s.endsWith("/" + f)) : null) ?? s;
  };
  // it.acme.CustomerService + CustomerService.java → its path in the repo, or null
  let modules, seen = new Map();
  const java = (cls, file) => {
    const pkg = cls.split("$")[0].split(".").slice(0, -1).join("/"), end = `${pkg ? `${pkg}/` : ""}${file ?? `${cls.split("$")[0].split(".").at(-1)}.java`}`; if (seen.has(end)) return seen.get(end);
    modules ??= [...new Set(["", ...mine.map((f) => f.match(/^(.*?\/)src\//)?.[1] ?? "").filter(Boolean), ...subdirs(dir)])];
    let hit = mine.find((f) => f.endsWith("/" + end)) ?? null;
    if (!hit) out: for (const m of modules) for (const s of ["src/main/java/", "src/test/java/", "src/it/java/", "src/integrationTest/java/", "src/main/kotlin/", "src/test/kotlin/"]) if (fs.existsSync(path.join(dir, m + s + end))) { hit = m + s + end; break out; }
    seen.set(end, hit); return hit;
  };
  return { rel, java };
}
const subdirs = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !/^(\.|node_modules$|target$|build$|src$)/.test(e.name)).slice(0, 60).map((e) => `${e.name}/`); } catch { return []; } };

// ---------- a Java exception: the last cause is the reason, the first line of our own code is the place
const FRAME = /^\s*at (?:[\w.-]+(?:@[\w.-]+)?\/)?((?:[\w$]+\.)*[\w$]+)\.[\w$<>]+\((?:([\w$]+\.(?:java|kt|groovy)):(\d+)|[^)]*)\)/;
const THROWN = /^(Caused by: )?(?:Exception in thread "[^"]*" )?((?:[a-z_]\w*\.)+[A-Z][\w$]*)(?::(?: (.*)|$)|$)/;
const LIBRARY = /^(java|javax|jakarta|jdk|sun|com\.sun|org\.(springframework|junit|mockito|assertj|opentest4j|hamcrest|hibernate|apache|gradle|postgresql|slf4j|aspectj|codehaus|liquibase|testng|testcontainers|h2|flywaydb|jboss|glassfish|yaml|mapstruct|objenesis|instancio)|com\.(fasterxml|zaxxer|ibm\.db2|google|github|jayway|tngtech|intellij)|net\.bytebuddy|io\.(netty|micrometer|restassured|swagger|vavr)|reactor|kotlin|kotlinx|lombok|ch\.qos|liquibase|worker\.org\.gradle)\./;
const LOG = /^\s*(\d{4}-\d\d-\d\d[T ]\d\d:|\d\d:\d\d:\d\d[.,]\d{3}|\[?(INFO|DEBUG|WARN(ING)?|ERROR|TRACE)\]?\b|-{8,}|={8,}|Tests run:|Running [\w.]+$|Results ?:)/;
function thrown(lines) {
  const parts = []; let cur = null, aside = false, over = false;
  for (const l of lines) {
    if (/^\s*Suppressed: /.test(l)) { aside = true; continue; }
    const f = l.match(FRAME); if (f) { if (cur && !aside) cur.at.push({ cls: f[1], file: f[2], l: Number(f[3]) || null }); continue; }
    if (/^\s*\.\.\. \d+ /.test(l)) continue;
    const h = l.match(THROWN);
    if (h && (h[1] || !cur || cur.at.length)) { aside = over = false; cur = { cls: h[2], msg: h[3] ? [h[3]] : [], at: [] }; parts.push(cur); } else if (cur && !cur.at.length && !aside && !over) { if (LOG.test(l) || cur.msg.length > 14) over = true; else cur.msg.push(l); }
  }
  if (!parts.length) return null;
  const root = parts.at(-1), own = (x) => x.file && !LIBRARY.test(x.cls), frames = [...root.at.filter(own), ...parts.slice(0, -1).reverse().flatMap((p) => p.at.filter(own))], say = one(root.msg.join(" ")), name = root.cls.split(".").at(-1);
  return { name, msg: /AssertionFailedError$|AssertionError$|ComparisonFailure$/.test(name) && say ? say : `${name}${say ? `: ${say}` : ""}`, frames, all: parts.map((p) => p.cls).join(" ") };
}
const CONTEXT = /Failed to load ApplicationContext|ApplicationContext failure threshold/;

// ---------- the readers. Each one takes the lines it knows; add({ f, l, msg, code, test, diff })
const READERS = [
  function tsc(L, { rel, add }) {
    for (let i = 0; i < L.length; i++) {
      const m = L[i].match(/^(\S.*?)\((\d+),\d+\): error (TS\d+): (.*)$/) ?? L[i].match(/^\s*(\S.*?):(\d+):\d+ - error (TS\d+): (.*)$/), g = !m && L[i].match(/^error (TS\d+): (.*)$/); if (!m && !g) continue;
      let deep = ""; for (let j = i + 1; j < L.length && /^\s{2,}\S/.test(L[j]) && !/:\d+:\d+(\s|$)/.test(L[j]); j++) deep = L[j].trim(); // the last of the nested lines says what is really missing
      const msg = one(g ? g[2] : m[4], 260); add(g ? { code: g[1], msg } : { f: rel(m[1]), l: Number(m[2]), code: m[3], msg: deep ? `${clip(msg, 200)} → ${one(deep, 260)}` : msg });
    }
  },
  function eslint(L, { rel, add }) {
    let file = null; const strict = /ESLint found too many warnings/.test(L.join("\n")) && !L.some((l) => /^\s+\d+:\d+\s+error\s/.test(l));
    for (const [i, l] of L.entries()) {
      if (/^\S.*\.\w+$/.test(l) && /^\s+\d+:\d+\s+(error|warning)\s/.test(L[i + 1] ?? "")) { file = rel(l.trim()); continue; }
      const m = file && l.match(/^\s+(\d+):(\d+)\s+(error|warning)\s+(.*?)(?:\s{2,}(\S+))?\s*$/); if (m && (m[3] === "error" || strict)) add({ f: file, l: Number(m[1]), code: m[5], msg: one(m[4], 260) });
    }
  },
  function prettier(L, { rel, add }) { if (L.some((l) => /Code style issues/.test(l))) for (const l of L) { const m = l.match(/^\[warn\] (\S.*\.\w+)$/); if (m) add({ f: rel(m[1]), msg: "Prettier: formato da sistemare", code: "prettier" }); } },
  // Vitest: "FAIL file > suite > name", the message, then "❯ file:line:col"
  function vitest(L, { rel, add }) {
    if (L.some((l) => /^\s{2}● /.test(l))) return;
    for (let i = 0; i < L.length; i++) {
      const h = L[i].match(/^\s*(?:FAIL\s+)(?:\|[^|]*\|\s*)?(\S.*?\.[cm]?[jt]sx?)(?:\s+\[.*\])?(?:\s+>\s+(.*?))?\s*$/), wild = !h && /^⎯+ (Unhandled|Uncaught)/.test(L[i].trim()); if (!h && !wild) continue;
      const B = []; for (i++; i < L.length && !/^\s*⎯{3,}/.test(L[i]) && !/^\s*FAIL\s/.test(L[i]) && !/^\s*Test Files\s/.test(L[i]); i++) B.push(L[i]); i--;
      while (B.length && !B[0].trim()) B.shift(); if (!B.length) { if (h) (L.twins ??= []).push(h); continue; } // the same error for more tests: their names first, the error once
      const spot = B.map((l) => l.match(/^\s*(?:❯|>|›|→|at)\s+(?:.*?[\s(])?((?:[A-Za-z]:)?[^\s:()]+\.\w+):(\d+):\d+\)?\s*$/)).filter((m) => m && !/node_modules/.test(m[1])).map((m) => ({ f: rel(m[1]), l: Number(m[2]) }));
      const cut = B.findIndex((l, k) => k && (/^\s*(❯|at)\s/.test(l) || /^\s*(- Expected|Expected:|Ignored nodes|Here are the accessible roles|\s*\d+\|)/.test(l))), msg = one((cut < 0 ? B : B.slice(0, cut)).filter((l) => l.trim()).slice(0, 6).join(" ").replace(/^AssertionError: /, "").replace(/ \/\/ Object\.is equality$/, ""));
      if (/^Vitest caught /.test(msg)) continue; const test = h ? [rel(h[1].split(/\s{2,}/).at(-1)), h[2]?.replace(/ > /g, " › ")] : null, diff = changes(B); for (const t of [...(L.twins ?? []).map((x) => [rel(x[1]), x[2]?.replace(/ > /g, " › ")]), test]) if (t || wild) add({ ...(spot.find((s) => s.f !== t?.[0]) && spot[0] ? spot[0] : spot[0] ?? { f: t?.[0] }), via: spot.find((s) => s.f === t?.[0] && s !== spot[0]), msg, test: t?.[1], diff });
      L.twins = null;
    }
  },
  // Jest: "● suite › name", the message, the code, then "at … (file:line:col)"
  function jest(L, { rel, add }) {
    let file = null;
    for (let i = 0; i < L.length; i++) {
      const f = L[i].match(/^\s*FAIL\s+(?:.*\s)?(\S+\.[cm]?[jt]sx?)(?:\s+\(.*\))?\s*$/); if (f) { file = rel(f[1]); continue; }
      const h = L[i].match(/^\s{2}● (.+)$/); if (!h || /^(Console$|Validation |Deprecation |Cannot log after)/.test(h[1])) continue;
      const B = []; for (i++; i < L.length && !/^\s{2}● /.test(L[i]) && !/^(\s*(FAIL|PASS)\s|Test Suites: |Summary of all failing)/.test(L[i]); i++) B.push(L[i]); i--;
      const spot = B.map((l) => l.match(/^\s+at (?:.*?\()?((?:[A-Za-z]:)?[^\s:()]+\.\w+):(\d+):\d+\)?$/)).filter((m) => m && !/node_modules|^node:|^internal\//.test(m[1])).map((m) => ({ f: rel(m[1]), l: Number(m[2]) }));
      const cut = B.findIndex((l) => /^\s+(>\s*)?\d+ \||^\s+at |^\s+(- Expected|Ignored nodes|Here are the accessible roles)/.test(l)), msg = one((cut < 0 ? B : B.slice(0, cut)).filter((l) => l.trim()).slice(0, 8).join(" ").replace(/ \/\/ (Object\.is|deep) equality/, ""));
      if (!/error TS\d+/.test(msg) && (file || spot.length)) add({ ...(spot[0] ?? { f: file }), via: spot.find((s) => s.f === file && s !== spot[0]), msg, test: /^Test suite failed to run$/.test(h[1]) ? undefined : h[1], diff: changes(B) });
    }
  },
  function playwright(L, { rel, add }) {
    for (let i = 0; i < L.length; i++) {
      const h = L[i].match(/^\s+\d+\) (?:\[[^\]]*\] › )?(\S+?\.[cm]?[jt]sx?):(\d+):\d+ › (.+?)[\s─]*$/); if (!h) continue; const B = []; for (i++; i < L.length && !/^\s+\d+\) /.test(L[i]) && !/^\s+\d+ (failed|passed|flaky)/.test(L[i]); i++) B.push(L[i]); i--;
      const s = B.map((l) => l.match(/^\s+at (?:.*?\()?((?:[A-Za-z]:)?[^\s:()]+\.\w+):(\d+):\d+\)?$/)).find((m) => m && !/node_modules/.test(m[1])), cut = B.findIndex((l) => /^\s+(>\s*)?\d+ \||^\s+at |^\s+(Call log|attachment #)/.test(l)); add({ f: rel(s?.[1] ?? h[1]), l: Number(s?.[2] ?? h[2]), test: h[3], msg: one((cut < 0 ? B : B.slice(0, cut)).filter((l) => l.trim()).slice(0, 7).join(" ").replace(/^Error: /, "")) });
    }
  },
  // Checkstyle through Maven, in its two forms; before the compiler, which looks alike
  function checkstyle(L, { rel, add }) {
    const all = L.map((x, i) => (/^\[(ERROR|WARN)/.test(x) && /^\s{2,}\S/.test(L[i + 1] ?? "") ? `${x} ${L[i + 1].trim()}` : x)).map((l) => l.match(/^\[(ERROR|WARN(?:ING)?)\]\s+(\S.*?\.\w+):\[(\d+)(?:,\d+)?\] \(\w+\) (\w+): (.*)$/) ?? (l.match(/^\[(ERROR|WARN(?:ING)?)\]\s+(\S.*?\.\w+):(\d+)(?::\d+)?: (.*?) \[(\w+)\]$/)?.map((x, i, a) => [a[0], a[1], a[2], a[3], a[5], a[4]][i]))).filter(Boolean), hard = all.some((m) => m[1] === "ERROR");
    for (const m of all) if (!hard || m[1] === "ERROR") { add({ f: rel(m[2]), l: Number(m[3]), code: m[4], msg: one(m[5], 260) }); L.seen.add(m[0]); }
  },
  // javac: by Maven "[ERROR] /x/A.java:[12,8] message", by Gradle and by itself "/x/A.java:12: error: message". Maven says each one twice, once without the details
  function javac(L, { rel, add }) {
    const all = new Map();
    for (let i = 0; i < L.length; i++) {
      if (L.seen.has(L[i])) continue; const m = L[i].match(/^(?:\[ERROR\]\s+)?(\S.*?\.(?:java|kt|groovy)):\[(\d+),\d+\] (.*)$/) ?? L[i].match(/^(\S.*?\.java):(\d+): (?:error|errore): (.*)$/) ?? L[i].match(/^e: (?:file:\/\/)?(\S+?\.kt):(\d+):\d+:? (.*)$/); if (!m) continue;
      const more = {}, near = []; for (let j = i + 1; j < L.length && j < i + 14 && !/\.(java|kt|groovy):\[?\d+/.test(L[j]); j++) { const l = L[j].replace(/^\[ERROR\]/, ""), x = l.match(/^\s*(symbol|location|required|found|reason)\s*:\s*(.*)$/), c = l.match(/^\s+(?:constructor|method) (?:\S+\.)?(\w+\([^)]*\)) is not applicable/); if (x) more[x[1]] ??= x[2].trim().replace(/\s+/g, " "); if (c && near.length < 3) near.push(c[1]); const k = l.match(/^\s+(class file for \S+ not found)/); if (k) more.file = k[1]; }
      const msg = one(m[3].replace(/^error: /, "").replace(/> Task .*$/, "")), loc = more.location, said = more.symbol ? `${msg}: ${more.symbol}${loc && !/^class /.test(loc) ? ` (${loc})` : ""}` : more.required ? `${msg.replace(/;$/, "")}: required ${more.required}, found ${more.found}` : near.length ? `${msg}; there is ${near.join(", ")}` : more.file ? `${msg}: ${more.file}` : msg;
      const f = rel(m[1]), k = `${f}|${m[2]}|${msg}`, old = all.get(k) ?? []; if (said === msg ? old.length : old.includes(said)) continue; all.set(k, [...old.filter((x) => x !== msg), said]);
    }
    for (const [k, list] of all) { const [f, l] = k.split("|"); for (const msg of list) add({ f, l: Number(l), msg }); }
  },
  // JUnit through Surefire and Failsafe: one block per test, "<<< ERROR!" then the exception
  function surefire(L, { java, add }) {
    const down = startup(L), done = new Set();
    for (let i = 0; i < L.length; i++) {
      const set = L[i].match(/^(?:\[ERROR\]\s+)?Tests run: .*<<< (?:FAILURE|ERROR)!\s+--? in (\S+)/); if (set) { L.cls = set[1]; continue; }
      const h = L[i].match(/^(?:\[ERROR\]\s+)?(\S.*?)\s+(?:-- )?Time elapsed: .*<<< (FAILURE|ERROR)!\s*$/); if (!h || /^Tests run:/.test(h[1])) continue;
      const old = h[1].match(/^(.*)\(([\w.$]+)\)$/), full = !old && (h[1].match(/^((?:[a-z_]\w*\.)*[A-Z][\w$]*)(?:\.(.*))?$/) ?? h[1].match(/((?:[a-z_]\w*\.)+[A-Z][\w$]*)(?:\.(.*))?$/)), cls = old ? old[2] : full ? full[1] : L.cls ?? "", name = old ? old[1] : full ? full[2] : h[1];
      const B = []; for (i++; i < L.length && !/^\[(ERROR|INFO|WARNING)\]|<<< (FAILURE|ERROR)!|^Tests run: |^Results ?:|^Running [\w.]+$/.test(L[i]); i++) B.push(L[i]); i--;
      const t = thrown(B), short = cls.split(".").at(-1), title = [short, name?.replace(/\(\)$/, "")].filter(Boolean).join("."); done.add(title); if (!t) { add({ f: java(cls), test: title, msg: one(B.filter((l) => !LOG.test(l)).slice(0, 8).join(" ")) || "fallito" }); continue; }
      const up = CONTEXT.test(B.slice(0, 3).join(" ")), again = /failure threshold/.test(t.msg), at = t.frames.map((x) => ({ f: java(x.cls, x.file) ?? x.file, l: x.l })), first = at[0], test = at.find((x) => (/(^|\/)src\/(test|it|integrationTest)\//.test(x.f) || x.f.replace(/\.\w+$/, "") === short) && x.f !== first.f);
      add({ ...(up && !first ? { f: null } : first ?? { f: java(cls) }), via: test, test: title, msg: up ? `${down ?? (again ? "" : t.msg)}` : t.msg, up, again: up && again && !down });
    }
    // Only the summary, when the blocks are not there: "[ERROR]   CustomerTest.name:12->helper:33 expected: …"
    if (!done.size) for (const l of L) { const m = l.match(/^\[ERROR\]\s{2,}(?:Run \d+: )?([A-Z]\w*)[.>]([\w$.>-]+?)(?::(\d+))?(?:->\S+)*(?: (?:» )?(.*))?$/); if (m && m[4]) add({ f: `${m[1]}.java`, l: Number(m[3]) || null, test: `${m[1]}.${m[2]}`, msg: one(m[4]) }); }
  },
  function gradleTests(L, { java, add, results }) {
    for (let i = 0; i < L.length; i++) {
      const h = L[i].match(/^(\S.*?) > (.+?) FAILED$/); if (!h) continue; const B = []; for (i++; i < L.length && (/^\s+\S/.test(L[i]) || (!L[i].trim() && /^\s+\S/.test(L[i + 1] ?? ""))); i++) B.push(L[i].replace(/^ {4}/, "")); i--;
      const full = results?.(h[1], h[2].replace(/\(.*\)$/, "")), t = thrown(full ?? B), at = t?.frames.map((x) => ({ f: java(x.cls, x.file) ?? x.file, l: x.l })) ?? [], short = B[0]?.match(/^(\S+) at (\w+\.java):(\d+)/);
      add({ ...(at[0] ?? { f: null }), via: at.find((x) => /src\/test\//.test(x.f) && x !== at[0]), test: `${h[1]}.${h[2].replace(/\(\)$/, "")}`, msg: t?.msg ?? (short ? `${short[1].split(".").at(-1)} (${short[2]}:${short[3]})` : one(B.join(" ")) || "fallito") });
    }
  },
  // The build itself: only when nothing above said why
  function build(L, { add, any }) {
    if (any()) return; const down = startup(L); if (down) return add({ msg: down });
    for (let i = 0; i < L.length; i++) {
      const m = L[i].match(/^\[(?:ERROR|FATAL)\] (?:Failed to execute goal (?:(\S+) )?(?:\([^)]*\) )?on project (\S+): )?(.*)$/); if (!m || (!m[2] && !/^\s*(Non-resolvable|Non-parseable|Unknown lifecycle|The goal|Plugin |No plugin|Could not|Malformed|Child module|Error executing|Some problems)/.test(m[3])) || /^There are test failures/.test(m[3])) continue;
      const B = [m[3]]; for (let j = i + 1; j < L.length && !/-> \[Help/.test(B.at(-1)); j++) { const x = L[j].match(/^\[ERROR\]\s?(.*)$/); if (x ? !x[1].trim() || /^To see the full/.test(x[1]) : j > i + 30 || !L[j].trim()) break; B.push(x ? x[1] : L[j]); }
      return add({ msg: one(B.join(" ").replace(/\s*-> \[Help.*$/, ""), 700), code: m[1]?.split(":").slice(1, 2)[0] });
    }
    const g = L.findIndex((l) => /^\* What went wrong:/.test(l)); if (g >= 0) { const B = []; for (let j = g + 1; j < L.length && !/^\* /.test(L[j]); j++) if (L[j].trim()) B.push(L[j].trim().replace(/^> /, "")); return add({ msg: one(B.join(" · "), 700) }); }
    const at = L.findIndex((l) => THROWN.test(l)); if (at >= 0 && L.slice(at, at + 40).some((l) => FRAME.test(l))) { const t = thrown(L.slice(at)); if (t) add({ msg: t.msg }); }
  },
];
// Spring says in plain words why it does not start: "Description: … Action: …"
function startup(L) { const a = L.findIndex((l) => /^APPLICATION FAILED TO START/.test(l)); if (a < 0) return null; const d = L.findIndex((l, i) => i > a && /^Description:/.test(l)), z = L.findIndex((l, i) => i > d && /^Action:/.test(l)); return d < 0 ? null : one(L.slice(d + 1, z < 0 ? d + 8 : z).filter((l) => l.trim()).join(" ").replace(/\s*The injection point has the following annotations:(\s+- @\S+)+/, ""), 420) || null; }
// The lines that differ, in the comparison of two objects.
function changes(B) { const a = B.findIndex((l) => /^\s*- Expected/.test(l)); if (a < 0) return undefined; const d = B.slice(a + 1).filter((l) => /^\s*[-+] (?!Expected|Received)/.test(l) && !/^\s*\+ Received/.test(l)).map((l) => clip(l.trim().replace(/^([-+])\s+/, "$1 "), 120)); return d.length ? d.slice(0, 8) : undefined; }

const NOISE = /^\s*(\[(INFO|DEBUG)\]|\[ERROR\]\s*(-> \[Help|To see the full|Re-run Maven|For more information|\[Help \d|Please refer to|After correcting|$)|Download(ing|ed)|npm (notice|warn)|Picked up |at (java|jdk|sun|org\.(junit|springframework|apache|hibernate|gradle)|node:internal)|\.\.\. \d+ (more|common)|> Task .*(UP-TO-DATE|NO-SOURCE)?$|\d{4}-\d\d-\d\d[T ]\S+\s+(INFO|DEBUG|TRACE)\b)/;
// What is left when no reader knows the tool: the end, without the lines that never say anything.
export function shorten(raw, lines = 30, max = 2400) { const L = plain(raw).split("\n").map((l) => l.replace(/\s+$/, "")), keep = L.filter((l, i) => !NOISE.test(l) && (l || L[i - 1])); let s = keep.slice(-lines).join("\n"); if (s.length > max) s = `…${s.slice(-max)}`; return s.trim() || clip(plain(raw).slice(-600).trim(), 600); }

export function cleanErrors(raw, { dir = ".", mine = [], allowed, max = 25, results } = {}) {
  const L = plain(raw).split("\n").map((l) => (l.length > 2000 ? l.slice(0, 2000) : l)), found = [], keys = new Set(), { rel, java } = places(dir, mine); L.seen = new Set();
  const add = (p) => { const k = [p.f, p.l, p.msg, p.test].join("|"); if (!p.msg && !p.again || keys.has(k)) return; keys.add(k); found.push(p); };
  for (const r of READERS) r(L, { rel, java, add, results, any: () => found.length > 0 });
  if (!found.length) return { n: 0, groups: [], rest: shorten(raw) };
  const groups = new Map(), up = found.find((p) => p.up && !p.again && p.msg);
  for (const p of found) {
    if (p.again) p.msg = up?.msg ?? "lo Spring context non parte (stessa causa degli altri test)";
    const k = `${p.code ?? ""}|${p.msg}|${p.diff?.join() ?? ""}`, g = groups.get(k) ?? { msg: p.msg, ...(p.code ? { code: p.code } : {}), ...(p.diff ? { diff: p.diff } : {}), ...(p.up ? { up: true } : {}), tests: [], at: [] }; groups.set(k, g);
    if (p.test && !g.tests.includes(p.test)) g.tests.push(p.test);
    for (const s of [p, p.via]) if (s?.f && !g.at.some((x) => x.f === s.f && x.l === (s.l ?? null))) g.at.push({ f: s.f, l: s.l ?? null, ...(allowed && s.f.includes("/") && !matchesAny(s.f, allowed) ? { out: true } : {}) });
  }
  const own = (g) => (g.at.some((x) => mine.includes(x.f)) ? 0 : g.at.some((x) => !x.out) ? 1 : 2), list = [...groups.values()].map((g, i) => ({ g, i, o: own(g) })).sort((a, b) => a.o - b.o || a.i - b.i).map((x) => x.g);
  const files = new Map(), src = (x) => { if (!x.l) return; if (!files.has(x.f)) { let t = null; try { const p = path.resolve(dir, x.f); if (p.startsWith(path.resolve(dir)) && fs.statSync(p).size < 2e6) t = fs.readFileSync(p, "utf8").split(/\r?\n/); } catch { /* not there: the line number is enough */ } files.set(x.f, t); } const s = files.get(x.f)?.[x.l - 1]?.trim(); if (s) x.src = clip(s, 150); };
  for (const g of list.slice(0, max)) { g.at.sort((a, b) => (a.out ? 1 : 0) - (b.out ? 1 : 0)); g.at.filter((x) => !x.out).slice(0, 6).forEach(src); if (!g.tests.length) delete g.tests; }
  return { n: found.length, groups: list.slice(0, max), ...(list.length > max ? { more: list.length - max } : {}) };
}

// A service that is not running, a download that does not pass: this PC, most likely, not the code of the step.
const PC = /valid Docker environment|Connection refused|ECONNREFUSED|ENOTFOUND|UnknownHost|[Aa]ddress already in use|PKIX path|Could not (transfer|resolve) (artifact|dependenc)|Could not resolve dependencies|Executable doesn't exist at /;
export const looksLikePc = (c) => (c?.groups?.length ? c.groups.every((g) => PC.test(g.msg)) : PC.test(c?.rest ?? ""));

const WORDS = {
  en: { more: (n) => `and ${n} more`, out: "not in your paths", diff: "- expected, + received", other: (n) => (n === 1 ? "…and one more error" : `…and ${n} more errors`) },
  it: { more: (n) => `e altri ${n}`, out: "fuori dai file del passo", diff: "- atteso, + trovato", other: (n) => (n === 1 ? "…e un altro errore" : `…e altri ${n} errori`) },
};
// Few lines per reason, the reasons of this step first. max: characters.
export function errorsText(c, { lang = "en", max = 3000 } = {}) {
  if (!c) return ""; if (!c.groups?.length) return clip(c.rest ?? "", max);
  const W = WORDS[lang], out = [], said = new Set(), ROOM = 14; let left = max, shown = 0;
  for (const g of c.groups) {
    const B = [`${g.msg}${g.code ? ` (${g.code})` : ""}`], by = new Map(); for (const x of g.at) by.set(x.f, [...(by.get(x.f) ?? []), x]);
    if (g.tests) B.push(`  test: ${g.tests.slice(0, 8).join(", ")}${g.tests.length > 8 ? ` ${W.more(g.tests.length - 8)}` : ""}`);
    for (const [f, xs] of [...by].slice(0, ROOM)) {
      const src = xs.filter((x) => x.src && !said.has(`${f}:${x.l}`)), rest = xs.filter((x) => !src.includes(x) && x.l).map((x) => x.l), far = xs[0].out ? ` (${W.out})` : ""; for (const x of src) said.add(`${f}:${x.l}`); // a line of code is shown once
      if (src.length === 1 && !rest.length) B.push(`  ${f}:${src[0].l}${far}  ${src[0].src}`);
      else B.push(`  ${f}${rest.length ? `:${rest.slice(0, 12).join(",")}${rest.length > 12 ? "…" : ""}` : ""}${far}`, ...src.map((x) => `    ${x.l}  ${x.src}`));
    }
    if (by.size > ROOM) B.push(`  ${W.more(by.size - ROOM)}`);
    if (g.diff) B.push(`    ${W.diff}`, ...g.diff.map((d) => `    ${d}`));
    const s = B.join("\n"); if (s.length > left && out.length) break;
    out.push(clip(s, Math.max(300, left))); left -= s.length; shown++;
  }
  const rest = c.groups.length - shown + (c.more ?? 0); if (rest) out.push(W.other(rest));
  return out.join("\n");
}
