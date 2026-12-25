// Where a branch comes from: a tag, the branch it goes back to, or another one. Git keeps no such record: this is read from
// the history of the commits. No tag is downloaded and the folder of the user is not touched: the names of the tags are only asked for.
import { git } from "./git.mjs";

const SHARED = /^(main|master|trunk|develop(ment)?|dev|staging|integration|(release|hotfix|support|rel)([/_-].*)?)$/i, LOOK = 3000;
const HOUR = 3_600_000, NAMES = (globalThis[Symbol.for("plan-kit.tags")] ??= new Map()); // folder → { at, tags: Map commit → names }
const lines = (r) => (r.code === 0 && r.out ? r.out.split("\n") : []), day = (iso) => { const d = new Date(iso); return isNaN(d) ? null : d.toLocaleDateString("it-IT", { day: "numeric", month: "long", ...(d.getFullYear() !== new Date().getFullYear() && { year: "numeric" }) }); };
export const many = (n, one, more) => (n === 1 ? one : `${n.toLocaleString("it-IT")} ${more}`);

// Every tag with the commit it stands on: those of the PC, and those the server knows. Asked again after an hour.
export async function tagsOf(dir, remote, { timeoutMs = 15_000 } = {}) {
  const had = NAMES.get(dir); if (had && Date.now() - had.at < HOUR) return had.tags;
  const at = new Map(), put = (name, sha) => at.set(name, sha), tags = new Map();
  for (const l of lines(await git(dir, ["for-each-ref", "--format=%(refname:lstrip=2) %(objectname) %(*objectname)", "refs/tags"]))) { const [n, a, b] = l.split(" "); put(n, b || a); }
  const far = await git(dir, ["ls-remote", "--tags", remote], { env: { GIT_TERMINAL_PROMPT: "0" }, timeoutMs });
  for (const l of lines(far)) { const m = l.match(/^([0-9a-f]{40,64})\trefs\/tags\/(.+?)(\^\{\})?$/); if (m && (m[3] || !at.has(m[2]))) put(m[2], m[1]); } // ^{}: the commit under a tag that has its own message
  for (const [n, sha] of at) tags.set(sha, [...(tags.get(sha) ?? []), n]);
  if (far.code === 0) NAMES.set(dir, { at: Date.now(), tags }); return tags;
}
// The name people use: v2.3.0 before build-8841
const best = (names) => [...names].sort((a, b) => /^v?\d+(\.\d+)+/i.test(b) - /^v?\d+(\.\d+)+/i.test(a) || a.length - b.length || a.localeCompare(b));

/**
 * head: the last commit of the branch · to: the last one of the branch it goes to · branch, target: their names
 * → { tags, near, at, commits, behind, updated, through, others, said } or null
 *   tags     the tags that stand exactly where the branch starts · near: { tag, after } the last one before
 *   commits  how many it adds · behind: how many the target has more · updated: when the target was last brought in
 *   through  { tag, commits } it comes from a version that is not in the target · others: [{ branch, commits, shared, foreign }]
 */
