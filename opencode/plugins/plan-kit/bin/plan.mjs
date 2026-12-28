#!/usr/bin/env node
// plan-kit CLI: everything that needs no AI. Used by CI, by scripts, and to debug a plan.
import fs from "node:fs";
import path from "node:path";
import * as K from "../lib/index.mjs";

const argv = process.argv.slice(2);
const flags = {};
const pos = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith("--")) {
    const eq = a.indexOf("=");
    const k = eq > -1 ? a.slice(2, eq) : a.slice(2);
    let v = eq > -1 ? a.slice(eq + 1) : undefined;
    if (v === undefined) v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true;
    flags[k] = k in flags ? [].concat(flags[k], v) : v; // repeated flags become a list
  } else pos.push(a);
}

function findRoot(start) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, ".plans"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return path.resolve(start);
    dir = up;
  }
}
const root = flags.root ? path.resolve(flags.root) : findRoot(process.cwd());
const [cmd, id, arg] = pos;
const out = (x) => console.log(typeof x === "string" ? x : JSON.stringify(x, null, 2));

const HELP = `plan-kit · comandi senza AI

  open [pr]                        apre la pagina nel browser: i piani, o le PR; anche con opencode chiuso
  validate <id>                    controlla il piano
  status <id>                      stato delle voci
  render <id>                      scrive .plans/<id>/plan.html (versione statica)
  packet <id> <todo> [--shared]    mostra cosa riceve l'agente per una voce (o il contesto comune)
  templates                        elenca i template
  new <template> <id> --param k=v  crea un piano da un template (senza AI)
  scan [--save]                    legge i repo (stack, convenzioni, git, esempi) e scrive .plans/stack.json
  team [be|fe|fullstack] [--text …]  conoscenza del team; con un ruolo, la parte che riceve un agente
  history [--no-azure]             indice dei casi passati (git, Azure, piani) in .plans/history.json
  similar <id> | --text "…" [--kind campo]   casi simili a un piano o a una richiesta
  stats <campo|obbligatorieta|alert|modale>  cosa toccano di solito le vostre modifiche di quel tipo
  example <repo> <sha>             mostra un commit come lo vedono gli agenti
  check <id> [--force]             controlli deterministici delle prove
  test <id> <testId>               esegue un test del piano
  answer <id> <domanda> <n> [--value x]   risponde a una domanda del piano
  approve <id>                     approva il piano (come il bottone nella pagina)
  manual <id> <criterio> [--undo]  segna un criterio come provato a mano
  data <id> [B1 file]              script per bonificare i dati; con un file, legge i conteggi della ricerca
  contract <id>                    confronta DTO Java e tipi TypeScript
  close <id>                       scrive i testi per PR e work item
  metrics <id> | referto | ideas | rules <Entità>   misure, idee di template, regole di dominio scritte nel codice
  patch <id> <file.json>           applica modifiche (lista di op o feedback.json)
  todo <id> <todo> retry|skip|unskip [--hint "nota"]
  undo <id> [--yes]                fa vedere cosa torna com'era; con --yes annulla tutto il piano
  redo <id>                        rimette quello che undo ha tolto
  rules-export <id>                scrive le regole approvate nei repo
  drift [--base origin/main] [--format md|json] [--fail-on-touch] [--repo nome=percorso]
  blast <id> [--timeout 300]       chi usa quello che il piano cambia, e cosa resta fuori (senza AI)
  registry [--repo nome]           decisioni attive in tutti i piani
  serve [--port 7420]              HTML live senza agenti

Opzioni: --root <cartella con .plans>`;

