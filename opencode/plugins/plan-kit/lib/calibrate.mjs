// What calibration already knows, so nothing is done twice. All of it is in .plans (and Azure's answers in the user's folder):
// installing plan-kit again changes only its own files, and «/plan calibra» asks git and Azure only for what is new.
import fs from "node:fs";
import path from "node:path";
import { loadTeam } from "./bootstrap.mjs";
import { buildHistory, historyAge, historyBuilding, loadHistory } from "./history.mjs";
import { findRepos, loadStack, saveStack, scanWorkspace } from "./stack.mjs";

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export function calibrationState(root) {
  const stack = loadStack(root), calibrated = !!stack.calibrated && Object.keys(stack.repos ?? {}).length > 0, known = new Set(Object.values(stack.repos ?? {}).map((r) => path.resolve(root, r.path ?? "."))), team = loadTeam(root), history = loadHistory(root);
  const added = calibrated ? Object.entries(findRepos(root)).filter(([n, p]) => !stack.repos[n] && !known.has(path.resolve(root, p)) && !(stack.skipped ?? []).includes(n)).map(([n]) => n) : [], gone = Object.entries(stack.repos ?? {}).filter(([n, r]) => calibrated && !fs.existsSync(path.resolve(root, r.path ?? n))).map(([n]) => n);
  return { calibrated, team: !!team, history: !!history, added, gone, done: calibrated && !!team && !!history };
}
// «12 commit, 3 PR e 2 task nuovi»
export function newsText(h) {
  const g = h.got ?? {}, l = [g.commits && plural(g.commits, "commit", "commit"), g.prs && `${g.prs} PR`, g.workItems && `${g.workItems} task`, g.threads && `commenti di ${g.threads} PR`].filter(Boolean), az = h.status?.azure ?? "";
  return `${l.length ? `Scaricato ora: ${l.length > 1 ? `${l.slice(0, -1).join(", ")} e ${l.at(-1)}` : l[0]}. Il resto c'era già.` : "Non c'era niente di nuovo: non ho riscaricato nulla."}${/^saltato/.test(az) ? ` Azure ${az}: uso quello che avevo già.` : ""}`;
}
// Everything was there: only the news, without AI.
export async function refreshCalibration(root, { client = null } = {}) {
  const { stack, scanned } = await scanWorkspace(root, { ...Object.fromEntries(Object.entries(loadStack(root).repos ?? {}).map(([n, r]) => [n, r.path ?? n])) }); saveStack(root, stack);
  const h = await buildHistory(root, { client }), n = h.cases.length; return `Era già calibrato: ho aggiornato il profilo di ${plural(scanned.length, "repo", "repo")} e lo storico (${n} lavori). ${newsText(h)}\nPer rifare tutto, anche la parte che legge l'AI: /plan calibra da capo`;
}
// What the agent may skip when something is already there.
export function calibrationNotes(root) {
  const s = calibrationState(root), L = []; if (s.added.length && s.done) return `\n\nGià calibrato. Sono nuovi solo questi repo: ${s.added.join(", ")}. Fai i passi 1-5 solo per loro, tieni com'è quello che c'è in plan_team e aggiungi solo ciò che cambia.`;
  if (s.calibrated) L.push("il profilo dei repo c'è già (passo 1 solo per vedere se manca qualcosa)"); if (s.history) L.push("lo storico c'è già: plan_history scarica solo le novità"); if (s.team) L.push("la conoscenza del team c'è già: parti da plan_team e correggi, non riscriverla"); return L.length ? `\n\nGià fatto in passato: ${L.join("; ")}.` : "";
}

// ---------- kept fresh by itself, aside: nobody asks for it and nobody waits
const tried = new Map();
export function keepFresh(root, { client = null, every = 12 * 36e5, onDone = () => {} } = {}) {
  const h = loadHistory(root), age = historyAge(h), key = path.resolve(root); if (historyBuilding(root)) return h ? "" : "\n(Lo storico si sta costruendo adesso: tra poco i casi simili ci sono.)"; if (age < every || Date.now() - (tried.get(key) ?? 0) < 30 * 60_000) return ""; tried.set(key, Date.now());
  // The first time the user starts it, from «/plan calibra»: here only git, which is on this PC. Later also the news from Azure.
  buildHistory(root, { azure: !!h && !!client, client, maxAge: every }).then(onDone, () => {}); return h ? "" : "\n(Lo storico si sta costruendo da git: tra poco i casi simili ci sono. Con «/plan calibra» arrivano anche task e PR.)";
}
