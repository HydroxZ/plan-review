// One command for everything: /plan <text>. Code decides what the text asks for, so the model reads only the
// instructions of that case (playbooks/*.md).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listPlans } from "./store.mjs";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "playbooks");
export const playbook = (name, values = {}) => fs.readFileSync(path.join(DIR, `${name}.md`), "utf8").replace(/\{(\w+)\}/g, (all, k) => (k in values || /^\d$/.test(k) ? String(values[k] ?? "") : all)).trim();

const WORDS = { stato: "status", status: "status", esegui: "run", run: "run", parti: "run", riprendi: "run", continua: "run", testi: "close", chiudi: "close", correggi: "fix", fix: "fix", apri: "open", open: "open" };
const GLOBAL = { calibra: "calibra", calibrate: "calibra", bootstrap: "calibra", impara: "impara", legacy: "legacy", drift: "drift" };

// → { kind: archive | open | status | run | close | fix | revise | new | calibra | impara | legacy | drift, id, args, text }
export function routePlan(root, input) {
  const text = String(input ?? "").trim();
  if (!text) return { kind: "archive" };
  const [first, ...rest] = text.split(/\s+/), g = GLOBAL[first.toLowerCase()];
  // "calibra" and "impara" alone or with notes; "legacy" and "drift" want at most one more word.
  if (g && (rest.length <= 1 || g === "calibra")) return { kind: g, args: rest, text: rest.join(" ") };
  const id = listPlans(root).find((p) => p === first.replace(/^#/, "").replace(/[:,]$/, ""));
  if (!id) return { kind: "new", text };
  const word = WORDS[(rest[0] ?? "").toLowerCase()];
  if (!rest.length || (word === "open" && rest.length === 1)) return { kind: "open", id };
  // A verb counts only when nothing else follows it, except the todo ids: "4821 chiudi la modale dopo il salvataggio" is a change.
  const ids = (rest[1] ?? "").split(",").filter(Boolean), codes = ids.length > 0 && ids.every((x) => /^[A-Z]{1,3}\d+$/.test(x));
  if (word === "fix" && codes) return { kind: "fix", id, args: [ids[0], rest.slice(2).join(" ")] };
  if (word === "run" && (rest.length === 1 || (codes && rest.length === 2))) return { kind: "run", id, only: codes ? ids : undefined };
  if (["status", "close"].includes(word) && rest.length === 1) return { kind: word, id };
  return { kind: "revise", id, text: rest.join(" ") };
}
