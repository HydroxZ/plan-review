---
description: (alias di /plan-calibrate) Bootstrap di plan-kit sui vostri repo: profilo dello stack, convenzioni del team, commit di esempio per i template
agent: plan-architect
---
Bootstrap di plan-kit sui repo di questa cartella. $ARGUMENTS

Scopo: dopo questo comando ogni piano e ogni agente sa come lavora il team, senza doverlo riscoprire.
Spendi pochi token: la scansione fa il grosso senza AI, tu leggi solo i file indicati.

1. plan_calibrate senza salvare. Leggi il riepilogo.
2. plan_history: indice dei casi passati (commit degli ultimi 2 anni e, tramite il server MCP Azure DevOps
   o `az`, PR, work item e commenti di review). Se Azure risulta saltato, dillo nel riepilogo finale con il
   motivo che riporta.
3. Leggi SOLO i file "DA LEGGERE" di ogni repo (a pezzi se grandi). Da ADR e documenti prendi titolo e
   sostanza delle decisioni, non tutto il testo.
4. Scrivi la bozza della conoscenza del team. Righe brevi, solo ciò che cambia il codice che un agente scriverebbe:
   - common: lingua dei testi, convenzioni di commit/branch/ticket, cosa non toccare (legacy), regole trasversali
   - be: organizzazione dei package, dove vanno DTO/mapper/validazioni, formato di errori e messaggi,
     convenzione dei changeset (nome, autore, rollback), test (librerie, nomi), come si scrive un permesso
   - fe: struttura delle feature, form (libreria e schema), componenti del design system per campo, alert,
     modale e toast, chiavi i18n, chiamate API, guard dei permessi, test e stories
   - glossary: termini di dominio in italiano ↔ nomi nel codice
   - decisions: decisioni già prese (ADR) con id, titolo, fonte e repo
   - i commenti di review di plan_history che tornano più volte sono regole non scritte: mettili nel lato giusto
   Formato e lunghezza: vedi .opencode/plugins/plan-kit/templates/team.example.json.
   Riassumi, non copiare. Niente segreti, token, URL con credenziali o dati personali.
5. Per ogni template scegli dai candidati l'esempio migliore: meglio le coppie BE+FE dello stesso ticket,
   piccole e pulite. Guarda al massimo 2 commit per template con plan_example. Poi richiama
   plan_calibrate con examples, sempre senza salvare, per vedere gli extras.
6. Fai UNA domanda all'utente con: correzioni ai valori sospetti (overrides), esempi scelti, extras
   proposti e le 6-8 righe più importanti della conoscenza del team.
7. Con le risposte: plan_calibrate con save=true, examples, extras e overrides confermati; poi
   plan_team_write; infine di nuovo plan_history con azure=false (veloce, Azure resta in cache) perché
   usi il profilo appena salvato. Rispondi in 4 righe: cosa è salvato e cosa manca.
