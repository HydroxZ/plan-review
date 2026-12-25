// Did a change take away or alter a rule the code already had? Worked out by code, on the two versions of the same files:
// a refusal that is no longer there, its condition changed, a limit with another number, a state that leads elsewhere.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { readFile } from "./reading.mjs";
import { clip } from "./util.mjs";
import { tokens } from "./words.mjs";

const KEEP = ["msg", "state", "const", "field", "role", "method"], TEST = /(^|\/)(src\/(test|it)|__tests__|e2e|cypress|mocks?)\/|\.(test|spec|stories)\.|(Test|Tests|IT)\.java$/;
export const rulesIn = (text, f) => { if (!text || TEST.test(f)) return []; try { return (readFile(text, f).r ?? []).filter((x) => KEEP.includes(x.k) && x.c !== "optional"); } catch { return []; } };
const words = (s) => tokens(String(s ?? "").replace(/…/g, " ")).join(" "), flat = (s) => String(s ?? "").replace(/[\s()]+/g, "").toLowerCase();
const keyOf = (x) => (x.k === "msg" ? `m|${words(x.t || x.m)}` : x.k === "state" ? `s|${x.v}` : x.k === "const" ? `c|${x.n0 ?? x.t}` : x.k === "field" ? `f|${x.e}|${x.f}|${x.c}|${x.s ?? ""}` : x.k === "role" ? `r|${x.e}|${x.fn ?? ""}` : `y|${x.fn}`);
const told = (x) => (x.k === "msg" ? x.t || x.m : x.k === "state" ? `da ${x.v} si passa a ${x.to.join(", ") || "nessun altro stato"}` : x.k === "const" ? `${x.t}: ${x.v}` : x.k === "field" ? x.t || `«${x.f}» ${{ required: "obbligatorio", max: `al massimo ${x.v} caratteri`, min: `almeno ${x.v} caratteri`, from: `da ${x.v} in su`, to: `fino a ${x.v}`, unique: "unico", pattern: "con un formato fisso" }[x.c] ?? x.c}` : x.k === "role" ? `può farlo solo chi ha ${x.t}` : x.t);
const value = (x) => (x.k === "msg" || x.k === "method" ? flat(x.w) : x.k === "state" ? [...x.to].sort().join() : x.k === "role" ? flat(x.t) : `${x.v ?? ""}`);

// files: [{ path, before, after }], texts, or a and b already read by rulesIn · → [{ how: "gone" | "changed", text, was, now, file, line }] (line: in the new version, null when gone)
export function rulesDelta(files) {
  const all = files.map((f) => ({ f, a: f.a ?? rulesIn(f.before, f.path), b: f.b ?? rulesIn(f.after, f.path) })), left = new Set(all.flatMap(({ b }) => b.map(keyOf))), out = [], seen = new Set();
  for (const { f, a, b } of all) {
    const now = new Map(), was = new Map(); for (const x of b) now.set(keyOf(x), [...(now.get(keyOf(x)) ?? []), x]); for (const x of a) was.set(keyOf(x), [...(was.get(keyOf(x)) ?? []), x]);
    for (const [k, list] of was) {
      const x = list[0], y = now.get(k); if (seen.has(k)) continue;
      if (!y) {
        if (left.has(k)) continue; // it went to another file of the same change
        // The same condition in the same method with other words: only the message was rewritten
        if (x.k === "msg" && b.some((z) => z.k === "msg" && z.w && flat(z.w) === flat(x.w) && z.fn === x.fn)) continue; if (x.k === "method" || (x.k === "field" && x.c === "pattern")) continue;
        seen.add(k); out.push({ how: "gone", text: clip(told(x), 200), was: x.w ?? null, file: f.path, line: null, old: x.l }); continue;
      }
      if (list.length !== 1 || y.length !== 1) { if (x.k === "msg" && y.length < list.length) { seen.add(k); out.push({ how: "gone", text: clip(told(x), 200), was: x.w ?? null, file: f.path, line: y[0].l, less: true }); } continue; }
      if (value(x) !== value(y[0])) { seen.add(k); const say = (z) => (z.k === "msg" || z.k === "method" ? z.w || "sempre" : told(z)); out.push({ how: "changed", text: clip(told(x), 200), was: clip(say(x), 160), now: clip(say(y[0]), 160), file: f.path, line: y[0].l }); }
    }
  }
  return out.slice(0, 12);
}

// The version before a step: the last commit, or what is already staged when the steps are not committed.
const show = (dir, spec) => new Promise((res) => { const c = spawn("git", ["show", spec], { cwd: dir, windowsHide: true }); let t = ""; c.stdout.setEncoding("utf8"); c.stdout.on("data", (d) => { if (t.length < 700_000) t += d; }); c.on("error", () => res("")); c.on("close", (code) => res(code === 0 ? t : "")); });
export async function rulesOfStep(dir, files, mode = "commit") {
  const list = files.filter((f) => /\.(java|kt|[cm]?tsx?|jsx?|sql|xml|ya?ml)$/i.test(f) && !TEST.test(f)).slice(0, 40);
  return rulesDelta(await Promise.all(list.map(async (f) => { let after = ""; try { after = fs.readFileSync(path.join(dir, f), "utf8"); } catch { /* deleted */ } return { path: f, before: await show(dir, `${mode === "stage" ? "" : "HEAD"}:${f}`), after }; })));
}
export const deltaLines = (list) => list.map((d) => (d.how === "gone" ? `${d.less ? "removed in one place" : "removed"}: «${d.text}»${d.was ? ` (it was refused when ${d.was})` : ""} · ${d.file}` : `changed: «${d.text}» before: ${d.was}; now: ${d.now} · ${d.file}:${d.line}`));
