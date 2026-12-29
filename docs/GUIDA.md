# plan-kit: guida

Planning interattivo prima di toccare il codice, pensato per un team Java (Spring, Liquibase) + React con
più microservizi.

Dai a opencode la richiesta, per esempio *"#4821 aggiungi il codice SAP alla scheda cliente, obbligatorio"*.
- Se è un caso ricorrente (**campo nuovo, obbligatorietà, alert, modale, valore di uno stato, colonna o filtro, calcolo, permesso**) il piano lo genera **un template, da codice**. L'agente estrae solo i parametri e aggiunge quello che il template non può sapere.
- Il piano lo apri in una **pagina HTML**: lo rivedi, lo correggi, approvi le poche scelte rischiose.
- Poi **un agente per repo** lavora sul posto, una voce alla volta. Un **controllo senza AI** verifica ogni voce appena l'agente dice "fatto", e fa un commit per voce.

```
/plan #4821 …  ─► template (codice) ─► plan.json ─► pagina: rispondi, approva, parte
                                                                                       │
   customer-service ◄── un agente, sul posto, voce dopo voce ──┐   in parallelo   ┌── web-portal
        │  "T1 fatta" → controllo → ✓ commit → "ecco T2"        │                  │
        │                       ✗ → "ecco solo l'errore"        └──────────────────┘
        ▼
   controllo finale per repo ─► branch minor/<id> con un commit per voce ─► rileggi, e scrive ticket e PR in bozza
```

Niente worktree, niente merge e niente PR tra agenti: in parallelo vanno solo repo diversi (BE e FE).
Una voce che dipende da un altro repo parte in una seconda ondata.

## Installazione

Vedi [CONFIGURAZIONE.md](CONFIGURAZIONE.md): `node installa.mjs <cartella dei repo>`, server MCP Azure DevOps,
modelli, permessi e problemi comuni. Per farlo fare a un agente: [PROMPT-SETUP.md](PROMPT-SETUP.md).

## Uso

Il comando è uno solo. Da solo mostra tutti i piani; il resto lo capisce da quello che scrivi.

| Scrivi | Cosa succede |
|---|---|
| `/plan #4821 aggiungi il codice SAP…` | Crea il piano (template o da zero) e ti dà l'indirizzo della pagina |
| `/plan perché il cliente 125 ha l'email vuota?` | Ti risponde, senza cambiare niente (vedi «Fare una domanda») |
| `/plan 4821` | Lo riapre, dal punto in cui è |
| `/plan` | La prima pagina: scrivi lì cosa ti serve, e trovi tutti i piani |
| `/plan pr` | Le PR aperte dei vostri repo: ne scegli una e la guardate insieme (vedi «Rivedere una PR aperta») |
| `/plan pr 1234`, o il link della PR | La apre e l'agente comincia subito a leggerla |
| `/plan 4821 <modifica a parole>` | Cambia il piano |
| `/plan calibra` | Una volta all'inizio: legge i repo e impara come lavora il team |

Il resto si fa dalla pagina. Per chi preferisce scrivere: `/plan 4821 esegui [T2,T3]`, `/plan 4821 stato`,
`/plan 4821 correggi T3 [nota]`, `/plan 4821 testi`, `/plan regole <argomento>`, `/plan legacy <Entità>`, `/plan impara`, `/plan drift [base]`, `/plan referto`.

## I template

| Template | Per | Parametri principali |
|---|---|---|
| `campo` | aggiungere un dato (DB → BE → FE) | entità, campo, etichetta, schermata, tipo, obbligatorio, univoco, chi lo vede/modifica, solo FE/solo BE |
| `obbligatorieta` | un campo diventa obbligatorio (sempre, solo per i nuovi dati, in una condizione) o facoltativo | record vuoti esistenti, cosa farne, altri client dell'API |
| `alert` | messaggio in pagina o toast | testo, condizione, tipo, dove, dato già in pagina o nuovo dal BE |
| `modale` | conferma, informativa o con form | cosa la apre, testi, effetto della conferma, API esistente/nuova, distruttiva |
| `stato` | un valore nuovo in uno stato, un tipo o una tendina | enum, valore, etichetta, chi lo imposta, cosa cambia per chi ce l'ha |
| `colonna` | una colonna o un filtro in un elenco, anche nell'export | schermata, campo, etichetta, ordinabile, nell'export |
| `calcolo` | una formula, una soglia o una percentuale che cambia | regola di oggi e nuova, da quando vale, cosa fare di quello già calcolato |
| `permesso` | un ruolo che può o non può più fare una cosa | ruolo, azione, schermata, nascosto o disattivato |

Tre di questi portano in pagina una tabella da controllare prima dell'ok:
- **stato: dove va scritto.** Tutti i posti che oggi elencano i valori (enum, `switch`, schema zod, tendine, traduzioni, vincoli del
  database), trovati dal codice e messi nei passi. A fine lavoro la ricerca si rifà: se il valore manca ancora da qualche parte
  la pagina dice dove. Mostra anche dove **già oggi** manca un valore vecchio.
- **calcolo: i casi.** Una tabella «ingresso, risultato oggi, risultato dopo». La correggi in pagina o la copi per Excel e la fai
  controllare al business. Ogni riga diventa un test. Senza almeno due casi non si approva.
- **permesso: chi può fare cosa.** Una griglia ruoli per azioni, con le caselle che cambiano colorate. Quella di oggi viene letta
  dagli endpoint; dove non c'è una regola nel codice l'agente lo dice invece di indovinare.

Ogni template porta già:
- criteri di accettazione e vincoli
- **contratti esatti** (DB, API, UI), voci con perimetro di file e comandi di verifica dal profilo dello stack
- test e prove
- una checklist "Da non dimenticare" (export, filtri, legacy, audit, altri client...)

**«Aggiungi un campo» parte da un campo simile.** Indica un campo dello stesso tipo che fa già lo stesso giro (per esempio la partita
IVA per il codice SAP): il codice ne copia le righe in entità, DTO, mapper, schema, form e testi, con il nome nuovo. L'agente le controlla,
prende quelle buone e scrive il resto: validazioni, condizioni, query e test non si copiano mai. Se non lo indichi, l'agente vede i nomi dei
candidati e sceglie lui. Le righe copiate passano dagli stessi controlli di tutte le altre.

Le **scelte standard sono già approvate** e compaiono come "Standard". Ti chiede di decidere solo quelle con
un rischio vero, per esempio:
- rendere obbligatorio un campo con dati già vuoti
- una richiesta API che diventa obbligatoria quando ci sono altri client
- una regola condizionale

I template sono file JSON in `.opencode/plugins/plan-kit/templates/`. Per crearne uno vostro o
correggerne uno, mettete la copia in `.plans/templates/` con lo stesso `id`: vince sulla versione del plugin.
Segnaposto `{{campo|snake}}`, `{{be.compile}}`, `{{fe.components.modal.name}}`; condizioni con `"if"`.
I testi che il template non può sapere restano tra `⟨ ⟩` e l'esecuzione non parte finché non li completi.

## Fare una domanda

Non tutto è una modifica. Se scrivi una domanda, la pagina dà una **risposta** e nel codice non cambia niente.

| Scrivi | Cosa trovi nella pagina |
|---|---|
| `/plan perché il cliente 125 ha l'email vuota?` | Il giro del dato dalla pagina alla colonna, cosa c'è nel database, chi scrive quel valore e quando |
| `/plan come funziona lo sconto cliente?` | La regola in parole semplici, con la riga di codice di ogni punto |
| `/plan regole Customer` | Tutte le regole che il codice ha su quell'argomento, senza AI |
| `/plan errore quando salvo un cliente` (o incolli lo stack trace) | Gli errori nei log di Dynatrace, la riga del vostro codice, l'ultima modifica di quella riga, i ticket simili |
| `/plan mi serve un elenco dei clienti attivi senza email` | La query, quante righe sono, e il bottone «Crea l'Excel» |
| `/plan la ricerca fatture è lenta` | Come il database legge le tabelle, quali indici ci sono, quale provare |

