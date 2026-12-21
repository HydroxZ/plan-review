// A stand-in for the Azure CLI, used only by the end-to-end test. Answers from FAKE_AZ_DATA and logs each call.
import fs from "node:fs";

const args = process.argv.slice(2);
const data = JSON.parse(fs.readFileSync(process.env.FAKE_AZ_DATA, "utf8"));
const arg = (name) => args[args.indexOf(name) + 1];
const route = (key) => (args.find((a) => a.startsWith(`${key}=`)) ?? "").split("=")[1];
const reply = (x) => { process.stdout.write(JSON.stringify(x)); process.exit(0); };
fs.appendFileSync(process.env.FAKE_AZ_DATA + ".log", args.join(" ") + "\n");

if (args[0] === "account" && args[1] === "show") {
  if (process.env.FAKE_AZ_FAIL) { process.stderr.write("ERROR: Please run 'az login' to setup account.\n"); process.exit(1); }
  reply({ user: { name: "test" } });
}
if (args[0] === "repos" && args[1] === "pr" && args[2] === "list") reply(data.prs[arg("--repository")] ?? []);
if (args[0] === "devops" && args[1] === "invoke" && arg("--resource") === "workitemsbatch") {
  const { ids } = JSON.parse(fs.readFileSync(arg("--in-file"), "utf8"));
  reply({ count: ids.length, value: ids.map((id) => data.workItems[id] ?? null) });
}
if (args[0] === "devops" && args[1] === "invoke" && arg("--resource") === "pullRequestThreads") {
  reply({ value: data.threads[`${route("repositoryId")}:${route("pullRequestId")}`] ?? [] });
}
process.stderr.write(`fake az: comando non previsto: ${args.join(" ")}\n`);
process.exit(2);
