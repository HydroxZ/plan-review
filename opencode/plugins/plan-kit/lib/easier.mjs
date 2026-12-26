// Did the tests get easier? The shortcut of who has a red check and no answer: a test that disappears, is switched off or
// checks less, a warning silenced with a comment. Found by code, on the two versions of the same files.
import fs from "node:fs";
import path from "node:path";
import { isTest, lex, liner } from "./codeindex.mjs";
import { filesAt } from "./git.mjs";
import { clip } from "./util.mjs";

const JAVA = /\.(java|kt|groovy)$/i, CODE = /\.(java|kt|groovy|[cm]?[jt]sx?)$/i;
// The comments that tell a tool to look away. @SuppressWarnings is not here: it is often right.
const MUTE = [/\bNOSONAR\b/, /CHECKSTYLE[:.]\s*OFF/i, /\beslint-disable(?:-next-line|-line)?\b/, /@ts-(?:ignore|nocheck|expect-error)\b/, /\bnosemgrep\b/];
const OFF_JAVA = /^\s*@(?:Disabled|Ignore)\b/, OFF_JS = /(?<![\w.$])(?:(?:xit|xtest|xdescribe)\s*[(.]|(?:it|test|describe)(?:\.describe)?\.(?:skip|todo|only|fixme)(?:\.\w+)*\s*\(\s*["'`[])/g; // test.skip(condition, "why") is a choice made while it runs, not a test that is off
const CHECK_JAVA = /\b(?:assert[A-Z]\w*|verify(?:NoMoreInteractions|NoInteractions)?|fail)\s*\(|\.(?:andExpect|is[A-Z]\w*|has[A-Z]\w*|contains\w*|matches\w*|expect\w*|statusCode|body)\s*\(/g, WEAK_JAVA = /\bassert(?:NotNull|DoesNotThrow)\s*\(|\.is(?:NotNull|NotEmpty|NotBlank|Present)\s*\(/g;
const CHECK_JS = /\.to[A-Z]\w*\s*\(|\bassert(?:\.\w+)?\s*\(/g, WEAK_JS = /\.to(?:BeDefined|BeTruthy|HaveBeenCalled|BeCalled|MatchSnapshot|MatchInlineSnapshot)\s*\(/g;
const count = (s, rx) => (s.match(rx) ?? []).length;

const close = (code, from, a, b) => { for (let i = from, d = 0; i < code.length; i++) { if (code[i] === a) d++; else if (code[i] === b && !--d) return i; } return code.length; };
// → { tests: Map(name → { l, strong, many }), off: [{ l, text }], mute: [{ l, text }], sum }
export function testsIn(text, file) {
  const tests = new Map(), off = [], mute = [], strong = (x) => count(x, java ? CHECK_JAVA : CHECK_JS) - count(x, java ? WEAK_JAVA : WEAK_JS), java = JAVA.test(file), L = String(text ?? "").split(/\r?\n/), t = String(text ?? "");
  L.forEach((s, i) => { for (const rx of MUTE) { const m = s.match(rx); if (m) { mute.push({ l: i + 1, text: m[0] }); break; } } });
  if (!isTest(file)) return { tests, off, mute, sum: 0 };
  let code; try { code = lex(t, java).code; } catch { code = t; } const line = liner(t);
  const quiet = (l) => off.push({ l, text: clip(L[l - 1]?.trim(), 80) }); if (java) code.split("\n").forEach((s, i) => { if (OFF_JAVA.test(s)) quiet(i + 1); }); else for (const m of t.matchAll(OFF_JS)) if (code.slice(m.index, m.index + 2) === t.slice(m.index, m.index + 2)) quiet(line(m.index));
  const put = (name, l, body, many) => { let k = name, n = 2; while (tests.has(k)) k = `${name} (${n++})`; tests.set(k, { l, strong: strong(body), many }); };
  if (java) for (const m of code.matchAll(/@(Test|ParameterizedTest|RepeatedTest|TestFactory|TestTemplate)\b/g)) {
    const h = code.slice(m.index, m.index + 3000).match(/\b(?:void|Stream<[^;{]*?>|Collection<[^;{]*?>|fun)\s+(\w+|`[^`]*`)\s*\(/); if (!h) continue;
    const open = code.indexOf("{", m.index + h.index); if (open < 0) continue; put(h[1], line(m.index + h.index), code.slice(open, close(code, open, "{", "}")), m[1] !== "Test");
  } else for (const m of code.matchAll(/(?<![\w$.])(it|test)((?:\.(?:each|for|only|skip|concurrent|sequential|fails|failing|todo|fixme|runIf|skipIf))*)\s*(\()/g)) {
    let at = m.index + m[0].length - 1, many = false; if (/\.(each|for|runIf|skipIf)$/.test(m[2])) { many = true; at = code.indexOf("(", close(code, at, "(", ")")); if (at < 0) continue; }
    const name = t.slice(at + 1, at + 400).match(/^\s*(["'`])((?:\\.|(?!\1)[\s\S])*)\1/)?.[2]; if (name) put(clip(name, 120), line(at), code.slice(at, close(code, at, "(", ")")), many);
  }
  return { tests, off, mute, sum: strong(code) }; // sum: of the whole file, also in the helpers
}

const stemOf = (f) => path.posix.basename(f).replace(/\.\w+$/, "").replace(/\.(test|spec|cy)$/, "").replace(/(Test|Tests|IT)$/, "").toLowerCase();
/**
 * files: [{ path, was, is }] the texts on the two sides, "" when the file is not there
 * → [{ how: "gone" | "off" | "less" | "mute", file, line, test, text, was, now }]
 */
export function easier(files) {
  const all = files.filter((f) => CODE.test(f.path)).map((f) => ({ f, a: testsIn(f.was, f.path), b: testsIn(f.is, f.path) })), out = [], gone = [], fresh = [];
  const dead = new Set(files.filter((f) => f.was && !f.is && !isTest(f.path)).map((f) => stemOf(f.path)));
  for (const { f, a, b } of all) {
    for (const [name, t] of a.tests) { const n = b.tests.get(name); if (!n) { if (!dead.has(stemOf(f.path))) gone.push({ f, name, t, i: gone.length }); } else if (n.strong < t.strong && !n.many && b.sum < a.sum) out.push({ how: "less", file: f.path, line: n.l, test: name, was: t.strong, now: n.strong }); }
    for (const [name, t] of b.tests) if (!a.tests.has(name)) fresh.push({ f, name, t });
    for (const [k, how] of [["off", "off"], ["mute", "mute"]]) { const had = a[k].map((x) => x.text), left = b[k].filter((x) => { const i = had.indexOf(x.text); if (i < 0) return true; had.splice(i, 1); return false; }); for (const x of left.slice(0, 3)) out.push({ how, file: f.path, line: x.l, text: x.text }); }
  }
  const fell = (f) => { const x = all.find((y) => y.f === f); return x.b.sum < x.a.sum; };
  // A test with another name, moved to another file, or more tests that became one with many cases: it is not lost.
  const many = new Set(fresh.filter((x) => x.t.many).map((x) => x.f.path)), words = (s) => new Set(String(s).replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-zà-ú0-9]+/).filter(Boolean)), near = (a, b) => { const x = words(a), y = words(b); return [...x].filter((w) => y.has(w)).length / Math.max(x.size, y.size, 1); };
  const lost = gone.filter((x) => !many.has(x.f.path)), pairs = lost.flatMap((g) => fresh.map((n) => ({ g, n, s: near(g.name, n.name) + (g.f === n.f ? 0.5 : 0) + (n.t.strong >= g.t.strong ? 0.4 : 0) }))).sort((a, b) => b.s - a.s), used = new Set(), safe = new Set();
  for (const p of pairs) { if (safe.has(p.g) || used.has(p.n)) continue; used.add(p.n); safe.add(p.g); if (p.n.t.strong < p.g.t.strong && near(p.g.name, p.n.name) >= 0.6 && fell(p.n.f) && !p.n.t.many) out.push({ how: "less", file: p.n.f.path, line: p.n.t.l, test: p.n.name, was: p.g.t.strong, now: p.n.t.strong }); }
  for (const g of lost) if (!safe.has(g)) out.push({ how: "gone", file: g.f.path, line: null, test: g.name, was: g.t.strong });
  return out.slice(0, 20);
}
export const easierSay = (x) => (x.how === "gone" ? `Il test «${x.test}» non c'è più` : x.how === "off" ? `Test spento: ${x.text}` : x.how === "less" ? `Il test «${x.test}» controlla meno: prima ${x.was} ${x.was === 1 ? "verifica" : "verifiche"}, ora ${x.now}` : `Controllo messo a tacere: ${x.text}`);

// The files of a step, against the version before it: the last commit, or what is already staged when the steps are not committed.
// base: { file: text } the version to compare with, when it is not that one · hard: a silenced warning counts too (a check was already red)
export async function easierInStep(dir, files, mode = "commit", { base = {} } = {}) {
  const list = files.filter((f) => CODE.test(f)).slice(0, 60), was = await filesAt(dir, mode === "stage" ? "" : "HEAD", list);
  return easier(list.map((f) => { let is = ""; try { is = fs.readFileSync(path.join(dir, f), "utf8"); } catch { /* deleted */ } return { path: f, was: base[f] ?? was.get(f) ?? "", is }; }));
}
export const TESTS_LABEL = "Test non addolciti";
// As one of the checks of the step (runner.mjs)
export const easierJob = (dir, files, mode, { base, hard, onFound = () => {} } = {}) => ({ label: TESTS_LABEL, tool: "tests", command: "", run: async () => { const found = await easierInStep(dir, files, mode, { base }), l = found.filter((x) => hard || x.how !== "mute"); onFound(found); return { ok: !l.length, excerpt: l.map((x) => `${easierSay(x)} · ${x.file}${x.line ? `:${x.line}` : ""}`).join("\n"), clean: { n: l.length, groups: l.map((x) => ({ msg: easierSay(x), at: [{ f: x.file, l: x.line }] })) } }; } });
