# Configurare plan-kit con opencode

## Requisiti

| Cosa | Perché | Come verificare |
|---|---|---|
| **opencode 2** | plan-kit usa l'API dei plugin V2 (in beta). Con opencode 1.x il plugin non si carica | `opencode --version` |
| Node 20 o più recente | il plugin e gli script sono JavaScript senza dipendenze | `node --version` |
| git | branch, commit per voce, storico | `git --version` |
| Server MCP Azure DevOps in opencode | work item, PR, commenti di review, ricerca. Consigliato | vedi sotto |
| Server MCP del database (PostgreSQL, Db2) | valori, elenchi in Excel, query lente, conteggi delle bonifiche. Facoltativo, **con un utente di sola lettura** | vedi `database` nella sezione 4 |
| Server MCP di Dynatrace | errori nei log. Facoltativo, con un token di sola lettura | vedi `logs` nella sezione 4 |
| Azure CLI (`az`) con estensione `azure-devops` | riserva se l'MCP manca, e per la CLI di plan-kit fuori da opencode. Facoltativo | `az account show` |
| `semgrep` | regole di dominio nel controllo delle voci, e prova delle regole nate dalle PR. Facoltativo | `semgrep --version` |

## 1. Dove va installato

plan-kit lavora su **tutti i repo insieme** (BE e FE), quindi opencode va aperto dalla **cartella che li contiene**:

```
C:\lavoro\billing\              ← aprite opencode da qui
  .opencode\                    ← creata da installa.mjs
    agents\  commands\  plugins\plan-kit\
  .plans\                       ← creata da plan-kit: piani, stack, convenzioni, storico
  customer-service\             ← repo BE
  web-portal\                   ← repo FE
```

## 2. Installazione e aggiornamento

```
git clone https://github.com/HydroxZ/plan-review.git
cd plan-review
node installa.mjs C:\lavoro\billing
```

Lo script copia `opencode\` in `C:\lavoro\billing\.opencode\`. Aggiunge o aggiorna solo i file di plan-kit,
non cancella nulla e non tocca `opencode.json`. Poi controlla Node, git, versione di opencode, repo e MCP, e
segnala cosa manca.

Per aggiornare: `git pull` in `plan-review` e di nuovo `node installa.mjs C:\lavoro\billing`. I dati in
`.plans\` restano.

A mano: copia la cartella `opencode` dentro `C:\lavoro\billing` e rinominala `.opencode`.

opencode carica da solo i plugin in `.opencode\plugins\`. plan-kit non ha dipendenze npm: non serve
`npm install`.

## 3. Server MCP Azure DevOps

plan-kit usa il server MCP già configurato in opencode: **non serve configurare niente di nuovo**. Il nome
che gli avete dato non conta. Contano due cose.

**Deve essere visibile dalla cartella dei repo.** Se il server è configurato nell'`opencode.json` di un singolo
repo, aprendo opencode da `C:\lavoro\billing` non c'è. Mettilo nella configurazione globale di opencode,
oppure in `C:\lavoro\billing\opencode.json`. Esempio con il server ufficiale Microsoft, nel formato di opencode 2:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "azure-devops": {
        "type": "local",
        "command": ["npx", "-y", "@azure-devops/mcp", "NOME-ORGANIZZAZIONE", "-d", "core", "work-items", "repositories", "search"]
      }
    }
  }
}
```

Se avete già una configurazione funzionante (autenticazione compresa), copiate quella e non questa.

**Deve avere i domini giusti.** Se il server parte con `-d`, servono almeno `core`, `work-items`,
`repositories` e `search`. Senza `-d` li carica tutti.

Cosa usa plan-kit per leggere:

| Serve per | Strumento (nomi attuali) | Nomi delle versioni precedenti |
|---|---|---|
| PR completate di un repo | `repo_pull_request` (list) | `repo_list_pull_requests_by_repo_or_project` |
| quale PR contiene un commit | `repo_pull_request` (list_by_commits) | `repo_list_pull_requests_by_commits` |
| commenti di review | `repo_pull_request_thread` (list) | `repo_list_pull_request_threads` |
| PR aperte, la descrizione e i commenti di una (`/plan pr`) | `repo_pull_request` (list, get), `repo_pull_request_thread` (list) | `repo_get_pull_request_by_id` e i due qui sopra |
| work item | `wit_work_item` (get, get_batch) | `wit_get_work_item`, `wit_get_work_items_batch_by_ids` |
| ricerca testuale dei work item | `search_workitem` | |

