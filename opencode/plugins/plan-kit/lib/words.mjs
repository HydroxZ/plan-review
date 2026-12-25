// Words, for every search of plan-kit. People ask in Italian («codice cliente»), the code is in English (customerCode):
// a word also finds its translations, from three places: the business words below, the translations of the app
// ("customer.sapCode": "Codice SAP") and the past changes (the titles that say «cliente» touch files called Customer).
const STOP = new Set(("il lo la i gli le un uno una di a da in con su per tra fra e o ed che non del dello della dei degli delle al allo alla ai agli alle dal dallo dalla dai dalle " +
  "nel nello nella nei nelle sul sullo sulla sui sulle come anche se piu ma quando dove chi oggi tutti tutte tutto questo questa questi queste quello quella ora poi solo gia essere sia sono deve devono puo possono the an of to for on and or with from by is are be this that it as at not " +
  "aggiunto aggiunta aggiunti aggiungere aggiungi aggiunge nuovo nuova nuovi nuove modifica modifiche modificato modificare gestione gestire gestito inserire inserito inserimento visualizzare visualizza visualizzazione mostrare mostra vedere rendere permettere introduzione introdotto implementazione implementato sviluppo creare creazione crea togliere rimuovere rimosso rimozione eliminare cambiare cambio aggiornamento aggiornato aggiornare correzione corretto correggere sistemato sistemazione " +
  "fix feat chore refactor wip add added adds update updated remove removed change changed create created new use using make java tsx ts jsx js src main test tests ab null get set is has impl").split(" "));
