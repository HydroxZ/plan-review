// Similar cases: which past changes are worth looking at before this one, and what they teach. No AI and no external service.
// A word counts more in a title than in a file name, more if it is rare, and it also finds its translations (words.mjs).
// What is found gets a grade: «molto simile», «in parte», «stesso tipo»; what shares only a common word is not shown.
import fs from "node:fs";
import path from "node:path";
import { clip, matchesAny, now, readJson, writeJson } from "./util.mjs";
import { also, stem, tokens, words } from "./words.mjs";
import { azureConfigs, categoriesOf, kindsOf, loadHistory } from "./history.mjs";
import { loadTeam } from "./bootstrap.mjs";
import { loadState, planDir, plansDir } from "./store.mjs";

export const similarFile = (root, id) => path.join(planDir(root, id), "similar.json");
export const loadSimilar = (root, id) => readJson(similarFile(root, id), null);
export const GRADES = { molto: "molto simile", parte: "simile in parte", tipo: "stesso tipo di modifica" };

// Words of the parameters that name things (entity, field, label, screen, message), not repos or options.
export const paramWords = (params) => Object.entries(params ?? {}).filter(([k, v]) => !/Repo$/.test(k) && typeof v === "string" && v.length > 2 && !/^(sì|si|no|testo|tutti|fe\+be|solo-fe|solo-be)$/i.test(v)).map(([, v]) => v);
const bare = (f) => path.basename(f).replace(/\.\w+$/, ""), filesOf = (c) => [...new Set(c.commits.flatMap((x) => x.files.map((f) => `${x.repo}:${f}`)))];

// ---------------- the index: words of each case by field, counted once per history
// Weights tried on the history of three real projects (8000 changes): does the first case found touch the same files as the change asked for?
const FIELDS = [["title", 2], ["pr", 1.2], ["commit", 1.2], ["files", 1], ["names", 0.7], ["texts", 0.7], ["body", 0.6]];
const uniq = (list) => [...new Set(list)];
function fieldsOf(c) {
  // A plan made from a template shares the template's boilerplate with every sibling: only its own words count.
  const plan = c.source === "plan" ? (c.template ? paramWords(c.params) : [...(c.decisions ?? []).map((d) => d.title), c.why]) : [], other = (l) => l.filter((t) => t && t !== c.title);
  return {
    title: tokens(c.title), pr: tokens(other(uniq(c.prs.map((p) => p.title))).join(" ")), commit: tokens(other(uniq(c.commits.map((x) => x.subject))).join(" ")),
    files: uniq(c.commits.flatMap((x) => x.files.map(bare))).flatMap(tokens), names: uniq(uniq(c.commits.flatMap((x) => x.names ?? [])).slice(0, 80).flatMap(tokens)),
    texts: uniq(tokens([...uniq(c.commits.flatMap((x) => x.texts ?? [])).slice(0, 15), ...plan].join(" "))),
    body: tokens([c.workItem?.tags, clip(c.workItem?.descriptionFull || c.workItem?.description, 1500), clip(c.workItem?.acceptance, 1500), ...c.prs.map((p) => p.description)].filter(Boolean).join(" ")),
  };
}
const ready = new WeakMap();
function indexOf(history) {
  let ix = ready.get(history); if (ix) return ix; const post = new Map(), sum = {}, len = [], fileDf = new Map();
  history.cases.forEach((c, i) => {
    const f = fieldsOf(c); len[i] = {};
    for (const [name] of FIELDS) { len[i][name] = f[name].length; sum[name] = (sum[name] ?? 0) + f[name].length; for (const w of f[name]) { let m = post.get(w); if (!m) post.set(w, (m = new Map())); let e = m.get(i); if (!e) m.set(i, (e = {})); e[name] = (e[name] ?? 0) + 1; } }
    for (const k of filesOf(c)) fileDf.set(k, (fileDf.get(k) ?? 0) + 1);
  });
  const n = history.cases.length || 1; ix = { post, len, n, fileDf, avg: Object.fromEntries(FIELDS.map(([k]) => [k, Math.max(1, sum[k] / n)])) }; ready.set(history, ix); return ix;
}

