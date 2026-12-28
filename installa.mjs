// Installa plan-kit nella cartella da cui aprite opencode (quella che contiene i repo).
//   node installa.mjs C:\lavoro\billing
// Copia la cartella "opencode" di questo repo in "<cartella>\.opencode" e controlla l'ambiente:
// Node, git, versione di opencode, server MCP Azure DevOps.
// Aggiorna solo i file di plan-kit (e toglie i suoi vecchi comandi /plan-…): non tocca nient'altro (opencode.json, altri agenti, altri plugin).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.join(here, "opencode");
const target = path.resolve(process.argv[2] ?? process.cwd());
const ok = (s) => console.log(`  ✓ ${s}`);
const warn = (s) => console.log(`  ! ${s}`);

if (!fs.existsSync(source)) { console.error(`Non trovo la cartella "opencode" accanto a questo script (${source}).`); process.exit(1); }
if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) { console.error(`La cartella "${target}" non esiste.`); process.exit(1); }
if (path.resolve(target).startsWith(path.resolve(here))) { console.error("Indica la cartella che contiene i vostri repo, non quella di plan-kit."); process.exit(1); }

// ---------- copia
const dest = path.join(target, ".opencode");
let created = 0, updated = 0, same = 0;
const copy = (from, to) => {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const a = path.join(from, entry.name), b = path.join(to, entry.name);
    if (entry.isDirectory()) { fs.mkdirSync(b, { recursive: true }); copy(a, b); continue; }
    const content = fs.readFileSync(a);
    if (!fs.existsSync(b)) { fs.writeFileSync(b, content); created++; }
    else if (!fs.readFileSync(b).equals(content)) { fs.writeFileSync(b, content); updated++; }
    else same++;
  }
};
fs.mkdirSync(dest, { recursive: true });
copy(source, dest);
// Versioni precedenti avevano un comando per ogni azione: ora c'è solo /plan. Si tolgono solo quei file di plan-kit.
const OLD = ["bootstrap", "calibrate", "close", "drift", "fix", "learn", "legacy", "open", "revise", "run", "status"].map((n) => path.join(dest, "commands", `plan-${n}.md`)).filter((f) => fs.existsSync(f));
for (const f of OLD) fs.rmSync(f);
console.log(`plan-kit installato in ${dest}`);
console.log(`  ${created} file nuovi, ${updated} aggiornati, ${same} già uguali. ${OLD.length ? `Tolti ${OLD.length} vecchi comandi /plan-… sostituiti da /plan. ` : ""}Nient'altro è stato toccato.\n`);

// L'icona per aprire la pagina senza passare da opencode. Dentro .opencode se la cartella è essa stessa un repo git: lì non sporca niente.
let icon = null;
if (process.platform === "win32") {
  const { launcher } = await import(pathToFileURL(path.join(source, "plugins", "plan-kit", "lib", "open.mjs")).href), up = fs.existsSync(path.join(target, ".git"));
  icon = path.join(up ? dest : target, "plan-kit.cmd"); fs.writeFileSync(icon, launcher({ up }));
}

// ---------- controlli
console.log("Controlli:");
const run = (cmd) => { const r = spawnSync(cmd, { shell: true, windowsHide: true, encoding: "utf8", timeout: 20_000 }); return r.status === 0 ? (r.stdout || r.stderr).trim() : null; };
const nodeMajor = Number(process.versions.node.split(".")[0]);
nodeMajor >= 20 ? ok(`Node ${process.versions.node}`) : warn(`Node ${process.versions.node}: serve Node 20 o più recente`);
const gitV = run("git --version");
gitV ? ok(gitV) : warn("git non trovato");

const ocV = run("opencode --version");
const ocMajor = Number(String(ocV ?? "").match(/(\d+)\.\d+/)?.[1]);
if (!ocV) warn("opencode non trovato nel PATH (se lo usi da un'app, controlla la versione lì)");
else if (ocMajor >= 2) ok(`opencode ${ocV}`);
else warn(`opencode ${ocV}: plan-kit usa l'API dei plugin di opencode 2 (V2, in beta). Con opencode 1.x il plugin non si carica.`);

const repos = fs.readdirSync(target, { withFileTypes: true }).filter((d) => d.isDirectory() && fs.existsSync(path.join(target, d.name, ".git"))).map((d) => d.name);
repos.length ? ok(`repo in ${target}: ${repos.join(", ")}`) : warn(`in ${target} non vedo repo git: deve essere la cartella che li contiene`);

