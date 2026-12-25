// The business rules a file states, found by code: an exception and the condition before it, a validation, a constraint of the
// table, a limit, an allowed change of state, the name of a test, a comment that says «solo se». No AI: what is not clear is left out.
// A fact: { k: kind, l: line, t: what it says, w: when (the condition), e: class or table, f: field, c: constraint, v: value, m: message key }
// k: msg (refused with a message) · field (a value a field may have) · state · const · method (a yes or no worked out) · role · ui · test · note · lint
import { lex, liner } from "./codeindex.mjs";
import { clip } from "./util.mjs";

const SENTENCE = (s) => { const w = String(s).replace(/[{}%$][\w.]*/g, " ").match(/[a-zà-ù']{2,}/gi) ?? []; return w.length >= 3 && /\s/.test(String(s).trim()) && !/^(select|insert|update|delete|from|where|create|alter)\b/i.test(String(s).trim()); };
const KEY = /^[A-Za-z][\w-]*(\.[\w-]+)+$/, RULE_WORDS = /(?<![\wà-ù])(dev[eo]\w*|dovrebbe|non (si )?pu[oòo']\w*|non posson\w+|non (è|e'|sono) (possibile|consentit\w|ammess\w|permess\w|valid\w)|solo (se|quando|per|il|lo|la|i|gli|le|un|chi|dopo|prima)|soltanto|obbligator\w+|vietat\w|impedisc\w+|almeno|al massimo|entro (il|la|i|\d)|regola|must|cannot|can ?not|can't|should|shall|only (if|when|for|the|a|an|one)|not allowed|forbidden|reject\w*|prevent\w*|requir\w+|at least|at most|business rule)(?![\wà-ù])/i;
// The name of a test says a rule when something is refused or allowed in it
const TEST_WORDS = /\b(reject\w*|refus\w*|must|cannot|can ?not|can't|not allowed|forbid\w*|prevent\w*|disallow\w*|only|throws?|fails?|(should|does|do|is|are) not|invalid|not possible|exceed\w*|required|denied|blocked)\b|(?<![\wà-ù])(non (si )?(pu[oò]|permett\w+|consent\w+|accett\w+|dev\w+)|rifiut\w+|blocc\w+|solo|obbligator\w+|vietat\w+|deve|impedisc\w+|errore (se|quando))(?![\wà-ù])/i;
const TECH = /\b(not (completed|supported|implemented|expected)|unsupported|unexpected|unknown (type|class|command|value)|pars(e|ing)|json|deseriali\w+|seriali\w+|connection|nullpointer|bean|classe? |stream|marshal\w*|expression|reflection|instantiat\w+|sql\w*|query|endpoint|http|url|timeout|thread|socket|encod\w+|algorithm|certificat\w+|keystore|token|template|config\w*|property|properties|deserializzazione|lettura del file|scrittura del file|is null|(is )?less ?equals|parameter|argument|buffer|symbol|zip|table ?id|deve essere fornit\w|internal error|errore interno|errore (generico|imprevisto|inatteso)|contattare l.assistenza)\b/i;
const TECH_CLASS = /^(Unsupported\w*|NotImplemented\w*|Json\w*|\w*Json\w*|SQL\w*|IO\w*|\w*Persistency\w*|\w*(Parse|Parser|Timeout|Interrupted|NullPointer|ClassCast|Reflection|Serialization|Encoding|Connection|Remote)\w*)$/, NOT_FOUND = /NotFound|NonTrovat|NoSuch|EntityNotFound/;

// ---------- what surrounds each place: the condition, the class, the method. One pass.
function around(code, spots) {
  const out = new Map(), stack = []; let par = 0, from = 0, n = 0; const list = [...spots].sort((a, b) => a - b);
  for (let i = 0; i <= code.length && n < list.length; i++) {
    while (n < list.length && list[n] === i) { out.set(i, { from, blocks: stack.slice(-6).reverse(), cls: stack.findLast((b) => b.cls)?.cls ?? null, fn: stack.findLast((b) => b.fn)?.fn ?? null }); n++; }
    const c = code[i];
    if (c === "(") par++; else if (c === ")") { if (par) par--; }
    else if (c === "{") { const head = code.slice(from, i).trim(), short = head.slice(-400); stack.push({ from, at: i, par, head: short, cls: short.match(/\b(?:class|interface|record|enum)\s+(\w+)/)?.[1], fn: !/\b(if|for|while|switch|catch|else|try|do|synchronized|return|new)\b[^{]*$/.test(short) ? short.match(/(\w+)\s*\([^{}]*\)\s*(?:throws\s+[\w.,\s]+)?$/)?.[1] : undefined }); par = 0; from = i + 1; }
    else if (c === "}") { const b = stack.pop(); if (b) par = b.par; from = i + 1; }
    else if (c === ";" && !par) from = i + 1;
  }
  return out;
}
const close = (code, open) => { let d = 0; for (let i = open; i < code.length; i++) { const c = code[i]; if (c === "(" || c === "[" || c === "{") d++; else if ((c === ")" || c === "]" || c === "}") && --d === 0) return i; } return -1; };
// The condition a place depends on, as written: the «if» right before it, or the one of its block.
function whenOf(text, code, ctx, at) {
  const cond = (a, b) => { const s = code.slice(a, b), m = [...s.matchAll(/\bif\s*\(/g)].at(-1); if (!m) return null; const o = a + m.index + m[0].length - 1, z = close(code, o); return z > 0 && z <= b + 1 ? text.slice(o + 1, z) : null; };
  const own = cond(ctx.from, at); if (own) return own; const b = ctx.blocks[0]; if (!b) return null;
  if (/\bcatch\s*\([^{]*$/.test(b.head)) return "catch"; if (/\belse$/.test(b.head)) return null;
  return cond(b.from, b.at) ?? (/^\s*(->|\(\)\s*->)?$/.test(b.head) || /->\s*$/.test(b.head) ? null : null);
}
// a.compareTo(b) > 0, !a.equals(b), a.isBefore(b): the two sides, with their own parentheses, and the sign between them
const SIGN = { equals: "==", equalsIgnoreCase: "==", isEqual: "==", before: "prima di", isBefore: "prima di", after: "dopo", isAfter: "dopo" };
function sides(s) {
  for (let n = 0; n < 40; n++) {
    const m = s.match(/\.\s*(compareTo|equals|equalsIgnoreCase|isEqual|before|isBefore|after|isAfter)\s*\(/); if (!m) break; const o = m.index + m[0].length - 1, z = close(s, o); if (z < 0) break;
    let a = m.index; while (a > 0) { const c = s[a - 1]; if (/[\w.\]["']/.test(c)) a--; else if (c === ")") { let d = 0; do { a--; if (s[a] === ")") d++; else if (s[a] === "(") d--; } while (d && a > 0); } else break; }
    let left = s.slice(a, m.index), right = s.slice(o + 1, z), end = z + 1, sign = SIGN[m[1]]; if (m[1] === "compareTo") { const k = s.slice(end).match(/^\s*([<>=!]=?)\s*(-?[01])\b/); if (!k) sign = "a confronto con"; else { end += k[0].length; sign = k[2] === "0" ? k[1] : { "<1": "<=", ">-1": ">=", "==1": ">", "==-1": "<", "!=1": "<=", "!=-1": ">=" }[k[1] + k[2]] ?? k[1]; } }
    if (/(^|\.)\w*(Utils?|Objects)$/.test(left) && right.includes(",")) { const i = right.indexOf(","); left = right.slice(0, i).trim(); right = right.slice(i + 1).trim(); }
    let before = s.slice(0, a); if (/!\s*$/.test(before)) { before = before.replace(/!\s*$/, ""); sign = { "==": "!=", "prima di": "non prima di", dopo: "non dopo" }[sign] ?? sign; } s = `${before}${left} ${sign} ${right}${s.slice(end)}`;
  }
  return s;
}
// The condition in words close to the ones people use: «status = CLOSED e total > 0»
export function plainWhen(cond) {
  if (!cond || cond === "catch") return null;
  let s = String(cond).replace(/\/\/[^\n]*\n/g, " ").replace(/\s+/g, " ").replace(/\bthis\s*\.\s*/g, "").replace(/\bnew (?:java\.math\.)?BigDecimal\(\s*"?(-?[\d.]+)"?\s*\)/g, "$1").replace(/\b(?:\w+\.)*BigDecimal\s*\.\s*(ZERO|ONE|TEN)\b/g, (_, w) => ({ ZERO: "0", ONE: "1", TEN: "10" })[w]).replace(/\s*\.\s*(?:booleanValue|longValue|intValue|doubleValue|toString|trim|name|getValue)\(\)/g, "").replace(/\b(?:Boolean\.TRUE|Boolean\.FALSE)\.equals\(([^()]*(?:\([^()]*\))?)\)/g, "$1");
  s = s.replace(/\b(?:StringUtils|ObjectUtils|CollectionUtils|Objects|Strings|Optional|Boolean)\s*\.\s*(?!equals)/g, ""); s = sides(s);
  s = s.replace(/!\s*(?:isBlank|isEmpty|isNullOrEmpty|isNull)\s*\(((?:[^()]|\([^()]*\))*)\)|\b(?:hasText|isNotBlank|isNotEmpty|nonNull|hasLength)\s*\(((?:[^()]|\([^()]*\))*)\)/g, (_, a, b) => `${a ?? b} c'è`).replace(/(?<![\w.])(?:isBlank|isEmpty|isNullOrEmpty|isNull)\s*\(((?:[^()]|\([^()]*\))+)\)/g, "$1 manca").replace(/!\s*([\w.()]+?)\s*\.\s*(?:isEmpty|isBlank)\s*\(\)/g, "$1 c'è").replace(/([\w.()]+?)\s*\.\s*(?:isEmpty|isBlank)\s*\(\)/g, "$1 manca")
    .replace(/([\w.()]+)\s*===?\s*(?:null|undefined)\b/g, "$1 manca").replace(/([\w.()]+)\s*!==?\s*(?:null|undefined)\b/g, "$1 c'è").replace(/!==?/g, "≠").replace(/===?/g, "=").replace(/&&/g, " e ").replace(/\|\|/g, " o ").replace(/\b(?:\w+\.)+(?=[A-Z][A-Z0-9]*_?[A-Z0-9_]+\b)/g, "").replace(/\b(?:get|is)([A-Z]\w*)\(\)/g, (_, w) => w[0].toLowerCase() + w.slice(1)).replace(/\(\)/g, "").replace(/\.(?=\s|$|\))/g, "").replace(/!\s*(?=[\w(])/g, "non ").replace(/\b(\w+)\.\1\b/g, "$1").replace(/\(\([A-Z]\w*\)\s*(\w+)\)/g, "$1");
  // «e x c'è» only guards the code against nothing being there
  s = s.replace(/\s+/g, " ").trim(); const parts = s.split(/ e /); if (parts.length > 1) { const real = parts.filter((p) => !/^\(?[\w.()]+ c'è\)?$/.test(p.trim())); if (real.length) s = real.join(" e "); }
  s = s.replace(/\s+/g, " ").trim(); while (s.startsWith("(") && close(s, 0) === s.length - 1) s = s.slice(1, -1).trim(); return clip(s, 200);
}
const worth = (cond) => { const s = String(cond ?? "").replace(/[\w.()]+\s*[!=]=\s*null/g, "").replace(/!?\s*[\w.]*(isBlank|isEmpty|isNotBlank|isNotEmpty|hasText|nonNull|isNull)\s*\([^()]*\)/g, ""); return /[<>]|[!=]=|\.equals|compareTo|isBefore|isAfter|\b(is|has|can)[A-Z]\w*\(|\bcontains\(/.test(s); };
export const camelWords = (s) => String(s).replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();

// ---------- refused with a message, both languages
const REFUSE = /\b(?:new\s+([\w.]*(?:Exception|Error|Violation|Problem|Fault)\w*)|(?:\w+\s*\.\s*)?(rejectValue|reject|addError|addErrorMessage|addValidationError|parameterError|buildConstraintViolationWithTemplate|addIssue|badRequest|unprocessableEntity|fail|setError)|(?:Assert|Preconditions|Validate|Asserts|Check)\s*\.\s*(\w+)|(?:Objects\s*\.\s*)(requireNonNull)|(checkArgument|checkState))\s*(?:<[^()<>]*>\s*)?\(/g;
function refused(text, code, strings, spots, ctx) {
  const out = [];
  for (const s of spots) {
    const { m, at, open } = s, c = ctx.get(at), z = close(code, open); if (z < 0 || !c) continue; const cls = m[1]?.split(".").pop() ?? null, guard = m[3] ?? m[4] ?? m[5] ?? null, inner = code.slice(open + 1, z);
    if (cls && (TECH_CLASS.test(cls) || NOT_FOUND.test(cls))) continue; if (/(^|[,(\s])(e|ex|exc|exception|cause|t|throwable|err)\s*$|\b(e|ex|exc|exception|t|err)\s*\.\s*(getMessage|getCause|message)\b/.test(inner)) continue; // a technical error passed on
    // The message: the argument that reads like a sentence, its pieces put together
    const args = []; { let d = 0, a = open + 1; for (let i = open + 1; i <= z; i++) { const x = code[i]; if ("([{".includes(x)) d++; else if (")]}".includes(x) && i < z) d--; if ((x === "," && !d) || i === z) { args.push([a, i]); a = i + 1; } } }
    const says = args.map(([a, b]) => { const l = strings.filter((q) => q.a >= a && q.b <= b); let t = "", end = -1; for (const q of l) { if (end >= 0 && /[\w)]/.test(code.slice(end + 1, q.a))) t += "…"; t += q.v; end = q.b; } if (end >= 0 && /\+\s*[\w(]/.test(code.slice(end + 1, b))) t += "…"; return t.replace(/\\n/g, " ").replace(/\\(["'])/g, "$1").replace(/\$\{[^}]*\}/g, "…").replace(/\s+/g, " ").trim(); });
    const t = says.find(SENTENCE) ?? says.find((x) => /^[a-zà-ù]{3,}\s[a-zà-ù]{3,}[.!]?$/i.test(x)) ?? null, key = says.find((x) => KEY.test(x)) ?? args.map(([a, b]) => code.slice(a, b).trim()).find((x) => /^(?:\w+\.)?[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(x))?.split(".").pop() ?? null;
    let w = whenOf(text, code, c, at); if (w === "catch") continue; if (guard) { const [a, b] = args[0] ?? []; const first = a !== undefined ? text.slice(a, b).trim() : ""; w = guard === "requireNonNull" || /^notNull|^notEmpty|^hasText/.test(guard) ? `${first} == null` : /^(isTrue|state|checkArgument|checkState|validState)$/.test(guard) ? `!(${first})` : w; }
    const generic = /^(platform|general|api|data|domain|service|business|validation|bad request|invalid)( |$)/; const name = cls && !t && !key ? cls.replace(/(Business|Validation|Application|Runtime|Domain|Platform|Service)?(Exception|Error|Violation|Problem|Fault)$/, "") : null, told = t ?? (name && camelWords(name).split(" ").length >= 3 && !generic.test(camelWords(name)) ? camelWords(name) : null);
    if (!told && !key) continue; if (t && TECH.test(t)) continue; if (!w && !guard && (!t || !SENTENCE(t))) continue;
    out.push({ k: "msg", at, t: clip(told ?? "", 220), ...(key && { m: key }), w: plainWhen(w), e: c.cls, fn: c.fn, ...(m[2] === "rejectValue" && says[0] && /^\w+$/.test(says[0]) && { f: says[0] }), ...(!t && told && { n: 1 }), ...(w && worth(w) && { g: 1 }) });
  }
  return out;
}
const notes = (text, code, k = "note") => {
  const out = []; for (const m of text.matchAll(/\/\/[ \t]*([^\n]{12,220})|\/\*+([\s\S]*?)\*\//g)) {
    if (code[m.index] === "/" || m[2]?.length > 1500) continue; for (const s of (m[1] ?? m[2].replace(/^\s*\*+/gm, " ").replace(/@\w+[\s\S]*$/, "").replace(/<[^>]+>|\{@\w+\s+([^}]*)\}/g, " $1 ")).replace(/\s+/g, " ").split(/(?<=[.!])\s+/)) if (s.length >= 15 && s.length <= 220 && SENTENCE(s) && RULE_WORDS.test(s) && !/[;{}]\s*$|\w+\([^)]*\)\s*$|^(todo|fixme|see |vedi )|licen[sc]e|copyright|warrant|javadoc|sonar|eslint|noinspection|deprecat|thread|cache|null\b|hibernate|spring|jackson|bean\b|compil|constructor|instan\w+|\bclass\b|\bmethod\b|metodo|override|algorithm|stored procedure|tasto|\barray|persist|business process|wrapper|\bjson\b|\bsql\b|\bpoi\b|parser|callback|\bhook\b|re-?render/i.test(s.trim())) out.push({ k, at: m.index, t: clip(s.trim(), 220) });
  }
  return out.slice(0, 40);
};
const CONST = /\b(\w*(?:MAX|MIN|LIMIT|LIMITE|SOGLIA|GIORNI|MESI|ANNI|DAYS|MONTHS|YEARS|THRESHOLD|PERCENT\w*|ALIQUOTA|TOLLERANZA|TOLERANCE|SCONTO|DISCOUNT)\w*)\b/, NOT_CONST = /PAGE|BUFFER|POOL|RETR|TIMEOUT|THREAD|CACHE|BATCH|CONNECTION|CHUNK|QUERY|FETCH|LOG|_COL$|_COLS$|CELL|_ROW|INDEX|_IDX|_PER_|_IN_|POSITION|PARAM|_VALUE$|INTEGER|LONG_|WIDTH|HEIGHT|COLUMN|RADIX|SCALE/;

// ---------- Java
const VALID = "NotNull|NotBlank|NotEmpty|Size|Length|Min|Max|Pattern|Digits|DecimalMin|DecimalMax|Range|Positive|PositiveOrZero|Negative|Past|PastOrPresent|Future|FutureOrPresent|Email|AssertTrue|AssertFalse|Column";
export function factsJava(text, file = "") {
  const { code, strings } = lex(text, true), line = liner(text), out = [], codes = {}, test = /(^|\/)src\/(test|it|integrationTest)\/|(Test|Tests|IT)\.java$/.test(file);
  const within = (a, b) => strings.filter((s) => s.a >= a && s.b <= b), push = (f) => { out.push(f); };
  if (test) {
    for (const m of code.matchAll(/@DisplayName\s*\(/g)) { const s = strings.find((q) => q.a > m.index); if (s && SENTENCE(s.v) && TEST_WORDS.test(s.v)) push({ k: "test", at: m.index, t: clip(s.v, 200) }); }
    for (const m of code.matchAll(/@(?:Test|ParameterizedTest)\b[^;{}]*?\bvoid\s+(\w{14,120})\s*\(/g)) { const w = camelWords(m[1].replace(/^test_?/, "")); if (w.split(" ").length >= 4 && TEST_WORDS.test(w)) push({ k: "test", at: m.index, t: w }); }
    const cls = code.match(/\bclass\s+(\w+)/)?.[1]; for (const m of code.matchAll(/\.\s*because\s*\(/g)) { const s = strings.find((q) => q.a > m.index); if (s && SENTENCE(s.v)) push({ k: "lint", at: m.index, t: clip(s.v, 200) }); }
    return { facts: out.slice(0, 60).map(({ at, ...f }) => ({ ...f, l: line(at), ...(cls && { e: cls }) })), codes };
  }
  const spots = [...code.matchAll(REFUSE)].map((m) => ({ m, at: m.index, open: m.index + m[0].length - 1 })), more = [];
  // Validations of a field and columns of an entity
  for (const m of code.matchAll(new RegExp(`@(${VALID})\\b\\s*(\\()?`, "g"))) more.push({ kind: "valid", m, at: m.index });
  for (const m of code.matchAll(/@(PreAuthorize|Secured|RolesAllowed)\s*\(/g)) more.push({ kind: "role", m, at: m.index });
  for (const m of code.matchAll(/\bstatic\s+final\s+(?:int|long|double|short|Integer|Long|Double|BigDecimal|Duration|Period)\s+(\w+)\s*=\s*([^;]{1,80});/g)) if (CONST.test(m[1]) && !NOT_CONST.test(m[1])) more.push({ kind: "const", m, at: m.index });
  for (const m of code.matchAll(/\bboolean\s+((?:is|can|has|must|should|may|allow|needs|requires|puo|deve|check|verifica|controlla)[A-Z]\w+)\s*\(([^)]*)\)\s*(?:throws\s+[\w.,\s]+)?\{/g)) more.push({ kind: "yes", m, at: m.index });
  for (const m of code.matchAll(/(?<![\w.])(?:[A-Z]\w*\s*\.\s*)?([A-Z][A-Z0-9_]{2,})\s*,\s*(?:EnumSet|Set|List|Arrays|Collections|ImmutableSet|ImmutableList)\s*\.\s*(?:of|asList|emptySet|emptyList|noneOf|singleton)\s*\(([^()]*)\)/g)) more.push({ kind: "state", m, at: m.index });
  for (const m of code.matchAll(/@Value\s*\(/g)) { const s = strings.find((q) => q.a > m.index && q.a < m.index + 40), v = s?.v.match(/^\$\{([\w.-]*(?:max|min|limit|soglia|giorni|days|threshold|percent)[\w.-]*):(-?[\d.]+)\}$/i); if (v && !/pool|timeout|size|page|retry|thread|batch|cache/i.test(v[1])) push({ k: "const", at: m.index, t: camelWords(v[1].replace(/\./g, " ")), v: v[2] }); }
  const ctx = around(code, new Set([...spots, ...more].map((s) => s.at)));
  for (const f of refused(text, code, strings, spots, ctx)) push(f);
  for (const { kind, m, at } of more) {
    const c = ctx.get(at), e = c?.cls ?? undefined;
    if (kind === "const") { const v = text.slice(at + m[0].indexOf("=") + 1, at + m[0].length - 1).replace(/^\s*(?:new\s+BigDecimal|BigDecimal\s*\.\s*valueOf|Duration\s*\.\s*of(\w+)|Period\s*\.\s*of(\w+))\s*\(\s*"?([^")]*)"?\s*\).*$/s, (_, u, p, x) => `${x}${u || p ? ` ${(u ?? p).toLowerCase()}` : ""}`).trim(); if (/^-?[\d_.]+[LlDdFf]?( \w+)?$/.test(v) && !/^-?[01]$/.test(v)) push({ k: "const", at, t: camelWords(m[1]), n0: m[1], v: v.replace(/_|[LlDdFf]$/g, ""), e }); continue; }
    if (kind === "role") { const z = close(code, at + m[0].length - 1), raw = within(at, z).map((s) => s.v).join(" "), fn = code.slice(z + 1, z + 600).match(/\b(\w+)\s*\([^;{]*\)\s*(?:throws[^{;]*)?[{;]/)?.[1]; if (raw) push({ k: "role", at, t: clip(raw, 160), e, fn: /\bclass\b/.test(code.slice(z + 1, z + 300).split("{")[0]) ? undefined : fn }); continue; }
    if (kind === "state") { const name = `${c?.fn ?? ""} ${code.slice(Math.max(0, at - 400), at)}`, to = [...m[2].matchAll(/([A-Z][A-Z0-9_]{2,})/g)].map((x) => x[1]); if (/transi|allowed|next|permess|consentit|ammess|possibil|prossim|stat(us|o|e)/i.test(name)) push({ k: "state", at, v: m[1], to: to.slice(0, 12), e }); continue; }
    if (kind === "yes") { const o = at + m[0].length - 1, z = close(code, o); if (z < 0 || z - o > 700) continue; const body = text.slice(o + 1, z).replace(/\/\/[^\n]*/g, "").trim(), r = body.match(/^(?:(?!return)[^;{}]{1,160};\s*){0,2}return\s+([\s\S]+?);$/)?.[1]; if (r && worth(r) && !/\binstanceof\b|hashCode|getClass/.test(r) && (r.match(/&&|\|\||[<>]|compareTo|isBefore|isAfter/) || /[A-Z][A-Z0-9]+_?[A-Z0-9]*\b/.test(r))) { const many = /&&|\|\||[<>]=?\s*[\w"]|compareTo|isBefore|isAfter/.test(r), says = /^(can|must|should|may|allow|puo|deve|needs|requires)[A-Z]|(able|abile|ibile|allowed|eligible|expired|scadut\w|valid\w?|overdue|locked|closed)$/i.test(m[1]); if ((many || says) && !/button|hidden|visible|visibile|print|\btab\b|enabled$|DisplayType|LogEnabled/i.test(camelWords(m[1])) && !/\bthis\s*[!=]=|\btypeof\b/.test(r)) push({ k: "method", at, t: camelWords(m[1]), w: plainWhen(r), e, fn: m[1], ...(says && many && { g: 1 }) }); } continue; }
    // kind === "valid": which field, and what it asks
    let p = at + m[0].length, args = "", lit = []; if (m[2]) { const z = close(code, p - 1); if (z < 0) continue; args = code.slice(p, z); lit = within(p, z); p = z + 1; }
    for (;;) { const s = code.slice(p).match(/^\s*(?:@[\w.]+\s*(\()?|\/\*|(?:private|protected|public|static|final|transient|volatile)\s)/); if (!s) break; if (s[1]) { const z = close(code, p + s[0].length - 1); if (z < 0) break; p = z + 1; } else p += s[0].length; }
    const d = code.slice(p, p + 300).match(/^\s*[\w.]+(?:\s*<[^;=(]*>)?(?:\s*\[\])?\s+(\w+)\s*([=;,)(])/); if (!d) continue; if (d[2] === "(" && !/^Assert/.test(m[1])) continue; if ((d[2] === "," || d[2] === ")") && !/\brecord\s+\w+/.test(code.slice(c?.from ?? at, at))) continue; const rec = /[,)]/.test(d[2]) ? code.slice(c.from, at).match(/\brecord\s+(\w+)/)?.[1] : null;
    const field = d[2] === "(" ? camelWords(d[1]).replace(/^(get|is) /, "").replace(/ (\w)/g, (_, x) => x.toUpperCase()) : d[1], num = (k) => args.match(new RegExp(`\\b${k}\\s*=\\s*(-?[\\d_]+)`))?.[1], only = args.match(/^\s*(-?[\d_.]+)[Ll]?\s*(,|$)/)?.[1] ?? num("value"), msg = lit.find((s) => /message\s*=\s*$/.test(code.slice(p - 1 < s.a ? at : at, s.a)))?.v;
    const base = { k: "field", at, e: rec ?? e, f: field, ...(msg && (SENTENCE(msg) ? { t: clip(msg, 200) } : /^\{?[\w.-]+\}?$/.test(msg) && { m: msg.replace(/[{}]/g, "") })) }, add = (c0, v) => push({ ...base, c: c0, ...(v !== undefined && { v: String(v).replace(/_/g, "") }) }), n = m[1];
    if (/^Not/.test(n)) add("required"); else if (n === "Size" || n === "Length") { if (num("max")) add("max", num("max")); if (num("min") && num("min") !== "0") add("min", num("min")); } else if (n === "Min" || n === "DecimalMin") add("from", only ?? lit[0]?.v); else if (n === "Max" || n === "DecimalMax") add("to", only ?? lit[0]?.v); else if (n === "Range") { if (num("min")) add("from", num("min")); if (num("max")) add("to", num("max")); }
    else if (n === "Pattern") add("pattern", clip(lit.find((s) => /regexp\s*=\s*$/.test(code.slice(at, s.a)))?.v ?? "", 80)); else if (n === "Digits") add("digits", `${num("integer") ?? "?"},${num("fraction") ?? "0"}`); else if (n === "Column") { if (/nullable\s*=\s*false/.test(args)) push({ ...base, c: "required", s: "db" }); if (num("length")) push({ ...base, c: "max", v: num("length"), s: "db" }); if (/unique\s*=\s*true/.test(args)) push({ ...base, c: "unique", s: "db" }); }
    else if (/^Assert/.test(n)) push({ ...base, k: "method", t: base.t ?? camelWords(d[1]), fn: d[1] }); else add(n[0].toLowerCase() + n.slice(1));
  }
  for (const f of notes(text, code)) push({ ...f, e: code.match(/\b(?:class|interface|enum|record)\s+(\w+)/)?.[1] });
  // Messages kept in an enum: BLOCKED("Il cliente è bloccato")
  if (/\benum\s+\w+/.test(code)) for (const m of code.matchAll(/(?:^|[,{;\s])([A-Z][A-Z0-9_]{2,})\s*\(/g)) { const z = close(code, m.index + m[0].length - 1), s = z > 0 && within(m.index, z).find((q) => SENTENCE(q.v)); if (s) codes[m[1]] = clip(s.v, 200); }
  for (const m of code.matchAll(/\bString\s+([A-Z][A-Z0-9_]{3,})\s*=\s*(?=")/g)) { const s = strings.find((q) => q.a === m.index + m[0].length); if (s && SENTENCE(s.v)) codes[m[1]] = clip(s.v, 200); }
  return { facts: out.slice(0, 250).map(({ at, ...f }) => ({ ...f, l: line(at) })), codes };
}

// ---------- TypeScript and React
export function factsTs(text, file = "") {
  const { code, strings } = lex(text), line = liner(text), out = [], str = new Map(strings.map((s) => [s.a, s])), push = (f) => out.push(f), base = file.split("/").pop().replace(/\.\w+$/, "").replace(/\.(test|spec|stories|schema)$/, "");
  if (/(^|\/)(e2e|cypress|playwright|__tests__)\/|\.(test|spec|cy)\.[jt]sx?$/.test(file)) {
    for (const m of code.matchAll(/\b(?:it|test)\s*(?:\.\s*\w+)?\s*\(\s*(?=['"`])/g)) { const s = str.get(m.index + m[0].length); if (s && s.v.length > 14 && SENTENCE(s.v) && TEST_WORDS.test(s.v) && !/render|snapshot|display|mostra il componente/i.test(s.v)) push({ k: "test", at: m.index, t: clip(s.v, 200) }); }
    return { facts: out.slice(0, 60).map(({ at, ...f }) => ({ ...f, l: line(at), e: base })), codes: {} };
  }
  if (/\.stories\./.test(file)) return { facts: [], codes: {} };
  const spots = [...code.matchAll(REFUSE)].map((m) => ({ m, at: m.index, open: m.index + m[0].length - 1 })), ctx = around(code, new Set(spots.map((s) => s.at)));
  for (const f of refused(text, code, strings, spots, ctx)) push({ ...f, e: f.e ?? base });
  const owner = (at) => { const l = [...code.slice(0, at).matchAll(/\b(?:const|let|function|class)\s+(\w+)/g)]; const s = l.findLast((x) => /schema|validat|form/i.test(x[1])) ?? l.at(-1); return !s || /^(form|validation|yup|zod)?schema$/i.test(s[1]) ? base : s[1]; };
  // zod and yup: name: z.string().min(3, "…")
  if (/\b(z|yup|Yup|Joi|joi|v)\s*\./.test(code)) {
    for (const m of code.matchAll(/(?:^|[{,\s])['"]?(\w+)['"]?\s*:\s*((?:z|yup|Yup|Joi|joi)\s*\.)/g)) {
      const a = m.index + m[0].length - m[2].length; let d = 0, z = a; for (; z < code.length; z++) { const c = code[z]; if ("([{".includes(c)) d++; else if (")]}".includes(c)) { if (!d) break; d--; } else if ((c === "," || c === ";") && !d) break; } const chain = code.slice(a, z), at = a, f = m[1], e = owner(a), zod = m[2][0] === "z"; if (/^\w+\s*\.\s*(object|array)\s*\(/.test(chain) && /:\s*(z|yup|Yup|Joi)\s*\./.test(chain)) continue;
      const kind = chain.match(/^\w+\s*\.\s*(?:coerce\s*\.\s*)?(\w+)/)?.[1], put = (c, v, msg) => push({ k: "field", at, e, f, c, s: "fe", ...(v !== undefined && { v }), ...(msg && (SENTENCE(msg) ? { t: clip(msg, 200) } : KEY.test(msg) && { m: msg })) });
      for (const q of chain.matchAll(/\.\s*(min|max|length|gte|lte|gt|lt|regex|matches|email|positive|nonnegative|nonempty|required|refine|test)\s*\(/g)) {
        const o = a + q.index + q[0].length - 1, y = close(code, o); if (y < 0) continue; const own = strings.filter((s) => s.a > o && s.b < y), msg = own.at(-1)?.v, v = code.slice(o + 1, y).match(/^\s*(-?[\d_.]+)/)?.[1]?.replace(/_/g, ""), n = q[1], size = /^(string|array)$/.test(kind);
        if ((n === "min" && v === "1" && size) || n === "nonempty" || n === "required") put("required", undefined, msg); else if (n === "min" && v) put(size ? "min" : "from", v, msg); else if (n === "max" && v) put(size ? "max" : "to", v, msg); else if (n === "length" && v) { put("max", v, msg); put("min", v, msg); } else if ((n === "gte" || n === "gt") && v) put("from", v, msg); else if ((n === "lte" || n === "lt") && v) put("to", v, msg); else if (n === "email" || n === "positive") put(n, undefined, msg); else if (/regex|matches/.test(n)) put("pattern", clip(text.slice(o + 1, y).match(/^\s*(\/.+?\/[a-z]*)\s*(,|$)/)?.[1] ?? "", 80), msg);
        else if (msg && SENTENCE(msg)) push({ k: "msg", at: o, t: clip(msg, 200), e, f, w: refineWhen(text, code, o, y), g: 1 });
      }
      if (zod && /\.\s*(optional|nullish|nullable)\s*\(/.test(chain)) put("optional");
    }
    for (const m of code.matchAll(/\}\s*\)\s*(?:\.\s*\w+\s*\([^()]*\)\s*)*\.\s*(?:refine|superRefine)\s*\(/g)) { const o = m.index + m[0].length - 1, y = close(code, o), msg = y > 0 && strings.filter((s) => s.a > o && s.b < y).findLast((s) => SENTENCE(s.v))?.v; if (msg) push({ k: "msg", at: o, t: clip(msg, 200), e: owner(m.index), w: refineWhen(text, code, o, y), g: 1 }); }
  }
  // react-hook-form: rules={{ required: "…", maxLength: { value: 11 } }} and register("vat", { … })
  for (const m of code.matchAll(/\brules\s*=\s*\{\{|\bregister\s*\(\s*(?=['"`])/g)) {
    const reg = m[0][0] === "r" && m[0].startsWith("reg"), o = reg ? code.indexOf("(", m.index) : m.index + m[0].length - 1, y = close(code, o); if (y < 0) continue; const f = reg ? str.get(m.index + m[0].length)?.v : strings.findLast((s) => s.b < m.index && /\bname\s*=\s*\{?\s*$/.test(code.slice(Math.max(0, s.a - 20), s.a)))?.v; if (!f || !/^[\w.]+$/.test(f)) continue; const part = code.slice(o, y);
    for (const q of part.matchAll(/\b(required|maxLength|minLength|max|min)\s*:\s*/g)) { const at = o + q.index, rest = code.slice(at + q[0].length, at + q[0].length + 200), msg = strings.find((s) => s.a >= at && s.a < at + 160 && /^[^,]*$/.test(code.slice(at + q[0].length, s.a).replace(/^\s*\{\s*value\s*:\s*[^,]*,/, "")))?.v, v = rest.match(/^\s*(?:\{\s*value\s*:\s*)?(-?[\d.]+)/)?.[1]; if (q[1] !== "required" && !v) continue; push({ k: "field", at, e: owner(m.index), f: f.split(".").pop(), s: "fe", c: { required: "required", maxLength: "max", minLength: "min", max: "to", min: "from" }[q[1]], ...(v && q[1] !== "required" && { v }), ...(msg && SENTENCE(msg) && { t: clip(msg, 200) }) }); }
  }
  // A button that cannot be pressed, a part shown only in some states
  for (const m of code.matchAll(/\b(?:disabled|isDisabled|readOnly)\s*=\s*\{/g)) { const o = m.index + m[0].length - 1, y = close(code, o); if (y < 0 || y - o > 240) continue; const w = text.slice(o + 1, y).trim(); if (!/["'`]?[A-Z][A-Z_]{3,}["'`]?|\b(can|has|is)[A-Z]\w*\b.*(&&|\|\|)|stat(us|o)|role|ruolo|[<>]=?\s*\d/.test(w) || /^!?\w*(loading|submitting|pending|saving|valid|dirty)\w*$/i.test(w)) continue; const lab = text.slice(y, y + 200).match(/^\}[^<>]*>\s*(?:\{t\(\s*["'`]([\w.-]+)["'`]\s*\)\}|([^<>{}\n]{2,40}))/); push({ k: "ui", at: m.index, t: lab?.[2]?.trim() ?? "", ...(lab?.[1] && { m: lab[1] }), w: plainWhen(w.replace(/["'`]/g, "")), e: base }); }
  for (const m of code.matchAll(/\bconst\s+([A-Z][A-Z0-9_]+)\s*(?::\s*\w+\s*)?=\s*(-?[\d_.]+)\s*;?/g)) if (CONST.test(m[1]) && !NOT_CONST.test(m[1]) && !/^-?[01]$/.test(m[2])) push({ k: "const", at: m.index, t: camelWords(m[1]), n0: m[1], v: m[2].replace(/_/g, ""), e: base });
  for (const m of code.matchAll(/(?<![\w.])(?:['"]?([A-Z][A-Z0-9_]{2,})['"]?|\[[\w.]*\.([A-Z][A-Z0-9_]{2,})\])\s*:\s*\[([^\][]*)\]/g)) { const to = [...text.slice(m.index, m.index + m[0].length).split(":").slice(1).join(":").matchAll(/([A-Z][A-Z0-9_]{2,})/g)].map((x) => x[1]); if (/transi|allowed|next|stat(us|o|e)/i.test(code.slice(Math.max(0, m.index - 300), m.index)) && to.length) push({ k: "state", at: m.index, v: m[1] ?? m[2], to: to.slice(0, 12), e: base }); }
  for (const f of notes(text, code)) push({ ...f, e: base });
  return { facts: out.slice(0, 200).map(({ at, ...f }) => ({ ...f, l: line(at) })), codes: {} };
}
function refineWhen(text, code, o, y) { const m = code.slice(o + 1, y).match(/^\s*(?:async\s*)?\(?[^=]*?\)?\s*=>\s*/); if (!m) return null; const a = o + 1 + m[0].length; let d = 0, z = a; for (; z < y; z++) { const c = code[z]; if ("([{".includes(c)) d++; else if (")]}".includes(c)) d--; else if (c === "," && !d) break; } const w = text.slice(a, z).trim(); return w.startsWith("{") || w.length > 260 ? null : `vale solo: ${plainWhen(w.replace(/["'`]/g, ""))}`; }

// ---------- database: SQL and Liquibase
export function factsSql(text, file = "") {
  const out = [], line = liner(text), at = (m) => m.index, push = (f) => out.push(f), tableAt = (i) => { const l = [...text.slice(Math.max(0, i - 6000), i).matchAll(/\b(?:CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?|ALTER\s+TABLE\s+(?:ONLY\s+)?|tableName\s*[=:]\s*)["'`]?([\w.]+)/gi)].at(-1); return l?.[1].split(".").pop(); }, field = (s) => s.toLowerCase().replace(/_(\w)/g, (_, c) => c.toUpperCase());
  for (const m of text.matchAll(/\bCHECK\s*\(/gi)) { const o = m.index + m[0].length - 1, z = close(text.replace(/'[^'\n]*'/g, (s) => " ".repeat(s.length)), o); if (z < 0 || z - o > 600) continue; const w = text.slice(o + 1, z).replace(/\s+/g, " ").replace(/::\w+( varying)?/g, "").trim(); push({ k: "field", at: at(m), e: tableAt(m.index), f: field(w.match(/^\(*\s*["`]?(\w+)/)?.[1] ?? ""), c: "check", v: clip(w, 160), s: "db" }); }
  for (const m of text.matchAll(/\b(?:RAISE_APPLICATION_ERROR\s*\(\s*-?\d+\s*,\s*|RAISE\s+EXCEPTION\s+|SIGNAL\s+SQLSTATE\s+(?:VALUE\s+)?'?\w+'?\s*(?:SET\s+MESSAGE_TEXT\s*=\s*|\())'((?:[^']|'')+)'/gi)) if (SENTENCE(m[1])) push({ k: "msg", at: at(m), t: clip(m[1].replace(/''/g, "'").replace(/%/g, "…"), 200), w: clip([...text.slice(Math.max(0, m.index - 400), m.index).matchAll(/\bIF\s+([\s\S]+?)\s+THEN/gi)].at(-1)?.[1].replace(/\s+/g, " ") ?? "", 160) || null, e: tableAt(m.index) ?? file.split("/").pop().replace(/\.\w+$/, ""), g: 1 });
  const unique = (i, cols, table) => { const list = cols.split(",").map((c) => field(c.trim().replace(/["'`]/g, ""))).filter(Boolean); if (list.length && list.length < 6) push({ k: "field", at: i, e: (table ?? tableAt(i))?.split(".").pop(), f: list[0], c: "unique", v: list.join(", "), s: "db" }); };
  for (const m of text.matchAll(/\bUNIQUE\s*(?:KEY\s+["`]?\w+["`]?\s*)?\(([^()]+)\)/gi)) unique(m.index, m[1]); for (const m of text.matchAll(/addUniqueConstraint\b([\s\S]{0,400}?)(?:\/>|\n\s*-\s|\n\s*\n|$)/g)) { const c = m[1].match(/columnNames\s*[=:]\s*["']?([^"'\n]+)/)?.[1], t = m[1].match(/tableName\s*[=:]\s*["']?([\w.]+)/)?.[1]; if (c) unique(m.index, c, t); }
  if (out.length > 120) out.length = 120; return { facts: out.map(({ at: i, ...f }) => ({ ...f, l: line(i) })), codes: {} };
}

// ---------- rules the tools already check: Semgrep, ESLint, Checkstyle
export function factsLint(text, file = "") {
  const out = [], line = liner(text);
  if (/\.xml$/.test(file) && !/RegexpSingle|IllegalMethod|IllegalImport/.test(text)) return { facts: [], codes: {} };
  if (/\.ya?ml$/.test(file)) for (const m of text.matchAll(/^(\s*)-\s+id:\s*([\w.-]+)\s*\n([\s\S]*?)(?=^\s*-\s+id:|(?![\s\S]))/gm)) { const s = m[3].match(/^\s*message:\s*(?:[|>][+-]?\s*\n((?:\s+.+\n?)+?)(?=\s*\w+:|$)|["']?(.+?)["']?\s*$)/m), t = (s?.[1] ?? s?.[2] ?? "").replace(/\s+/g, " ").trim(); if (t) out.push({ k: "lint", l: line(m.index + m[1].length), t: clip(t, 200), id: m[2] }); }
  else if (/\.xml$/.test(file)) for (const m of text.matchAll(/<property\s+name="message"\s+value="([^"]{10,300})"/g)) { if (!/trailing|\btabs?\b|\(CR\+LF\)|printStackTrace|new ?line|delimiter|blank line|space|header/i.test(m[1])) out.push({ k: "lint", l: line(m.index), t: clip(m[1], 200) }); }
  else for (const m of text.matchAll(/["']?message["']?\s*:\s*(["'`])((?:(?!\1).){10,300})\1/g)) out.push({ k: "lint", l: line(m.index), t: clip(m[2], 200) });
  return { facts: out.slice(0, 80), codes: {} };
}
export const isLintFile = (f) => /(^|\/)(\.?eslint[^/]*\.(json|[cm]?js|ts)|\.eslintrc[^/]*|\.semgrep[^/]*\.ya?ml|checkstyle[^/]*\.xml)$/i.test(f) || /(^|\/)\.?semgrep\/.*\.ya?ml$/i.test(f);
