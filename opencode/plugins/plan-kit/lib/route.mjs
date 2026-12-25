// One command for everything: /plan <text>. Code decides what the text asks for, so the model reads only the
// instructions of that case (playbooks/*.md).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listPlans } from "./store.mjs";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "playbooks");
export const playbook = (name, values = {}) => fs.readFileSync(path.join(DIR, `${name}.md`), "utf8").replace(/\{(\w+)\}/g, (all, k) => (k in values || /^\d$/.test(k) ? String(values[k] ?? "") : all)).trim();

const WORDS = { stato: "status", status: "status", esegui: "run", run: "run", parti: "run", riprendi: "run", continua: "run", testi: "close", chiudi: "close", correggi: "fix", fix: "fix", apri: "open", open: "open" };
const GLOBAL = { calibra: "calibra", calibrate: "calibra", bootstrap: "calibra", impara: "impara", legacy: "legacy", drift: "drift", referto: "report" };

// The rules of the domain about something: "regole Customer", "le regole di business sulla chiusura del contratto"
const RULES = /^(?:(?:quali\s+sono|mostra(?:mi)?|trova(?:mi)?|cerca|dammi|vedi)\s+)?(?:le\s+)?regole(?:\s+(?:di\s+)?(?:dominio|business))?(?:\s+(?:su|di|del|dello|della|dei|degli|delle|sul|sullo|sulla|sui|sugli|sulle|per)(?=\s)|\s+(?:dell|sull|d)['’])?\s*(.{2,60}?)?[?.!]*$/i;

const ASKS = [
  ["errore", /^(errore|errori|eccezione|exception|log|stacktrace|stack)\b|^(c'[eè]|ci sono|vedo|ho|abbiamo|trovo|esce|escono)\s+(quest[oi]\s+|un\s+|degli\s+)?(errore|errori|eccezione|eccezioni)\b/i],
  ["elenco", /^(elenco|estrai|estrazione|excel|quant[ie])\b|^(mi\s+serv\w+|serv\w+|dammi|fammi|vorrei|voglio)\s+(un\s+|una\s+|l'|la\s+|il\s+)?(elenco|lista|estrazione|excel|file\s+excel)\b/i],
  ["lento", /^(lento|lenta|query\s+lenta|pagina\s+lenta)\b|(^|\s)(è|e'|va)\s+(molto\s+|troppo\s+|così\s+|diventat[oa]\s+)?lent[oaie]\b|\bci\s+mette\s+(troppo|molto|\d+)/i],
  ["capire", /^(perch[eé]|come mai|come funziona|come viene|come si calcola|cosa succede|da dove|chi scrive|spiega(mi)?)(?![\wà-ù])/i],
];
// "Elenco clienti: aggiungi una colonna" starts like a question and is a change
const CHANGE = /(?<![\wà-ù])(aggiung(i|ere|iamo)|aggiunta|togli(ere|amo)?|rimuov(i|ere)|elimina(re)?|cambia(re|mo)?|modifica(re)?|rend(i|ere)|sposta(re)?|mett(i|ere)|rinomina(re)?)(?![\wà-ù])/i;
const TRACE = /\bat\s+[\w.$/]+\([\w$]+\.(java|kt):\d+\)|\b[\w.]+(Exception|Error):/;

// The open pull requests: "pr", "pr 1234", "rivedi la pr 1234", or the link of one
const PR = /^(?:(?:rivedi|riguarda|leggi|controlla|review|mostra(?:mi)?|fammi vedere|apri)\s+)?(?:(?:la|le|una)\s+)?(?:pr|prs|pull[\s-]?requests?)(?:\s+(?:aperte|da rivedere))?(?:\s+(?:numero\s+|n[.°]?\s*)?[#!]?(\d+))?[?.!]*$/i, PR_LINK = /^(?:\S+\s+){0,4}?(https?:\/\/\S+\/pullrequest\/(\d+)\S*)$/i;

// → { kind: archive | open | status | run | close | fix | revise | new | ask | prs | pr | rules | calibra | impara | legacy | drift | report, id, args, text }
export function routePlan(root, input) {
  const text = String(input ?? "").trim();
  if (!text) return { kind: "archive" };
  const [first, ...rest] = text.split(/\s+/), g = GLOBAL[first.toLowerCase()];
  // "calibra" and "impara" alone or with notes; "legacy" and "drift" want at most one more word.
  if (g && (rest.length <= 1 || g === "calibra")) return { kind: g, args: rest, text: rest.join(" ") };
  const id = listPlans(root).find((p) => p === first.replace(/^#/, "").replace(/[:,]$/, ""));
  if (!id) {
    const link = text.match(PR_LINK), pr = link ? { id: Number(link[2]), url: link[1] } : text.match(PR); if (pr) return link ? { kind: "pr", pr } : pr[1] ? { kind: "pr", pr: { id: Number(pr[1]) } } : { kind: "prs" };
    const about1 = !CHANGE.test(text) && text.match(RULES); if (about1) return { kind: "rules", text: (about1[1] ?? "").replace(/^(dominio|business)$/i, "").trim() };
    // A question is not a change: it gets an answer, not a plan. "#4821 perché …" keeps the number of the ticket.
    const ask = text.replace(/^#?\d+[:,]?\s+/, ""), about = ASKS.find(([k, rx]) => rx.test(ask) && !(k !== "capire" && CHANGE.test(ask)))?.[0] ?? (TRACE.test(ask) ? "errore" : null);
    return about ? { kind: "ask", about, text } : { kind: "new", text };
  }
  const word = WORDS[(rest[0] ?? "").toLowerCase()];
  if (!rest.length || (word === "open" && rest.length === 1)) return { kind: "open", id };
  // A verb counts only when nothing else follows it, except the todo ids: "4821 chiudi la modale dopo il salvataggio" is a change.
  const ids = (rest[1] ?? "").split(",").filter(Boolean), codes = ids.length > 0 && ids.every((x) => /^[A-Z]{1,3}\d+$/.test(x));
  if (word === "fix" && codes) return { kind: "fix", id, args: [ids[0], rest.slice(2).join(" ")] };
  if (word === "run" && (rest.length === 1 || (codes && rest.length === 2))) return { kind: "run", id, only: codes ? ids : undefined };
  if (["status", "close"].includes(word) && rest.length === 1) return { kind: word, id };
  return { kind: "revise", id, text: rest.join(" ") };
}
