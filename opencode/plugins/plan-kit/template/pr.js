// ================= the open pull requests: the list, and one of them. Same frame, same conversation; on the right the files, what is around, what to write.
const R = () => D.review, pv = { file: null, full: {}, code: {}, note: null, at: null, own: "", find: "", list: null, listError: null, jump: null, saving: {} };
const SEV = { fix: "Da sistemare", ask: "Da chiedere", idea: "Un'idea" }, RANKN = { fix: 0, ask: 1, idea: 2 };
const lineOf = (x) => (x.file ? `${base(x.file)}${x.line ? `, riga ${x.line}` : ""}` : "in generale");
const ago = (at) => { const d = Math.floor((new Date(new Date().toDateString()) - new Date(new Date(at).toDateString())) / 86400000); return !at || isNaN(d) ? "" : d <= 0 ? "aperta oggi" : d === 1 ? "aperta ieri" : d < 60 ? `aperta da ${d} giorni` : `aperta da ${Math.round(d / 30)} mesi`; };
const filesNow = () => R().files || [], worthIt = (f) => f.group !== "auto", isSeen = (f) => R().seen[f.path] === f.blob, isReading = () => R().read?.status === "running";
const sorted = (l) => [...l].sort((a, b) => RANKN[a.kind] - RANKN[b.kind] || filesNow().findIndex((f) => f.path === a.file) - filesNow().findIndex((f) => f.path === b.file) || (a.line || 0) - (b.line || 0));
const openNotes = () => sorted(R().notes.filter((n) => n.status === "open")), keptNotes = () => sorted(R().notes.filter((n) => n.status === "keep"));
const activeNote = () => { const l = openNotes(); return l.find((n) => n.id === pv.note) || l[0] || null; };
const curTab = () => { const v = view().split("/")[0]; return ["contesto", "commenti"].includes(v) ? v : "codice"; };
const curFile = () => { const p = view().startsWith("codice/") ? view().slice(7) : null, l = filesNow(); return l.find((f) => f.path === p) || l.find((f) => worthIt(f) && !isSeen(f)) || l[0] || null; };
const openFile = (path, line) => { pv.jump = { path, line }; const v = "codice/" + path; if (view() === v) render(); else location.hash = encodeURI(v).replace(/#/g, "%23"); };
const showNote = (n) => { pv.note = n.id; if (n.file && filesNow().some((f) => f.path === n.file)) openFile(n.file, n.line); render(); document.getElementById("nota-" + n.id)?.scrollIntoView({ block: "nearest", behavior: calm ? "auto" : "smooth" }); };
const inCode = (t) => String(t || "").split(/(`[^`\n]+`)/).map((x) => (x.length > 2 && x[0] === "`" ? h("code", null, x.slice(1, -1)) : x));
const placeBtn = (x) => (x.file ? h("button", { type: "button", class: "place", onclick: () => openFile(x.file, x.line) }, lineOf(x)) : null);
const kindTag = (n) => n.by === "me" ? h("span", { class: "kind" }, "Commento tuo") : h("span", { class: "kind " + n.kind }, SEV[n.kind], n.by === "code" ? h("span", { style: "font-weight:400;color:var(--mute)" }, ", trovata con un controllo automatico") : null);
const onAzure = (f) => (R().pr?.url ? `${R().pr.url}?_a=files&path=${encodeURIComponent("/" + f)}` : null);
const tellPr = (fn) => act(async () => { await fn(); D = { ...D, ...(await api("/data", null, "GET")), live: true, token: TOKEN }; render(); });

// ---------- your word on a note: then the next one, with its code
function decide(n, status) {
  const l = openNotes(), i = l.findIndex((x) => x.id === n.id), next = l[i + 1] || l.find((x) => x.id !== n.id); n.status = status;
  act(() => api("/note/" + n.id, { status })); if (status !== "open" && next) showNote(next); else { pv.note = status === "open" ? n.id : null; render(); }
}
const noteActs = (n, keys) => [h("button", { type: "button", class: "sm" + (keys ? " go" : ""), onclick: () => decide(n, "keep") }, "Tieni il commento", keys ? h("kbd", { "aria-hidden": "true" }, "T") : null), h("button", { type: "button", class: "sm", onclick: () => decide(n, "no") }, "Lascia stare", keys ? h("kbd", { "aria-hidden": "true" }, "X") : null),
  D.agents ? h("button", { type: "button", class: "open", style: "margin-left:4px", onclick: () => { pv.at = { note: n.id, file: n.file, line: n.line, code: n.code, name: n.title }; ui.wide = false; render(); writeBox.area.focus(); } }, "Chiedi") : null];

// ---------- the conversation
const PHASE = { azure: "Chiedo ad Azure di questa PR…", git: "Scarico il codice, senza toccare la tua cartella…", look: "Guardo cosa cambia…" };
function prWords() {
  const f = filesNow(), real = f.filter(worthIt), add = real.reduce((n, x) => n + x.add, 0), del = real.reduce((n, x) => n + x.del, 0), W = { db: "il database", dati: "i dati che viaggiano", logica: "la logica", chiamate: "le chiamate", schermate: "le schermate" }, t = Object.keys(W).filter((g) => f.some((x) => x.group === g)).map((g) => W[g]);
  return `${count(real.length, "file", "file")} da leggere, ${num1(add)} ${add === 1 ? "riga nuova" : "righe nuove"}${del ? ` e ${num1(del)} ${del === 1 ? "tolta" : "tolte"}` : ""}.${t.length ? ` Tocca ${t.length > 1 ? t.slice(0, -1).join(", ") + " e " + t.at(-1) : t[0]}.` : ""}${real.length > 1 ? " A destra li trovi nell'ordine in cui conviene leggerli." : ""}`;
}
function prTalk() {
  const r = R(), out = [], add = (key, sig, make) => out.push({ key, sig: String(sig), make }), pr = r.pr, ready = r.files.length > 0, on = isReading(), read = r.read || {};
  if (pr) add("head", pr.by + pr.created, () => eventLine([pr.by, ago(pr.created)].filter(Boolean).join(", ")));
  if (r.error && !ready) add("bad", "bad" + r.error, () => h("section", { class: "ask1" }, h("b", null, "Non riesco ad aprirla"), h("p", null, r.error), h("div", { class: "actions" }, btn("Riprova", () => tellPr(() => api("/refresh")), { main: true }))));
  else if (!ready) add("wait", r.phase + "w", () => (r.phase ? h("div", { class: "doing", role: "status" }, PHASE[r.phase]) : h("p", { class: "muted", style: "margin:0" }, "In questa PR non cambia nessun file.")));
  if (!ready) return out;
  if (r.warn) add("warn", r.warn, () => h("p", { class: "small warn", style: "margin:0" }, r.warn));
  if (r.cut) add("cut", "cut", () => h("p", { class: "small warn", style: "margin:0" }, "Le modifiche sono tantissime: i controlli automatici ne hanno viste una parte. I file li puoi aprire tutti."));
  add("size", r.head + r.files.length, () => said(prWords()));
  if (!on && !read.sha && D.agents) add("start", "start" + (read.status || "") + (read.error || "") + !!ui.busy, () => h("section", { class: "ask1" }, h("b", null, read.status ? (read.status === "stopped" ? "Mi sono fermato" : "Non sono riuscito a finirla") : "Vuoi che la legga io?"), h("p", null, read.error || (read.status ? "Posso ripartire da capo." : "Ti dico cosa fa, cosa non torna e cosa chiedere a chi l'ha scritta. Su Azure non scrivo niente.")), h("div", { class: "actions" }, btn(read.status ? "Riprova" : "Leggila", () => tellPr(() => api("/read")), { main: true, off: !!ui.busy }))));
  if (on || (feeds.lettura || []).length) add("story", on + "|" + (read.ms || ""), () => (on ? story("lettura", true) : fold("lettura", `Letta in ${secs(read.ms)}`, story("lettura", false), { ok: true })));
  else if (read.sha) loadFeed("lettura");
  if (r.summary && !(on && read.mode !== "new")) add("sum", r.summary, () => { const x = said(r.summary); x.id = "riassunto"; return x; });
  if (on) return talkRows(out, add);
  // Until the agent has read it, the main button is «Leggila»: the notes of the code wait closed.
  const l = openNotes(), start = !read.sha && D.agents, act1 = start ? l.find((n) => n.id === pv.note) : activeNote(), kept = keptNotes(), no = r.notes.filter((n) => n.status === "no");
  if (l.length) add("many", "m" + l.length, () => eventLine(l.length === 1 ? "Una cosa da guardare" : `${count(l.length, "", "cose").replace(/^./, (c) => c.toUpperCase())} da guardare`));
  l.forEach((n, i) => add("n" + n.id, `${n === act1}${i === 0}${n.line}${n.gone}${n.comment}`, () => (n === act1 ? noteCard(n) : noteRow2(n, i === 0))));
  if (!l.length && (read.sha || kept.length)) add("allseen", "a" + kept.length + !!read.sha, () => h("div", { class: "ai voice" }, md(kept.length ? `Hai guardato tutto. ${kept.length === 1 ? "Un commento è pronto" : `${count(kept.length, "", "commenti")} sono pronti`} da incollare nella PR.` : r.notes.length ? "Hai guardato tutto: non c'è niente da scrivere." : "Non ho trovato niente da sistemare."), kept.length ? h("div", { class: "actions" }, btn("Vai ai commenti", () => go("commenti"), { main: true })) : null));
  if (kept.length || no.length) add("done", "d" + kept.map((n) => n.id).join() + no.map((n) => n.id).join(), () => fold("decise", [kept.length && plural(kept.length, "da scrivere", "da scrivere"), no.length && plural(no.length, "lasciata stare", "lasciate stare")].filter(Boolean).join(", "), h("div", null, [...kept, ...no].map((n) => h("div", { class: "spot" }, h("div", { class: "txt" }, h("b", { style: "font-weight:500" }, n.title), h("div", { class: "small muted" }, `${lineOf(n)}${n.solved ? ", risolta" : ""}`)), h("button", { type: "button", class: "sm", onclick: () => decide(n, "open") }, "Riaprila"))))));
  return talkRows(out, add);
}
function talkRows(out, add) { const r = R(), on = isReading();
  for (const c of R().comments) c.messages.forEach((m, i) => { const last = i === c.messages.length - 1, live = last && notesLive[c.id]; add(`q${c.id}-${i}`, `${m.status}|${m.text.length}|${live ? live.shown + (live.doing || "") : ""}|${i === c.messages.length - 1}`, () => askRow(c, m, last, i)); });
  if (r.fresh && !on && D.agents) add("fresh", r.head + !!ui.busy, () => h("section", { class: "ask1" }, h("b", null, "È cambiata da quando l'ho letta"), h("p", null, "Guardo solo le modifiche nuove, e ti dico quali note sono risolte."), h("div", { class: "actions" }, btn("Leggi le novità", () => tellPr(() => api("/read", { only: "new" })), { main: true }), btn("Rileggi tutto", () => tellPr(() => api("/read")), { flat: true }))));
  return out;
}
const noteCard = (n) => h("section", { class: "ask1", id: "nota-" + n.id, "aria-label": n.title }, kindTag(n), h("b", { style: "font-size:16px;line-height:1.4" }, n.title), n.text ? h("p", null, inCode(n.text)) : null, n.gone ? h("p", { class: "warn" }, "La riga di cui parlava non c'è più.") : placeBtn(n), n.comment ? h("div", { class: "would" }, inCode(n.comment)) : null, h("div", { class: "actions" }, noteActs(n, true)));
const noteRow2 = (n, first) => h("button", { type: "button", class: `nrow ${n.kind}${first ? " first" : ""}`, onclick: () => showNote(n) }, h("i", { "aria-hidden": "true" }), h("span", null, h("span", { class: "sr" }, SEV[n.kind] + ": "), n.title, h("span", null, lineOf(n))));
function askRow(c, m, last, i) {
  if (m.by === "user") return h("div", { class: "me", id: `m-${c.id}-${i}` }, c.place && !i ? h("button", { type: "button", class: "q", onclick: () => openFile(c.place.file, c.place.line) }, lineOf(c.place)) : null, m.text);
  const l = last && notesLive[c.id], text = l ? l.text.slice(0, l.shown) : m.text, writes = last && (m.status === "running" || (l && l.shown < l.text.length));
  return h("div", { class: "ai" + (writes && text ? " caret" : "") }, text ? md(text) : null, writes && !text ? h("div", { class: "doing", role: "status" }, (l && l.doing) || "Ci guardo…") : null, writes ? null : m.status === "failed" ? h("div", { class: "muted small" }, "Non sono riuscito a rispondere: prova a chiederlo di nuovo.") : m.status === "stopped" ? h("div", { class: "muted small" }, "Risposta fermata.")
    : text ? h("button", { type: "button", class: "open", style: "align-self:flex-start", onclick: () => tellPr(async () => { await api("/note", { comment: text, ...(c.place || {}) }); toast("✓ tra i commenti da scrivere"); }) }, "Usala come commento") : null);
}
function drawPrTalk() {
  const box = document.getElementById("msgs"); if (!box || !frame) return; const low2 = !box.childElementCount || box.scrollHeight - box.scrollTop - box.clientHeight < 90, was = box.scrollTop, on = isReading(), ended = pv.on && !on; pv.on = on;
  sync(box, prTalk(), rowNodes); drawFeed(); drawPrWrite(); const at = (el, up) => Math.min(box.scrollHeight, el.offsetTop - box.offsetTop - up), sum = document.getElementById("riassunto"), first = box.querySelector(":scope > .ask1");
  box.scrollTop = ended && sum ? at(sum, 16) : !low2 ? was : first && !R().comments.length && !on ? at(sum && first.offsetTop - sum.offsetTop < box.clientHeight - 200 ? sum : first, sum ? 16 : 70) : box.scrollHeight; // when it has finished, its words first
}
const waitingPr = () => isReading() || R().comments.some((c) => c.messages.at(-1)?.status === "running");
async function sendPr(text) { const at = pv.at && { ...pv.at }; await api("/ask", { text, at: at || undefined }); pv.at = null; D = { ...D, ...(await api("/data", null, "GET")), live: true, token: TOKEN }; render(); talkDown(); return true; }
async function ownComment() { const text = writeBox.area.value.trim(), at = pv.at || {}; if (!text) { writeBox.area.focus(); return; } await tellPr(async () => { await api("/note", { comment: text, file: at.file, line: at.line, code: at.code }); writeBox.area.value = ""; writeBox.fit(); pv.at = null; }); }
function drawPrWrite() {
  const w = writeBox, at = pv.at, ready = R().files.length > 0; w.area.disabled = !ready || !D.agents && !at; w.area.placeholder = !D.agents ? (at ? "Scrivi il tuo commento" : "Per fare domande aprila con /plan pr") : at ? (at.note ? "Chiedi di questa nota" : "Chiedi, o scrivi un commento tuo") : "Chiedi qualcosa su questa PR";
  const chip1 = at ? (at.name || lineOf(at)) : "", sig = chip1 + !!at?.note; if (w.said !== sig) { w.said = sig; w.ctx.replaceChildren(...(at ? [h("div", { class: "ctx" }, h("span", null, chip1), h("button", { type: "button", "aria-label": "Togli il riferimento", onclick: () => { pv.at = null; render(); w.area.focus(); } }, icon("x", { size: 14 })))] : [])); w.left.replaceChildren(...(at && !at.note ? [h("button", { type: "button", onclick: ownComment }, "Tienilo come commento mio")] : ["Su Azure non scrivo niente"])); }
  const mode = waitingPr() && !w.area.value.trim() ? "stop" : "send"; if (w.mode !== mode || !w.drawn) { w.mode = mode; w.drawn = true; w.send.replaceChildren(icon(mode === "stop" ? "stop" : "up", { size: 18 })); w.send.setAttribute("aria-label", mode === "stop" ? "Ferma" : "Invia"); } w.send.disabled = !D.agents;
  const t = R().used ? `${tok(R().used)} token` : ""; if (w.right.textContent !== t) w.right.textContent = t;
}

// ---------- the code: the files in the order to read them, one at a time
async function loadCode(f) {
  const full = !!pv.full[f.path], k = `${R().head}|${full}|${f.path}`; if (pv.code[k]) return pv.code[k]; const c = pv.code[k] = { wait: true };
  try { const x = await api(`/code?path=${encodeURIComponent(f.path)}${full ? "&full=1" : ""}`, null, "GET"); pv.code[k] = x; } catch (e) { pv.code[k] = { error: e.message }; } render(); return c;
}
// The part of a line that really changed, when a line takes the place of another
function pairs(lines) {
  const out = new Map(); for (let i = 0; i < lines.length;) {
    if (lines[i][0] !== "-") { i++; continue; } let a = i; while (lines[i]?.[0] === "-") i++; let b = i; while (lines[i]?.[0] === "+") i++; 
    for (let k = 0; k < Math.min(b - a, i - b); k++) { const x = lines[a + k][2], y = lines[b + k][2]; let s = 0, e = 0; while (s < x.length && s < y.length && x[s] === y[s]) s++; while (e < x.length - s && e < y.length - s && x.at(-1 - e) === y.at(-1 - e)) e++; if (s + e < Math.max(x.length, y.length) * 0.5) continue; out.set(a + k, [s, x.length - e]); out.set(b + k, [s, y.length - e]); }
  } return out;
}
const chatAt = (t) => h("div", { class: "nt" }, h("div", { class: "small muted" }, `${t.by || "Un collega"} su Azure${t.open ? "" : ", chiuso"}`), h("p", null, inCode(t.text)), t.replies.map((x) => h("p", { class: "small" }, h("b", null, x.by + ": "), x.text)));
const noteAt = (n) => h("div", { class: `nt ${n.kind}${n === activeNote() ? " on" : ""}`, id: "qui-" + n.id }, kindTag(n), h("b", null, inCode(n.title)), n.text ? h("p", null, inCode(n.text)) : null, n.status === "open" ? h("div", { class: "acts" }, noteActs(n)) : h("div", { class: "small " + (n.status === "keep" ? "ok" : "muted") }, n.solved ? "Risolta dalle ultime modifiche" : "Tra i commenti da scrivere"));
function codeOf(f, c) {
  const r = R(), here = r.notes.filter((n) => n.file === f.path && n.status !== "no"), talk = (r.talk || []).filter((t) => t.file === f.path), lines = c.lines || [], mk = pairs(lines), has = new Set(lines.map((l) => l[1]).filter(Boolean)), loose = [...here.filter((n) => !has.has(n.line)).map(noteAt), ...talk.filter((t) => !has.has(t.line)).map(chatAt)], done = new Set();
  const text = (t, i) => { const m = mk.get(i); return m && m[1] > m[0] ? [t.slice(0, m[0]), h("mark", null, t.slice(...m)), t.slice(m[1])] : t || " "; };
  return [loose, !lines.length ? h("p", { class: "muted", style: "margin:0" }, f.binary ? "È un file binario: non si può mostrare." : f.from ? "Cambia solo il nome del file." : "Non cambia nessuna riga di testo.") : h("div", { class: "cd" }, lines.flatMap(([s, n, t], i) => {
    if (s === "@") return [h("div", { class: "hh" }, h("span", { "aria-hidden": "true" }, "···"), t)]; const on = pv.at && !pv.at.note && pv.at.file === f.path && pv.at.line === n && n;
    const row = h("div", { class: `r${s === "+" ? " a" : s === "-" ? " d" : ""}${on ? " sel" : ""}`, id: n ? "L" + n : null }, n ? h("button", { type: "button", class: "n", tabindex: i ? "-1" : "0", title: "Chiedi o commenta questa riga", "aria-label": `Riga ${n}: chiedi o commenta`, onclick: () => { pv.at = on ? null : { file: f.path, line: n, code: t }; ui.wide = false; render(); if (pv.at) writeBox.area.focus({ preventScroll: true }); } }, n) : h("span", { class: "n" }), h("span", { class: "s" }, s === " " ? "" : s === "-" ? "−" : "+"), h("span", { style: "min-width:0" }, text(t, i)));
    if (!n || done.has(n)) return [row]; done.add(n); return [row, ...here.filter((x) => x.line === n).map(noteAt), ...talk.filter((x) => x.line === n).map(chatAt)];
  }), c.more ? h("div", { class: "hh" }, `… altre ${c.more} righe: apri il file`) : null)];
}
function prCodeSheet() {
  const r = R(), l = filesNow(), f = curFile(); if (!l.length) return [h("div", { style: "padding:28px 32px" }, h("p", { class: "muted", style: "margin:0" }, r.error ? "" : r.phase ? "Il codice arriva qui tra poco." : "Nessun file.")), null, ""];
  loadCode(f); const c = pv.code[`${r.head}|${!!pv.full[f.path]}|${f.path}`] || { wait: true }, find = pv.find.toLowerCase(), read = l.filter(worthIt), seen = read.filter(isSeen).length, i = l.indexOf(f), next = [...l.slice(i + 1), ...l.slice(0, i)].find((x) => worthIt(x) && !isSeen(x)), n = (x) => r.notes.filter((y) => y.file === x.path && y.status === "open");
  const row = (x) => { const ns = n(x), s = isSeen(x), d = x.path.split("/").slice(0, -1); return h("button", { type: "button", class: "f1" + (s ? " seen" : ""), "aria-current": x === f ? "true" : null, title: x.path, "data-path": x.path, onclick: () => openFile(x.path) }, s ? icon("ok", { size: 15, cls: "ok" }) : h("span", { class: "o", "aria-hidden": "true" }), h("span", { class: "nm" }, base(x.path), s ? h("span", { class: "sr" }, ", visto") : null), ns.length ? h("span", { class: "q" + (ns.some((y) => y.kind === "fix") ? " fix" : ""), title: plural(ns.length, "cosa da guardare", "cose da guardare") }, ns.length) : h("span"), h("span", { class: "dr" }, h("span", { class: "ok" }, `+${x.add}`), x.del ? h("span", { class: "bad" }, ` −${x.del}`) : null, d.length ? ` · ${d.slice(-2).join("/")}` : "")); };
  const left = h("nav", { class: "pf", id: "pf", "aria-label": "File della PR" }, l.length > 20 ? h("label", null, h("span", { class: "sr" }, "Cerca un file"), h("input", { type: "search", id: "cercafile", value: pv.find, placeholder: "Cerca un file", oninput: (e) => { pv.find = e.target.value; render(); } })) : null,
    Object.entries(D.groups).map(([g, name]) => { const x = l.filter((y) => y.group === g && (!find || y.path.toLowerCase().includes(find))); return x.length ? h("div", { class: "g" }, h("h3", null, name), x.map(row)) : null; }));
  const right = h("div", { class: "pc", id: "pc", tabindex: "-1" }, h("div", { class: "hd1" }, h("div", { style: "min-width:0;flex:1 1 300px" }, h("h1", null, base(f.path)), h("div", { class: "where" }, f.path.split("/").slice(0, -1).join("/") || "nella cartella principale"), h("div", { class: "small muted" }, [f.kind === "new" ? "File nuovo" : f.kind === "gone" ? "File tolto" : f.from ? `Prima era ${f.from}` : null, r.here || f.kind ? null : "L'editor apre il file che hai sul PC, non questa versione"].filter(Boolean).join(". "))),
      h("div", { class: "acts" }, f.binary || f.kind === "new" || f.kind === "gone" ? null : h("button", { type: "button", class: "open", id: "tutto", onclick: () => { pv.full[f.path] = !pv.full[f.path]; pv.jump = null; render(); } }, pv.full[f.path] ? "Solo le modifiche" : "Tutto il file"), f.kind === "gone" || (f.kind === "new" && !r.here) ? null : openIn(r.repo, f.path, f.at), onAzure(f.path) ? h("a", { class: "open", href: onAzure(f.path), target: "_blank", rel: "noopener noreferrer" }, "Apri su Azure") : null)),
    c.wait ? h("p", { class: "muted", style: "margin:0" }, "Leggo il file…") : c.error ? h("p", { class: "warn", style: "margin:0" }, c.error) : codeOf(f, c));
  const mark = (on) => { if (on) r.seen[f.path] = f.blob; else delete r.seen[f.path]; act(() => api("/seen", { path: f.path, on })); };
  const bar = bar2(`${plural(seen, "file visto", "file visti")} su ${read.length}`, isSeen(f) ? btn("Non l'ho visto", () => { mark(false); render(); }, { flat: true }) : null, btn(!next && (isSeen(f) || seen === read.length - 1) ? "Finito, vai ai commenti" : isSeen(f) ? "Prossimo file" : "Visto, avanti", () => { if (worthIt(f)) mark(true); if (next) openFile(next.path); else go("commenti"); }, { main: true, id: "avanti" }));
  return [[left, right], bar, "pr"];
}

// ---------- around the code: the task, who else uses it, what the colleagues said
function aroundSheet() {
  const r = R(), pr = r.pr || {}, t = r.task, crit = r.criteria || [], b = D.blast, MK = { ok: icon("ok", { cls: "ok" }), missing: icon("x", { cls: "bad" }) }, WORD = { ok: "C'è", missing: "Manca", unclear: "Non si capisce dal codice" }, link = (u, x) => (/^https?:\/\//.test(u || "") ? h("a", { href: u, target: "_blank", rel: "noopener noreferrer" }, x) : x);
  const use = (b?.targets || []).map((x) => ({ x, l: x.points.filter((p) => ["out", "check"].includes(p.status)) })).filter((y) => y.l.length), talk = r.talk || [];
  return [[h("div", { style: "display:flex;flex-direction:column;gap:8px" }, h("h1", null, pr.title || `PR ${r.id}`), h("p", { class: "lead" }, [pr.by, `${pr.branch} → ${pr.target}`, ago(pr.created), pr.draft ? "bozza" : null].filter(Boolean).join(", ")), pr.conflicts ? h("p", { class: "warn", style: "margin:0" }, "Azure dice che ci sono conflitti: va aggiornata prima del merge.") : null),
    pr.description ? h("section", null, h("h2", null, "Come la descrive chi l'ha scritta"), longText("descr", pr.description)) : null,
    h("section", null, h("h2", null, "Fa quello che chiede il task?"), t ? h("p", { style: "margin:0" }, link(t.url, `#${t.id} ${t.title}`), t.state ? h("span", { class: "muted" }, `, ${t.state}`) : null) : h("p", { class: "muted", style: "margin:0" }, "Alla PR non è collegato nessun task."),
      crit.length ? h("ul", { class: "crit" }, crit.map((c) => h("li", null, MK[c.status]?.cloneNode(true) || h("span", { class: "o", "aria-hidden": "true" }), h("span", null, c.text, h("small", null, `${WORD[c.status]}${c.note ? `: ${c.note}` : ""}`), c.file ? h("button", { type: "button", class: "q1", onclick: () => openFile(c.file, c.line) }, lineOf(c)) : null)))) : t ? h("div", { class: "muted" }, t.acceptance ? [h("p", { style: "margin:0 0 6px" }, r.read?.sha ? "L'agente non ha risposto punto per punto. Il task chiede:" : "Se me la fai leggere, ti dico punto per punto. Il task chiede:"), h("p", { style: "margin:0;color:var(--ink)" }, t.acceptance)] : "Il task non ha criteri di accettazione.") : null),
    h("section", null, h("h2", null, "Chi altro usa quello che cambia"), r.searching ? h("div", { class: "doing", id: "cerco" }, searching()) : !b ? h("p", { class: "muted", style: "margin:0" }, "Non c'è niente da cercare: non cambiano contratti, logica o componenti.") : !use.length ? h("p", { style: "margin:0" }, b.partial ? "Finora non ho trovato altri punti, ma la ricerca non è completa." : "Fuori da questa PR non ho trovato altri punti che lo usano.") : use.slice(0, 12).map(({ x, l }) => h("div", { class: "reach" }, h("p", null, whatIs(x), x.isNew ? ": è nuovo, chi non lo usa non cambia." : `: ${plural(l.length, "punto", "punti")} fuori da questa PR.`), l.slice(0, 8).map((p) => h("div", { class: "spot" }, h("div", { class: "txt" }, h("b", null, p.name), ` · ${p.use}${p.pages?.length ? ` · in ${p.pages.slice(0, 2).join(", ")}` : ""}`, h("div", null, h("code", null, `${nameOf(p.repo)} · ${p.file}:${p.line}`))), h("div", { class: "acts" }, openIn(p.repo, p.file, p.line)))), l.length > 8 ? h("p", { class: "muted small" }, `e altri ${l.length - 8}`) : null)), b ? partialNote(b) : null,
      b ? h("p", { class: "small muted", style: "margin:0" }, "Lo cerca il codice, senza AI, nei repo come li hai adesso sul PC.") : null),
    talk.length ? h("section", null, h("h2", null, "Cosa hanno già scritto i colleghi"), h("div", { class: "said" }, talk.map((x) => h("div", null, h("div", { class: "small muted" }, `${x.by || "Un collega"}${x.open ? "" : ", chiuso"}`), h("p", null, x.text), x.replies.map((y) => h("p", { class: "small" }, h("b", null, y.by + ": "), y.text)), x.file && filesNow().some((f) => f.path === x.file) ? h("button", { type: "button", class: "q1", onclick: () => openFile(x.file, x.line) }, lineOf(x)) : null)))) : null],
  bar2("", pr.url ? outLink(pr.url, "Apri la PR su Azure") : null), ""];
}

// ---------- what to write in the PR: texts to copy, never sent from here
const wholeText = (l) => l.map((n) => `**${n.file ? lineOf(n) : "In generale"}**\n${n.comment || n.title}`).join("\n\n");
function writeSheet() {
  const l = keptNotes(), left = openNotes().length, pr = R().pr || {};
  const one = (n) => { const a = h("textarea", { rows: 1, id: "testo-" + n.id, "aria-label": `Commento su ${lineOf(n)}`, "data-keep": "1", oninput: () => { a.style.height = "auto"; a.style.height = a.scrollHeight + "px"; n.comment = a.value; clearTimeout(pv.saving[n.id]); pv.saving[n.id] = setTimeout(() => act(() => api("/note/" + n.id, { comment: a.value })), 500); } }); a.value = n.comment || n.title; setTimeout(() => { a.style.height = "auto"; a.style.height = a.scrollHeight + "px"; }, 0);
    return h("div", { class: "paper" }, h("div", { class: "p" }, h("div", { class: "cap" }, n.file ? h("button", { type: "button", class: "q1", onclick: () => openFile(n.file, n.line) }, lineOf(n)) : h("span", null, "In generale"), h("span", { class: "actions" }, n.file && onAzure(n.file) ? h("a", { class: "open", href: onAzure(n.file), target: "_blank", rel: "noopener noreferrer" }, "Apri il file su Azure") : null, h("button", { type: "button", class: "sm", onclick: (e) => copyText(a.value, e.currentTarget) }, "Copia"), h("button", { type: "button", class: "open", style: "color:var(--mute)", onclick: () => decide(n, "no") }, "Togli"))), n.solved ? h("div", { class: "small ok" }, "Le ultime modifiche la risolvono: forse non serve più.") : null, a)); };
  const gen = h("textarea", { rows: 2, id: "generale", placeholder: "Per esempio: bella pulizia, due cose da sistemare prima del merge", "aria-label": "Commento generale", "data-keep": "1", oninput: (e) => { pv.own = e.target.value; } }); gen.value = pv.own;
  return [[h("div", { style: "display:flex;flex-direction:column;gap:8px" }, h("h1", null, "Cosa scrivere nella PR"), h("p", { class: "lead" }, l.length ? "Puoi cambiare i testi qui. Poi li copi e li incolli tu: da questa pagina su Azure non parte niente." : "Qui trovi i commenti che scegli di tenere. Da questa pagina su Azure non parte niente.")),
    left ? h("p", { class: "warn", style: "margin:0" }, left === 1 ? "Ti resta una nota da guardare. " : `Ti restano ${left} note da guardare. `, h("button", { type: "button", class: "open", onclick: () => showNote(activeNote()) }, "Vai alla prima")) : null, l.length ? h("section", null, l.map(one)) : null,
    h("section", null, h("h2", null, "Un commento generale"), gen, h("div", { class: "actions" }, h("button", { type: "button", class: "sm", onclick: () => { if (!pv.own.trim()) return gen.focus(); tellPr(async () => { await api("/note", { comment: pv.own }); pv.own = ""; }); } }, "Aggiungilo")))],
  bar2(l.length ? plural(l.length, "commento pronto", "commenti pronti") : "", l.length > 1 ? copyBtn("Copia tutti in un testo solo", wholeText(l), "big") : null, pr.url ? outLink(pr.url, "Apri la PR su Azure") : null), ""];
}

// ---------- the frame
const PR_TABS = () => [["codice", "Codice"], ["contesto", "Contesto"], ["commenti", `Commenti${keptNotes().length ? ` (${keptNotes().length})` : ""}`]];
function prState() { const r = R(), n = openNotes().length; return isReading() ? ["La sto leggendo", "live"] : !r.files.length ? [r.error ? "Non si apre" : "Un momento", r.error ? "you" : "live"] : n ? [n === 1 ? "Una da guardare" : `${n} da guardare`, "you"] : r.read?.sha ? ["Guardata", "ok"] : ["Da leggere", ""]; }
function drawPr(app) {
  const r = R(), a = document.activeElement; if (!frame) {
    writeBox = buildWrite(sendPr, () => api("/stop").catch(() => {})); writeBox.after = drawPrWrite; writeBox.aim.style.display = "none";
    frame = { off: h("div"), head: h("div", { class: "crumbs" }), msgs: h("div", { class: "msgs", id: "msgs", role: "log", "aria-label": "Conversazione", tabindex: "0" }), main: h("main", { "aria-label": "Il foglio" }), tip: h("div", { style: "display:contents" }) };
    frame.shell = h("div", { class: "shell" }, h("section", { class: "talk", "aria-label": "Conversazione con l'agente" }, frame.head, frame.msgs, writeBox.el), divider(), h("div", { class: "sheet" }, frame.main)); if (size.w) { frame.shell.style.setProperty("--tw", size.w + "px"); app.style.setProperty("--tw", size.w + "px"); } app.replaceChildren(frame.off, frame.shell, frame.tip);
  }
  const n = openNotes().length, title = r.pr?.title || `PR ${r.id}`; document.title = `${n && !isReading() ? "● " : ""}PR ${r.id} · ${title}`; frame.off.replaceChildren(...[offline()].filter(Boolean)); if (ui.wide) frame.shell.dataset.wide = "1"; else delete frame.shell.dataset.wide; frame.shell.dataset.side = ui.side || "talk";
  if (frame.sig !== title) { frame.sig = title; frame.head.replaceChildren(...[h("a", { class: "back", href: "/prs?t=" + TOKEN, "aria-label": "Le PR aperte" }, icon("back", { size: 18 })), h("b", { title }, title), r.pr ? h("span", null, "PR " + r.id) : null].filter(Boolean)); }
  frame.tip.replaceChildren(...(ui.toast ? [h("div", { class: "toast" + (ui.toast.startsWith("✗") ? " bad" : ""), role: "status" }, ui.toast)] : [])); drawPrTalk();
  if (a?.dataset?.keep && a.value && frame.main.contains(a)) { if (!deferred) { deferred = true; a.addEventListener("blur", () => { deferred = false; setTimeout(render, 150); }, { once: true }); } return; }
  const tab = curTab(), [body, bar, cls] = tab === "contesto" ? aroundSheet() : tab === "commenti" ? writeSheet() : prCodeSheet(), key = tab + (tab === "codice" ? curFile()?.path : ""), state = prState(), same = frame.key === key, at = (id) => document.getElementById(id)?.scrollTop || 0, was = { sheet: at("sheet"), pf: at("pf"), pc: at("pc") }, focus = a && frame.main.contains(a) && a.id, sel = focus && "selectionStart" in a ? a.selectionStart : null;
  frame.main.replaceChildren(...[h("div", { class: "top2" }, h("nav", { "aria-label": "Fogli" }, h("a", { href: "#", class: "only-narrow", onclick: (e) => { e.preventDefault(); ui.side = "talk"; render(); } }, icon("back"), h("span", { class: "sr" }, "Torna alla conversazione")), PR_TABS().map(([k, l]) => h("a", { "aria-current": k === tab ? "page" : null, ...to(k) }, l))),
      h("div", { class: "end" }, state[1] === "you" && n ? h("button", { type: "button", id: "stato", class: "state you", title: "Vai alla prossima da guardare", onclick: () => { ui.wide = false; showNote(activeNote()); toWaiting(); } }, state[0]) : h("span", { class: "state " + (state[1] === "live" ? "" : state[1]), role: "status" }, state[1] === "live" ? h("span", { class: "vivo", "aria-hidden": "true" }) : null, state[0]), h("button", { type: "button", id: "largo", class: "i", title: ui.wide ? "Mostra la conversazione" : "Solo il foglio, a tutta larghezza", "aria-label": ui.wide ? "Mostra la conversazione" : "Solo il foglio, a tutta larghezza", onclick: () => setWide(!ui.wide) }, icon(ui.wide ? "side" : "wide", { size: 18 })))),
    h("div", { class: "in1 " + cls, id: "sheet", tabindex: "-1" }, h("div", { class: "col" }, body)), bar].flat(9).filter(Boolean));
  frame.key = key; const set = (id, y) => { const el = document.getElementById(id); if (el) el.scrollTop = y; }; set("pf", was.pf); if (same) { set("sheet", was.sheet); set("pc", was.pc); }
  if (tab === "codice" && !same) document.querySelector(".pf [aria-current]")?.scrollIntoView({ block: "nearest" });
  const j = pv.jump; if (j && tab === "codice" && curFile()?.path === j.path && document.querySelector(".cd")) { pv.jump = null; const el = j.line && document.getElementById("L" + j.line), pc = document.getElementById("pc"); if (el) { pc.scrollTop = el.offsetTop - pc.offsetTop - pc.clientHeight / 3; el.classList.add("flash"); } else pc.scrollTop = 0; }
  if (focus) { const el = document.getElementById(focus); if (el) { el.focus({ preventScroll: true }); if (sel != null) try { el.setSelectionRange(sel, sel); } catch {} } }
}
function prKeys(e) {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName); if (e.key === "Escape") { if (pv.at) { pv.at = null; render(); } return; } if (!R() || typing || e.metaKey || e.ctrlKey || e.altKey || ui.busy) return;
  const k = e.key.toLowerCase(), n = activeNote(), hit = (f) => { e.preventDefault(); f(); }; if (k === "v" && curTab() === "codice") hit(() => document.getElementById("avanti")?.click()); else if (n && k === "n") hit(() => { const l = openNotes(); showNote(pv.note === n.id ? l[(l.indexOf(n) + 1) % l.length] : n); }); else if (n && k === "t") hit(() => decide(n, "keep")); else if (n && k === "x") hit(() => decide(n, "no"));
}

// Back on this tab after a while: the server looks again if there is something new.
if (REV) { let at = Date.now(); addEventListener("focus", () => { if (Date.now() - at > 90000) { at = Date.now(); refresh(); } }); }

// ---------- the list
async function loadPrs(again) { try { pv.listError = null; pv.list = await call("/api/prs" + (again ? "?again=1" : ""), null, "GET"); } catch (e) { pv.listError = e.message; } render(); }
let prsEl = null;
function drawPrs(app) {
  document.title = "PR aperte"; app.className = "one"; if (!prsEl) {
    const el = h("input", { type: "text", id: "qualepr", placeholder: "Numero o link di una PR", "aria-label": "Numero o link di una PR" }), find = async (e) => { e.preventDefault(); if (!el.value.trim()) return el.focus(); try { const r = await call("/api/prs/find", { text: el.value }); location.href = `/${r.key}?t=${TOKEN}`; } catch (x) { toast("✗ " + x.message); } };
    prsEl = { off: h("div"), rest: h("div", { style: "display:contents" }), tip: h("div", { style: "display:contents" }) };
    app.replaceChildren(prsEl.off, h("main", { class: "home" }, h("div", { style: "display:flex;flex-direction:column;gap:16px" }, h("div", null, h("a", { href: "/?t=" + TOKEN, style: "display:inline-flex;align-items:center;gap:6px;min-height:36px;color:var(--mute);text-decoration:none" }, icon("back"), "Tutti i piani")), h("h1", null, "Quale PR guardiamo?"), h("form", { class: "findpr", onsubmit: find }, el, h("button", { type: "submit" }, "Apri"))), prsEl.rest), prsEl.tip); loadPrs();
  }
  const l = pv.list?.list, row = (x) => h("a", { href: `/${x.key}?t=${TOKEN}` }, h("span", null, h("b", null, x.title, h("span", { style: "font-weight:400;color:var(--mute)" }, ` #${x.id}`)), h("span", null, [x.group === "mine" ? null : x.by, x.repo, ago(x.created), x.draft ? "bozza" : null].filter(Boolean).join(", "))), x.reading ? h("span", { class: "state" }, h("span", { class: "vivo", "aria-hidden": "true" }), "La sto leggendo") : h("span", { class: "state" + (x.changed || x.open || (x.group === "you" && !x.read) ? " you" : x.read ? " ok" : "") }, x.changed ? "Modifiche nuove" : x.open ? `${x.open} da guardare` : x.read ? "Guardata" : "Rivedi"));
  const part = (t, g) => { const y = (l || []).filter((x) => x.group === g); return y.length ? h("section", { class: "plans" }, h("h2", null, t), y.map(row)) : null; };
  prsEl.off.replaceChildren(...[offline()].filter(Boolean)); prsEl.tip.replaceChildren(...(ui.toast ? [h("div", { class: "toast" + (ui.toast.startsWith("✗") ? " bad" : ""), role: "status" }, ui.toast)] : []));
  prsEl.rest.replaceChildren(...(pv.listError ? [h("section", { class: "ask1" }, h("b", null, "Non riesco a leggere le PR"), h("p", null, pv.listError), h("div", { class: "actions" }, btn("Riprova", () => { pv.list = null; pv.listError = null; render(); loadPrs(true); }, { main: true })))] : !l ? [h("section", { class: "plans", "aria-busy": "true" }, h("h2", { class: "doing" }, "Chiedo ad Azure"), [62, 48, 55].map((w) => h("div", { class: "wait1" }, h("span", { class: "skel", style: `width:${w}%` }), h("span", { class: "skel", style: `width:${w / 2}%` }))))]
    : [part("Aspettano te", "you"), part("Di altri", "other"), part("Le tue", "mine"), l.length ? null : h("p", { class: "lead" }, "Non c'è nessuna PR aperta nei repo di questa cartella."), pv.list.errors.length ? h("p", { class: "small warn", style: "margin:0" }, "Non ho potuto leggere " + pv.list.errors.join("; ")) : null, h("div", null, btn("Aggiorna", () => { pv.list = null; render(); loadPrs(true); }))]).filter(Boolean));
}