In fondo c'è **Prepara la modifica**: la risposta diventa un piano da approvare, come gli altri. Con un numero di ticket davanti
(`/plan #4821 perché…`) il piano nasce già collegato.

Il giro del dato, chi lo scrive, la riga dell'errore, i gruppi di errori e gli indici li trova il codice, non il modello. Per questo
costano poco, ma hanno dei limiti: chi scrive un valore viene cercato in Java, SQL e JPQL scritti nel codice. Un trigger viene segnalato, una
stored procedure o un altro sistema che scrive sulla stessa tabella no.

**Cosa vede il modello dei vostri dati.** Per «perché questo dato» riceve la forma del valore (`xxxxx@xxxx.xx`), non il valore; fanno
eccezione i codici che hanno almeno 20 righe uguali, come uno stato. Per gli elenchi riceve il numero di righe e due righe coperte. «Mostra il
valore», «Guarda le prime righe» e «Crea l'Excel» li legge la pagina dal database: li vedi tu, non passano dal modello e non restano nel piano.
Dai log vengono tolti email, numeri lunghi, codici fiscali, IBAN e token. Se scrivi tu un nome nella domanda, quello invece passa.

**L'Excel** si fa solo se il collegamento restituisce tutte le righe contate, fino a 100.000: un file con righe mancanti non viene creato.
Nel secondo foglio c'è cosa contiene, i filtri, quando è stato letto e la query. Gli zeri davanti ai codici restano.

**Query lente.** La query non viene lanciata: si chiede al database come la eseguirebbe (`EXPLAIN`, senza `ANALYZE`). Su Db2 il piano
di lettura non c'è, perché chiederlo scrive in una tabella: si vedono righe e indici. L'indice proposto è un'ipotesi da misurare in collaudo.

**Log.** Serve il server MCP di Dynatrace in opencode; senza, incolla lo stack trace. Le ricerche si pagano a GB letti: plan-kit mette
sempre un periodo e un tetto, **1 GB a ricerca** (si cambia, vedi CONFIGURAZIONE), e la pagina scrive quanti GB ha letto. Se il tetto ferma la
ricerca a metà la pagina lo dice: più preciso sei sull'orario, meno log deve leggere.

## Rivedere una PR aperta

È una cosa a parte dai piani: parte solo se la chiedi, con `/plan pr` o con «Rivedi una PR aperta» nella prima pagina. **Su Azure si legge e
basta**: i commenti li copi e li incolli tu.

**Azure si chiama solo quando lo dici tu.** L'elenco e le PR già aperte restano sul tuo PC (`.plans/prs`, mai nel commit): riaprire la
pagina, cambiare scheda o riavviare opencode non richiama nessuno. Le novità arrivano con «Aggiorna», in alto, che dice anche di quando
sono i dati. Azure viene chiamato da solo soltanto la prima volta che apri l'elenco o una PR.

**Lo stato lo cambi tu.** Premi la pillola dello stato, nella PR o nell'elenco: «Da guardare», «In corso», «Fatta». Vale solo in plan-kit, su
Azure non cambia niente. Una PR «Fatta» torna fra le altre se arrivano commit nuovi. Se sembra che stia ancora leggendo, da lì la fermi.

**La mappa** dice cosa succede in ogni file, prima con quello che vede il codice («aggiunge findBySap»), poi con le parole dell'agente. Le PR
dello stesso task negli altri repo hanno titolo, autore, quanto sono grandi e se i campi sono uguali dalle due parti.

L'elenco divide le PR in «Aspettano te», «Di altri» e «Le tue». Se apri una PR dall'elenco vedi subito il codice, senza usare token; l'agente la legge quando
premi **«Leggila»**. Con `/plan pr 1234` comincia da solo.

- **In breve.** È la prima cosa che vedi, senza usare token:
  - **perché** esiste, preso dalla descrizione, dal task o dai commit, sempre con la fonte. Se non l'ha scritto nessuno lo dice, e un bottone
    prepara la domanda per chi l'ha aperta;
  - **la mappa**: database, backend, API e frontend, con dentro colonne, campi, chiamate e file che cambiano, tutti cliccabili. Un pallino rosso o
    arancione dice dove c'è qualcosa da guardare. In arancione c'è **chi usa quello che cambia fuori da questa PR**; c'è anche l'altra PR dello stesso task;
  - **«Regge perché…»**, se la fai leggere all'agente: l'unico fatto da cui dipende la modifica, con la riga che lo dimostra. Se la riga non c'è,
    resta scritto «Non provato». Sotto, cosa ha controllato e va bene;
  - **da dove cominciare**: i file che contano di più, e quanti cambiano solo nomi, import o spazi;
  - **da dove parte il branch**: «Parte da main, 5 commit dopo il tag v2.3.0», «Parte dal tag v2.3.0», oppure da un altro branch. In quel caso c'è
    anche un avviso, perché con il merge arrivano pure quei commit;
  - **le altre PR dello stesso task**: i campi che combaciano e quelli no, e quale rilasciare prima;
  - **cosa era successo in lavori simili**: cosa vi avevano chiesto in review e cosa si era dovuto correggere dopo;
  - se fa quello che chiede il task, criterio per criterio, e cosa hanno già scritto i colleghi.
- **Codice.** I file sono nell'ordine in cui conviene leggerli: database, dati che viaggiano, logica, chiamate, schermate, test. In fondo quelli che
  cambiano solo nomi, import, commenti o spazi, e i generati. Clicchi un file e lo vedi con le note accanto alla loro riga; «Visto, avanti» (tasto `V`)
  lo segna e passa al prossimo. «Tutto il file» mostra anche quello che non cambia. In grigio le righe che non contano.
- **Chi lo usa, accanto alla riga.** «sapCode: usato in 4 punti, uno fuori da questa PR»: clicchi e vedi quali, con il link per aprirli.
- **Le note.** Ognuna è «Da sistemare», «Da chiedere» o «Un'idea», con la riga e il commento già scritto. **Tieni il commento** (`T`) o **Lascia stare**
  (`X`) e arriva la prossima; `N` le scorre.
- **Chiedi.** Scrivi nel campo, o clicca il numero di una riga per parlare di quella. «Tienilo come commento mio» lo aggiunge ai tuoi.
- **Commenti.** I testi che hai tenuto: li ritocchi, li copi uno per uno o tutti insieme, e un link apre la PR su Azure.
- **La stessa nota in due PR diventa una regola.** Se tieni un commento che avevi già tenuto in un'altra PR dello stesso repo, sotto compare «Fanne una
  regola Semgrep». L'agente la scrive una volta; plan-kit la lancia sul codice sbagliato di quelle PR (deve trovarlo) e su quello giusto (deve
  tacere), e conta quanti punti del repo segnalerebbe oggi. Se non regge non si salva. Poi scegli tu: **usarla sulle prossime PR**, dove segnala da
  sola e senza AI, o **copiarla nel repo**. Per provarla serve `semgrep` sul PC. Le regole stanno in `.plans/prs/regole.json`, solo da te.

Se arrivano commit nuovi la pagina lo dice: l'agente rilegge **solo le novità** e segna le note risolte. I file cambiati tornano da vedere, le tue
scelte restano.

**Cosa trova il codice, senza AI:** un changeset Liquibase già pubblicato che viene cambiato; una colonna nuova obbligatoria senza un valore di partenza; un campo o
una chiamata che spariscono, cambiano tipo o diventano obbligatori mentre qualcuno li usa ancora; conflitti rimasti, `.only`, `debugger`, test spenti, tolti o che controllano meno di prima, avvisi messi a
tacere (`eslint-disable`, `@ts-ignore`, `NOSONAR`), stampe, password scritte nel codice; molta logica nuova senza test; una regola di business confermata che cambia; un campo che non combacia tra il DTO
Java e lo schema zod; un branch che porta con sé i commit di un altro.