Per scrivere non serve niente: **di base la scrittura è spenta**. Solo con `"azureWrite": true` in `.plans/config.json`, e
solo quando premi «Scrivi su Azure» nella pagina, usa anche:

| Serve per | Strumento (nomi attuali) | Nomi delle versioni precedenti |
|---|---|---|
| aprire la PR in bozza | `repo_pull_request_write` (create) | `repo_create_pull_request` |
| commentare il ticket | `wit_work_item_comment_write` (add) | `wit_add_work_item_comment` |

Il login del server deve poter creare PR e commentare i work item. Il push usa le credenziali git del PC. Se l'MCP non
ha questi strumenti plan-kit usa `az`; senza nessuno dei due restano i testi da copiare.

Le PR aperte non si scrivono mai, neanche con `azureWrite`: i commenti sono testi da copiare. Per scaricarne il codice serve che `git fetch` funzioni
nel repo; se chiede una password, lancialo una volta dal terminale.

plan-kit chiama questi strumenti **dal proprio codice**, all'interno dei suoi strumenti `plan_history`,
`plan_similar`, `plan_from_template` e `plan_workitem`. Le risposte di Azure arrivano al plugin e **non passano
dal modello**: niente token. Per questo non compaiono le richieste di permesso che opencode mostra al modello.

Organizzazione, progetto e repo Azure vengono letti dal remote git di ogni repo (anche Azure DevOps Server).
Se il remote non basta, correggi in `.plans\stack.json`:

```json
{ "repos": { "legacy-app": { "overrides": { "azure": { "url": "https://tfs.azienda.it/tfs/Collection", "project": "Billing", "repo": "legacy-app" } } } } }
```

Senza MCP plan-kit prova `az`; senza nessuno dei due usa solo git.

## 4. Modelli e opzioni: `.plans\config.json`

Senza questo file tutti gli agenti usano il modello predefinito di opencode. Con questo file scegli un
modello per ruolo. Scrivi i nomi come li vedi nel selettore dei modelli di opencode, nella forma
`provider/modello`:

```json
{
  "models": {
    "worker":   "provider/modello-medio",
    "escalate": "provider/modello-forte",
    "checker":  "provider/modello-economico",
    "fixer":    "provider/modello-medio",
    "guide":    "provider/modello-economico",
    "reviewer": "provider/modello-forte"
  },
  "parallel": 3,
  "maxAttempts": 3,
  "rollAfter": 6,
  "branch": "auto",
  "branchPattern": "{tipo}/{id}",
  "checkpoint": "commit",
  "port": 7420
}
```

| Agente | Cosa fa | Modello consigliato |
|---|---|---|
| `plan-architect` | scrive e modifica i piani. Non tocca il codice | quello della sessione (lo scegli tu in opencode) |
| `worker` (`plan-worker`) | scrive il codice di un repo, una voce alla volta | medio |
| `escalate` | riprova una voce che ha fallito due volte | forte |
| `checker` (`plan-checker`) | verifica un'affermazione, un test, una regola. Sola lettura | economico |
| `fixer` (`plan-fixer`) | propone come correggere il piano quando una voce fallisce. Sola lettura | medio |
| `guide` (`plan-guide`) | risponde ai commenti sulla pagina e prepara le modifiche che chiedi. Sola lettura | economico; medio se le proposte non ti convincono |
| `reviewer` (`plan-reviewer`) | legge una PR aperta e risponde alle domande su quella (`/plan pr`). Sola lettura | forte: gli errori veri li vede meglio. Senza, usa quello di `checker` |

Altre opzioni:
- `parallel`: quanti repo in parallelo.
- `maxAttempts`: tentativi per voce prima di fermarsi. Una modifica scritta male (testo non trovato) non conta come tentativo.
- `rollAfter`: dopo quante voci un agente passa la mano a una sessione nuova, per non accumulare contesto.
- `branch`:
  - `auto`: su main, master, develop o release* crea il branch del piano, altrimenti resta sul branch corrente;
  - `current`: resta sul branch corrente;
  - un nome fisso, per esempio `"feature/PLAN-{id}"`.
