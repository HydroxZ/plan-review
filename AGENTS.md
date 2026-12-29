# AGENTS.md: istruzioni per chi modifica plan-kit

Questo repo contiene plan-kit, un plugin per opencode 2. Questo file vale per gli agenti che **modificano
plan-kit**. Gli agenti che lo **usano** sono in `opencode/agents/`.

## Struttura

```
installa.mjs                      copia opencode/ in <cartella dei repo>/.opencode e controlla l'ambiente
opencode/agents/*.md              agenti di plan-kit (frontmatter V2: mode, steps, permissions)
opencode/commands/*.md            un comando solo, /plan: passa il testo a plan_go
opencode/plugins/plan-kit/
  index.js                        plugin V2: { id, setup(ctx) }, registra gli strumenti plan_* e avvia le sessioni
  lib/                            nucleo deterministico, senza AI, senza dipendenze npm
    store.mjs                     .plans/<id>/: plan.json, versions/, state.json, runs/
    validate.mjs, patch.mjs       validazione del piano, modifiche a operazioni, versioni
    packet.mjs                    prompt per repo (contesto comune una volta, poi le voci)
    run.mjs, gate.mjs, git.mjs    esecuzione sul posto, controllo dopo ogni voce, commit per voce
    runner.mjs                    i controlli di un passo insieme: chi legge in parallelo, chi compila in fila; gli stessi comandi, più svelti
    errors.mjs                    dall'uscita di un controllo alla causa: un lettore per strumento, errori uguali raggruppati
    easier.mjs                    test tolti, spenti o con meno verifiche, avvisi messi a tacere: due versioni a confronto (passi e PR)
    proof.mjs                     prima il test che mostra il bug; due tentativi fermati dallo stesso motivo
    outline.mjs                   un file in breve (dichiarazioni e righe) e solo le parti chieste; quali file non si leggono
    edits.mjs                     le modifiche dentro plan_report: dove, una volta sola, fine riga e codifica rispettate
    twin.mjs                      «aggiungi un campo»: le righe copiate da un campo simile
    ledger.mjs, report.mjs        i numeri di ogni giorno e il referto
    template.mjs                  template → piano (parametri, condizioni, segnaposto)
    stack.mjs, bootstrap.mjs      scansione dei repo, convenzioni, team.json
    history.mjs, azure.mjs        storico dei cambiamenti; Azure via MCP di opencode o via az
    commits.mjs                   i commit di un repo in una passata sola, poi solo quelli nuovi (.plans/cache)
    azure-memory.mjs              quello che Azure ha già risposto, nella cartella utente: niente si scarica due volte
    calibrate.mjs                 cosa è già calibrato, aggiornamento con le sole novità, storico tenuto fresco a parte
    words.mjs, similar.mjs        parole italiane e inglesi; ricerca dei casi simili, cosa insegnano, voti dell'utente
    facts.mjs                     le regole che un file dice (rifiuti, limiti, stati, vincoli, test, lint), una funzione per linguaggio
    reading.mjs                   parole e regole di ogni file, rilette solo se cambia; file probabili e regole di una richiesta (nel processo a parte)
    domain.mjs                    regole, file e casi intorno a un piano o a un testo; regole confermate o tolte; pagina «regole»
    rulekeep.mjs                  regole tolte o cambiate tra due versioni dei file (passi e PR)
    aside.mjs                     una funzione lunga in un processo a parte
    render.mjs, server.mjs        pagina HTML (template/plan.html) e server locale con SSE
    approval.mjs, outcome.mjs     ok dell'utente; criteri, misure, outcome.json, testi di chiusura
    questions.mjs                 domande in parole semplici; la risposta ricostruisce il piano dal template
    ask.mjs                       la richiesta: cosa ha scritto l'utente e cosa ha letto l'agente prima che il piano ci fosse
    activity.mjs                  cosa fa ogni agente, passo per passo, per la pagina
    safety.mjs                    cosa gli agenti non possono fare mai (MCP che scrive, comandi che escono dal PC)
    codeindex.mjs, blast.mjs      indice dei sorgenti e ricerca di chi usa cosa (blast radius)
    blast-run.mjs, blast-worker.mjs   la stessa ricerca in un processo a parte, con tempo massimo
    steps.mjs                     differenze e annullamento di un passo
    open.mjs                      apre la pagina da fuori opencode; quando opencode parte le lascia l'indirizzo
    undo.mjs                      annulla tutto il piano e lo rimette: tutti i repo o nessuno
    level.mjs                     patch, minor o major: dal piano prima, dal codice scritto dopo; il nome del branch
    before.mjs                    cosa hanno cambiato gli altri piani negli stessi file, e le loro righe tolte (git blame)
    editor.mjs                    Java in IntelliJ (lo avvia plan-kit), frontend in VS Code (un link)
    usage.mjs                     token del piano: ogni sessione aperta, e la parte spesa in quella dell'utente
    sketch.mjs                    lo schizzo di ogni passo (agente plan-sketch, skill show-me se c'è)
    hub.mjs                       memoria comune alle copie del plugin, sessioni e lock su disco, interruzioni
    comments.mjs                  commenti sulla pagina: conversazioni, posizione, cosa legge l'agente
    pr.mjs                        le PR aperte: elenco, codice in refs/plan-kit/pr/ (mai nella cartella), note, domande, cosa legge l'agente
    pr-checks.mjs                 ordine di lettura e errori che si trovano senza AI, con la riga
    pr-brief.mjs                  i primi dieci secondi di una PR: perché (con la fonte), cosa cambia, da dove cominciare, cosa era successo prima
    pr-origin.mjs                 da dove parte un branch (tag, branch di arrivo, un altro), dalla storia dei commit
    pr-weight.mjs                 le righe che contano e quelle che si possono saltare (nomi, import, spazi, codice spostato)
    pr-together.mjs               le PR dello stesso task: campi che combaciano, ordine di rilascio; chi usa ogni riga che cambia
    repeats.mjs                   la stessa nota in più PR: la regola Semgrep, provata sul codice sbagliato vero prima di salvarla
    pr-api.mjs                    pagine /prs e azioni dei loro bottoni; nessuna scrive su Azure
    journey.mjs                   a che punto è un piano, passi fermi, archivio, col senno di poi
    publish.mjs                   l'unico punto che scrive su Azure (push, PR in bozza, commento)
    route.mjs                     cosa chiede il testo di /plan
    contract.mjs, zod.mjs         DTO Java contro gli schemi zod (risposte e form), nel processo a parte; zod.mjs li legge dal testo
    assembler.mjs                 chi costruisce e chi legge un DTO in Java, e quali campi riempie (setter, builder, MapStruct…)
    dml.mjs                       bonifica dei dati: dalle regole del piano agli script per PostgreSQL e Db2, e i conteggi incollati
    db.mjs                        database via MCP, in sola lettura: controllo delle query, collegamenti, conteggio
    places.mjs                    ricerche nel codice: giro di un dato e chi lo scrive, dove sono elencati i valori, chi può chiamare cosa (nel processo a parte)
    logs.mjs                      errori: stack trace, ricerche in Dynatrace con periodo e tetto di GB, gruppi, riga e ultima modifica
    look.mjs                      le risposte che non sono modifiche (dato, regola, errore, elenco, lento) e le griglie di casi e permessi
    tabular.mjs, xlsx.mjs         le righe da qualunque risposta di un server MCP; il file Excel, senza dipendenze
    insight.mjs                   schermate a parole, rischio, idee di template
    checks.mjs, rules.mjs, drift.mjs   prove, regole Semgrep, controllo drift
  playbooks/*.md                  istruzioni che plan_go dà all'agente, una per caso (nuovo, modifica, calibra…)
  templates/*.json                template campo, obbligatorieta, alert, modale, stato, colonna, calcolo, permesso + esempi di stack e team
  template/plan.html              la pagina: un solo file, JavaScript senza framework
  template/pr.js, pr.css          la parte delle PR: render.mjs la aggiunge alla stessa pagina solo per /prs
  bin/plan.mjs                    CLI senza AI (validate, status, render, scan, history, similar…)
  test/e2e.test.mjs               test end-to-end con repo git finti, az finto e MCP finto
  test/look.test.mjs              domande, errori, elenchi, query lente e i template con una tabella (lo lancia anche e2e)
  test/page.test.mjs              richieste scritte nella pagina, testi e link di chiusura (lo lancia anche e2e)
  test/pr.test.mjs                le PR aperte, con git vero e un Azure finto (lo lancia anche e2e)
  test/domain.test.mjs            regole trovate nel codice, casi simili, novità senza riscaricare (lo lancia anche e2e)
  test/habits.test.mjs            prima il bug, test non addolciti, cambio strada, note che diventano regole (lo lancia anche e2e)
  test/open.test.mjs              la pagina senza opencode (lo lancia anche e2e)
  test/undo.test.mjs              nome del branch, lavori di prima, annulla tutto, ripresa della conversazione (lo lancia anche e2e)
  test/checks.test.mjs            errori, controlli, scheletro, modifiche, campo gemello, referto (lo lancia anche e2e)
  test/dml-postgres.mjs           gli script di bonifica su un PostgreSQL vero (serve PGlite, non fa parte del plugin)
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
  quelli vecchi del server Microsoft, e le risposte vanno lette in modo tollerante. Si legge ovunque; si scrive
  **solo** da `publish.mjs`, chiamato dal bottone «Scrivi su Azure» della pagina, che c'è solo
  con `azureWrite: true` (di base è spento). Mai da uno strumento `plan_*`, mai
  senza l'hash dei testi che l'utente ha riletto, mai cambiando lo stato di un work item. Ogni scrittura va registrata
  subito: riprovare non deve creare doppioni.
- **opencode carica il plugin una volta per cartella**: l'agente che lavora in un repo parla con un'altra copia di
  `index.js`. Lo stato comune sta in `hubOf(root)`, mai in variabili di `setup` o di modulo. La radice è `findRoot()`.
- **Il lavoro non si perde e non si mescola:** ogni file cambiato ha un padrone (`Unit.mine`). Quello dell'agente va nel commit
  o in uno stash ricordato per sha; quello dell'utente non si tocca, non si committa e non si mette via senza una sua risposta.
- **Il blast radius non blocca e non promette:** mai chiamare `analyse()` nel processo di opencode (usa `blast-run.mjs`), mai
  aspettarlo per approvare o eseguire. Un'analisi parziale lo dice. Se cambi cosa salva l'indice, aumenta `VERSION`. Prova
  ogni modifica anche su un repo vero da migliaia di file.
- **I token si contano, non si limitano.** Una sessione nuova di plan-kit passa da `openSession` e `waitFor`, che la contano. Dei
  totali di opencode si tiene l'ultimo valore per sessione: rileggerlo non deve contarlo due volte.
- **I database si leggono soltanto.** Le query degli agenti passano da `sqlCallProblem` prima di partire; il conteggio lo lancia `db.mjs`
  dal server MCP, così le righe non vanno al modello. L'agente descrive le regole, `dml.mjs` scrive gli script, li lancia una persona. Uno script
  nuovo salva prima i valori vecchi, ha un limite di righe, controlla alla fine e si può annullare. Dei risultati si
  tengono i conteggi e la forma degli esempi (`cover`), mai i valori.
- **Una domanda non è un piano.** `plan.look` non ha passi e non si approva: `plan_look` dà all'agente i fatti trovati dal codice, lui scrive
  la risposta. I valori veri e le righe degli elenchi vanno solo alla pagina (`page: true`), mai all'agente e mai su disco.
- **Dynatrace si paga a GB:** ogni query passa da `dqlProblem` (sola lettura, periodo, `scanLimitGBytes` sotto il tetto di `logs.maxGB`, di base 1). Una ricerca fermata dal tetto (`cut`) va detta, mai presentata come completa. Quello che arriva dai log passa da `tidy`
  prima di andare al modello o su disco.
- **Ogni strumento nuovo pesa su tutte le sessioni.** In `index.js`, `NEEDS` dice quali vede ogni agente e `RARE` quelli dei comandi rari: se aggiungi
  uno strumento, mettilo al posto giusto. Le istruzioni lunghe stanno nei playbook o in `plan_format`, non nel file dell'agente.
- **Annullare non perde niente:** si torna indietro solo con un commit che ne annulla altri, mai con `reset`, `checkout` o `clean` su lavoro non nostro, e in tutti
  i repo o in nessuno (`undo.mjs`). Lo chiede solo l'utente, mai uno strumento `plan_*`.
- **Un branch che non è del piano non si tocca** senza una risposta dell'utente, e uno già su Azure non cambia nome.
- **Chi riparte continua la stessa conversazione** (`Unit.goOn`): riceve solo cosa è nuovo. Se cambi cosa sa l'agente di un passo, deve cambiare anche `shape`.
- **Un test non si addolcisce.** `easier.mjs` va provato su commit veri: un test rinominato, spostato o diventato parametrico non è perso. Nel dubbio non ferma, lo dice.
- **La pagina mostra, non racconta.** Prima di una frase prova con la mappa (`drawMap`, `laneBox`), una pillola, un pallino o un riquadro che si apre. Ogni parte del
  sistema ha il suo colore (`--db`, `--blue` per il backend, `--api`, `--fe`), lo stesso in piani e PR. I colori non bastano da soli: accanto c'è sempre un'icona o una parola.
- **All'agente arriva la causa, mai l'uscita intera.** Un lettore nuovo in `errors.mjs` va provato su uscite vere, non inventate; quello che nessuno riconosce si
  accorcia (`shorten`), non si perde. Un controllo che cambia dei file non può girare insieme agli altri (`kindOf`).
- **Le modifiche dell'agente passano da `applyEdits`** solo nei file del passo, e il testo si trova una volta sola o non si scrive. Nel dubbio si dice cosa c'è lì adesso.
- **Il campo simile lo sceglie chi conosce il campo**, non il codice: provato sulle modifiche vere, da solo il codice ci prendeva una volta su tre. `twin.mjs`
  copia solo righe che portano il campo da una parte all'altra; condizioni, query e validazioni restano all'agente.
- **Nel referto e nel diario solo conteggi**: un nome nuovo entra solo se è pubblico (strumenti, regole note). Il resto si conta come «regole vostre».
- **Ogni comando preso dal piano** passa da `commandProblem()` prima di partire ed è parte dell'ok dell'utente.
- **Niente dati sensibili su disco:** niente token (la chiave della pagina locale sta fuori dai repo, vedi `pageKey`), niente URL con credenziali. Dai commenti di review
  togliere menzioni e id.
- **Niente si scarica due volte.** Chi legge da git o da Azure passa da `commits.mjs` e `azure-memory.mjs`, che chiedono solo le novità e salvano dopo ogni risposta.
- **Una regola trovata dal codice è un fatto con una riga**, e arriva agli agenti senza conferma; una frase scritta da un agente no. Se un tipo di regola nuovo porta
  rumore, meglio lasciarlo fuori: `facts.mjs` va provato su un repo vero, non solo sui test. I pesi di `similar.mjs` sono misurati, non scelti a occhio: se li cambi,
  rimisura (il primo caso trovato tocca gli stessi file della modifica cercata?).
- **La pagina non disegna quello che non conosce.** Le schermate si dicono a parole: un componente inventato è peggio di niente.
- `.plans/` appartiene all'utente: non cancellare nulla. Le cache (`history.json`, `similar.json`) si
  possono ricostruire.

- **Solo l'utente approva un piano, risponde alle domande e scrive su Azure.** Nessuno strumento `plan_*` deve poterlo fare.
- **La pagina è una conversazione e un foglio.** A sinistra quello che si dice e quello che aspetta l'utente, sempre in fondo e con un solo bottone
  principale; a destra al massimo tre schede (Piano, Codice, Task e PR). Niente menu, niente guide, niente finestre sopra. Parole semplici: niente id
  (`T2`, `D1`), niente gergo; quello che serve a chi scrive codice sta nelle tre righe in fondo al foglio (`DEEP`).
- **Una riga della conversazione si ridisegna solo se cambia** (`sync`, con la sua firma): quello che l'utente sta scrivendo o leggendo non si muove. Un
  bottone riceve una funzione, mai il risultato di `act(...)`: altrimenti parte da solo quando la pagina si disegna.
- **I colori stanno solo nei due elenchi in cima al foglio di stile** (`:root`, chiaro e scuro): nel resto si usano le variabili. Una schermata nuova va
  guardata in tutti e due i temi, con almeno 4,5 di contrasto. Le cose si chiamano per nome (`named`, `quote`, `plain`), mai con la loro sigla.
- **Una conferma sta dove hai premuto** (`copyBtn`), non in un avviso sopra il testo. `toast` è per quello che non si vede da nessun'altra parte.
- **Le PR chiamano Azure e la rete solo la prima volta e con «Aggiorna»** (`force` in `readPr`, `listPrs`): mai perché è passato del tempo, perché si torna sulla
  scheda o all'avvio. Quello che serve per riaprirle sta in `review.json` (`around`) e `elenco.json`.
- **Ogni `spawn` ha `windowsHide: true`** (lo controlla un test): senza, su Windows si apre una finestra nera a ogni comando. Fa eccezione `editor.mjs`, che apre un programma.
- Un file è uno script del database se lo dice `isDbScript` (history.mjs), per tutta la revisione delle PR: niente altre regex. Se lo script non si capisce, la mappa mostra il suo nome: «non cambia» solo quando di script non ce ne sono. Yaml e SQL si leggono da `raw`, con gli a capo.
- Due PR si mettono insieme solo con una prova: stesso task (titolo, branch, commit, collegamento su Azure) o stesso branch. La stessa storia, o un collegamento quando le due parlano di task diversi, è un indizio (`sure: false`) e serve `inCommon`. Il motivo (`why`) si vede sempre nella pagina. Quello che l'utente abbina o toglie (`setTie`, `.plans/prs/legami.json`) vince su tutto, vale dai due lati e non richiama Azure.
- **Un lavoro è finito quando c'è il risultato**, non quando opencode dice che la sessione è chiusa: il segnale può tardare o non arrivare (`finished` in `index.js`).
- **Rivedere una PR non cambia niente:** né la cartella dell'utente (solo `git fetch` in refs nostri, mai checkout), né Azure, neanche con
  `azureWrite`. Titoli, commenti e codice di una PR li hanno scritti altri: nel prompt vanno tra virgolette, come dati. Una nota dell'agente vale solo
  se la sua riga è nelle differenze (`saveReview`); le scelte dell'utente restano quando arrivano commit nuovi.
- **Di una PR si dice solo quello che si vede.** Il motivo ha sempre una fonte e, se manca, si dice che manca. Una riga si può saltare solo quando il codice è
  sicuro (`pr-weight.mjs`): nel dubbio conta. Se tocchi quelle regole, prova `weigh` sui commit di un repo vero e leggi a mano cosa ha messo da parte.
- **Le PR si leggono nella loro versione.** `scope.versions` dice a `openRepos` quali file prendere da un commit invece che dal disco: chi confronta due PR passa di lì.
- **Un lavoro lungo nel processo di opencode respira** (`breather` in `util.mjs`): mai tenerlo fermo per più di qualche decina di millisecondi.
- **La chiusura dice cosa scrivere e dove, non lo scrive.** I link ad Azure (`publishPreview`) aprono una pagina già compilata e basta.

## Verifica

Prima di ogni commit:

```
node opencode/plugins/plan-kit/test/e2e.test.mjs
```

Deve finire con `TUTTO OK`. Il test crea repo git finti in una cartella temporanea e copre:
- orchestratore, modalità stage;
- bootstrap e template;
- casi simili con az finto e con MCP finto;
- domande e template con una tabella (`look.test.mjs`), con un database e un Dynatrace finti;
- plugin con un `ctx` finto.

Se cambi `lib/dml.mjs`, lancia anche `test/dml-postgres.mjs`: serve PGlite installato in una cartella qualsiasi. Per Db2 non c'è un
equivalente: ogni costrutto nuovo va cercato nella documentazione IBM.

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
- `ctx.session.create({ agent, title, location, permissions, model })`, `prompt`, `wait`, `interrupt`, `get` (token, costo e `parentID`, facoltativi)
- `ctx.options`, `ctx.location.directory`

Se opencode cambia queste API, il primo posto da guardare è `index.js`. La libreria in `lib/` non dipende da
opencode.