**Due PR insieme.** Le PR che vanno insieme si riconoscono dal numero del task (nel titolo, nel branch, nei messaggi dei commit), dai collegamenti su Azure o dal nome uguale del branch, e accanto c'è scritto perché. Stare sotto la stessa user story non basta: la PR compare solo se il codice tocca gli stessi campi o le stesse chiamate. L'ultima parola è tua: «Non c'entra» toglie una PR (si rimette da «Le altre PR»), «Abbina» ne aggiunge una dal numero o dal link. Vale da tutte e due le PR, resta sul tuo PC e su Azure non cambia niente. Se il numero del task non c'è da nessuna parte, una nota te lo dice con la domanda già pronta. Il
confronto legge i file **come sono nelle due PR**, non quelli sul tuo PC.

**Cosa non può sapere.** Git non scrive da dove nasce un branch: si ricava dai commit. Se un tag e main erano sullo stesso commit li dice tutti e due. Una
rinomina conta come tale solo se cambia anche dove il nome è dichiarato: nel dubbio la riga resta tra quelle da leggere.

**La tua cartella non si tocca.** Il codice della PR si scarica con `git fetch` in un posto a parte (`refs/plan-kit/pr/…`): branch, file e modifiche
in corso restano come sono. Per questo «Apri in IntelliJ» apre il file che hai sul PC, che può essere diverso da quello della PR. Per tutto quello che
le PR non toccano, la ricerca usa i repo come li hai adesso: se l'altro repo è vecchio, aggiornalo.

Le revisioni stanno in `.plans/prs/`, che si esclude da solo da git. Il codice di una PR chiusa si toglie dopo due settimane.

## Bootstrap sui vostri repo (`/plan calibra`)

Si lancia dalla cartella che contiene i repo (o da un repo). Fa tutto in un giro, e alla fine ti fa
**una sola domanda** per confermare.

**1. Scansione senza AI** di ogni repo:

| Cosa | BE (Java / Spring) | FE (React) |
|---|---|---|
| Build e controlli | Maven o Gradle (`mvnw.cmd` su Windows), moduli, Checkstyle, ArchUnit | npm, pnpm o yarn, `tsc`, ESLint, vitest o jest, Playwright o Cypress, Storybook |
| Struttura | package base, organizzazione per layer o per feature, entità, endpoint, ruoli usati nei `@PreAuthorize` | cartelle delle feature, rotte, client API, gestione dello stato, guard dei permessi |
| Stile | `@ControllerAdvice` e formato degli errori (`ProblemDetail`...), messaggi di validazione, suffisso dei DTO, MapStruct, Lombok, OpenAPI, Kafka/Rabbit | react-hook-form o formik, zod o yup, design system e componenti più usati, stile delle chiavi i18n |
| Database | master Liquibase, nome dei changeset (`YYYYMMDD-...`), autore | — |
| Test | librerie (JUnit, Mockito, Testcontainers...), suffissi | Testing Library, MSW... |
| Versioni | Spring Boot, Java, Liquibase, MapStruct | React, TypeScript, librerie dei form... |

E inoltre:
- **documenti**: README, `AGENTS.md`/`CLAUDE.md`, ADR, `docs/`, configurazioni di Checkstyle, Sonar ed ESLint, pipeline Azure
- **git**: convenzione dei commit (`AB#1234`, conventional commits), prefissi dei branch, organizzazione e progetto Azure DevOps dal remote

**2. L'agente legge solo i file chiave** che la scansione sceglie (documenti per agenti, ADR, un controller,
un DTO, un test, l'ultimo changeset, un form...). Ne ricava `.plans/team.json`:
- `common`: regole valide ovunque (lingua dei testi, commit, cosa non toccare)
- `be` e `fe`: convenzioni del singolo lato
- `glossary`: termini di dominio ↔ nomi nel codice ("codice SAP" = `sapCode`)
- `decisions`: decisioni già prese negli ADR; finiscono nel registro delle decisioni e nel controllo drift

I limiti sono fissi (righe brevi, massimo 15 comuni e 25 per lato): è un promemoria, non un manuale.
Ogni agente riceve **solo la parte comune e quella del suo lato**, più i termini del glossario che il piano
cita. Massimo circa 1.800 caratteri.

**3. Commit di esempio per ogni template**: cerca nella storia modifiche dello stesso tipo e mette prima le
**coppie BE + FE dello stesso ticket** (es. `AB#1201` nei due repo). L'esempio scelto arriva agli agenti come
schema da seguire (oggetto, file e diff breve).

**4. Extra dei template**: confronta i file toccati dall'esempio con quelli previsti dal template. Quello che
il template non copre, e che voi toccate sempre (la spec OpenAPI, i mock MSW...), diventa un extra: viene
aggiunto in automatico ai file consentiti della voce principale del repo in ogni piano futuro.

Le correzioni a mano vanno in `repos.<nome>.overrides` di `stack.json`: una nuova scansione non le tocca.
Quando cambiano le convenzioni `team.json` si può modificare a mano, oppure `/plan calibra` con una nota («/plan calibra: ora usiamo MapStruct»).

### Rilanciarla, o installare di nuovo

Reinstallare plan-kit cambia solo i suoi file: quello che ha imparato sta in `.plans`, e le risposte di Azure nella tua cartella utente
(`.plan-kit`), fuori dai repo. Quindi non si riscarica niente.

- `/plan calibra` quando è già tutto fatto chiede a git e ad Azure **solo le novità**, senza AI, e ti dice quante sono.
- Con un repo nuovo nella cartella guarda solo quello.
- Se il download si ferma a metà, la volta dopo riparte da lì.
- Lo storico si aggiorna anche da solo, a parte, quando fai una richiesta e l'ultima volta è stata più di 12 ore fa.
- Per rifare tutto da zero: `/plan calibra da capo`.

## Casi simili: come il team ha già fatto la stessa cosa

Lo storico è un indice dei cambiamenti passati, `.plans/history.json` (`plan_history` lo aggiorna):
- **git** (sempre): commit degli ultimi due anni di ogni repo, raggruppati per ticket (`AB#1201` nel BE e nel
  FE diventano un caso solo), con i file, i nomi e i testi che hanno toccato. Un commit si legge una volta sola;
- **Azure DevOps**: PR completate, titolo, descrizione e criteri del work item, **commenti di review**. Le PR senza ticket vengono
  collegate ai commit chiedendo ad Azure quale PR li contiene;
- **i piani plan-kit già fatti**: scelte, decisioni, voci fallite.

**Come trova quelli giusti.** Prima cerca i file di cui la richiesta parla: nel nome, nel codice e nelle etichette della pagina. Poi guarda chi li
ha già cambiati, e quanto il titolo dice le stesse cose. Le parole italiane trovano quelle inglesi del codice («cliente» trova `Customer`), con un piccolo
dizionario, il glossario del team e i vostri file di traduzione. Ogni caso dice quanto somiglia: **molto simile**, **simile in parte**, oppure
**stesso tipo di modifica** quando del tema non c'è altro. Se niente somiglia abbastanza lo dice, invece di riempire l'elenco.

**Cosa ne fa plan-kit**
- **«Dai lavori simili», nel piano.** Solo quello su cui c'è qualcosa da fare: cosa avevano toccato e qui manca (con «Aggiungilo al piano»), i
  file che cambiano quasi sempre insieme, cosa si era rotto subito dopo, cosa vi avevano chiesto in review.
- **L'elenco completo** sta in **Storia e token**, con il motivo della somiglianza e i link a task e PR. **«Utile»** e **«Non c'entra»** valgono per questo
  piano e per le richieste che gli somigliano.
- **Agli agenti.** L'architect segue come avete fatto lì e spiega le differenze. I commenti di review e le correzioni arrivate dopo vanno a chi scrive il
  codice in quel repo.
- **Nei template, con i numeri.** Se in almeno 3 modifiche dello stesso tipo avete toccato qualcosa che il
  template non prevede, il piano riceve una verifica: *"in 9 modifiche su 11 di questo tipo avete toccato anche
  l'export (es. CustomerExcelExport.java). Serve anche qui?"*. Quando mancano dei parametri, la domanda mostra
  le vostre scelte passate (*"obbligatorio solo da ora 5/6"*): è un suggerimento, non una risposta automatica.
