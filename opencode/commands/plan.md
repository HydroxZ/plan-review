---
description: Crea un piano plan-kit da una richiesta (es. "/plan #4821 aggiungi il codice SAP alla scheda cliente, obbligatorio")
agent: plan-architect
---
Crea un piano plan-kit per questa richiesta:

$ARGUMENTS

Parti da plan_templates: se la richiesta è un campo nuovo, un cambio di obbligatorietà, un alert o una
modale, usa il template (ti restituisce già i casi simili). Senza template, chiama plan_similar con il
testo della richiesta prima di scrivere il piano. Se ci sono numeri di work item Azure, leggili con plan_workitem. Usa come id del
piano il numero del work item principale, altrimenti uno slug breve. Chiudi con plan_open.
