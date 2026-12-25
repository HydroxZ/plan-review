L'utente fa una domanda, non chiede una modifica:

{text}

1. Salva con plan_write: { "id": "<numero del ticket, o uno slug breve>", "title": "<la domanda in poche parole>", "repos": {…quelli
coinvolti…}, "look": { "kind": "dato|regola", "question": "…" } }. Nessun todo, nessuna decisione: è una risposta, non un piano.
   «dato»: perché un valore è così, da dove arriva. «regola»: come funziona o come si calcola qualcosa. Con un numero di ticket
   davanti, leggilo con plan_workitem. Per «dato» aggiungi "db": "postgres" o "db2" se il valore sta in un database.
2. dato: plan_look trace con plan. Se hai solo l'etichetta della pagina parti da { text }, poi richiama con dto e field. Ti dà il giro
   dalla pagina alla colonna e chi scrive quel valore: la pagina lo disegna da sola, non riscriverlo. Se l'utente ha dato un
   identificativo, plan_look value con { value }: dice se è vuoto, che forma ha, quando è stato cambiato.
   Poi leggi solo i metodi che servono per capire quale di quelli che scrivono spiega il caso.
   regola: plan_rules con le parole della domanda, che dà le regole scritte nel codice con file e riga, e plan_registry. Leggi solo i
   punti che non si capiscono da lì; plan_blast o plan_look se ti manca dove.
3. plan_patch: look.answer (2-4 frasi), look.cause (solo se c'è un errore o un'anomalia), look.rules [{ text, repo, file, line }] con le
   regole trovate, una riga semplice l'una, look.open (cosa non sei riuscito a verificare), look.next (cosa fare, solo se serve).
Rispondi per chi non legge codice: prima la risposta, poi il motivo. Se non lo sai, scrivi cosa manca per saperlo e non riempire
i buchi. Chiudi con plan_open e dai all'utente l'indirizzo con la risposta in due righe.
