L'utente segnala una pagina o una query lenta:

{text}

1. Salva con plan_write: { "id": "<numero del ticket, o uno slug breve>", "title": "<la domanda in poche parole>", "repos": {…quelli
coinvolti…}, "look": { "kind": "lento", "question": "…" } }. Nessun todo, nessuna decisione: è una risposta, non un piano.
2. Trova la query: se è nel testo usa quella. Altrimenti dalla pagina alla chiamata (plan_blast { endpoint }), poi al repository Java.
   Per una query JPA o derivata dal nome del metodo scrivi l'SQL che ne esce, con valori di esempio al posto dei parametri.
3. plan_look slow con { db, sql }: legge quali indici ci sono e come il database la esegue. Non lancia la query.
4. Nel codice guarda anche: la stessa query ripetuta per ogni riga (N+1, relazioni LAZY dentro un ciclo), tutto caricato senza
   pagine, filtri fatti in Java invece che in SQL. Spesso è questo, non l'indice.
5. plan_patch: look.answer (perché è lenta), look.cause, look.rules con le righe, look.next (la modifica che conviene di più, una sola).
   Un indice nuovo è un'ipotesi finché non è misurato in collaudo, e rallenta un po' le scritture: dillo.
Rispondi per chi non legge codice: prima la risposta, poi il motivo. Se non lo sai, scrivi cosa manca per saperlo e non riempire
i buchi. Chiudi con plan_open e dai all'utente l'indirizzo con la risposta in due righe.
