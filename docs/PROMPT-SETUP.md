# Prompt per gli agenti

## 1. Prompt di configurazione

Apri opencode **nella cartella che contiene i repo** (es. `C:\lavoro\billing`), con l'agente normale
(build), e incolla il testo qui sotto. Correggi prima il percorso di `plan-review` se l'hai clonato altrove.

```text
Configura plan-kit (repo plan-review) per questa cartella. È la cartella che contiene i repo del team
ed è quella da cui apriamo opencode.

Percorso del repo plan-review clonato: C:\Users\<io>\plan-review

Regole:
- Non modificare il codice dei repo, non fare commit né push.
- Prima di scrivere o modificare un file di configurazione (opencode.json, .gitignore, .plans\config.json)
  mostrami il contenuto o la differenza e aspetta il mio ok.
- Non scrivere mai token, PAT o password nei file. Se trovi una configurazione che ne contiene uno in chiaro,
  fermati e dimmelo.
- Se un passo fallisce, riporta il messaggio esatto e fermati su quel passo.

Passi:
1. Controlla le versioni: `node --version` (serve 20 o più), `git --version`, `opencode --version`.
   plan-kit richiede opencode 2: se è 1.x, fermati e dimmelo.
2. Se plan-review esiste, aggiornalo con `git pull`. Poi lancia
   `node <percorso plan-review>\installa.mjs .` e riportami l'esito dei controlli.
3. Server MCP Azure DevOps:
   - verifica che sia configurato in un punto visibile da questa cartella (opencode.json qui, oppure la
     configurazione globale di opencode). Se è solo dentro un repo, proponimi di copiare quel blocco in
     .\opencode.json, così com'è;
   - se il server parte con "-d", servono almeno core, work-items, repositories e search: proponi di
     aggiungere quelli che mancano;
   - prova una lettura: leggi con l'MCP un work item recente del progetto (chiedimi un numero se non lo
     trovi) e dimmi solo il titolo.
4. Modelli: chiedimi quali modelli usiamo in opencode. Poi proponimi .plans\config.json con
   worker = modello medio, escalate = il più forte, checker e guide = il più economico, fixer = medio.
   Nomi nel formato provider/modello. Lascia le altre opzioni ai valori predefiniti.
5. Se questa cartella è un repo git, proponimi di aggiungere al .gitignore:
   .plans/*/state.json, .plans/*/activity/, .plans/*/runs/, .plans/*/plan.html, .plans/*/feedback.json,
   .plans/*/similar.json, .plans/*/domain.json, .plans/history.json
6. Lancia `node .opencode\plugins\plan-kit\test\e2e.test.mjs` e dimmi se finisce con TUTTO OK.
7. Chiudi con un riepilogo di 5 righe al massimo: cosa è pronto, cosa manca. Ricordami che devo
   riavviare opencode (i plugin si caricano all'avvio) e poi lanciare /plan calibra.
```

Dopo il riavvio, `/plan calibra` fa il resto: legge i repo, prepara le convenzioni del team, costruisce lo
storico dei casi simili e ti fa una sola domanda di conferma.

## 2. Prompt per l'uso quotidiano

Non serve un prompt speciale: i comandi passano già le istruzioni giuste all'agente `plan-architect`. Più la
richiesta è precisa, meno domande ti farà.

**Campo nuovo** (template `campo`):
```text
/plan #4821 aggiungi il campo "Codice SAP" (testo, max 20 caratteri) alla scheda cliente.
Obbligatorio solo per i clienti nuovi, visibile a tutti, modificabile solo dagli admin.
```

**Obbligatorietà** (template `obbligatorieta`):
```text
/plan #4830 la partita IVA diventa obbligatoria per i clienti business, solo da ora in poi:
i dati esistenti restano come sono.
```

**Alert** (template `alert`):
```text
/plan #4840 nella scheda fattura mostra un avviso giallo se la data di scadenza è passata:
"Fattura scaduta il {data}". Solo lato FE.
```

**Modale di conferma** (template `modale`):
```text
/plan #4851 prima di annullare un ordine chiedi conferma con una modale:
"Annullare l'ordine {numero}? L'operazione non si può annullare." Pulsanti Annulla / Conferma.
```

**Valore nuovo in uno stato** (template `stato`):
```text
/plan #4860 aggiungi lo stato "Sospeso" ai clienti: lo imposta il backoffice dalla scheda, chi è sospeso
non può fare ordini.
```

**Colonna o filtro in un elenco** (template `colonna`):
```text
/plan #4865 nell'elenco clienti aggiungi colonna e filtro "Codice SAP", ordinabile e anche nell'export.
```

**Calcolo o soglia** (template `calcolo`):
```text
/plan #4870 lo sconto ordini passa da 5% sopra 1.000 € a 7% sopra 1.000 € e 10% sopra 5.000 €,
dal 1 gennaio 2027. Gli ordini già fatti restano come sono.
```

**Permesso** (template `permesso`):
```text
/plan #4875 il ruolo BACKOFFICE deve poter eliminare un cliente dalla scheda.
```

**Una domanda, senza cambiare niente:**
```text
/plan perché il cliente 125 ha l'email vuota?
/plan come funziona lo sconto cliente?
/plan errore quando si salva un cliente, dalle 9 di stamattina
/plan mi serve un elenco dei clienti attivi senza email, con codice SAP e ultima modifica
/plan la ricerca fatture è lenta quando si filtra per stato aperto
```

**Correggere dati già nel database** (gli script li scrive plan-kit, li lanci tu):
```text
/plan #4907 bonifica le email dei clienti attivi: spazi, maiuscole, virgole al posto del punto,
valori finti come n/a. Quelle senza chiocciola lasciale stare e dimmi quante sono.
```

**Richiesta che non è un template**: scrivi obiettivo, vincoli e cosa non toccare.
```text
/plan #4900 esporta in Excel l'elenco clienti filtrato.
Vincoli: stesso filtro della lista, massimo 10.000 righe, niente modifiche al modulo legacy-billing.
Work item collegati: #4901 (BE), #4902 (FE).
```

**Correggere un piano** dopo averlo letto nella pagina:
```text
/plan 4821 il campo è facoltativo per tutti, niente migrazione dei dati esistenti
```

**Una voce è fallita** durante l'esecuzione:
```text
/plan 4821 correggi T3 il test fallisce perché manca il mock MSW
```

## 3. Prompt per presentarlo al team

Da dare a un agente per preparare una breve presentazione per i colleghi:

```text
Leggi README.md, docs/GUIDA.md e docs/CONFIGURAZIONE.md di plan-review e scrivi una presentazione di
una pagina per il team (Java/Spring, React, Azure DevOps). Spiega cosa cambia nel lavoro di tutti i giorni,
cosa resta uguale (le PR e le review restano nostre), cosa serve per installarlo e un esempio concreto con
un campo nuovo. Niente gergo: frasi brevi, esempi reali.
```
