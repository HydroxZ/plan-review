// The commits of a repo, once: one pass over the differences gives the files, what kind of change it was and the names it
// introduced (fields, columns, labels). What was read stays in .plans/cache/commits-<repo>.json, and the next time git is
// asked only for what is new since then. It runs aside (aside.mjs): the first time, on a big repo, it takes a while.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { git } from "./git.mjs";
import { plansDir } from "./store.mjs";
import { clip, hash, writeCache } from "./util.mjs";

const VERSION = 1, MAX = 3000, MAX_FILES = 40, NOISY = 80, MAX_LINES = 1500;
// Code signals: added or removed lines that match.
const SIGNALS = Object.entries({
  campo: /addColumn|ADD COLUMN|add_column/,
  obbligatorieta: /@NotNull|@NotBlank|addNotNullConstraint|nullable: false|\.required\(|nonempty\(/,
  modale: /<(Modal|Dialog|ConfirmDialog|ConfirmModal)\b/,
  alert: /<(Alert|Banner|Callout|MessageBar)\b|toast\(|useToast/,
  stato: /z\.(enum|nativeEnum)\(|CHECK \(.* IN \(/,
  permesso: /@PreAuthorize|@Secured|@RolesAllowed|hasAnyRole|hasRole\(/,
});
const SKIP = ["**/package-lock.json", "**/yarn.lock", "**/pnpm-lock.yaml", "**/*.min.js", "**/*.min.css", "**/*.map", "**/*.svg", "**/*.snap", "**/dist/**", "**/target/**", "**/node_modules/**"].map((g) => `:(exclude,glob)${g}`);
const CODE = /\.(java|kt|[jt]sx?|sql|xml|ya?ml|json|properties)$/i;
// Names a line declares: Java fields, types and methods, columns and tables, constants, properties of a type or of a schema.
const NAME = [
  /^\s*(?:(?:private|protected|public|static|final)\s+)+[\w<>[\],.? ]+?\s+(\w+)\s*(?:[=;(]|$)/, /\b(?:class|interface|record|enum|type)\s+(\w+)/, /\b(?:column|columnName|newColumnName|name|tableName|newTableName)\s*[=:]\s*["']?([a-z]\w*_\w+|[A-Z]\w*_\w+|[a-z]{3,}[A-Z]\w*)["']?/,
  /\bADD\s+(?:COLUMN\s+)?(?!CONSTRAINT)"?(\w+)"?\s+\w/i, /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([\w.]+)/i, /^\s*(?:export\s+)?(?:const|let|function|async function)\s+(\w+)/, /^\s*(?:readonly\s+)?['"]?(\w+)['"]?\??\s*:\s*(?:z\.|yup\.|string|number|boolean|Date|[A-Z]\w+)/, /^\s*([A-Z][A-Z0-9_]{2,})\s*[(,;]?\s*$/,
];
// Words people read: labels of the translations, messages, titles.
const TEXT = [/^\s*"[^"]+"\s*:\s*"([^"]{3,120})"/, /^[\w.-]+\s*=\s*([^=<>{}]{3,120})$/, /\b(?:label|title|message|placeholder|description|header|tooltip)\s*[=:]\s*\{?\s*["'`]([^"'`{}<>]{3,120})["'`]/, /new\s+\w*Exception\(\s*"([^"]{5,160})"/];

const cacheFile = (root, dir) => path.join(plansDir(root), "cache", `commits-${hash(path.resolve(dir))}.json`);
const load = (root, dir) => { try { const j = JSON.parse(fs.readFileSync(cacheFile(root, dir), "utf8")); return j.v === VERSION ? j : null; } catch { return null; } };
const save = (root, dir, data) => writeCache(cacheFile(root, dir), data);

// The branch the user is on, and the common one: somebody may be on a branch of weeks ago.
async function heads(dir) {
  const r = await git(dir, ["for-each-ref", "--format=%(refname)", "refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master", "refs/remotes/origin/develop"]), out = new Set();
  for (const ref of ["HEAD", ...r.out.split("\n").filter(Boolean)]) { const x = await git(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]); if (x.code === 0) out.add(x.out); }
  return [...out];
}
// → { commits, read, from: "memory" | "new" | "all" }
export async function readCommits(root, dir, { months = 24, onProgress = () => {} } = {}) {
  const now = await heads(dir), old = load(root, dir), limit = new Date(); limit.setMonth(limit.getMonth() - months); const since = limit.toISOString().slice(0, 10);
  if (!now.length) return { commits: [], read: 0, from: "all" };
  let known = old?.months === months ? old : null; if (known) for (const h of known.heads) if ((await git(dir, ["cat-file", "-e", `${h}^{commit}`])).code !== 0) { known = null; break; } // the history was rewritten
  const fresh = (l) => l.filter((c) => c.date >= since);
  if (known && now.every((h) => known.heads.includes(h))) return { commits: fresh(known.commits), read: 0, from: "memory" };
  const added = await pass(dir, [...now, ...(known ? ["--not", ...known.heads] : [])], since, onProgress), have = new Set(added.map((c) => c.sha));
  const commits = [...added, ...fresh((known?.commits ?? []).filter((c) => !have.has(c.sha)))].slice(0, MAX * 2);
  save(root, dir, { v: VERSION, months, heads: [...new Set([...now, ...(known ? known.heads.filter((h) => !now.includes(h)).slice(0, 6) : [])])], at: new Date().toISOString(), commits });
  return { commits, read: added.length, from: known ? "new" : "all" };
}

// One "git log" with the differences, read line by line as it comes.
function pass(dir, revs, since, onProgress) {
  return new Promise((resolve, reject) => {
    const args = ["-c", "core.quotepath=off", "-c", "diff.renames=true", "log", `--since=${since}`, "-n", String(MAX), "--no-merges", "-p", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", "--no-notes", "--format=%x01%H%x09%P%x09%ad%x09%s", "--date=short", ...revs, "--", ".", ...SKIP];
    const child = spawn("git", args, { cwd: dir, windowsHide: true }), out = []; let cur = null, buf = "", err = "", last = Date.now();
    child.stdout.setEncoding("latin1"); // bytes one by one: decoded only where it is needed, so a cut character costs nothing
    const utf = (s) => Buffer.from(s, "latin1").toString("utf8");
    const end = () => {
      if (!cur) return; const c = cur; cur = null;
      // The first commit, imports and mass reformatting tell nothing about how a change is made.
      if (!c.parents || /^(init|initial|import|first commit|reformat|merge)\b/i.test(c.subject)) return;
      const noisy = c.files.length > NOISY; out.push({ sha: c.sha, date: c.date, subject: clip(c.subject, 160), files: noisy ? [] : c.files.slice(0, MAX_FILES), fileCount: c.files.length, ...(noisy && { noisy }), signals: [...c.signals], names: noisy ? [] : [...c.names].slice(0, 40), texts: noisy ? [] : [...c.texts].slice(0, 12) });
    };
    const line = (l) => {
      const k = l.charCodeAt(0);
      if (k === 1) { end(); const [sha, parents, date, subject = ""] = utf(l.slice(1)).split("\t"); cur = { sha, parents, date, subject, files: [], signals: new Set(), names: new Set(), texts: new Set(), n: 0, code: false }; if (Date.now() - last > 400) { last = Date.now(); onProgress({ done: out.length }); } return; }
      if (!cur || !l) return;
      if (l.startsWith("diff --git ")) { cur.code = false; cur.head = true; return; }
      if (cur.head) { // up to the first @@
        if (l.startsWith("+++ ") || l.startsWith("--- ") || l.startsWith("rename to ") || l.startsWith("Binary files ")) {
          const p = l.startsWith("rename to ") ? l.slice(10) : l.startsWith("Binary") ? l.match(/ and b\/(.+) differ$/)?.[1] : l.slice(4).replace(/\t$/, "") === "/dev/null" ? null : l.slice(6).replace(/\t$/, "");
          if (p) { const f = utf(p); if (cur.files.at(-1) !== f && !cur.files.includes(f)) cur.files.push(f); cur.code = CODE.test(f); }
        } else if (l.startsWith("@@")) cur.head = false;
        return;
      }
      if ((k !== 43 && k !== 45) || !cur.code || ++cur.n > MAX_LINES || l.length > 600) return; // + and -
      for (const [name, rx] of SIGNALS) if (!cur.signals.has(name) && rx.test(l)) cur.signals.add(name);
      const t = l.slice(1);
      if (cur.names.size < 60) for (const rx of NAME) { const m = t.match(rx); if (m && m[1].length > 2) { cur.names.add(m[1]); break; } }
      if (cur.texts.size < 20) for (const rx of TEXT) { const m = t.match(rx); if (m && /[a-zà-ù]{3}/i.test(m[1])) { cur.texts.add(clip(utf(m[1]), 100)); break; } }
    };
    child.stdout.on("data", (d) => { buf += d; let i, from = 0; while ((i = buf.indexOf("\n", from)) >= 0) { line(buf.charCodeAt(i - 1) === 13 ? buf.slice(from, i - 1) : buf.slice(from, i)); from = i + 1; } buf = buf.slice(from); if (buf.length > 5_000_000) buf = ""; });
    child.stderr.on("data", (d) => { err = (err + d).slice(-500); });
    child.on("error", reject); child.on("close", (code) => { if (buf) line(buf); end(); code === 0 ? resolve(out) : reject(new Error(`git log: ${err.trim() || code}`)); });
  });
}
