# plan-review · plan-kit per opencode

Prima di toccare il codice, un **piano che si rivede in una pagina HTML**. Poi un agente per repo lo esegue,
una voce alla volta, con un controllo senza AI dopo ogni voce.

Pensato per un team Java (Spring, Liquibase) + React con più microservizi e Azure DevOps.

```
/plan #4821 aggiungi il codice SAP alla scheda cliente
      │
      ├─ template (codice, non AI) per i casi ricorrenti: campo nuovo, obbligatorietà, alert, modale
      ├─ casi simili già fatti dal team: git + Azure DevOps (PR, work item, commenti di review)
      ▼
pagina HTML: rivedi, modifichi, APPROVI ──► /plan-run 4821
                                              │
   customer-service ◄── un agente, sul posto ──┼── un agente, sul posto ──► web-portal
     "T1 fatta" → controllo → ✓ commit          │
                            ✗ → solo l'errore   ▼
                              branch feature/4821, un commit per voce ──► la vostra PR di sempre
```

## Avvio rapido

Serve **opencode 2** (API dei plugin V2), Node 20 o più recente e git. Azure DevOps tramite il server MCP
che avete già in opencode (oppure `az`).

```
git clone https://github.com/HydroxZ/plan-review.git
cd plan-review
node installa.mjs C:\lavoro\billing
```

`C:\lavoro\billing` è la cartella **che contiene i repo** e da cui aprite opencode. Lo script crea
`.opencode\` lì dentro e controlla Node, git, la versione di opencode e il server MCP Azure DevOps.

Poi:

```
cd C:\lavoro\billing
node .opencode\plugins\plan-kit\test\e2e.test.mjs     ← deve finire con TUTTO OK
opencode                                              ← e dentro: /plan-calibrate
```

`/plan-calibrate` si lancia una volta: legge i repo, impara le convenzioni del team, costruisce lo storico
dei casi simili e alla fine fa **una sola domanda** di conferma.

Preferisci farlo fare a un agente? Incolla in opencode il prompt di [docs/PROMPT-SETUP.md](docs/PROMPT-SETUP.md).

## Comandi

| Comando | Cosa fa |
|---|---|
| `/plan <richiesta, #work item>` | Crea il piano (template o da zero), chiede solo ciò che manca, dà l'URL della pagina |
| `/plan-calibrate` (o `/plan-bootstrap`) | Bootstrap sui repo: stack, convenzioni del team, esempi, storico dei casi simili |
| `/plan-open <id>` | Apre la pagina del piano |
| `/plan-revise <id> <modifica a parole>` | Modifica il piano, nuova versione |
| `/plan-run <id> [T2,T3]` | Esegue il piano, o solo alcune voci |
| `/plan-status <id>` | Stato compatto |
| `/plan-fix <id> <voce> [nota]` | Propone la correzione del piano per una voce fallita |
| `/plan-close <id>` | Testi pronti per PR e work item (li pubblichi tu) |
| `/plan-legacy <Entità>` | Regole di business nascoste nel codice, da confermare |
| `/plan-learn` | Template nuovi dalle vostre modifiche ricorrenti |
| `/plan-drift [base]` | Decisioni approvate toccate da modifiche successive |

## Documentazione

- [docs/CONFIGURAZIONE.md](docs/CONFIGURAZIONE.md): opencode, MCP Azure DevOps, modelli, permessi, problemi comuni
- [docs/PROMPT-SETUP.md](docs/PROMPT-SETUP.md): prompt da dare a un agente per configurare tutto, e prompt d'esempio per l'uso
- [docs/GUIDA.md](docs/GUIDA.md): come funziona (template, bootstrap, casi simili, esecuzione, token, CLI)
- [AGENTS.md](AGENTS.md): istruzioni per gli agenti che modificano plan-kit stesso
- [esempio/](esempio/): un piano d'esempio e la sua pagina

## Stato

L'API dei plugin di opencode 2 è in beta. Il nucleo (piani, template, controlli, git, storico) è coperto da
un test end-to-end che gira senza AI. Il caricamento dentro opencode e il server MCP reale vanno verificati
alla prima installazione: vedi "Problemi comuni" in [docs/CONFIGURAZIONE.md](docs/CONFIGURAZIONE.md).

## Struttura del repo

```
installa.mjs             installa o aggiorna plan-kit nella cartella dei repo
opencode/                diventa <cartella dei repo>/.opencode
  agents/                plan-architect, plan-worker, plan-checker, plan-fixer, plan-guide
  commands/              /plan, /plan-calibrate, /plan-run, ...
  plugins/plan-kit/      il plugin: strumenti plan_*, template, pagina HTML, CLI, test
docs/                    configurazione, prompt, guida
esempio/                 piano d'esempio
```

Licenza: Apache 2.0.
