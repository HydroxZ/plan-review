# AGENTS.md: istruzioni per chi modifica plan-kit

Questo repo contiene plan-kit, un plugin per opencode 2. Questo file vale per gli agenti che **modificano
plan-kit**. Gli agenti che lo **usano** sono in `opencode/agents/`.

## Struttura

```
installa.mjs                      copia opencode/ in <cartella dei repo>/.opencode e controlla l'ambiente
opencode/agents/*.md              agenti di plan-kit (frontmatter V2: mode, steps, permissions)
opencode/commands/*.md            comandi /plan… (agent: plan-architect, $ARGUMENTS)
opencode/plugins/plan-kit/
  index.js                        plugin V2: { id, setup(ctx) }, registra gli strumenti plan_* e avvia le sessioni
  lib/                            nucleo deterministico, senza AI, senza dipendenze npm
    store.mjs                     .plans/<id>/: plan.json, versions/, state.json, runs/
    validate.mjs, patch.mjs       validazione del piano, modifiche a operazioni, versioni
    packet.mjs                    prompt per repo (contesto comune una volta, poi le voci)
    run.mjs, gate.mjs, git.mjs    esecuzione sul posto, controllo dopo ogni voce, commit per voce
    template.mjs                  template → piano (parametri, condizioni, segnaposto)
    stack.mjs, bootstrap.mjs      scansione dei repo, convenzioni, team.json
    history.mjs, azure.mjs        storico dei casi simili; Azure via MCP di opencode o via az
    render.mjs, server.mjs        pagina HTML (template/plan.html) e server locale con SSE
    approval.mjs, outcome.mjs     ok dell'utente; criteri, misure, outcome.json, testi di chiusura
    contract.mjs, insight.mjs     DTO contro tipi TS; schermate, rischio, regole legacy, idee di template
    checks.mjs, rules.mjs, drift.mjs   prove, regole Semgrep, controllo drift
  templates/*.json                template campo, obbligatorieta, alert, modale + esempi di stack e team
  template/plan.html              la pagina: un solo file, JavaScript senza framework
  bin/plan.mjs                    CLI senza AI (validate, status, render, scan, history, similar…)
  test/e2e.test.mjs               test end-to-end con repo git finti, az finto e MCP finto
docs/                             configurazione, prompt, guida
```

## Regole

- **Tutto ciò che può essere codice resta codice.** Gli agenti ricevono il minimo necessario; template,
  controlli, git e ricerca nello storico non usano il modello.
- **Nessuna dipendenza npm.** Solo moduli di Node (20+). opencode non installa le dipendenze dei plugin locali.
- **Windows prima di tutto**: il team lavora su Windows.
  - percorsi con `path.join` e confronti con `/` normalizzati;
  - comandi senza apici singoli;
  - `mvnw.cmd`, `az.cmd`;
  - nessuno strumento Unix dato per scontato (`grep`, `sed`).
  - git va chiamato con `spawn` e argomenti, senza shell.
- **Testi per l'utente in italiano** (pagina, messaggi degli strumenti, docs). I prompt per gli agenti in
  inglese.
- **Gli strumenti restituiscono testo breve.** Ogni carattere va nel contesto del modello: riepiloghi, non
  JSON grezzo. I dati completi restano su disco.
- **Azure:** in `azure.mjs` gli strumenti MCP si riconoscono per suffisso del nome. Gestiscono i nomi nuovi e
  quelli vecchi del server Microsoft, e le risposte vanno lette in modo tollerante. Solo strumenti di lettura.
- **Niente dati sensibili su disco:** niente token, niente URL con credenziali. Dai commenti di review
  togliere menzioni e id.
- `.plans/` appartiene all'utente: non cancellare nulla. Le cache (`history.json`, `similar.json`) si
  possono ricostruire.

- **Solo l'utente approva un piano.** Nessuno strumento `plan_*` deve poterlo fare.

## Verifica

Prima di ogni commit:

```
node opencode/plugins/plan-kit/test/e2e.test.mjs
```

Deve finire con `TUTTO OK`. Il test crea repo git finti in una cartella temporanea e copre:
- orchestratore, modalità stage;
- bootstrap e template;
- casi simili con az finto e con MCP finto;
- plugin con un `ctx` finto.

Se cambi `template/plan.html`, aprilo con un piano d'esempio:

```
node opencode/plugins/plan-kit/bin/plan.mjs render 4821 --root esempio
```

Poi controlla che la console non mostri errori.

Una funzione nuova ha bisogno di un pezzo di test nella parte giusta di `e2e.test.mjs`. Una modifica che
cambia l'uso va scritta anche in `docs/` (CONFIGURAZIONE, GUIDA o PROMPT-SETUP).

## API di opencode usate (V2, beta)

- `ctx.tool.transform(editor => editor.add({ name, description, input, execute }))`
- `ctx.tool.list()`: gli strumenti registrati, compresi quelli MCP, con un `execute` che restituisce una Promise
  (usato da `azure.mjs`)
- `ctx.tool.hook("execute.after", …)`
- `ctx.session.create({ agent, title, location, permissions, model })`, `prompt`, `wait`, `interrupt`, `get` (token e costo, facoltativo)
- `ctx.options`, `ctx.location.directory`

Se opencode cambia queste API, il primo posto da guardare è `index.js`. La libreria in `lib/` non dipende da
opencode.
