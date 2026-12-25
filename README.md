# plan-review · plan-kit per opencode

Prima di toccare il codice, un **piano che si rivede in una pagina HTML**. Poi un agente per repo lo esegue,
una voce alla volta, con un controllo senza AI dopo ogni voce.

Pensato per un team Java (Spring, Liquibase) + React con più microservizi e Azure DevOps.

```
/plan #4821 aggiungi il codice SAP alla scheda cliente
      │
      ├─ template (codice, non AI) per i casi ricorrenti: campo nuovo, obbligatorietà, alert, modale
      ├─ casi simili già fatti dal team: git + Azure DevOps (PR, work item, commenti di review)
      ├─ regole del dominio che il codice ha già, trovate senza AI
      ▼
pagina HTML: rispondi a due domande, APPROVI ──► il lavoro parte
                                              │
   customer-service ◄── un agente, sul posto ──┼── un agente, sul posto ──► web-portal
     "T1 fatta" → controllo → ✓ commit          │
                            ✗ → solo l'errore   ▼
                              branch feature/4821, un commit per voce ──► cosa scrivere nel task e nelle PR, pronto da copiare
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
opencode                                              ← e dentro: /plan calibra
```

`/plan calibra` si lancia una volta: legge i repo, impara le convenzioni del team, costruisce lo storico
dei casi simili e alla fine fa **una sola domanda** di conferma. Se reinstalli o la rilanci, scarica solo le novità.

Preferisci farlo fare a un agente? Incolla in opencode il prompt di [docs/PROMPT-SETUP.md](docs/PROMPT-SETUP.md).

## Un comando

Il comando è uno solo. Da solo apre la prima pagina; il resto lo capisce da quello che scrivi.

| Scrivi | Cosa succede |
|---|---|
| `/plan #4821 aggiungi il codice SAP…` | Crea il piano (template o da zero) e ti dà l'indirizzo della pagina |
| `/plan perché il cliente 125 ha l'email vuota?` | Ti risponde, senza cambiare niente (anche errori nei log, elenchi in Excel, query lente) |
| `/plan 4821` | Lo riapre, dal punto in cui è |
| `/plan` | La prima pagina: scrivi lì cosa ti serve, e trovi tutti i piani |
| `/plan pr` | Le PR aperte dei vostri repo: ne scegli una e la guardate insieme |
| `/plan pr 1234`, o il link della PR | La apre e l'agente comincia subito a leggerla |
| `/plan 4821 <modifica a parole>` | Cambia il piano |
| `/plan calibra` | Una volta all'inizio: legge i repo e impara come lavora il team |

Il resto si fa dalla pagina. Per chi preferisce scrivere: `/plan 4821 esegui [T2,T3]`, `/plan 4821 stato`,
`/plan 4821 correggi T3 [nota]`, `/plan 4821 testi`, `/plan regole <argomento>`, `/plan legacy <Entità>`, `/plan impara`, `/plan drift [base]`, `/plan referto`.

## Documentazione

- [docs/CONFIGURAZIONE.md](docs/CONFIGURAZIONE.md): opencode, MCP Azure DevOps, modelli, permessi, problemi comuni
- [docs/PROMPT-SETUP.md](docs/PROMPT-SETUP.md): prompt da dare a un agente per configurare tutto, e prompt d'esempio per l'uso
- [docs/GUIDA.md](docs/GUIDA.md): come funziona (template, domande, bootstrap, casi simili, esecuzione, token, CLI)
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
  commands/              /plan, /plan calibra, /plan <id> esegui, ...
  plugins/plan-kit/      il plugin: strumenti plan_*, template, pagina HTML, CLI, test
docs/                    configurazione, prompt, guida
esempio/                 piano d'esempio
```

Licenza: Apache 2.0.
