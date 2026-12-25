// The blast radius in its own process: it can be slow, big or wrong without touching opencode. One JSON line per message.
//   node blast-worker.mjs <root> <plan id | {"targets":[…]} | {"contract":"<plan id>"} | {"scope":{a plan with only repos, todos, blast and versions},"mirror":true} | {"code":"trace","args":{…}}> <timeout ms>
import os from "node:os";
import { blastPlan } from "./blast.mjs";
import { aroundScope, contractOf } from "./contract.mjs";
import { codeAnswer } from "./places.mjs";

try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* not allowed here: fine */ }
const [root, asked, ms] = process.argv.slice(2), say = (x) => process.stdout.write(JSON.stringify(x) + "\n"), timeoutMs = Number(ms) || 90_000;
try {
  let what = asked; if (what === "-") { what = ""; for await (const d of process.stdin.setEncoding("utf8")) what += d; } // "-": the question comes on stdin, because a command line on Windows holds 32 thousand characters
  const onProgress = (progress) => say({ progress });
  const q = what[0] === "{" ? JSON.parse(what) : null;
  const result = q?.code ? await codeAnswer(root, q, { timeoutMs, onProgress }) : q?.contract ? await contractOf(root, q.contract, { timeoutMs, onProgress }) : q ? await aroundScope(root, q, { timeoutMs, onProgress }) : await blastPlan(root, what, { timeoutMs, onProgress });
  say({ result: what[0] === "{" ? result : { ok: true } });
} catch (err) { say({ error: String(err?.message ?? err).slice(0, 400) }); process.exitCode = 1; }
