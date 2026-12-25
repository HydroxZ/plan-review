// Do backend and frontend agree? What a Java DTO becomes in JSON, against the zod schema that reads it. No AI.
// The schema that parses a response decides whether the page works, so it is the reference; a TypeScript type is looked at
// only for a DTO no schema reads. A schema and a DTO are a pair when their names say so, or when the schema parses what a
// call to that DTO's address returns. It reads the usual shapes; what it cannot read it leaves out: it reports a
// difference, it never proves there is none.
import fs from "node:fs";
import path from "node:path";
import { loadPlan, loadState, updateState } from "./store.mjs";
import { git } from "./git.mjs";
import { now } from "./util.mjs";
import { lex, liner, isTest } from "./codeindex.mjs";
import { analyse, openRepos, statusOf, assemblersOf, carriers, endsOf, segments, samePath, expand, serverText } from "./blast.mjs";
import { askBlast, waitBlast } from "./blast-run.mjs";
import { Zod, pieces, close } from "./zod.mjs";
import { typeFor } from "./assembler.mjs";

// ---------- Java
const NUM = /^(int|long|short|double|float|byte|Integer|Long|Short|Double|Float|Byte|BigDecimal|BigInteger|Number|Year)$/;
const STR = /^(String|CharSequence|UUID|char|Character|URI|URL|Locale|Currency|Duration|Period|YearMonth|LocalTime|OffsetTime|ZoneId)$/;
const WHEN = { LocalDate: "date", LocalDateTime: "local", Instant: "Z", OffsetDateTime: "offset", ZonedDateTime: "offset", Date: "offset", Timestamp: "offset" };
const PRIMITIVE = /^(int|long|short|double|float|byte|boolean|char)$/, ALWAYS = /\brequiredMode\s*=\s*[\w.]*\bREQUIRED\b|\brequired\s*=\s*true/, CHECKED = /@(NotNull|NotBlank|NotEmpty|NonNull|Nonnull)\b/;
const base = (t) => t.replace(/<.*$/s, "").replace(/^.*\./, "").trim(), inner = (t) => t.match(/<(.*)>/s)?.[1]?.trim();
export function javaType(t) {
  const b = base(t);
  if (/\[\]$/.test(t)) return b === "byte" ? "string" : "array";
  if (NUM.test(b)) return "number";
  if (STR.test(b) || WHEN[b]) return "string";
  if (/^(boolean|Boolean)$/.test(b)) return "boolean";
  if (/^(List|Set|Collection|Iterable|SortedSet|ArrayList|HashSet|LinkedHashSet|Stream)$/.test(b)) return "array";
  return /^(Map|HashMap|TreeMap|LinkedHashMap|SortedMap|EnumMap)$/.test(b) ? "map" : "other";
}
// [{ name, kind, ext, omitNull, snake, fields: [{ name, type, raw, required, blankless, maybe, fmt, l }], vals }]
export function parseJava(text) {
  const lexed = lex(text, true), code = lexed.code, line = liner(text), out = [], strings = new Map(lexed.strings.map((s) => [s.a, s.v]));
  const word = (ann, at, rx) => { const m = ann.match(rx); return m ? strings.get(at + m.index + m[0].length - 1) : undefined; };
  const field = (ann, raw, name, at, annAt) => {
    if (/@(JsonIgnore|JsonBackReference)\b(?!\s*\(\s*false)/.test(ann)) return null;
    const opt = base(raw) === "Optional", t = opt ? inner(raw) ?? "Object" : raw, as = /@JsonSerialize\b/.test(ann) ? (/ToStringSerializer/.test(ann) ? "string" : "other") : /\bshape\s*=\s*[\w.]*\bSTRING\b/.test(ann) ? "string" : null;
    return { name: word(ann, annAt, /@JsonProperty\s*\(\s*(?:value\s*=\s*)?"/) ?? name, own: name, raw: t, type: as ?? javaType(t), as: !!as, required: CHECKED.test(ann) || ALWAYS.test(ann) || PRIMITIVE.test(t), sure: ALWAYS.test(ann) || PRIMITIVE.test(t) || undefined, blankless: /@(NotBlank|NotEmpty)\b/.test(ann), maybe: opt || /@Nullable\b/.test(ann), omitNull: /NON_(NULL|EMPTY|ABSENT)/.test(ann) || undefined, fmt: as || /@JsonFormat\b/.test(ann) ? undefined : WHEN[base(t)], l: line(at) };
  };
  for (const m of code.matchAll(/\b(class|record|enum)\s+(\w+)\s*(<[^{(]*>)?/g)) {
    const from = Math.max(code.lastIndexOf(";", m.index), code.lastIndexOf("}", m.index), code.lastIndexOf("{", m.index)) + 1, head = code.slice(from, m.index);
    const x = { name: m[2], kind: m[1], l: line(m.index), fields: [], abstract: /\babstract\b/.test(head), omitNull: /NON_(NULL|EMPTY|ABSENT)/.test(head), snake: /SnakeCaseStrategy|SNAKE_CASE/.test(head), params: (m[3] ?? "").match(/\b[A-Z]\w*/g) ?? [] };
    let p = m.index + m[0].length;
    if (m[1] === "record") {
      p = code.indexOf("(", p); if (p < 0) continue; const e = close(code, p);
      for (const [a, b] of pieces(noAngles(code), p + 1, e)) { const s = code.slice(a, b), f = s.match(/^(\s*(?:@\w+(?:\s*\((?:[^()]|\([^()]*\))*\))?\s*)*)(?:final\s+)?([\w.]+(?:\s*<.*>)?(?:\s*\[\])?)\s+(\w+)\s*$/s); const y = f && field(f[1], f[2].replace(/\s+/g, ""), f[3], b - 1, a); if (y) x.fields.push(y); }
      out.push(x); continue;
    }
    const open = code.indexOf("{", p); if (open < 0) continue; const end = close(code, open);
    if (m[1] === "enum") {
      const body = code.slice(open + 1, end), stop = body.search(/;/), list = pieces(code, open + 1, stop < 0 ? end : open + 1 + stop).map(([a, b]) => { const s = code.slice(a, b); return word(s, a, /@JsonProperty\s*\(\s*(?:value\s*=\s*)?"/) ?? s.replace(/@\w+(\s*\([^)]*\))?/g, "").match(/\w+/)?.[0]; }).filter(Boolean);
      out.push({ ...x, vals: /@JsonValue|@JsonCreator/.test(body) || /@JsonFormat/.test(head) ? null : list }); continue;
    }
    x.ext = code.slice(p, open).match(/\bextends\s+([\w.]+)/)?.[1]?.replace(/^.*\./, "");
    // Methods and inner classes become spaces, fields keep their place.
    let body = code.slice(open + 1, end); for (let old; old !== body;) { old = body; body = body.replace(/\{[^{}]*\}/g, (t) => `;${t.slice(1).replace(/[^\n]/g, " ")}`); }
    for (const f of body.matchAll(/((?:@[\w.]+(?:\s*\((?:[^()]|\([^()]*\))*\))?\s*)*)((?:(?:private|protected|public|final|transient|volatile|static)\s+)*)([\w.]+(?:\s*<[^;=()]*>)?(?:\s*\[\])?)\s+(\w+)\s*(?:=[^;]*)?;/g)) {
      if (/\b(static|transient)\b/.test(f[2]) || /^(return|package|import|throw|class|interface|enum|record|extends|implements)$/.test(f[3])) continue;
      const y = field(f[1], f[3].replace(/\s+/g, ""), f[4], open + 1 + f.index + f[0].lastIndexOf(f[4]), open + 1 + f.index); if (y) { if (/=\s*(?!null\b)\S/.test(f[0].replace(f[1], ""))) y.init = true; x.fields.push(y); }
    }
    if (x.fields.length || x.ext) out.push(x);
  }
  if (out.some((x) => x.snake)) for (const x of out) if (x.snake) for (const f of x.fields) f.name = snake(f.name);
  return out;
}
const noAngles = (s) => { let d = 0, out = ""; for (const c of s) { if (c === "<") d++; else if (c === ">" && d) d--; out += c === "," && d ? " " : c; } return out; }; // Map<A, B> is one piece
const snake = (s) => s.replace(/([a-z\d])([A-Z])/g, "$1_$2").toLowerCase();

// ---------- TypeScript types, for a DTO no schema reads
const tsType = (t) => { const b = t.replace(/\|\s*(null|undefined)\b/g, "").trim(); return /\[\]$|^(Readonly)?Array</.test(b) ? "array" : /^(string|Date|['"`])/.test(b) ? "string" : /^number\b/.test(b) ? "number" : /^boolean\b/.test(b) ? "boolean" : "other"; };
export function parseTypes(text) {
  const { code } = lex(text), line = liner(text), out = [];
  for (const m of code.matchAll(/\b(?:interface\s+(\w+)[^{=;]*|type\s+(\w+)\s*(?:<[^=]*>)?\s*=\s*)\{/g)) {
    const at = m.index + m[0].length - 1, fields = [], src = code.slice(at + 1, close(code, at)); let from = 0, d = 0;
    for (let i = 0; i <= src.length; i++) { const c = src[i]; if ("({[<".includes(c ?? " ")) d++; else if (")}]".includes(c ?? " ") || (c === ">" && src[i - 1] !== "=")) d--; else if (i === src.length || (!d && /[;,\n]/.test(c))) { const f = src.slice(from, i).match(/^\s*(?:readonly\s+)?['"]?([\w$]+)['"]?\s*(\?)?\s*:\s*(.+)$/s); if (f) fields.push({ name: f[1], type: tsType(f[3]), required: !f[2] && !/\|\s*(null|undefined)\b/.test(f[3]), l: line(at + 1 + from + f[0].search(/\S/)) }); from = i + 1; } }
    out.push({ name: m[1] ?? m[2], l: line(m.index), fields });
  }
  return out;
}

// CustomerDto, CustomerResponse, customerSchema, customerFormSchema: the same thing
const key = (n) => { let s = n.replace(/^(I|Z|z)(?=[A-Z])/, "").replace(/[_$]/g, "").toLowerCase(); for (let p; p !== s;) { p = s; s = s.replace(/^(api|create|update|save|edit|new|get|make|build)(?=\w{3})/, "").replace(/(dto|vo|request|response|res|req|resource|schema|validation|validator|type|form|values|data|payload|input|body|create|update|save|zod|model|shape|object)$/, ""); } return s; };
const SENDS = /(form|request|req|payload|input|body|create|update|save|edit|validation)(schema|validation|dto|zod)*$|^(create|update|save|edit|new)(?=[A-Z])/i, READS = /(response|res|result)(schema|dto|zod)*$/i;
const KIND = { string: "un testo", number: "un numero", boolean: "vero/falso", array: "una lista", object: "un oggetto", map: "un oggetto", enum: "un valore fisso", date: "una Date", bigint: "un BigInt" };

// ---------- the comparison, on repos already open
export async function compareContract(root, plan, state, { timeoutMs = 60_000, onProgress } = {}) {
  const t0 = Date.now(), { cx, missing, partial } = await openRepos(root, plan, { timeoutMs, onProgress }), parsed = new Map(), zods = new Map(cx.repos.map((r) => [r, new Zod(r)]));
  const java = (r, f) => { const k = `${r.name}|${f}`; if (!parsed.has(k)) parsed.set(k, parseJava(r.src(f).text)); return parsed.get(k); };
  const typeOf = (name, r, f) => { const x = typeFor(cx, name, r, f), c = x && java(x.r, x.f).find((y) => y.name === name); return c ? { ...c, r: x.r, f: x.f } : null; };
  const fieldsOf = (t, n = 0) => { const own = t.fields.map((x) => ({ ...x, at: t, omitNull: x.omitNull ?? (t.omitNull || quiet(t)) })); if (!t.ext || n > 5) return { list: own, whole: !t.ext }; const up = typeOf(t.ext, t.r, t.f); if (!up) return { list: own, whole: false }; const x = fieldsOf(up, n + 1); return { list: [...own, ...x.list.filter((y) => !own.some((o) => o.name === y.name))], whole: x.whole }; };
  // Does Spring leave nulls out of the JSON everywhere? From application.yml, or from the bean that builds the ObjectMapper
  const quietRepo = new Map(), quiet = (t) => { if (!quietRepo.has(t.r)) quietRepo.set(t.r, omitsNull(t.r)); return quietRepo.get(t.r); };

  // Which lines the plan has written: a difference there is its own, elsewhere it was there before
  const lines = new Map(), written = async (r, f) => {
    const k = `${r.name}|${f}`; if (lines.has(k)) return lines.get(k);
    const v = plan.versions?.[r.name], from = v?.base ?? state?.execution?.repos?.[r.name]?.base, res = { on: new Set(), gone: "" }; lines.set(k, res); if (!from) return res;
    const d = await git(r.dir, ["diff", "-U0", "--no-color", "--no-ext-diff", from, ...(v ? [v.head] : []), "--", f]); if (d.code !== 0) return res;
    for (const l of d.out.split("\n")) { const m = l.match(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/); if (m) for (let i = 0; i < Number(m[2] ?? 1); i++) res.on.add(Number(m[1]) + i); else if (l[0] === "-" && l[1] !== "-") res.gone += `${l.slice(1)}\n`; }
    return res;
  };
  const param = plan.template?.params?.field, texts = (plan.contracts ?? []).map((c) => c.body ?? "").join("\n");
  const named = (n) => n === param || new RegExp(`(^|[^\\w])${n.replace(/[^\w]/g, "")}([^\\w]|$)`).test(texts);
  const inPlan = (r, f) => statusOf(r, f) === "in";

  // The DTOs to look at: those the plan touches, and those read by a schema the plan touches
  const DTO = /(Dto|DTO|Request|Response|VO|Resource)$/, dtos = new Map(), addDto = (n) => { if (dtos.has(n)) return; const at = (cx.types.get(n) ?? []).find((x) => !isTest(x.f) && inPlan(x.r, x.f)), t = typeOf(n, at?.r ?? null, at?.f ?? ""); if (t && t.kind !== "enum" && !t.abstract) dtos.set(n, t); };
  for (const [n, l] of cx.types) if (DTO.test(n) && l.some((x) => !isTest(x.f) && inPlan(x.r, x.f))) addDto(n);
  const schemas = cx.repos.flatMap((r) => zods.get(r).all().map((s) => ({ ...s, r, z: zods.get(r), label: key(s.name) ? s.name : `${s.name} in ${path.posix.basename(s.f)}`, key: key(s.name) || key(path.posix.basename(s.f).replace(/\.\w+$/, "")) })));
  const byKey = new Map(); for (const [n] of cx.types) if (DTO.test(n)) { const k = key(n); byKey.set(k, [...(byKey.get(k) ?? []), n]); }
  for (const s of schemas) if (inPlan(s.r, s.f)) for (const n of byKey.get(s.key) ?? []) addDto(n);

  // What each schema is for: it reads what arrives, or it checks what a form sends
  const uses = (s) => (s.uses ??= cx.trace.uses({ r: s.r, f: s.f, n: s.name }).filter((u) => !isTest(u.f)));
  const roleOf = (s, hop = 0) => {
    if (s.role) return s.role; s.role = "read"; const seen = new Set();
    const top = (s.r.e(s.f).d ?? []).some((d) => d[0] === s.name), spots = top ? uses(s).map((u) => [u.f, u.l]) : []; spots.push([s.f, null]);
    for (const [f, l] of spots) {
      const src = s.r.src(f), local = l === null ? s.name : (s.r.e(f).im ?? []).flatMap((i) => i[1]).find((x) => x[0] === s.name)?.[1] ?? s.name;
      for (const m of src.code.matchAll(new RegExp(`(?<![\\w$.])${local.replace(/\$/g, "\\$&")}(?![\\w$])`, "g"))) {
        if (l !== null && src.line(m.index) !== l) continue;
        const pre = src.code.slice(Math.max(0, m.index - 160), m.index), post = src.code.slice(m.index + local.length, m.index + local.length + 120);
        if (/\b(\w*[rR]esolver|toFormikValidat\w+|zodValidator|validateFormValues)\s*\(\s*$|\b(validationSchema|formSchema|requestSchema|bodySchema)\s*[:=]\s*\{?\s*$/.test(pre)) seen.add("form");
        else if (/^\s*(?:\.\s*\w+\s*\([^()]*\)\s*)*\.\s*(safeParse|parse|safeParseAsync|parseAsync|spa|decode)\b/.test(post) || (/\(\s*$/.test(pre) && /^\s*\)\s*(?:\.\s*\w+\s*\([^()]*\)\s*)*\.\s*(safeParse|parse|safeParseAsync|parseAsync|decode)\b/.test(post))) seen.add("read");
        else if (hop < 3) { const up = schemas.find((x) => x !== s && x.r === s.r && x.f === f && src.code.slice(x.p, m.index).length > 0 && m.index > x.p && m.index < until(src.code, x.p)); if (up) seen.add(roleOf(up, hop + 1) === "both" ? "read" : roleOf(up, hop + 1)); }
      }
    }
    const send = SENDS.test(s.name) || (!key(s.name) && /form/i.test(path.posix.basename(s.f)));
    return (s.role = seen.has("form") ? (seen.has("read") && !send ? "both" : "form") : send ? "form" : READS.test(s.name) || seen.has("read") ? "read" : "read");
  };
  const pairs = [], pair = (t, s, how, call) => { const role = roleOf(s); if ((role === "form" && !t.leaves) || (role === "read" && !t.arrives)) return; if (!pairs.some((p) => p.t.name === t.name && p.s === s)) pairs.push({ t, s, how, call }); };
  const calls = readsAt(cx, schemas);
  for (const t of dtos.values()) {
    const ends = endsOf(cx, carriers(cx, t.name)), arrives = ends.length ? ends.some((x) => x.out) : !/Request$/.test(t.name), leaves = ends.length ? ends.some((x) => x.in) : !/Response$/.test(t.name);
    Object.assign(t, { arrives, leaves }); const mine = fieldsOf(t).list.map((x) => x.name);
    const fits = (s, half) => { const names = [...s.node.fields.keys()], hit = names.filter((n) => mine.includes(n)).length; return hit > 0 && hit >= names.length * half; };
    for (const s of schemas) if (s.key.length > 2 && s.key === key(t.name) && fits(s, 0.3)) pair(t, s, "nome");
    for (const c of calls) for (const x of ends) if (x.out && (!x.m || !c.how || c.how === "?" || c.how === x.m) && x.o.includes(t.name) && fits(c.s, 0.5) && samePath(x.s, c.path) === "sure") pair(t, c.s, "indirizzo", `${x.m} ${x.u}`);
  }

  // Field by field. bad: the difference in a few words; fix: what to write.
  const asm = assemblersOf(cx), empty = (t, f) => asm.of(t.name, t).filter((x) => x.kind === "fill" && x.has(f) === false).map((x) => x.name); // assemblers that leave a field empty
  const rows = [];
  const say = async (row, jf, ...where) => {
    const own = row.name === param || (jf && (await written(jf.at.r, jf.at.f)).on.has(jf.l)) || (row.at && (await written(row.at.r, row.at.f)).on.has(row.at.l)) || (row.gone && new RegExp(`\\b${row.name}\\b`).test((await written(row.gone.r, row.gone.f)).gone));
    const planned = !!own || (!row.quiet && named(row.name)); if ((row.quiet && !own) || (!row.diff && !planned)) return;
    const spot = (x) => `${x.be}|${x.dir}|${x.right?.line ? `${x.right.file}:${x.right.line}` : x.fe}`; if (rows.some((x) => spot(x) === spot(row))) return; // a schema inside another is met twice
    rows.push({ be: row.be, fe: row.fe, feKind: row.feKind, name: row.name, dir: row.dir, planned, diff: row.diff ?? null, fix: row.fix, left: row.left, right: row.right });
  };
  const json = (jf) => { // what a Java field is in JSON
    const t = jf.raw, one = jf.type === "array" ? inner(t) ?? t.replace(/\[\]$/, "") : t, x = jf.type === "array" || jf.type === "other" ? !jf.as && typeOf(base(one), jf.at.r, jf.at.f) : null;
    const kind = x ? (x.kind === "enum" ? "enum" : "object") : null;
    return jf.type === "array" ? { k: "array", item: x ? { k: kind, t: x } : { k: javaType(one) } } : { k: kind ?? jf.type, t: x };
  };
  const textJ = (jf, j) => `${j.k === "enum" ? "enum" : jf.raw} · ${jf.required ? "obbligatorio" : "può mancare"}`;
  const textZ = (n) => `${n.k === "?" || n.k === "union" ? "" : `${n.k} · `}${n.nul && n.miss ? "facoltativo" : n.nul ? "accetta null" : n.miss ? "può non esserci, null no" : "obbligatorio"}`;
  // Values that arrive: does the schema let them in?
  const reads = (j, jf, n) => {
    const k = n.k; if (k === "?" || k === "any" || j.k === "other") return null;
    if (k === "union") return n.alts.some((a) => !reads(j, jf, a)) ? null : { diff: `arriva ${KIND[j.k]}, lo schema non lo accetta` };
    if (k === "date") return j.k === "string" ? { diff: "la data arriva come testo e z.date() la rifiuta", fix: "z.coerce.date()" } : { diff: `arriva ${KIND[j.k]}, lo schema vuole una data` };
    if (k === "bigint") return { diff: `arriva ${KIND[j.k]}, lo schema vuole un BigInt`, fix: "z.coerce.bigint()" };
    if (j.k === "enum") { if (k === "string") return null; if (k !== "enum") return { diff: `arriva un testo, lo schema vuole ${KIND[k]}` }; const lost = j.t.vals && n.vals ? j.t.vals.filter((v) => !n.vals.includes(v)) : []; return lost.length ? { diff: `lo schema non conosce ${lost.slice(0, 4).join(", ")}${lost.length > 4 ? "…" : ""}`, fix: `aggiungi ${lost.slice(0, 4).map((v) => `"${v}"`).join(", ")} a z.enum`, sure: true } : null; }
    if (k === "enum") return j.k === "string" && !jf?.fmt ? null : { diff: `arriva ${KIND[j.k]}, lo schema vuole un valore fisso` };
    if (j.k === "map" || (j.k === "object" && k === "map")) return k === "map" || k === "object" ? null : { diff: `arriva un oggetto, lo schema vuole ${KIND[k]}` };
    if (j.k !== k) return { diff: `arriva ${KIND[j.k]}, lo schema vuole ${KIND[k]}` };
    if (k === "string" && n.fmt && n.fmt !== "any" && jf?.fmt && !({ date: ["date"], Z: ["Z"], offset: ["Z", "offset"], local: ["Z", "local"] }[n.fmt] ?? []).includes(jf.fmt)) return jf.fmt === "date" ? { diff: "arriva solo la data, lo schema vuole anche l'ora", fix: "z.string().date()" } : n.fmt === "date" ? { diff: "arriva anche l'ora, lo schema vuole solo la data", fix: "z.string().datetime({ … })" } : { diff: jf.fmt === "local" ? "la data arriva senza fuso orario e lo schema la rifiuta" : "la data arriva con il fuso (+01:00) e lo schema la rifiuta", fix: `.datetime({ ${jf.fmt === "local" ? "local" : "offset"}: true })` };
    if (k === "number" && n.int && jf && /^(BigDecimal|Double|double|Float|float)$/.test(base(jf.raw))) return { diff: "arriva un numero con i decimali, lo schema vuole un intero", fix: "togli .int()" };
    return null;
  };
  const LEAF = ["string", "number", "boolean", "array"];
  async function read(t, node, s, z, trail = "", depth = 0) {
    const { list, whole } = fieldsOf(t), lost = { r: t.r, f: t.f };
    const row = (name, x) => ({ be: `${t.name}.${name}`, fe: `${s.label}.${trail}${name}`, feKind: "schema", dir: "risposta", name, ...x });
    for (const jf of list) {
      const j = json(jf), e = node.fields.get(jf.name), left = { type: j.k, required: jf.required, text: textJ(jf, j), file: `${jf.at.r.name}/${jf.at.f}`, line: jf.l };
      if (!e) { if (!node.open) await say(row(jf.name, { left, right: null, diff: node.strict ? "lo schema non accetta campi in più: rifiuta tutto" : "lo schema non ce l'ha: zod lo scarta", fix: `aggiungi ${jf.name} allo schema`, quiet: !node.strict && !named(jf.name) }), jf); continue; }
      const n = z.field(node, jf.name), at = { r: s.r, f: e.f, l: e.l }, right = { type: n.k, required: !n.miss && !n.nul, text: textZ(n), file: `${s.r.name}/${e.f}`, line: e.l };
      let bad = reads(j, jf, n), quiet = false; const same = !bad;
      if (!bad && !jf.sure && n.k !== "?" && (n.k !== "any" || !n.nul)) {
        const pass = jf.omitNull ? n.miss : n.nul;
        // Without @NotNull Java says nothing: it counts for what the plan writes, or when the code itself says that it can be empty
        if (!pass) { bad = jf.omitNull ? { diff: "quando è vuoto non arriva, e lo schema lo pretende", fix: n.nul ? ".nullish()" : ".optional()" } : { diff: n.miss ? "quando è vuoto arriva null, e .optional() non lo accetta" : "quando è vuoto arriva null, e lo schema lo rifiuta", fix: n.miss ? ".nullish()" : ".nullable()" }; const who = jf.omitNull || jf.init ? [] : empty(jf.at, jf.own); if (who.length) bad = { diff: `${who.slice(0, 2).join(who.length > 2 ? ", " : " e ")}${who.length > 2 ? (who.length === 3 ? " e un altro" : ` e altri ${who.length - 2}`) : ""} non lo ${who.length > 1 ? "riempiono" : "riempie"}: arriva null, e ${n.miss ? ".optional() non lo accetta" : "lo schema lo rifiuta"}`, fix: `riempilo lì, oppure ${bad.fix}` };
          if (jf.required && !who.length) bad.diff = `chi è già salvato può averlo vuoto: ${jf.omitNull ? "non arriva" : "arriva null"}, e lo schema lo rifiuta`; // @NotBlank stops who saves, not what is already there
          quiet = jf.required || !(jf.maybe || who.length || (n.miss && !jf.omitNull)); }
      }
      await say(row(jf.name, { left, right, at, ...(bad ?? {}), quiet }), jf);
      if (depth < 4 && same) { const o = j.k === "array" ? j.item : j, m = j.k === "array" ? n.item : n; if (o?.k === "object" && m?.fields && !m.open && !(o.t.name === t.name)) await read(o.t, m, s, z, `${trail}${jf.name}.`, depth + 1); else if (j.k === "array" && m && (LEAF.includes(o.k) || o.k === "enum")) { const x = reads(o, null, m); if (x) await say(row(jf.name, { left, right, at, diff: `nella lista ${x.diff}`, fix: x.fix }), jf); } }
    }
    if (whole) for (const [name, e] of node.fields) { if (list.some((x) => x.name === name)) continue; const n = z.field(node, name); if (n.miss || n.k === "?") continue; await say(row(name, { left: null, right: { type: n.k, required: true, text: textZ(n), file: `${s.r.name}/${e.f}`, line: e.l }, at: { r: s.r, f: e.f, l: e.l }, gone: lost, diff: "lo schema lo pretende, il backend non lo manda", fix: ".optional(), oppure toglilo dallo schema" })); }
  }
  // Values that leave: does the backend take what the form lets through?
  async function send(t, node, s, z) {
    const { list, whole } = fieldsOf(t), row = (name, x) => ({ be: `${t.name}.${name}`, fe: `${s.label}.${name}`, feKind: "schema", dir: "invio", name, ...x });
    for (const jf of list) {
      const j = json(jf), e = node.fields.get(jf.name), left = { type: j.k, required: jf.required, text: textJ(jf, j), file: `${jf.at.r.name}/${jf.at.f}`, line: jf.l }, must = jf.required && !PRIMITIVE.test(jf.raw);
      if (!e) { if (must && !node.open) await say(row(jf.name, { left, right: null, diff: "il backend lo vuole, il form non lo controlla", fix: `aggiungi ${jf.name} allo schema`, quiet: !named(jf.name) }), jf); continue; }
      const n = z.field(node, jf.name), at = { r: s.r, f: e.f, l: e.l }, right = { type: n.k, required: !n.miss && !n.nul, text: textZ(n), file: `${s.r.name}/${e.f}`, line: e.l }, k = n.out ?? n.k; let bad = null;
      if (must && (n.miss || n.nul) && n.k !== "?" && (n.k !== "any" || (n.miss && /^(number|date)$/.test(n.out)))) bad = { diff: "il backend lo vuole, il form lo lascia vuoto", fix: `togli ${n.k === "any" ? ".optional()" : n.miss && n.nul ? ".nullish()" : n.miss ? ".optional()" : ".nullable()"}` };
      else if (jf.blankless && n.blank && k === "string") bad = { diff: "il form accetta il testo vuoto, il backend no", fix: ".min(1)" };
      else if (j.k === "enum" && k === "enum" && j.t.vals && n.vals) { const x = n.vals.filter((v) => v && !j.t.vals.includes(v)); if (x.length) bad = { diff: `il backend non conosce ${x.slice(0, 4).join(", ")}` }; }
      else if (LEAF.includes(j.k) && LEAF.includes(k) && j.k !== k) bad = { diff: `il form manda ${KIND[k]}, il backend vuole ${KIND[j.k]}` };
      await say(row(jf.name, { left, right, at, ...(bad ?? {}) }), jf);
    }
    if (whole) for (const [name, e] of node.fields) if (!list.some((x) => x.name === name)) await say(row(name, { left: null, right: { type: z.field(node, name).k, text: "nel form", file: `${s.r.name}/${e.f}`, line: e.l }, at: { r: s.r, f: e.f, l: e.l }, gone: { r: t.r, f: t.f }, diff: "il form lo manda, il backend non lo legge", quiet: true }));
  }
  for (const { t, s } of pairs) { const role = roleOf(s); if (role !== "form" && t.arrives) await read(t, s.node, s, s.z); if (role !== "read" && t.leaves) await send(t, s.node, s, s.z); }
  // No schema reads it: the TypeScript type, if there is one
  for (const t of dtos.values()) {
    if (pairs.some((p) => p.t === t && roleOf(p.s) !== "form")) continue;
    for (const { r, f, d } of [...cx.ts.values()].flat().filter((x) => key(x.d[0]) === key(t.name) && !isTest(x.f))) {
      const ty = parseTypes(r.src(f).text).find((x) => x.name === d[0]); if (!ty?.fields.length || !fieldsOf(t).list.some((x) => ty.fields.some((y) => y.name === x.name))) continue;
      pairs.push({ t, s: { name: ty.name, label: ty.name, r, f, role: "tipo" }, how: "nome" });
      for (const jf of fieldsOf(t).list) {
        const j = json(jf), y = ty.fields.find((x) => x.name === jf.name), left = { type: j.k, required: jf.required, text: textJ(jf, j), file: `${jf.at.r.name}/${jf.at.f}`, line: jf.l };
        if (!y) { await say({ be: `${t.name}.${jf.name}`, fe: `${ty.name}.${jf.name}`, feKind: "tipo", dir: "tipo", name: jf.name, left, right: null, diff: "manca nel tipo del frontend", quiet: !named(jf.name) }, jf); continue; }
        const diff = LEAF.includes(j.k) && LEAF.includes(y.type) && j.k !== y.type ? `il backend ha ${KIND[j.k]}, il tipo dice ${KIND[y.type]}` : jf.required && !y.required ? "obbligatorio nel backend, facoltativo nel tipo" : jf.name === param && y.required && !jf.required ? "obbligatorio nel tipo, facoltativo nel backend" : null;
        await say({ be: `${t.name}.${jf.name}`, fe: `${ty.name}.${jf.name}`, feKind: "tipo", dir: "tipo", name: jf.name, diff, left, right: { type: y.type, required: y.required, text: `${y.type} · ${y.required ? "obbligatorio" : "facoltativo"}`, file: `${r.name}/${f}`, line: y.l }, at: { r, f, l: y.l } }, jf);
      }
    }
  }
  rows.sort((a, b) => b.planned - a.planned || !!b.diff - !!a.diff);
  const alone = [...dtos.values()].filter((t) => !pairs.some((p) => p.t === t)).map((t) => t.name);
  return { at: now(), ms: Date.now() - t0, pairs: pairs.length, open: rows.filter((r) => r.diff && r.planned).length, others: rows.filter((r) => r.diff && !r.planned).length, partial: partial || !!missing || undefined,
    seen: pairs.slice(0, 20).map((p) => ({ be: p.t.name, fe: p.s.label, file: `${p.s.r.name}/${p.s.f}`, for: { read: "legge la risposta", form: "controlla il form", both: "legge la risposta e controlla il form", tipo: "tipo TypeScript" }[p.s.role], how: p.how, call: p.call })), alone: alone.slice(0, 12), rows: rows.slice(0, 60) };
}
// The end of the declaration that starts at p: the first line at depth zero that closes it
function until(code, p) { let d = 0; for (let j = p; j < code.length; j++) { const c = code[j]; if ("({[".includes(c)) d++; else if (")}]".includes(c)) { if (--d < 0) return j; } else if (!d && (c === ";" || (c === "\n" && /^\s*(export|const|let|var|function|import|type|interface|class|enum)\b/.test(code.slice(j + 1, j + 40))))) return j; } return code.length; }

// Places where a schema parses what a call returns: the schema and the address are in the same function. → [{ s, path, how }]
function readsAt(cx, schemas) {
  const out = [], byRepo = new Map(); for (const s of schemas) if ((s.r.e(s.f).d ?? []).some((d) => d[0] === s.name)) byRepo.set(s.r, [...(byRepo.get(s.r) ?? []), s]);
  for (const [r, list] of byRepo) {
    const names = new Map(); for (const s of list) names.set(s.name, [...(names.get(s.name) ?? []), s]);
    for (const f of r.names) {
      const e = r.e(f), urls = (e.u ?? []).filter((u) => u[2] !== "R" && u[2] !== "N"); if (!urls.length || isTest(f) || cx.over()) continue;
      const local = [...(e.im ?? []).flatMap((i) => i[1]).filter((x) => names.has(x[0])).map((x) => [x[1], x[0]]), ...list.filter((s) => s.f === f).map((s) => [s.name, s.name])]; if (!local.length) continue;
      const src = r.src(f), place = (l) => { const d = r.declAt(f, l), n = d && cx.trace.nodeAt(r, f, l, d); return n ? `${n.n}|${n.m ?? ""}` : null; };
      for (const [as, name] of local) for (const m of src.code.matchAll(new RegExp(`(?<![\\w$.])${as.replace(/\$/g, "\\$&")}(?![\\w$])`, "g"))) {
        if (src.imports.some(([a, b]) => m.index >= a && m.index < b)) continue; const l = src.line(m.index), here = place(l); if (!here) continue;
        if (/\b\w*[rR]esolver\s*\(\s*$/.test(src.code.slice(Math.max(0, m.index - 60), m.index))) continue;
        const hit = urls.filter((u) => place(u[1]) === here && (u[2] || serverText(r, f, e, u[1]))).sort((a, b) => Math.abs(a[1] - l) - Math.abs(b[1] - l))[0]; if (!hit) continue;
        const path = segments(expand(r, f, hit[0], hit[1])), s = names.get(name).find((x) => x.f === f) ?? names.get(name)[0]; if (path.length && !out.some((x) => x.s === s && x.path.join() === path.join() && x.how === hit[2])) out.push({ s, path, how: hit[2] });
      }
    }
  }
  return out;
}
function omitsNull(r) {
  const homes = new Set(r.names.filter((f) => f.endsWith(".java")).map((f) => f.match(/^(.*?)src\/main\//)?.[1]).filter((x) => x !== undefined));
  for (const h of homes) for (const n of ["application.yml", "application.yaml", "application.properties"]) {
    let t = ""; try { t = fs.readFileSync(path.join(r.dir, h, "src/main/resources", n), "utf8"); } catch { continue; }
    if (/default-property-inclusion\s*[:=]\s*['"]?non_(null|empty|absent)/i.test(t)) return true;
  }
  return r.names.some((f) => /\bObjectMapper\b|\bJackson2ObjectMapperBuilder\w*\b|\bJsonMapper\b/.test(r.e(f).ids ?? "") && !isTest(f) && /(serializationInclusion|setSerializationInclusion|setDefaultPropertyInclusion|defaultPropertyInclusion)\s*\([^;]*NON_(NULL|EMPTY|ABSENT)/.test(r.src(f).code));
}

// ---------- in its own process, like the blast radius. The result is saved here: one writer for state.json.
export async function runContractCheck(root, id, { timeoutMs = 60_000, wait } = {}) {
  loadPlan(root, id);
  const job = askBlast(root, { contract: String(id) }, { timeoutMs }), keep = (res) => { if (res) updateState(root, id, (s) => { s.contractCheck = res; }); return res; };
  if (!wait) return keep(await job.done);
  const soon = await waitBlast(job, wait); if (soon) return keep(soon);
  job.done.then(keep).catch(() => {}); return null; // it goes on by itself, the page will show it
}
export const contractOf = (root, id, opts) => compareContract(root, loadPlan(root, id), loadState(root, id), opts);
export const formatContract = (r) => !r ? "Confronto ancora in corso: lo trovi nella pagina tra poco."
  : !r.pairs ? `Nessuno schema zod o tipo riconosciuto per ${r.alone?.length ? r.alone.join(", ") : "i DTO del piano"}: qui il controllo non dice nulla.`
    : [`${r.open} ${r.open === 1 ? "differenza" : "differenze"} sui campi del piano, ${r.others} su altri campi${r.partial ? " (lettura incompleta)" : ""}`,
      ...r.seen.map((p) => `· ${p.be} ↔ ${p.fe} (${p.for}${p.call ? `, ${p.call}` : ""})`), ...(r.alone.length ? [`· senza schema: ${r.alone.join(", ")}`] : []),
      ...r.rows.filter((x) => x.diff).slice(0, 30).map((x) => `- ${x.planned ? "" : "(fuori piano) "}${x.fe} ↔ ${x.be}: ${x.diff}${x.fix ? ` → ${x.fix}` : ""}${(x.right ?? x.left) ? ` [${(x.right ?? x.left).file}:${(x.right ?? x.left).line}]` : ""}`)].join("\n");
// A pull request, or two of the same task: who uses what they change, and whether the two sides still agree.
export async function aroundScope(root, q, { timeoutMs, onProgress } = {}) {
  const res = await analyse({ root, query: q, plan: q.scope, timeoutMs, onProgress });
  if (q.mirror) try { res.mirror = await compareContract(root, q.scope, null, { timeoutMs }); } catch (err) { res.notes.push(`il confronto tra backend e frontend non è riuscito (${String(err?.message ?? err).slice(0, 80)})`); }
  return res;
}
