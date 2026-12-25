// «Add a field»: most of the lines are those of a field that is already there, with another name. Code copies them, the agent takes
// them by number without writing them again, and does what needs a head: conditions, queries, validation, tests.
//   propose({ dir, files, field, type, label, column, maxLength, required, like }) → { like, items: [{ n, file, line, text, was, side }], left: [{ file, line, src }], notes }
//     without like: { offer: [{ name, lines, files }] }, the fields that could be the model; null when there is none
//   takeLines(dir, items, "all" | "1-6,9", { allowed }) → as applyEdits
// Only pieces that speak of that field alone. In doubt a line is left to the agent, with its place.
import fs from "node:fs";
import path from "node:path";
import { outline } from "./outline.mjs";
import { Doc, spotOf } from "./edits.mjs";
import { clean, isTest } from "./codeindex.mjs";
import { clip, matchesAny } from "./util.mjs";

const JAVA = { testo: /^String$/, numero: /^(Integer|int|Long|long)$/, decimale: /^(BigDecimal|Double|double)$/, booleano: /^(Boolean|boolean)$/, data: /^(LocalDate|LocalDateTime|Date|Instant|OffsetDateTime)$/ }, TS = { testo: /\bstring\b/, numero: /\bnumber\b/, decimale: /\bnumber\b/, booleano: /\bboolean\b/, data: /\b(string|date|Date)\b/ };
const NEVER = /^(id|uuid|key|version|name|type|status|value|code|data|items?|password|children|className|title|label|description|error|message|created\w*|updated\w*|modified\w*|deleted\w*|serialVersionUID)$/i;
// "private String vatNumber" of a field, without its annotations and its value: [type, name]
const declared = (L, i) => clean(L.slice(i.from - 1, i.to).join(" ").replace(/"(?:[^"\\]|\\.)*"/g, '""')).replace(/\s*(=.*)?;?\s*$/, "").match(/([\w.]+)(?:<.*>)?\s+(\w+)$/)?.slice(1) ?? ["", ""];
const cut = (s) => s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").toLowerCase().split(/[\s_-]+/).filter(Boolean), up = (w) => w[0].toUpperCase() + w.slice(1), esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// the ways a name is written: camel, Pascal, SNAKE, snake, kebab
const forms = (name) => { const w = cut(name); return [name, up(name), w.join("_").toUpperCase(), w.join("_"), w.join("-")]; };
const finder = (F) => { const k = [...new Set(F)].map((x, i) => (i === 1 ? `(?<=\\b(?:get|set|is|with|has)|(?<![A-Za-z0-9_-]))${esc(x)}` : `(?<![A-Za-z0-9_-])${esc(x)}`)); return new RegExp(`(?:${k.join("|")})(?![A-Za-z0-9])`, "g"); };
const HEAD = /\b(if|else|for|while|switch|case|return|throw|assert\w*|equals|hashCode|toString|compare\w*|sort\w*|select|where|insert|update)\b|&&|\|\||[=!]=|\?(?![.:])|=>/i, ENGLISH = /(^|[/._-])en([/._-]|$)/i;
const pad = (l) => l.match(/^\s*/)[0].length;

