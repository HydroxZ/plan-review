// What Azure DevOps already answered, kept once per project in the user's own folder (~/.plan-kit), outside the repos:
// installing again, cleaning .plans or opening another folder with the same repos asks only for what is new.
// It is saved after every answer, so a download that stops half way goes on from there.
//   { workItems: { id: item }, missing: { id: day }, prs: { repo: { at, all, list } }, commitPrs: { sha: id | null }, noPr: { sha: day }, threads: { prId: notes } }
import fs from "node:fs";
import path from "node:path";
import { hash, homeDir, writeCache } from "./util.mjs";

const VERSION = 1, RETRY = 30 * 864e5;
export const memoryFile = (cfg) => path.join(homeDir(), `azure-${hash(`${cfg.url}|${cfg.project}`.toLowerCase())}.json`);
const empty = () => ({ v: VERSION, at: null, workItems: {}, missing: {}, prs: {}, commitPrs: {}, noPr: {}, threads: {} });
const read = (f) => { try { const j = JSON.parse(fs.readFileSync(f, "utf8")); return j.v === VERSION ? { ...empty(), ...j } : empty(); } catch { return empty(); } };

export class AzureMemory {
  // configs: { repo folder: { url, project, repo } }, all of one project
  constructor(cfg, configs) { this.cfg = cfg; this.configs = configs; this.file = memoryFile(cfg); this.data = read(this.file); this.got = { prs: 0, workItems: 0, threads: 0 }; }
  save() {
    try {
      const d = read(this.file), m = this.data; // another folder may have written in the meantime
      for (const k of ["workItems", "missing", "commitPrs", "noPr", "threads"]) m[k] = { ...d[k], ...m[k] };
      for (const [r, e] of Object.entries(d.prs)) if (!m.prs[r] || (m.prs[r].at ?? "") < (e.at ?? "")) m.prs[r] = e;
      m.at = new Date().toISOString(); m.project = this.cfg.project; m.url = this.cfg.url;
      writeCache(this.file, m, { mode: 0o600 });
    } catch { /* a home that cannot be written: it lasts as long as this reading */ }
  }
  // The answers that earlier versions kept inside .plans/history.json
  adopt(old) {
    if (!old) return; const m = this.data;
    m.workItems = { ...old.workItems, ...m.workItems }; m.commitPrs = { ...old.commitPrs, ...m.commitPrs }; for (const [sha, id] of Object.entries(m.commitPrs)) if (!id) m.noPr[sha] ??= new Date().toISOString();
    for (const [k, v] of Object.entries(old.threads ?? {})) { const id = k.split(":").pop(); m.threads[id] ??= v; }
    for (const [folder, e] of Object.entries(old.prs ?? {})) { const repo = this.configs[folder] && this.key(this.configs[folder]); if (repo && !m.prs[repo]) m.prs[repo] = { at: e.at, all: true, list: e.list ?? [] }; }
    this.save();
  }
  key(cfg) { return cfg.project === this.cfg.project ? cfg.repo : `${cfg.project}/${cfg.repo}`; }
  prsOf(cfg) { return this.data.prs[this.key(cfg)]?.list ?? []; }
  addPrs(cfg, prs) { const e = (this.data.prs[this.key(cfg)] ??= { at: null, all: false, list: [] }); for (const p of prs) if (!e.list.some((x) => x.id === p.id)) { e.list.push(p); this.got.prs++; } }
  // Completed PRs, newest first, a page at a time: it stops at the first page that is all known.
  async readPrs(api, cfg, { max = 500, page = 100 } = {}) {
    const e = (this.data.prs[this.key(cfg)] ??= { at: null, all: false, list: [] }), have = new Map(e.list.map((p) => [p.id, p])); let skip = 0, added = 0;
    for (;;) {
      const size = e.all && !skip ? 30 : page, r = await api.prs(cfg, { skip, top: size }); if (!r.ok) { if (added) this.save(); return r; }
      const news = r.data.filter((p) => p?.id && !have.has(p.id)); for (const p of news) { have.set(p.id, p); added++; }
      e.list = [...have.values()].sort((a, b) => b.id - a.id); skip += r.data.length; if (news.length) this.save();
      if (r.data.length < size || (e.all && !news.length) || skip >= max) break;
    }
    e.at = new Date().toISOString(); e.all = true; this.got.prs += added; this.save(); return { ok: true, added };
  }
  async readWorkItems(api, cfg, ids) {
    const m = this.data, want = ids.filter((n) => !m.workItems[n] && !(Date.now() - Date.parse(m.missing[n] ?? 0) < RETRY));
    for (let i = 0; i < want.length; i += 200) {
      const part = want.slice(i, i + 200), r = await api.workItems(cfg, part); if (!r.ok) return r;
      Object.assign(m.workItems, r.data); for (const n of part) if (!r.data[n]) m.missing[n] = new Date().toISOString(); // deleted, or a number that is not a task
      this.got.workItems += Object.keys(r.data).length; this.save();
    }
    return { ok: true };
  }
  async readThreads(api, cfg, prId) { const r = await api.threads(cfg, prId); if (r.ok) { this.data.threads[prId] = r.data; this.got.threads++; if (this.got.threads % 5 === 0) this.save(); } return r; }
  // Did somebody ask Azure lately?
  age() { const l = Object.values(this.configs).map((c) => Date.parse(this.data.prs[this.key(c)]?.at ?? 0) || 0); return l.length ? Date.now() - Math.min(...l) : Infinity; }
}
