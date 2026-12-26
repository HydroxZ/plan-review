// Two habits of who repairs things well, asked for by code. A bug is first shown by a test that fails, then corrected.
// After two tries stopped by the same reason, what both took for granted is written down and checked before a third.
import fs from "node:fs";
import path from "node:path";
import { isTest } from "./codeindex.mjs";
import { kindOf } from "./runner.mjs";
import { errorsText, looksLikePc } from "./errors.mjs";
import { git } from "./git.mjs";
import { clip } from "./util.mjs";

// ---------- first the test that shows the bug. todo.redFirst: true (the test among the checks of the todo) or { run, label }
const TESTING = /^(vitest|jest|playwright|cypress)$|^(maven|gradle)\b.*(test|verify|check)/i;
export function redCheck(todo) {
  const r = todo.redFirst; if (!r) return null; if (typeof r === "object") return r.run ? { label: "Il test del bug", ...r } : null;
  return (todo.doneWhen ?? []).find((d) => TESTING.test(kindOf(d.run).tool)) ?? null;
}
export const notTests = (files) => files.filter((f) => !isTest(f) && !/(^|\/)(src\/test\/resources|__fixtures__|fixtures|testdata)\//.test(f));
const NEVER_RAN = /No tests (were executed|found|matching)|No test files found|No test suite found|did not (contain|match) any tests?|No tests found/i;
// What a run of the test alone says: "shows" (it fails, as it must), "passes", "broken" (it did not get to check anything), "pc"
export function redVerdict(res) {
  if (res.ok) return "passes"; const f = res.failed[0]; if (!f) return "broken"; if (f.missing) return "tool"; if (looksLikePc(f.clean)) return "pc"; const c = f.clean ?? {}, g = c.groups ?? [];
  if (c.late || NEVER_RAN.test(`${c.rest ?? ""}${g.map((x) => x.msg).join()}`)) return "broken";
  if (g.length) return g.some((x) => x.tests?.length && !x.up && !/^(Cannot find (module|package)|Failed to resolve import|SyntaxError|ReferenceError)/.test(x.msg)) ? "shows" : "broken";
  return "shows"; // a tool nobody knows here: it failed, and this is all there is to know
}
export async function keepTests(dir, files) { // the text of the tests as they were when they failed: later they must not check less
  const out = {}; for (const f of files) { if (!fs.existsSync(path.join(dir, f))) continue; const r = await git(dir, ["hash-object", "-w", "--no-filters", "--", f]); if (r.code === 0) out[f] = r.out.trim(); } return out;
}
export async function keptTexts(dir, blobs = {}) { const out = {}; for (const [f, sha] of Object.entries(blobs)) { const r = await git(dir, ["cat-file", "blob", sha]); if (r.code === 0) out[f] = r.out; } return out; }
export const RED = {
  only: "First the test alone. Send only the test that shows the bug (edits on test files): plan-kit runs it on today's code and it must fail. Nothing was written. Then you correct the code.",
  apart: (files) => `First the test alone: it must fail on today's code. Put these back as they were, by editing, and send them again after the test has failed: ${files.slice(0, 8).join(", ")}`,
  none: "First the test that shows the bug: no test file has changed yet. Send it with edits.",
  passes: "The test passes on today's code, so it does not show the bug. Either the test looks at the wrong thing or the cause is another one: read the code again, then send the test that fails.",
  broken: (f) => `The test did not get to check anything: it has to run and fail because of the bug.\n\`\`\`\n${errorsText(f?.clean, { lang: "en", max: 1800 }) || f?.excerpt || "no test was run"}\n\`\`\`\nSend it again, still only the test.`,
  pc: (f) => `The test cannot run on this PC (a service that is not there, a download): ${clip(errorsText(f?.clean, { lang: "en", max: 500 }), 500)}\nReport the todo "blocked" and say what is missing.`,
  shows: (why) => `Good: the test fails on today's code, so the bug is there.\n\`\`\`\n${why}\n\`\`\`\nNow correct the code, where the fault starts and not where it shows. Leave the test as it is. Then call plan_report again for the same todo.`,
};

// ---------- the same reason twice: the idea behind the tries is wrong, not the tries
const flat = (s) => String(s ?? "").toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim().slice(0, 160);
export const causesOf = (f) => [...new Set(f?.list ? f.list.flatMap((x) => (x.clean?.groups?.length ? x.clean.groups.map((g) => `${x.label}|${g.code ?? ""}|${flat(g.msg)}`) : [`${x.label}|${flat(x.clean?.rest ?? x.excerpt)}`])) : f ? [`${f.kind}|${(f.files ?? []).join()}`] : [])].slice(0, 30);
export function sameCause(was = [], is = []) { if (!was.length || !is.length) return false; const both = is.filter((x) => was.includes(x)).length; return both / was.length >= 0.5 && both / is.length >= 0.5; }
export const TURN = "\n\nTwo tries stopped for the same reason: what is wrong is probably the idea behind both, not the way it was written. Before changing code again, find the one thing both tries took for granted and check it (read the code it depends on, or run the one failing check). Then call plan_report with premise { assumed, found }, in Italian and in plain words, and the new edits.";
export const TURN_FIRST = "Nothing was checked. First premise { assumed, found }: what the last two tries took for granted, and what you saw when you checked it. Send it with the same call.";
