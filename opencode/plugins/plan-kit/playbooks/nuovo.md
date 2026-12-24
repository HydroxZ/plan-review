Crea un piano plan-kit per questa richiesta:

{text}

Parti da plan_templates: se la richiesta è un campo nuovo, un cambio di obbligatorietà, un alert o una
modale, usa il template (ti restituisce già i casi simili). Senza template, chiama plan_similar con il
testo della richiesta prima di scrivere il piano. Se ci sono numeri di work item Azure, leggili con
plan_workitem. Usa come id del piano il numero del work item principale, altrimenti uno slug breve.
Se chiede di correggere dati già nel database (bonifica, script DML), descrivi le regole in «data» e non scrivere SQL che modifica;
salvato il piano chiama plan_count per sapere quante righe trova ogni regola.
Salvato il piano, chiama plan_blast una volta: i punti «NON nel piano» che devono cambiare vanno coperti con plan_patch,
gli altri lasciali e dillo in una riga. Se risponde che sta ancora cercando vai avanti: la pagina li mostra da sola.
Chiudi con plan_open e dai all'utente l'indirizzo, con una riga su cosa gli chiede la pagina.
