L'utente vuole un elenco di dati, di solito da girare a qualcuno in Excel:

{text}

1. Trova tabelle e colonne: plan_look trace con { entity, field } o { table, column }, le @Entity, i changelog o il catalogo del database.
   Mai inventare un nome. Se un criterio è ambiguo (per esempio «clienti attivi») guarda come lo decide il codice.
2. Salva con plan_write: { "id": "<numero del ticket, o uno slug breve>", "title": "<la domanda in poche parole>", "repos": {…quelli
coinvolti…}, "look": { "kind": "elenco", "question": "…" } }. Nessun todo, nessuna decisione: è una risposta, non un piano.
   In più "extracts": [{ "id": "X1", "db": "postgres|db2", "title": "Clienti attivi senza email", "sql": "SELECT …", "filters": ["ogni
   criterio in una frase semplice"], "columns": [{ "name": "nome o alias della colonna nella SELECT", "label": "Codice cliente", "format":
   "text|number|money|date|datetime" }] }]. Una SELECT sola, con gli alias, senza SELECT * e senza LIMIT. Solo le colonne che servono
   a chi lo ha chiesto: niente dati personali in più. I codici con zeri davanti sono text.
3. plan_look extract con plan: conta le righe e controlla che la query funzioni. Se il numero non ha senso rivedi i criteri.
4. plan_patch look.answer: quante righe e cosa contiene, in una frase; look.open: i criteri che hai deciso tu.
L'Excel lo crea l'utente dalla pagina: i dati non passano da te. Chiudi con plan_open e dai l'indirizzo.
