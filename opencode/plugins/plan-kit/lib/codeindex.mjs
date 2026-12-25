// A small index of a repo's source files, for the blast radius: what each file imports, exports, declares, calls and serves.
// Made for big repos: only files git knows, one linear pass per file, and a file is read again only when it changed.
// No compiler and no dependencies: what it cannot read it leaves out, and the caller says so.
import fs from "node:fs";
import path from "node:path";
import { git } from "./git.mjs";
import { plansDir } from "./store.mjs";
import { hash } from "./util.mjs";

const VERSION = 9, MAX_BYTES = 800_000, WANTED = /\.(tsx?|jsx?|mjs|cjs|java)$/, OPENAPI = /(openapi|swagger|api-?docs|contract)[^/]*\.ya?ml$|\/(openapi|swagger)\/.*\.ya?ml$/i;
const NOISE = /(^|\/)(node_modules|dist|build|target|out|vendor|coverage|\.next|storybook-static)\/|\.min\.js$|\.bundle\.js$/;
export const isTest = (f) => /(^|\/)(__tests__|__mocks__|tests?|e2e|cypress|playwright|mocks)\/|\.(test|spec|stories|cy)\.[jt]sx?$|(^|\/)src\/(test|it|integrationTest)\/|(Test|Tests|IT)\.java$/.test(f);

// ---------- one pass over the text: comments and the words inside strings become spaces, positions stay the same
export function lex(text, java = false) {
  const strings = [], cut = [], n = text.length, tpl = []; // tpl: open template literals, { start, from, depth }
  const blank = (a, b) => { if (b > a) cut.push([a, b]); };
  let i = 0, prev = ""; // prev: last character that is not a space
  const quoted = (q) => {
    for (let j = i + 1; j < n; j++) { const c = text[j]; if (c === "\\") j++; else if (c === q) return j; else if (c === "\n") return -1; }
    return -1;
  };
  while (i < n) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "/" && prev !== ":") { let j = text.indexOf("\n", i); if (j < 0) j = n; blank(i, j); i = j; continue; }
    if (c === "/" && text[i + 1] === "*") { let j = text.indexOf("*/", i + 2); j = j < 0 ? n : j + 2; blank(i, j); i = j; continue; }
    if (java && c === '"' && text.startsWith('"""', i)) { let j = text.indexOf('"""', i + 3); if (j < 0) j = n - 3; blank(i + 1, j + 2); i = j + 3; prev = '"'; continue; }
    if (c === '"' || c === "'") {
      const j = quoted(c);
      if (j > 0) { strings.push({ a: i, b: j, v: text.slice(i + 1, j) }); blank(i + 1, j); i = j + 1; prev = c; continue; }
    } else if (!java && c === "`") { tpl.push({ start: i, from: i + 1, depth: 0, inside: false }); i++; if (!template()) break; prev = "`"; continue; }
    else if (!java && c === "/" && text[i + 1] !== ">" && (prev === "" || "(,=:[!&|?{;".includes(prev))) { // a regular expression
      let j = i + 1, set = false;
      for (; j < n && text[j] !== "\n"; j++) { const d = text[j]; if (d === "\\") j++; else if (d === "[") set = true; else if (d === "]") set = false; else if (d === "/" && !set) break; }
      if (text[j] === "/") { blank(i + 1, j); i = j + 1; prev = "/"; continue; }
    } else if (tpl.length) {
      const t = tpl.at(-1);
      if (c === "{") t.depth++;
      else if (c === "}") { if (t.depth) t.depth--; else { t.from = i + 1; i++; if (!template()) break; prev = "`"; continue; } }
    }
    if (c > " ") prev = c;
    i++;
  }
  // The words of a template literal, up to its end or to the next ${ (whose content is code).
  function template() {
    const t = tpl.at(-1);
    for (; i < n; i++) {
      const c = text[i];
      if (c === "\\") i++;
      else if (c === "`") { blank(t.from, i); tpl.pop(); strings.push({ a: t.start, b: i, v: text.slice(t.start + 1, i) }); i++; return true; }
      else if (c === "$" && text[i + 1] === "{") { blank(t.from, i); i += 2; t.depth = 0; return true; }
    }
    return false;
  }
  let code = "", at = 0;
  cut.sort((x, y) => x[0] - y[0]);
  for (const [a, b] of cut) { if (a < at) continue; code += text.slice(at, a) + text.slice(a, b).replace(/[^\n]/g, " "); at = b; }
  code += text.slice(at);
  strings.sort((x, y) => x.a - y.a);
  return { code, strings };
}
export function liner(text) {
  const nl = [-1]; for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) nl.push(i);
  return (pos) => { let a = 0, b = nl.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (nl[m] < pos) a = m; else b = m - 1; } return a + 1; };
}
const at = (strings) => new Map(strings.map((s) => [s.a, s]));

