// The rows an MCP server answers with, whatever way it writes them: objects, columns and rows, JSON inside a text or a code block,
// Python's way of printing, CSV, a table of | bars. → { columns: [names], rows: [{ name: value }] }
export function tableOf(result) {
  if (result?.isError) throw new Error([].concat(result.content ?? "").map((c) => c.text ?? c).join(" ").slice(0, 300) || "errore dello strumento");
  const texts = [], best = { rows: null }, take = (rows, columns) => { if (!best.rows || rows.length > best.rows.length) Object.assign(best, { rows, columns: columns ?? [...new Set(rows.slice(0, 50).flatMap((r) => Object.keys(r)))] }); };
  const plain = (x) => x && typeof x === "object" && !Array.isArray(x), names = (l) => l.map((c) => (typeof c === "string" ? c : c?.name ?? c?.column_name ?? c?.label)).map(String);
  const walk = (x, depth = 0) => {
    if (depth > 8 || x === null || x === undefined) return;
    if (typeof x === "string") { text(x, depth); return; }
    if (typeof x !== "object") return;
    if (plain(x)) {
      const cols = [x.columns, x.fields, x.headers].find((c) => Array.isArray(c) && c.length), rows = [x.rows, x.data, x.values, x.records].find((r) => Array.isArray(r) && r.every(Array.isArray));
      if (cols && rows) { const n = names(cols); take(rows.map((r) => Object.fromEntries(n.map((k, i) => [k, r[i] ?? null]))), n); return; }
      if (Array.isArray(x.rows) && !x.rows.length || Array.isArray(x.records) && !x.records.length) take([], cols ? names(cols) : []);
      for (const v of Object.values(x)) if (typeof v === "object" || (typeof v === "string" && /^\s*[[{]/.test(v))) walk(v, depth + 1);
      return;
    }
    if (x.length && x.every(plain) && !x.every((y) => y.type === "text")) { take(x.map((y) => (plain(y.cells) && Object.keys(y).length === 1 ? y.cells : y))); return; }
    if (!x.length) take([], []);
    for (const v of x) walk(plain(v) && v.type === "text" ? v.text : v, depth + 1);
  };
  const text = (t, depth) => {
    const s = t.trim(); if (!s) return; const block = [...s.matchAll(/```(?:json|csv|sql)?\s*\n?([\s\S]*?)```/g)].map((m) => m[1].trim());
    for (const b of block) if (/^[[{]/.test(b)) { try { walk(JSON.parse(b), depth + 1); if (best.rows) return; } catch { /* not JSON */ } }
    if (/^[[{(]/.test(s)) { try { walk(JSON.parse(s), depth + 1); return; } catch { /* perhaps Python */ } try { walk(python(s), depth + 1); return; } catch { /* a text */ } }
    texts.push(block[0] ?? s);
  };
  if (result?.output !== undefined && result.output !== null) walk(result.output);
  if (!best.rows) walk(typeof result === "string" ? result : [].concat(result?.content ?? result ?? []).map((c) => (typeof c === "string" ? c : c?.text ?? c)));
  if (!best.rows) for (const t of texts) { const x = lines(t); if (x) { take(x.rows, x.columns); break; } }
  if (!best.rows) { const said = texts.join(" ").slice(0, 200); throw new Error(said ? `Il server ha risposto: ${said}` : "Il server non ha dato righe"); }
  return { columns: best.columns, rows: best.rows };
}
function lines(t) {
  const l = t.split(/\r?\n/).filter((x) => x.trim() && !/^[\s|+:=-]+$/.test(x)); if (l.length < 2) return null;
  const bar = l.filter((x) => x.includes("|")).length >= l.length * 0.8, sep = bar ? "|" : ["\t", ";", ","].find((c) => l[0].includes(c) && l[1].includes(c)); if (!sep) return null;
  const cells = (x) => { if (bar) return x.trim().replace(/^\||\|$/g, "").split("|").map((y) => y.trim()); const out = []; let cur = "", q = false; for (let i = 0; i < x.length; i++) { const c = x[i]; if (q) { if (c === '"' && x[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; } else if (c === '"' && !cur) q = true; else if (c === sep) { out.push(cur); cur = ""; } else cur += c; } out.push(cur); return out; };
  const columns = cells(l[0]), rows = l.slice(1).map(cells).filter((r) => r.length === columns.length).map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i] === "" || r[i] === "NULL" || r[i] === "null" ? null : r[i]]))); return columns.length > 1 && rows.length ? { columns, rows } : null;
}
// [{'a': 1, 'b': None, 'c': Decimal('1.5'), 'd': datetime.date(2026, 1, 2)}]
export function python(s) {
  let i = 0; const ws = () => { while (/\s/.test(s[i] ?? "")) i++; }, fail = () => { throw new Error("non è un valore"); };
  const list = (end) => { const out = []; i++; for (;;) { ws(); if (s[i] === end) { i++; return out; } out.push(value()); ws(); if (s[i] === ",") i++; else if (s[i] !== end) fail(); } };
  const value = () => {
    ws(); const c = s[i];
    if (c === "[") return list("]"); if (c === "(") return list(")");
    if (c === "{") { const o = {}; i++; for (;;) { ws(); if (s[i] === "}") { i++; return o; } const k = value(); ws(); if (s[i] !== ":") fail(); i++; o[String(k)] = value(); ws(); if (s[i] === ",") i++; else if (s[i] !== "}") fail(); } }
    if (c === "'" || c === '"') { let out = ""; i++; while (s[i] !== c) { if (i >= s.length) fail(); if (s[i] === "\\") { i++; out += { n: "\n", t: "\t", r: "\r" }[s[i]] ?? s[i]; } else out += s[i]; i++; } i++; return out; }
    const m = /^(-?\d[\d.eE+-]*|[A-Za-z_][\w.]*)/.exec(s.slice(i, i + 60)); if (!m) fail(); i += m[0].length;
    if (/^-?\d/.test(m[0])) return Number(m[0]); if (m[0] === "None") return null; if (m[0] === "True") return true; if (m[0] === "False") return false;
    if (s[i] !== "(") fail(); const a = list(")"), p = (n) => String(n ?? 0).padStart(2, "0"); if (/date$/.test(m[0]) && !/datetime\.datetime$/.test(m[0])) return `${a[0]}-${p(a[1])}-${p(a[2])}`; if (/datetime$/.test(m[0])) return `${a[0]}-${p(a[1])}-${p(a[2])} ${p(a[3])}:${p(a[4])}:${p(a[5])}`; return a[0] ?? null;
  };
  const v = value(); ws(); if (i < s.length) fail(); return v;
}
