// How big is the change of a repo: patch, minor or major. It gives the name to the branch, and it is worked out by code:
// before, from what the plan says; after, from what was really written. The user can always choose another one.
import fs from "node:fs";
import path from "node:path";
import { parseJava as readJava, isTest } from "./codeindex.mjs";
import { parseJava as readDtos } from "./contract.mjs";
import { currentBranch, filesAt, git, PROTECTED } from "./git.mjs";
import { hubOf } from "./hub.mjs";
import { loadPlan, loadState, repoDir, updateState } from "./store.mjs";
import { byId, clip, readJson } from "./util.mjs";

export const LEVELS = ["patch", "minor", "major"], PATTERN = "{tipo}/{id}";
const rank = (l) => LEVELS.indexOf(l), DBFILE = /changelog|liquibase|\/migrations?\/|\.sql$/i, DTO = /(Dto|DTO|Request|Response|VO|Resource)\.java$/;
export const branchName = (pattern, { id, level }) => pattern.replace("{tipo}", level).replace("{id}", id);

// A changeset says how to go back too: that part takes away nothing.
const forward = (t) => { let at = -1; return String(t ?? "").replace(/<rollback\b[\s\S]*?<\/rollback>/gi, "").split("\n").filter((l) => { if (/^\s*--\s*rollback\b/i.test(l)) return false; const n = l.search(/\S/); if (at >= 0 && (n < 0 || n > at)) return false; at = -1; if (/^\s*(-\s*)?rollback\s*:/i.test(l)) { at = n; return false; } return true; }).join("\n"); };
export function dropsIn(text) {
  const t = forward(text), m = t.match(/\bdrop(Column|Table)\b|\bDROP\s+(COLUMN|TABLE)\b/i); if (m) return `toglie una ${/table/i.test(m[0]) ? "tabella" : "colonna"} dal database`;
  return /\brename(Column|Table)\b|\bRENAME\s+(COLUMN|TO)\b/i.test(t) ? "rinomina qualcosa nel database" : null;
}

const NEW = /(^|[^\p{L}])(aggiung|nuov[aieo]([^\p{L}]|$)|introdu|crea([^\p{L}]|re|$)|mostra)/iu;
const MUST = /(divent|rend)\p{L}*\s.*obbligatori/iu, FIX = /(^|[^\p{L}])(corregg|correzion|fix|bug|errore|sistema(re|\s)|ripara|refactor|puli(zia|re)|rinomin|testo|etichett|allinea)/iu;
// → { level, why }: why is for people, one short line
export function levelOf(plan, repo) {
  const todos = (plan.todos ?? []).filter((t) => t.repo === repo), ids = new Set(todos.map((t) => t.id)), p = plan.template?.params ?? {}, out = [], put = (level, why) => out.push({ level, why });
  const only = Object.keys(plan.repos ?? {}).length === 1, mine = (plan.contracts ?? []).filter((c) => (c.producer ? ids.has(c.producer) : only));
  const serves = todos.some((t) => (t.allowedFiles ?? []).some((f) => /\.(java|kt|groovy)$|src\/main\/|\.sql$|changelog/.test(f)));
  for (const c of mine) {
    const name = c.title ?? c.kind, gone = c.kind === "db" && dropsIn(c.body);
    if (c.breaking) put("major", `«${name}» rompe chi lo usa già`); else if (gone) put("major", gone);
    else if (["api", "event", "permission", "db"].includes(c.kind)) put("minor", c.kind === "db" ? "il database cambia, senza togliere niente" : `«${name}» cambia, chi lo usa già continua a funzionare`);
  }
  if (serves && plan.template?.id === "obbligatorieta" && p.direction === "diventa obbligatorio" && p.layers !== "solo-fe" && p.otherClients !== "no") put("major", "chi non manda il campo viene rifiutato");
  if (serves && !plan.template?.id && mine.some((c) => c.kind === "api") && [plan.title, ...todos.map((t) => t.text)].some((t) => MUST.test(t ?? ""))) put("major", "chi non manda il campo viene rifiutato");
  if (serves && plan.template?.id === "campo" && p.required === "sì") put("major", "il campo nuovo è obbligatorio anche per chi chiama già l'API");
  if (todos.length && todos.every((t) => t.redFirst)) put("patch", "corregge un bug");
  else if (plan.template?.id) put("minor", "aggiunge qualcosa, senza rompere quello che c'è");
  else if (FIX.test(plan.title ?? "")) put("patch", "corregge, senza aggiungere niente");
  else if (NEW.test(plan.title ?? "") || todos.some((t) => NEW.test(t.text))) put("minor", "aggiunge qualcosa, senza rompere quello che c'è");
  return out.sort((a, b) => rank(b.level) - rank(a.level))[0] ?? (plan.risk === "low" ? { level: "patch", why: "è una modifica piccola" } : { level: "minor", why: "cambia qualcosa, senza rompere quello che c'è" });
}
export function levelNow(plan, state, repo) { const auto = levelOf(plan, repo), own = state.levels?.[repo]; return own ? { level: own, why: "l'hai scelto tu", by: "user", auto: auto.level } : { ...auto, auto: auto.level }; }

