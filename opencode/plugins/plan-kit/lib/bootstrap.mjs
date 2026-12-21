// Bootstrap: learn the team's repos once. Deterministic first (conventions, docs, git, examples),
// then an agent distils a short team.json that every later agent gets a slice of.
import fs from "node:fs";
import path from "node:path";
import { git } from "./git.mjs";
import { walk, read } from "./stack.mjs";
import { readJson, writeJson, clip, matchesAny } from "./util.mjs";

const countBy = (arr) => arr.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map());
const topN = (m, n) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
const uniq = (a) => [...new Set(a)];
const size = (dir, f) => { try { return fs.statSync(path.join(dir, f)).size; } catch { return 0; } };

// ---------------- conventions (no AI)
export function scanConventions(dir, scan, files = walk(dir)) {
  const out = { docs: [], keyFiles: [] };
  const docs = files.filter((f) => /^(README|CONTRIBUTING|ARCHITECTURE|AGENTS|CLAUDE)\.md$/i.test(f) || /^\.github\/copilot-instructions\.md$/.test(f) || /^\.cursorrules$/.test(f)
    || /(^|\/)(docs?|adr|decisions)\/.*\.md$/i.test(f) || /^azure-pipelines.*\.ya?ml$/i.test(f) || /(^|\/)checkstyle.*\.xml$/i.test(f)
    || /^sonar-project\.properties$/.test(f) || /^\.?eslint(rc)?(\.config)?\.(c?js|mjs|json|ya?ml)$/.test(f) || /^\.editorconfig$/.test(f));
  out.docs = docs.slice(0, 60).map((f) => ({ path: f, kb: Math.ceil(size(dir, f) / 1024) }));
  const agentDocs = docs.filter((f) => /AGENTS\.md|CLAUDE\.md|copilot-instructions|\.cursorrules/i.test(f));
  const adrs = docs.filter((f) => /(adr|decisions)\//i.test(f)).sort();

  if (scan.be) {
    const java = files.filter((f) => f.includes("src/main/java/") && f.endsWith(".java"));
    const texts = new Map(java.slice(0, 2000).map((f) => [f, read(dir, f, 12000)]));
    const all = [...texts.values()].join("\n");
    const app = [...texts.entries()].find(([, t]) => t.includes("@SpringBootApplication"));
    const basePackage = app?.[1].match(/^package\s+([\w.]+);/m)?.[1] ?? null;
    const baseDir = basePackage ? `src/main/java/${basePackage.replace(/\./g, "/")}/` : null;
    const subs = baseDir ? topN(countBy(java.filter((f) => f.startsWith(baseDir)).map((f) => f.slice(baseDir.length).split("/")[0]).filter((x) => !x.endsWith(".java"))), 20).map(([k]) => k) : [];
    const LAYERS = ["controller", "controllers", "web", "rest", "api", "service", "services", "repository", "repositories", "dto", "dtos", "mapper", "mappers", "entity", "entities", "model", "domain", "config", "security"];
    const layerHits = subs.filter((x) => LAYERS.includes(x.toLowerCase())).length;
    const entities = [...texts.entries()].filter(([, t]) => /@Entity\b/.test(t)).map(([f]) => path.basename(f, ".java")).slice(0, 60);
    // Endpoints: class-level prefix + method mapping.
    const endpoints = [];
    for (const [f, t] of texts) {
      if (!/@(Rest)?Controller\b/.test(t)) continue;
      const cls = t.slice(0, t.search(/\bclass\b/));
      const prefix = cls.match(/@RequestMapping\(\s*(?:value\s*=\s*|path\s*=\s*)?"([^"]*)"/)?.[1] ?? "";
      for (const m of t.slice(cls.length).matchAll(/@(Get|Post|Put|Patch|Delete)Mapping(?:\(\s*(?:value\s*=\s*|path\s*=\s*)?"([^"]*)")?/g)) endpoints.push(`${m[1].toUpperCase()} ${prefix}${m[2] ?? ""}`);
    }
    // hasRole('A'), hasAnyRole('A','B'), hasAuthority(...), @Secured({"A","B"}), @RolesAllowed(...): every quoted name.
    const roleArgs = [...all.matchAll(/(?:has(?:Any)?(?:Role|Authority)|@Secured|@RolesAllowed)\(([^)]*)\)/g)].flatMap((m) => [...m[1].matchAll(/['"]([\w:.-]+)['"]/g)].map((x) => x[1]));
    const roles = topN(countBy(roleArgs), 30).map(([k]) => k);
    const advice = [...texts.entries()].filter(([, t]) => /@(Rest)?ControllerAdvice\b/.test(t)).map(([f]) => f);
    const errorTypes = uniq([...all.matchAll(/\b(ProblemDetail|\w*Error(?:Response|Dto|DTO)|\w*ApiError)\b/g)].map((m) => m[1])).slice(0, 6);
    const messages = uniq([...all.matchAll(/message\s*=\s*"([^"]{3,80})"/g)].map((m) => m[1])).slice(0, 6);
    const pom = read(dir, "pom.xml");
    const deps = (re) => re.test(pom);
    const tests = files.filter((f) => f.includes("src/test/java/") && f.endsWith(".java"));
    const cl = scan.be.liquibase;
    const recent = cl ? files.filter((f) => f.startsWith(cl.dir + "/") && f !== cl.master).sort().slice(-12) : [];
    const authors = topN(countBy(recent.flatMap((f) => [...read(dir, f, 20000).matchAll(/author[:=]\s*"?([\w.@-]+)"?/g)].map((m) => m[1]))), 3).map(([k]) => k);
    const names = recent.map((f) => path.basename(f));
    const namePattern = names.every((n) => /^\d{8}/.test(n)) ? "YYYYMMDD-descrizione" : names.every((n) => /^\d{3,}/.test(n)) ? "numero progressivo" : names.every((n) => /^V\d+/i.test(n)) ? "V<n>__descrizione" : null;
    out.be = {
      basePackage, layout: subs.length ? (layerHits >= 3 ? "per layer" : "per feature") : null, packages: subs,
      entities, endpoints: endpoints.slice(0, 40), endpointCount: endpoints.length, roles,
      errorHandling: { advice, types: errorTypes }, validationMessages: messages,
      tests: {
        count: tests.length, suffixes: topN(countBy(tests.map((f) => path.basename(f, ".java").match(/(Test|Tests|IT|Spec)$/)?.[1] ?? "altro")), 4).map(([k, v]) => `${k}:${v}`),
        libs: ["junit-jupiter", "mockito", "testcontainers", "archunit", "rest-assured", "wiremock", "assertj"].filter((d) => pom.includes(d)),
      },
      openapi: deps(/springdoc|swagger|openapi-generator/) || files.some((f) => /openapi.*\.ya?ml$|swagger.*\.ya?ml$/i.test(f)),
      messaging: ["kafka", "rabbit", "azure-servicebus", "spring-jms", "activemq"].filter((d) => pom.includes(d)),
      liquibase: cl ? { namePattern, authors, recentNames: names.slice(-4) } : null,
    };
    // Representative files: the median controller, a DTO, a test, the error handler.
    const pickMedian = (list) => { const s = list.map((f) => [f, size(dir, f)]).sort((a, b) => a[1] - b[1]); return s[Math.floor(s.length / 2)]?.[0]; };
    out.keyFiles.push(...[
      advice[0],
      pickMedian([...texts.entries()].filter(([, t]) => /@RestController\b/.test(t)).map(([f]) => f)),
      pickMedian(java.filter((f) => new RegExp(`${scan.be.dtoSuffix}\\.java$`).test(f))),
      pickMedian(tests.filter((f) => /Test\.java$/.test(f))),
      cl ? recent.at(-1) : null,
    ].filter(Boolean));
  }

  if (scan.fe) {
    const src = files.filter((f) => /^src\/.*\.(tsx?|jsx?)$/.test(f));
    const texts = new Map(src.slice(0, 3000).map((f) => [f, read(dir, f, 10000)]));
    const all = [...texts.values()].join("\n");
    const pkg = readJson(path.join(dir, "package.json"), {});
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const root = scan.fe.featureRoot;
    const features = root ? uniq(src.filter((f) => f.startsWith(root + "/")).map((f) => f.slice(root.length + 1).split("/")[0]).filter((x) => !/\.\w+$/.test(x))).slice(0, 40) : [];
    const routes = uniq([...all.matchAll(/\bpath:\s*['"`]([^'"`]+)['"`]|<Route[^>]*\spath=["']([^"']+)["']/g)].map((m) => m[1] ?? m[2])).slice(0, 40);
    // Design-system package: the non-relative package most imported for Capitalized components.
    const comp = [];
    for (const m of all.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g)) {
      if (/^(react|react-dom|react-router|@tanstack|react-hook-form|zod|yup|formik|react-i18next|i18next|axios)/.test(m[2]) || m[2].startsWith(".")) continue;
      for (const n of m[1].split(",").map((x) => x.trim().split(/\s+as\s+/)[0])) if (/^[A-Z]/.test(n)) comp.push(`${m[2]}|${n}`);
    }
    const pkgCount = topN(countBy(comp.map((x) => x.split("|")[0])), 3);
    const ds = pkgCount[0]?.[0] ?? null;
    const dsComponents = ds ? topN(countBy(comp.filter((x) => x.startsWith(ds + "|")).map((x) => x.split("|")[1])), 30).map(([k, v]) => `${k}(${v})`) : [];
    const guards = topN(countBy([...all.matchAll(/\b(RequirePermission|PermissionGuard|ProtectedRoute|RequireRole|Can|hasPermission|usePermissions?|useAuth|useRoles?)\b/g)].map((m) => m[1])), 5).map(([k, v]) => `${k}(${v})`);
    const locale = scan.fe.i18n?.files?.[0];
    let i18n = null;
    if (locale) {
      const j = readJson(path.join(dir, locale), null);
      const keys = [];
      const rec = (o, p) => { for (const [k, v] of Object.entries(o ?? {})) { if (keys.length >= 10) return; if (v && typeof v === "object") rec(v, `${p}${k}.`); else keys.push(p + k); } };
      if (j) rec(j, "");
      i18n = { style: j && Object.values(j).some((v) => v && typeof v === "object") ? "annidate" : "piatte", sample: keys };
    }
    const formFiles = [...texts.entries()].filter(([, t]) => /useForm\(|<Formik|useFormik\(/.test(t)).map(([f]) => f);
    const apiFiles = src.filter((f) => /(api|client|http|services?)\b.*\.(ts|tsx)$/i.test(path.basename(f)) || /\/api\//.test(f)).slice(0, 10);
    out.fe = {
      features, routes, designSystem: ds, dsComponents, guards, i18n,
      api: ["axios", "@tanstack/react-query", "swr", "openapi-typescript", "orval", "@rtk-query/codegen-openapi", "ky"].filter((d) => deps[d]),
      state: ["@reduxjs/toolkit", "redux", "zustand", "jotai", "recoil", "mobx"].filter((d) => deps[d]),
      tests: { count: src.filter((f) => /\.(test|spec)\.tsx?$/.test(f)).length, libs: ["@testing-library/react", "msw", "vitest", "jest", "@playwright/test", "cypress"].filter((d) => deps[d]) },
      forms: formFiles.length,
    };
    const pickMedian = (list) => { const s = list.map((f) => [f, size(dir, f)]).sort((a, b) => a[1] - b[1]); return s[Math.floor(s.length / 2)]?.[0]; };
    out.keyFiles.push(...[
      pickMedian(formFiles),
      pickMedian(apiFiles),
      pickMedian(src.filter((f) => /\.stories\.tsx?$/.test(f))),
      pickMedian(src.filter((f) => /\.test\.tsx?$/.test(f))),
    ].filter(Boolean));
  }
  // Docs written for agents first, then the ADR index or a few ADRs, then the README.
  out.keyFiles.unshift(...agentDocs, ...(adrs.find((f) => /readme|index/i.test(f)) ? [adrs.find((f) => /readme|index/i.test(f))] : adrs.slice(0, 4)), ...docs.filter((f) => /^README\.md$/i.test(f)));
  out.keyFiles = uniq(out.keyFiles).slice(0, 12).map((f) => ({ path: f, kb: Math.ceil(size(dir, f) / 1024) }));
  return out;
}

// ---------------- git: commit and branch conventions, Azure DevOps from the remote
const TICKETS = [
  ["AB#", /AB#(\d+)/],
  ["#n", /(?:^|\s|\()#(\d{2,7})\b/],
  ["JIRA", /\b([A-Z][A-Z0-9]{1,9}-\d+)\b/],
];
export async function scanGit(dir) {
  const subjects = (await git(dir, ["log", "-n", "300", "--no-merges", "--format=%s"])).out.split("\n").filter(Boolean);
  const ticketKind = TICKETS.map(([k, re]) => [k, subjects.filter((s) => re.test(s)).length]).sort((a, b) => b[1] - a[1])[0];
  const conventional = subjects.filter((s) => /^(feat|fix|chore|refactor|docs|test|perf|build|ci|style)(\(.+\))?!?:/.test(s)).length;
  const branches = (await git(dir, ["branch", "-a", "--format=%(refname:short)"])).out.split("\n").map((b) => b.replace(/^origin\//, "")).filter((b) => b && !/^(HEAD|main|master|develop)$/.test(b));
  const prefixes = topN(countBy(branches.map((b) => b.split("/")[0]).filter((p, i) => branches[i].includes("/"))), 4).map(([k, v]) => `${k}/(${v})`);
  const remote = (await git(dir, ["remote", "get-url", "origin"])).out;
  const azure = azureFromRemote(remote);
  return {
    commits: subjects.length,
    ticket: ticketKind && ticketKind[1] > subjects.length * 0.2 ? ticketKind[0] : null,
    conventionalCommits: subjects.length ? Math.round((conventional / subjects.length) * 100) : 0,
    commitSamples: subjects.slice(0, 4),
    branchPrefixes: prefixes,
    branchPattern: prefixes[0] ? `${prefixes[0].split("/")[0]}/{id}` : null,
    azure,
  };
}

// Azure DevOps Services (dev.azure.com, https or ssh), old *.visualstudio.com, Azure DevOps Server (…/_git/repo).
export function azureFromRemote(remote) {
  const d = (x) => decodeURIComponent(x);
  let m = remote.match(/dev\.azure\.com[/:](?:v3\/)?([^/]+)\/([^/]+)\/(?:_git\/)?([^/\s]+?)(?:\.git)?$/);
  if (m) return { org: d(m[1]), project: d(m[2]), repo: d(m[3]), url: `https://dev.azure.com/${d(m[1])}` };
  m = remote.match(/([^/.@]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/\s]+?)(?:\.git)?$/);
  if (m) return { org: d(m[1]), project: d(m[2]), repo: d(m[3]), url: `https://${d(m[1])}.visualstudio.com` };
  m = remote.match(/^(https?):\/\/(?:[^@/]+@)?([^/]+\/.+?)\/([^/]+)\/_git\/([^/\s]+?)(?:\.git)?$/);
  if (m) return { org: null, project: d(m[3]), repo: d(m[4]), url: `${m[1]}://${m[2]}` };
  return null;
}

export function ticketOf(subject, kind) {
  const re = (TICKETS.find(([k]) => k === kind) ?? [])[1];
  return re ? subject.match(re)?.[1] ?? null : null;
}

// ---------------- examples: candidates per template, scored by shape, paired across repos by ticket
const SHAPES = {
  campo: (files, p) => (files.some((f) => p.changelog && f.startsWith(p.changelog)) ? 2 : 0) + (files.some((f) => /(Dto|DTO|Request|Response)\.java$/.test(f)) ? 2 : 0)
    + (files.some((f) => /\.java$/.test(f) && /Entity|\/entity\/|\/model\//.test(f)) ? 1 : 0) + (files.some((f) => /locales?|i18n|translations?/.test(f)) ? 1 : 0) + (files.some((f) => /\.tsx$/.test(f)) ? 1 : 0),
  obbligatorieta: null, alert: null, modale: null,
};
const PICKAXE = {
  obbligatorieta: "@NotNull|@NotBlank|addNotNullConstraint|\\.required\\(|nonempty\\(|\\.min\\(1",
  alert: "<(Alert|Banner|Callout|MessageBar)\\b|toast\\(",
  modale: "<(Modal|Dialog|ConfirmDialog)\\b",
};

async function commitsWithFiles(dir, args) {
  const r = await git(dir, ["log", "-n", "300", "--no-merges", "--name-only", "--format=@@%h%x09%p%x09%ad%x09%s", "--date=short", ...args]);
  const out = [];
  for (const block of r.out.split("@@").filter(Boolean)) {
    const [head, ...files] = block.split("\n").filter(Boolean);
    const [sha, parents, date, subject] = head.split("\t");
    // The first commit of a repo, imports and mass reformatting are never good examples.
    if (!parents || /^(init|initial|import|first commit|reformat|merge)\b/i.test(subject)) continue;
    out.push({ sha, date, subject, files });
  }
  return out;
}

export async function exampleSuggestions(repos, { ticketKind } = {}) {
  // repos: { name: { dir, profile } }
  const result = {};
  for (const tpl of ["campo", "obbligatorieta", "alert", "modale"]) {
    const perRepo = {};
    for (const [name, { dir, profile }] of Object.entries(repos)) {
      // The pickaxe reads diffs: bound it to recent history so big repos stay quick.
      const list = await commitsWithFiles(dir, PICKAXE[tpl] ? ["--since=2.years.ago", "-G", PICKAXE[tpl]] : []);
      perRepo[name] = list.map((c) => {
        const n = c.files.length;
        let score = SHAPES[tpl] ? SHAPES[tpl](c.files, { changelog: profile?.be?.liquibase?.dir }) : 3;
        if (n > 25) score -= 3; else if (n <= 8) score += 1;
        return { ...c, score, ticket: ticketOf(c.subject, ticketKind) };
      }).filter((c) => c.score >= 3).sort((a, b) => b.score - a.score).slice(0, 15);
    }
    // Pair commits of different repos that share a ticket: a BE+FE example of the same change.
    const byTicket = new Map();
    for (const [repo, list] of Object.entries(perRepo)) for (const c of list) if (c.ticket) {
      const e = byTicket.get(c.ticket) ?? { ticket: c.ticket, commits: {}, subjects: [], score: 0, files: {} };
      if (!e.commits[repo]) { e.commits[repo] = c.sha; e.subjects.push(clip(c.subject, 60)); e.score += c.score; e.files[repo] = c.files.length; }
      byTicket.set(c.ticket, e);
    }
    const paired = [...byTicket.values()].filter((e) => Object.keys(e.commits).length > 1).map((e) => ({ ...e, score: e.score + 3 }));
    const inPair = new Set(paired.flatMap((e) => Object.values(e.commits)));
    const single = Object.entries(perRepo).flatMap(([repo, list]) => list.filter((c) => !inPair.has(c.sha)).slice(0, 3).map((c) => ({ ticket: c.ticket, commits: { [repo]: c.sha }, subjects: [clip(c.subject, 60)], score: c.score, files: { [repo]: c.files.length } })));
    result[tpl] = [...paired, ...single].sort((a, b) => b.score - a.score).slice(0, 5);
  }
  return result;
}

// Files an example touched that the template does not cover: candidates to add to its perimeter.
export async function exampleExtras(dir, sha, coveredGlobs) {
  const r = await git(dir, ["show", "--name-only", "--format=", sha]);
  const files = r.out.split("\n").filter(Boolean);
  return files.filter((f) => !matchesAny(f, coveredGlobs) && !/(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/.test(f));
}

// Stack globs a template typically uses for a role, with the entity part generalised.
export function roleGlobs(profile, role) {
  const g = (x) => (x ? String(x).replace(/\{\{[^}]+\}\}/g, "*") : null);
  if (role === "be") {
    const b = profile.be ?? profile;
    return [b.liquibase?.dir && `${b.liquibase.dir}/**`, ...Object.values(b.globs ?? {}).map(g)].filter(Boolean);
  }
  const f = profile.fe ?? profile;
  return [f.featureRoot && `${f.featureRoot}/**`, ...Object.values(f.globs ?? {}).map(g), ...(f.i18n?.files ?? []), f.e2eDir && `${f.e2eDir}/**`].filter(Boolean);
}

// ---------------- team knowledge
export const teamFile = (root) => path.join(root, ".plans", "team.json");
export const LIMITS = { common: 15, be: 25, fe: 25, glossary: 40, decisions: 40, line: 220 };

export function loadTeam(root) { return readJson(teamFile(root), null); }

export function validateTeam(team) {
  const errors = [];
  for (const k of ["common", "be", "fe"]) {
    const list = team[k] ?? [];
    if (!Array.isArray(list)) { errors.push(`${k}: deve essere una lista di righe`); continue; }
    if (list.length > LIMITS[k]) errors.push(`${k}: ${list.length} righe, massimo ${LIMITS[k]}: tieni solo ciò che cambia il codice che scriverebbe un agente`);
    list.forEach((l, i) => { if (String(l).length > LIMITS.line) errors.push(`${k}[${i}]: ${String(l).length} caratteri, massimo ${LIMITS.line}`); });
  }
  if (Object.keys(team.glossary ?? {}).length > LIMITS.glossary) errors.push(`glossary: massimo ${LIMITS.glossary} voci`);
  if ((team.decisions ?? []).length > LIMITS.decisions) errors.push(`decisions: massimo ${LIMITS.decisions}`);
  for (const d of team.decisions ?? []) if (!d.id || !d.title) errors.push("decisions: ogni voce vuole id e title");
  return errors;
}

export function saveTeam(root, team) {
  const errors = validateTeam(team);
  if (errors.length) { const e = new Error(errors.join("\n")); e.validation = errors; throw e; }
  writeJson(teamFile(root), { ...team, updatedAt: new Date().toISOString() });
}

// What one worker gets: common + its role, plus only the glossary terms its plan mentions.
export function teamSlice(team, role, planText = "", maxChars = 1800) {
  if (!team) return "";
  const roleLines = role === "fullstack" ? [...(team.be ?? []), ...(team.fe ?? [])] : team[role] ?? [];
  const lines = [...(team.common ?? []), ...roleLines];
  const text = planText.toLowerCase();
  const mentioned = (w) => w.length > 2 && text.includes(w.toLowerCase());
  const terms = Object.entries(team.glossary ?? {}).filter(([k, v]) => mentioned(k) || mentioned(String(v).split(/[ (,]/)[0]));
  let out = lines.map((l) => `- ${l}`).join("\n");
  if (terms.length) out += `\nGlossary: ${terms.map(([k, v]) => `${k} = ${v}`).join("; ")}`;
  return out.length > maxChars ? out.slice(0, maxChars - 1) + "…" : out;
}

// The slice for one unit of work: glossary terms picked from the plan title and those todos.
export function teamForUnit(team, role, plan, todoIds) {
  const text = [plan.title, ...plan.todos.filter((t) => todoIds.includes(t.id)).map((t) => `${t.text} ${t.instructions ?? ""}`)].join(" ");
  return teamSlice(team, role ?? "none", text);
}