export const stem = (w) => (w.length <= 4 ? w : w.replace(/(azioni|azione|menti|mento|ieta|mente|ita|eta|ivo|iva|ivi|ive|ato|ata|ati|ate|are|ere|ire|io|ia|ie|es|i|e|o|a|s)$/, ""));
export const words = (text) => String(text ?? "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w) && !/^\d+$/.test(w));
export const tokens = (text) => words(text).map(stem).filter((w) => w.length > 1);

// Business words, Italian = English. Only those with one meaning at work.
const PAIRS = `cliente=customer client;fornitore=supplier vendor;ordine=order;fattura=invoice;fatturazione=billing invoicing;pagamento=payment;scadenza=due deadline expiry expiration;incasso=collection receipt;rimborso=refund;prezzo=price;listino=pricelist price;sconto=discount;importo=amount;totale=total;quantita=quantity qty;
prodotto=product;articolo=item article;magazzino=warehouse stock;giacenza=stock;spedizione=shipment shipping;consegna=delivery;corriere=carrier courier;reso=return;indirizzo=address;citta=city;provincia=province;paese=country;nazione=country;cap=zip postal postcode;telefono=phone;cellulare=mobile;cognome=surname lastname;nome=name firstname;ragione=company;azienda=company;societa=company;
contratto=contract;offerta=offer quote;preventivo=quote estimate;polizza=policy;sinistro=claim;pratica=case practice;richiesta=request;domanda=application;utente=user;ruolo=role;permesso=permission;autorizzazione=authorization permission;accesso=access login;stato=status state;storico=history;documento=document;allegato=attachment;firma=signature;nota=note;commento=comment;motivo=reason;causale=reason;
data=date;inizio=start begin;fine=end;giorno=day;mese=month;anno=year;elenco=list;lista=list;griglia=grid table;tabella=table;colonna=column;riga=row line;filtro=filter;ricerca=search;ordinamento=sort;pagina=page;schermata=page screen view;scheda=detail card;dettaglio=detail;finestra=dialog modal;pulsante=button;bottone=button;campo=field;etichetta=label;avviso=alert notice warning;notifica=notification;messaggio=message;errore=error;
obbligatorio=required mandatory;facoltativo=optional;esportazione=export;esportare=export;importazione=import;stampa=print report;calcolo=calculation compute;aliquota=rate;percentuale=percentage percent;soglia=threshold;limite=limit;valuta=currency;cambio=exchange;conto=account;saldo=balance;banca=bank;bonifico=transfer;tassa=tax;imposta=tax;iva=vat;codice=code;fiscale=tax fiscal;partita=vat;numero=number;tipo=type;categoria=category;gruppo=group;
annullamento=cancel cancellation;annullare=cancel;chiusura=close closing closed;chiuso=closed;aperto=open;attivo=active;sospeso=suspended;bloccato=blocked locked;approvazione=approval;approvare=approve;rifiuto=rejection reject;conferma=confirm confirmation;invio=send submit;salvataggio=save;validazione=validation;verifica=check verification;controllo=check control;unione=merge;duplicato=duplicate;doppio=duplicate double;zero=zero;lento=slow performance;prestazioni=performance;sicurezza=security;
prestito=loan;rata=installment instalment;interesse=interest;risparmio=savings;garanzia=guarantee collateral warranty;ufficio=office;dipendente=employee staff;persona=person;famiglia=family;appuntamento=appointment;calendario=calendar;prenotazione=booking reservation;evento=event;attivita=activity task;progetto=project;lavoro=job work;lavorazione=processing`;
const BASE = new Map();
const link = (map, a, b, w) => { if (!a || !b || a === b) return; const m = map.get(a) ?? new Map(); if ((m.get(b) ?? 0) < w) m.set(b, w); map.set(a, m); };
for (const p of PAIRS.replace(/\s*\n\s*/g, "").split(";")) { const [it, en] = p.split("="); for (const e of en.split(" ")) { link(BASE, stem(it), stem(e), 0.85); link(BASE, stem(e), stem(it), 0.85); } }

// → [[word, weight]] for one word of a request: itself first
export function also(word, lexicon) {
  const out = new Map([[word, 1]]); for (const m of [BASE.get(word), lexicon && Object.hasOwn(lexicon, word) && new Map(lexicon[word])]) if (m) for (const [w, x] of m) if ((out.get(w) ?? 0) < x) out.set(w, x);
  return [...out];
}

// Learns the words of this team. labels: [[key, label]] of the translations · pairs: [[words of the title, words of the code]]
export function learn({ labels = [], pairs = [] }) {
  const out = Object.create(null), put = (a, b, w) => { if (a === b || BASE.get(a)?.has(b)) return; const l = (out[a] ??= []); const x = l.find((y) => y[0] === b); if (x) x[1] = Math.max(x[1], w); else l.push([b, w]); };
  // A label and its key say the same thing: "customer.vatNumber": "Partita IVA"
  const n = new Map(), both = new Map(), code = new Map();
  for (const [key, label] of labels) { const a = [...new Set(tokens(label))], b = [...new Set(tokens(key.split(".").slice(-1)[0]))]; if (!a.length || !b.length || a.length > 4 || b.length > 4) continue; if (a.length === 1 && b.length === 1) { link(both, a[0], b[0], 99); } for (const x of a) { n.set(x, (n.get(x) ?? 0) + 1); for (const y of b) { const m = both.get(x) ?? new Map(); m.set(y, (m.get(y) ?? 0) + 1); both.set(x, m); } } }
  for (const [x, m] of both) for (const [y, c] of m) if (c >= 99 || (c >= 2 && c / n.get(x) >= 0.6)) { put(x, y, 0.8); put(y, x, 0.8); }
  // A word of the titles that nearly always comes with the same name in the code
  const co = new Map(), t = new Map(), N = pairs.length;
  for (const [a, b] of pairs) { const A = new Set(a), B = new Set(b); for (const y of B) code.set(y, (code.get(y) ?? 0) + 1); for (const x of A) { t.set(x, (t.get(x) ?? 0) + 1); const m = co.get(x) ?? new Map(); for (const y of B) if (y !== x) m.set(y, (m.get(y) ?? 0) + 1); co.set(x, m); } }
  for (const [x, m] of co) { const tx = t.get(x); if (tx < 4 || tx > N / 5) continue; const best = [...m].filter(([y, c]) => c >= 4 && c / tx >= 0.55 && (c * N) / (tx * code.get(y)) >= 8 && !code.has(x)).sort((p, q) => q[1] - p[1]).slice(0, 2); for (const [y] of best) put(x, y, 0.55); }
  return out;
}
