// The only place where plan-kit writes to Azure DevOps, and only when the user presses «Scrivi su Azure» in the
// page: push of the plan's branches, one draft PR per repo, one comment on the work item. No plan_* tool calls it.
// Every step is recorded as soon as it is done: trying again after an error never repeats what went through.
import { loadPlan, loadState, updateState, repoDir } from "./store.mjs";
import { isApproved } from "./approval.mjs";
import { closingTexts, acceptanceStatus, patchOutcome, loadOutcome } from "./outcome.mjs";
import { azureConfigs } from "./history.mjs";
import { git, targetBranch } from "./git.mjs";
import { hash, now, clip } from "./util.mjs";

// What the button is about to send. The page returns the hash: if a text changed meanwhile, nothing goes out.
export async function publishPreview(root, id) {
  const plan = loadPlan(root, id), state = loadState(root, id), c = closingTexts(root, id);
  const targets = {};
  for (const repo of Object.keys(c.prs)) targets[repo] = await targetBranch(repoDir(root, plan, repo), state.execution?.repos?.[repo]);
  // For who does it by hand: the command, the page of the PR with the branches already chosen (it only opens), and whether the branch is up there.
  const cfgs = azureConfigs(root), links = {}, web = (x) => (x?.url && x.project ? `${x.url}/${encodeURIComponent(x.project)}` : null);
  for (const [repo, p] of Object.entries(c.prs)) {
    const cfg = cfgs[repo], dir = repoDir(root, plan, repo), at = async (ref) => (p.branch ? (await git(dir, ["rev-parse", "--verify", "--quiet", ref])).out : ""), [here, there] = [await at(`refs/heads/${p.branch}`), await at(`refs/remotes/origin/${p.branch}`)];
    links[repo] = { push: p.branch && p.branch !== targets[repo] ? `git push -u origin ${p.branch}` : null, pushed: !!here && here === there, create: web(cfg) && p.branch && p.branch !== targets[repo] ? `${web(cfg)}/_git/${encodeURIComponent(cfg.repo)}/pullrequestcreate?sourceRef=${encodeURIComponent(p.branch)}&targetRef=${encodeURIComponent(targets[repo])}` : null };
  }
  const home = Object.keys(c.prs).map((r) => web(cfgs[r])).find(Boolean) ?? web(Object.values(cfgs)[0]);
  return { ...c, targets, links, ticketUrl: c.ticket && home ? `${home}/_workitems/edit/${c.ticket}` : null, hash: hash({ prs: c.prs, workItem: c.workItem, targets }) };
}

const running = new Set();
export async function publishPlan(root, id, { client, expect, onLog = () => {} } = {}) {
  if (running.has(id)) throw new Error("Sto già scrivendo su Azure");
  running.add(id);
  try { return await run(root, id, { client, expect, onLog }); } finally { running.delete(id); }
}

