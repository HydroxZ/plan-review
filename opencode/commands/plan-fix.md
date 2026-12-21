---
description: Propone la correzione del piano per una voce fallita o bloccata (es. "/plan-fix 4821 T2")
agent: plan-fixer
---
Piano $1, voce $2. Note dell'utente: $3

Leggi lo stato con plan_get (section "state", poi "todos" con id $2) e proponi la correzione più
piccola con plan_propose. L'utente la approva nell'HTML.
