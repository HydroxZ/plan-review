// Stack profile: how each repo is built, tested and organised. Read by templates and agents instead
// of rediscovering it at every plan. scanRepo() fills most of it without AI.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readJson, writeJson, toPosix } from "./util.mjs";
import { git } from "./git.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const stackFile = (root) => path.join(root, ".plans", "stack.json");
export const exampleStack = () => readJson(path.join(HERE, "..", "templates", "stack.example.json"));

export function loadStack(root) {
  const own = readJson(stackFile(root), null);
  return own ? { ...own, calibrated: own.calibrated ?? true } : { ...exampleStack(), calibrated: false };
}

export function saveStack(root, stack) {
  writeJson(stackFile(root), { ...stack, calibrated: true, updatedAt: new Date().toISOString() });
}

// Deep merge for calibration updates: objects merge, everything else replaces.
export function mergeStack(base, patch) {
  const out = structuredClone(base ?? {});
  for (const [k, v] of Object.entries(patch ?? {})) {
    out[k] = v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object" ? mergeStack(out[k], v) : v;
  }
  return out;
}

export function roleRepos(stack, plan, role) {
  const names = Object.keys(plan?.repos ?? stack.repos ?? {});
  return names.filter((r) => stack.repos?.[r]?.role === role);
}

// ---------------- deterministic scan
const SKIP = new Set([".git", "node_modules", "target", "build", "dist", ".idea", ".vscode", "coverage", ".plans", "out", ".next"]);
export function walk(dir, { max = 6000, depth = 14 } = {}) {
  const out = [];
  const rec = (d, lvl) => {
    if (lvl > depth || out.length >= max) return;
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (SKIP.has(e.name)) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) rec(full, lvl + 1);
      else out.push(toPosix(path.relative(dir, full)));
    }
  };
  rec(dir, 0);
  return out;
}
export const read = (dir, f, max = 200_000) => { try { return fs.readFileSync(path.join(dir, f), "utf8").slice(0, max); } catch { return ""; } };
const count = (arr) => arr.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map());
const mapstructVersion = (pom) => pom.match(/<(?:org\.)?mapstruct\.version>([^<]+)</)?.[1] ?? null;
const top = (m) => [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];