- **Per `team.json`.** I commenti di review che tornano spesso sono regole non scritte: il bootstrap li propone.

**Da dove arrivano i dati di Azure.** Dallo stesso server MCP che hai in opencode, con il tuo accesso. La chiamata la fa il codice
di plan-kit, non l'agente: per questo in chat non la vedi, e non consuma token. Se in opencode c'è il server MCP Azure DevOps, plan-kit chiama i suoi
strumenti dall'interno dei propri: le risposte arrivano al codice del plugin e **non passano dal modello**.
Riconosce i nomi attuali del server Microsoft (`repo_pull_request`, `repo_pull_request_thread`,
`wit_work_item`, `search_workitem`) e quelli delle versioni precedenti (`repo_list_pull_requests_by_repo_or_project`,
`repo_list_pull_request_threads`, `wit_get_work_items_batch_by_ids`), con qualunque nome abbiate dato al server.
Senza MCP usa `az`; senza nessuno dei due resta git. Organizzazione e progetto arrivano dal remote git (anche Azure DevOps Server);
per correggerli: `repos.<nome>.overrides.azure = { "url": "...", "project": "...", "repo": "..." }` in `stack.json`.

## Le regole del dominio, trovate nel codice

Le regole di business quasi sempre ci sono già, sparse nel codice. plan-kit le legge **senza AI** e ognuna porta alla riga dov'è scritta:

| Dove | Esempio |
|---|---|
| Quello che il codice rifiuta, con la condizione | «Un cliente chiuso non si può modificare», quando `status = CLOSED`. Il testo viene preso anche da `messages.properties`, dalle traduzioni o dall'enum degli errori |
| Limiti | `MAX_SCONTO = 30`, `@Value("${giorni.max:60}")` |
| Passaggi di stato | da `DRAFT` si passa solo a `ACTIVE` o `CANCELLED` |
| Campi | `@NotBlank`, `@Size`, colonne obbligatorie o uniche, `CHECK`, schemi zod e yup, `rules` dei form |
| Database | `RAISE EXCEPTION`, `SIGNAL SQLSTATE`, vincoli Liquibase (PostgreSQL e Db2) |
| Pagina | pulsanti che in certi stati non si possono premere |
| Permessi, nomi dei test, commenti che dicono «solo se», regole Semgrep, ESLint e Checkstyle che avete già | |

**Nel piano** c'è «Regole che il codice ha già», con quelle che riguardano la modifica. Se lo stesso campo ha limiti diversi tra backend, pagina e database
lo dice: «Non coincide: massimo 100 nel backend, 80 nella pagina». Con **«Falla controllare sempre»** l'agente propone una regola Semgrep o ESLint. **«Non
c'entra»** la toglie da questo piano.

**Mentre lavora.** Le regole arrivano a chi scrive il codice. A ogni passo finito si confronta il prima e il dopo: se una regola è sparita o ha cambiato condizione,
l'agente deve rimetterla o spiegare perché. Tu lo leggi nel passo, in «Controllato» e nella descrizione della PR. Lo stesso confronto si fa **sulle PR aperte**.

**`/plan regole Customer`** apre una pagina con tutte quelle su una classe, una tabella o un argomento («regole chiusura contratto»), senza usare token. Se una non è
una regola, toglila da lì: non torna più, in nessun piano.

**Cosa non vede.** Una regola sparsa su molte righe, o un calcolo senza nomi chiari, da sola non si riconosce. Per quella c'è `/plan legacy Customer`: un agente legge i
punti rimasti e propone delle frasi, che valgono solo se le confermi.

## La pagina: a sinistra la conversazione, a destra il foglio

**A sinistra** c'è tutto quello che vi siete detti: la tua richiesta, cosa ha letto l'agente, le sue parole, le domande per te, i
passi mentre lavora. Quello che aspetta te sta sempre in fondo. Sotto c'è un campo solo: ci scrivi una domanda, una modifica, o una
correzione mentre lavora. **A destra** c'è il foglio, con al massimo tre schede: **Piano**, **Codice**, **Task e PR**. Si apre da sola
quella giusta. Trascina il bordo tra i due lati per dare più spazio a uno (doppio clic lo rimette a posto); le due frecce in alto a destra lasciano
solo il foglio, comode per leggere il codice. Il tema chiaro o scuro è quello di Windows.

**Da tastiera**: `1`, `2`, `3` scelgono una risposta, `Ctrl+Invio` approva, `C` indica un punto del foglio, `Esc` lascia stare.

**Aprirla senza passare da opencode, senza token.** Due modi:

- **Segnalibro.** Apri la prima pagina una volta con `/plan` e salvala nei preferiti (Ctrl+D). La pagina parte insieme a opencode, quindi il
  segnalibro funziona ogni volta che opencode è aperto, senza scrivere comandi. Ci sono i piani e, sotto, le PR. Vale finché la usi almeno
  una volta ogni due mesi. È solo tuo: contiene la chiave della pagina, non mandarlo a nessuno.
- **Icona.** `installa.mjs` crea `plan-kit.cmd` nella cartella dei repo: doppio clic e si apre il browser, **anche con opencode chiuso**. In quel
  caso vedi piani, storico e PR già aperte, ma non puoi fare domande né far partire agenti, e «Aggiorna» funziona solo con `az login`. Quando
  apri opencode, la stessa pagina si ricollega e torna completa. Da terminale: `node .opencode/plugins/plan-kit/bin/plan.mjs open` (o `open pr`).

**Si può partire da qui.** `/plan` senza altro apre la prima pagina, «Cosa ti serve oggi?»: scrivi la richiesta come la scriveresti in
opencode. Parte una sessione nuova, vedi cosa legge, e quando il piano è pronto la pagina ci passa da sola. Se manca qualcosa te lo chiede
lì. Sotto trovi i piani: quelli che aspettano te, quelli in corso, quelli già fatti. opencode deve restare aperto.

**1. Piano.** La **mappa** della modifica: database, backend, API e frontend, con i passi numerati dentro la parte che toccano. Quello che non cambia
resta vuoto. Un passo si apre con un clic: schizzo, file e controlli. Sotto, cosa cambia nelle schermate con un prima e un dopo (plan-kit non conosce i
vostri componenti, quindi non li disegna), cosa deve valere alla fine e chi usa quello che cambia, un pallino per ogni punto. Le scelte vere arrivano come
domande nella conversazione («Nei dati già salvati il codice manca. Cosa facciamo?»), con l'effetto di ogni risposta: ne premi una ed è
fatta. Se cambi risposta il piano si aggiorna da solo, senza AI, e tiene le modifiche fatte a mano; se una non può restare, compare tra le
cose da ricontrollare. **«Approva e parti»** si accende quando non resta niente da rispondere.

**2. Codice.** In alto la stessa mappa, che si colora mentre i passi vanno avanti; sotto i controlli e le modifiche del passo che scegli, riga per riga, mentre l'agente le scrive. Nella conversazione
racconta in parole semplici cosa fa e perché, i file che legge e i controlli uno per uno. Queste righe arrivano da opencode e non costano token;
costa solo la frase breve che l'agente scrive prima di agire. Il racconto resta sul tuo PC, in `activity/`. Se un passo si ferma, una scheda dice cosa
è successo e cosa puoi rispondere: per esempio «deve toccare un file non previsto. Lo aggiungo?». Dopo la risposta riparte da solo.
Mentre lavora puoi:
- **scrivergli**: il messaggio arriva all'agente che sta scrivendo il codice, che lo segue dal passo successivo del suo
  ragionamento. Non può allargare i file consentiti;
- **«Fermati dopo questo passo»**, per guardare e poi riprendere, o andare avanti con **«Solo il prossimo passo»**. Con
  più repo al lavoro, ognuno finisce il suo passo. Il quadrato nel campo lo ferma subito;
- farti **avvisare**: il titolo della scheda dice sempre se tocca a te; con «Avvisami quando tocca a me» arriva anche una
  notifica del browser (la pagina deve restare aperta).

