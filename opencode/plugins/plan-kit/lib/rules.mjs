// Domain rules (Semgrep for Java, ESLint for React): build configs, test them, export approved ones.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sh, which, tail, writeJson, readJson } from "./util.mjs";

// A rule's config is one Semgrep rule written as a YAML list item ("- id: …").
function ruleBlock(config) {
  let text = String(config).replace(/\r/g, "").trim();
  if (/^rules:\s*\n/.test(text)) text = text.replace(/^rules:\s*\n/, "").replace(/^ {2}/gm, "");
  return text.split("\n").map((l) => "  " + l).join("\n");
}

export function semgrepYaml(rules) {
  return "rules:\n" + rules.map((r) => ruleBlock(r.config)).join("\n") + "\n";
}

export const approvedRules = (plan, engine, repo) =>
  (plan.rules ?? []).filter((r) => r.engine === engine && r.status === "approved" && (!r.repo || !repo || r.repo === repo));

let there = false; // once found it stays found; when missing it is looked for again, someone may be installing it
export const semgrepReady = async () => (there ||= await which("semgrep"));
// Runs Semgrep with the given rules. Returns { ok, skipped?, count, excerpt, clean } (clean: as cleanErrors, one reason per rule).
export async function runSemgrep(rules, cwd, targets = ["."], { signal, timeoutMs = 5 * 60_000 } = {}) {
  if (!rules.length) return { ok: true, count: 0, skipped: "nessuna regola" };
  if (!(await semgrepReady())) return { ok: true, count: 0, skipped: "semgrep non installato" };
  const file = path.join(os.tmpdir(), `plan-kit-${process.pid}-${Date.now()}.yml`);
  fs.writeFileSync(file, semgrepYaml(rules));
  const quoted = targets.map((t) => JSON.stringify(t)).join(" ");
  const r = await sh(`semgrep --config ${JSON.stringify(file)} --json --metrics=off --disable-version-check --quiet ${quoted}`, { cwd, timeoutMs, signal });
  fs.rmSync(file, { force: true });
  try {
    const json = JSON.parse(r.out.slice(r.out.indexOf("{")));
    const results = json.results ?? [], bad = (json.errors ?? []).filter((e) => e.level === "error" || /InvalidRuleSchema|Rule parse/i.test(e.type ?? ""));
    if (bad.length && !results.length) return { ok: false, count: -1, excerpt: tail(bad.map((e) => e.long_msg ?? e.message ?? e.type).join("\n"), 12, 1200) };
    const lines = results.slice(0, 15).map((x) => `${x.path}:${x.start?.line} ${x.check_id}: ${x.extra?.message ?? ""}`);
    const by = new Map(); for (const x of results) { const g = by.get(x.check_id) ?? { msg: x.extra?.message ?? x.check_id, code: String(x.check_id).split(".").at(-1), at: [] }; by.set(x.check_id, g); g.at.push({ f: String(x.path).replace(/\\/g, "/"), l: x.start?.line ?? null }); }
    return { ok: results.length === 0, count: results.length, all: results.map((x) => ({ id: String(x.check_id).split(".").at(-1), f: String(x.path).replace(/\\/g, "/"), l: x.start?.line ?? null })), broken: (json.errors ?? []).map((e) => e.message ?? e.type).join("; ") || undefined, clean: { n: results.length, groups: [...by.values()] }, excerpt: lines.join("\n") + (results.length > 15 ? `\n… altre ${results.length - 15}` : "") };
  } catch {
    return { ok: r.code === 0, count: r.code === 0 ? 0 : -1, excerpt: tail(r.out) };
  }
}

// Writes approved rules into each repo: semgrep/domain.yml and eslint.domain-rules.json.
// Existing rules with the same id are left alone, so a team edit is never overwritten.
export function exportRules(plan, repoDirOf) {
  const written = [];
  for (const repo of Object.keys(plan.repos ?? {})) {
    const dir = repoDirOf(repo);
    const sg = approvedRules(plan, "semgrep", repo);
    if (sg.length) {
      const file = path.join(dir, "semgrep", "domain.yml");
      let cur = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "rules:\n";
      const added = [];
      for (const r of sg) {
        const id = String(r.config).match(/id:\s*([\w.-]+)/)?.[1] ?? r.id;
        if (new RegExp(`id:\\s*${id.replace(/[.-]/g, "\\$&")}\\s*$`, "m").test(cur)) continue;
        cur = cur.replace(/\s*$/, "\n") + ruleBlock(r.config) + "\n";
        added.push(r.id);
      }
      if (added.length) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, cur); written.push({ repo, file, added }); }
    }
    const es = approvedRules(plan, "eslint", repo);
    if (es.length) {
      const file = path.join(dir, "eslint.domain-rules.json");
      const cur = readJson(file, { rules: {} });
      const added = [];
      for (const r of es) {
        let cfg;
        try { cfg = typeof r.config === "string" ? JSON.parse(r.config) : r.config; } catch { continue; }
        for (const [name, value] of Object.entries(cfg)) {
          if (name === "no-restricted-syntax" && Array.isArray(value) && Array.isArray(cur.rules[name])) {
            const have = new Set(cur.rules[name].slice(1).map((x) => JSON.stringify(x)));
            for (const v of value.slice(1)) if (!have.has(JSON.stringify(v))) cur.rules[name].push(v);
          } else if (!(name in cur.rules)) cur.rules[name] = value;
        }
        added.push(r.id);
      }
      if (added.length) { writeJson(file, cur); written.push({ repo, file, added }); }
    }
  }
  return written;
}
