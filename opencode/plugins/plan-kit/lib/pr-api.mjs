// The pages of the pull requests and the actions behind their buttons (server.mjs). None of them writes on Azure.
//   GET  /prs · /prs/<key>                      the pages
//   GET  /api/prs · /api/prs/<key>/data|code|activity/<feed>
//   POST /api/prs/find|refresh · /api/prs/<key>/refresh|read|stop|mark|ask|note|seen|open|rule|tie
import { loadFeed } from "./activity.mjs";
import { openInIdea } from "./editor.mjs";
import { prsHtml, prHtml } from "./render.mjs";
import { findRepos } from "./stack.mjs";
import { bus } from "./store.mjs";
import { setPrRule } from "./repeats.mjs";
import { addNote, askPr, findPrKey, isPrKey, listPrs, loadPr, prCode, prView, readPr, savedPrs, seenFile, setMark, setNote, setTie, settlePrs, stopReading } from "./pr.mjs";

export function prApi({ root, live, agent, azureClient, background, json, html, readBody, ideaPath, blast }) {
  if (agent) settlePrs(root);
  let busy = null; const list = () => (busy ??= (async () => listPrs(root, await azureClient()))().finally(() => { busy = null; })), read = (key, more) => readPr(root, key, { client: azureClient, blast: blast !== false, ...more }), needs = "Per questo apri la pagina da opencode";
  return async function handle(req, res, url, parts) { // → true when the address is one of these
    const page = parts[0] === "prs", api = parts[0] === "api" && parts[1] === "prs"; if (!page && !api) return false; const rest = parts.slice(page ? 1 : 2), GET = req.method === "GET";
    if (!rest.length) {
      if (page) return html(res, prsHtml({ ...live, agents: !!agent?.pr })), true;
      return json(res, 200, savedPrs(root) ?? (await list())), true; // Azure only the first time ever: then with the button
    }
    if (rest[0] === "refresh" && !GET) return json(res, 200, await list()), true;
    if (rest[0] === "find" && !GET) { const t = String((await readBody(req)).text ?? "").trim(), id = Number(t.match(/pullrequest\/(\d+)/i)?.[1] ?? t.match(/^[#!]?(\d+)$/)?.[1]); if (!id) return json(res, 400, { error: "Scrivi il numero della PR o incolla il suo link" }), true; return json(res, 200, { key: await findPrKey(root, { id, url: /^https?:/i.test(t) ? t : undefined }, await azureClient()) }), true; }
    const key = `prs/${rest[0]}`; if (!isPrKey(key)) return json(res, 404, { error: "PR non trovata" }), true;
    if (page) { read(key); return html(res, prHtml(prView(root, key), { ...live, agents: !!agent?.pr })), true; }
    const what = rest[1];
    if (GET) {
      if (what === "data") { read(key); return json(res, 200, prView(root, key)), true; }
      if (what === "code") { const f = url.searchParams.get("path") ?? ""; await readPr(root, key, { client: azureClient }); return json(res, 200, await prCode(root, key, f, { full: url.searchParams.get("full") === "1" })), true; }
      if (what === "activity") return json(res, 200, { list: loadFeed(root, key, rest[2]) }), true;
      return json(res, 404, { error: "non trovato" }), true;
    }
    const body = await readBody(req), ok = (x = { ok: true }, code = 200) => (json(res, code, x), true);
    switch (what) {
      case "refresh": read(key, { force: true }); return ok({ ok: true }, 202);
      case "seen": seenFile(root, key, String(body.path ?? ""), body.on !== false); return ok();
      case "note": if (rest[2]) { setNote(root, key, rest[2], body); return ok(); } return ok({ id: addNote(root, key, body) });
      case "open": await openInIdea(root, { ...body, repo: loadPr(root, key)?.repo }, { ideaPath, repos: findRepos(root) }); return ok();
      case "read": if (!agent?.pr) return json(res, 501, { error: needs }), true; await read(key); background(agent.pr.read({ key, only: body.only })); return ok({ ok: true }, 202);
      case "ask": { if (!agent?.pr) return json(res, 501, { error: needs }), true; const c = askPr(root, key, body); background(agent.pr.ask({ key, cid: c.id })); return ok({ id: c.id }); }
      case "rule": if (rest[2]) { setPrRule(root, rest[2], body.status); bus.emit("change", { id: key }); return ok(); } if (!agent?.pr) return json(res, 501, { error: needs }), true; background(agent.pr.rule({ key, nid: String(body.note ?? "") })); return ok({ ok: true }, 202);
      case "stop": await agent?.pr?.stop({ key }); stopReading(root, key); return ok();
      case "mark": if (loadPr(root, key)?.read?.status === "running") { await agent?.pr?.stop({ key }); stopReading(root, key); } setMark(root, key, body.state || null); return ok();
      case "tie": return ok({ ok: true, key: await setTie(root, key, body, azureClient) }); // "Abbina", "Non c'entra", "Rimetti": kept here, nothing on Azure
      default: return json(res, 404, { error: "azione sconosciuta" }), true;
    }
  };
}