async function run(root, id, { client, expect, onLog }) {
  const plan = loadPlan(root, id), state = loadState(root, id);
  if (!isApproved(plan)) throw new Error("Il piano non è approvato");
  if (state.execution?.status !== "done") throw new Error("Il lavoro non è finito");
  const missing = acceptanceStatus(plan, state).filter((a) => a.status !== "ok");
  if (missing.length) throw new Error(`Manca ancora una prova: ${missing.map((a) => a.text).join(" · ")}`);
  const p = await publishPreview(root, id);
  if (!expect || expect !== p.hash) throw new Error("I testi sono cambiati: rileggili prima di inviare");
  if (!client?.canWrite) throw new Error("L'MCP Azure DevOps di opencode non può scrivere e az non è collegato: copia i testi da questa pagina");
  const cfgs = azureConfigs(root), repos = Object.keys(p.prs);
  if (!repos.length) throw new Error("Nessun repo con passi finiti");

  // Everything is checked before the first write.
  const jobs = [];
  for (const repo of repos) {
    const dir = repoDir(root, plan, repo), { branch, name } = p.prs[repo], target = p.targets[repo];
    if (!cfgs[repo]) throw new Error(`${name}: non so quale repo Azure è. Indicalo in stack.json (repos.${repo}.overrides.azure)`);
    if (!branch || branch === target) throw new Error(`${name}: il lavoro è direttamente su ${target}, non c'è un branch da cui aprire la PR`);
    if ((await git(dir, ["remote", "get-url", "origin"])).code !== 0) throw new Error(`${name}: manca il remote «origin»`);
    const base = state.execution.repos[repo].base, n = await git(dir, ["rev-list", "--count", `${base}..refs/heads/${branch}`]);
    if (n.code !== 0) throw new Error(`${name}: non trovo il branch ${branch}`);
    if (n.out === "0") throw new Error(`${name}: su ${branch} non ci sono commit. Con checkpoint «stage» il commit lo fai tu, prima di questo passo`);
    jobs.push({ repo, dir, cfg: cfgs[repo], branch, target, name });
  }

  const done = () => loadState(root, id).published ?? { prs: {} };
  const save = (fn) => updateState(root, id, (s) => { s.published ??= { prs: {} }; fn(s.published); });
  save((x) => { x.error = undefined; x.via = client.kind; });
  try {
    for (const j of jobs) {
      if (done().prs[j.repo]?.id) continue;
      onLog(`${j.name}: push di ${j.branch}`);
      const push = await git(j.dir, ["push", "origin", `refs/heads/${j.branch}:refs/heads/${j.branch}`], { env: { GIT_TERMINAL_PROMPT: "0" }, timeoutMs: 10 * 60_000 });
      if (push.code !== 0) throw new Error(`${j.name}: push non riuscito. ${clip((push.err || push.out).split("\n").slice(-4).join(" "), 300)}`);
      const known = await client.findPr(j.cfg, j.branch);
      if (!known.ok) throw new Error(`${j.name}: Azure non risponde. ${known.error}`);
      let pr = known.data;
      if (!pr) {
        onLog(`${j.name}: apro la PR in bozza`);
        const r = await client.createPr(j.cfg, { source: j.branch, target: j.target, title: p.prs[j.repo].title, description: p.prs[j.repo].text, workItem: p.ticket });
        if (!r.ok) throw new Error(`${j.name}: PR non creata. ${r.error}`);
        pr = r.data;
      }
      save((x) => { x.prs[j.repo] = { id: pr.id, url: pr.url, name: j.name, target: j.target, status: pr.status || "active", at: now(), ...(known.data ? { existing: true } : {}) }; });
    }
    if (p.ticket && !done().comment) {
      const cfg = jobs[0].cfg, mark = `plan-kit · piano ${id}, versione ${plan.version}`;
      const there = await client.hasComment(cfg, p.ticket, mark);
      if (!there.ok) throw new Error(`Ticket ${p.ticket}: non riesco a leggere i commenti. ${there.error}`);
      if (!there.data) {
        onLog(`Ticket ${p.ticket}: scrivo il commento`);
        const r = await client.addComment(cfg, p.ticket, `${closingTexts(root, id, { prs: done().prs }).workItem}\n${mark}`);
        if (!r.ok) throw new Error(`Ticket ${p.ticket}: commento non scritto. ${r.error}`);
      }
      save((x) => { x.comment = { ticket: p.ticket, at: now() }; });
    }
  } catch (err) { save((x) => { x.error = err.message; }); throw err; }
  save((x) => { x.at = now(); });
  closePlan(root, id);
  return done();
}

// The user is done with it: from now on the page shows the record.
export function closePlan(root, id) {
  if (loadState(root, id).execution?.status !== "done") throw new Error("Il lavoro non è finito");
  const prs = loadState(root, id).published?.prs;
  return patchOutcome(root, id, { closedAt: loadOutcome(root, id)?.closedAt ?? now(), ...(prs && Object.keys(prs).length ? { prs } : {}) });
}

// Were the PRs merged? Read only, at most every 5 minutes.
export async function refreshPrs(root, id, client) {
  const o = loadOutcome(root, id);
  const open = Object.entries(o?.prs ?? {}).filter(([, p]) => !["completed", "abandoned"].includes(p.status));
  if (!open.length || !client || Date.now() - Date.parse(loadState(root, id).prsCheckedAt ?? 0) < 5 * 60_000) return o?.prs ?? {};
  updateState(root, id, (s) => { s.prsCheckedAt = now(); });
  const cfgs = azureConfigs(root), prs = { ...o.prs };
  let changed = false;
  for (const [repo, p] of open) {
    const r = cfgs[repo] ? await client.pr(cfgs[repo], p.id) : null;
    if (r?.ok && r.data && (r.data.status !== p.status || r.data.draft !== p.draft)) { prs[repo] = { ...p, status: r.data.status, draft: r.data.draft, closed: r.data.closed }; changed = true; }
  }
  if (changed) patchOutcome(root, id, { prs });
  return prs;
}
