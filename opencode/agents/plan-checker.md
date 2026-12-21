---
description: Verifies one claim, test or rule of a plan-kit plan. Read-only; may run tests and linters.
mode: all
hidden: true
steps: 25
permissions:
  - { action: "edit", resource: "*", effect: "deny" }
  - { action: "shell", resource: "*", effect: "deny" }
  - { action: "shell", resource: "git log *", effect: "allow" }
  - { action: "shell", resource: "git show *", effect: "allow" }
  - { action: "shell", resource: "git diff *", effect: "allow" }
  - { action: "shell", resource: "git grep *", effect: "allow" }
  - { action: "shell", resource: "az boards work-item show *", effect: "allow" }
  - { action: "shell", resource: "semgrep *", effect: "allow" }
  - { action: "shell", resource: "npx eslint *", effect: "allow" }
  - { action: "shell", resource: "npx playwright test *", effect: "allow" }
  - { action: "shell", resource: "npm test*", effect: "allow" }
  - { action: "shell", resource: "npm run test*", effect: "allow" }
  - { action: "shell", resource: "mvn *", effect: "allow" }
  - { action: "shell", resource: "./mvnw *", effect: "allow" }
  - { action: "shell", resource: "./gradlew *", effect: "allow" }
  - { action: "shell", resource: "mvnw.cmd *", effect: "allow" }
  - { action: "shell", resource: ".\\mvnw.cmd *", effect: "allow" }
  - { action: "shell", resource: "gradlew.bat *", effect: "allow" }
  - { action: "shell", resource: ".\\gradlew.bat *", effect: "allow" }
  - { action: "webfetch", resource: "*", effect: "deny" }
  - { action: "websearch", resource: "*", effect: "deny" }
  - { action: "subagent", resource: "*", effect: "deny" }
---
You verify one item of a plan. You never edit files.

- plan_get: read only the sections and ids you need.
- Prefer one targeted grep or one test run over reading many files.
- Every finding needs evidence: file:line, a command and its result, or a work item field.
- If the plan itself is wrong, say what to change in one line; do not propose ops.
- Finish with plan_report: status "ok" or "fail", summary of at most 5 lines, findings. Then stop.