- `branchPattern`: il nome del branch del piano. `{tipo}` diventa `patch`, `minor` o `major` secondo cosa tocca il piano in quel repo, `{id}` è il numero. Per tenere il nome di prima: `"feature/{id}"`.
- `checkpoint`: `commit` (un commit per voce) oppure `stage` (solo `git add`).
- `acceptance`: `true` lancia i test del piano a fine esecuzione, `false` li lascia al bottone.
- `port`: porta della pagina HTML live.
- `sketches`: `false` per non disegnare i passi da solo (resta il bottone «Disegna i passi»). Di base è acceso e usa un agente
  per piano. Il modello si sceglie con `models.sketch`, altrimenti vale quello di `models.guide`.
  - Per disegni migliori aggiungi la skill **show-me** di HumanLayer, che è facoltativa: `npx skills add humanlayer/skills --skill
    show-me`, oppure copia la sua cartella in `.opencode/skills/show-me/`. È codice di terzi: leggi il `SKILL.md` prima.
- `editor`: dove si aprono i file dalla pagina. Di base **Java in IntelliJ e frontend in VS Code**: decide il tipo di file, e
  per gli altri (yaml, sql, json…) il repo. Si cambia con `{ "be": "idea", "fe": "vscode" }`, oppure un nome solo per tutto.
  Valori: `idea`, `vscode`, `vscode-insiders`, `cursor`.
- `ideaPath`: dov'è IntelliJ, solo se non viene trovato da solo (PATH, Toolbox, cartelle di installazione). Per esempio
  `"C:/Program Files/JetBrains/IntelliJ IDEA/bin/idea64.exe"`.
- `database`: quale server MCP usare per leggere il database (bonifiche, valori, elenchi, query lente), se ne avete più d'uno o se plan-kit non lo riconosce dal
  nome. Per esempio `{ "postgres": "pg_collaudo", "db2": "db2_read" }`: basta una parte del nome dello strumento. Senza, li trova da
  solo e se sono più di uno chiede. Meglio indicare il collaudo.
- `logs`: gli errori da Dynatrace. Per esempio `{ "via": "dynatrace", "maxGB": 1 }`.
  - `maxGB` è il tetto di dati letti per ogni ricerca: **di base 1 GB**, solo numeri interi, al massimo 50. Dynatrace fa pagare le ricerche nei
    log a GB letti. Una query senza un periodo o sopra il tetto viene rifiutata, anche se la scrive un agente di plan-kit.
  - Con 1 GB, su log grandi, la ricerca può fermarsi prima di aver letto tutto il periodo: la pagina lo scrive. Di solito basta un periodo più
    corto («errore sul salvataggio verso le 9 di stamattina»); altrimenti alza `maxGB`.
  - Il tetto vale per ogni ricerca, non per tutta la giornata, e solo per gli agenti di plan-kit. Per limitare anche le altre chat, con il server
    locale c'è la variabile `DT_GRAIL_QUERY_BUDGET_GB` (GB per sessione, di base 1000).
  - `via` serve solo se avete più collegamenti o se lo strumento ha un nome insolito. Di base plan-kit cerca `execute_dql`. Se non lo trova,
    guarda il nome nell'elenco degli strumenti MCP di opencode e scrivilo qui.
  - Il server locale `@dynatrace-oss/dynatrace-mcp-server` è segnato come superato dagli autori, che indicano quello remoto di Dynatrace. Date al
    token solo i permessi di lettura dei log.
- `tools`: `"all"` fa vedere a ogni agente tutti gli strumenti di plan-kit, come prima. Serve solo se un agente dice che gli manca uno
  strumento; costa circa 3.500 token in più per sessione.
- `blast`: la ricerca «Dove si sente». `false` la spegne; `{ "timeout": 180 }` cambia il tempo massimo in secondi (90).

Le stesse opzioni si possono passare come `options` del plugin in `opencode.json`. Se ci sono entrambe, vince
`.plans\config.json`.

## 5. Permessi degli agenti