Su un passo finito vedi le differenze vere del commit, con un collegamento per aprire il file: i Java in IntelliJ, il frontend in VS Code.
**«Annulla questo passo»** toglie le sue modifiche con un commit che le annulla, lo rimette in coda con una tua nota e segna
da rifare quelli che si basano su di lui. Se un altro passo ha cambiato le stesse righe ti dice quale annullare prima.

Se chiudi opencode la pagina lo dice e aspetta: quando lo riapri, se c'è un piano in corso, si ricollega da sola.

**«Annulla tutto»** riporta tutti i repo com'erano prima del piano: o tutti o nessuno. Lo fa con un commit che annulla gli
altri, quindi la storia resta e **«Rimetti tutto»** li fa tornare. Una copia delle modifiche finisce anche in `git stash`
(«piano 4821 annullato»): puoi riprenderla da IntelliJ o con `git stash apply`, anche su un altro branch. Se rimetti tutto, la copia sparisce. Prima ti mostra i file, repo per repo. Le tue modifiche
non si toccano: se sono negli stessi file, o se hai cambiato dopo le stesse righe, si ferma e ti dice dove. Su Azure non
manda niente, il database non lo tocca, e quello che è già unito in main non lo toglie. Da terminale: `undo <id>` fa vedere,
`undo <id> --yes` annulla, `redo <id>` rimette.

**3. Task e PR.** Cosa scrivere e dove, nell'ordine: vedi «Chiudere: task e PR». Quello che nessun test copre lo provi tu: nella conversazione c'è
l'elenco, con «Funziona» e «Non funziona».

**In fondo al foglio** ci sono dei riquadri che si aprono: **Regole nel codice** e **Lavori simili** (finché non approvi), **Dove si sente** (chi usa
quello che cambia, file delicati, controlli), **Codice** (scelte, accordi tra BE e FE, passi e cosa riceve ogni agente, prove, comandi) e **Storia**
(versioni, casi simili, token). Lì si
modifica tutto. Alcune note:
- **I campi combaciano?** (il contratto a specchio): lo schema zod che legge la risposta è il riferimento. Il controllo calcola cosa diventa in JSON
  ogni campo del DTO Java (tipi, enum, date, `@JsonProperty`, null) e dice se lo schema lo accetta, con la correzione da
  scrivere. Per i form guarda il contrario: se quello che lo schema lascia passare va bene al backend.
  - Le trappole che trova: `.optional()` non accetta `null`; `z.date()` rifiuta una data scritta come testo;
    `.datetime()` rifiuta un `LocalDateTime` senza fuso; un valore nuovo dell'enum Java; un campo che zod scarta in
    silenzio; `@NotBlank` che ferma chi salva ma non i record vecchi.
  - Abbina schema e DTO dal nome (`CustomerDto`, `customerSchema`) o dall'indirizzo della chiamata che lo schema legge.
    Il tipo TypeScript conta solo se per quel DTO non c'è uno schema.
  - Quello che non sa leggere (`z.preprocess`, schemi costruiti a runtime) lo lascia fuori: segnala differenze, non
    dimostra che non ce ne siano. Le differenze che c'erano già prima del piano stanno a parte.
- **Cerca un'altra regola nel codice**, in «File delicati e controlli»: scrivi un nome o un argomento. Lì ci sono anche le frasi proposte da
  `/plan legacy`, che arrivano agli agenti solo se premi «È una regola».
- **Token**: solo se la vostra versione di opencode li fornisce.

**L'ok.** Le tue modifiche dalla pagina lo mantengono. Se un agente cambia decisioni, contratti, criteri o perimetro,
il piano va riapprovato. Senza pagina: `plan.mjs answer <id> <domanda> <n>` e `plan.mjs approve <id>`.

## Il branch: patch, minor o major

Se sei su main, master, develop o release, il piano crea un branch per repo e il nome dice quanto cambia:

| | Quando |
|---|---|
| `patch/4821` | corregge, senza aggiungere niente |
| `minor/4821` | aggiunge qualcosa e chi usava quello che c'era continua a funzionare |
| `major/4821` | qualcuno si rompe: un contratto che rompe, una colonna tolta o rinominata, un campo che diventa obbligatorio per altri client |

Lo decide il codice, senza AI, guardando contratti, script e template del piano; sotto la mappa c'è il perché e con un clic lo
cambi. A lavoro finito guarda cosa è stato scritto davvero: se il branch si chiama `minor` ma un DTO ha perso un campo te lo
dice, e «Rinomina» sistema il nome (finché il branch non è su Azure). Il numero di versione in `pom.xml` e `package.json` non
viene toccato.

**Se per quel ticket c'è già un branch**, tuo o di un collega su Azure, prima di partire chiede: «Continua da lì» o «Fanne
uno nuovo». Un branch vecchio con lo stesso nome non viene mai riusato né sovrascritto.

## I lavori di prima

plan-kit si ricorda cosa ha cambiato ogni piano: passi, file, commit e scelte (`outcome.json`, da committare, così lo sanno
anche gli altri PC). Quando un piano nuovo tocca gli stessi file:

- la pagina li elenca in «Già toccati da», in arancio quelli non ancora chiusi;
- l'agente li riceve, con le scelte di allora, e sa che devono continuare a funzionare;
- a fine passo si guarda chi aveva scritto le righe tolte (`git blame`). Se erano di un altro piano l'agente deve rimetterle
  o dire perché; tu lo vedi nel passo, alla fine e nel testo della PR. Una riga che si allunga o si sposta non conta.

Conta solo il lavoro passato da plan-kit. Con `checkpoint: "stage"` non ci sono commit, quindi il controllo sulle righe non c'è.

## Dove si sente: chi usa quello che cambia

Per ogni contratto, componente, hook o classe che il piano tocca, plan-kit cerca **chi lo usa** in tutti i repo della
cartella, anche quelli fuori dal piano:
- **dal Java alla pagina**: DTO (anche dentro `Page<>`, liste o altri DTO) → endpoint Spring o JAX-RS → chiamate nel
  frontend (axios, fetch, RTK Query, client generati da OpenAPI) → hook → componenti → pagine con il loro indirizzo;
- **altri microservizi** che chiamano lo stesso endpoint (Feign, indirizzi nel codice Java);
- **un campo solo**: chi lo legge, chi lo scrive, dove sta in un form;
- **un componente React**: usato in un posto solo, o anche altrove.

Ogni punto è *nel piano*, *fuori dal piano*, *da controllare* (legame incerto) o *non cambia*. Per quelli fuori: «Va bene
così», oppure «Fai aggiungere al piano quelli che servono» e un agente propone la modifica, che applichi tu. L'agente che
scrive il piano fa già questo controllo da solo. I punti fuori avvisano, non bloccano l'ok.

**Nei repo grandi non blocca niente.** Gira in un processo a parte, senza AI. La prima volta legge tutti i file (circa 12
secondi per 17.500 file su due core), poi solo quelli cambiati (1-2 secondi). Ha un tempo massimo: se non basta mostra quello
che ha trovato, scrive che la ricerca non è completa e continua da sola. Finiti i passi si rifà sui file cambiati davvero.

**Limiti.** Legge il testo, non compila. Può non vedere indirizzi costruiti a pezzi, dati di tipo `any`, stato condiviso
(Redux) letto senza passare dalla chiamata, nomi composti a runtime. Segue solo i file che git conosce, fino a 800 KB. «Nessun
altro lo usa» lo dice solo se ha guardato tutto, ma resta un aiuto alla review, non una prova.

Senza pagina: `plan.mjs blast <id>`. In opencode: chiedi «chi usa CustomerDto.email?» e l'agente usa `plan_blast`.

**Gli assembler.** Per un DTO la ricerca guarda anche il lato Java: chi lo costruisce (setter, builder, costruttore, record,
MapStruct, copie per nome, query con `new …Dto(…)`) e chi ne legge i valori. Per ogni punto dice se il campo che cambia
viene riempito. Un assembler che non riempie un campo nuovo compila e passa i test, ma manda `null`: è il caso da non
perdere, e sotto c'è scritto quali classi lo usano. Dove il codice non basta per saperlo, il punto è «Da controllare».