export function scanRepo(dir) {
  const files = walk(dir);
  const has = (f) => files.includes(f);
  const found = { files: files.length };
  const isWin = process.platform === "win32";

  if (has("pom.xml") || has("build.gradle") || has("build.gradle.kts")) {
    const maven = has("pom.xml");
    const wrapper = maven ? (has("mvnw") || has("mvnw.cmd")) : (has("gradlew") || has("gradlew.bat"));
    const build = maven ? (wrapper ? (isWin ? "mvnw.cmd" : "./mvnw") : "mvn") : (wrapper ? (isWin ? "gradlew.bat" : "./gradlew") : "gradle");
    const pom = read(dir, "pom.xml");
    const multi = /<modules>/.test(pom);
    const java = files.filter((f) => f.endsWith(".java"));
    const mainJava = java.filter((f) => f.includes("src/main/java/"));
    const sample = mainJava.slice(0, 1500);
    const imports = sample.map((f) => read(dir, f, 6000));
    const validation = imports.some((t) => t.includes("jakarta.validation")) ? "jakarta.validation" : imports.some((t) => t.includes("javax.validation")) ? "javax.validation"
      : /spring-boot-starter-validation/.test(pom) ? (/<version>[3-9]\./.test(pom) ? "jakarta.validation" : "javax.validation") : null;
    const mapstruct = imports.some((t) => /org\.mapstruct\.Mapper/.test(t));
    const lombok = imports.some((t) => t.includes("import lombok."));
    const dtoSuffix = top(count(mainJava.map((f) => path.basename(f, ".java").match(/(Dto|DTO|Request|Response|Resource)$/)?.[1]).filter(Boolean))) ?? "Dto";
    const changelogMaster = files.find((f) => /db\.changelog-master\.(ya?ml|xml|json|sql)$/.test(f)) ?? files.find((f) => /changelog.*master.*\.(ya?ml|xml)$/i.test(f));
    const changelogDir = changelogMaster ? path.posix.dirname(changelogMaster) : files.find((f) => f.includes("db/changelog/"))?.replace(/\/[^/]+$/, "");
    const recent = changelogDir ? files.filter((f) => f.startsWith(changelogDir + "/") && f !== changelogMaster).sort().slice(-3) : [];
    const testRunner = maven ? `${build} -q${multi ? " -pl {modules} -am" : ""} test -Dtest={javaTests} -Dsurefire.failIfNoSpecifiedTests=false` : `${build} test`;
    const tag = (re) => pom.match(re)?.[1]?.trim();
    found.versions = {
      ...(tag(/<artifactId>spring-boot-starter-parent<\/artifactId>\s*<version>([^<]+)<\/version>/) && { "Spring Boot": tag(/<artifactId>spring-boot-starter-parent<\/artifactId>\s*<version>([^<]+)<\/version>/) }),
      ...(tag(/<java\.version>([^<]+)</) && { Java: tag(/<java\.version>([^<]+)</) }),
      ...(!tag(/<java\.version>([^<]+)</) && tag(/<maven\.compiler\.release>([^<]+)</) && { Java: tag(/<maven\.compiler\.release>([^<]+)</) }),
      ...(/liquibase/.test(pom) && { Liquibase: tag(/<liquibase[.-]?version>([^<]+)</i) ?? "da BOM" }),
      ...(mapstructVersion(pom) && { MapStruct: mapstructVersion(pom) }),
    };
    found.role = "be";
    found.be = {
      build, buildTool: maven ? "maven" : "gradle", multiModule: multi,
      compile: maven ? `${build} -q${multi ? " -pl {modules} -am" : ""} -DskipTests compile` : `${build} compileJava`,
      unitTest: testRunner,
      fullCheck: maven ? `${build} -q verify` : `${build} check`,
      checkstyle: /maven-checkstyle-plugin/.test(pom) ? `${build} -q${multi ? " -pl {modules}" : ""} checkstyle:check` : null,
      archunit: /archunit/.test(pom) || null,
      liquibase: changelogMaster ? { master: changelogMaster, dir: changelogDir, format: changelogMaster.split(".").pop(), recentFiles: recent } : null,
      validation, mapstruct, lombok, dtoSuffix,
      globs: {
        entity: "src/main/java/**/{{entity|pascal}}.java",
        dto: `src/main/java/**/{{entity|pascal}}*${dtoSuffix}.java`,
        mapper: "src/main/java/**/{{entity|pascal}}*Mapper*.java",
        controller: "src/main/java/**/{{entity|pascal}}*Controller.java",
        service: "src/main/java/**/{{entity|pascal}}*Service*.java",
        tests: "src/test/java/**/{{entity|pascal}}*",
      },
      examples: {
        entity: mainJava.find((f) => read(dir, f, 4000).includes("@Entity")) ?? null,
        controller: mainJava.find((f) => read(dir, f, 4000).includes("@RestController")) ?? null,
      },
    };
  }

  if (has("package.json")) {
    const pkg = readJson(path.join(dir, "package.json"), {});
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    if (deps.react) {
      const pm = has("pnpm-lock.yaml") ? "pnpm" : has("yarn.lock") ? "yarn" : "npm";
      const x = pm === "npm" ? "npx" : pm === "pnpm" ? "pnpm exec" : "yarn";
      const src = files.filter((f) => /^src\/.*\.(tsx?|jsx?)$/.test(f));
      const text = src.slice(0, 2500).map((f) => read(dir, f, 8000));
      const importOf = (names) => {
        const m = new Map();
        for (const t of text) for (const im of t.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g)) {
          for (const n of im[1].split(",").map((s) => s.trim().split(/\s+as\s+/)[0])) if (names.includes(n)) m.set(`${n}|${im[2]}`, (m.get(`${n}|${im[2]}`) ?? 0) + 1);
        }
        const best = top(m);
        return best ? { name: best.split("|")[0], from: best.split("|")[1] } : null;
      };
      const locales = files.filter((f) => /(^|\/)(locales?|i18n|translations?)\/.*\.json$/.test(f)).slice(0, 8);
      const featureRoot = ["src/features", "src/modules", "src/pages", "src/views", "src/components"].find((d) => files.some((f) => f.startsWith(d + "/")));
      const ts = has("tsconfig.json");
      const v = (name) => String(deps[name] ?? "").replace(/^[\^~]/, "") || null;
      const want = ["react", "typescript", "react-router-dom", "react-hook-form", "formik", "zod", "yup", "@mui/material", "antd", "@tanstack/react-query", "axios", "react-i18next", "vitest", "jest", "@playwright/test", "@storybook/react", "vite", "next"];
      found.versions = { ...(found.versions ?? {}), ...Object.fromEntries(want.filter((n) => deps[n]).map((n) => [n, v(n)])) };
      found.role = found.role ? "fullstack" : "fe";
      found.fe = {
        packageManager: pm, typescript: ts,
        typecheck: ts ? `${x} tsc --noEmit -p .` : null,
        lint: deps.eslint ? `${x} eslint {tsFiles}` : null,
        unitTest: deps.vitest ? `${x} vitest related {tsFiles} --run` : deps.jest ? `${x} jest --findRelatedTests {tsFiles} --passWithNoTests` : null,
        e2e: deps["@playwright/test"] ? `${x} playwright test` : deps.cypress ? `${x} cypress run` : null,
        e2eDir: files.find((f) => /^(e2e|tests?\/e2e|cypress)\//.test(f))?.split("/")[0] ?? null,
        storybook: Object.keys(deps).some((d) => d.startsWith("@storybook/")),
        forms: deps["react-hook-form"] ? "react-hook-form" : deps.formik ? "formik" : deps["react-final-form"] ? "react-final-form" : null,
        schema: deps.zod ? "zod" : deps.yup ? "yup" : null,
        i18n: deps["react-i18next"] || deps.i18next ? { lib: "i18next", files: locales } : deps["react-intl"] ? { lib: "react-intl", files: locales } : locales.length ? { lib: null, files: locales } : null,
        featureRoot,
        components: {
          modal: importOf(["Modal", "Dialog", "ConfirmDialog", "ConfirmModal"]),
          alert: importOf(["Alert", "Banner", "Callout", "MessageBar", "Notification"]),
          toast: importOf(["toast", "Toast", "Snackbar", "useToast", "notification"]),
          field: importOf(["TextField", "Input", "FormField", "TextInput"]),
          select: importOf(["Select", "Autocomplete", "Dropdown"]),
        },
        globs: {
          feature: featureRoot ? `${featureRoot}/**/*{{entity|pascal}}*/**` : "src/**/*{{entity|pascal}}*",
          screenSearch: "src/**/*{{screen|pascal}}*.tsx",
          api: "src/**/api/**",
          stories: "src/**/*.stories.tsx",
          tests: "src/**/*.test.tsx",
        },
      };
    }
  }
  return found;
}

