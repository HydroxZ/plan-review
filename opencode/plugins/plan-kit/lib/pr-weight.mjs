// Which lines of a pull request are worth reading. Imports, spaces, comments, a name changed everywhere, a method moved as it is,
// plain getters: code can tell, so nobody has to scroll through them. When in doubt a line counts: skipping one that matters is the
// only real mistake here. Database scripts, settings and texts always count.
import path from "node:path";

const name = (f) => path.posix.basename(f).replace(/\.\w+$/, "");
const CODE = /\.(java|kt|groovy|[cm]?[jt]sx?)$/i, bare = (s) => s.replace(/\s+/g, "");
const TOKEN = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|[A-Za-z_$][\w$]*|\d[\w.]*|\s+|./g, WORD = /^[A-Za-z_$]/;
// Never the two halves of a rename: values and types, where the change is the point
const FIXED = new Set("true false null undefined this super new return if else for while do switch case break continue try catch finally throw throws int long short byte char float double boolean void Integer Long Short Byte Double Float Boolean String BigDecimal BigInteger LocalDate LocalDateTime Instant Object List Set Map Optional string number any unknown never public private protected static final abstract const let var async await typeof instanceof in of".split(" "));
const lower = (s) => s[0].toLowerCase() + s.slice(1), PRE = /^(get|set|is|has|with|find\w*By|exists?By)(?=[A-Z])/;
// getEmail → getEmailAddress is the same change as email → emailAddress
const root = (a, b) => { const p = a.match(PRE)?.[0]; return p && b.startsWith(p) && b.length > p.length ? [lower(a.slice(p.length)), lower(b.slice(p.length))] : /^[A-Z]/.test(a) && /^[A-Z]/.test(b) ? [a, b] : [lower(a), lower(b)]; };
const tokens = (s) => (s.match(TOKEN) ?? []).filter((t) => t.trim()), flat = (s) => tokens(s).join(" "); // a space inside a text is not "just a space"
// The names that differ between two lines that are otherwise the same; null when something else differs, or nothing does
function renamed(a, b) {
  const x = tokens(a), y = tokens(b); if (x.length !== y.length) return null; const out = new Map();
  for (let i = 0; i < x.length; i++) { if (x[i] === y[i]) continue; if (!WORD.test(x[i]) || !WORD.test(y[i]) || FIXED.has(x[i]) || FIXED.has(y[i])) return null; const [p, q] = root(x[i], y[i]); out.set(`${p}→${q}`, [p, q]); }
  return out.size ? out : null;
}
// Where a name is born: only a rename whose declaration changes too is a rename, else it is another method being called
const born = (line, n) => new RegExp(`\\b(class|interface|enum|record|type|function|const|let|var)\\s+${n}\\b|\\b(?!return\\b|new\\b|throw\\b|else\\b|await\\b|case\\b)[\\w>\\])]+\\??\\s+${n}\\s*[;=(,)]|^\\s*(readonly\\s+)?${n}\\??\\s*:|\\b(get|set|is)${n[0].toUpperCase()}${n.slice(1)}\\s*\\(\\s*([A-Z]\\w*\\s+\\w+\\s*)?\\)\\s*\\{`).test(line);