## Correggere i dati nel database (bonifiche)

Scrivi per esempio `/plan bonifica le email dei clienti: spazi, maiuscole, virgole al posto del punto, valori finti come n/a`. L'agente
descrive **cosa non va e come si corregge**; gli script li scrive il codice, per **PostgreSQL** o per **Db2**. Se in opencode avete
un server MCP per il database, l'agente può guardare i dati con delle SELECT mentre analizza. Tutto il resto viene rifiutato: gli
script che correggono li lancia una persona.

1. **Conta.** Lo fa già l'agente quando scrive il piano; dalla pagina si rifà con «Conta adesso». La ricerca parte dal vostro MCP ma la
   legge il codice, non il modello: zero token, e le righe non escono. Se avete più collegamenti (collaudo e produzione) ti chiede
   quale. Senza MCP copi la ricerca, la lanci nel tuo programma e incolli il risultato.
2. **Guarda.** Quante righe per ogni regola, un esempio prima e dopo, e quelle che non si sanno correggere. Degli esempi resta solo
   la forma (`Xxxxx@XXXX.xx`): nel piano non finiscono dati delle persone.
3. **Approva.** Vale per queste regole: se un agente ne cambia una servono un nuovo ok e un nuovo conteggio.
4. **Lancia gli script**, in `.plans/<id>/dati`: `correggi`, poi `verifica`. Se serve, `torna-indietro`.

Cosa fa `correggi` per non fare danni: copia prima le righe in una tabella `bonifica_<piano>_…` con i valori vecchi; tocca solo quelle;
si ferma se sono più di quelle contate; alla fine ricontrolla e, se resta qualcosa di sbagliato, si ferma prima del commit.
Lanciato due volte, la seconda si ferma perché la tabella c'è già. `torna-indietro` non tocca le righe cambiate da altri nel frattempo.

- **Db2**: lancialo senza commit automatico, come scritto in cima al file. Se si ferma, il comando subito dopo deve essere
  `db2 rollback`: qualunque altro, con il commit automatico acceso, confermerebbe quello che è rimasto a metà.
- **Il conteggio vale per un database.** Per collaudo e produzione rifai la ricerca: il limite di righe cambia. La pagina scrive con
  quale collegamento ha contato.
- **Quello che l'agente legge con le sue SELECT va al modello**, come con ogni strumento MCP. Ha l'ordine di contare e raggruppare invece
  di leggere righe e dati personali, ma è un'istruzione, non un blocco. Se non deve vedere certi dati, toglieteli all'utente dell'MCP.
- La ricerca legge tutta la tabella una volta per regola: su tabelle molto grandi lanciala quando dà meno fastidio.
- Gli script per PostgreSQL sono provati su un PostgreSQL vero (`test/dml-postgres.mjs`). Quelli per Db2 seguono la documentazione IBM
  ma non sono mai stati eseguiti: **la prima volta provali in collaudo**, compreso `torna-indietro`.

Senza pagina: `plan.mjs data <id>`, e `plan.mjs data <id> B1 risultato.txt` per leggere il conteggio.

## Cosa fa ogni passo, in dieci righe

Nel piano ogni passo ha una frase e uno schizzo: di solito un prima e dopo, oppure chi
chiama chi. Per una pagina sono le righe vere del file che cambiano, mai un disegno di come apparirà. Lo stesso schizzo sta in cima al passo mentre l'agente lavora.

Li disegna un agente solo, tutti in una volta e in sola lettura, quando apri un piano completo e non ancora approvato. Usa la
skill `show-me` se in opencode c'è (vedi CONFIGURAZIONE), altrimenti le stesse forme con regole sue. Non blocca niente: puoi
approvare senza aspettarlo. Se cambi un passo ridisegna solo quello. «Ridisegna» li rifà tutti.

## Quanti token usa un piano

Il totale è sotto il campo dove scrivi. Premilo (o apri **Storia e token**) per vedere dove sono
andati: scrivere il piano, fare i passi, verifiche, correzioni, commenti, schizzi. Il totale c'è anche nell'elenco dei piani e in
`outcome.json`.

- Contano **tutte le sessioni** che plan-kit apre, i tentativi falliti e i sottoagenti. Della sessione in cui scrivi tu conta solo la
  parte da `/plan` in poi: se nella stessa chat fai altro, o passi a un altro ticket, quello non finisce qui.
- Prove, confronto con zod, blast radius e storico **non usano token**: li fa il codice.
- I numeri li dà opencode. Se non li fornisce la pagina lo dice. Il costo compare solo se il tuo provider ha un prezzo.

## Commenti: chiedi o cambia, dove vuoi

Quello che scrivi nel campo riguarda tutto il piano. Per parlare di un punto preciso: **seleziona le parole** nel foglio e premi «Chiedi di
questo», oppure premi **il mirino** accanto al campo (o il tasto `C`): il puntatore cambia e clicchi il punto. Scrivi e invia:
l'agente risponde nella conversazione, mentre scrive. Sul foglio resta un numero: premilo per tornare a quella risposta e continuare da lì.

- **Una domanda** («perché non per tutti?») riceve una risposta: l'agente conosce il punto cliccato e, se serve, legge
  il piano e il codice.
- **Una modifica** («rendilo facoltativo», «aggiungi un controllo sulla lunghezza») arriva come proposta sotto la
  risposta. Cambia il piano solo se premi **«Applica»**, e diventa una nuova versione.
- «Fatto, togli il segno dal foglio» leva il numero; le parole restano nella conversazione.

Puoi aprirne più di uno insieme: ognuno ricorda di cosa parlava. Funziona anche a lavoro in corso; su un piano
chiuso l'agente spiega ma non propone modifiche. Tutto resta nella conversazione e in
`comments.json` accanto al piano: committandolo li vedono anche i colleghi. La risposta usa il modello `guide`; se la
versione di opencode non trasmette il testo mentre viene scritto, arriva intero alla fine. Serve la pagina aperta da
opencode: senza, il commento si salva e la risposta la chiedi dopo.

## Chiudere: task e PR

Finiti i passi si apre **Task e PR**. **Di base plan-kit su Azure legge soltanto**: ti dà tutto pronto, scrivi tu. Sono tre cose, nell'ordine:

1. **Manda i branch su Azure.** Il comando da copiare per ogni repo. Quando premi «Li ho mandati» controlla che siano arrivati.
2. **Apri le PR.** Per ogni repo il titolo e la descrizione, ognuno con il suo «Copia»: cosa cambia, perché così, come è stato provato, cosa guardare in
   review, gli accordi tra backend e frontend. Ne vedi l'inizio, «Leggi tutto» lo apre; la copia prende sempre tutto. «Apri la pagina della PR» porta alla pagina di Azure con i due branch già scelti: incolli e crei tu.
3. **Scrivi nel task.** Il commento da incollare e il link al task: cosa funziona, cosa avete deciso, dove si trova. Lo stato lo cambi tu.

Si apre una cosa per volta: quando premi «Li ho mandati», «La PR è aperta» o «L'ho scritto» diventa una riga e si apre la successiva. I segni
restano nel tuo browser. Sotto c'è cosa è stato controllato, cosa dire a chi fa la review e quali schermate
riguardare. Se manca una prova i testi lo dicono («da provare»); quando la confermi si aggiornano. **«Chiudi il piano»** lo chiude, che
resta come scheda, con questi testi. Per un piano che corregge solo dei dati ci sono gli script e il commento per il task.

I link ad Azure nascono dal remote git; se organizzazione o progetto non sono quelli giusti, vedi `overrides.azure` in «Casi simili».

### Se volete che scriva lui

Vale solo se il team mette `"azureWrite": true` in `.plans/config.json`: allora in fondo compare «Scrivi su Azure».

Prima di scrivere, la pagina mostra i testi: il commento per il ticket e una PR per repo, con branch di partenza e di
arrivo. **«Scrivi su Azure»** poi, nell'ordine:
1. fa il push dei branch del piano (mai forzato);
2. apre una PR **in bozza** per repo, collegata al ticket;
3. aggiunge un commento al ticket, con i link alle PR.