export function propose({ dir, files, field, type = "testo", label, column, maxLength, required, like } = {}) {
  if (!field || !JAVA[type]) return null; const F = forms(field), known = finder(F), all = [];
  for (const f of files) { if (isTest(f) || !/\.(java|[jt]sx?|json)$/i.test(f)) continue; try { const abs = path.join(dir, f); if (fs.statSync(abs).size > 600_000) continue; const t = new Doc(abs).t; if (t.match(known)) continue; all.push({ f, t, L: t.split("\n"), java: f.endsWith(".java"), json: f.endsWith(".json") }); } catch { /* not readable */ } if (all.length >= 40) break; }
  if (!all.length) return null;
  for (const x of all) if (x.java) x.items = outline(x.f, x.t).items.flatMap(function deep(i) { return [i, ...(Array.isArray(i.kids) ? i.kids.flatMap(deep) : [])]; });
  const names = new Map(), add = (n, at) => { if (!NEVER.test(n) && n.length > 2 && n !== field) names.set(n, (names.get(n) ?? 0) + at); };
  for (const x of all) { if (x.java) for (const i of x.items) { if (i.kind !== "field" || /\bstatic\b/.test(i.sign)) continue; const [t, n] = declared(x.L, i); if (JAVA[type].test(t)) add(n, 1); } else if (!x.json) for (const l of x.L) { const m = l.match(/^\s*(\w+)\??:\s*(.+?)[,;]?\s*$/); if (m && TS[type].test(m[2]) && !/=>|[<{]/.test(m[2])) add(m[1], 1); } }
  if (like) { const r = copy(all, like, { F, label, column, maxLength, required, type }); if (!r.items.length) return null; r.items.forEach((x, i) => { x.n = i + 1; }); return { like, items: r.items, left: r.left, notes: r.notes }; }
  // Which one is a good model is for who knows the field to say: measured on real changes, the choice of the code was right one time in three
  const near = [...names].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([n]) => ({ n, ...copy(all, n, { F, label, column, maxLength, required, type }) })).filter((x) => x.items.length >= 3 && x.items.length >= x.left.length);
  return near.length ? { offer: near.sort((a, b) => b.files - a.files || a.left.length - b.left.length || a.dropped - b.dropped).slice(0, 6).map((x) => ({ name: x.n, lines: x.items.length, files: x.files })) } : null;
}

