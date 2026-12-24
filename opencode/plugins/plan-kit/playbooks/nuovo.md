Crea un piano plan-kit per questa richiesta:

{text}

Se è una domanda e non una modifica (perché un dato è così, come funziona una regola, un errore, un elenco da estrarre, una query
lenta) dillo in una riga e chiedi all'utente di riscrivere «/plan perché…», «/plan come funziona…», «/plan errore…»,
«/plan elenco…» o «/plan lento…». Altrimenti parti da plan_templates: ti restituisce anche i casi simili. Se ci sono numeri di
work item Azure, leggili con plan_workitem. Usa come id del piano il numero del work item principale, altrimenti uno slug breve.
Dati già nel database da correggere (bonifica, script DML): plan_format data, descrivi le regole in «data» e non scrivere SQL che
modifica; salvato il piano, plan_count.
Salvato il piano, plan_blast una volta: i punti «NON nel piano» che devono cambiare vanno coperti con plan_patch, gli altri
lasciali e dillo in una riga. Se sta ancora cercando vai avanti: la pagina li mostra da sola.
Chiudi con plan_open e dai all'utente l'indirizzo, con una riga su cosa gli chiede la pagina.