export async function originOf({ dir, remote = "origin" }, { head, to, branch, target }) {
  const own = lines(await git(dir, ["rev-list", "--first-parent", `--max-count=${LOOK}`, head, `^${to}`])); if (!own.length) return null;
  const ask = (...a) => git(dir, a, { timeoutMs: 15_000 }), first = own.at(-1), start = lines(await ask("rev-parse", "--verify", "--quiet", `${first}^1`))[0] ?? null, merged = lines(await ask("merge-base", to, head))[0] ?? null;
  const [tags, when, behind, before, sync, holds, log] = await Promise.all([
    tagsOf(dir, remote), start ? ask("show", "-s", "--format=%cI", start) : { code: 1 }, ask("rev-list", "--count", `${head}..${to}`), start ? ask("rev-list", "--first-parent", `--max-count=${LOOK}`, start) : { code: 1 },
    merged && merged !== start ? ask("show", "-s", "--format=%cI", merged) : { code: 1 }, ask("for-each-ref", `--contains=${first}`, "--format=%(refname)", `refs/remotes/${remote}/`), ask("reflog", "show", "--format=%gs", `refs/heads/${branch}`),
  ]);
  const at = own.findIndex((sha, i) => i && tags.has(sha)), old = lines(before).findIndex((sha) => tags.has(sha)), out = {
    commits: own.length, at: when.out || undefined, behind: Number(behind.out) || 0, updated: sync.code === 0 ? sync.out : undefined, tags: start && tags.has(start) ? best(tags.get(start)).slice(0, 2) : undefined,
    near: old > 0 ? { tag: best(tags.get(lines(before)[old]))[0], after: old } : undefined, through: at > 0 && !SHARED.test(branch) ? { tag: best(tags.get(own[at]))[0], commits: own.length - at } : undefined,
  };
  // Other branches that hold its first commit: it started from one of them, or one of them from it. In both cases those commits arrive with the merge.
  const prefix = `refs/remotes/${remote}/`, others = lines(holds).map((r) => r.slice(prefix.length)).filter((b) => b && b !== "HEAD" && b !== branch && b !== target).sort((a, b) => SHARED.test(b) - SHARED.test(a) || a.localeCompare(b)), found = [];
  if (!SHARED.test(branch)) for (const b of others.slice(0, 6)) { // a whole version or develop that goes back to main brings everything on purpose
    const mine = Number((await ask("rev-list", "--first-parent", "--count", head, `^${to}`, `^${prefix}${b}`)).out) || 0; if (!mine) continue; // that branch holds all of this one, so it comes after
    if (mine >= own.length) continue; const who = lines(await ask("show", "-s", "--format=%ae", own[mine], own[0])); found.push({ branch: b, commits: own.length - mine, shared: SHARED.test(b) || undefined, foreign: (who[0] && who[1] && who[0].toLowerCase() !== who[1].toLowerCase()) || undefined });
  }
  if (found.length) out.others = found.sort((a, b) => !!b.shared - !!a.shared || b.commits - a.commits).slice(0, 3);
  const said = lines(log).at(-1)?.match(/^branch: Created from (.+)$/)?.[1].replace(/^refs\/(heads|tags|remotes\/[^/]+)\//, "").replace(new RegExp(`^${remote}/`), ""); // only who opened it on this PC has this line
  if (said && said !== "HEAD" && said !== branch && !/^[0-9a-f]{7,64}$/.test(said)) out.said = said;
  return out;
}

// The one that says it best: another branch, or a version that never went back into the target; whichever is closer to this work
const fromElsewhere = (o) => { const b = o.others?.find((x) => x.shared) ?? o.others?.find((x) => x.foreign); return o.through && !(b && b.commits >= o.through.commits && b.shared) ? { tag: o.through.tag, commits: o.through.commits } : b ?? null; };
// In words. → [where it starts, how old it is], the first is always there
export function originWords(o, target) {
  if (!o) return []; const other = fromElsewhere(o), on = o.at && day(o.at), L = [];
  if (other?.tag) L.push(`Parte dal tag ${other.tag}, che in ${target} non c'è ancora.`);
  else if (other) { const after = o.through ? other.commits - o.through.commits : -1; L.push(`Parte da ${other.branch}${after < 0 ? "" : after ? `, ${many(after, "un commit", "commit")} dopo il tag ${o.through.tag}` : `, dal tag ${o.through.tag}`}, non da ${target}.`); }
  else if (o.tags) L.push(o.tags.includes(o.said) ? `Parte dal tag ${o.said}: così l'hai creato su questo PC.` : o.said === target ? `Parte da ${target}, dal commit del tag ${o.tags[0]}.` : `Parte dal commit de${o.tags.length > 1 ? "i" : "l"} tag ${o.tags.join(" e ")}, che è anche in ${target}.`);
  else L.push(`Parte da ${o.said ?? target}${o.near ? `, ${many(o.near.after, "un commit", "commit")} dopo il tag ${o.near.tag}` : ""}${on ? `, il ${on}` : ""}.`);
  if (o.updated && !other) L.push(`Riallineato a ${target} il ${day(o.updated)}${o.behind ? `; da allora ${target} ha ${many(o.behind, "un commit", "commit")} in più` : ""}.`);
  else if (o.behind) L.push(`Nel frattempo ${target} è andato avanti di ${many(o.behind, "un commit", "commit")}.`);
  return L;
}
// What arrives with the merge and nobody expects: → { kind, title, text, comment } or null
export function originNote(o, target) {
  const x = o && fromElsewhere(o); if (!x) return null; const from = { ...x, n: x.commits }, name = from.tag ? `del tag ${from.tag}` : `di «${from.branch}»`;
  const n = many(from.n, "un commit", "commit");
  return { kind: "ask", title: `Arrivano anche i commit ${name}`, text: `Il branch parte da lì e non da ${target}: con il merge ${from.n === 1 ? "entra" : "entrano"} in ${target} anche ${n} che non ${from.n === 1 ? "è" : "sono"} di questa modifica.`, comment: `Questo branch parte ${from.tag ? `dal tag ${from.tag}` : `da «${from.branch}»`} e non da ${target}: con il merge ${from.n === 1 ? "arriva" : "arrivano"} anche ${n} di lì. È voluto, o lo riallineiamo a ${target}?` };
}
