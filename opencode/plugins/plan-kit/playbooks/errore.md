L'utente segnala un errore:

{text}

1. Salva con plan_write: { "id": "<numero del ticket, o uno slug breve>", "title": "<la domanda in poche parole>", "repos": {…quelli
coinvolti…}, "look": { "kind": "errore", "question": "…" } }. Nessun todo, nessuna decisione: è una risposta, non un piano.
2. plan_look errors con plan. Se c'è uno stack trace nel testo, passalo intero in { stack }. Altrimenti cerca in Dynatrace con
   { text: "parole dell'errore", service: "nome", hours: 24 }; per errori della pagina nel browser { front: true }. Il codice
   raggruppa gli errori uguali e trova la riga nei repo con l'ultima modifica: la pagina li mostra, non riscriverli.
   I log si pagano a GB e ogni ricerca ha un tetto basso: chiedi le ore che servono, non di più. Se l'utente dice quando è successo, parti
   da lì (hours accetta 0.5). Se la ricerca si ferma al tetto, accorcia il periodo; se è completa e non trova niente, allarga hours o
   cambia parole. Al massimo due volte in tutto. Niente query a mano se bastano queste.
3. Leggi solo le righe indicate e il metodo che le contiene. Con plan_similar guarda se è già successo e come è stato risolto.
4. plan_patch: look.answer (cosa succede e a chi), look.cause (perché, con la riga in look.rules), look.open (cosa non è certo),
   look.next (la correzione proposta, in una frase). Se l'ultima modifica di quella riga spiega l'errore, dillo.
Rispondi per chi non legge codice: prima la risposta, poi il motivo. Se non lo sai, scrivi cosa manca per saperlo e non riempire
i buchi. Chiudi con plan_open e dai all'utente l'indirizzo con la risposta in due righe.
Non scrivere ancora i passi della correzione: li chiede l'utente dalla pagina, o con «/plan <id> prepara la correzione».
