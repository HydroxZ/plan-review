Il piano {id} aggiorna il piano {follows}, già finito. Mancano i passi. Richiesta dell'utente: {text}

1. plan_get di {id} (summary, decisions) e di {follows} (decisions, contracts). Il codice cambiato dopo:
{touches}
2. Guarda solo quei commit (plan_example o git show) e i file che toccano.
3. Con plan_patch su {id}: correggi le decisioni aperte, aggiungi criteri, contratti, voci e test. Se serve una
   scelta dell'utente, scrivi una domanda in questions. Non toccare il piano {follows}.
4. Rispondi in 3 righe con l'indirizzo: {url}
