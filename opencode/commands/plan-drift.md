---
description: Controlla se le modifiche rispetto a una base toccano decisioni approvate (default origin/main)
agent: plan-checker
---
Chiama plan_drift con base "$1" (vuoto = origin/main).
Se non ci sono decisioni toccate, rispondi solo con il risultato.
Altrimenti, per ogni decisione toccata e SOLO per i file elencati: leggi il diff (git diff <base>...HEAD -- <file>)
e la decisione (plan_get section "decisions" con il suo id). Per ognuna una riga:
"D2 · contraddetta | compatibile · motivo in 15 parole · file:riga".