// What was really written, from the start of the plan: a field, a call or a column that is gone, a field that became mandatory.
export async function levelOfCode(dir, base) {
  const r = await git(dir, ["-c", "core.quotepath=off", "diff", "--name-status", "--no-renames", "-z", base, "HEAD"]); if (r.code !== 0) return null;
  const parts = r.out.split("\0"), files = []; for (let i = 0; i + 1 < parts.length; i += 2) files.push(parts[i + 1]);
  const java = files.filter((f) => /\.java$/.test(f) && !isTest(f)).slice(0, 400), db = files.filter((f) => DBFILE.test(f)).slice(0, 100), was = await filesAt(dir, base, [...java, ...db]), is = await filesAt(dir, "HEAD", [...java, ...db]);
  const read = (map) => { const dto = new Map(), ends = new Set(); for (const f of java) { const t = map.get(f); if (!t) continue; try { if (DTO.test(f)) for (const x of readDtos(t)) dto.set(x.name, x); for (const e of readJava(t).e) if (e.m && !e.feign) ends.add(`${e.m} ${e.u}`); } catch { /* not readable */ } } return { dto, ends }; };
  const a = read(was), b = read(is);
  for (const e of a.ends) if (!b.ends.has(e)) return { level: "major", why: `non c'è più ${e}` };
  for (const [n, x] of a.dto) { const y = b.dto.get(n); if (!y) return { level: "major", why: `non c'è più ${n}` }; for (const f of x.fields) { const g = y.fields.find((z) => z.name === f.name); if (!g) return { level: "major", why: `${n} non ha più «${f.name}»` }; if (g.type !== f.type) return { level: "major", why: `«${f.name}» in ${n} cambia tipo` }; if (g.required && !f.required && !/Response$/.test(n)) return { level: "major", why: `«${f.name}» in ${n} diventa obbligatorio` }; } }
  for (const f of db) { const d = dropsIn(is.get(f)); if (d && !dropsIn(was.get(f))) return { level: "major", why: d }; }
  const more = [...b.ends].some((e) => !a.ends.has(e)) || [...b.dto].some(([n, y]) => !a.dto.has(n) || y.fields.some((f) => !a.dto.get(n).fields.some((x) => x.name === f.name))) || db.length;
  return more ? { level: "minor", why: "aggiunge qualcosa a quello che altri usano" } : { level: "patch", why: "" };
}
// Said only when the name of the branch promises less than what the code does.
export const higher = (named, real) => (named && real && rank(real.level) > rank(named) && real.level === "major" ? real : undefined);

// ---------- for the page
export function branchOpts(root) { const o = hubOf(root).branch ?? readJson(path.join(root, ".plans", "config.json"), {}); return { branch: o.branch ?? "auto", pattern: o.pattern ?? o.branchPattern ?? PATTERN }; }
// The branch a folder is on, without asking git: null when it cannot be read this way
const headOf = (dir) => { try { return fs.readFileSync(path.join(dir, ".git", "HEAD"), "utf8").match(/^ref: refs\/heads\/(.+?)\s*$/)?.[1] ?? null; } catch { return null; } };
export function branchesView(root, plan, state) {
  const { branch, pattern } = branchOpts(root), names = branch === "auto" ? pattern : branch; if (!(plan.todos ?? []).length) return [];
  return [...new Set(plan.todos.map((t) => t.repo))].map((repo) => {
    const i = state.execution?.repos?.[repo] ?? {}, l = levelNow(plan, state, repo), made = i.branch; let on = null; if (!made) try { on = headOf(repoDir(root, plan, repo)); } catch { /* repo not declared */ }
    const stays = branch === "current" || (branch === "auto" && on && !PROTECTED.test(on) && !Object.keys(state.execution?.repos ?? {}).length);
    return { repo, ...l, name: made ?? (stays && on ? on : branchName(names, { id: plan.id, level: l.level })), made: !!made, stays: !made && stays ? true : undefined, choose: names.includes("{tipo}") && !(stays && !made) && !(made && made !== branchName(names, { id: plan.id, level: i.level ?? "" })), real: i.real };
  });
}

// Another level chosen by the user. The branch already made takes the new name, as long as nobody else can have it.
export async function setLevel(root, id, repo, level) {
  if (!LEVELS.includes(level)) throw new Error("Scegli patch, minor o major");
  const plan = loadPlan(root, id), state = loadState(root, id), i = state.execution?.repos?.[repo]; if (!(plan.todos ?? []).some((t) => t.repo === repo)) throw new Error("Repo sconosciuto");
  let name; if (i?.branch && i.branch !== i.from) {
    if (state.execution.status === "running") throw new Error("Il branch cambia nome quando il lavoro è fermo");
    const { branch, pattern } = branchOpts(root), names = branch === "auto" ? pattern : branch, dir = repoDir(root, plan, repo), has = async (ref) => (await git(dir, ["rev-parse", "--verify", "--quiet", ref])).code === 0;
    name = branchName(names, { id: plan.id, level });
    if (name !== i.branch) {
      if (await has(`refs/remotes/origin/${i.branch}`)) throw new Error(`${i.branch} è già su Azure: lì il nome non lo cambio`);
      if (await has(`refs/heads/${name}`)) throw new Error(`C'è già un branch ${name}`);
      const r = await git(dir, ["branch", "-m", i.branch, name]); if (r.code !== 0) throw new Error(`Non riesco a cambiare nome a ${i.branch}: ${clip(r.err, 200)}`);
    }
  }
  updateState(root, id, (s) => { s.levels = { ...s.levels, [repo]: level }; const x = s.execution.repos?.[repo]; if (x && name) Object.assign(x, { branch: name, level, real: higher(level, x.real) }); });
  return { branch: name ?? null };
}
