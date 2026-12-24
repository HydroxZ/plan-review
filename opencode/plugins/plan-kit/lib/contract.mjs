// Do backend and frontend agree? Java DTOs against TypeScript types and zod schemas, by text. No AI.
// It reads the usual shapes (class or record with field annotations, interface/type, z.object); what it
// cannot read it leaves out, so it reports a difference, it never proves there is none.
import path from "node:path";
import { loadPlan, updateState } from "./store.mjs";
import { loadStack, walk, read } from "./stack.mjs";
import { matchesAny, now } from "./util.mjs";

const NUM = /^(int|long|short|double|float|byte|Integer|Long|Short|Double|Float|BigDecimal|BigInteger|Number)$/;
const STR = /^(String|UUID|LocalDate|LocalDateTime|OffsetDateTime|ZonedDateTime|Instant|Date|char|Character)$/;
export function javaType(t) {
  const b = t.replace(/<.*$/, "").trim();
  if (NUM.test(b)) return "number";
  if (STR.test(b)) return "string";
  if (/^(boolean|Boolean)$/.test(b)) return "boolean";
  if (/^(List|Set|Collection)$/.test(b) || /\[\]$/.test(t)) return "array";
  return "other";
}
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
const REQ = /@(NotNull|NotBlank|NotEmpty)\b/;
const PRIMITIVE = /^(int|long|short|double|float|byte|boolean|char)$/;
const fieldOf = (ann, type, name) => ({ name: ann.match(/@JsonProperty\(\s*(?:value\s*=\s*)?"([^"]+)"/)?.[1] ?? name, type: javaType(type), required: REQ.test(ann) || PRIMITIVE.test(type) });

// Split on commas that are not inside (), <>, {} or a string.
function splitTop(s) {
  const out = []; let depth = 0, cur = "", q = null;
  for (const ch of s) {
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'" || ch === "`") q = ch;
    if ("(<{[".includes(ch)) depth++;
    if (")>}]".includes(ch)) depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}
// Text between the bracket at i and its partner.
function block(s, i) {
  const open = s[i], close = { "{": "}", "(": ")" }[open];
  let d = 0;
  for (let j = i; j < s.length; j++) { if (s[j] === open) d++; else if (s[j] === close && --d === 0) return s.slice(i + 1, j); }
  return "";
}

export function parseJava(text) {
  const src = strip(text), out = [];
  const rec = /\brecord\s+(\w+)\s*(?:<[^>]*>)?\s*\(/g;
  for (let m; (m = rec.exec(src));) {
    const fields = splitTop(block(src, m.index + m[0].length - 1)).map((p) => {
      const f = p.trim().match(/^((?:@\w+(?:\([^)]*\))?\s*)*)([\w.]+(?:<.*>)?(?:\[\])?)\s+(\w+)$/s);
      return f && fieldOf(f[1], f[2], f[3]);
    }).filter(Boolean);
    out.push({ name: m[1], fields });
  }
  const cls = /\bclass\s+(\w+)[^{]*\{/g;
  for (let m; (m = cls.exec(src));) {
    // Methods and inner blocks out, fields stay.
    let body = block(src, m.index + m[0].length - 1);
    for (let prev; prev !== body;) { prev = body; body = body.replace(/\{[^{}]*\}/g, ";"); }
    body = body.replace(/[^;]*\bstatic\b[^;]*;/g, ";");
    const fields = [...body.matchAll(/((?:@\w+(?:\((?:[^()"]|"[^"]*")*\))?\s*)*)(?:(?:private|protected|public|final)\s+)*([\w.]+(?:<[^;=()]*>)?(?:\[\])?)\s+(\w+)\s*(?:=[^;]*)?;/g)]
      .filter((f) => !/\b(static|return|package|import)\b/.test(f[0])).map((f) => fieldOf(f[1], f[2], f[3]));
    if (fields.length) out.push({ name: m[1], fields });
  }
  return out;
}

const tsType = (t) => { const b = t.replace(/\|\s*(null|undefined)\b/g, "").trim(); return /\[\]$|^(Readonly)?Array</.test(b) ? "array" : /^(string|Date|['"`])/.test(b) ? "string" : /^number\b/.test(b) ? "number" : /^boolean\b/.test(b) ? "boolean" : "other"; };
export function parseTs(text) {
  const src = strip(text), out = [];
  const re = /\b(?:interface\s+(\w+)[^{=]*|type\s+(\w+)\s*=\s*)\{/g;
  for (let m; (m = re.exec(src));) {
    let body = block(src, m.index + m[0].length - 1);
    const fields = [];
    for (const line of splitTop(body.replace(/[;\n]/g, ","))) {
      const f = line.trim().match(/^(?:readonly\s+)?['"]?(\w+)['"]?(\?)?\s*:\s*(.+)$/s);
      if (f) fields.push({ name: f[1], type: tsType(f[3]), required: !f[2] && !/\|\s*(null|undefined)\b/.test(f[3]) });
    }
    out.push({ name: m[1] ?? m[2], kind: "tipo", fields });
  }
  const zod = /\b(?:const|let)\s+(\w+)\s*=\s*z\s*\.object\(\s*\{/g;
  for (let m; (m = zod.exec(src));) {
    const fields = splitTop(block(src, m.index + m[0].length - 1)).map((p) => {
      const f = p.trim().match(/^['"]?(\w+)['"]?\s*:\s*z\s*\.\s*(?:coerce\s*\.\s*)?(\w+)([\s\S]*)$/);
      if (!f) return null;
      const type = { string: "string", number: "number", boolean: "boolean", array: "array", date: "string", enum: "string" }[f[2]] ?? "other";
      return { name: f[1], type, required: !/\.(optional|nullish|nullable)\(/.test(f[3]) };
    }).filter(Boolean);
    out.push({ name: m[1], kind: "schema", fields });
  }
  return out;
}

const key = (n) => { let s = n.toLowerCase(); for (let p; p !== s;) { p = s; s = s.replace(/(dto|request|response|schema|type|form|values|data|payload|create|update|save)$/, ""); } return s; };

export function contractCheck(root, plan) {
  const stack = loadStack(root);
  const dirs = Object.entries(plan.repos ?? {}).map(([name, rel]) => ({ name, dir: path.resolve(root, rel), role: stack.repos?.[name]?.role }));
  const mine = (repo) => (plan.todos ?? []).filter((t) => t.repo === repo).flatMap((t) => t.allowedFiles ?? []);
  const be = [], fe = [];
  for (const r of dirs) {
    const files = walk(r.dir);
    if (r.role !== "fe") for (const f of files.filter((x) => /(Dto|DTO|Request|Response)\.java$/.test(x) && x.includes("src/main/") && matchesAny(x, mine(r.name)))) for (const c of parseJava(read(r.dir, f))) be.push({ ...c, file: f, repo: r.name });
    if (r.role !== "be") for (const f of files.filter((x) => /^(src|packages|app)\/.*\.tsx?$/.test(x) && !/\.(test|spec|stories|d)\.tsx?$/.test(x))) for (const c of parseTs(read(r.dir, f))) fe.push({ ...c, file: f, repo: r.name });
  }
  // Fields this plan talks about: the template's field and every name quoted in a contract.
  const text = (plan.contracts ?? []).map((c) => c.body).join("\n");
  const planned = (n) => plan.template?.params?.field === n || new RegExp(`(^|[^\\w])${n.replace(/[^\w]/g, "")}([^\\w]|$)`).test(text);
  const rows = [];
  for (const b of be) for (const f of fe.filter((x) => key(x.name) === key(b.name))) {
    for (const bf of b.fields) {
      const ff = f.fields.find((x) => x.name === bf.name);
      const p = planned(bf.name), own = plan.template?.params?.field === bf.name; // a Java field without @NotNull says nothing: it counts only for the field this plan is about
      if (!ff && !p) continue;
      const diff = !ff ? "manca nel frontend"
        : bf.type !== ff.type && bf.type !== "other" && ff.type !== "other" ? "tipo diverso"
          : (bf.required && !ff.required) || (own && ff.required && !bf.required) ? "obbligatorietà diversa" : null;
      rows.push({ be: `${b.name}.${bf.name}`, fe: `${f.name}.${bf.name}`, feKind: f.kind, name: bf.name, planned: p, diff,
        left: { type: bf.type, required: bf.required, file: `${b.repo}/${b.file}` }, right: ff ? { type: ff.type, required: ff.required, file: `${f.repo}/${f.file}` } : null });
    }
  }
  rows.sort((a, b) => (b.planned - a.planned) || (!!b.diff - !!a.diff));
  return { at: now(), pairs: new Set(rows.map((r) => `${r.be.split(".")[0]}|${r.fe.split(".")[0]}`)).size, open: rows.filter((r) => r.diff && r.planned).length, others: rows.filter((r) => r.diff && !r.planned).length, rows: rows.filter((r) => r.planned || r.diff).slice(0, 40) };
}

export function runContractCheck(root, id) {
  const res = contractCheck(root, loadPlan(root, id));
  updateState(root, id, (s) => { s.contractCheck = res; });
  return res;
}
export const formatContract = (r) => !r.pairs ? "Nessuna coppia DTO/tipo riconosciuta: controllo non eseguibile."
  : `${r.open} differenze sui campi del piano, ${r.others} su altri campi\n${r.rows.filter((x) => x.diff).map((x) => `- ${x.be} ↔ ${x.fe}: ${x.diff}${x.right ? ` (BE ${x.left.type}${x.left.required ? " obbligatorio" : " facoltativo"}, FE ${x.right.type}${x.right.required ? " obbligatorio" : " facoltativo"})` : ""}`).join("\n")}`;
