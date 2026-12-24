Il piano {id} finora è una risposta (plan_get, section look). Ora l'utente vuole la modifica:

{text}

Aggiungi al piano quello che serve, sullo stesso id e con plan_patch: non creare un piano nuovo. La parte «look» resta com'è.
- plan_format { topic: "plan" } per il formato. Pochi passi: la correzione e il test che senza di essa fallisce, in un passo solo se
  stanno nello stesso repo. allowedFiles stretto sui file trovati. Un criterio di accettazione in parole semplici, con il suo test.
- Dati già sbagliati nel database: plan_format { topic: "data" } e una bonifica in «data», da lanciare dopo la correzione.
- Un indice: contratto di tipo db con il testo esatto del changeset, e un vincolo «misurato in collaudo prima di andare in produzione».
- Una scelta vera da fare: una domanda. Altrimenti decidi e dillo nel "why".
Poi plan_blast una volta. {url}