// text: what is asked; more: other words that help but do not have to be there; files: the files (or globs) that will change;
// likely: the files the request is probably about, [["repo:file", 0-1]], from reading.mjs
export function similar(history, { text = "", more = "", kind = null, files = [], likely = [], exclude = [], limit = 3, glossary = {}, votes = null } = {}) {
  if (!history?.cases?.length) return []; const ix = indexOf(history), N = ix.n, kinds = kind ? [kind] : kindsOf(text);
  // 1. The words of the request, each with its translations
  const groups = new Map(), low = ` ${text.toLowerCase()} `, order = [];
  const add = (w, shown, base) => { const s = stem(w); if (s.length < 2) return; order.push(s); if (!groups.has(s)) groups.set(s, { word: shown ?? w, base, alts: new Map(also(s, history.lexicon)) }); };
  for (const w of words(text)) add(w, w, 1); const asked = groups.size; for (const w of words(more)) if (!groups.has(stem(w))) add(w, w, 0.25);
  for (const [k, v] of Object.entries(glossary ?? {})) if (k && low.includes(k.toLowerCase())) { const mine = tokens(k).map((w) => groups.get(w)).filter(Boolean); for (const w of tokens(v)) for (const g of mine) if (!g.alts.has(w)) g.alts.set(w, 0.7); }
  const hits = new Map(), at = (i) => hits.get(i) ?? hits.set(i, { score: 0, got: 0, hit: [], strong: 0 }).get(i); let all = 0;
  for (const g of groups.values()) {
    const seen = new Map(); // case → how much of this word
    for (const [w, x] of g.alts) for (const [i, e] of ix.post.get(w) ?? []) { let tf = 0; for (const [name, fw] of FIELDS) if (e[name]) tf += (fw * e[name]) / (0.5 + (0.5 * ix.len[i][name]) / ix.avg[name]); const v = seen.get(i) ?? { tf: 0, place: 0 }; v.tf += tf * x; v.place = Math.max(v.place, x * (e.title || e.pr || e.commit ? 1 : e.files || e.names || e.texts ? 0.75 : 0.45)); seen.set(i, v); }
    const n = seen.size, idf = Math.log(1 + (N - n + 0.5) / (n + 0.5)), full = Math.log(1 + (N - 0.5) / 1.5); g.idf = n ? idf : full * 0.45; g.none = !n; if (g.base === 1 && n) all += g.idf;
    for (const [i, v] of seen) { const h = at(i); h.score += g.base * idf * ((v.tf * 2.2) / (v.tf + 1.2)); if (g.base === 1) { h.got += g.idf * v.place; h.hit.push(g.word); if (idf > full * 0.35) h.strong++; } }
  }
  { const seen = [...groups.values()].filter((g) => g.base === 1 && !g.none), top = Math.max(0, ...seen.map((g) => g.idf)); for (const g of groups.values()) if (g.base === 1 && g.none) all += Math.min(g.idf, top); } // a word nobody ever used is the new thing: it counts little
  // 2. Two words next to each other in the request and in the title: «partita iva», «codice cliente»
  const couples = order.slice(0, 24).map((w, i, l) => [w, l[i + 1]]).filter(([a, b]) => b && a !== b && groups.get(a).base === 1 && groups.get(b).base === 1);
  // 3. The same files
  const wanted = files.filter((f) => !/^\*\*\/\*/.test(f)), exact = new Set(wanted.filter((f) => !/[*?{]/.test(f)).map((f) => bare(f).toLowerCase())), globs = wanted.filter((f) => /[*?{]/.test(f)), names = new Map();
  if (wanted.length) for (const [k, n] of ix.fileDf) { const f = k.slice(k.indexOf(":") + 1); if (exact.has(bare(f).toLowerCase()) || (globs.length && matchesAny(f, globs))) { const e = exact.has(bare(f).toLowerCase()), v = Math.log(1 + N / n) / Math.log(1 + N); names.set(k, e ? (n <= 8 ? Math.max(0.8, v) : v) : v * 0.4); } }
  // 4. The files the request is probably about: who changed them before did something close to it
  const guess = new Map(); let gTop = 0, sTop = 0; if (likely.length) { const w = new Map(likely.slice(0, 30).map(([k, s]) => [k, s ** 4])); history.cases.forEach((c, i) => { let v = 0; const l = filesOf(c); for (const k of l) { const x = w.get(k); if (x) v += x / Math.log2(2 + ix.fileDf.get(k)); } if (v) { v /= Math.max(1, l.length) ** 0.3; guess.set(i, v); if (v > gTop) gTop = v; } }); for (const h of hits.values()) if (h.score > sTop) sTop = h.score; }
  const today = Date.now(), out = [], mean = asked ? all / asked : 1;
  history.cases.forEach((c, i) => {
    if (exclude.includes(c.id)) return; const h = hits.get(i), g = (guess.get(i) ?? 0) / (gTop || 1), same = kinds.length && c.kinds?.some((k) => kinds.includes(k)); let shared = [], fs0 = 0;
    if (names.size) for (const k of filesOf(c)) { const w = names.get(k); if (w) { fs0 += w; shared.push([k, w]); } }
    if (!h && !shared.length && !same && g < 0.5) return; const cover = h && all ? h.got / all : 0; let score = (h?.score ?? 0) + 0.6 * (sTop || 1) * g;
    const title = h && couples.length ? tokens(c.title) : null; if (title) for (const [a, b] of couples) { const x = groups.get(a).alts, y = groups.get(b).alts; for (let j = 0; j + 1 < title.length; j++) if (x.has(title[j]) && y.has(title[j + 1])) { score += (groups.get(a).idf + groups.get(b).idf) * 0.35; break; } }
    const fileScore = Math.min(3, fs0); score += fileScore * mean * 0.8; if (same) score = score * 1.15 + 0.4;
    // Without commits there is nothing to copy; a change of sixty files is a bad example; a reverted one is a warning
    const n = filesOf(c).length; score *= (n ? 1 : c.source === "plan" ? 0.8 : 0.55) * (n > 25 ? 0.75 : 1) * (c.reverted ? 0.5 : 1); const v = votes?.(c.id) ?? 1; if (!v) return; score *= v;
    score *= 1 + 0.25 * 0.5 ** ((c.date ? Math.max(0, today - Date.parse(c.date)) : 730 * 864e5) / (60 * 864e5)); // what was done lately is closer to how it is done now
    const good = v > 1, words = h?.hit.length ?? 0, grade = (cover >= 0.6 && (words >= 2 || asked === 1)) || (fileScore >= 1.5 && cover >= 0.3) || (g >= 0.6 && cover >= 0.4) || (good && cover >= 0.3) ? "molto" : (cover >= 0.34 && (words >= 2 || asked <= 2) && h.strong) || (g >= 0.4 && cover >= 0.12) || (fileScore >= 0.8 && (cover >= 0.12 || shared.some(([, w]) => w >= 0.8))) || fileScore >= 1.6 ? "parte" : same && n && n <= 25 && !c.reverted ? "tipo" : null;
    if (grade) out.push({ case: c, score: Math.round(score * 100) / 100, cover: Math.round(cover * 100) / 100, hit: h?.hit ?? [], sameKind: !!same, grade, shared: shared.sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => bare(k.slice(k.indexOf(":") + 1))), voted: good || undefined });
  });
  out.sort((a, b) => b.score - a.score || String(b.case.date).localeCompare(String(a.case.date)));
  const real = out.filter((x) => x.grade !== "tipo").slice(0, limit); return real.length ? real : out.slice(0, Math.min(2, limit)); // nothing about the same thing: at least how such a change is made here
}

// ---------------- short form, for an agent or the page: about 300-450 characters per case
export function compactCase({ case: c, score, hit, grade = null, shared = [], voted }) {
  const files = uniq(c.commits.flatMap((x) => x.files));
  return {
    id: c.id, source: c.source, ticket: c.ticket, title: c.title, date: c.date, kinds: c.kinds, repos: c.repos, score, hit, grade, shared, ...(voted && { voted }),
    workItem: c.workItem ? { id: c.workItem.id, type: c.workItem.type, state: c.workItem.state, url: c.workItem.url, acceptance: clip(c.workItem.acceptance ?? "", 400) } : null,
    prs: c.prs.map((p) => ({ id: p.id, repo: p.repo, title: p.title, url: p.url })).slice(0, 4),
    commits: c.commits.map((x) => ({ repo: x.repo, sha: x.sha.slice(0, 9), subject: x.subject })).slice(0, 6),
    files: files.slice(0, 12), fileCount: files.length, reviews: (c.reviews ?? []).slice(0, 4), fixedBy: c.fixedBy ?? [], ...(c.reverted && { reverted: true }),
    plan: c.plan ?? null, template: c.template ?? null, decisions: c.decisions ?? [], failures: c.failures ?? [],
  };
}
export function formatCases(list, teach = null) {
  if (!list.length) return "nessun caso simile nello storico";
  const text = list.map((x) => {
    const c = x.case ? compactCase(x) : x, L = [`${c.ticket ? `[${c.ticket}] ` : ""}${c.title} · ${c.grade ? `${GRADES[c.grade]} · ` : ""}${c.kinds?.join("/") || c.source} · ${c.date || "?"} · ${c.repos?.join(", ") || "-"}`];
    const links = [c.workItem && `work item ${c.workItem.url}`, c.prs.length && `PR ${c.prs.map((p) => `${p.id} (${p.repo})`).join(", ")}`].filter(Boolean);
    if (links.length) L.push(`  ${links.join(" · ")}`);
    if (c.commits.length) L.push(`  commit: ${c.commits.slice(0, 3).map((k) => `${k.repo}@${k.sha}`).join(", ")}`);
    if (c.files.length) L.push(`  file: ${c.files.map((f) => path.basename(f)).slice(0, 9).join(", ")}${c.fileCount > 9 ? ` (+${c.fileCount - 9})` : ""}`);
    if (c.reviews.length) L.push(`  review: ${c.reviews.slice(0, 3).map((r) => `«${clip(r.text, 110)}» (${r.repo})`).join(" · ")}`);
    if (c.reverted) L.push("  ATTENZIONE: questa modifica è stata annullata dopo, non copiarla");
    if (c.fixedBy?.length) L.push(`  corretto poco dopo: ${c.fixedBy.slice(0, 2).map((f) => `«${clip(f.title, 90)}» (${f.date}, ${f.files.join(", ")})`).join(" · ")}`);
    if (c.workItem?.acceptance) L.push(`  criteri: ${clip(c.workItem.acceptance, 160)}`);
    if (c.plan) L.push(`  piano ${c.plan}${c.template ? ` (template ${c.template})` : ""}: ${c.decisions.slice(0, 3).map((d) => `${d.id} ${d.title} [${d.status}]`).join(" · ") || "-"}`);
    if (c.failures.length) L.push(`  problemi: ${c.failures.slice(0, 2).join(" · ")}`);
    const why = [c.hit?.length && `in comune: ${c.hit.slice(0, 6).join(", ")}`, c.shared?.length && `stessi file: ${c.shared.join(", ")}`, c.voted && "segnato utile dall'utente", c.foundBy && `trovato da: ${c.foundBy}`].filter(Boolean); if (why.length) L.push(`  ${why.join(" · ")}`);
    return L.join("\n");
  }).join("\n"), T = teachText(teach); return T.length ? `${text}\nDa questi casi:\n- ${T.join("\n- ")}` : text;
}
export const teachText = (t) => [
  ...(t?.also ?? []).map((a) => `in ${a.count} casi su ${a.of} è stato toccato anche ${a.name} (es. ${a.file}), il piano no`),
  ...(t?.together ?? []).map((a) => `${a.count} volte su ${a.of} chi ha cambiato ${path.basename(a.file)} ha cambiato anche ${a.other}, il piano no`),
];

// ---------------- what the cases teach about this plan: what they touched and the plan does not
export function teachOf(history, plan, list) {
  const mine = (plan.todos ?? []).flatMap((t) => (t.allowedFiles ?? []).map((g) => [t.repo, g])); if (!mine.length || plan.look) return null;
  const has = (repo, f) => mine.some(([r, g]) => r === repo && matchesAny(f, [g])), cats = new Set(mine.flatMap(([, g]) => categoriesOf(g.replace(/\*\*\/?/g, "x/").replace(/\*/g, "X")))), repos = new Set(mine.map(([r]) => r));
  const near = list.map((x) => x.case).filter((c) => c.commits?.length && !c.reverted), seen = new Map();
  for (const c of near) { const here = new Set(); for (const x of c.commits) if (repos.has(x.repo)) for (const f of x.files) { if (has(x.repo, f)) { for (const k of categoriesOf(f)) cats.add(k); continue; } for (const k of categoriesOf(f)) if (!here.has(k)) { here.add(k); const e = seen.get(k) ?? { name: k, count: 0, of: near.length, file: `${x.repo}/${f}` }; e.count++; seen.set(k, e); } } }
  const also = near.length < 2 ? [] : [...seen.values()].filter((e) => !cats.has(e.name) && e.count >= 2 && e.count / e.of >= 0.6).sort((a, b) => b.count - a.count).slice(0, 4);
  // Files that nearly always change together
  const own = mine.filter(([, g]) => !/[*?{]/.test(g)), changes = new Map(), pairs = new Map(), keys = new Set(own.map(([r, f]) => `${r}:${f}`));
  if (keys.size) for (const c of history.cases) { const all = filesOf(c); if (all.length < 2 || all.length > 25) continue; for (const k of all) if (keys.has(k)) { changes.set(k, (changes.get(k) ?? 0) + 1); const m = pairs.get(k) ?? new Map(); for (const o of all) if (o !== k) m.set(o, (m.get(o) ?? 0) + 1); pairs.set(k, m); } }
  const together = new Map(); for (const [k, n] of changes) if (n >= 4) for (const [o, x] of pairs.get(k)) { const i = o.indexOf(":"), repo = o.slice(0, i), f = o.slice(i + 1); if (x / n >= 0.65 && !has(repo, f) && !/(^|\/)(pom\.xml|package\.json|change-?log[^/]*)$/i.test(f) && (together.get(o)?.count ?? 0) < x) together.set(o, { file: k.slice(k.indexOf(":") + 1), other: `${repo}/${f}`, count: x, of: n }); }
  return { also, together: [...together.values()].sort((a, b) => b.count / b.of - a.count / a.of || b.count - a.count).slice(0, 4) };
}

// ---------------- «Utile» and «Non c'entra»: the user's word counts for this plan and for the requests that say the same things
const votesFile = (root) => path.join(plansDir(root), "similar-votes.json"), loadVotes = (root) => readJson(votesFile(root), { votes: [] }).votes;
export function voteCase(root, plan, id, good) {
  const votes = loadVotes(root).filter((v) => !(v.plan === plan.id && v.case === id)); if (good !== null) votes.push({ plan: plan.id, case: id, good: !!good, words: uniq(tokens(askedBy(plan))), at: now() });
  writeJson(votesFile(root), { votes: votes.slice(-500) }); return similarForPlan(root, plan);
}
export function votesOf(root, planId, text) {
  const all = loadVotes(root); if (!all.length) return null; const q = new Set(tokens(text)), by = new Map();
  for (const v of all) { const own = v.plan === planId, near = own || v.words.filter((w) => q.has(w)).length / Math.max(1, Math.min(v.words.length, q.size)) >= 0.6; if (near) by.set(v.case, own ? (v.good ? 1.6 : 0) : Math.min(by.get(v.case) ?? 9, v.good ? 1.3 : 0.4)); }
  return (id) => by.get(id) ?? 1;
}

// ---------------- the cases of a plan, kept next to it (not in the plan: no new version, no new hash)
// From a template the todos are boilerplate: the request is in the title and the parameters. A question has no todos: its own words and its cause.
export const askedBy = (plan) => (plan.look ? [plan.title, plan.look.question] : plan.template ? [plan.title, ...paramWords(plan.template.params)] : [plan.title]).filter(Boolean).join(" ");
export function similarForPlan(root, plan, { limit = 3, likely = [] } = {}) {
  const history = loadHistory(root); if (!history) return null; const text = askedBy(plan), old = fs.existsSync(similarFile(root, plan.id)) ? loadSimilar(root, plan.id) : null;
  const places = plan.look ? [...(loadState(root, plan.id).look?.errors?.groups ?? []).flatMap((g) => g.places ?? []), ...(plan.look.rules ?? [])].filter((p) => p.file).slice(0, 6) : [];
  const more = (plan.look ? [plan.look.cause] : plan.template ? [] : [plan.why, ...(plan.todos ?? []).map((t) => t.text)]).filter(Boolean).join(" "), votes = votesOf(root, plan.id, text);
  const list = similar(history, { text, more, kind: plan.template?.id ?? null, files: [...(plan.todos ?? []).flatMap((t) => t.allowedFiles ?? []), ...places.map((p) => p.file)], likely, exclude: [`plan:${plan.id}`], limit, glossary: loadTeam(root)?.glossary, votes });
  const cases = list.map(compactCase), have = new Set(cases.map((c) => String(c.ticket))), fromAzure = (old?.cases ?? []).filter((c) => c.foundBy && !have.has(String(c.ticket)) && (votes?.(c.id) ?? 1) > 0); // what Azure's search had found stays
  const saved = { plan: plan.id, at: now(), indexAt: history.builtAt, looked: history.cases.length, cases: [...cases, ...fromAzure].slice(0, limit + 2), teach: teachOf(history, plan, list.filter((x) => x.grade !== "tipo")) };
  fs.mkdirSync(planDir(root, plan.id), { recursive: true }); writeJson(similarFile(root, plan.id), saved); return saved;
}

// Work items found by Azure's own text search: older or ticketless cases that the index does not hold. Azure wants every word
// to be there, so a whole title finds nothing: the two rarest words first, then any of the rarest. The answers get a grade like the others.
export async function addAzureMatches(root, saved, client, text, { max = 2 } = {}) {
  if (!client?.search || !saved) return saved; const cfg = Object.values(azureConfigs(root))[0], history = loadHistory(root); if (!cfg || !history) return saved;
  const ix = indexOf(history), rare = uniq(words(text)).filter((w) => w.length > 2).map((w) => [w, ix.post.get(stem(w))?.size ?? 0]).sort((a, b) => (a[1] || 3) - (b[1] || 3)).map(([w]) => w), tries = uniq([rare.slice(0, 2).join(" "), rare.slice(0, 3).join(" OR ")]).filter(Boolean), found = new Map(); let error = null;
  for (const q of tries) { const r = await client.search(cfg, q, 10); if (!r.ok) { error = r.error; break; } for (const w of r.data) found.set(String(w.id), w); if (found.size >= 5) break; }
  if (error && !found.size) return { ...saved, azureError: error };
  const have = new Set(saved.cases.map((c) => String(c.ticket))), votes = saved.plan ? votesOf(root, saved.plan, text) : null, extra = [], news = [...found.values()].filter((w) => !have.has(String(w.id)));
  const blank = news.map((w) => ({ id: `wi:${w.id}`, source: "azure", ticket: String(w.id), title: w.title, date: "", commits: [], prs: [], reviews: [], repos: [], workItem: w, kinds: kindsOf(w.title) }));
  // Their own small index would have no idea of what is rare: they are weighed among all the others.
  const small = { cases: [...history.cases, ...blank], lexicon: history.lexicon };
  if (blank.length) for (const x of similar(small, { text, limit: 60, votes })) { if (extra.length >= max || x.grade === "tipo" || !found.has(String(x.case.ticket)) || have.has(String(x.case.ticket)) || x.case.source === "plan") continue; have.add(String(x.case.ticket)); extra.push({ ...compactCase(x), foundBy: "ricerca Azure" }); }
  const out = { ...saved, cases: [...saved.cases.filter((c) => c.grade !== "tipo" || !extra.length), ...extra] }; if (saved.plan) writeJson(similarFile(root, saved.plan), out); return out;
}

// Review notes and later fixes of the similar cases of a plan, for the workers of one repo.
export function lessonsFor(root, planId, repo, max = 4) {
  const cases = (loadSimilar(root, planId)?.cases ?? []).filter((c) => c.grade !== "tipo"), notes = cases.flatMap((c) => (c.reviews ?? []).filter((r) => r.repo === repo).map((r) => `${r.text}${r.file ? ` (${r.file})` : ""}`));
  const fixes = cases.filter((c) => c.repos?.includes(repo)).flatMap((c) => (c.fixedBy ?? []).map((f) => `Soon after a similar change this had to be fixed: ${f.title} (${f.files.join(", ")})`));
  return [...uniq(notes), ...uniq(fixes).slice(0, 2)].slice(0, max);
}
