// What the user asked, and what the agent read before there was a plan: the page shows it at the top of the conversation.
// A request comes from opencode (/plan …) or from the field of the first page, which opens a session of its own.
//
// ask: { key, text, at, page, plan, status, list, reply }
//   status: running | done (there is a plan) | reply (the agent ended with words: a question for the user, or an answer) | failed | stopped
//   list: the same entries as activity.mjs, kept here until the plan exists, then in its feed "piano"
import { bus, listPlans, loadState, updateState } from "./store.mjs";
import { putFeed } from "./activity.mjs";
import { clip, now, rid } from "./util.mjs";

export const PLAN_FEED = "piano";
const MAX = 300;
export const newAsk = ({ text, page = false }) => ({ key: rid("ask"), text: clip(String(text ?? "").trim(), 4000), at: now(), page, plan: null, status: "running", list: [], reply: "" });
const say = (a) => { if (a.page) bus.emit("ask", { key: a.key }); };

// One entry of the story, new or changed.
export function putAsk(root, a, entry) {
  if (entry.kind === "say") a.reply = entry.text;
  if (a.plan) return void putFeed(root, a.plan, PLAN_FEED, entry);
  const i = a.list.findIndex((x) => x.id === entry.id), e = i < 0 ? { id: rid("a"), at: now(), ...entry } : { ...a.list[i], ...entry };
  if (i < 0) a.list.push(e); else a.list[i] = e;
  if (a.list.length > MAX) a.list.shift();
  say(a);
}
// The plan exists: the request and the story move next to it.
export function bornAsk(root, a, id) {
  if (!a || a.plan) return false;
  a.plan = id;
  updateState(root, id, (s) => { s.request ??= { text: a.text, at: a.at }; if (a.page && a.status === "running") s.planning = { key: a.key, at: now() }; });
  for (const e of a.list.splice(0)) putFeed(root, id, PLAN_FEED, e);
  say(a);
  return true;
}
export function endAsk(root, a, status, error) {
  a.status = status === "ok" ? (a.plan ? "done" : "reply") : status; a.error = error;
  if (a.plan) updateState(root, a.plan, (s) => { delete s.planning; });
  say(a);
}
export const askView = (a) => ({ key: a.key, text: a.text, at: a.at, status: a.status, plan: a.plan, reply: a.reply, error: a.error, list: a.list });
// After a restart nobody is writing a plan any more.
export function settlePlanning(root) {
  for (const id of listPlans(root)) try { if (loadState(root, id).planning) updateState(root, id, (s) => { delete s.planning; }); } catch { /* not readable: the list says so */ }
}
