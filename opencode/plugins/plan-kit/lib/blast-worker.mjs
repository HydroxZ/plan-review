// The blast radius in its own process: it can be slow, big or wrong without touching opencode. One JSON line per message.
//   node blast-worker.mjs <root> <plan id | {"targets":[…]}> <timeout ms>
import os from "node:os";
import { analyse, blastPlan } from "./blast.mjs";

try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* not allowed here: fine */ }
const [root, what, ms] = process.argv.slice(2), say = (x) => process.stdout.write(JSON.stringify(x) + "\n"), timeoutMs = Number(ms) || 90_000;
try {
  const onProgress = (progress) => say({ progress });
  const result = what[0] === "{" ? await analyse({ root, query: JSON.parse(what), timeoutMs, onProgress }) : await blastPlan(root, what, { timeoutMs, onProgress });
  say({ result: what[0] === "{" ? result : { ok: true } });
} catch (err) { say({ error: String(err?.message ?? err).slice(0, 400) }); process.exitCode = 1; }
