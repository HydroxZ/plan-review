## Plan JSON (ids are short and stable: AC1, V1, D1, C-DB, T1, E1, EV1)
{
  "id": "4821", "title": "...", "why": "business reason, 1-2 sentences",
  "links": [{ "label": "Work item #4821", "url": "..." }],
  "repos": { "customer-service": "../customer-service", "web-portal": "../web-portal" },  // paths relative to the opencode folder
  "risk": "low|medium|high",
  "acceptance":  [{ "id": "AC1", "text": "..." }],
  "constraints": [{ "id": "V1", "text": "...", "source": "who asked", "verifiedBy": "how we check it" }],
  "decisions":   [{ "id": "D1", "layer": "DB|API|FE|...", "title": "...", "why": "...", "rejected": "alternative and why not", "covers": ["AC1","V3"] }],
  "contracts":   [{ "id": "C-API", "kind": "db|api|event|permission|other", "title": "...", "body": "EXACT text: changeset YAML, endpoint signature, event schema, role matrix", "producer": "T2", "consumers": ["T5"], "breaking": false }],
  "blast":       [{ "dto": "CustomerDto", "field": "email", "change": "required" }, { "repo": "web-portal", "file": "src/ui/Card.tsx", "symbol": "Card" }],  // optional: what changes, when allowedFiles and contracts do not say it. change: new | required | rename | remove | type
  "impact":      [{ "repo": "customer-service", "layer": "DB", "note": "1 changeset" }],
  "todos": [{
    "id": "T1", "repo": "customer-service", "group": "Release 1 · DB",
    "text": "one checkable result", "instructions": "only what the worker cannot infer",
    "refs": ["D1","V4","C-DB","AC1"], "dependsOn": [],
    "allowedFiles": ["src/main/resources/db/changelog/**"],   // globs relative to the repo root: the worker may edit ONLY these
    "read": ["src/main/resources/db/changelog/db.changelog-master.yaml"],
    "doneWhen": [{ "run": "mvn -q liquibase:validate", "label": "liquibase validate" }],
    "redFirst": true,   // only for a bug with a cheap test: the test alone is run first and must fail. true: the test command of doneWhen; or { "run": "..." }
    "model": "optional provider/model for this packet"
  }],
  "tests":   [{ "id": "E1", "repo": "web-portal", "text": "...", "type": "new|update", "covers": ["AC1"], "run": "npx playwright test -g E1" }],
  "data":    [{ "id": "B1", "db": "postgres|db2", "title": "Email dei clienti", "table": "crm.customer", "key": ["id"], "only": "optional condition", "rules": [...], "leave": [...] }],  // plan_format { topic: "data" }
  "rules":   [{ "id": "sap-code-only-via-service", "engine": "semgrep|eslint", "repo": "customer-service", "protects": ["D2"], "message": "...", "config": "- id: ...\n  languages: [java]\n  ..." }],
  "assumptions": [{ "id": "A1", "text": "..." }],
  "evidence": [{ "id": "EV1", "claim": "...", "type": "file|grep|cmd|workitem|none", "repo": "...", "path": "glob", "pattern": "regex", "run": "cmd", "workItem": 4821 }],
  "anchors": [{ "decision": "D2", "repo": "customer-service", "path": "src/**/CustomerController.java", "pattern": "sapCode" }]
}

## How to write a good plan
- Contracts are EXACT. They are what lets workers run in parallel without seeing each other's code.
  Anything two todos share (schema, endpoint, event, permission) is a contract.
- One todo = one checkable result, 5–10 todos per plan. Not one per file.
- allowedFiles: as narrow as possible. Two todos in the same repo should not share paths; if they
  must, make one depend on the other.
- doneWhen: real commands that prove the result (tests, validate, lint). Without them the gate checks nothing.
- dependsOn: only real build/runtime needs. Code written against a contract does not depend on its producer;
  integration and e2e tests do.
- Every claim you make about the code goes in evidence with a deterministic check when possible
  (file / grep / cmd). Use "none" only for judgment.
- Decisions: always say what you rejected and why. Leave status unset (it starts as proposed).
- Rules: propose Semgrep (Java) or ESLint (React) rules only for decisions or business rules that
  code can break later. config for Semgrep is one rule as a YAML list item; for ESLint a JSON object
  of rules, e.g. {"no-restricted-syntax": ["error", {"selector": "...", "message": "..."}]}.
- Write texts in the language of the user's request.

## Questions the user can answer
The page asks one question at a time. Templates bring their own. In a plan written from scratch every risky decision
needs one, in the user's language, without class names, ids or jargon: ask about the effect, not the technique.
"questions": [{ "id": "Q1", "decision": "D1", "text": "Nei dati già salvati il codice manca. Cosa facciamo?",
  "options": [{ "label": "Lo chiediamo da adesso", "effect": "what the user will see happen", "recommended": true },
              { "label": "Resta facoltativo", "effect": "...", "ops": [plan_patch ops that turn the plan into this choice] }] }]
The plan as written must match the option without ops. At most 3 questions; decisions with no real alternative get
status "approved" and approvedBy "template". Titles, acceptance criteria and todo texts are read by non-developers too.