try {
  switch (cmd) {
    case "validate": {
      const r = K.validatePlan(K.loadPlan(root, id));
      out(r.ok ? `✓ piano ${id} valido${r.warnings.length ? "\n" + K.formatErrors(r) : ""}` : K.formatErrors(r));
      process.exitCode = r.ok ? 0 : 1;
      break;
    }
    case "status": {
      const plan = K.loadPlan(root, id), s = K.loadState(root, id);
      out(`${plan.id} v${plan.version} · ${plan.title} · esecuzione: ${s.execution.status}`);
      for (const t of plan.todos ?? []) {
        const ts = K.todoState(s, t.id);
        out(`  ${ts.status.padEnd(8)} ${t.id} ${t.text}${ts.failure ? `  ← ${ts.failure.kind}` : ""}`);
      }
      break;
    }
    case "render": out(K.writeStatic(root, id)); break;
    case "packet": {
      const plan = K.loadPlan(root, id);
      const p = K.buildPacket(plan, arg);
      const repoTodos = plan.todos.filter((t) => t.repo === p.repo).map((t) => t.id);
      const shared = K.unitPrompt(plan, p.repo, [p.todo, ...repoTodos.filter((t) => t !== p.todo)], { versions: K.loadStack(root).repos?.[p.repo]?.versions, team: K.teamForUnit(K.loadTeam(root), K.loadStack(root).repos?.[p.repo]?.role, plan, repoTodos), lessons: K.lessonsFor(root, id, p.repo), ...K.rulesForUnit(root, plan, p.repo) });
      out(flags.shared ? shared : K.stepText(p));
      console.error(`\n— passo ${K.stepText(p).length} caratteri · contesto comune del repo ${shared.length} caratteri (~${Math.round(shared.length / 4)} token, una volta per sessione)`);
      break;
    }
    case "templates":
      for (const t of K.listTemplates(root)) out(`${t.id} — ${t.title}\n  ${(t.params ?? []).map((p) => `${p.id}${p.required ? "*" : ""}${p.options ? `[${p.options.join("|")}]` : ""}`).join(" ")}`);
      break;
    case "new": {
      // plan new <template> <id> --param entity=Customer --param field=sapCode ...
      const params = {};
      for (const kv of [].concat(flags.param ?? [])) { const i = String(kv).indexOf("="); params[kv.slice(0, i)] = kv.slice(i + 1); }
      const r = K.instantiate(root, id, { id: arg, params });
      if (r.missing) { out(`Mancano: ${r.missing.map((m) => `${m.id} (${m.label}${m.options ? `: ${m.options.join(" | ")}` : ""})`).join(", ")}`); process.exitCode = 1; break; }
      K.savePlan(root, r.plan);
      out(`✓ ${K.writeStatic(root, r.plan.id)}${r.warnings.length ? "\n~ " + r.warnings.join("\n~ ") : ""}`);
      break;
    }
    case "scan": {
      const { stack, candidates, scanned } = await K.scanWorkspace(root);
      if (flags.save) K.saveStack(root, stack);
      out({ scanned, repos: Object.fromEntries(scanned.map((n) => [n, { role: stack.repos[n].role, versions: stack.repos[n].versions, git: stack.repos[n].git, keyFiles: stack.repos[n].conventions?.keyFiles?.map((f) => f.path), conventions: { be: stack.repos[n].conventions?.be, fe: stack.repos[n].conventions?.fe } }])), candidates, saved: !!flags.save });
      break;
    }
    case "example": out((await K.exampleText(path.resolve(root, K.loadStack(root).repos?.[id]?.path ?? id), arg)) ?? "commit non trovato"); break;
    case "blast": out(K.formatBlast(await K.blastPlan(root, id, { timeoutMs: (Number(flags.timeout) || 300) * 1000 }), { max: 200 })); break;
    case "check": out(await K.checkEvidence(root, K.loadPlan(root, id), { force: !!flags.force })); break;
    case "test": out(await K.runTest(root, K.loadPlan(root, id), arg)); break;
    case "answer": { const r = K.answerQuestion(root, id, arg, Number(pos[3]) - 1, { value: flags.value }); K.writeStatic(root, id); out(`✓ v${r.plan.version}`); break; }
    case "approve": { const p = K.approvePlan(root, id, { problems: K.readiness(K.loadPlan(root, id), { approval: false }) }); K.writeStatic(root, id); out(`✓ piano ${id} v${p.version} approvato`); break; }
    case "data": {
      if (arg && pos[3]) { const r = K.saveCounts(root, id, arg, fs.readFileSync(pos[3], "utf8")); out(`${r.found} righe da correggere su ${r.total}`); }
      out(K.writeData(root, id).join("\n") || "Questo piano non bonifica dati"); break;
    }
    case "contract": out(K.formatContract(await K.runContractCheck(root, id, { timeoutMs: 300_000 }))); break;
    case "close": out(K.writeClosing(root, id).files.join("\n")); break;
    case "metrics": out(K.metricsOf(K.loadPlan(root, id), K.loadState(root, id))); break;
    case "referto": out(K.reportText(K.writeReport(root, {}).data)); break;
    case "ideas": out(K.templateIdeas(root) ?? "nessuno storico: node plan.mjs history"); break;
    case "legacy": case "rules": { const r = await K.askReading(root, { entities: [id], text: id, want: ["rules"], all: true }); out(r.rules.map((x) => `${x.t}${x.w ? `\n    quando ${x.w}` : ""}${x.differ ? `\n    non coincide: ${x.differ}` : ""}\n    ${x.where[0].repo}/${x.where[0].file}:${x.where[0].line}${x.places > 1 ? ` e altri ${x.places - 1}` : ""}`).join("\n") || `Nessuna regola su ${id} in ${r.total} file`); break; }
    case "undo": { const p = await K.undoPreview(root, id); out(K.undoText(p)); if (flags.yes) { const r = await K.undoAll(root, id); out(`✓ annullato: ${r.files} file in ${r.repos} repo${r.stash ? " · una copia è in git stash" : ""}`); } else if (p.stops.length) out(p.stops.join("\n")); break; }
    case "redo": { const r = await K.redoAll(root, id); out(`✓ rimesso: ${r.files} file`); break; }
    case "manual": K.setManual(root, id, arg, !flags.undo); K.writeOutcome(root, id); out("✓"); break;
    case "patch": {
      const data = JSON.parse(fs.readFileSync(arg, "utf8"));
      const ops = Array.isArray(data) ? data : data.ops;
      const r = K.patchPlan(root, id, ops, { by: flags.by ?? "user", reason: flags.reason ?? data.reason ?? path.basename(arg) });
      K.writeStatic(root, id);
      out(`✓ v${r.plan.version}${r.effects.stale.length ? ` · da rifare: ${r.effects.stale.join(", ")}` : ""}${r.effects.reset.length ? ` · riprendono: ${r.effects.reset.join(", ")}` : ""}`);
      break;
    }
    case "todo": K.todoAction(root, id, arg, pos[3], { hint: flags.hint }); out("✓"); break;
    case "rules-export": {
      const plan = K.loadPlan(root, id);
      out(K.exportRules(plan, (r) => K.repoDir(root, plan, r)));
      break;
    }
    case "drift": {
      const repoOverride = {};
      for (const r of [].concat(flags.repo ?? [])) { const [n, p] = String(r).split("="); repoOverride[n] = path.resolve(p); }
      const hits = await K.driftReport(root, { base: flags.base ?? "origin/main", head: flags.head ?? "HEAD", repoOverride });
      out(flags.format === "json" ? hits : K.driftMarkdown(hits));
      if (flags["fail-on-touch"] && hits.length) process.exitCode = 2;
      break;
    }
    case "history": {
      const h = await K.buildHistory(root, { azure: !flags["no-azure"], onLog: (l) => console.error(l) });
      out(K.historySummary(h));
      break;
    }
    case "similar": {
      const h = K.loadHistory(root);
      if (!h) { out("nessuno storico: node plan.mjs history"); break; }
      const r = flags.text ? await K.aroundText(root, flags.text, { kind: flags.kind, limit: Number(flags.limit ?? 3), wait: 180_000 }) : await K.aroundPlan(root, id, { limit: Number(flags.limit ?? 3), wait: 180_000 });
      out(K.formatCases(r.sim.cases, r.sim.teach));
      break;
    }
    case "stats": out(K.kindStats(K.loadHistory(root), id)); break;
    case "team": {
      const t = K.loadTeam(root);
      out(!t ? "nessun .plans/team.json: lancia /plan calibra" : id ? K.teamSlice(t, id, flags.text ?? "") : t);
      break;
    }
    case "registry": out(K.decisionRegistry(root, { repo: flags.repo })); break;
    case "open": { const r = await K.openPage(root, { page: id === "pr" ? "prs" : "" }); out(r.shown ? "Apro plan-kit nel browser." : `Apri questo indirizzo: ${r.url}`); break; }
    case "serve": {
      if (flags.alone) { await K.startServer({ root, port: Number(flags.port ?? 7420), token: K.pageKey(root), idleMs: 20 * 60_000, onLeave: () => process.exit(0), onError: () => {} }); break; } // opened by "open"
      const s = await K.startServer({ root, port: Number(flags.port ?? 7420), token: K.pageKey(root) });
      out(`plan-kit runner (senza agenti): ${s.url()}`);
      break;
    }
    default: out(HELP);
  }
} catch (err) {
  console.error(`✗ ${err.message}`);
  process.exitCode = 1;
}