// The example as the agents see it: subject, file list and a short diff (lockfiles and generated files out).
export async function exampleText(dir, sha, maxChars = 5000) {
  const stat = await git(dir, ["show", "--stat=120", "--format=%h %s", sha]);
  if (stat.code !== 0) return null;
  const diff = await git(dir, ["show", "--format=", "--unified=2", sha, "--", ".", ":(exclude)*lock*", ":(exclude)*.snap", ":(exclude)*generated*"]);
  let d = diff.out;
  if (d.length > maxChars) d = d.slice(0, maxChars) + "\n… (diff troncato)";
  return `${stat.out}\n\n\`\`\`diff\n${d}\n\`\`\``;
}

// Scan every repo of the workspace and merge into .plans/stack.json.
// Hand edits go in repos.<name>.overrides.<be|fe>: a new scan never touches them.
export function findRepos(root) {
  if (fs.existsSync(path.join(root, ".git"))) return { [path.basename(root)]: "." };
  const out = {};
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (e.isDirectory() && !e.name.startsWith(".") && fs.existsSync(path.join(root, e.name, ".git"))) out[e.name] = e.name;
  }
  return out;
}

export async function scanWorkspace(root, repoPaths = findRepos(root)) {
  const { scanConventions, scanGit, exampleSuggestions } = await import("./bootstrap.mjs");
  const current = readJson(stackFile(root), null) ?? { ...exampleStack(), repos: {}, examples: {} };
  const repos = {};
  const dirs = {};
  for (const [name, rel] of Object.entries(repoPaths)) {
    const dir = path.resolve(root, rel);
    if (!fs.existsSync(dir)) continue;
    const files = walk(dir);
    const scan = scanRepo(dir);
    if (!scan.role) continue;
    dirs[name] = dir;
    repos[name] = {
      path: rel, role: scan.role, versions: scan.versions ?? {},
      ...(scan.be && { be: scan.be }), ...(scan.fe && { fe: scan.fe }),
      conventions: scanConventions(dir, scan, files),
      git: await scanGit(dir),
      ...(current.repos?.[name]?.overrides && { overrides: current.repos[name].overrides }),
    };
  }
  const kinds = Object.values(repos).map((r) => r.git?.ticket).filter(Boolean);
  const ticketKind = kinds.sort((a, b) => kinds.filter((x) => x === b).length - kinds.filter((x) => x === a).length)[0];
  const candidates = await exampleSuggestions(Object.fromEntries(Object.entries(repos).map(([n, r]) => [n, { dir: dirs[n], profile: r }])), { ticketKind });
  const stack = { ...current, note: undefined, repos: { ...current.repos, ...repos } };
  return { stack, candidates, scanned: Object.keys(repos) };
}

// The profile of one repo for one role: defaults < scan < hand overrides.
export function profileOf(stack, repo, role) {
  const r = stack.repos?.[repo] ?? {};
  return mergeStack(mergeStack(stack.defaults?.[role] ?? {}, r[role] ?? {}), r.overrides?.[role] ?? {});
}