// ---------- TypeScript / JavaScript
const names = (list) => list.split(",").map((x) => x.trim().replace(/^type\s+/, "")).filter(Boolean).map((x) => { const m = x.match(/^([\w$]+)(?:\s+as\s+([\w$]+))?$/); return m ? [m[1], m[2] ?? m[1]] : null; }).filter(Boolean);
const HTTP = /(?:\.\s*(get|post|put|patch|delete|head|request)\s*|\b(fetch|axios|ky|request|useSWR|useFetch|http)\s*)(?:<[^;(){}]{0,200}>)?\s*\(\s*$/i;
const ROUTE = /(\b(path|to|href|pathname|redirectTo|navigateTo)\s*[:=]\s*\{?\s*$)|(\b(navigate|push|replace|redirect|useMatch|matchPath|generatePath)\s*\(\s*$)/;
const NOT_URL = /^(\.{1,2}\/|@|~\/|(application|text|image|audio|video|multipart|font)\/)|\s(?![^{]*\})|\.(css|scss|less|svg|png|jpe?g|gif|webp|woff2?|ico|md|tsx?|jsx?)$|^\/*$/;

export function parseTs(text) {
  const { code, strings } = lex(text), str = at(strings), line = liner(text);
  const e = { im: [], ex: {}, re: [], d: [], u: [], c: [] };
  const used = new Set(); // strings that are module names
  // import … from "x" · export … from "x"
  for (const m of code.matchAll(/\b(import|export)\b([^;'"`=()]*?)\bfrom\s*(?=['"])/g)) {
    const s = str.get(m.index + m[0].length); if (!s) continue;
    used.add(s.a);
    const clause = m[2].replace(/^\s*type\b(?!\s*,|\s*from)/, " ").trim(), braces = clause.match(/\{([^}]*)\}/), l = line(m.index);
    if (m[1] === "import") {
      const list = braces ? names(braces[1]) : [], star = clause.match(/\*\s*as\s+([\w$]+)/), def = clause.replace(/\{[^}]*\}/, "").match(/^([\w$]+)/);
      if (def) list.push(["default", def[1]]);
      if (star) list.push(["*", star[1]]);
      e.im.push([s.v, list, l]);
    } else if (braces) e.re.push([s.v, names(braces[1])]);
    else { const as = clause.match(/\*\s*as\s+([\w$]+)/); e.re.push([s.v, as ? [["*", as[1]]] : "*"]); }
  }
  // import("x") · require("x"), with the name it is given
  for (const m of code.matchAll(/\b(import|require)\s*\(\s*(?=['"`])/g)) {
    const s = str.get(m.index + m[0].length); if (!s) continue;
    used.add(s.a);
    const local = code.slice(Math.max(0, m.index - 220), m.index).match(/\b(?:const|let|var)\s+([\w$]+|\{[^}]*\})\s*(?::[^=;]{0,80})?=\s*[^;]*$/)?.[1];
    const pick = code.slice(s.b, s.b + 200).match(/^['"`]\s*\)\s*\.then\s*\(\s*\(?\s*\{?\s*(\w+)\s*\}?\s*\)?\s*=>\s*\(?\s*\{\s*default\s*:\s*(?:\w+\s*\.\s*)?(\w+)/)?.[2];
    if (local?.startsWith("{")) e.im.push([s.v, names(local.slice(1, -1).replace(/:/g, " as ")), line(m.index)]);
    else e.im.push([s.v, [[pick ?? (m[1] === "require" ? "*" : "default"), local ?? null]], line(m.index)]);
  }
  // Declarations at the start of a line are the top level, and last until the next one.
  const mine = new Map();
  for (const m of code.matchAll(/^(export\s+)?(default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(function\s*\*?|class|const|let|var|interface|type|enum)\s+([\w$]+|\{[^}=]*\})/gm)) {
    const l = line(m.index), kind = m[3][0] === "f" ? "f" : m[3];
    if (m[4][0] === "{") { // export const { useGetXQuery } = api
      const from = code.slice(m.index + m[0].length, m.index + m[0].length + 80).match(/^\s*=\s*([\w$]+)/)?.[1];
      for (const [k, as] of names(m[4].slice(1, -1).replace(/:/g, " as "))) { e.d.push([as, l, "x", from ?? null, k]); mine.set(as, 1); if (m[1]) e.ex[as] = as; }
      continue;
    }
    const tail = code.slice(m.index + m[0].length, m.index + m[0].length + 240);
    const shape = kind === "class" || /^[^;=\n]*=\s*(?:Object\s*\.\s*freeze\s*\(\s*)?\{/.test(tail) ? "o" : kind; // "o": an object or a class, whose members are used one by one
    e.d.push([m[4], l, kind === "interface" || kind === "type" || kind === "enum" ? "t" : shape === "o" ? "o" : "f"]); mine.set(m[4], 1);
    if (m[1]) { e.ex[m[4]] = m[4]; if (m[2]) e.ex.default = m[4]; }
  }
  for (const m of code.matchAll(/^export\s+default\s+(?!(?:async\s+)?function\b|(?:abstract\s+)?class\b)([^;]{1,300})/gm)) {
    const id = [...m[1].matchAll(/[\w$]+/g)].map((x) => x[0]).filter((x) => mine.has(x)).at(-1);
    if (id) e.ex.default = id; else { e.d.push(["default", line(m.index), "f"]); e.ex.default = "default"; }
  }
  for (const m of code.matchAll(/^export\s+default\s+(?:async\s+)?function\s*\*?\s*\(/gm)) { e.d.push(["default", line(m.index), "f"]); e.ex.default = "default"; }
  for (const m of code.matchAll(/^export\s*\{([^}]*)\}(?!\s*from)/gm)) for (const [a, b] of names(m[1])) e.ex[b] = a;
  e.d.sort((a, b) => a[1] - b[1]);

  // Texts that look like addresses: calls to a server, routes of the app, constants
  const known = new Set(), routes = /<Route\b|createBrowserRouter|createRoutesFromElements|useRoutes|RouteObject|RouteProps/.test(code);
  for (const s of strings) {
    if (used.has(s.a) || !s.v || s.v.length > 300) continue;
    const before = code.slice(Math.max(0, s.a - 260), s.a), after = code.slice(s.b + 1, s.b + 200);
    let v = s.v;
    if (/^\s*\+/.test(after) && v.endsWith("/")) v += "${}";
    const plus = before.match(/([\w$.]+)\s*\+\s*$/); if (plus) v = `\${${plus[1]}}${v}`;
    const isConst = before.match(/\b(?:const|let|var|readonly)\s+([\w$]+)\s*(?::[^=;]{0,60})?=\s*$/)?.[1], key = !isConst && before.match(/(?:^|[{,\s])['"]?([\w$]+)['"]?\s*:\s*(?:\([^()]*\)\s*=>\s*)?$/)?.[1];
    if (routes && !v.includes("/") && /^[:*\w-]*$/.test(v) && /\bpath\s*[:=]\s*\{?\s*$/.test(before)) { e.u.push([v, line(s.a), "R"]); continue; }
    const url = v.includes("/") && !NOT_URL.test(v.replace(/\$\{[^}]*\}/g, "{}"));
    if ((isConst || key) && (url || /^[\w-]+$/.test(v) && isConst)) { e.c.push([isConst ?? `.${key}`, v, line(s.a)]); known.add(isConst); }
    if (!url) continue;
    const lead = plus ? before.slice(0, plus.index) : before, call = lead.match(HTTP), route = !call && ROUTE.test(lead);
    let method = (call?.[1] ?? "").toUpperCase(); if (method === "REQUEST" || method === "HEAD") method = "";
    if (!method) method = (`${before.slice(-160)} ${text.slice(s.b, s.b + 200)}`.match(/\bmethod\s*:\s*['"`](\w+)/)?.[1] ?? (call?.[2]?.toLowerCase() === "fetch" ? "GET" : "")).toUpperCase();
    e.u.push([v, line(s.a), route ? (/\bpath(name)?\s*[:=]\s*\{?\s*$/.test(before) ? "R" : "N") : method || (call ? "?" : "")]);
  }
  // api.get(URL): the address is a name
  const imported = new Set(e.im.flatMap((i) => i[1].map((x) => x[1])));
  for (const m of code.matchAll(/(?:\.\s*(get|post|put|patch|delete)|\b(?:fetch|axios))\s*(?:<[^;(){}]{0,200}>)?\s*\(\s*([A-Za-z_$][\w$]*)((?:\s*\.\s*[\w$]+)*)\s*[,)]/g))
    if (known.has(m[2]) || (m[3] && imported.has(m[2])) || (imported.has(m[2]) && /^[A-Z_]+$/.test(m[2]))) e.u.push([`\${${m[2]}${m[3].replace(/\s/g, "")}}`, line(m.index), (m[1] ?? "?").toUpperCase()]);
  e.r = routes || (/\broutes?\b/i.test(code) && e.u.some((x) => x[2] === "R" && /^\//.test(x[0])) && /\b(component|element|lazy)\s*[:=]/.test(code)) ? 1 : 0;
  e.mc = [...new Set([...code.matchAll(/\.\s*([a-z][\w$]{3,60})\s*(?:<[^;(){}]{0,80}>)?\(/g)].map((m) => m[1]))].slice(0, 200).join(" ");
  if (!e.c.length) delete e.c; if (!e.re.length) delete e.re;
  return e;
}

// ---------- Java
const TYPES = (s) => [...new Set([...s.matchAll(/(?<![@\w.])[A-Z]\w*/g)].map((m) => m[0]))];
const VERB = /@(Get|Post|Put|Patch|Delete|Request)Mapping\b|@(GET|POST|PUT|PATCH|DELETE)\b/;
export function parseJava(text) {
  const { code, strings } = lex(text, true), line = liner(text);
  const e = { p: code.match(/^\s*package\s+([\w.]+)/m)?.[1] ?? "", t: [], e: [], u: [], k: {} };
  const within = (a, b) => strings.filter((s) => s.a >= a && s.b <= b);
  // The head of every class, method and field: the text between two of { } ; that are not inside parentheses.
  let par = 0, depth = 0, from = 0;
  const stack = [], annotated = new Set(); // stack: the classes we are in, { depth, cls }
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === "(") par++;
    else if (c === ")") { if (par) par--; }
    else if (par === 0 && (c === "{" || c === "}" || c === ";")) {
      if (c !== "}") head(from, i, c);
      if (c === "{") depth++;
      else if (c === "}") { depth--; if (stack.at(-1)?.depth === depth) stack.pop(); }
      from = i + 1;
    }
  }
  function head(a, b, end) {
    const src = code.slice(a, b); if (!src.trim()) return;
    const top = stack.at(-1), member = top && depth === top.depth + 1;
    const note = (name) => { const m = src.match(new RegExp(`@(?:${name})\\b\\s*(\\()?`)); if (!m) return null; if (!m[1]) return []; const s = a + m.index + m[0].length - 1; let d = 0, z = s; for (; z < b; z++) { if (code[z] === "(") d++; else if (code[z] === ")" && --d === 0) break; } return [s, z]; };
    const address = (span) => {
      if (!span?.length) return [""];
      const inside = code.slice(span[0] + 1, span[1]), list = within(span[0], span[1]).filter((s) => { const pre = code.slice(span[0] + 1, s.a); annotated.add(s.a); const k = pre.match(/(\w+)\s*=\s*\{?[^=]*$/)?.[1]; return !k || k === "value" || k === "path"; }).map((s) => s.v);
      if (list.length) return list;
      const ref = inside.match(/^\s*(?:(?:value|path)\s*=\s*)?([\w.]+)\s*(?:,|$)/)?.[1];
      return ref && !/^(name|url|method|consumes|produces)$/.test(ref) ? [`\${${ref}}`] : [""];
    };
    const kind = depth === (top ? top.depth + 1 : 0) && src.match(/\b(class|interface|record|enum)\s+(\w+)/);
    if (kind && end === "{") {
      const cls = { n: kind[2], k: kind[1][0], l: line(a + kind.index), f: [], x: TYPES(src.slice(kind.index + kind[0].length)).filter((t) => t !== kind[2]) };
      cls.pre = address(note("RequestMapping|Path")); if (/@FeignClient\b/.test(src)) { cls.feign = 1; const s = note("FeignClient"); if (s?.length) { const p = within(s[0], s[1]).find((q) => /path\s*=\s*$/.test(code.slice(s[0], q.a))); within(s[0], s[1]).forEach((q) => annotated.add(q.a)); if (p) cls.pre = [p.v]; } }
      if (kind[1] === "record") { const p = src.indexOf("(", kind.index), z = src.lastIndexOf(")"); if (p > 0) for (const f of split(src.slice(p + 1, z))) { const m = clean(f).match(/^([\w.<>,\s?[\]]+?)\s+(\w+)$/); if (m) cls.f.push([m[2], m[1].replace(/\s+/g, "")]); } }
      e.t.push(cls); stack.push({ depth, cls }); return;
    }
    if (!member) return;
    const verb = src.match(VERB), plain = clean(src), call = plain.match(/([\w.<>,\s?[\]]*?)\b(\w+)\s*\(/);
    if (verb && call) {
      const spring = !!verb[1], p = plain.indexOf("(", call.index);
      const span = spring ? note(`${verb[1]}Mapping`) : note("Path"), m = spring ? (verb[1] === "Request" ? (src.match(/RequestMethod\s*\.\s*(\w+)/)?.[1] ?? "") : verb[1].toUpperCase()) : verb[2];
      const docs = [...src.matchAll(/\bimplementation\s*=\s*(\w+)\s*\.\s*class/g)].map((x) => x[1]);
      for (const pre of top.cls.pre) for (const own of address(span)) e.e.push({ m, u: `/${pre}/${own}`.replace(/\/{2,}/g, "/").replace(/(.)\/$/, "$1"), l: line(a + verb.index), fn: call[2], i: TYPES(plain.slice(p)), o: [...new Set([...TYPES(plain.slice(0, p)), ...docs])], c: top.cls.n, ...(top.cls.feign ? { feign: 1 } : {}) });
    } else if (!call || /=/.test(plain.slice(0, call.index + call[0].length))) {
      const f = plain.match(/^(?:(?:public|protected|private|static|final|volatile|transient)\s+)*([\w.]+(?:\s*<[^=;]*>)?(?:\s*\[\])?)\s+(\w+)\s*(?:=|$)/);
      if (!f || /^(return|package|import|throw|public|protected|private|static|final)$/.test(f[1])) return; // "public Name {" in a record is its constructor
      if (/\bstatic\b/.test(plain)) { const s = /\bString\b/.test(f[1]) && within(a, b)[0]; if (s) e.k[`${top.cls.n}.${f[2]}`] = s.v; } else top.cls.f.push([f[2], f[1].replace(/\s+/g, "")]);
    }
  }
  for (const s of strings) if (!annotated.has(s.a) && s.v.startsWith("/") && s.v.length > 2 && s.v.length < 200 && !NOT_URL.test(s.v)) e.u.push([s.v, line(s.a), ""]);
  e.ids = [...new Set([...code.matchAll(/(?<![\w.@])[A-Z][A-Za-z0-9]{2,}/g)].map((m) => m[0]))].slice(0, 500).join(" ");
  for (const t of e.t) { if (t.k === "c" && !t.f.length) delete t.f; delete t.pre; if (!t.x.length) delete t.x; }
  if (!Object.keys(e.k).length) delete e.k; if (!e.u.length) delete e.u;
  return e;
}
// Annotations out, with their parentheses.
export function clean(s) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "@" && /[A-Za-z]/.test(s[i + 1] ?? "")) {
      let j = i + 1; while (/[\w.]/.test(s[j] ?? "")) j++;
      let k = j; while (/\s/.test(s[k] ?? "")) k++;
      if (s[k] === "(") { let d = 0; for (; k < s.length; k++) { if (s[k] === "(") d++; else if (s[k] === ")" && --d === 0) { k++; break; } } j = k; }
      out += " "; i = j - 1; continue;
    }
    out += s[i];
  }
  return out.replace(/\s+/g, " ").trim();
}
function split(s) { const out = []; let d = 0, cur = ""; for (const c of s) { if ("(<{[".includes(c)) d++; else if (")>}]".includes(c)) d--; if (c === "," && !d) { out.push(cur); cur = ""; } else cur += c; } if (cur.trim()) out.push(cur); return out; }