Non cambia lo stato del ticket, non pubblica e non unisce le PR. Parte solo dal tuo clic, con i testi che hai appena
riletto: nessun agente può farlo. Se si ferma a metà ti dice cosa ha già fatto, e «Riprova» continua da lì.
Se esiste già una PR aperta da quel branch usa quella. Azure accetta 4000 caratteri: gli ultimi paragrafi restano nel
piano. Preferisci farlo a mano? I testi si copiano lo stesso, poi «L'ho fatto a mano».

## Col senno di poi

Un piano chiuso diventa una scheda di sola lettura: prima e dopo, cosa avevate deciso e scartato, prove, storia, link.
Quando la apri, plan-kit guarda nel branch di arrivo se altri commit hanno cambiato i file che realizzano una vostra
decisione. Se sì, chiede:
- **Vale ancora**: lo segna e non lo richiede finché il codice non cambia di nuovo;
- **Va aggiornata**: crea un piano nuovo (`4821-2`) che parte dalle decisioni di allora, e un agente lo completa.

Dice *che* il codice è cambiato, non se la regola è stata violata: quello lo giudichi tu. Vede i commit che il tuo
clone conosce, quindi dopo un `git fetch`.

## Fine esecuzione

Finite tutte le voci, partono da soli i test del piano (`tests` con un comando), uno alla volta. Un criterio con
un test rosso lascia il piano «Da guardare». Un criterio senza test resta «Da provare»: lo segni a mano.
Se gli e2e vogliono l'applicazione accesa, il comando deve avviarla (con Playwright: `webServer`); per non farli
partire: `"acceptance": false` in `.plans/config.json`. `test-results/` va nel `.gitignore` del repo.

L'esito finisce in `.plans/<id>/outcome.json`: **va committato**, perché il controllo drift su altri PC e in
pipeline si basa su quello.

## I controlli di un passo

Quando l'agente dice «fatto», partono **insieme** tutti i controlli che leggono soltanto (tipi, lint, test del frontend, Checkstyle); quelli che
usano la stessa cartella di build vanno in fila. L'agente riceve **tutti gli errori in una volta**, ridotti alla causa: file, riga, messaggio e la riga di
codice. Settanta errori uguali diventano uno con i suoi posti; di un test Spring che non parte arriva il bean che manca, non lo stack.
- Se un controllo non passa, gli altri hanno ancora 30 secondi; poi si rimandano al giro dopo («al prossimo giro» nella pagina).
- «Compila» subito prima dei test degli stessi moduli non parte due volte: lo fanno già i test.
- TypeScript rilegge solo quello che cambia: la sua memoria sta in `.plans/cache`. Un `tsconfig.json` che rimanda ad altri (come quello di Vite)
  da solo non controlla niente: plan-kit controlla quelli a cui rimanda.
- Se sul PC manca il comando (Maven, Java…), il passo si ferma subito e te lo dice, senza consumare tentativi.

**I test non si addolciscono.** plan-kit confronta i test con com'erano prima del passo, senza AI: un test tolto, spento o con meno verifiche non fa passare
il passo. Un test rinominato, spostato, o più test raccolti in uno con i casi vanno bene. Un avviso messo a tacere conta solo dopo che un controllo è
già fallito; altrimenti resta scritto sul passo. Se la richiesta toglie davvero quel comportamento, quando il passo si ferma scegli «Va bene, i test cambiano».

**Un bug si mostra prima di correggerlo.** Se il passo ha `"redFirst": true` l'agente manda prima solo il test; plan-kit lo lancia sul codice di oggi e la
correzione parte solo se fallisce per il motivo giusto (un test che non compila non vale). Sul passo resta «Il test falliva → Ora passa», e quel
test non si può svuotare dopo. L'architetto lo mette solo quando il test è semplice. Se il test passa già, forse la causa è un'altra: decidi tu.

**Due tentativi fermati dallo stesso motivo.** Prima del terzo l'agente deve dire cosa dava per scontato e cosa ha visto controllandolo. Sulla pagina
sono due riquadri: «Dava per scontato» e «Invece».

## Quando una voce fallisce

Una voce dichiarata fatta senza nessun file modificato fallisce. Se deve solo verificare qualcosa: `"verifyOnly": true`.

| Motivo | Cosa succede prima di fermarsi |
|---|---|
| File fuori dal perimetro della voce | L'agente riceve solo l'elenco dei file da sistemare e riprova |
| Comando di verifica fallito | L'agente riceve tutti gli errori insieme, già puliti, e riprova |
| Regole di dominio violate | Come sopra, con le violazioni Semgrep |
| Test tolti, spenti o alleggeriti | L'agente li deve rimettere; dopo i tentativi decidi tu |
| Il test non mostra il bug | L'agente cerca un altro test o un'altra causa; dopo i tentativi decidi tu |
| Tutti i tentativi falliti | Con `models.escalate`, una **sessione nuova con il modello più forte** riprova solo quella voce |
| Contratto che non regge | L'agente si ferma (**bloccata**) e propone il nuovo testo del contratto |

Il lavoro di una voce fallita, bloccata o interrotta va in uno **stash con nome** (`git stash list`), così il repo
resta pulito per le voci successive. Quando la voce riparte **il lavoro torna al suo posto** e l'agente continua da lì.
«Ricomincia da capo» riparte invece da zero (lo stash resta). Le voci che non dipendono da quella continuano.

## Quando il lavoro si interrompe

**Riparte da dove era, con lo stesso agente.** «Riprova» e «Riprendi» continuano la conversazione di prima: l'agente ritrova
i suoi file e riceve solo cosa è andato storto, la tua nota e cosa hanno cambiato altri nel frattempo. Non rilegge il piano né
i file che conosce già. Si apre una conversazione nuova solo se quella di prima non c'è più, se il passo è cambiato, se si è
già fermata due volte, dopo `rollAfter` passi o se premi «Ricomincia da capo».

- **L'agente finisce ma non lo dice** (sessione caduta, limite di passi): plan-kit glielo chiede una volta, poi fa decidere
  i controlli. Se passano, la voce è fatta e si va avanti. Senza comandi di controllo la voce resta da guardare.
- **opencode chiuso a metà:** riaprendolo la pagina dice «Il lavoro si è interrotto a metà». Le voci finite restano, quella
  a metà riprende dai file rimasti. Oppure scrivi `/plan 4821 riprendi`.
- **Finisci tu una voce** in una sessione qualsiasi: chiedi all'agente di chiamare `plan_report` con piano e voce. Passa gli
  stessi controlli, viene committata e il resto riparte.
- **Modifiche tue nel repo:** se sono fuori dai file del piano il lavoro parte e non le tocca. Se sono in mezzo scegli:
  «Mettile da parte e parti» (la pagina ti dà il comando per riprenderle) o «Tienile: fanno parte del lavoro».
- **Modifichi un file mentre l'agente lavora:** se non è tra quelli della voce resta dov'è, fuori dal commit, e la pagina
  te lo dice. Se è tra quelli della voce le due modifiche non si distinguono: finiscono insieme nel commit.
- **Due piani sullo stesso repo:** il secondo aspetta il primo, poi parte dal ramo di partenza e non dal suo lavoro.

Dalla scheda in «Segui», o dai dettagli del passo, puoi:
1. **Modificare la voce**: istruzioni, file consentiti, comandi, dipendenze.
2. **Chiedere la correzione all'agente**: propone la modifica più piccola, tu la applichi.
3. **Riprovare** con una nota per l'agente.
4. **Saltarla.**

«Riprendi» fa ripartire **solo ciò che è cambiato**: ogni voce ha un hash del suo pacchetto, quindi se cambi
un contratto ripartono le voci che lo usano e nient'altro.

## Perché è veloce e consuma pochi token

- **Codice al posto dell'AI** per tutto ciò che non richiede giudizio: piano dai template, validazione,
  ordine delle voci, controlli, commit, HTML, riconciliazione, drift.