const NOTE = /^\s*(\/\/|\/\*|\*(?!\s*\w+\s*=)|\{\/\*)/, ORDER = /eslint-|@ts-|noinspection|NOSONAR|prettier-|istanbul|c8 ignore|region\b/; // a comment that tells a tool what to do counts
const GETTER = /^\s*(?:@\w+\s+)*public\s+[\w<>,.?[\]\s]+?\s+(?:get|is)(\w+)\s*\(\s*\)\s*\{\s*return\s+(?:this\.)?(\w+)\s*;\s*\}\s*$/, SETTER = /^\s*(?:@\w+\s+)*public\s+void\s+set(\w+)\s*\(\s*(?:final\s+)?[\w<>,.?[\]\s]+\s+(\w+)\s*\)\s*\{\s*(?:this\.)?(\w+)\s*=\s*(\w+)\s*;\s*\}\s*$/;
const plain = (t) => { const g = t.match(GETTER), s = !g && t.match(SETTER), k = (x) => x.toLowerCase().replace(/^is/, ""); return g ? k(g[1]) === k(g[2]) : s ? k(s[1]) === k(s[3]) && s[2] === s[4] : false; }; // one that returns another field is a mistake, and it must be seen

/**
 * files: [{ path, from, kind, group, binary, lines: [[sign, line, text]] }], as pr.mjs has them
 * Adds to each: real (lines that count), calm (numbers of the new lines that do not), mech (in words, when none counts)
 * → { renames: [[old, new]] }
 */
export function weigh(files) {
  const moved = new Set(files.filter((f) => f.from || f.kind).map((f) => name(f.path))), swapped = (f) => { // the same name taken from another place is another thing, unless the file itself moved in this pull request
    const by = new Map(); f.lines.forEach(([s, , t], i) => { const m = t.match(/^\s*import\s+(?:static\s+)?([\w.]+\.)(\w+)\s*;/) ?? t.match(/^\s*import\s+(?:type\s+)?()([^'"]+?)\s+from\s*['"]([^'"]+)/); if (!m || s === " ") return; const from = m[3] ?? m[1], what = bare(m[2]); by.set(what, [...(by.get(what) ?? []), [s, from, i]]); });
    return [...by].filter(([what, l]) => new Set(l.map((x) => x[0])).size > 1 && new Set(l.map((x) => x[1])).size > 1 && !moved.has(what) && !l.some((x) => moved.has(name(x[1])))).flatMap(([, l]) => l.map((x) => x[2]));
  };
  const blocks = [], code = files.filter((f) => f.lines && CODE.test(f.path) && !["auto", "db"].includes(f.group));
  for (const f of code) {
    let inside = false, at = 0; const other = new Set(swapped(f)), l = f.lines, tag = (i, why) => { if (l[i][0] !== " " && l[i][0] !== "@" && !other.has(i)) f.why.set(i, f.why.get(i) ?? why); }; f.why = new Map();
    l.forEach(([s, , t], i) => { // imports, also on several lines; comments; empty lines
      if (s === "@") { inside = false; return; }
      if (inside) { tag(i, "import"); if (/\bfrom\s*['"]|^\s*\}\s*;?\s*$/.test(t)) inside = false; return; }
      if (/^\s*import\s*['"]/.test(t)) return; // a file read for what it does, not for a name
      if (/^\s*(import|package)\b(?!\s*\()/.test(t) || /^\s*export\s+(\*|\{[^}]*\})\s+from\s+['"]/.test(t)) { tag(i, "import"); if (/^\s*import\b[^'";]*\{[^}'"]*$/.test(t)) inside = true; } else if (!t.trim()) tag(i, "spazi"); else if (NOTE.test(t) && !ORDER.test(t)) tag(i, "commenti");
    });
    while (at < l.length) { if (!"+-".includes(l[at][0])) { at++; continue; } const a = at; while (at < l.length && "+-".includes(l[at][0])) at++; const all = Array.from({ length: at - a }, (_, k) => a + k); blocks.push({ f, minus: all.filter((i) => l[i][0] === "-"), plus: all.filter((i) => l[i][0] === "+") }); }
  }
  const pairs = [], count = new Map();
  for (const b of blocks) {
    const T = (i) => b.f.lines[i][2], left = b.minus.filter((i) => !b.f.why.has(i)), right = b.plus.filter((i) => !b.f.why.has(i)); if (!left.length || !right.length) continue;
    if (flat(left.map(T).join("\n")) === flat(right.map(T).join("\n"))) { for (const i of [...left, ...right]) b.f.why.set(i, "spazi"); continue; } // written on more lines, or indented
    if (left.length === right.length) left.forEach((i, k) => { const j = right[k]; if (flat(T(i)) === flat(T(j))) { b.f.why.set(i, "spazi"); b.f.why.set(j, "spazi"); return; } const r = renamed(T(i), T(j)); if (r) { pairs.push({ f: b.f, i, j, r }); for (const [n, [p, q]] of r) { const c = count.get(n) ?? { n: 0, p, q, born: false }; c.n++; if (born(T(i), p) && born(T(j), q)) c.born = true; count.set(n, c); } } });
  }
  const ok = (n) => { const c = count.get(n); return c.born && c.n >= 3; }, renames = [...count.entries()].filter(([n]) => ok(n)).map(([, c]) => [c.p, c.q]);
  for (const { f, i, j, r } of pairs) if ([...r.keys()].every(ok) && ![...r.values()].some(([p, q]) => born(f.lines[i][2], p) && born(f.lines[j][2], q))) { const w = `rinomina ${[...r.values()].map(([p, q]) => `da ${p} a ${q}`).join(", ")}`; f.why.set(i, w); f.why.set(j, w); } // where the name is born stays: that is the change
  // Moved as it is to another file, or a whole piece of at least six lines inside the same one
  const gone = new Map(); for (const f of code) f.lines.forEach(([s, , t], i) => { const k = bare(t); if (s === "-" && !f.why.has(i) && k.length > 3) (gone.get(k) ?? gone.set(k, []).get(k)).push([f, i]); });
  for (const b of blocks) {
    const run = b.plus.filter((i) => !b.f.why.has(i) && bare(b.f.lines[i][2]).length > 3), to = new Map(); for (const i of run) for (const [f, k] of gone.get(bare(b.f.lines[i][2])) ?? []) to.set(f, [...(to.get(f) ?? []), [i, k]]);
    const [from, hits] = [...to].sort((x, y) => y[1].length - x[1].length)[0] ?? []; if (!from) continue; const lines = new Set(hits.map((x) => x[0])), whole = from !== b.f || (lines.size >= 6 && hits.every(([i, k]) => Math.abs(i - k) > lines.size)); // a line swapped with its neighbour is not "moved": the order may matter
    if (lines.size < 4 || lines.size < run.length * 0.7 || !whole) continue; const w = from === b.f ? "codice spostato" : `codice spostato da ${path.posix.basename(from.path)}`; for (const [i, k] of hits) { b.f.why.set(i, w); from.why.set(k, from === b.f ? w : `codice spostato in ${path.posix.basename(b.f.path)}`); }
    for (const x of [b.f, from]) x.lines.forEach(([s, , t], i) => { if (s !== " " && s !== "@" && !x.why.has(i) && /^[\s{}()[\];,]*$/.test(t) && (x.why.has(i - 1) || x.why.has(i + 1))) x.why.set(i, w); }); // the brackets around it
  }
  // Getters and setters written by hand
  for (const b of blocks) if (/\.java$/.test(b.f.path)) for (let a = 0; a < b.plus.length; a++) for (let n = 1; n <= 4 && a + n <= b.plus.length; n++) { const ix = b.plus.slice(a, a + n), t = ix.map((i) => b.f.lines[i][2]).join(" "); if (plain(t)) { for (const i of ix) b.f.why.set(i, "get e set"); a += n - 1; break; } }
  for (const f of files) {
    if (!f.lines || !f.why) { f.real = f.binary ? 0 : f.add + f.del; if (f.from && !f.add && !f.del) { f.real = 0; f.mech = "Cambia solo nome o cartella"; } continue; }
    const why = f.why; delete f.why; f.real = f.lines.reduce((n, [s], i) => n + ("+-".includes(s) && !why.has(i) ? 1 : 0), 0); f.calm = f.lines.flatMap(([s, n], i) => (s === "+" && why.has(i) ? [n] : [])); if (!f.calm.length) delete f.calm;
    if (f.real || f.more || f.kind === "gone") continue; const c = new Map(); for (const w of why.values()) c.set(w, (c.get(w) ?? 0) + 1);
    const names = [...c].sort((a, b) => b[1] - a[1]).map(([w]) => w).filter((w, i, l) => w !== "spazi" || l.length === 1).slice(0, 3); f.mech = names.length ? `Solo ${names.length > 1 ? `${names.slice(0, -1).join(", ")} e ${names.at(-1)}` : names[0]}` : f.from ? "Cambia solo nome o cartella" : undefined; if (!f.mech) f.mech = "Solo spazi";
  }
  return { renames };
}
