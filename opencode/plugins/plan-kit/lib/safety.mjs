// What plan-kit's own agents may never do, whatever a prompt says. Checked by code at every permission request.
import { isDbTool } from "./db.mjs";
import { isLogTool } from "./logs.mjs";

// Tools of any MCP server that change something (Azure DevOps, Jira…): agents only read.
const WRITES = /(^|[_-])(write|create|update|edit|add|link|unlink|delete|remove|reply|resolve|run|merge|complete|reset|vote|assign|set|upload|publish|send|post|execute|exec|sql|insert|ddl|dml|alter|drop|truncate)([_-]|$)/i;
// Commands that reach outside the PC.
const OUTSIDE = /(^|[\s;&|("'`])((az|gh|curl|wget|scp|ssh|ftp)(\.exe|\.cmd)?\s|iwr\s|irm\s|Invoke-(WebRequest|RestMethod)|git\s+(-\S+\s+(\S+\s+)?)*(push|remote\s+(add|set-url))|(npm|pnpm|yarn)\s+publish|docker\s+push)|\b(mvnw?|gradlew?)(\.\w+)?\b[^;&|]*\s(deploy|publish)\b/i;

// Clients of a database: plan-kit writes the scripts, a person runs them.
const DATABASE = /(^|[;&|(]\s*|\/c\s+)["']?([\w:\\/.-]*[\\/])?(psql|pg_restore|db2|db2cmd|db2batch|clpplus|dbaccess|sqlcmd|sqlplus)(\.exe|\.cmd|\.bat)?["']?(\s|$)/i;

// The commands written in the plan (checks, tests, proofs) are run by plan-kit itself: same limits, or an agent
// could write there what it may not run.
export function commandProblem(command) {
  if (DATABASE.test(String(command ?? ""))) return "apre un database: gli script sui dati li lancia una persona";
  return OUTSIDE.test(`${command ?? ""} `) ? "comando che esce dal PC (push, az, curl, deploy…): in un piano non è permesso" : null;
}
// Before the user's yes only commands that just look run by themselves.
const LOOKS = /^(git\s+(log|show|diff|status|ls-files|rev-parse|grep|blame)\b(?!.*(--output|--ext-diff|--open-files-in-pager|\s-O))|(node|java|mvn|mvnw|npm|git)\s+(-v|--version|-version)$)[^;&|<>`$\r\n]*$/;
export const onlyLooks = (command) => LOOKS.test(String(command ?? "").trim());

// → a reason when the request must be refused, else null
export function forbidden({ action = "", resources = [] }) {
  if (action === "shell") { if (resources.some((r) => DATABASE.test(String(r)))) return "plan-kit: gli agenti non aprono database, gli script sui dati li lancia una persona"; const bad = resources.find((r) => OUTSIDE.test(`${r} `)); return bad ? "plan-kit: gli agenti non possono usare comandi che escono dal PC (az, push, curl, deploy…)" : null; }
  if (action.startsWith("plan_") || !/[_-]/.test(action) || action === "external_directory") return null;
  if (isDbTool(action) || isLogTool(action)) return null; // its query is read before it leaves: sqlCallProblem, in the execute.before hook
  return WRITES.test(action) ? "plan-kit: gli agenti leggono soltanto, non scrivono con gli strumenti MCP" : null;
}