- **Una sessione per repo**: il contesto comune (vincoli, decisioni, contratti, convenzioni, versioni, esempio del team)
  arriva una volta, poi solo il passo della voce corrente (100-200 token).
- **I file in breve**: ogni passo arriva con lo scheletro dei suoi file (dichiarazioni e numeri di riga). L'agente chiede solo le parti che gli
  servono, da più file in una volta (`plan_file`). Su modifiche vere di progetti pubblici si legge un quarto dei token in Java, metà in React.
- **Un passo, una chiamata**: le modifiche viaggiano dentro il report. Entrano solo nei file del passo, il testo da cambiare deve esserci una volta sola,
  fine riga e codifica del file restano quelle.
- **Il controllo dentro la risposta**: appena l'agente dice "T2 fatta", il controllo parte e la risposta è
  già la voce successiva o l'errore. Nessun giro in più.
- **Controlli solo sui file toccati**: `{tsFiles}`, `{javaTests}`, `{modules}` nei comandi, quindi
  `eslint`/`vitest related`/`-Dtest=` girano solo su quello che è cambiato. La build completa gira una volta
  a fine repo (`finalChecks`).
- **Sessione nuova ogni N voci** (`rollAfter`, default 6): il contesto non si allunga all'infinito, che
  distrae il modello e costa di più.
- **Modello economico di default, quello forte solo dove serve** (`models.worker` / `models.escalate`).
- **Ogni agente vede solo i suoi strumenti.** Prima ogni sessione di opencode, anche quelle che non usano i piani, si portava dietro la
  descrizione di tutti gli strumenti di plan-kit: circa 3.600 token. Ora chi scrive codice ne vede due (circa 640 token), chi verifica tre, e
  le altre chat tre (circa 500) finché non usano `/plan`. Sono stime a 3,6 caratteri per token.
- **Istruzioni a pezzi.** Quelle di chi scrive il piano sono scese da circa 3.400 a 1.200 token: il formato completo si carica solo quando
  nessun template va bene.
- **Ripresa mirata**, cache dei controlli, letture del piano a pezzi, work item compatti.

### Il referto

`/plan referto`, o il link in fondo alla pagina iniziale, mostra come sta andando: dove vanno i token, cosa riempie la memoria degli agenti, quali
controlli non passano e quanto durano, gli errori di plan-kit. **Solo numeri**: niente codice, nomi di file, repo, persone, ticket o dati; le regole con un nome
vostro sono contate insieme. Resta sul PC. «Copia il referto» serve se vuoi mandarlo a chi cura plan-kit: leggilo prima, è fatto per quello.

## Opzioni

In `.plans/config.json` (oppure come `options` del plugin nella configurazione di opencode):

```json
{
  "parallel": 3,
  "maxAttempts": 3,
  "rollAfter": 6,
  "branch": "auto",
  "branchPattern": "{tipo}/{id}",
  "checkpoint": "commit",
  "port": 7420,
  "models": {
    "worker": "anthropic/claude-sonnet-5-5",
    "escalate": "anthropic/claude-opus-5-5",
    "checker": "anthropic/claude-haiku-5-5",
    "fixer": "anthropic/claude-sonnet-5-5",
    "guide": "anthropic/claude-haiku-5-5"
  }
}
```

- `branch`:
  - `auto` (su main, master, develop o release* crea `patch|minor|major/<id>`, altrimenti resta sul branch corrente)
  - `current`
  - un nome tipo `"feature/PLAN-{id}"`
- `checkpoint`: `commit` (un commit per voce, potete fare squash) oppure `stage` (solo `git add`, niente commit).

## File

```
.plans/stack.json             profilo dello stack (scansione + correzioni + commit di esempio + extra)
.plans/team.json              convenzioni del team, glossario, decisioni già prese
.plans/history.json           indice dei casi passati (cache, da non committare)
.plans/<id>/outcome.json      esito e file toccati (da committare: serve al drift)
.plans/<id>/dati/             script per correggere i dati (si riscrivono da soli)
.plans/<id>/closing/          testi per PR e work item
.plans/<id>/shots/            immagini dei test
.plans/business-rules.json    regole confermate o tolte da voi (da tenere)
.plans/similar-votes.json     «Utile» e «Non c'entra» sui casi simili (da tenere)
.plans/<id>/blast.json        chi usa quello che cambia (si ricostruisce)
.plans/prs/                   le revisioni delle PR aperte (tue, non si committano)
.plans/cache/                 commit già letti, indice dei file, regole trovate (si ricostruisce)
.plans/<id>/similar.json      casi simili di un piano (pagina e agenti)
.plans/<id>/domain.json       regole del codice che riguardano il piano (si ricostruisce)
~/.plan-kit/azure-*.json      quello che Azure ha già risposto, uno per progetto
.plans/templates/*.json       template del team (facoltativi)
.plans/<id>/plan.json         piano corrente
.plans/<id>/versions/vN.json  ogni versione, mai modificata
.plans/<id>/comments.json     commenti sulla pagina e risposte
.plans/<id>/activity/         il racconto di ogni passo (non committarlo)
.plans/<id>/state.json        stato a runtime
.plans/<id>/runs/*.json       log di ogni agente o controllo
.plans/<id>/proposals/*.json  modifiche proposte dagli agenti
.plans/<id>/plan.html         copia statica, si apre anche senza runner
```

## Drift in CI (Azure Pipelines)

`esempio/azure-pipelines.plan-drift.yml` commenta ogni PR con le decisioni approvate che tocca, senza AI.
Con `--fail-on-touch` la pipeline fallisce.

## CLI (senza AI)

```
node .opencode/plugins/plan-kit/bin/plan.mjs <comando>
  templates | new <template> <id> --param k=v … | scan [--save] | example <repo> <sha> | team [be|fe]
  history [--no-azure] | similar <id> | similar --text "…" [--kind campo] | rules <Entità> | stats <tipo>
  validate | status | render | packet <id> <voce> [--shared] | check | test <id> <test>
  answer <id> <domanda> <n> [--value x] | approve <id> | patch <id> feedback.json | todo <id> <voce> retry|skip | rules-export | blast <id> | data <id> [B1 file] | drift | registry | serve
```

## Cosa verificare alla prima prova

Il plugin è scritto sull'API plugin V2 di opencode (`@opencode/plugin` 2.6.6). È testato con un contesto
opencode simulato. Il test end-to-end copre:
- git vero, controlli, commit, stash, escalation, ondate, ripresa
- interruzioni, riavvio, modifiche dell'utente, due piani sullo stesso repo, una copia del plugin per cartella
- template, bootstrap (convenzioni, git e Azure, esempi accoppiati per ticket, extra, conoscenza del team)
- server e HTML

**Non** l'ho fatto girare dentro un opencode reale. Alla prima prova controlla questi punti:
- **Durata dei tool:** quando l'agente chiama `plan_report`, il controllo gira dentro lo strumento. Se
  opencode ha un limite di durata per gli strumenti, tieni i comandi «fatto quando» veloci (file toccati) e
  sposta quelli lenti in `finalChecks`.
- **Permessi di sessione:** il formato dei permessi `edit` per sessione. Il controllo verifica comunque il
  perimetro di ogni voce.
- **Comandi su Windows:** i comandi «fatto quando» devono funzionare nella shell del tuo sistema. Su Windows
  la calibrazione usa `mvnw.cmd`.
- **Bootstrap su repo grandi:** la scansione legge al massimo 6.000 file per repo e cerca gli esempi negli
  ultimi due anni. Se una convenzione esce sbagliata, correggila in `overrides` o in `team.json`.
- **MCP Azure DevOps:** plan-kit chiama gli strumenti del server (elenco PR, commenti, work item, ricerca; e, solo
  dal bottone della pagina, creazione di PR e commento) direttamente dal proprio codice. Così non passano dal modello, ma non mostrano nemmeno le
  richieste di permesso che opencode mostra al modello. Se un nome o un parametro del vostro server è diverso,
  `plan_history` lo scrive tra gli errori e passa ad `az`.