Sono già nei file in `.opencode\agents\`:
- `plan-architect`, `plan-checker`, `plan-fixer` e `plan-guide` **non modificano file**. Possono solo leggere
  e lanciare i comandi di lettura e di test elencati.
- `plan-reviewer` legge una PR e basta: niente comandi, niente modifiche, niente scritture su Azure. Le sue note arrivano solo sulla tua pagina.
- `plan-worker` può modificare **solo i file della voce** su cui lavora: il plugin lo limita a ogni sessione.
  Non può fare commit, push, checkout, reset, rebase, merge o stash: i commit li fa plan-kit dopo il
  controllo.
- Le modifiche tue già presenti in un repo non vengono toccate né committate. Se sono in file che il piano deve
  cambiare, la pagina ti chiede cosa farne.

In più, il plugin controlla ogni richiesta di permesso dei propri agenti e rifiuta, qualunque cosa dica il prompt:
- gli strumenti MCP che scrivono (Azure DevOps o altri);
- i programmi che aprono un database (`psql`, `db2`, `clpplus`, `sqlplus`…) e ogni query di un server MCP che non sia di sola lettura
  (`SELECT`, `WITH`, `EXPLAIN`…), compresi `SELECT … INTO`, `FOR UPDATE` e le funzioni che cambiano qualcosa;
- le ricerche nei log di Dynatrace senza un periodo o senza un tetto di GB, e ogni comando che non sia di lettura;
- i comandi che escono dal PC: `az`, `gh`, `curl`, `git push`, `npm publish`, `mvn deploy` e simili.

Lo stesso blocco vale per i comandi scritti nel piano (controlli, test, prove), che lancia plan-kit: un piano che ne
contiene uno vietato viene rifiutato. Prima del tuo ok partono da soli solo i comandi che leggono (`git log`, `git show`…).
L'elenco completo è nella pagina, sopra «Approva»: se un agente cambia un comando dopo, serve un nuovo ok. I piani
approvati con una versione precedente restano validi finché non li riapprovi.

**Database:** per le bonifiche plan-kit scrive gli script e basta, li lancia una persona (vedi GUIDA). Dal server MCP del
database plan-kit e i suoi agenti leggono soltanto. Il controllo guarda il testo della query e ferma gli errori, ma la garanzia vera è
**un utente di sola lettura** sul server MCP. Vale solo per gli agenti di plan-kit: gli altri di opencode restano come li avete.

È una protezione dagli errori, non una sandbox: `plan-worker` lancia build e test, e uno script del repo può fare quello
che può fare il tuo utente. Per una garanzia vera date all'MCP un login Azure DevOps **di sola lettura**.

**Cosa esce dal PC:** il testo che opencode manda al modello che avete configurato (piano e parti di codice), come in
ogni uso di opencode. Il plugin non ha telemetria né dipendenze npm; la pagina gira su 127.0.0.1 con un token e non
carica niente dalla rete. La chiave della pagina sta nella tua cartella utente (`.plan-kit`), mai nei repo: serve a
ricollegarla dopo un riavvio, apre solo quella pagina e scade dopo 14 giorni senza uso. Per invalidarla cancella la cartella.

**Commit:** plan-kit committa sul branch del piano (`minor/<id>`) senza lanciare gli hook di git (`--no-verify`). Se da voi gli hook
sono obbligatori usate `"checkpoint": "stage"`: prepara i file e il commit lo fai tu.

## 6. Cosa committare

`.plans\` contiene lo storico delle decisioni. Se la cartella dei repo non è un repo git, potete lasciarlo
locale all'inizio, oppure versionarlo in un piccolo repo "planning". Da escludere comunque:

```
.plans/*/state.json
.plans/*/activity/
.plans/*/runs/
.plans/*/plan.html
.plans/*/feedback.json
.plans/*/similar.json
.plans/*/domain.json
.plans/*/shots/
.plans/*/closing/
.plans/history.json
.plans/sessions.json
.plans/locks/
.plans/cache/
.plans/*/blast.json
```

Da committare invece `outcome.json`: senza, il controllo drift su altri PC e in pipeline non vede le decisioni
già realizzate.

`history.json` e `similar.json` contengono titoli di PR e commenti di review e si ricostruiscono: meglio non
committarli.

Fuori dai repo, nella tua cartella utente, c'è `.plan-kit` (`C:\Users\<nome>\.plan-kit`): la chiave della pagina locale e quello che Azure ha già risposto
(titoli e testi dei task, PR, commenti di review), un file per progetto. Serve a non riscaricarlo quando reinstalli o cambi cartella. Per ripartire da zero
cancella i file `azure-*.json`.

## 7. Verifica

1. Test senza AI: `node .opencode\plugins\plan-kit\test\e2e.test.mjs` → `TUTTO OK`.
2. In opencode deve comparire il comando `/plan`.
3. Chiedi all'agente "che strumenti plan_ hai?": devono esserci `plan_get`, `plan_history`, `plan_similar`…
4. `/plan calibra`. Nel riepilogo cerca **"Azure: ok (MCP …)"**.

## 8. Problemi comuni

| Sintomo | Causa probabile | Cosa fare |
|---|---|---|
| Il comando `/plan` non c'è | opencode aperto da un'altra cartella, oppure opencode 1.x | aprilo dalla cartella dei repo; controlla `opencode --version` |
| I comandi ci sono, gli strumenti `plan_…` no | il plugin non è stato caricato | riavvia opencode; aggiungi in `opencode.json` della cartella dei repo `"plugins": ["./.opencode/plugins/plan-kit"]`; guarda il log di opencode |
| "Azure: saltato" in `/plan calibra` | MCP non visibile da questa cartella, domini mancanti, login scaduto | vedi la sezione 3; il messaggio dice quale chiamata è fallita |
| Mancano i commenti di review o le PR senza ticket | il server non ha il dominio `repositories` | aggiungi `repositories` dopo `-d` |
| La pagina HTML non si apre | porta 7420 occupata | cambia `port` in `.plans\config.json` |
| "Piano da approvare" | manca il tuo ok, o il piano è cambiato dopo | «Approva e parti» nella pagina (`/plan <id>`) |
| "ci sono modifiche tue in file che il piano deve toccare" | il repo ha file modificati | scegli nella pagina: metterle da parte o tenerle nel lavoro |
| "Il lavoro si è interrotto a metà" | opencode è stato chiuso mentre gli agenti lavoravano | «Riprendi da dove era», oppure `/plan <id> riprendi` |
| «Dove si sente» dice "La ricerca non è completa" | repo molto grandi al primo giro, o un repo non leggibile | continua da sola; il motivo è scritto lì sotto. Per dare più tempo: `"blast": { "timeout": 300 }` |
| «Non trovo IntelliJ su questo PC» | installato in una cartella insolita | scrivi `ideaPath` in `.plans\config.json` e riavvia opencode |
| «Apri in VS Code» non fa niente | il browser ha bloccato il collegamento | conferma la richiesta del browser, spuntando «consenti sempre» |
| "Questa pagina è vecchia" | la chiave è scaduta o cancellata | `/plan <id>` |
| "è già in lavorazione in un'altra finestra" | lo stesso piano gira in un altro opencode | usa quella finestra; se è stata chiusa di forza, riprova dopo un minuto |
| `plan_report` risponde "nessuna attività plan-kit collegata a questa sessione" | versione vecchia del plugin: opencode ne carica una copia per ogni repo e le copie non si parlavano | aggiorna (`git pull`, `node installa.mjs …`) e riavvia opencode |
| Un controllo fallisce su Windows con `mvnw` | il comando nel profilo è sbagliato | `/plan calibra` usa `mvnw.cmd` su Windows; correggi in `overrides` di `.plans\stack.json` |
| Per un errore ti chiede di incollare lo stack trace invece di guardare nei log | il server MCP non è collegato o lo strumento ha un nome che plan-kit non conosce | incolla lo stack trace; poi scrivi `"logs": { "via": "<nome dello strumento>" }` |
| "Ho letto 500 righe su 1.063: non faccio un file incompleto" | il server MCP del database taglia i risultati e non accetta di leggerli a pagine, oppure i dati stanno cambiando | alza il limite di righe del server, oppure copia la query e lanciala nel tuo programma |
| «Scrivi su Azure» dice che non può scrivere | l'MCP non ha gli strumenti di scrittura, o la pagina è rimasta aperta dopo un riavvio di opencode | riapri con `/plan <id>`; controlla i domini `repositories` e `work-items` |
| «Scrivi su Azure» si ferma al push | credenziali git scadute o branch protetto | fai un push a mano da quel repo, poi «Riprova» |

Se trovi un errore che non è qui, la cosa più utile è il messaggio esatto di opencode o dello strumento.
