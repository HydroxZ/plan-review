// The other pull requests of the same task: do the two sides agree, and which one goes out first. And, for what this one changes,
// who else uses it, line by line. It works on the answers of blast.mjs and contract.mjs, which read the files as they are in the pull requests.
import { say } from "./pr-checks.mjs";
import { isTest } from "./codeindex.mjs";

const uniq = (l) => [...new Set(l)], list = (l, n = 3) => (l.length > n ? `${l.slice(0, n).join(", ")} e altri ${l.length - n}` : l.length > 1 ? `${l.slice(0, -1).join(", ")} e ${l.at(-1)}` : l[0] ?? ""), up = (s) => s && s[0].toUpperCase() + s.slice(1);
const COMMON = /^(main|master|develop(ment)?|dev|release\/.*)$/i;
const numbers = (text, rx) => [...String(text ?? "").matchAll(rx)].map((m) => Number(m[1] ?? m[2])).filter(Boolean);
// What a pull request says of itself, in the title and in the branch (a year is not a task) · all: also what it is linked to in Azure
const named = (pr) => new Set(numbers(`${pr.title ?? ""}\n${pr.branch ?? ""}`, /(?:AB)?#(\d{2,7})\b|(?:^|[/_-])(?!(?:19|20)\d\d(?:[-_]|$))(\d{3,7})(?=[-_]|$)/gm));
export const ticketsOf = (pr) => new Set([...(pr.workItems ?? []).map(Number), ...named(pr), ...numbers(pr.description, /AB#(\d{2,7})\b/g)]);
// The tasks written in the messages of the commits: "task #363135", "AB#12", "298247: …"
export const ticketsIn = (commits = []) => new Set(commits.flatMap((c) => numbers(`${c.subject ?? ""}\n${c.body ?? ""}`, /#(\d{2,7})\b|^\s*\[?(\d{5,7})\b/gm)));
/**
 * open: [{ key, repo, id, title, branch, … }] → [{ …, why, sure }], the ones that go with this pull request, and how we know it.
 * near: { prs: linked to the task in Azure, tasks: the other tasks of the same story, commits: of this one, cited: keys of those whose commits speak of this task }
 * on: the keys the user paired by hand, first of all.
 * Being under the same story, or linked to the same item while speaking of another task, is not enough: sure is false, and what they
 * change has to say it (inCommon). A story can hold fifty jobs that have nothing to do with each other.
 */
export function sistersOf(open, key, pr, { prs = [], tasks = [], commits = [], cited = [], on = new Set() } = {}) {
  const own = named(pr), all = ticketsOf(pr), said = ticketsIn(commits), family = new Set([...all, ...tasks]), out = [];
  for (const p of open) {
    if (p.key === key) continue; const A = named(p), B = ticketsOf(p), hit = (a, b) => [...a].find((n) => b.has(n)), clash = own.size && A.size && !hit(own, A), put = (sure, why) => out.push({ ...p, sure, why });
    const same = hit(own, A) ?? (clash ? null : hit(all, B)), told = hit(said, A);
    if (same) put(true, `stesso task ${same}`); else if (p.branch === pr.branch && !COMMON.test(p.branch)) put(true, "stesso nome del branch"); else if (cited.includes(p.key)) put(true, "i suoi commit parlano di questo task");
    else if (told) put(true, `il task ${told} è scritto nei commit di questa PR`); else if (prs.includes(p.id) && !clash) put(true, "collegata allo stesso task su Azure"); else if (on.has(p.key)) put(true, "l'hai abbinata tu"); else if (prs.includes(p.id) || hit(family, B)) put(false, "stessa storia");
  }
  return out.sort((a, b) => on.has(b.key) - on.has(a.key) || b.sure - a.sure).slice(0, 8);
}
// Names that are everywhere: two pull requests that both write "status" have nothing in common
const PLAIN = /^(id|ids|name|type|types|status|state|code|value|values|label|description|title|date|data|key|note|notes|text|list|item|items|content|page|size|total|count|user|users|order|kind|active|enabled|message|error|errors|result|results|response|request|loading|start|end|from|to|created|updated|(created|updated|start|end)(At|By|Date)|version|url|path|filter|filters|sort|index|options|children)$/i;
/** What one changes and the other one writes or takes away: the fields and the calls. Empty: they do not touch each other. */
export function inCommon(a, b) {
  const lines = (p) => (p.files ?? []).filter((f) => !["auto", "mech"].includes(f.group)).flatMap((f) => (f.lines ?? []).filter((l) => l[0] === "+" || l[0] === "-").map((l) => l[2])).join("\n"), out = [];
  for (const [p, text] of [[a, lines(b)], [b, lines(a)]]) for (const c of p.scope?.blast ?? []) {
    if (c.field && c.field.length > 3 && !PLAIN.test(c.field) && new RegExp(`(?<![\\w$])${c.field.replace(/[$]/g, "\\$&")}(?![\\w$])`).test(text)) out.push(c.field);
    const url = c.endpoint?.split(" ").at(-1).split("{")[0].replace(/\/$/, ""); if (url && url.split("/").filter(Boolean).length > 1 && c.change !== undefined && new RegExp(`${url.replace(/[^\w/]/g, "\\$&")}(?![\\w-])`).test(text)) out.push(url);
  }
  return uniq(out);
}

// ---------- what each change is used by: → [{ file, line, name, field, change, points, total, out, tone }]
const targetOf = (blast, c) => (blast?.targets ?? []).find((x) => (c.dto ? x.name === c.dto && x.field === c.field : c.endpoint && x.name === c.endpoint));
export function usesOfPr({ repo, files, scope, blast, sisters = [] }) {
  if (!blast) return []; const here = new Set(files.map((f) => f.path)), theirs = new Map(sisters.map((s) => [s.repo, new Set((s.files ?? []).map((f) => f.path))])), out = [], done = new Set(), near = (f) => files.find((x) => x.path === f)?.at ?? null;
  const put = (t, file, line, c) => {
    const f = files.find((x) => x.path === file); if (!f || f.group === "test") return; const empty = t.isNew && c?.field, all = t.points.filter((p) => !(p.repo === repo && p.file === file) && !isTest(p.file) && (empty ? p.java && ["out", "check"].includes(p.status) && /resta vuoto|non compila/.test(p.use) : c?.change === "gone" ? p.status !== "same" : true));
    const points = all.map((p) => ({ repo: p.repo, file: p.file, line: p.line, name: p.name, use: p.use, pages: p.pages?.slice(0, 2), where: p.repo === repo && here.has(p.file) ? "here" : theirs.get(p.repo)?.has(p.file) ? "with" : "out" })).sort((a, b) => ["out", "with", "here"].indexOf(a.where) - ["out", "with", "here"].indexOf(b.where)), more = empty || c?.change === "gone" ? 0 : t.more ?? 0, total = points.length + more, n = points.filter((p) => p.where === "out").length + more;
    if (!total && (empty || !c || (c.change === "new" && !c.endpoint))) return;
    out.push({ file, line, name: t.name, field: t.field, kind: t.kind, change: c?.change, empty: empty || undefined, points: points.slice(0, 10), total, out: n, doubt: blast.partial && !total ? true : undefined });
  };
  for (const c of scope.blast) { const t = targetOf(blast, c); if (!t || c.repo && c.repo !== repo) continue; done.add(t); put(t, c.at, c.line ?? near(c.at), c); }
  for (const t of blast.targets) {
    if (done.has(t) || t.repo !== repo || !here.has(t.file)) continue; const f = files.find((x) => x.path === t.file), rx = new RegExp(`\\b(class|interface|enum|record|function|const|type)\\s+${t.name.replace(/[$]/g, "\\$&")}\\b`);
    put(t, t.file, (f.lines ?? []).find((l) => l[1] && l[0] !== "@" && rx.test(l[2]))?.[1] ?? null, null);
  }
  return out;
}

// ---------- notes: only what is certain. called: the names the user reads; the comments are for who works there, so they use the repo's own.
// sisters: the pull requests read together with this one · asked: whether the list of the open ones was readable
export function notesFromUse({ repo, files, scope, blast, sisters = [], asked = false, called = {} }) {
  const out = [], near = (f) => files.find((x) => x.path === f)?.at ?? null, by = new Map(sisters.map((s) => [s.repo, s])), nm = (r) => called[r] ?? r;
  for (const c of scope.blast ?? []) {
    const t = targetOf(blast, c); if (!t || c.change === "new") continue; const who = t.points.filter((p) => !p.service && (p.status === "out" || (p.status === "in" && p.repo !== c.repo))), what = c.field ?? c.endpoint, it = c.dto ? `Il campo «${c.field}»` : `La chiamata ${c.endpoint}`, lo = c.dto ? "lo" : "la"; if (!who.length) continue;
    if ((c.repo ?? repo) !== repo) { // the other pull request takes away something this one still uses
      if (c.change === "new") continue; for (const p of who.filter((x) => x.repo === repo).slice(0, 4)) { const f = files.find((x) => x.path === p.file), s = by.get(c.repo); out.push(say(c.change === "gone" ? "fix" : "ask", c.change === "gone" ? `«${what}» non ci sarà più, ma ${p.name} ${lo} usa ancora` : c.change === "type" ? `«${what}» cambia tipo` : `«${what}» diventa obbligatorio`, `${c.change === "gone" ? `Lo toglie` : c.change === "type" ? `Da ${c.from} a ${c.to}, nella` : `Lo chiede`}${c.change === "type" ? "" : " la"} PR #${s?.id} (${nm(c.repo)}), ${s?.sure === false ? "della stessa storia" : "dello stesso task"}.${f ? "" : ` Il punto è ${p.file}, che questa PR non tocca.`}`, f ? p.file : null, f ? p.line : null, f ? p.text ?? what : `${what} ${p.file}`, c.change === "gone" ? `La PR #${s?.id} di ${c.repo} toglie «${what}», ma ${p.name} (${p.file}) lo usa ancora.` : c.change === "type" ? `La PR #${s?.id} di ${c.repo} cambia «${what}» da ${c.from} a ${c.to}: ${p.name} lo gestisce già?` : `La PR #${s?.id} di ${c.repo} rende «${what}» obbligatorio: ${p.name} lo manda sempre?`)); }
      continue;
    }
    const names = list(uniq(who.map((p) => p.name))), where = uniq(who.map((p) => p.repo)), here = uniq(where.map(nm)), line = c.line ?? near(c.at), one = who.length === 1, others = where.filter((r) => r !== repo), withPr = others.filter((r) => by.has(r)), alone = others.filter((r) => !by.has(r));
    const after = !others.length ? "" : withPr.length ? ` C'è già la PR #${by.get(withPr[0]).id} in ${nm(withPr[0])}, ma ${lo} usa ancora.` : asked ? ` In ${list(alone.map(nm))} non ho trovato una PR aperta per questo task.` : " Se c'è una PR anche lì, vanno rilasciate insieme.", ask = withPr.length ? `Nella PR #${by.get(withPr[0]).id} è rimasto: lo sistemiamo lì?` : "C'è già una PR anche lì?";
    if (c.change === "gone") out.push(say("fix", `${it} sparisce, ma qualcuno ${lo} usa ancora`, `${one ? "Lo usa" : "Lo usano"} ${names} (${list(here)}).${after}`, c.at, line, what, `${c.dto ? `Il campo «${c.field}» di ${c.dto}` : c.endpoint} qui sparisce, ma ${lo} ${one ? "usa" : "usano"} ancora ${names} (${list(where)}). ${ask}`));
    else if (c.change === "type") out.push(say("ask", `${it} cambia tipo`, `Da ${c.from} a ${c.to}. Lo ${one ? "legge" : "leggono"} ${names} (${list(here)}).`, c.at, line, c.field, `«${c.field}» passa da ${c.from} a ${c.to}: ${names} (${list(where)}) lo ${one ? "gestisce" : "gestiscono"} già?`));
    else if (c.change === "required" && who.some((p) => p.status === "out")) out.push(say("ask", `«${c.field}» diventa obbligatorio per chi chiama`, `${one ? "Manda" : "Mandano"} questi dati: ${names} (${list(here)}). Senza il campo la chiamata viene rifiutata.`, c.at, line, c.field, `«${c.field}» ora è obbligatorio: ${names} (${list(where)}) lo ${one ? "manda" : "mandano"} sempre?`));
  }
  // Java against zod, field by field: only what this pull request writes, and only what breaks
  const told = new Set((scope.blast ?? []).filter((c) => c.change === "gone" && c.field).map((c) => c.field)), mine = (s) => (s?.file.startsWith(`${repo}/`) ? { file: s.file.slice(repo.length + 1), line: s.line } : null);
  for (const r of differences(blast?.mirror, repo).filter((x) => !x.soft && !told.has(x.name)).slice(0, 8)) {
    const a = mine(r.left) ?? mine(r.right), b = mine(r.left) ? r.right : r.left, f = a && files.find((x) => x.path === a.file); if (!f && !r.near) continue;
    out.push(say(/vuot/.test(r.diff) ? "ask" : "fix", `«${r.name}» non combacia tra backend e frontend`, `${up(r.diff)}.${b ? ` L'altro lato è in ${b.file}, riga ${b.line}.` : ""}${r.fix ? ` Di solito si sistema così: ${r.fix}.` : ""}`, f ? a.file : null, f ? a.line : null, `${r.be} ${r.fe}`, `«${r.name}»: ${r.diff}.${r.fix ? ` Proporrei ${r.fix}.` : ""}`));
  }
  return out;
}
// soft: the page simply does not know the field yet · near: one of the two sides is in this repo
export function differences(mirror, repo) {
  const seen = new Set(); return (mirror?.rows ?? []).filter((r) => r.planned && r.diff && !seen.has(`${r.name}|${r.diff}`) && seen.add(`${r.name}|${r.diff}`)).map((r) => ({ ...r, soft: (!r.right && !/non accetta/.test(r.diff)) || /il form lo manda, il backend non lo legge/.test(r.diff) || undefined, near: [r.left, r.right].some((s) => s?.file.startsWith(`${repo}/`)) }));
}

// ---------- which one first. p: the pull request that changes what is offered · c: the one that uses it
const said = (part, sign) => { const l = (part.files ?? []).filter((f) => !["auto", "test"].includes(f.group)).flatMap((f) => (f.lines ?? []).filter((x) => x[0] === sign).map((x) => x[2])).join("\n"); return (w) => new RegExp(`(?<![\\w$])${w.replace(/[^\w]/g, "\\$&")}(?![\\w$])`).test(l); };
export function orderOf(p, c, blast) {
  const plus = said(c, "+"), minus = said(c, "-"), needs = [], gone = [], wants = [];
  for (const x of p.scope?.blast ?? []) {
    const t = targetOf(blast, x), theirs = (t?.points ?? []).filter((q) => q.repo === c.repo), name = x.field ?? x.endpoint;
    if (x.change === "new" || (x.change === "required" && x.fresh)) { if (x.field ? plus(x.field) : theirs.some((q) => q.status === "in")) needs.push(name); }
    if (x.change === "gone" && (theirs.some((q) => q.status !== "same") || (x.field && minus(x.field)))) gone.push(name);
    if (x.change === "type" && theirs.some((q) => q.status !== "same")) wants.push(name);
    if (x.change === "required" && (t?.endpoints ?? []).some((e) => e.m && e.m !== "GET") && (theirs.length || plus(name))) wants.push(name);
  }
  return { needs: uniq(needs), gone: uniq(gone), wants: uniq(wants), first: needs.length && (gone.length || wants.length) ? "both" : needs.length ? "p" : gone.length || wants.length ? "c" : null };
}
const next = (n) => (/^(frontend|backend)$/i.test(n) ? `il nuovo ${n.toLowerCase()}` : `la nuova versione di ${n}`), art = (n) => (/^(frontend|backend)$/i.test(n) ? `il ${n.toLowerCase()}` : n);
export function orderWords(o, P, C) {
  const q = (l) => list(l.map((x) => `«${x}»`)), p = art(P), c = art(C), cn = next(C), more = (l) => l.length > 1, bad = [o.gone.length && `${p} toglie ${q(o.gone)}, che oggi ${c} usa ancora`, o.wants.length && `${p} cambia o comincia a pretendere ${q(o.wants)}, e ${c} di oggi non è pronto`].filter(Boolean).join(", e ");
  return o.first === "p" ? `Prima ${p}, poi ${c}: ${cn} usa ${q(o.needs)}, che oggi non ${more(o.needs) ? "ci sono" : "c'è"} ancora.` : o.first === "c" ? `Prima ${c}, poi ${p}: ${bad}.` : o.first === "both" ? `Vanno rilasciate insieme: ${cn} aspetta ${q(o.needs)}, e ${bad}.${o.gone.length ? ` Se non si può, ${p} tiene per un po' anche ${q(o.gone)}.` : ""}` : null;
}
/** For the page: how this pull request and one of the same task go together → { same, diffs, order } */
export function together(main, s, blast, called = {}) {
  const nm = (r) => called[r] ?? r, both = (r) => [r.left, r.right].filter(Boolean).every((x) => [main.repo, s.repo].some((n) => x.file.startsWith(`${n}/`))), rows = (blast?.mirror?.rows ?? []).filter((r) => r.planned && both(r)), bad = differences(blast?.mirror, main.repo).filter(both), names = uniq(rows.filter((r) => !r.diff && !bad.some((b) => b.name === r.name)).map((r) => r.name));
  const [p, c] = main.scope?.blast.length ? [main, s] : [s, main], o = p.repo !== c.repo ? orderOf(p, c, blast) : null;
  return { apart: !names.length && !bad.length || undefined, same: names, diffs: bad.slice(0, 6).map((r) => ({ name: r.name, text: r.diff, soft: r.soft, left: r.left && { file: r.left.file, line: r.left.line }, right: r.right && { file: r.right.file, line: r.right.line } })), order: o ? orderWords(o, nm(p.repo), nm(c.repo)) : null, first: o?.first === "both" ? "both" : o?.first === "p" ? p.repo : o?.first === "c" ? c.repo : null };
}