// MCP Azure DevOps: cerca la configurazione dove opencode la legge, a partire da questa cartella.
const home = os.homedir();
const configs = [
  path.join(target, "opencode.json"), path.join(target, "opencode.jsonc"),
  path.join(target, ".opencode", "opencode.json"), path.join(target, ".opencode", "opencode.jsonc"),
  path.join(home, ".config", "opencode", "opencode.json"), path.join(home, ".config", "opencode", "opencode.jsonc"),
  ...(process.env.APPDATA ? [path.join(process.env.APPDATA, "opencode", "opencode.json"), path.join(process.env.APPDATA, "opencode", "opencode.jsonc")] : []),
].filter((f) => fs.existsSync(f));
const withAdo = configs.filter((f) => /azure-devops|azure_devops|azuredevops|dev\.azure\.com/i.test(fs.readFileSync(f, "utf8")));
const inRepos = repos.flatMap((r) => ["opencode.json", "opencode.jsonc", ".opencode/opencode.json", ".opencode/opencode.jsonc"].map((f) => path.join(target, r, f))).filter((f) => fs.existsSync(f) && /azure-devops|dev\.azure\.com/i.test(fs.readFileSync(f, "utf8")));
if (withAdo.length) {
  ok(`MCP Azure DevOps configurato in ${withAdo.join(", ")}`);
  for (const f of withAdo) {
    const text = fs.readFileSync(f, "utf8");
    const m = text.match(/@azure-devops\/mcp[^\]]*\]/);
    if (m && /"-d"|"--domains"/.test(m[0])) {
      const missing = ["core", "repositories", "work-items", "search"].filter((d) => !new RegExp(`"${d}"`).test(m[0]));
      if (missing.length) warn(`il server carica solo alcuni domini: per plan-kit aggiungi ${missing.map((d) => `"${d}"`).join(", ")} dopo "-d"`);
    }
  }
} else if (inRepos.length) {
  warn(`MCP Azure DevOps configurato solo dentro un repo (${inRepos.join(", ")}): aprendo opencode da ${target} non lo vedi. Spostalo nella configurazione globale o in ${path.join(target, "opencode.json")}`);
} else {
  warn("nessun MCP Azure DevOps trovato: plan-kit userà git (e az, se c'è). Vedi docs/CONFIGURAZIONE.md");
}

const conf = path.join(target, ".plans", "config.json");
fs.existsSync(conf) ? ok(`opzioni in ${conf}`) : warn(`nessun ${path.join(".plans", "config.json")}: plan-kit userà il modello predefinito di opencode per tutti gli agenti (vedi docs/CONFIGURAZIONE.md, "Modelli")`);

console.log("\nProssimi passi:");
console.log(`  1. cd "${target}"`);
console.log(`  2. node .opencode${path.sep}plugins${path.sep}plan-kit${path.sep}test${path.sep}e2e.test.mjs     (deve finire con TUTTO OK)`);
// Quello che è già stato scaricato resta dov'era: installare di nuovo cambia solo i file di plan-kit.
const had = (f) => fs.existsSync(path.join(target, ".plans", f)), memory = path.join(process.env.PLAN_KIT_HOME ?? path.join(home, ".plan-kit")), kept = [had("stack.json") && "profilo dei repo", had("team.json") && "convenzioni del team", had("history.json") && "storico"].filter(Boolean), azure = fs.existsSync(memory) && fs.readdirSync(memory).some((f) => f.startsWith("azure-"));
if (had("stack.json") && had("history.json")) {
  console.log(`  3. riavvia opencode in "${target}". Non serve calibrare di nuovo: ${kept.join(", ")} ${kept.length > 1 ? "ci sono" : "c'è"} già.`);
  console.log("     /plan calibra, se lo lanci, scarica solo le novità.");
} else console.log(`  3. apri opencode in "${target}" e lancia /plan calibra${azure ? " (task e PR già scaricati non si riscaricano)" : ""}`);
console.log(icon ? `  4. per aprire piani e PR senza scrivere niente: doppio clic su ${icon}\n     (tasto destro, Invia a, Desktop: così ce l'hai sempre a portata)` : `  4. per aprire piani e PR senza scrivere niente: node .opencode/plugins/plan-kit/bin/plan.mjs open`);