function copy(all, twin, { F, label, column, maxLength, required, type }) {
  const G = forms(twin), rx = finder(G), items = [], left = [], notes = new Set(); let files = 0, dropped = 0;
  const say = (s, java) => s.replace(rx, (m, at) => { const i = G.indexOf(m); return column && (i === 2 || i === 3) && java && /name\s*=\s*"$/.test(s.slice(Math.max(0, at - 12), at)) ? (i === 2 ? column.toUpperCase() : column.toLowerCase()) : F[i]; });
  for (const x of all) {
    const hits = x.L.flatMap((l, i) => { rx.lastIndex = 0; return rx.test(l) ? [i] : []; }); if (!hits.length) continue; const taken = new Set(), mine = [];
    const put = (a, b, text, more = {}) => { for (let i = a; i <= b; i++) taken.add(i); const was = x.L.slice(a, b + 1).join("\n"), gap = b > a && !(x.L[a - 1] ?? "").trim() && x.java; mine.push({ file: x.f, line: b + 1, from: a + 1, was, text: `${gap ? "\n" : ""}${text}`, side: "after", ...more }); };
    const list = (a, b, text, tail = ",") => { const end = x.L[b].trimEnd().endsWith(tail); put(a, b, end ? text : `${text.trimEnd()}${tail}`, end ? {} : { side: "before" }); };
    const bareRules = (t) => t.replace(/^[ \t]*@(Pattern|Email|Size|Length|NotNull|NotBlank|NotEmpty|Digits|Min|Max|Positive\w*|Negative\w*|DecimalM\w+|Past\w*|Future\w*|NaturalId|Id|GeneratedValue|Convert|ColumnTransformer)\b(\((?:[^()"]|"(?:[^"\\]|\\.)*"|\([^()]*\))*\))?[ \t]*(\n|(?=\S))/gm, (m) => { drop(m); return ""; });
    const drop = (m) => { dropped++; notes.add(clip(m.trim().replace(/\s+/g, " "), 70)); };
    const typed = (sign) => (sign.match(/[\w.]+/g) ?? []).some((w) => JAVA[type].test(w)); // an accessor of another type says nothing about ours
    if (x.java) for (const i of x.items) {
      const a = i.from - 1, b = i.to - 1; if (!hits.some((h) => h >= a && h <= b) || a < 0) continue;
      if (i.kind === "field" && i.name === twin && !/\bstatic\b/.test(i.sign) && JAVA[type].test(declared(x.L, i)[0])) {
        let t = bareRules(x.L.slice(a, b + 1).join("\n"));
        t = t.replace(/@Column\s*\(([^)]*)\)/, (_, p) => `@Column(${p.split(",").map((y) => y.trim()).filter((y) => !/^(unique|columnDefinition)\b/.test(y) && !(/^nullable\s*=\s*false/.test(y) && !required)).map((y) => (/^length\s*=/.test(y) && maxLength ? `length = ${maxLength}` : y)).join(", ")})`); if (label) t = t.replace(/\b(description|value)\s*=\s*"[^"]*"/g, (m, k) => (/@(Schema|ApiModelProperty)/.test(t) ? `${k} = "${label.replace(/"/g, "'")}"` : m)); put(a, b, say(t, true));
      } else if (i.kind === "method" && b - a <= 9 && [`get${G[1]}`, `set${G[1]}`, `is${G[1]}`, `with${G[1]}`, twin].includes(i.name) && !/\b(if|throw|for)\b/.test(i.body ?? "") && typed(i.sign)) put(a, b, say(bareRules(x.L.slice(a, b + 1).join("\n")), true));
    }
    for (const h of hits) {
      if (taken.has(h)) continue; const l = x.L[h], t = l.trim(); if (/^(\*|\/\/|\/\*|import\b)/.test(t)) continue; let ok = false;
      if (x.json) { const m = l.match(/^(\s*"[^"]*"\s*:\s*)"((?:[^"\\]|\\.)*)"(,?)\s*$/); rx.lastIndex = 0; if (m && rx.test(m[1]) && label && !ENGLISH.test(x.f)) { list(h, h, `${say(m[1])}${JSON.stringify(label)}${m[3]}`); ok = true; } }
      else if (x.java) {
        const T0 = G[1], bean = `(?:get|is)${T0}\\(\\)`, one = [`^[\\w.]+\\.set${T0}\\([\\w.()]*\\.(?:${bean}|${esc(twin)}\\(\\))\\);$`, `^\\.${esc(twin)}\\([\\w.()]*(?:\\.(?:${bean}|${esc(twin)}\\(\\))|\\b${esc(twin)})\\)$`, `^this\\.${esc(twin)}\\s*=\\s*${esc(twin)};$`, `^[\\w.()]*\\.${bean},?$`, `^@Mapping\\((?=[^;]*target\\s*=\\s*"${esc(twin)}")[^;(]*\\)$`].some((r) => new RegExp(r).test(t));
        if (one) { if (/^[\w.()]*\.(get|is)\w+\(\),?$/.test(t)) list(h, h, say(l, true)); else put(h, h, say(l, true)); ok = true; }
        else if (/^(@\w+(\([^)]*\))?\s*)*(final\s+)?[\w.<>]+\s+\w+,?$/.test(t) && !/^(return|new|throw)\b/.test(t) && x.items.some((i) => (i.kind === "constructor" || i.kind === "record") && i.from <= h + 1 && i.to > h)) { list(h, h, say(l.replace(/@(Pattern|Email|Size|NotNull|NotBlank|NotEmpty|Digits)\b(\([^)]*\))?\s*/g, (m) => { drop(m); return ""; }), true)); ok = true; }
      } else {
        const b = prop(x.L, h), e = b ? null : element(x.L, h, rx, G);
        if (b) { const was = x.L.slice(h, b + 1).join("\n"), z = zod(was, { maxLength, drop }); const val = was.replace(/^\s*["']?[\w-]+["']?\??\s*:\s*|[,;]\s*$/g, "").trim(), carries = /^\s*["']?[\w-]+["']?,?\s*$/.test(was) || new RegExp(`^(?:[\\w.?!()]+\\.)?${esc(twin)}(?:\\s*\\?\\?\\s*(?:""|''|null|undefined|0|false))?$|^z\\.|^(?:""|''|null|undefined|0|false|true)$|^(?:string|number|boolean|Date)(?:\\s*\\|\\s*(?:null|undefined))*$`).test(val); if (z != null && carries && !/=>/.test(was) && new RegExp(`^\\s*["']?${esc(twin)}\\b`).test(was)) { const tail = /;\s*$/.test(x.L[b]) ? ";" : ","; list(h, b, say(z), tail); ok = true; } }
        else if (e) { let s = x.L.slice(e[0], e[1] + 1).join("\n"); if (label) s = s.replace(/\b(label|aria-label)=(["'])(?:(?!\2).)*\2/g, (_, k) => `${k}="${label.replace(/"/g, "&quot;")}"`).replace(/(<(?:\w*Label|label)\b[^>]*>)([^<>{}\n]+)(<\/)/g, (_, p, q, r) => `${p}${label}${r}`); put(e[0], e[1], say(s)); ok = true; }
      }
      if (!ok) left.push({ file: x.f, line: h + 1, src: clip(t, 130) });
    }
    if (mine.length) files++; items.push(...mine.sort((p, q) => p.from - q.from));
  }
  return { items, left, notes: [...notes].slice(0, 6), files, dropped };
}
// "name: …," on one line, or a chain that goes on below: → its last line
function prop(L, h) { const m = L[h].match(/^(\s*)["']?[\w-]+["']?\??\s*:\s*(.*)$/); if (!m) { return /^\s*\w+,\s*$/.test(L[h]) ? h : null; } if (/[,;]\s*$/.test(L[h]) && even(L[h])) return h; if (even(L[h]) && !/^\s*\./.test(L[h + 1] ?? "")) return h; for (let i = h + 1; i < Math.min(L.length, h + 12); i++) { if (pad(L[i]) < m[1].length) return null; if (/[,;]\s*$/.test(L[i]) && even(L.slice(h, i + 1).join(""))) return i; } return null; }
const even = (s) => { let d = 0; for (const c of s.replace(/"[^"]*"|'[^']*'|`[^`]*`/g, "")) { if ("({[".includes(c)) d++; else if (")}]".includes(c)) d--; } return d === 0; };
function zod(s, { maxLength, drop }) {
  if (!/\bz\s*\.|z\.\w+\(/.test(s)) return /[{}]/.test(s) && !even(s) ? null : s; if (/z\.(object|array|enum|union|record|nativeEnum)\b|\.(refine|superRefine|transform|pipe)\(/.test(s)) return null;
  return s.replace(/\s*\.(email|regex|min|max|length|url|trim|nonempty|int|positive|nonnegative|multipleOf|describe|meta)\((?:[^()"'`/]|"[^"]*"|'[^']*'|`[^`]*`|\/(?:[^/\\]|\\.)+\/\w*|\((?:[^()]|\([^()]*\))*\))*\)/g, (m, k) => { if (k === "trim" || k === "int") return m; if (k === "max" && maxLength) return `.max(${maxLength})`; drop(m); return ""; });
}
// The JSX element that holds this line and speaks of no other field: found by indentation, widened while its parent has only this one
function element(L, h, rx, G) {
  const about = (s) => [...s.matchAll(/\b(?:name|id|htmlFor|dataIndex|accessorKey)=(?:\{?["'`])([\w.-]+)/g)].map((m) => m[1]).concat([...s.matchAll(/\bregister\(\s*["'`]([\w.]+)/g)].map((m) => m[1])), mineOnly = (s) => { const n = about(s); return n.length && n.every((y) => G.includes(y.split(".").at(-1))); };
  let best = null; for (let a = h, room = pad(L[h]) + 1; a >= 0 && h - a < 45; a--) {
    if (!L[a].trim()) continue; const p = pad(L[a]); if (p >= room && a !== h) continue; if (!/^\s*<[A-Za-z]/.test(L[a])) { if (p < room && a !== h && !/^\s*[\w-]+=|^\s*[)}\]/>]/.test(L[a])) { if (best) break; } room = Math.min(room, p + (a === h ? 1 : 0)); continue; } room = p;
    const tag = L[a].match(/<([\w.]+)/)[1]; let z = null; if (/\/>\s*$/.test(L[a]) || new RegExp(`</${esc(tag)}>\\s*$`).test(L[a])) z = a; else for (let i = a + 1; i < Math.min(L.length, a + 60); i++) if (pad(L[i]) === p && L[i].trim()) { if (/^\s*(\/>|<\/)/.test(L[i])) { z = i; break; } if (!/^\s*>/.test(L[i])) break; }
    if (z == null || z < h) { if (best) break; continue; } const s = L.slice(a, z + 1).join("\n"); if (!mineOnly(s) || z - a > 40 || /^(form|Form|Dialog\w*|Card\w*|Modal\w*|fieldset|section|Stack|Box|main)$/.test(tag)) break; best = [a, z]; }
  return best;
}

// ---------- the lines the agent takes
export function chosen(items, take) { const s = String(take ?? "").trim().toLowerCase(); if (!s || s === "none") return []; if (/^(all|tutte|\*)$/.test(s)) return items; const want = new Set(); for (const p of s.split(/[,\s]+/)) { const m = p.match(/^(\d+)(?:-(\d+))?$/); if (!m) throw new Error(`take: "${clip(s, 40)}" is not "all" or numbers like "1-6,9"`); for (let i = Number(m[1]); i <= Math.min(Number(m[2] ?? m[1]), 999); i++) want.add(i); } return items.filter((x) => want.has(x.n)); }
export async function takeLines(dir, items, take, { allowed } = {}) {
  const done = [], bad = [], by = new Map(); for (const x of chosen(items, take)) by.set(x.file, [...(by.get(x.file) ?? []), x]);
  for (const [f, list] of by) { try { if (allowed && !matchesAny(f, allowed)) throw new Error("not in the paths of this todo"); const d = new Doc(path.join(dir, f));
    for (const x of list.sort((a, b) => b.from - a.from)) { const L = d.t.split("\n"); let a = x.from - 1; if (L.slice(a, a + x.was.split("\n").length).join("\n") !== x.was) { try { const [h] = spotOf(d.t, x.was); a = d.t.slice(0, h.a).split("\n").length - 1; } catch { bad.push({ n: `line ${x.n}`, file: f, why: "the file has changed there: write it with edits" }); continue; } } const at = (i) => L.slice(0, i).join("\n").length + (i ? 1 : 0), end = a + x.was.split("\n").length; if (x.side === "before") d.splice(at(a), at(a), `${x.text.replace(/^\n/, "")}\n`); else { const z = at(end) - 1; d.splice(z, z, `\n${x.text}`); } done.push({ file: f, tool: "edit", old: "", text: x.text.replace(/^\n/, "") }); }
    await d.save(); } catch (e) { bad.push({ n: list.map((x) => x.n).join(","), file: f, why: e.message }); } }
  return { done, bad, files: [...new Set(done.map((x) => x.file))] };
}
// For the agent
export function twinText(p, { max = 5200 } = {}) {
  if (p.offer) return `Fields already here that travel the same way: ${p.offer.map((x) => `${x.name} (${x.lines} places in ${x.files} files)`).join(", ")}. If the new one goes where one of them goes, call plan_file with like: "<name>" before anything else: you get the lines ready to take, without writing them.`;
  const L = [`## Ready lines, copied from «${p.like}» (same type)`, `Check them, then send plan_report with take: "all", or only the good ones ("1-6,9"): the tool writes each one next to the line it comes from. Do not type them again.`]; let last = null, size = 0;
  for (const x of p.items) { if (size > max) { L.push(`… up to number ${p.items.at(-1).n}, of the same kind`); break; } if (x.file !== last) { L.push(x.file); last = x.file; } const t = `${x.n}. ${x.text.replace(/^\n/, "").split("\n").map((l) => l.trim()).join(" ")}`; L.push(clip(t, 260)); size += Math.min(260, t.length); }
  if (p.notes.length) L.push(`Not copied, because they are rules of «${p.like}»: ${p.notes.join(" · ")}. Write the ones the new field needs.`); if (p.left.length) L.push(`Left to you («${p.like}» is used there in another way): ${p.left.slice(0, 12).map((x) => `${x.file.split("/").pop()}:${x.line} ${clip(x.src, 90)}`).join(" · ")}${p.left.length > 12 ? ` · and ${p.left.length - 12} more` : ""}`); return L.join("\n");
}