// ---------- OpenAPI files, by indentation: operations and what each schema refers to
export function parseOpenApi(text) {
  const e = { e: [], s: {} }; let part = "", url = null, op = null, schema = null;
  text.split("\n").forEach((raw, i) => {
    const m = raw.match(/^(\s*)(['"]?)([^\s'"][^'"]*?)\2\s*:(?:\s+(.*))?$/), ind = raw.search(/\S/); if (ind < 0) return;
    if (ind === 0 && m) { part = m[3]; return; }
    const ref = [...raw.matchAll(/#\/components\/schemas\/(\w+)|#\/definitions\/(\w+)/g)].map((x) => x[1] ?? x[2]);
    if (part === "paths") {
      if (m && m[3].startsWith("/")) { url = { u: m[3], ind }; op = null; }
      else if (url && m && ind > url.ind && /^(get|post|put|patch|delete)$/.test(m[3])) { op = { m: m[3].toUpperCase(), u: url.u, l: i + 1, i: [], o: [], fn: "", ind }; e.e.push(op); }
      else if (op) { if (m?.[3] === "operationId") op.fn = m[4]?.trim().replace(/['"]/g, "") ?? ""; if (m?.[3] === "requestBody") op.side = ["i", ind]; else if (m?.[3] === "responses") op.side = ["o", ind]; for (const r of ref) op[op.side?.[0] ?? "o"].push(r); }
    } else if (part === "components" || part === "definitions") {
      const lvl = part === "components" ? 4 : 2;
      if (m && ind === lvl) { schema = m[3]; e.s[schema] = []; } else if (schema && ref.length) e.s[schema].push(...ref);
    }
  });
  for (const x of e.e) { delete x.ind; delete x.side; }
  return e;
}

const entryOf = (f, text) => (f.endsWith(".java") ? parseJava(text) : /\.ya?ml$/.test(f) ? parseOpenApi(text) : parseTs(text));
// Some files of the index as they are in another version (a pull request): what is saved on disk stays the one of the folder.
// texts: Map path → text, or null when the file is not there any more
export function withTexts(ix, texts) {
  const files = { ...ix.files }; for (const [f, text] of texts) { if (text === null) { delete files[f]; continue; } if (!(WANTED.test(f) || OPENAPI.test(f)) || NOISE.test(f) || text.length > MAX_BYTES) continue; try { files[f] = ["pr", entryOf(f, text)]; } catch { files[f] = ["pr", { bad: 1 }]; } }
  return { ...ix, files };
}

// ---------- the index of a repo, brought up to date
export const indexFile = (root, dir) => path.join(plansDir(root), "cache", `index-${hash(path.resolve(dir))}.json`);
// deadline: ms epoch; when it passes, what was read is saved and the next call goes on from there.
export async function updateIndex(root, dir, { deadline = Infinity, onProgress = () => {} } = {}) {
  const ls = await git(dir, ["ls-files", "-z", "-c", "-o", "--exclude-standard"]);
  if (ls.code !== 0) throw new Error(`git ls-files: ${ls.err || "non è un repo git"}`);
  const all = [...new Set(ls.out.split("\0"))].filter(Boolean), list = all.filter((f) => (WANTED.test(f) || OPENAPI.test(f)) && !NOISE.test(f));
  let old = {}; try { const j = JSON.parse(fs.readFileSync(indexFile(root, dir), "utf8")); if (j.v === VERSION) old = j.files; } catch { /* first time */ }
  const files = {}, todo = [], big = []; let kept = 0, next = 0, missing = 0;
  const pool = (n, job) => Promise.all(Array.from({ length: n }, async () => { while (next < job.length) await job.run(job.list[next++]); }));
  await pool(32, { length: list.length, list, run: async (f) => {
    try {
      const s = await fs.promises.stat(path.join(dir, f)); if (!s.isFile()) return;
      const stamp = `${Math.round(s.mtimeMs)}.${s.size}`;
      if (old[f]?.[0] === stamp) { files[f] = old[f]; kept++; } else if (s.size > MAX_BYTES) big.push(f); else todo.push([f, stamp]);
    } catch { /* deleted but still in the index of git */ }
  } });
  next = 0; let done = 0, last = Date.now(), pause = Date.now(), saved = Date.now();
  await pool(8, { length: todo.length, list: todo, run: async ([f, stamp]) => {
    if (Date.now() > deadline) { missing++; return; }
    let e; try { e = entryOf(f, await fs.promises.readFile(path.join(dir, f), "utf8")); } catch { e = { bad: 1 }; }
    files[f] = [stamp, e]; done++;
    const now = Date.now();
    if (now - last > 250) { last = now; onProgress({ done: kept + done, total: list.length }); }
    if (now - saved > 15_000) { saved = now; save(); }
    if (now - pause > 12) { await new Promise((r) => setImmediate(r)); pause = Date.now(); } // never hold the process for long
  } });
  function save() { fs.mkdirSync(path.dirname(indexFile(root, dir)), { recursive: true }); const f = indexFile(root, dir), tmp = `${f}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ v: VERSION, dir, files })); fs.renameSync(tmp, f); }
  if (todo.length || Object.keys(old).length !== Object.keys(files).length) save();
  onProgress({ done: kept + done, total: list.length });
  return { files, configs: all.filter((f) => /(^|\/)(tsconfig[^/]*|jsconfig|package)\.json$/.test(f) && !NOISE.test(f)), total: list.length, read: done, kept, missing, big, bad: Object.values(files).filter((x) => x[1].bad).length };
}
