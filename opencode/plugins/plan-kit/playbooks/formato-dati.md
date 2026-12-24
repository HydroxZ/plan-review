## Cleaning data (bonifica, DML scripts)
Never write INSERT, UPDATE or DELETE statements, and never change a database. Say what is wrong in "data" and code writes the
scripts for that database: search, fix with a copy of the old values, check, undo. A person runs them.
- Look before you decide: if opencode has an MCP server for the database, run SELECTs with it (anything else is refused). What you
  read goes to the model, so read as little as possible: COUNT and GROUP BY rather than rows, only the column you need, never
  names, emails, tax codes or whole records, always a row limit. To see how values are wrong, group by a pattern, for example
  SELECT COUNT(*) … WHERE email LIKE '%,%'. No MCP server: read the code and go on.
- Once the plan is saved call plan_count: code runs the search and returns how many rows each rule finds, with covered examples.
  A rule that finds 0 rows is wrong or useless: check it, or drop it. If a column or a table does not exist, fix the plan.
- db: read it from the JDBC url in application*.yml or from the driver in pom.xml. table and key: from the @Entity, the
  changelog or the database catalog, with the schema when there is one. Never guess a column name.
- rules: [{ "id": "R1", "text": "Spazi e maiuscole", "column": "email", "fix": "trim" }]. text is for the user: what is wrong, in
  plain Italian. fix is one of: trim | lower | upper | replace (from, to) — these four may go together in a list — | clear
  (values: ["n/a"] become NULL) | map (values: { "Italia": "IT" }) | fill (value or expr, for empty ones; "where" to narrow) |
  custom (where + expr, only when nothing else fits). where and expr are SQL conditions or values, never statements.
- Every rule must make its own condition false once applied, otherwise the script stops.
- leave: [{ "id": "L1", "text": "manca la chiocciola", "column": "email", "where": "email NOT LIKE '%@%'" }]: what looks wrong but has
  no safe fix. Do not invent a value for those: the user decides.
- One entry per table. A plan that only cleans data has no todos. If new code or a new constraint needs clean data, say in a
  decision that the clean-up runs first. If wrong data can come back, add the todo that stops it at the source.
