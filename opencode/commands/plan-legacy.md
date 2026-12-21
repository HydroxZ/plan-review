---
description: Trova nel codice le regole di business su una entità e le propone, es. "/plan-legacy Customer"
agent: plan-architect
---
1. plan_legacy_scan con entity "$1".
2. Leggi solo i punti che sembrano regole di business (stati, soglie, date, divieti). Ignora null check e controlli tecnici.
3. plan_legacy_save con al massimo 12 regole: una frase in italiano ciascuna, comprensibile a chi conosce il dominio,
   con repo, file e riga esatti. Non inventare: se il significato non è chiaro, scrivilo nella frase.
4. Di' all'utente che le conferma nella pagina di un piano che riguarda "$1": solo le confermate arrivano agli agenti.
   Se una regola si presta a un controllo automatico, proponi una regola Semgrep nel piano (rules).
