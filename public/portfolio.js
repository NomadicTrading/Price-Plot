/* Portfolio: log your collection, track its total value, and import a Collectr export (.csv or .xlsx).
   Everything is saved on this device (localStorage), so it works on Render's free tier with no database.
   Relies on helpers from the main script: $, esc, money, load, tab, tcgQ. */
(() => {
const KEY = "pp_portfolio", HKEY = "pp_portfolio_hist";
const CONDS = ["Near Mint", "Lightly Played", "Moderately Played", "Heavily Played", "Damaged"];
const PAGE = 50;
let P = readStore(), view = "all", sortBy = "value", findTxt = "", shown = PAGE, editing = null, pending = null, impOpen = false;
let selMode = false, selJust = 0, selJustId = "";
// portfolio filters: kind, condition, gain, value range (each), set, added, needs attention. Remembered on this device.
let PFF = (() => { try { const f = JSON.parse(localStorage.getItem("pp_pffilter") || "{}") || {}; delete f.gain; delete f.added; delete f.attn; return f; } catch { return {}; } })(), pffOpen = false; const selIds = new Set(); // selecting several cards (press and hold a card)
/* ---------- trade analyzer ----------
   Your cards: cards from your portfolio (or found on TCGplayer), at their full market value.
   Their cards: the trader's cards (TCGplayer search or the scanner), counted at a trade % (list-wide, or per card).
   Your position = their trade credit + cash they add − (your cards + cash you add): green when you come out ahead.
   Their cards need = what you give (net of cash) ÷ the trade %: the reverse calculation ($80 at 80% → $100).
   Graded cards are valued at Collectr's price (from your portfolio); a graded card you don't own gets an estimate from recent eBay sales at that grade (Get eBay price), saved for 3 days.
   The trade is saved on this device as you go, and Complete trade updates the portfolio (with Undo). */
const TR_KEY = "pp_trade";
const TR_GRADES = ["PSA 10", "PSA 9", "PSA 8", "PSA 7", "PSA 6", "PSA 5", "PSA 4", "PSA 3", "PSA 2", "PSA 1", "CGC 10", "CGC 9.5", "CGC 9", "CGC 8.5", "CGC 8", "BGS 10", "BGS 9.5", "BGS 9", "BGS 8.5", "BGS 8", "TAG 10", "TAG 9", "TAG 8", "SGC 10", "SGC 9.5", "SGC 9"];
const trIsGrade = (v) => /^(PSA|BGS|CGC|TAG|SGC|ACE) \d+(\.5)?$/.test(v);
let tradeOpen = false, trFind = "", trSug = [], trSugT = 0, trSugSide = "", trSugQ = "", trSugPage = 0, trSugMore = false, trSugBusy = false, trPickN = 20;
let TRD = (() => { try { const t = JSON.parse(localStorage.getItem(TR_KEY) || "null"); if (t && Array.isArray(t.give) && Array.isArray(t.get)) return t; } catch {} return null; })() || { give: [], get: [], pct: 80, cashPct: 70, cashIn: 0, cashOut: 0 };
const trSave = () => { try { localStorage.setItem(TR_KEY, JSON.stringify(TRD)); } catch {} };
const trQ = (c) => Math.max(1, Math.round(+c.qty || 1));
const trSrc = (c) => (c.pid ? P.items.find((x) => x.id === c.pid) : null);
const trGraded = (c) => !!c.grade && !/^ungraded$/i.test(c.grade);
// one card's market value each: your typed price, else the portfolio card's own value, else TCGplayer's (Collectr's for graded)
function trEach(c) {
  if (c.own > 0) return c.own;
  const src = trSrc(c);
  const gr = (x) => (x.grade && !/^ungraded$/i.test(x.grade) ? shortGrade(x.grade) : "");
  if (src && (src.ovr > 0 || src.mkt != null) && (gr(src) ? gr(src) === gr(c) : !gr(c) && (src.cond || "Near Mint") === (c.cond || "Near Mint") && (cfOn(src) ? src.cp : 0) === (cfOn(c) ? c.cp : 0)) && (src.var || "") === (c.var || "")) return unit(src);
  if (!(c.px > 0)) return null;
  return cfOn(c) ? cfBlend(c.px, c.pxHi, c.cp) : c.px;
}
// What kind of deal it is, from which sides have cards: a trade (both), a cash buy (only theirs) or a cash sale (only
// yours). In a cash buy their cards are paid for in cash, so the % slider and each card's % / $ boxes work on the
// cash offer % instead of the trade %.
const trMode = () => (TRD.give.length && TRD.get.length ? "trade" : TRD.get.length ? "buy" : TRD.give.length ? "sell" : "none");
const trK = () => (trMode() === "buy" ? "cashPct" : "pct");
const trAP = () => +TRD[trK()] || 0;
const trPctOf = (c) => (c.pct != null ? c.pct : trAP());
// The cash box fills itself with whatever evens the deal, until you type in it (then it's locked and stays put).
// "Reset to even" turns filling back on. Saved trades remember which it was.
const trCashAuto = () => TRD.cashAuto ?? !(+TRD.cashIn || +TRD.cashOut);
// Once any of their cards has its own % (or $), the list-wide trade % shows the overall %: their total credit over
// their total market value. Cards left blank follow it, so it is worked out from the cards that have their own %.
function trOverall() {
  // a $ typed for one of their cards stays put when its market price changes (condition, printing, a price update):
  // its % moves instead. A % typed for a card keeps the % and lets the $ move, as before.
  for (const c of TRD.get) if (c.crFix > 0) { const e = trEach(c); if (e > 0) c.pct = Math.round(c.crFix / e * 1e6) / 1e4; }
  let cr = 0, mk = 0;
  for (const c of TRD.get) { const e = trEach(c); if (c.pct == null || !(e > 0)) continue; cr += e * trQ(c) * c.pct; mk += e * trQ(c); }
  if (mk > 0) TRD[trK()] = Math.round(cr / mk * 100) / 100;
}
// Moving the trade % (slider, box or a preset) with cards set separately scales every card's % by the same amount,
// so the overall % lands on the new value and the cards keep their spread.
function trSetPct(v) {
  const old = trAP();
  for (const c of TRD.get) { if (c.pct != null) c.pct = old > 0 ? Math.round(c.pct * v / old * 1e4) / 1e4 : v; delete c.crFix; }
  TRD[trK()] = v;
}
// Typing one card's own % or $: the other cards left blank keep the % they were at, instead of following the overall %.
function trPinRest(c0) { for (const c of TRD.get) if (c !== c0 && c.pct == null) c.pct = trAP(); }
function trMath() {
  trOverall();
  const give = TRD.give.reduce((a, c) => a + (trEach(c) || 0) * trQ(c), 0);
  const getMk = TRD.get.reduce((a, c) => a + (trEach(c) || 0) * trQ(c), 0);
  const credit = TRD.get.reduce((a, c) => a + (trEach(c) || 0) * trQ(c) * trPctOf(c) / 100, 0);
  const auto = trCashAuto();
  const mode = trMode();
  // Cash you pay out in a trade is paid at the cash offer %, not the trade %: whatever of their cards isn't covered by
  // your cards is bought for cash. r = credit dollars per cash dollar (e.g. 85% trade / 70% cash = 1.214).
  const r = mode === "trade" && getMk > 0 && credit > 0 && TRD.cashPct > 0 ? (credit / getMk) / (TRD.cashPct / 100) : 1;
  const left = credit - give;
  if (auto) { const v = Math.round(Math.abs(left) / (left > 0 ? r : 1) * 100) / 100; TRD.cashIn = left < 0 ? v : 0; TRD.cashOut = left > 0 ? v : 0; TRD.cashAuto = true; }
  const cin = +TRD.cashIn || 0, cout = +TRD.cashOut || 0;
  const pos = auto && left > 0 ? 0 : credit + cin - give - cout * r, owed = auto ? give : Math.max(0, give + cout * r - cin);
  const missing = [...TRD.give, ...TRD.get].filter((c) => !(trEach(c) > 0)).length;
  return { mode, give, getMk, credit, pos, cin, cout, need: mode === "trade" && credit < give - 0.005 && TRD.pct > 0 ? owed / (TRD.pct / 100) : null, cash: getMk * (TRD.cashPct || 0) / 100, missing };
}
// A graded card that isn't in the portfolio: the middle price of its recent eBay sales at that exact grade
// (last 90 days, newest 12; when there are fewer than 3, the newest 5 of the past year). With no sales at all,
// the lowest asking price. d is ebayData()'s result.
function trGradedEst(d, now = Date.now()) {
  const med = (a) => { a = a.slice().sort((u, w) => u - w); const n = a.length; return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2; };
  const sold = d.sold.filter((p) => p.t > 0).sort((a, b) => b.t - a.t), r90 = sold.filter((p) => now - p.t <= 90 * 864e5).slice(0, 12);
  if (r90.length >= 3) return { px: med(r90.map((p) => p.price)), note: `eBay est. · middle of ${r90.length} sales, last 90 days` };
  const yr = sold.filter((p) => now - p.t <= 365 * 864e5).slice(0, 5);
  if (yr.length) { const days = Math.max(1, Math.round((now - yr[0].t) / 864e5)); return { px: med(yr.map((p) => p.price)), note: `eBay est. · ${yr.length === 1 ? "1 sale" : "middle of " + yr.length + " sales"}, newest ${days} day${days === 1 ? "" : "s"} ago` }; }
  const asks = d.act.map((p) => p.price).filter((v) => v > 0).sort((u, w) => u - w);
  if (asks.length) return { px: asks[0], note: `eBay lowest asking price (no sales found${d.soldOn ? "" : ": sold data is off"})` };
  return { px: null, note: "no eBay sales or listings at this grade: type a price" };
}
// Graded prices looked up on eBay are saved on this device for 3 days, so the same card and grade is free to add again.
const TR_GPX = "pp_gpx", TR_GPX_MS = 3 * 864e5;
const trGpx = () => { try { return JSON.parse(localStorage.getItem(TR_GPX) || "{}") || {}; } catch { return {}; } };
const trGpxKey = (c) => queryFor(c, shortGrade(c.grade)).toLowerCase() + (isJp(c) ? "|jp" : "") + (gpTier(c) ? "|" + gpTier(c) : "");
const trAgo = (t) => { const h = Math.round((Date.now() - t) / 36e5); return h < 1 ? "just now" : h < 24 ? h + "h ago" : Math.round(h / 24) + "d ago"; };
// a graded card with no price that the row can fetch one for
const trGAsk = (c) => trGraded(c) && !(c.own > 0) && trEach(c) == null;
const trGBtn = (c) => (c.pxSrc === "pi" ? "" : trPsaHTML(c)) + (trGAsk(c) ? `<button type="button" class="pill tr-gb" data-tgp="${c.id}" ${c.gBusy ? "disabled" : ""}>${c.gBusy === 3 ? "Checking PokeInvest…" : c.gBusy === 2 ? "Checking PSA…" : c.gBusy ? "Checking eBay…" : "Get eBay price"}</button>` : "");
/* Slabs (PSA, BGS, CGC, TAG): PokeInvest's median of real sales at that grader and grade, found by the card's
   TCGplayer id and printing. PokeInvest asks for a "Prices by PokeInvest" link wherever its prices show. */
async function trSlabPrice(c) {
  const gi = selGrade(shortGrade(c.grade)); if (!gi || !PI_GRADERS.includes(gi.g) || c.gBusy) return false;
  const k = [c.cond, c.var, c.grade].join("|"); let ok = false; c.gBusy = 3; trDraw();
  try {
    if (!c.tcgId) { const j = await getJSON("/api/cardimg?" + new URLSearchParams({ name: c.name, set: c.set || "", num: c.num || "", cat: "Pokemon" })).catch(() => null); if (j && j.tcgId) { c.tcgId = j.tcgId; if (!c.img && j.img) c.img = j.img; } }
    if (c.tcgId) {
      const r = await fetch("/api/slab?" + new URLSearchParams({ tcg: c.tcgId, grader: gi.g, grade: String(gi.n), tier: gpTier(c), print: c.var || "", name: ebName(c.name), num: c.num || "", set: c.set || "" }));
      const j = await r.json().catch(() => ({}));
      if ([c.cond, c.var, c.grade].join("|") === k && !(c.px > 0)) {
        if (r.ok && j.px > 0) {
          c.px = j.px; c.pxNote = j.note; c.pxSrc = "pi"; ok = true;
          const all = trGpx(); for (const key of Object.keys(all)) if (Date.now() - all[key].at > TR_GPX_MS) delete all[key]; all[trGpxKey(c)] = { px: c.px, note: c.pxNote, src: "pi", at: Date.now() }; try { localStorage.setItem(TR_GPX, JSON.stringify(all)); } catch {}
        } else if (r.ok && j.note) c.pxNote = j.note;
      }
    }
  } catch {}
  delete c.gBusy; trSave(); trDraw(); return ok;
}
// one small line under the trade's totals when any slab is priced by PokeInvest (it asks for this credit)
const trCredit = () => ([...TRD.give, ...TRD.get].some((c) => c.pxSrc === "pi" && c.px > 0 && !(c.own > 0)) ? `<div class="tr-cred">Slab prices by <a href="https://www.pokeinvest.io" target="_blank" rel="noopener">PokeInvest</a></div>` : "");
/* PSA graded cards: PSA's own record of sold prices for that card and grade (no eBay lookup). Found by the slab's
   cert number when it was looked up that way, otherwise by the card's name and number. Falls back to "Get eBay price". */
let trPsaOn = null;
const trIsPsa = (c) => trGraded(c) && /^PSA /.test(shortGrade(c.grade));
// which PSA card the price came from, with "Not this card?" to pick another (saved for everyone from then on)
function trPsaHTML(c) {
  if (!trIsPsa(c)) return "";
  const others = (c.psaCands || []).filter((x) => x.spec !== c.psaSpec);
  let h = c.psaLbl ? `<div class="tr-psa"><span>PSA match: <b>${esc(c.psaLbl)}</b>${c.psaSure ? "" : ` <em>· check this</em>`}</span><button type="button" class="pill" data-tpsx="${c.id}">${c.psaOpen ? "Close" : "Not this card?"}</button></div>` : "";
  if (c.psaOpen || (!c.psaLbl && others.length)) h += `<div class="tr-psal">${!c.psaLbl ? `<div class="mu">Which one is it?</div>` : ""}${others.length ? others.map((x) => `<button type="button" class="tr-psac" data-tpsc="${c.id}|${x.spec}">${esc(x.label)}</button>`).join("") : `<div class="mu">PSA's search found no other cards. Look the slab up by cert number to be sure.</div>`}</div>`;
  return h;
}
async function trPsaChoose(c, spec) {
  const x = (c.psaCands || []).find((y) => y.spec === spec); if (!x) return;
  c.psaSpec = spec; c.psaLbl = x.label; c.psaSure = true; c.psaOpen = false; c.px = null; c.pxNote = "";
  const all = trGpx(); delete all[trGpxKey(c)]; try { localStorage.setItem(TR_GPX, JSON.stringify(all)); } catch {}
  if (c.tcgId) fetch("/api/psamatch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tcg: c.tcgId, print: c.var || "", spec, label: x.label }) }).catch(() => {});
  trSave(); trDraw(); trPsaPrice(c);
}
async function trPsaPrice(c) {
  const gi = selGrade(shortGrade(c.grade)); if (!gi || gi.g !== "PSA" || c.gBusy) return;
  if (trPsaOn === null) { try { trPsaOn = !!(await getJSON("/api/psaprice/check")).on; } catch { trPsaOn = false; } }
  if (!trPsaOn) return;
  // another printing (1st Edition, reverse holo...) is another PSA card, unless the slab's cert number said which
  if ((c.psaVar ?? c.var) !== c.var && !c.cert) { c.psaSpec = ""; c.psaLbl = ""; c.psaCands = []; c.psaOpen = false; }
  c.psaVar = c.var;
  const k = [c.cond, c.var, c.grade].join("|"); c.gBusy = 2; trDraw();
  try {
    const r = await fetch("/api/psaprice?" + new URLSearchParams({ grade: String(gi.n), spec: c.psaSpec || "", cert: c.cert || "", name: ebName(c.name), num: c.num || "", set: c.set || "", jp: isJp(c) ? "1" : "", tcg: c.tcgId || "", print: c.var || "" }));
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { if (j.cands && j.cands.length) { c.psaCands = j.cands; c.psaLbl = ""; } throw new Error(j.error || "PSA didn't answer"); }
    if (j.spec) c.psaSpec = j.spec;
    c.psaLbl = j.label || c.psaLbl || ""; c.psaSure = !!(j.sure || j.saved || c.cert || (c.psaSure && c.psaLbl));
    if (j.match && j.match.cands && j.match.cands.length) c.psaCands = j.match.cands;
    if ([c.cond, c.var, c.grade].join("|") === k && !(c.px > 0)) {
      if (j.px > 0) {
        c.px = j.px; c.pxNote = j.note + (j.sure ? "" : " · found by name only, check the card");
        const all = trGpx(); for (const key of Object.keys(all)) if (Date.now() - all[key].at > TR_GPX_MS) delete all[key]; all[trGpxKey(c)] = { px: c.px, note: c.pxNote, at: Date.now() }; try { localStorage.setItem(TR_GPX, JSON.stringify(all)); } catch {}
      } else c.pxNote = j.note + ": get eBay's price or type one";
    }
  } catch (e) { if ([c.cond, c.var, c.grade].join("|") === k) c.pxNote = e.message + ": get eBay's price or type one"; }
  delete c.gBusy; trSave(); trDraw();
}
// "Get eBay price": recent eBay sales at that exact grade (one sold lookup, unless that search was pulled in the last 3 days)
async function trGradedLookup(c) {
  if (c.gBusy || !trGraded(c)) return; const k = [c.cond, c.var, c.grade].join("|"), sel = shortGrade(c.grade), gi = selGrade(sel);
  c.gBusy = 1; c.pxNote = ""; trDraw();
  try {
    if (!gi) throw new Error("grade");
    const q = queryFor(c, sel), j = await loadPart("tr|e|" + q, () => getJSON("/api/listings?" + new URLSearchParams({ q, grader: ["PSA", "BGS", "CGC", "TAG"].includes(gi.g) ? gi.g : "all", lite: "1", ...slabArgs(c) })));
    const e = trGradedEst(ebayData(c, j, sel));
    if (e.px > 0) { const all = trGpx(); for (const key of Object.keys(all)) if (Date.now() - all[key].at > TR_GPX_MS) delete all[key]; all[trGpxKey(c)] = { px: e.px, note: e.note, at: Date.now() }; try { localStorage.setItem(TR_GPX, JSON.stringify(all)); } catch {} }
    if ([c.cond, c.var, c.grade].join("|") === k) { c.px = e.px; c.pxNote = e.note; }
  } catch { c.pxNote = "eBay didn't answer: try again or type a price"; }
  delete c.gBusy; trSave(); trDraw();
}
// TCGplayer price for a card's condition and printing. Graded cards: Collectr's price from a matching portfolio card,
// otherwise an eBay price saved in the last 3 days, otherwise the row offers "Get eBay price"
async function trPrice(c) {
  const k = [c.cond, c.var, c.grade].join("|"); if (c.pxK === k) return; c.pxK = k; c.px = null; c.pxNote = ""; c.pxSrc = "";
  if (trGraded(c)) {
    const g = shortGrade(c.grade).toLowerCase(), m = P.items.find((x) => isGraded(x) && x.mkt > 0 && mName(x.name) === mName(c.name) && mNum(x.num) === mNum(c.num) && shortGrade(x.grade).toLowerCase() === g && gpTier(x) === gpTier(c));
    if (m && !gpStale(m)) { c.px = m.mkt; c.pxNote = gpSrc(m) ? m.mktNote || "graded sales" : "Collectr"; c.pxSrc = m.mktSrc === "pi" ? "pi" : ""; return trDraw(); }
    // not in the portfolio: an eBay price saved on this device in the last 3 days, otherwise the row offers "Get eBay price"
    const sv = trGpx()[trGpxKey(c)];
    if (sv && sv.px > 0 && Date.now() - sv.at < TR_GPX_MS) { c.px = sv.px; c.pxNote = sv.note + " · saved " + trAgo(sv.at); c.pxSrc = sv.src || ""; } else c.pxNote = "";
    // then PokeInvest's record of slab sales, then PSA's own (PSA slabs), then "Get eBay price"
    trSave(); trDraw(); if (!(c.px > 0)) trSlabPrice(c).then((ok) => { if (!ok) trPsaPrice(c); }); return;
  }
  trDraw();
  try {
    if (!c.tcgId) { const j = await getJSON("/api/cardimg?" + new URLSearchParams({ name: c.name, set: c.set || "", num: c.num || "", cat: "Pokemon" })); if (j && j.tcgId) { c.tcgId = j.tcgId; if (!c.img && j.img) c.img = j.img; } }
    if (c.tcgId) { const j = await getJSON("/api/tcgprice?" + new URLSearchParams({ id: c.tcgId, cond: c.cond || "Near Mint", print: c.var || "", jp: /japan/i.test(c.set || "") ? "1" : "", live: "1" })); if (c.pxK === k) { c.pxT = Date.now(); c.px = j.market > 0 ? j.market : null; c.pxNote = j.market > 0 ? (j.est ? "est." : "") : j.why || "no TCGplayer price"; } }
    else c.pxNote = "not found on TCGplayer";
  } catch { c.pxNote = "TCGplayer didn't answer"; }
  trSave(); trDraw(); trPriceHi(c);
}
// A card in the trade keeps following TCGplayer: a price over an hour old (or one that came with a search result, which can
// be a day old) is looked up again when the analyzer opens or the app comes back on screen. The old price shows until then.
// Left alone: prices you typed, graded cards, your portfolio cards (trLive does those) and a completed trade being edited.
async function trFresh(c) {
  if (TRD.editOf || !c.tcgId || c.own > 0 || trGraded(c) || !(c.px > 0) || c.pxK !== [c.cond, c.var, c.grade].join("|") || Date.now() - (c.pxT || 0) < 3600e3) return;
  const k = c.pxK; c.pxT = Date.now();
  try {
    const j = await getJSON("/api/tcgprice?" + new URLSearchParams({ id: c.tcgId, cond: c.cond || "Near Mint", print: c.var || "", jp: /japan/i.test(c.set || "") ? "1" : "", live: "1" }));
    if (c.pxK !== k || !(j.market > 0)) return;
    c.pxNote = j.est ? "est." : ""; if (j.market !== c.px) c.px = j.market;
    trSave(); trDraw();
  } catch { c.pxT = Date.now() - 50 * 60e3; } // no answer: tried again in 10 minutes
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && tradeOpen) for (const c of [...TRD.give, ...TRD.get]) { trFresh(c); trLive(c); } });
// a trade card saved with just its number ("55"): fill in the full number ("55/122") from TCGplayer, once per card
const trNumAsked = new Set();
async function trFullNum(c) {
  if (!c || /\//.test(c.num || "") || c.cond === "Sealed" || !c.name || !(c.tcgId || c.num)) return;
  const k = c.tcgId || [c.name, c.set, c.num].join("|"); if (c.numK === k || trNumAsked.has(k)) return; trNumAsked.add(k);
  try {
    const j = await getJSON("/api/cardnum?" + new URLSearchParams({ id: c.tcgId || "", name: c.name, set: c.set || "", num: c.num || "" }));
    c.numK = k;
    const raw = String(j.num || ""), digits = (x) => String(x || "").split("/")[0].replace(/^0+(?=\d)/, "").toLowerCase();
    if (raw.includes("/") && (!c.num || digits(raw) === digits(c.num))) { for (const t of [...TRD.give, ...TRD.get]) if ((t.tcgId && t.tcgId === c.tcgId) || t === c) { t.num = raw; t.numK = k; const el = document.querySelector(`.tr [data-tc="${t.id}"] .sn`); if (el) el.outerHTML = snHTML(t.set, t.num, "div"); } }
    trSave();
  } catch { trNumAsked.delete(k); }
}
// an in-between trade card's second price: TCGplayer's live price for the next better condition
async function trPriceHi(c) {
  if (!cfOn(c) || trGraded(c) || !c.tcgId) return;
  const k = [c.cond, c.var, c.tcgId].join("|"); if (c.pxHiK === k && c.pxHi > 0) return;
  if (c.pxHiK !== k) { c.pxHiK = k; c.pxHi = null; }
  const v = await cfPx(c.tcgId, cfHi(c.cond), c.var, /japan/i.test(c.set || ""), true); // remembered, so asking again costs nothing
  if (c.pxHiK === k && v !== c.pxHi) { c.pxHi = v; trSave(); trDraw(); const n = document.querySelector(`.tr [data-tc="${c.id}"] .tr-n`); if (n && cfOn(c) && v > 0) n.textContent = `est. between ${COND_CODE[c.cond]} and ${COND_CODE[cfHi(c.cond)]}`; }
}
function trCard(src, side) {
  return { id: uid(), side, pid: src.pid || null, name: src.name, set: src.set || "", num: src.num || "", var: src.var || "", cond: src.cond || "Near Mint", grade: src.grade && !/^ungraded$/i.test(src.grade) ? src.grade : "",
    img: src.img || "", tcgId: src.tcgId || null, qty: src.qty || 1, max: src.max || null, px: src.px ?? null, cp: cfOn(src) ? src.cp : 0, pxK: src.px != null ? [src.cond || "Near Mint", src.var || "", src.grade || ""].join("|") : null, own: 0, pct: null };
}
function trAddFromPortfolio(x) {
  const have = TRD.give.find((c) => c.pid === x.id);
  if (have) { if (have.qty < x.qty) have.qty++; else toast(`You have ${x.qty} of these`); }
  else TRD.give.push(trCard({ ...x, pid: x.id, qty: 1, max: x.qty, grade: isGraded(x) ? x.grade : "" }, "give"));
  trSave(); trDraw();
}
// the ⇄ button on a portfolio card, or ⇄ Trade with several cards selected: adds them to your side of the trade
// (one copy each; more if tapped again, up to what you own) and offers to open the trade
function trAddMany(ids) {
  let added = 0, full = 0;
  for (const id of ids) { const x = P.items.find((y) => y.id === id); if (!x || !(x.qty > 0)) continue;
    const have = TRD.give.find((c) => c.pid === x.id);
    if (have) { if (have.qty < x.qty) { have.qty++; have.max = x.qty; added++; } else full++; }
    else { TRD.give.push(trCard({ ...x, pid: x.id, qty: 1, max: x.qty, grade: isGraded(x) ? x.grade : "" }, "give")); added++; } }
  trSave();
  if (selMode) { selMode = false; selIds.clear(); }
  render();
  const msg = added ? `Added ${added === 1 && ids.length === 1 ? P.items.find((y) => y.id === ids[0]).name : added + " card" + (added === 1 ? "" : "s")} to the trade` : "";
  const fullMsg = full ? `${full} already in the trade at the full quantity you own` : "";
  toast([msg, fullMsg].filter(Boolean).join(" · ") || "Nothing added", { label: "Open trade", run: () => { tradeOpen = true; editing = null; detail = null; render(); scrollTo(0, 0); } });
}
// Adding to the trade from the main scanner or the TCGplayer tab: ask whose side, then add.
// On your side, a card you own is linked to that portfolio copy (capped at how many you have); otherwise it's added as found.
function trPickSide(n) {
  return modal({ title: `Add ${n === 1 ? "this card" : n + " cards"} to the trade`, text: "Whose cards are they?",
    buttons: [{ label: "Their cards", value: "get" }, { label: "Your cards", value: "give" }, { label: "Cancel", value: null, kind: "plain" }] });
}
function trOwnMatch(f) {
  const gr = f.grade && !/^ungraded$/i.test(f.grade) ? shortGrade(f.grade) : "";
  const all = owned(P.items).filter((x) => (f.tcgId && x.tcgId && String(x.tcgId) === String(f.tcgId)) || (mName(x.name) === mName(f.name) && mNum(x.num) === mNum(f.num) && (!f.tcgId || !x.tcgId)));
  const score = (x) => ((isGraded(x) ? shortGrade(x.grade) : "") === gr ? 2 : 0) + (!gr && (x.cond || "Near Mint") === (f.cond || "Near Mint") ? 1 : 0) + ((x.var || "") === (f.var || "") ? 1 : 0);
  return all.sort((a, b) => score(b) - score(a))[0] || null;
}
function trAddAny(f, side) {
  const q = Math.max(1, Math.round(+f.qty || 1));
  if (side === "give") { const x = trOwnMatch(f);
    if (x) { const have = TRD.give.find((t) => t.pid === x.id);
      if (have) { if (have.qty >= x.qty) return "full"; have.qty = Math.min(x.qty, have.qty + q); have.max = x.qty; }
      else TRD.give.push(trCard({ ...x, pid: x.id, qty: Math.min(x.qty, q), max: x.qty, grade: isGraded(x) ? x.grade : "" }, "give"));
      return "own"; } }
  const c = trCard({ ...f, qty: q }, side); (side === "give" ? TRD.give : TRD.get).push(c); if (c.px == null) trPrice(c); return "new";
}
function trGoOpen() {
  const ov = $("ppscan"); if (ov) ov.remove(); sqTarget = null;
  tradeOpen = true; detail = null; editing = null;
  const b = $("tb").querySelector('[data-t="pf"]'); if (b && tab !== "pf") b.click();
  render(); scrollTo(0, 0);
}
function trAddedToast(n, side, full) {
  toast(`Added ${n} card${n === 1 ? "" : "s"} to ${side === "get" ? "their" : "your"} side of the trade${full ? ` (${full} already at the full quantity you own)` : ""}`, { label: "Open trade", run: trGoOpen });
}
// the TCGplayer tab's ⇄ Trade button
window.ppTradeFromTcg = async (f) => {
  const side = await trPickSide(1); if (!side) return;
  const r = trAddAny(f, side); trSave(); if (!tradeOpen) render(); else trDraw();
  if (r === "full") toast("Already in the trade at the full quantity you own", { label: "Open trade", run: trGoOpen }); else trAddedToast(1, side, 0);
};
// the main scanner's ⇄ Trade button: the selected cards go to either side
async function sqToTrade() {
  const pick = scanQ.filter((x) => x.sel && x.pick >= 0); if (!pick.length) return;
  const side = await trPickSide(pick.length); if (!side) return;
  let n = 0, full = 0;
  for (const it of pick) { const c = it.cards[it.pick], priced = it.pxK === sqPxKey(it) && it.px > 0 && !it.grade;
    const r = trAddAny({ name: c.name, set: c.set, num: sqNum(c), var: it.print || "", cond: it.cond || "Near Mint", grade: it.grade || "", img: c.image, tcgId: c.tcgId, qty: it.qty, px: priced ? it.px : null }, side);
    if (r === "full") full++; else n++; }
  scanQ = scanQ.filter((x) => !pick.includes(x)); sqSave(); trSave(); render(); sqRender();
  trAddedToast(n, side, full);
}
/* PSA cert number: PSA says which card and grade the slab is; the card's name and number go into that column's
   TCGplayer search, and the card picked from the results comes in at that grade. */
let trCertOn = null, trCertPend = null, trCertBusy = "";
async function trCert(side, raw) {
  const n = String(raw || "").replace(/\D/g, ""); if (n.length < 6) return toast("Type the cert number from the PSA label");
  if (trCertBusy) return; trCertBusy = side; render();
  try {
    const j = await getJSON("/api/psacert?n=" + n);
    const name = j.subject.replace(/[-\s]+(holo|reverse holo|rev\.? ?foil|reverse foil)\b.*$/i, "").replace(/\s+/g, " ").trim();
    trCertPend = { side, grade: j.grade, spec: j.spec || "", cert: n, label: [j.grade || j.gradeText, j.subject, j.num ? "#" + j.num : "", [j.year, j.brand].filter(Boolean).join(" "), j.variety].filter(Boolean).join(" · ") };
    trCertBusy = ""; render();
    const inp = $("tr-sq-" + side); if (inp) { inp.value = [name, j.num].filter(Boolean).join(" ").toLowerCase(); inp.dispatchEvent(new Event("input", { bubbles: true })); }
  } catch (e) { trCertBusy = ""; render(); toast(e.message); }
}
const trCertHTML = (side) => (trCertOn ? `<div class="tr-cert"><input id="tr-cert-${side}" type="text" inputmode="numeric" pattern="[0-9]*" placeholder="PSA cert #" autocomplete="off" aria-label="PSA cert number"><button type="button" class="pill" data-tcert="${side}" ${trCertBusy ? "disabled" : ""}>${trCertBusy === side ? "…" : "Look up"}</button></div>${trCertPend && trCertPend.side === side ? `<div class="tr-certn" role="note"><span><b>PSA says:</b> ${esc(trCertPend.label)}. Pick the card below.</span><button type="button" class="sq-x" data-tcertx="1" aria-label="Cancel cert lookup">✕</button></div>` : ""}` : "");
function trAddFound(s, side) {
  const pend = trCertPend && trCertPend.side === side ? trCertPend : null; if (pend) trCertPend = null;
  if (pend && pend.grade) s = { ...s, nm: null };
  const c = trCard({ name: s.name, set: s.set, num: s.numberText || s.number, var: s.print || "", tcgId: s.tcgId, img: s.image, cond: "Near Mint", px: s.print && s.nm > 0 && !s.overall ? s.nm : null }, side);
  if (pend && pend.grade) { c.grade = pend.grade; c.px = null; c.pxK = null; c.cert = pend.cert || ""; c.psaSpec = pend.spec || ""; }
  (side === "give" ? TRD.give : TRD.get).push(c); trSave(); trDraw(); if (c.px == null) trPrice(c); else trFresh(c);
}

/* The round ⇄ button at the bottom of the line between the two sides: your cards become theirs and theirs become yours,
   for when they were added the wrong way round. Tapping it again puts everything back.
   A card's link to your portfolio only belongs on your side (it's what Complete trade takes out), so it's set aside when
   the card moves to their side and comes back with it. One of their cards that you own gets linked, as if you'd added it. */
function trSwap() {
  const give = TRD.give, get = TRD.get; if (!give.length && !get.length) return;
  const auto = trCashAuto();
  for (const c of give) {
    const x = trSrc(c), each = trEach(c); c.side = "get"; if (!c.pid) continue;
    c.wasPid = c.pid; c.pid = null; c.max = null;
    // it was showing your portfolio's value: keep that (raw cards then follow TCGplayer's live price)
    if (x && !(c.own > 0)) { if (each > 0 && !cfOn(c)) { c.px = each; c.pxK = [c.cond, c.var, c.grade].join("|"); c.pxT = 0; c.pxNote = !trGraded(c) || x.ovr > 0 ? "" : gpSrc(x) ? x.mktNote || "graded sales" : "Collectr"; c.pxSrc = trGraded(c) && !(x.ovr > 0) && x.mktSrc === "pi" ? "pi" : ""; } else c.pxK = null; }
  }
  const used = {}, gr = (x) => (trGraded(x) ? shortGrade(x.grade) : "");
  for (const c of get.slice().sort((a, b) => !!b.wasPid - !!a.wasPid)) {
    c.side = "give"; let x = c.wasPid ? P.items.find((y) => y.id === c.wasPid && y.qty > 0) : null; delete c.wasPid;
    if (!x) { x = trOwnMatch(c); if (x && (gr(x) !== gr(c) || (c.var && x.var && c.var !== x.var))) x = null; }
    if (!x || (used[x.id] || 0) >= x.qty) continue;
    used[x.id] = (used[x.id] || 0) + trQ(c); c.pid = x.id; c.max = x.qty;
    const px = c.px; c.px = null; if (trEach(c) == null) c.px = px; else c.pxK = null; // same copy as in your portfolio: its value there
  }
  TRD.give = get; TRD.get = give;
  if (!auto) [TRD.cashIn, TRD.cashOut] = [+TRD.cashOut || 0, +TRD.cashIn || 0];
  trSug = []; trSugSide = ""; trCertPend = null;
  trSave(); trHold(render); toast("Sides swapped", { label: "Undo", run: trSwap });
}
// Runs a redraw with the swap button kept at the same spot on screen: their cards' rows are taller than yours, so the
// page changes height when the sides trade places. Held for a moment after too, while prices fill in, unless you scroll.
let trHoldEnd = null;
function trHold(draw) {
  if (trHoldEnd) trHoldEnd();
  const top = () => { const b = document.querySelector(".tr-swap"); return b ? b.getBoundingClientRect().top : null; };
  const at = top(), y = scrollY; draw();
  if (at == null || at < -26 || at > innerHeight) return scrollTo({ top: y, behavior: "instant" }); // button off screen: just stay put
  const fix = () => { const t = top(); if (t != null && Math.abs(t - at) >= 0.5) scrollBy({ top: t - at, behavior: "instant" }); };
  fix();
  const ro = "ResizeObserver" in window ? new ResizeObserver(fix) : null; if (ro) ro.observe(document.body);
  const evs = ["touchstart", "wheel", "keydown", "pointerdown"], end = () => { if (ro) ro.disconnect(); clearTimeout(tm); evs.forEach((n) => removeEventListener(n, end, true)); trHoldEnd = null; }, tm = setTimeout(end, 2500);
  evs.forEach((n) => addEventListener(n, end, { capture: true, passive: true })); trHoldEnd = end;
}

/* drawing */
const trMoneyIn = (v) => (v > 0 ? (Math.round(v * 100) / 100).toFixed(2) : "");
// "Set · number" on one line: only the set name gets cut off with "…", the number always shows
const snHTML = (set, num, tag = "span") => (set || num ? `<${tag} class="mu sn">${set ? `<span class="sn-s">${esc(set)}</span>` : ""}${num ? `<span class="sn-n">${set ? "\u00a0·\u00a0" : ""}${esc(num)}</span>` : ""}</${tag}>` : "");
function trNote(c) {
  const each = trEach(c);
  if (c.pxSrc === "pi" && c.px > 0 && !(c.own > 0)) return ""; // PokeInvest slab prices: just the "Prices by PokeInvest" credit
  return c.own > 0 ? "your price" : trSrc(c) && each != null && c.px == null ? "portfolio value" : c.pxNote || (trGAsk(c) ? (c.gBusy ? "" : "not in your portfolio: get eBay's price or type one") : c.px == null && !trGraded(c) ? "looking up…" : cfOn(c) ? (c.pxHi > 0 ? `est. between ${COND_CODE[c.cond]} and ${COND_CODE[cfHi(c.cond)]}` : `looking up ${COND_CODE[cfHi(c.cond)]} price…`) : "");
}
function trRow(c) {
  const each = trEach(c), q = trQ(c), get = c.side === "get", pc = trPctOf(c);
  const opts = cfOptsHTML(c.grade ? "" : c.cond, c.grade ? 0 : c.cp, [...(c.cond === "Sealed" ? ["Sealed"] : []), ...TR_GRADES, ...(c.grade && !TR_GRADES.includes(shortGrade(c.grade)) ? [shortGrade(c.grade)] : [])], c.grade ? shortGrade(c.grade) : c.cond);
  const note = trNote(c);
  return `<div class="tr-r" data-tc="${c.id}">
    <button type="button" class="tr-pic" data-tzm="${c.id}" ${c.img ? "" : "disabled"} aria-label="Enlarge picture">${c.img ? `<img src="${esc(c.img)}" alt="" loading="lazy">` : ""}</button>
    <div class="tr-m"><b class="ptn" data-ptn="${c.id}" role="link" tabindex="0" title="Open on the TCGplayer tab">${esc(c.name)}</b>${snHTML(c.set, c.num, "div")}${c.pid ? `<div class="mu tr-fp">from your portfolio</div>` : ""}
      <div class="tr-v" data-tv="${c.id}">${trValTxt(c)}</div></div>
    <button type="button" class="sq-x" data-tdel="${c.id}" aria-label="Remove from trade">✕</button>
    <div class="tr-f">
      ${isSealed(c) ? "" : `<span class="cf-row"><select data-tf="cond" data-tid="${c.id}" aria-label="Condition or grade">${opts}</select>${cfBtn(`data-tcf="${c.id}"`, c.cond, c.grade ? 0 : c.cp, !!c.grade || c.cond === "Sealed")}</span>`}
      <select data-tf="var" data-tid="${c.id}" aria-label="Printing">${printOpts(printsCache.get(String(c.tcgId)) || (c.tcgId ? (c.var ? [c.var] : []) : PRINTS_ANY), c.var || "")}${!c.var && !printsCache.get(String(c.tcgId)) && c.tcgId ? `<option value="" selected disabled>Printing…</option>` : ""}</select>
      <label class="tr-q">×<input data-tf="qty" data-tid="${c.id}" type="number" min="1" ${c.max ? `max="${c.max}"` : ""} step="1" inputmode="numeric" value="${q}" aria-label="Quantity"></label>
      <label class="tr-p">$<input data-tf="own" data-tid="${c.id}" type="number" min="0" step="any" inputmode="decimal" value="${trMoneyIn(c.own)}" placeholder="${each != null && !(c.own > 0) ? (Math.round(each * 100) / 100).toFixed(2) : "Price"}" aria-label="Price each (leave blank for market)"></label>
      ${get ? `<label class="tr-c"><input data-tf="pct" data-tid="${c.id}" type="number" min="0" step="any" inputmode="decimal" value="${c.pct != null ? trPct2(c.pct) : ""}" placeholder="${trPct2(trAP())}" aria-label="Trade percent for this card">%</label><label class="tr-c tr-cr"><span class="tr-eq">=</span>$<input data-tf="cr" data-tid="${c.id}" type="number" min="0" step="any" inputmode="decimal" value="${trCrIn(c)}" placeholder="${trCrPh(c)}" aria-label="Credit or price paying for this card, each"></label>` : ""}
    </div><div class="tr-n mu" data-tn="${c.id}">${esc(note)}</div><div class="tr-gbw" data-tgb="${c.id}">${trGBtn(c)}</div></div>`;
}
// The $ box beside each of their cards' % box: what you're giving (credit or cash) for one copy. Typing either box
// sets the other; a blank % box (the list-wide %) leaves the $ box blank too, with the amount at that % as its hint.
const trPct2 = (v) => Math.round(v * 100) / 100;
const trCrIn = (c) => { const e = trEach(c); return c.pct != null && e > 0 ? (Math.round(e * c.pct) / 100).toFixed(2) : ""; };
const trCrPh = (c) => { const e = trEach(c); return e > 0 ? (Math.round(e * trAP()) / 100).toFixed(2) : "Credit"; };
function trSyncCr(c) {
  if (c.side !== "get") return;
  const cr = document.querySelector(`[data-tf="cr"][data-tid="${c.id}"]`), pc = document.querySelector(`[data-tf="pct"][data-tid="${c.id}"]`);
  if (cr) { cr.placeholder = trCrPh(c); if (document.activeElement !== cr) cr.value = trCrIn(c); }
  if (pc && document.activeElement !== pc) pc.value = c.pct != null ? trPct2(c.pct) : "";
}
function trValTxt(c) {
  const each = trEach(c), q = trQ(c);
  if (each == null) return `<span class="mu">no price yet</span>`;
  const tot = each * q;
  if (c.side === "give") return `<b>${money(tot)}</b>${q > 1 ? ` <span class="mu">(${q} × ${money(each)})</span>` : ""}`;
  return `<b>${money(tot)}</b>${q > 1 ? ` <span class="mu">(${q} × ${money(each)})</span>` : ""}<div class="mu">${trMode() === "buy" ? "paying" : "credit"} ${money(tot * trPctOf(c) / 100)} at ${trPct2(trPctOf(c))}%</div>`;
}
function trBalHTML() {
  const m = trMath(), up = m.pos >= -0.005, even = Math.abs(m.pos) < 0.005, d = money(Math.abs(m.pos));
  const big = even && m.mode === "buy" ? `<div class="tr-pos">${money(m.cout)}</div>` : even && m.mode === "sell" ? `<div class="tr-pos">${money(m.cin)}</div>`
    : `<div class="tr-pos" style="color:var(${up ? "--up" : "--dn"})">${up ? "+" : "−"}${d}</div>`;
  const sub = m.mode === "buy" ? (even ? "Cash you pay for their cards" : up ? `Paying ${d} less than your card prices` : `Paying ${d} more than your card prices`)
    : m.mode === "sell" ? (even ? "Cash they pay for your cards" : up ? `Getting ${d} more than your cards' value` : `Getting ${d} less than your cards' value`)
    : m.mode === "trade" ? (!even ? (up ? `You come out ${d} ahead` : `You're short ${d}`) : m.cout > 0 ? `Even, with ${money(m.cout)} cash from you` : m.cin > 0 ? `Even, with ${money(m.cin)} cash from them` : "Even trade") : "";
  const kind = { trade: "Trade", buy: "Cash buy", sell: "Cash sale" }[m.mode];
  const st = m.mode === "buy" ? `<span>Their cards <b>${money(m.getMk)}</b></span><span>Cash you pay <b>${money(m.cout)}</b>${m.getMk > 0 ? ` <span class="mu">= ${trPct2(m.cout / m.getMk * 100)}% of market</span>` : ""}</span>`
    : m.mode === "sell" ? `<span>Your cards <b>${money(m.give)}</b></span><span>Cash they pay <b>${money(m.cin)}</b></span>`
    : `<span>Your cards <b>${money(m.give)}</b></span><span>Their cards <b>${money(m.getMk)}</b> <span class="mu">= ${money(m.credit)} credit</span></span>
      ${m.need != null ? `<span>To cover your cards, they need <b>${money(m.need)}</b> <span class="mu">at ${trPct2(TRD.pct)}%</span></span>` : ""}
      ${m.mode === "trade" ? `<span>Cash offer for their cards <b>${money(m.cash)}</b> <span class="mu">at ${TRD.cashPct}%</span></span>` : ""}`;
  return `<div class="tr-top"><div>${kind ? `<div class="mu" style="font-size:12.5px">${kind}</div>` : ""}${big}${sub ? `<div class="mu" style="font-size:12.5px">${sub}</div>` : ""}</div><div class="tr-btns"><button class="pill" type="button" data-tx="sum" ${TRD.give.length || TRD.get.length ? "" : "disabled"}>Trade summary</button>${TRD.editOf ? "" : `<button class="pill" type="button" data-tx="new" ${TRD.give.length || TRD.get.length || +TRD.cashIn || +TRD.cashOut ? "" : "disabled"}>New trade</button>`}</div></div>
    <div class="tr-st">${st}</div>
    ${m.missing ? `<div class="mu" style="font-size:12.5px">${m.missing} card${m.missing === 1 ? " has" : "s have"} no price yet and count as $0.</div>` : ""}` + trCredit();
}
// the one cash box: who pays (you or them) follows the cash in it, or which way the deal leans when there's none
const trCashDir = () => (+TRD.cashOut > 0 ? "you" : +TRD.cashIn > 0 ? "they" : trMode() === "sell" ? "they" : "you");
// Cash you typed in a trade, as a % of the market value it actually buys: the part of their cards yours don't cover.
// null when the cash fills itself, or there's nothing left over to buy. TRD.cashPct stays your standard offer, which
// "ahead" / "short", the summary and shared trades are measured against.
function trCashEff() {
  if (trCashAuto() || trMode() !== "trade" || !(+TRD.cashOut > 0)) return null;
  const m = trMath(), left = m.credit > 0 ? (m.credit - m.give) * m.getMk / m.credit : 0;
  return left > 0.005 ? { pct: m.cout / left * 100, left } : null;
}
const trCpShow = () => { const e = trCashEff(); return e ? trPct2(e.pct) : TRD.cashPct; };
const trCashNote = () => (trCashAuto() ? `<span>Fills itself to even the deal</span>`
  : `<span style="flex:1;min-width:0">🔒 ${((e) => (e ? `${money(TRD.cashOut)} for the ${money(e.left)} left over = ${trPct2(e.pct)}%. Your usual ${TRD.cashPct}% would be ${money(e.left * TRD.cashPct / 100)}.` : "You typed this, so it stays put"))(trCashEff())}</span><button class="pill" type="button" data-tx="ceven" style="margin-left:auto;padding:4px 12px;font-size:13px">Reset to even</button>`);
let trRMode = "";
// update the numbers in place (so typing in a box isn't interrupted)
function trDraw() {
  if (!tradeOpen) return;
  const b = $("tr-bal"); if (!b || trRMode !== trMode()) return render();
  b.innerHTML = trBalHTML();
  { const sb = $("sv-on"); if (sb) sb.innerHTML = svBanner(); }
  for (const c of [...TRD.give, ...TRD.get]) { const v = document.querySelector(`[data-tv="${c.id}"]`); if (v) v.innerHTML = trValTxt(c); const n = document.querySelector(`[data-tn="${c.id}"]`); if (n) n.textContent = trNote(c); const gb = document.querySelector(`[data-tgb="${c.id}"]`); if (gb) { const h = trGBtn(c); if (gb.innerHTML !== h) gb.innerHTML = h; }
    const ow = document.querySelector(`[data-tf="own"][data-tid="${c.id}"]`), e1 = ow && trEach(c); if (ow) ow.placeholder = e1 != null && !(c.own > 0) ? (Math.round(e1 * 100) / 100).toFixed(2) : "Price"; trSyncCr(c); }
  const m = trMath(); for (const [id, v] of [["tr-tg", m.give], ["tr-tt", m.getMk]]) { const e = $(id); if (e) e.textContent = money(v); }
  { const n = $("tr-pct"), r = $("tr-rg"); if (n && document.activeElement !== n) n.value = trPct2(trAP()); if (r && document.activeElement !== r) r.value = Math.min(100, Math.round(trAP())); trRowsPct(); }
  const pr = $("tr-pr"); if (pr) pr.querySelectorAll("[data-tpp]").forEach((x) => x.setAttribute("aria-pressed", String(+x.dataset.tpp === trAP())));
  { const dir = trCashDir(), l = $("tr-cdl"), i = $("tr-c1"), nt = $("tr-cnote"); if (l) l.textContent = `Cash ${dir} pay $`;
    if (i && document.activeElement !== i) { i.dataset.dir = dir; i.value = trMoneyIn(dir === "you" ? TRD.cashOut : TRD.cashIn); }
    if (nt) { const h = trCashNote(); if (nt.innerHTML !== h) nt.innerHTML = h; }
    const cp = $("tr-cpct"); if (cp && document.activeElement !== cp) cp.value = trCpShow(); }
}
function trPickHTML() {
  const w = trFind.toLowerCase().split(/\s+/).filter(Boolean);
  if (!w.length) return "";
  const found = owned(P.items).filter((x) => { const t = [x.name, x.set, x.num, x.var, x.grade, x.cond].join(" ").toLowerCase(); return w.every((k) => t.includes(k)); });
  const hits = found.slice(0, trPickN), rest = found.length - hits.length;
  return hits.length ? hits.map((x) => `<button type="button" class="tr-hit" data-tpick="${x.id}">${x.img ? `<img src="${esc(x.img)}" alt="" loading="lazy">` : `<span class="ph"></span>`}<span class="sug-m"><b>${esc(x.name)}</b><span>${esc([x.set, x.num, isGraded(x) ? shortGrade(x.grade) : COND_CODE[x.cond] || x.cond, x.var].filter(Boolean).join(" · "))} · you have ${x.qty}</span></span><span class="sug-v">${x.mkt == null && !(x.ovr > 0) ? "–" : money(unit(x))}</span></button>`).join("")
    + (rest > 0 ? `<button type="button" class="sug-more" data-tpmore="1">Show more (${rest})</button>` : "")
    : `<div class="sug-n">No cards in your portfolio match.</div>`;
}
function trSugHTML(side) {
  if (trSugSide !== side) return "";
  if (trSug === null) return `<div class="sug-n">Looking on TCGplayer…</div>`;
  return trSug.length ? trSug.map((s, i) => `<button type="button" class="tr-hit" data-tsug="${i}" data-tside="${side}">${s.image ? `<img src="${esc(s.image)}" alt="" loading="lazy">` : `<span class="ph"></span>`}<span class="sug-m"><b>${esc(s.name)}</b><span>${esc([s.numberText || s.number, s.set].filter(Boolean).join(" · "))}</span>${s.print ? `<i class="sug-p">${esc(s.print)}</i>` : ""}${s.near ? ` <i class="sug-p sug-near">Close number</i>` : ""}</span><span class="sug-v">${s.nm != null ? money(s.nm) : "–"}<small>${s.overall ? "market" : "NM"}</small></span></button>`).join("") + (trSugMore ? `<button type="button" class="sug-more" data-tsmore="${side}">${trSugBusy ? "Loading more…" : "Show more"}</button>` : "") : `<div class="sug-n">No TCGplayer matches.</div>`;
}
// the next results in the trade's search lists load when the end of a list scrolls into view (or Show more is tapped)
async function trSugMoreLoad(side) {
  if (!trSugMore || trSugBusy || trSugSide !== side || !Array.isArray(trSug)) return;
  const q = trSugQ; trSugBusy = true; let bx = $("tr-sug-" + side); if (bx) bx.innerHTML = trSugHTML(side);
  try { for (let n = 0; n < 3 && trSugMore && q === trSugQ; n++) { const j = await getJSON("/api/suggest?" + new URLSearchParams({ q, page: String(trSugPage + 1) })); if (q !== trSugQ) break;
      trSugPage = j.page ?? trSugPage + 1; trSugMore = !!j.more; const seen = new Set(trSug.map((x) => x.tcgId + "|" + x.print)); trSug.push(...(j.items || []).filter((x) => !seen.has(x.tcgId + "|" + x.print))); if ((j.items || []).length) break; } }
  catch {} finally { trSugBusy = false; bx = $("tr-sug-" + side); if (bx && q === trSugQ) bx.innerHTML = trSugHTML(side); trWatchMore(); }
}
function trPickMore() { trPickN += 20; const h = $("tr-hits"); if (h) h.innerHTML = trPickHTML(); trWatchMore(); }
let trMoreObs = null;
function trWatchMore() {
  if (!("IntersectionObserver" in window)) return;
  if (!trMoreObs) trMoreObs = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { const b = e.target; trMoreObs.unobserve(b); if (b.dataset.tsmore) trSugMoreLoad(b.dataset.tsmore); else if (b.dataset.tpmore) trPickMore(); } }, { rootMargin: "0px 0px 300px 0px" });
  trMoreObs.disconnect(); document.querySelectorAll(".tr [data-tsmore], .tr [data-tpmore]").forEach((b) => trMoreObs.observe(b));
}
function renderTrade(box) {
  trRMode = trMode();
  box.innerHTML = `<div class="tr">
  ${trTopHTML()}${shBanner()}${TRD.savedId && !TRD.editOf ? `<div class="sv-on" id="sv-on" role="note">${svBanner()}</div>` : ""}${TRD.editOf ? (() => { const r = TH.find((x) => x.id === TRD.editOf); return `<div class="th-warn ed" role="note">Editing the trade from ${r ? thDate(r.at) : "your history"}. Change it, then Save changes, or Cancel edit to put it back as it was.</div>`; })() : ""}
  <div class="tr-bal" id="tr-bal">${trBalHTML()}</div>
  <div class="tr-sec tr-pctsec">
    <div class="tr-cash"><label style="grid-column:${trMode() === "trade" ? "span 2" : "1/-1"}"><span id="tr-cdl">Cash ${trCashDir()} pay $</span><input id="tr-c1" data-dir="${trCashDir()}" type="number" min="0" step="any" inputmode="decimal" value="${trMoneyIn(trCashDir() === "you" ? TRD.cashOut : TRD.cashIn)}" placeholder="0"></label>${trMode() === "trade" ? `<label>Cash offer %<input id="tr-cpct" type="number" min="0" step="any" inputmode="decimal" value="${trCpShow()}"></label>` : ""}
      <div class="tr-auto" id="tr-cnote">${trCashNote()}</div></div>
    ${trMode() === "sell" ? `<div class="mu" style="font-size:12.5px;margin-top:6px">A buyer's cash always counts at 100% of market value. Your trade % and cash % don't apply.</div></div>` : `<div class="tr-h"><b>${trMode() === "buy" ? "Cash offer %" : "Their trade %"}</b><label class="sq-pn"><input id="tr-pct" type="number" min="0" step="any" inputmode="decimal" value="${trPct2(trAP())}" aria-label="${trMode() === "buy" ? "Cash offer percent" : "Trade percent"} for their cards">%</label></div>
    <input type="range" class="sq-rg" id="tr-rg" min="0" max="100" step="1" value="${Math.min(100, Math.round(trAP()))}" aria-label="${trMode() === "buy" ? "Cash offer percent" : "Trade percent"} for their cards">
    <div class="sq-pp" id="tr-pr">${SQ_PRESETS.map((x) => `<button type="button" class="sq-pb" data-tpp="${x}" aria-pressed="${trAP() === x}">${x}%</button>`).join("")}</div></div>`}
  <div class="tr-cols">
  <div class="tr-sec tr-you"><div class="tr-h"><b>Your cards</b><span class="tr-hc"><span class="mu">${TRD.give.length} card${TRD.give.length === 1 ? "" : "s"}</span><b id="tr-tg">${money(trMath().give)}</b></span></div>
    <div class="tr-srch"><div class="tr-add"><input id="tr-find" type="search" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="Your portfolio…" value="${esc(trFind)}" autocomplete="off"><button type="button" class="pill tr-cam" data-tx="scang" aria-label="Scan your card">📷</button></div>
    <div class="tr-hits" id="tr-hits">${trPickHTML()}</div>
    <input id="tr-sq-give" type="search" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="…or TCGplayer" autocomplete="off"><div class="tr-hits" id="tr-sug-give">${trSugHTML("give")}</div>${trCertHTML("give")}</div>
    ${TRD.give.map(trRow).join("")}</div>
  <div class="tr-sec tr-them"><div class="tr-h"><b>Their cards</b><span class="tr-hc"><span class="mu">${TRD.get.length} card${TRD.get.length === 1 ? "" : "s"}</span><b id="tr-tt">${money(trMath().getMk)}</b></span></div>
    <div class="tr-srch"><div class="tr-add"><input id="tr-sq-get" type="search" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="Search TCGplayer" autocomplete="off"><button type="button" class="pill tr-cam" data-tx="scan" aria-label="Scan their card">📷</button></div>
    <div class="tr-hits" id="tr-sug-get">${trSugHTML("get")}</div>${trCertHTML("get")}</div>
    ${TRD.get.map(trRow).join("")}</div>
  ${TRD.give.length || TRD.get.length ? `<button type="button" class="tr-swap" data-tx="swap" aria-label="Swap sides: your cards become theirs and theirs become yours" title="Swap sides">⇄</button>` : ""}</div>
  <div class="bar"><button class="pill on" type="button" data-tx="done" ${TRD.give.length || TRD.get.length ? "" : "disabled"}>${TRD.editOf ? "Save changes" : "Complete trade"}</button>${TRD.editOf ? "" : `${TRD.savedId ? '<span class="br" aria-hidden="true"></span>' : ""}<button class="pill" type="button" data-tx="save" ${TRD.give.length || TRD.get.length ? "" : "disabled"}>${TRD.savedId ? "Update saved trade" : "Save for later"}</button>${TRD.savedId && SV.some((r) => r.id === TRD.savedId) ? `<button class="pill" type="button" data-tx="savenew" ${TRD.give.length || TRD.get.length ? "" : "disabled"}>Save as new trade</button>` : ""}`}</div>
  <div class="sm">Your cards count at full market value; theirs at the trade % (set one card's own % in its box). The green or red number is where you stand: trade credit plus cash they add, minus your cards and cash you add. Graded cards use Collectr's price when the card is in your portfolio, otherwise tap Get eBay price for an estimate from recent eBay sales at that grade.</div></div>`;
  if (trCertOn === null) { trCertOn = false; getJSON("/api/psacert/check").then((j) => { if (j.on) { trCertOn = true; if (tradeOpen && trView === "an" && !document.activeElement.closest(".tr input")) render(); } }).catch(() => {}); }
  for (const c of [...TRD.give, ...TRD.get]) { if (c.pxNote === "type Collectr's price" && c.px == null) c.pxK = null; delete c.gBusy; if (c.pxK !== [c.cond, c.var, c.grade].join("|") && !(c.pid && trEach(c) != null)) trPrice(c); trLoadPrints(c); trFresh(c); trLive(c); trPriceHi(c); trFullNum(c); }
}
// a live price found for one copy goes to every copy of the same card, condition and printing in all your portfolios
// (no extra lookups: it's the same TCGplayer price). Graded copies and prices you typed in are left alone.
function pfSetLive(x, px, est, live) {
  const same = (y) => y === x || (!isGraded(y) && !(y.ovr > 0) && (y.cond || "Near Mint") === (x.cond || "Near Mint") && mVar(y.var) === mVar(x.var) &&
    mName(y.name) === mName(x.name) && mNum(y.num) === mNum(x.num) &&
    ((y.tcgId && x.tcgId && String(y.tcgId) === String(x.tcgId)) || mSetWords(y.set).join(" ") === mSetWords(x.set).join(" ")));
  const differs = P.items.some((y) => same(y) && (Math.abs((y.mkt ?? -1) - px) >= 0.005 || !!y.mktEst !== !!est || y.mktV !== 2));
  if (!differs) return 0;
  let n = 0;
  for (const y of P.items) if (same(y)) { y.mkt = px; y.mktEst = !!est; y.mktV = 2; y.pT = Date.now(); if (live) y.mktLive = Date.now(); else delete y.mktLive; if (!y.tcgId && x.tcgId) y.tcgId = x.tcgId; delete y.pWhy; delete y.mktSrc; n++; }
  store(); return n;
}
// on load: copies of a card that has a live price from the last day take that price too (nothing is looked up)
function pfSpreadLive() {
  let n = 0;
  // a card whose condition changed after its live price was set: that price was for the old condition, so look it up again
  let fixed = 0;
  for (const x of P.items) if (x.mktLive && x.mktV !== 2) { delete x.mktLive; x.pTry = 0; fixed++; }
  if (fixed) { store(); setTimeout(fillPrices, 0); }
  const live = P.items.filter((x) => x.mktLive && Date.now() - x.mktLive < 864e5 && x.mkt > 0 && !isGraded(x) && !(x.ovr > 0)).sort((a, b) => b.mktLive - a.mktLive);
  const done = new Set();
  for (const x of live) { if (done.has(x)) continue; const t = x.mktLive; n += pfSetLive(x, x.mkt, x.mktEst, true); x.mktLive = t;
    for (const y of P.items) if (y.mktLive >= Date.now() - 1000) { y.mktLive = t; done.add(y); } }
  if (n) { store(); if (!detail && !editing && !tradeOpen) render(); else trDraw(); }
}
setTimeout(pfSpreadLive, 0);
// your portfolio cards in a trade get TCGplayer's live price; when it differs, your portfolio is updated to it
// (raw cards only: graded cards keep Collectr's price). Checked at most every 6 hours per card.
async function trLive(c) {
  const x = c.pid && P.items.find((y) => y.id === c.pid);
  if (!x || isGraded(x) || c.grade || !x.tcgId || (c.cond || "Near Mint") !== (x.cond || "Near Mint") || (c.var || "") !== (x.var || "")) return;
  if (c.liveT && Date.now() - c.liveT < 6 * 3600e3) return;
  c.liveT = Date.now(); trSave();
  try {
    const j = await getJSON("/api/tcgprice?" + new URLSearchParams({ id: x.tcgId, cond: x.cond || "Near Mint", print: x.var || "", jp: isJp(x) ? "1" : "", live: "1" }));
    if (j.market > 0 && pfSetLive(x, j.market, j.est, j.live)) {
      trDraw();
      const pr = document.querySelector(`.tr [data-tid="${c.id}"][data-tf="own"]`); if (pr && !(c.own > 0)) pr.placeholder = (Math.round(unit(x) * 100) / 100).toFixed(2);
    }
  } catch { c.liveT = 0; }
}
// fill a card's Printing dropdown with what TCGplayer lists for it
async function trLoadPrints(c) {
  if (!c.tcgId || printsCache.get(String(c.tcgId))) return;
  try { printsCache.set(String(c.tcgId), (await getJSON("/api/tcgprints?id=" + encodeURIComponent(c.tcgId))).prints || []); } catch { return; }
  const list = printsCache.get(String(c.tcgId)); if (!list.length) return;
  if (!c.var) { c.var = list.find((p) => /holofoil/i.test(p) && !/reverse/i.test(p)) || list[0]; trSave(); trPrice(c); }
  document.querySelectorAll(`.tr select[data-tf="var"][data-tid="${c.id}"]`).forEach((s) => (s.innerHTML = printOpts(list, c.var)));
}

/* events */
document.addEventListener("click", (e) => {
  const root = e.target.closest && e.target.closest(".tr"); if (!root) return;
  const b = e.target.closest("button"); if (!b) return; const d = b.dataset;
  if (d.tx === "back") { tradeOpen = false; render(); scrollTo(0, 0); }
  else if (d.tx === "clear" && TRD.editOf) modal({ title: "Cancel this edit?", text: "Your changes are dropped and the trade goes back to how it was.", buttons: [{ label: "Cancel edit", value: true, kind: "danger" }, { label: "Keep editing", value: false, kind: "primary" }] })
    .then((v) => { if (v) thCancelEdit(); });
  else if (d.tx === "clear") modal({ title: "Clear this trade?", text: `Both sides and the cash are emptied. Your portfolio isn't changed.${TRD.savedId && SV.some((r) => r.id === TRD.savedId) ? " The saved copy stays in Saved." : ""}`, buttons: [{ label: "Clear", value: true, kind: "danger" }, { label: "Keep", value: false, kind: "primary" }] })
    .then((v) => { if (v) { TRD = { give: [], get: [], pct: TRD.pct, cashPct: TRD.cashPct, cashIn: 0, cashOut: 0 }; trSave(); render(); } });
  else if (d.tx === "scan") { sqTarget = "trade"; sqOpen(); }
  else if (d.tx === "scang") { sqTarget = "tradeGive"; sqOpen(); }
  else if (d.tx === "done") trComplete();
  else if (d.tx === "save") svSave();
  else if (d.tx === "savenew") svSave(true);
  else if (d.tx === "new") trNew();
  else if (d.tx === "swap") trSwap();
  else if (d.tx === "ceven") { TRD.cashAuto = true; trSave(); trDraw(); }
  else if (d.tx === "sum") trSummary();
  else if (d.tpick) { const x = P.items.find((y) => y.id === d.tpick); if (x) { trAddFromPortfolio(x); trFind = ""; render(); } }
  else if (d.tsmore) trSugMoreLoad(d.tsmore);
  else if (d.tpmore) trPickMore();
  else if (d.tsug != null) { const s = trSug[+d.tsug]; if (s) { trAddFound(s, d.tside); trSug = []; trSugSide = ""; render(); } }
  else if (d.tcert) { const i = $("tr-cert-" + d.tcert); trCert(d.tcert, i ? i.value : ""); }
  else if (d.tcertx) { trCertPend = null; render(); }
  else if (d.tpsx) { const c = [...TRD.give, ...TRD.get].find((x) => x.id === d.tpsx); if (c) { c.psaOpen = !c.psaOpen; trDraw(); } }
  else if (d.tpsc) { const [id, spec] = d.tpsc.split("|"), c = [...TRD.give, ...TRD.get].find((x) => x.id === id); if (c) trPsaChoose(c, spec); }
  else if (d.tgp) { const c = [...TRD.give, ...TRD.get].find((x) => x.id === d.tgp); if (c) trGradedLookup(c); }
  else if (d.tdel) { TRD.give = TRD.give.filter((c) => c.id !== d.tdel); TRD.get = TRD.get.filter((c) => c.id !== d.tdel); trSave(); render(); }
  else if (d.tpp) { trSetPct(+d.tpp); trSave(); const n = $("tr-pct"), r = $("tr-rg"); if (n) n.value = trAP(); if (r) r.value = trAP(); trDraw(); trRowsPct(); }
  else if (d.tzm) { const c = [...TRD.give, ...TRD.get].find((x) => x.id === d.tzm); if (c) ppZoom([c.tcgId ? `https://tcgplayer-cdn.tcgplayer.com/product/${c.tcgId}_in_1000x1000.jpg` : "", c.img], c.name); }
});
// the list-wide % shows as the placeholder in each card's own % box
function trRowsPct() { document.querySelectorAll('.tr [data-tf="pct"]').forEach((i) => (i.placeholder = trPct2(trAP()))); }
document.addEventListener("input", (e) => {
  const t = e.target; if (!t.closest || !t.closest(".tr")) return;
  if (t.id === "tr-pct" || t.id === "tr-rg") { if (t.value === "" || !Number.isFinite(+t.value)) return; trSetPct(Math.max(0, Math.round(+t.value * 10) / 10)); const o = t.id === "tr-pct" ? $("tr-rg") : $("tr-pct"); if (o) o.value = t.id === "tr-pct" ? Math.min(100, Math.round(trAP())) : trAP(); trSave(); trDraw(); trRowsPct(); return; }
  if (t.id === "tr-c1") { const v = Math.max(0, +t.value || 0); TRD.cashAuto = false; if (t.dataset.dir === "they") { TRD.cashIn = v; TRD.cashOut = 0; } else { TRD.cashOut = v; TRD.cashIn = 0; } trSave(); trDraw(); return; }
  // the cash $ and cash % move together: typing a % over cash you typed lets the $ fill itself at that %
  if (t.id === "tr-cpct") { if (t.value === "" || !Number.isFinite(+t.value)) return; if (trCashEff()) TRD.cashAuto = true; TRD.cashPct = Math.max(0, +t.value); trSave(); trDraw(); return; }
  if (t.id === "tr-find") { trFind = t.value; trPickN = 20; const h = $("tr-hits"); if (h) h.innerHTML = trPickHTML(); trWatchMore(); return; }
  if (t.id === "tr-sq-give" || t.id === "tr-sq-get") {
    const side = t.id === "tr-sq-give" ? "give" : "get", q = t.value.trim(); clearTimeout(trSugT);
    const box = $("tr-sug-" + side), other = $("tr-sug-" + (side === "give" ? "get" : "give")); if (other) other.innerHTML = "";
    if (q.length < 3) { trSug = []; trSugSide = ""; if (box) box.innerHTML = ""; return; }
    trSugSide = side; trSug = null; if (box) box.innerHTML = trSugHTML(side);
    trSugT = setTimeout(async () => { trSugQ = q; trSugPage = 0; trSugMore = false; trSugBusy = false;
      try { const j = await getJSON("/api/suggest?q=" + encodeURIComponent(q)); if (trSugSide !== side || t.value.trim() !== q) return; trSug = j.items || []; trSugMore = !!j.more; } catch { trSug = []; }
      const bx = $("tr-sug-" + side); if (bx) bx.innerHTML = trSugHTML(side); trWatchMore(); }, 400);
    return;
  }
  const c = [...TRD.give, ...TRD.get].find((x) => x.id === t.dataset.tid); if (!c) return;
  if (t.dataset.tf === "qty") { c.qty = Math.max(1, Math.min(c.max || 9999, Math.round(+t.value || 1))); }
  else if (t.dataset.tf === "own") c.own = Math.max(0, +t.value || 0);
  else if (t.dataset.tf === "pct") { delete c.crFix; if (t.value !== "") trPinRest(c); c.pct = t.value === "" || !Number.isFinite(+t.value) ? null : Math.max(0, +t.value); }
  else if (t.dataset.tf === "cr") { if (t.value === "") { c.pct = null; delete c.crFix; } else { const e = trEach(c); if (!(e > 0) || !Number.isFinite(+t.value)) return; trPinRest(c); c.crFix = Math.round(Math.max(0, +t.value) * 100) / 100; c.pct = Math.round(c.crFix / e * 1e6) / 1e4; } }
  else return;
  trSave(); trDraw();
});
document.addEventListener("change", (e) => {
  const t = e.target; if (!t.closest || !t.closest(".tr")) return;
  const c = [...TRD.give, ...TRD.get].find((x) => x.id === t.dataset.tid); if (!c) return;
  if (t.dataset.tf === "cond") { if (TR_GRADES.includes(t.value) || trIsGrade(t.value)) { c.grade = t.value; c.cond = "Near Mint"; c.cp = 0; } else { const v = cfParse(t.value); c.grade = ""; c.cond = v.cond; c.cp = v.cp; } trSave(); trPrice(c); render(); }
  else if (t.dataset.tf === "var") { c.var = t.value; trSave(); trPrice(c); render(); }
  else if (t.dataset.tf === "qty") { t.value = trQ(c); }
});

/* Trade summary: every card on both sides and the trade's numbers on one compact page, sized to screenshot whole
   and send to someone for review. "Show trade % and my position" can be turned off before sending it to the trader. */
let trSumMine = (() => { try { return localStorage.getItem("pp_trsum_mine") !== "0"; } catch { return true; } })();
function trSumRow(c, mine) {
  const each = trEach(c), q = trQ(c), tot = each != null ? each * q : null, get = c.side === "get", pc = trPctOf(c);
  const cond = condLabel(c);
  const pic = c.img || (c.tcgId ? `https://tcgplayer-cdn.tcgplayer.com/product/${c.tcgId}_in_1000x1000.jpg` : "");
  return `<div class="ts-r"><span class="ts-pic">${pic ? `<img src="${esc(pic)}" alt="">` : ""}</span>
    <span class="ts-m"><b class="ptn" data-ptn="${c.id}" role="link" tabindex="0" title="Open on the TCGplayer tab">${esc(c.name)}</b>${snHTML(c.set, c.num)}<span class="ts-tg"><i>${esc(cond)}</i>${c.var ? `<i>${esc(c.var)}</i>` : ""}${q > 1 ? `<i>×${q}</i>` : ""}</span>
    <span class="ts-v"><b>${tot != null ? money(tot) : "—"}</b>${q > 1 && each != null ? `<small>${money(each)} each</small>` : ""}${get && mine && tot != null ? `<small>${trPct2(pc)}% = ${money(tot * pc / 100)}</small>` : ""}</span></span></div>`;
}
function trSumHTML(past) {
  const m = trMath(), mine = trSumMine, cin = +TRD.cashIn || 0, cout = +TRD.cashOut || 0;
  const giveQ = TRD.give.reduce((a, c) => a + trQ(c), 0), getQ = TRD.get.reduce((a, c) => a + trQ(c), 0);
  const up = m.pos >= -0.005;
  const perCard = TRD.get.some((c) => c.pct != null && c.pct !== trAP());
  const line = (l, v, cls) => `<div class="ts-l${cls ? " " + cls : ""}"><span>${l}</span><b>${v}</b></div>`;
  const d = new Date(past ? past.at : Date.now()).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  return `<div class="ts-card" id="ts-card">
    <div class="ts-hd"><h3 class="ts-t">Trade summary</h3><span class="ts-br"><img src="/brand/icon-small.svg" width="22" height="22" alt=""><span>Price<span class="pp-dot">·</span>Plot<small class="mu">${esc(d)}</small></span></span></div>
    <div class="ts-cols">
      <div class="ts-s"><div class="ts-sh"><b>Your cards</b><span class="mu">${giveQ} card${giveQ === 1 ? "" : "s"}</span></div>
        ${TRD.give.map((c) => trSumRow(c, mine)).join("") || `<div class="mu ts-e">No cards</div>`}
        ${line("Market total", money(m.give), "tot")}${cout > 0 ? line("Cash needed to complete trade", money(cout), "cash") : ""}</div>
      <div class="ts-s them"><div class="ts-sh"><b>Their cards</b><span class="mu">${getQ} card${getQ === 1 ? "" : "s"}</span></div>
        ${TRD.get.map((c) => trSumRow(c, mine)).join("") || `<div class="mu ts-e">No cards</div>`}
        ${line("Market total", money(m.getMk), "tot")}${cin > 0 ? line("Cash needed to complete trade", money(cin), "cash") : ""}</div>
    </div>
    <div class="ts-bal">
      ${mine && m.mode === "sell" ? line("Cash they pay (100% of market)", money(cin))
        + `<div class="ts-pos" style="color:var(${up ? "--up" : "--dn"})"><span>My position</span><b>${up ? "+" : "−"}${money(Math.abs(m.pos))}</b></div>`
      : mine ? line(`${m.mode === "buy" ? "Cash offer" : "Trade credit"} for their cards at ${trPct2(trAP())}%${perCard ? " (some cards set separately)" : ""}`, money(m.credit))
        + (m.need != null ? line(`Their cards needed at ${trPct2(TRD.pct)}%`, money(m.need)) : "")
        + `<div class="ts-pos" style="color:var(${up ? "--up" : "--dn"})"><span>My position</span><b>${up ? "+" : "−"}${money(Math.abs(m.pos))}</b></div>` : ""}
    </div>
    <div class="ts-ft mu">${past ? `Prices from the day of the ${past.k.toLowerCase()}.${m.missing ? ` ${m.missing} card${m.missing === 1 ? " had" : "s had"} no price and counted as $0.` : ""}` : `Raw cards at TCGplayer market price${TRD.give.concat(TRD.get).some(trGraded) ? ", graded cards at Collectr's price or recent eBay sales" : ""}${TRD.give.concat(TRD.get).some((c) => c.own > 0) ? ", typed prices where set" : ""}.${m.missing ? ` ${m.missing} card${m.missing === 1 ? " has" : "s have"} no price and count${m.missing === 1 ? "s" : ""} as $0.` : ""}`}</div>
  </div>`;
}
function trSummary() {
  const ov = document.createElement("div"); ov.className = "ppm-ov ts-ov";
  const paint = () => { ov.innerHTML = `<div class="ts-wrap" role="dialog" aria-modal="true" aria-label="Trade summary">
    <div class="ts-bar"><label class="ts-tog"><input type="checkbox" data-tsm="1" ${trSumMine ? "checked" : ""}> Show trade % and my position</label><button type="button" class="pill" data-x="1">Close</button></div>
    ${trSumHTML()}
    <button type="button" class="ppm-x primary ts-share" data-share="1">${shFor() ? `Shared with ${shFor().last && shFor().last.them && shFor().last.them.name ? esc(shFor().last.them.name) : trRole()} ›` : `Share with ${trRole()}`}</button>
    <p class="mu ts-shh">${shFor() ? "See the link, QR code and anything they've sent back." : "Makes a link they can open on their own phone, no app or account needed. They can try their own %s and send them back."}</p></div>`; };
  const close = () => { removeEventListener("keydown", key); ov.remove(); }, key = (e) => { if (e.key === "Escape") close(); };
  ov.onclick = (e) => { if (e.target === ov || e.target.closest("[data-x]")) close(); else if (e.target.closest("[data-share]")) shStart(paint); };
  ov.onchange = (e) => { if (e.target.dataset.tsm) { trSumMine = e.target.checked; try { localStorage.setItem("pp_trsum_mine", trSumMine ? "1" : "0"); } catch {} paint(); } };
  ov.addEventListener("error", (e) => { if (e.target.tagName === "IMG" && e.target.closest(".ts-pic")) e.target.remove(); }, true);
  paint(); addEventListener("keydown", key); document.body.appendChild(ov); ov.querySelector("[data-x]").focus();
}

// a completed deal's summary (from Trade History on the portfolio chart): the same page, at that day's prices
function thSummary(rec) {
  const keep = TRD, fz = (c) => ({ ...c, own: c.each > 0 ? c.each : 0, pid: null });
  let html = "";
  TRD = { give: (rec.give || []).map(fz), get: (rec.get || []).map(fz), pct: rec.pct, cashPct: rec.cashPct, cashIn: +rec.cashIn || 0, cashOut: +rec.cashOut || 0, cashAuto: false };
  try { html = trSumHTML({ at: rec.at, k: pcKind(rec) }); } finally { TRD = keep; }
  const ov = document.createElement("div"); ov.className = "ppm-ov ts-ov";
  ov.innerHTML = `<div class="ts-wrap" role="dialog" aria-modal="true" aria-label="Trade summary"><div class="ts-bar"><span class="mu">${pcKind(rec)} · ${esc(new Date(rec.at).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }))}</span><button type="button" class="pill" data-x="1">Close</button></div>${html}</div>`;
  const close = () => { removeEventListener("keydown", key); ov.remove(); }, key = (e) => { if (e.key === "Escape") close(); };
  ov.onclick = (e) => { if (e.target === ov || e.target.closest("[data-x]")) close(); };
  ov.addEventListener("error", (e) => { if (e.target.tagName === "IMG" && e.target.closest(".ts-pic")) e.target.remove(); }, true);
  addEventListener("keydown", key); document.body.appendChild(ov); ov.querySelector("[data-x]").focus();
}
// the cards added to the portfolio on one day outside the trade analyzer (search, scan, import, by hand): what was paid
// and what they're worth now
let addRows = []; // the cards in the "Cards added" page that's open, so a tap on a name finds its card
function addSummary(a) {
  const pic = (x) => x.img || (x.tcgId ? `https://tcgplayer-cdn.tcgplayer.com/product/${x.tcgId}_in_1000x1000.jpg` : "");
  const tag = (x) => (isGraded(x) ? shortGrade(x.grade) : isSealed(x) ? "Sealed" : condLabel(x));
  // the same card added that day in separate entries (another portfolio, another row) shows as one line
  const m = new Map();
  for (const it of a.items) { const x = it.x, k = [x.name, x.set, x.num, x.var, tag(x), it.gone ? it.gone.id : ""].map((v) => String(v || "").toLowerCase()).join("|");
    const y = m.get(k) || { x, q: 0, paid: 0, cq: 0, now: 0, gone: it.gone }; y.q += it.q; if (x.cost > 0) { y.paid += x.cost * it.q; y.cq += it.q; } y.now += unit(x) * it.q; if (!y.x.img && x.img) y.x = x; m.set(k, y); }
  const rows = [...m.values()].sort((p, q) => q.now - p.now), paid = rows.reduce((t, r) => t + r.paid, 0); addRows = rows.map((r) => r.x);
  const now = rows.filter((r) => !r.gone).reduce((t, r) => t + r.now, 0), nPaid = rows.filter((r) => r.paid > 0).length;
  const day = new Date(a.d + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  const ov = document.createElement("div"); ov.className = "ppm-ov ts-ov";
  ov.innerHTML = `<div class="ts-wrap" role="dialog" aria-modal="true" aria-label="Cards added ${esc(day)}"><div class="ts-bar"><span class="mu">Buy · ${esc(day)}</span><button type="button" class="pill" data-x="1">Close</button></div>
    <div class="ts-card"><div class="ts-hd"><h3 class="ts-t">Cards added</h3><span class="ts-br"><img src="/brand/icon-small.svg" width="22" height="22" alt=""><span>Price<span class="pp-dot">·</span>Plot<small class="mu">${esc(day)}</small></span></span></div>
      <div class="mu" style="font-size:12.5px;margin:2px 0 6px">${a.n} card${a.n === 1 ? "" : "s"} added outside the trade analyzer (search, scan, import or by hand)</div>
      ${rows.map(({ x, q, gone, paid: pd, cq, now: nv }, i) => `<div class="ts-r" style="grid-template-columns:34px minmax(0,1fr) auto"><span class="ts-pic">${pic(x) ? `<img src="${esc(pic(x))}" alt="">` : ""}</span>
        <span class="ts-m"><b class="ptn" data-ptn="a:${i}" role="link" tabindex="0" title="Open on the TCGplayer tab">${esc(x.name)}</b>${snHTML(x.set, x.num)}<span class="ts-tg"><i>${esc(tag(x))}</i>${x.var && x.var !== "Normal" ? `<i>${esc(x.var)}</i>` : ""}${q > 1 ? `<i>×${q}</i>` : ""}${gone ? `<i>${pcKind(gone) === "Sell" ? "Sold" : "Traded"} ${esc(pcD(gone.at))}</i>` : ""}</span></span>
        <span class="ts-v" style="text-align:right">${pd > 0 ? `<b style="white-space:nowrap"><span class="mu" style="font-weight:400;font-size:12px">paid</span> ${money(pd)}</b>${cq < q ? `<small class="mu">for ${cq} of ${q}</small>` : ""}` : `<small class="mu" style="white-space:nowrap">no price paid</small>`}${gone ? "" : `<small>now ${money(nv)}</small>`}</span></div>`).join("")}
      <div class="ts-l tot"><span>Paid${nPaid < rows.length ? ` (${nPaid} of ${rows.length} with a price)` : ""}</span><b>${money(paid)}</b></div>
      <div class="ts-l"><span>Worth now${rows.some((r) => r.gone) ? " (still in your portfolio)" : ""}</span><b>${money(now)}</b></div></div></div>`;
  const close = () => { removeEventListener("keydown", key); ov.remove(); }, key = (e) => { if (e.key === "Escape") close(); };
  ov.onclick = (e) => { if (e.target === ov || e.target.closest("[data-x]")) close(); };
  ov.addEventListener("error", (e) => { if (e.target.tagName === "IMG" && e.target.closest(".ts-pic")) e.target.remove(); }, true);
  addEventListener("keydown", key); document.body.appendChild(ov); ov.querySelector("[data-x]").focus();
}
// who the other person is in this trade: cards on both sides → trader, only yours → buyer, only theirs → seller
function trRole() { const m = trMode(); return m === "sell" ? "buyer" : m === "buy" ? "seller" : "trader"; }
/* Share with trader: a short link (and QR code) to a page where the other trader sees this trade at today's market
   prices (they follow the market until the deal is done, unless you lock them), tries their own %s and sends them back. The link's code and key are kept on this phone (pp_shares); the key is
   needed to see activity, change settings or stop it. New counter-offers are checked for in the background. */
const SH_KEY = "pp_shares";
let SH = (() => { try { const a = JSON.parse(localStorage.getItem(SH_KEY) || "[]"); return Array.isArray(a) ? a.filter((x) => x && x.code && x.key && x.exp > Date.now()) : []; } catch { return []; } })();
const shStore = () => { try { localStorage.setItem(SH_KEY, JSON.stringify(SH)); } catch {} };
const shUrl = (code) => location.origin + "/t/" + code;
const shLive = (code) => SH.find((x) => x.code === code && x.exp > Date.now());
const shFor = () => (TRD.shareCode ? shLive(TRD.shareCode) : null);
let shName = (() => { try { return localStorage.getItem("pp_share_name") || ""; } catch { return ""; } })();
// a card whose price follows TCGplayer's market (so the shared trade keeps it current): raw, priced from TCGplayer,
// not a price you typed in or set on the portfolio card
const shLv = (c) => { const src = trSrc(c); return c.tcgId && !(c.own > 0) && !trGraded(c) && !(src && src.ovr > 0) ? { cond: c.cond || "Near Mint", print: c.var || "", jp: /japan/i.test(c.set || "") } : null; };
// what the other trader sees: cards, conditions, prices right now and the %s. Nothing else from the portfolio.
function shPayload() {
  const card = (c, get) => { const lv = shLv(c); return { id: c.id, name: c.name, set: c.set || "", num: c.num || "", cond: condLabel(c), var: c.var || "", qty: trQ(c), px: trEach(c),
    img: c.img || (c.tcgId ? `https://tcgplayer-cdn.tcgplayer.com/product/${c.tcgId}_in_1000x1000.jpg` : ""), ...(c.tcgId ? { tcg: String(c.tcgId) } : {}), ...(get && c.pct != null ? { pct: c.pct } : {}), ...(lv ? { lv } : {}), ...(c.pxSrc === "pi" && !(c.own > 0) ? { src: "pi" } : {}) }; };
  return { give: TRD.give.map((c) => card(c)), get: TRD.get.map((c) => card(c, true)), pct: TRD.pct, cashPct: TRD.cashPct, cashIn: +TRD.cashIn || 0, cashOut: +TRD.cashOut || 0 };
}
// same trade? (cards, conditions, quantities, %s and cash; prices that move with the market don't count)
const shShape = (t) => JSON.stringify({ ...t, give: t.give.map(({ px, img, lv, ...c }) => c), get: t.get.map(({ px, img, lv, ...c }) => c) });
const shSame = (a, b) => shShape(a) === shShape(b);
async function shApi(code, method, body) {
  const x = SH.find((y) => y.code === code);
  const r = await fetch("/api/share/" + code, { method, headers: { "Content-Type": "application/json", "x-share-key": x ? x.key : "" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 404 || r.status === 410) { SH = SH.filter((y) => y.code !== code); shStore(); }
  if (!r.ok) throw new Error(j.error || "Couldn't reach Price Plot. Try again.");
  return j;
}
// Share button in the trade summary: opens this trade's link if it has one, otherwise makes one
async function shStart(repaint) {
  const cur = shFor(); if (cur) return shPanel(cur.code, repaint);
  if (!TRD.give.length && !TRD.get.length) return toast("Add cards to the trade first");
  const m = trMath(); if (m.missing) { const ok = await modal({ title: "Some cards have no price yet", text: `${m.missing} card${m.missing === 1 ? " has" : "s have"} no price and will show as $0 on their page. Share anyway?`, buttons: [{ label: "Share anyway", value: true, kind: "primary" }, { label: "Wait", value: false, kind: "plain" }] }); if (!ok) return; }
  const btn = document.querySelector("[data-share]"); if (btn) { btn.disabled = true; btn.textContent = "Making link…"; }
  try {
    const payload = shPayload();
    const r = await fetch("/api/share", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trade: payload, label: shLabelOf(TRD, payload), opts: { name: shName, days: 7, contact: shContact }, ...(shPush ? { ownerSub: shPush } : {}) }) });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || "Couldn't make the link. Try again.");
    const snap = JSON.parse(JSON.stringify({ ...TRD, shareCode: undefined }));
    SH.unshift({ code: j.code, key: j.key, made: j.made, exp: j.exp, payload, snap, seen: 0, seenM: Date.now(), last: j, fresh: true }); SH = SH.slice(0, 40); shStore();
    TRD.shareCode = j.code; trSave();
    if (!j.saved) console.warn("Shared trades are kept in memory only (no database set), so links stop working when the server restarts.");
    if (repaint) repaint(); shPanel(j.code, repaint);
  } catch (e) { toast(e.message); if (btn) { btn.disabled = false; btn.textContent = "Share with " + trRole(); } }
}
const shWhen = (ms) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
function shCounterHTML(x, k, ci) {
  const t = (x.last && x.last.trade) || x.payload, was = (a, b, f) => (a !== b ? ` <span class="sh-was">was ${f(b)}</span>` : "");
  const v = (c) => (c.px > 0 ? c.px * (c.qty || 1) : 0), give = t.give.reduce((a, c) => a + v(c), 0);
  const per = Object.keys(k.cardPct || {}).length, pc = (c) => (per && k.cardPct[c.id] != null ? k.cardPct[c.id] : k.pct);
  const credit = t.get.reduce((a, c) => a + v(c) * pc(c) / 100, 0), pos = credit + k.cashIn - give - k.cashOut, up = pos >= -0.005;
  return `<div class="sh-co${ci >= (x.seen || 0) ? " new" : ""}"><div class="sh-coh"><b>Counter-offer from ${esc(shThemL(x))}</b><span class="mu">${shWhen(k.at)}</span></div>
    ${k.note ? `<div class="sh-q">“${esc(k.note)}”</div>` : ""}
    <div class="sh-kv">${t.get.length ? `<span>Trade %</span><b>${k.pct}%${was(k.pct, t.pct, (z) => z + "%")}</b><span>Cash %</span><b>${k.cashPct}%${was(k.cashPct, t.cashPct, (z) => z + "%")}</b>` : ""}
    ${k.cashIn || t.cashIn ? `<span>Cash they add</span><b>${money(k.cashIn)}${was(k.cashIn, t.cashIn, money)}</b>` : ""}${k.cashOut || t.cashOut ? `<span>Cash you add</span><b>${money(k.cashOut)}${was(k.cashOut, t.cashOut, money)}</b>` : ""}
    ${t.get.length ? `<span>Credit for their cards</span><b>${money(credit)}</b>` : ""}<span>Your position at their numbers</span><b style="color:var(${up ? "--up" : "--dn"})">${up ? "+" : "−"}${money(Math.abs(pos))}</b></div>
    ${per ? `<div class="mu" style="font-size:12px;margin-top:4px">Card by card: ${t.get.map((c) => `${esc(c.name)} ${trPct2(pc(c))}%`).join(" · ")}</div>` : ""}
    <button type="button" class="ppm-x primary" data-shload="${ci}" style="width:100%;margin-top:10px">Load into trade analyzer</button></div>`;
}
// how to reach you: shown on every trade page you share, and still there after a link expires
const shContactKey = "pp_share_contact";
let shContact = (() => { try { return JSON.parse(localStorage.getItem(shContactKey) || "null") || { ig: "", phone: "", email: "", other: "" }; } catch { return { ig: "", phone: "", email: "", other: "" }; } })();
// this phone's push subscription, sent with every link it makes so new messages reach you
let shPush = (() => { try { return JSON.parse(localStorage.getItem("pp_push") || "null"); } catch { return null; } })();
const shIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const shStandalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const shPushOK = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
const shU8 = (b64) => { const s = atob((b64 + "===".slice((b64.length + 3) % 4)).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(s, (c) => c.charCodeAt(0)); };
async function shPushOn(vapid) {
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error(perm === "denied" ? "Notifications are blocked for Price Plot. Turn them on in your browser or phone settings." : "Notifications weren't turned on.");
  const reg = await navigator.serviceWorker.register("/sw.js"); await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && sub.options && sub.options.applicationServerKey && btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") !== vapid) { await sub.unsubscribe(); sub = null; }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: shU8(vapid) });
  shPush = sub.toJSON(); try { localStorage.setItem("pp_push", JSON.stringify(shPush)); } catch {}
  for (const y of SH.filter((z) => z.exp > Date.now())) { try { y.last = await shApi(y.code, "PUT", { ownerSub: shPush }); } catch {} }
  if (CL) { try { CL.last = await clApi("PUT", { ownerSub: shPush }); clStore(); } catch {} }
  shStore();
}
// the red number on the Home Screen icon: unread messages across your shared trades (saved for the notification worker too)
let shBadgeN = -1;
function shAppBadge(n) {
  if (n === shBadgeN) return; shBadgeN = n;
  try { caches.open("pp-badge").then((c) => c.put("/n", new Response(String(n)))).catch(() => {}); } catch {}
  try { if (n && navigator.setAppBadge) navigator.setAppBadge(n).catch(() => {}); else if (navigator.clearAppBadge) navigator.clearAppBadge().catch(() => {}); } catch {}
}
// if the phone's notification sign-up changed (or was turned on before this phone kept track of it), send the current one to your links
if (shPushOK() && Notification.permission === "granted") navigator.serviceWorker.ready.then((reg) => reg.pushManager.getSubscription()).then(async (sub) => {
  if (!sub || (shPush && shPush.endpoint === sub.endpoint)) return;
  shPush = sub.toJSON(); try { localStorage.setItem("pp_push", JSON.stringify(shPush)); } catch {}
  for (const y of SH.filter((z) => z.exp > Date.now())) { try { y.last = await shApi(y.code, "PUT", { ownerSub: shPush }); } catch {} }
  if (CL) { try { CL.last = await clApi("PUT", { ownerSub: shPush }); clStore(); } catch {} }
  shStore();
}).catch(() => {});
async function shPushOff() {
  shPush = null; try { localStorage.removeItem("pp_push"); } catch {}
  try { const reg = await navigator.serviceWorker.getRegistration("/sw.js"); const sub = reg && (await reg.pushManager.getSubscription()); if (sub) await sub.unsubscribe(); } catch {}
  for (const y of SH.filter((z) => z.exp > Date.now())) { try { y.last = await shApi(y.code, "PUT", { ownerSub: null }); } catch {} }
  if (CL) { try { CL.last = await clApi("PUT", { ownerSub: null }); clStore(); } catch {} }
  shStore();
}
// a soft ding and a buzz for a new message while the app is open
let shAudio = null;
addEventListener("pointerdown", () => { try { shAudio = shAudio || new (window.AudioContext || window.webkitAudioContext)(); if (shAudio.state === "suspended") shAudio.resume(); } catch {} }, { passive: true });
function shDing() {
  try { if (shAudio) { const t0 = shAudio.currentTime; [[880, 0], [1320, 0.12]].forEach(([f, d]) => { const o = shAudio.createOscillator(), g = shAudio.createGain(); o.frequency.value = f; g.gain.setValueAtTime(0.0001, t0 + d); g.gain.exponentialRampToValueAtTime(0.18, t0 + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.35); o.connect(g).connect(shAudio.destination); o.start(t0 + d); o.stop(t0 + d + 0.4); }); } } catch {}
  try { navigator.vibrate && navigator.vibrate([120, 60, 120]); } catch {}
}
const shTm = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const shDay = (ms) => new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
// the other person, by name when they gave one, otherwise by role: both sides have cards → trader, only yours → buyer, only theirs → seller
const shRole = (x) => { const t = (x.last && x.last.trade) || x.payload || {}, g = (t.give || []).length, r = (t.get || []).length; return g && r ? "trader" : g ? "buyer" : r ? "seller" : "trader"; };
const shThemL = (x) => (x.last && x.last.them && x.last.them.name) || "the " + shRole(x);
// your label for a shared deal (only you see it): the saved trade's name, else its most valuable card and how many more
function shAutoLabel(p) {
  const cs = [...((p && p.give) || []), ...((p && p.get) || [])]; if (!cs.length) return "";
  const top = cs.reduce((a, c) => ((+c.px || 0) * (+c.qty || 1) > (+a.px || 0) * (+a.qty || 1) ? c : a), cs[0]);
  return (top.name || "Trade") + (cs.length > 1 ? ` + ${cs.length - 1} more` : "");
}
function shLabelOf(t, p) { return ((t && t.savedName) || "").trim() || shAutoLabel(p); }
const shLbl = (x) => x.label || (x.last && x.last.label) || shAutoLabel(x.payload);
// keep a link's label in step with the trade: saving or renaming it updates the next notification's title
function shLabelSync() {
  const x = TRD.shareCode && SH.find((y) => y.code === TRD.shareCode && y.exp > Date.now()); if (!x) return;
  const want = shLabelOf(TRD, x.payload); if (!want || want === x.label) return;
  x.label = want; shStore(); shApi(x.code, "PUT", { label: want }).then((j) => { x.last = j; shStore(); }).catch(() => { x.label = ""; });
}
const shThem = (x) => (x.last && x.last.them && x.last.them.name) || "The " + shRole(x);
const shNewMsgs = (x) => ((x.last && x.last.msgs) || []).filter((m) => m.by === "them" && m.at > (x.seenM || 0));
// the chat on your side: their messages on the left, yours on the right, counter-offers as cards you can load
function shThread(x) {
  const L = x.last || {}, msgs = L.msgs || [], cs = L.counters || [], inThread = new Set(msgs.filter((m) => m.ci != null).map((m) => m.ci));
  let out = `<div class="cs">You shared this trade · ${shWhen(x.made)}</div>`;
  cs.forEach((k, ci) => { if (!inThread.has(ci)) out += shCounterHTML(x, k, ci); }); // offers sent before messages existed
  msgs.forEach((m, i) => {
    const prev = msgs[i - 1]; if (!prev || shDay(prev.at) !== shDay(m.at)) out += `<div class="cs">${shDay(m.at)}</div>`;
    if (m.up) { out += `<div class="cu">You updated the trade · ${shTm(m.at)}</div>`; return; }
    if (m.ci != null && cs[m.ci]) { out += shCounterHTML(x, cs[m.ci], m.ci); return; }
    const mine = m.by === "me";
    out += `<div class="cm ${mine ? "r" : "l"}"><div class="bb">${esc(m.text || "")}</div><small>${mine ? "You" : esc(shThem(x))} · ${shTm(m.at)}</small></div>`;
  });
  if (!msgs.length && !cs.length) out += `<div class="cs" style="margin-top:6px">No messages yet. They can message you from the trade page, and you can message them here.</div>`;
  return out;
}
// the share panel: Messages (chat with the other trader) and Link (link, QR code, settings, contact info, activity, pause, stop)
function shPanel(code, repaint, tab) {
  const x = SH.find((y) => y.code === code); if (!x) return;
  const old = $("ppshare"); if (old) old.remove();
  const ov = document.createElement("div"); ov.className = "ppm-ov"; ov.id = "ppshare";
  let busy = false, timer = null, sending = false, err = "";
  tab = tab || (x.fresh ? "link" : "msg"); delete x.fresh;
  const close = () => { clearTimeout(timer); removeEventListener("keydown", key); ov.remove(); if (repaint) repaint(); renderIfTrade(); }, key = (e) => { if (e.key === "Escape" && !ov.querySelector("textarea:focus")) close(); };
  const markSeen = () => { if (tab !== "msg" || document.hidden) return; const m = (x.last && x.last.msgs) || []; x.seenM = Math.max(x.seenM || 0, ...m.map((y) => y.at)); x.seen = ((x.last && x.last.counters) || []).length; shStore(); shBadge(); };
  const paint = () => {
    const L = x.last || {}, o = L.opts || { name: shName, days: 7, allow: { pct: true, cash: true, money: true, send: true } }, A = o.allow, url = shUrl(code), paused = !!o.paused, ct = o.contact || shContact;
    const changed = TRD.shareCode === code && !shSame(shPayload(), x.payload), them = L.them || {}, unread = shNewMsgs(x).length;
    // keep what's being typed, where it's scrolled to, and focus across repaints
    const pm = ov.querySelector(".ppm"), ta = ov.querySelector("#sh-msg"), draft = ta ? ta.value : x.draft || "", hadFocus = ta && document.activeElement === ta, sel = ta ? [ta.selectionStart, ta.selectionEnd] : null;
    const atEnd = pm ? pm.scrollTop + pm.clientHeight >= pm.scrollHeight - 40 : tab === "msg", top = pm ? pm.scrollTop : 0;
    const fOn = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.shct;
    const evName = (e) => ({ made: "Link made", open: "They opened the link", updated: "You updated the trade", paused: "You paused the link", resumed: "You turned the link back on", locked: "You locked the prices", unlocked: "Prices back on live market values" }[e.t] || e.t);
    const evs = (L.events || []).slice().reverse().map((e) => `<div class="sh-ev"><i></i><div><b>${evName(e)}</b><div class="mu">${shWhen(e.at)}</div></div></div>`).join("");
    const tog = (k, label) => `<label class="sh-opt"><span>${label}</span><span class="sh-sw"><input type="checkbox" data-sha="${k}" ${A[k] ? "checked" : ""}><span></span></span></label>`;
    const cf = (k, label, ph, type) => `<label class="sh-opt"><span>${label}</span><input data-shct="${k}" type="${type || "text"}" value="${esc(ct[k] || "")}" placeholder="${ph}" maxlength="${k === "other" ? 120 : 60}" autocomplete="off"></label>`;
    const pushLine = !shPushOK() ? "" : shPush ? `<div class="sh-ns">You get notifications on this phone. <button type="button" class="lnk" data-shtest="1">Send a test</button> · <button type="button" class="lnk" data-shpush="0">Turn off</button></div>`
      : shIOS && !shStandalone ? `<div class="sh-ns">To get notifications on iPhone, add Price Plot to your Home Screen (Share, then Add to Home Screen) and open it from there.</div>`
      : `<div class="sh-ns"><button type="button" class="pill" data-shpush="1">Get notifications on this phone</button></div>`;
    const theyGet = them.push ? "notifications on their phone" : them.email ? "email" : "";
    const msgTab = `${paused ? `<div class="sh-pz">This link is paused. They can't see the trade, but you can still message each other. <button type="button" class="lnk" data-shpause="0">Turn it back on</button></div>` : ""}
      <div class="sh-ns">${theyGet ? `${esc(shThem(x))} gets your replies by <b>${theyGet}</b>.` : `${esc(shThem(x))} only sees your replies when the trade page is open.`}</div>${pushLine}
      <div class="sh-chl">${shThread(x)}</div>
      <div class="sh-cc">${changed && !paused ? `<div class="cc-c"><button type="button" data-shup="1">Attach updated trade</button></div>` : ""}
        <div class="cc-r"><label for="sh-msg" style="position:absolute;left:-9999px">Message</label><textarea id="sh-msg" rows="1" maxlength="800" placeholder="Message ${esc(shThemL(x))}…"></textarea>
        <button type="button" class="snd" data-shsendmsg="1" aria-label="Send"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#14213D" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="M5 12l7-7 7 7"/></svg></button></div>
        <div class="sh-err" role="alert">${esc(err)}</div></div>`;
    const lockOn = !!o.lock;
    const linkTab = `<div class="mu" style="font-size:12.5px">Link works until ${shWhen(x.exp)}</div>
      ${paused ? `<div class="sh-pz">Paused. The link shows “paused” instead of the trade. <button type="button" class="lnk" data-shpause="0">Turn it back on</button></div>` : ""}
      ${changed ? `<div class="sh-chg">You've changed this trade since sharing it. <button type="button" class="pill" data-shup="1">Update the link</button></div>` : ""}
      <div class="sh-link"><span>${esc(url.replace(/^https?:\/\//, "").replace(/\/t\/.*/, "/t/"))}<b>${code}</b></span><button type="button" class="pill" data-shcp="1">Copy</button></div>
      <div class="sh-acts">${navigator.share ? `<button type="button" class="pill" data-shsend="1">Send…</button>` : ""}<a class="pill" href="${url}?me=1" target="_blank" rel="noopener">Preview their page</a></div>
      <div class="sh-qr" aria-label="QR code for the link">${typeof qrSVG === "function" ? qrSVG(url, 200) : ""}</div>
      <p class="mu" style="font-size:12.5px;text-align:center;margin:0 0 6px">Have them scan this with their phone camera</p>
      <div class="sh-set">
        <label class="sh-opt"><span>Show as</span><input data-shname="1" value="${esc(o.name)}" placeholder="Your name or shop" maxlength="40" autocomplete="off"></label>
        <div class="sh-opt sh-optw"><span>Link works for</span><span class="sh-chips">${[[1, "24 hours"], [7, "7 days"], [30, "30 days"]].map(([d, l]) => `<button type="button" class="sh-chip" data-shd="${d}" aria-pressed="${o.days === d}">${l}</button>`).join("")}</span></div>
        <label class="sh-opt"><span>Lock prices<small class="mu" style="display:block;font-size:11.5px;font-weight:400">${lockOn ? `Locked ${o.lockAt ? shWhen(o.lockAt) : ""}. Prices stay as they are.` : "Off: prices follow the market until the deal is done."}</small></span><span class="sh-sw"><input type="checkbox" data-shlock="1" ${lockOn ? "checked" : ""}><span></span></span></label>
        ${tog("pct", "They can change trade %")}${tog("cash", "They can change cash %")}${tog("money", "They can add cash")}${tog("send", "They can send numbers back")}
      </div>
      <h4 class="sh-h4">Your contact info</h4>
      <p class="mu" style="font-size:12px;margin:0 0 2px">Shows on the trade page, and stays on the link after it expires or you stop it, so they can still find you. Saved on this phone for every link you share.</p>
      <div class="sh-set">${cf("ig", "Instagram", "@yourshop")}${cf("phone", "Phone", "Call or text", "tel")}${cf("email", "Email", "you@email.com", "email")}${cf("other", "Other", "Facebook, website, show table…")}</div>
      <p class="mu" style="font-size:11.5px;margin:8px 0 0">They see both sides' cards at ${lockOn ? "the prices you locked" : "today's market prices, updated as the market moves"}. They never see your position or anything else in your app.</p>
      <h4 class="sh-h4">Activity</h4>${evs || `<div class="mu" style="font-size:13px">Nothing yet.</div>`}
      <button type="button" class="ppm-x danger" data-shstop="1" style="width:100%;margin-top:14px">Stop sharing</button>
      <button type="button" class="ppm-x" data-shpause="${paused ? 0 : 1}" style="width:100%;margin-top:8px">${paused ? "Resume sharing" : "Pause sharing"}</button>
      <p class="mu" style="font-size:11.5px;margin:6px 0 0;text-align:center">${paused ? "Turns the same link back on, with the chat and history." : "Pause hides the trade but keeps the link, the chat and the history, so you can turn it back on."}</p>`;
    ov.innerHTML = `<div class="ppm sh" role="dialog" aria-modal="true" aria-label="Shared trade">
      <div class="sh-hd"><div style="min-width:0"><h3>Shared with ${esc(shThemL(x))}${paused ? ` <span class="sh-tag">Paused</span>` : ""}</h3><div class="mu" style="font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(shLbl(x))}</div></div><button type="button" class="pill" data-shx="1">Done</button></div>
      <div class="sh-tabs" role="tablist"><button type="button" role="tab" data-shtab="msg" aria-selected="${tab === "msg"}">Messages${unread ? ` <span class="sh-dot">${unread}</span>` : ""}</button><button type="button" role="tab" data-shtab="link" aria-selected="${tab === "link"}">Link & settings</button></div>
      ${tab === "msg" ? msgTab : linkTab}</div>`;
    const npm = ov.querySelector(".ppm"), nta = ov.querySelector("#sh-msg");
    if (nta) { nta.value = draft; const fit = () => { nta.style.height = "auto"; nta.style.height = Math.min(140, nta.scrollHeight + 2) + "px"; }; nta.oninput = () => { x.draft = nta.value; fit(); }; fit(); if (hadFocus) { nta.focus(); try { nta.setSelectionRange(sel[0], sel[1]); } catch {} } }
    if (npm) npm.scrollTop = tab === "msg" && atEnd ? npm.scrollHeight : top;
    if (fOn) { const f = ov.querySelector(`[data-shct="${fOn}"]`); if (f) f.focus(); }
    markSeen();
  };
  const save = async (body) => { if (busy) return; busy = true; try { x.last = await shApi(code, "PUT", body); x.exp = x.last.exp; if (body.trade) { x.payload = body.trade; x.snap = JSON.parse(JSON.stringify({ ...TRD, shareCode: undefined })); } shStore(); } catch (e) { toast(e.message); if (!SH.includes(x)) return close(); } busy = false; paint(); };
  const refresh = async () => {
    try {
      const before = shNewMsgs(x).length; x.last = await shApi(code, "GET"); x.exp = x.last.exp;
      if (shNewMsgs(x).length > before) shDing();
      shStore(); paint(); shBadge();
    } catch (e) { if (!SH.includes(x)) { toast(e.message); close(); } }
  };
  const loop = () => { clearTimeout(timer); timer = setTimeout(async () => { const f = document.activeElement; if (!document.hidden && !busy && !sending && !(f && f.matches && f.matches("input[data-shname],input[data-shct]"))) await refresh(); loop(); }, tab === "msg" ? 6000 : 15000); };
  const sendMsg = async () => {
    const ta = ov.querySelector("#sh-msg"), text = ta ? ta.value.trim() : ""; if (!text || sending) return;
    sending = true; err = ""; const b = ov.querySelector("[data-shsendmsg]"); if (b) b.disabled = true;
    try {
      const r = await fetch(`/api/share/${code}/msg`, { method: "POST", headers: { "Content-Type": "application/json", "x-share-key": x.key }, body: JSON.stringify({ text }) }), j = await r.json().catch(() => ({}));
      if (r.status === 404) { SH = SH.filter((y) => y.code !== code); shStore(); toast(j.error || "This link has expired."); sending = false; return close(); }
      if (!r.ok) throw new Error(j.error || "Couldn't send. Try again.");
      ta.value = ""; x.draft = ""; x.last.msgs = [...(x.last.msgs || []), j.msg]; shStore();
    } catch (e) { err = e.message || "Couldn't send. Check your connection."; }
    sending = false; paint(); const pm = ov.querySelector(".ppm"); if (pm) pm.scrollTop = pm.scrollHeight; const nt = ov.querySelector("#sh-msg"); if (nt) nt.focus();
  };
  const saveContact = () => {
    const c = { ...shContact }; ov.querySelectorAll("[data-shct]").forEach((i) => (c[i.dataset.shct] = i.value.trim()));
    shContact = c; try { localStorage.setItem(shContactKey, JSON.stringify(c)); } catch {}
    save({ opts: { ...(x.last && x.last.opts), contact: c } }).then(() => { if (x.last && x.last.opts && x.last.opts.contact) { shContact = { ...c, ...x.last.opts.contact }; try { localStorage.setItem(shContactKey, JSON.stringify(shContact)); } catch {} } });
    // your other live links get the same contact info
    for (const y of SH.filter((z) => z !== x && z.exp > Date.now() && z.last)) shApi(y.code, "PUT", { opts: { ...y.last.opts, contact: c } }).then((j) => { y.last = j; shStore(); }).catch(() => {});
  };
  ov.addEventListener("click", async (e) => {
    const t = e.target;
    if (t === ov || t.closest("[data-shx]")) return close();
    if (t.closest("[data-shtab]")) { tab = t.closest("[data-shtab]").dataset.shtab; err = ""; paint(); if (tab === "msg") { const pm = ov.querySelector(".ppm"); if (pm) pm.scrollTop = pm.scrollHeight; } loop(); }
    else if (t.closest("[data-shsendmsg]")) sendMsg();
    else if (t.closest("[data-shpush]")) {
      if (t.closest("[data-shpush]").dataset.shpush === "1") { try { await shPushOn(x.last && x.last.vapid); toast("Notifications on for your shared trades"); } catch (er) { toast(er.message || "Couldn't turn on notifications"); } }
      else { await shPushOff(); toast("Notifications off"); }
      paint();
    }
    else if (t.closest("[data-shtest]")) {
      try {
        const r = await fetch(`/api/share/${code}/pushtest`, { method: "POST", headers: { "Content-Type": "application/json", "x-share-key": x.key }, body: JSON.stringify({ sub: shPush }) }), j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || "Couldn't send a test.");
        const bad = (j.results || []).find((y) => !y.ok);
        if (!bad) toast("Test sent. It should show up in a few seconds. If it doesn't, check Settings › Notifications › Price Plot.");
        else await modal({ title: "The test didn't go through", text: `${bad.host.includes("apple") ? "Apple" : bad.host} answered ${bad.status || "nothing"}${bad.why ? ": " + bad.why : ""}. Send this to Claude to fix it.`, buttons: [{ label: "OK", value: true, kind: "primary" }] });
      } catch (er) { toast(er.message); }
    }
    else if (t.closest("[data-shcp]")) copyLink(t.closest("[data-shcp]"), shUrl(code));
    else if (t.closest("[data-shsend]")) { try { await navigator.share({ title: "Trade proposal", text: "Here's the trade. Try your own %s and send them back:", url: shUrl(code) }); } catch {} }
    else if (t.closest("[data-shd]")) save({ opts: { ...(x.last && x.last.opts), days: +t.closest("[data-shd]").dataset.shd } });
    else if (t.closest("[data-shup]")) save({ trade: shPayload() });
    else if (t.closest("[data-shload]")) { const L = x.last.counters[+t.closest("[data-shload]").dataset.shload]; if (L && (await shLoad(x, L))) close(); }
    else if (t.closest("[data-shpause]")) { const on = t.closest("[data-shpause]").dataset.shpause === "1"; await save({ opts: { ...(x.last && x.last.opts), paused: on } }); toast(on ? "Paused. The link shows “paused” until you turn it back on." : "Sharing is back on. Same link."); }
    else if (t.closest("[data-shstop]")) {
      const v = await modal({ title: "Stop sharing this trade?", text: "The link stops working right away, and the messages and anything they sent are deleted. Your contact info stays on the link. To keep everything, pause instead.", buttons: [{ label: "Stop sharing", value: "stop", kind: "danger" }, { label: "Pause instead", value: "pause", kind: "primary" }, { label: "Keep it", value: false, kind: "plain" }] });
      if (v === "pause") { await save({ opts: { ...(x.last && x.last.opts), paused: true } }); toast("Paused. The link shows “paused” until you turn it back on."); return; }
      if (v !== "stop") return;
      try { await shApi(code, "DELETE"); } catch {} SH = SH.filter((y) => y.code !== code); shStore(); if (TRD.shareCode === code) { delete TRD.shareCode; trSave(); } toast("Sharing stopped. The link now says it has expired."); close();
    }
  });
  ov.addEventListener("keydown", (e) => { if (e.target.id === "sh-msg" && e.key === "Enter" && !e.shiftKey && matchMedia("(hover:hover)").matches) { e.preventDefault(); sendMsg(); } });
  ov.addEventListener("change", (e) => {
    const t = e.target;
    if (t.dataset.shlock) { const on = t.checked; save({ opts: { ...(x.last && x.last.opts), lock: on } }).then(() => toast(on ? "Prices locked. They stay as they are now." : "Prices follow the market again.")); }
    else if (t.dataset.sha) save({ opts: { ...(x.last && x.last.opts), allow: { ...((x.last && x.last.opts && x.last.opts.allow) || {}), [t.dataset.sha]: t.checked } } });
    else if (t.dataset.shname) { shName = t.value.trim(); try { localStorage.setItem("pp_share_name", shName); } catch {} save({ opts: { ...(x.last && x.last.opts), name: shName } }); }
    else if (t.dataset.shct) saveContact();
  });
  const vis = () => { if (!document.hidden) { markSeen(); refresh(); } }; document.addEventListener("visibilitychange", vis);
  // stop listening once the panel is gone
  new MutationObserver((_, mo) => { if (!ov.isConnected) { document.removeEventListener("visibilitychange", vis); clearTimeout(timer); mo.disconnect(); } }).observe(document.body, { childList: true });
  paint(); addEventListener("keydown", key); document.body.appendChild(ov);
  if (tab === "msg") { const pm = ov.querySelector(".ppm"); if (pm) pm.scrollTop = pm.scrollHeight; }
  refresh(); loop();
}
// a counter-offer's numbers into the trade analyzer: the same trade if it's still open there, otherwise the shared copy
async function shLoad(x, k) {
  const apply = (t) => { t.pct = k.pct; t.cashPct = k.cashPct; t.cashIn = k.cashIn; t.cashOut = k.cashOut; const per = Object.keys(k.cardPct || {}).length; t.get.forEach((c) => { c.pct = per && k.cardPct[c.id] != null ? k.cardPct[c.id] : null; delete c.crFix; }); };
  if (TRD.shareCode !== x.code) {
    if (TRD.editOf) { toast("Save or cancel the trade you're editing first"); return false; }
    if (TRD.give.length || TRD.get.length) {
      const v = await modal({ title: "Replace the trade in the analyzer?", text: "The shared trade, with their numbers, replaces what's in the analyzer now. Save it first to keep it.", buttons: [{ label: "Replace it", value: true, kind: "danger" }, { label: "Cancel", value: false, kind: "plain" }] });
      if (!v) return false;
    }
    const back = (c) => { const o = { ...c }, src = o.pid && P.items.find((y) => y.id === o.pid); if (o.pid && !src) delete o.pid; else if (src) o.max = src.qty; return o; };
    const s = x.snap || {}; TRD = { give: (s.give || []).map(back), get: (s.get || []).map(back), pct: s.pct ?? 80, cashPct: s.cashPct ?? 70, cashIn: s.cashIn || 0, cashOut: s.cashOut || 0, shareCode: x.code };
  }
  apply(TRD); trSave();
  const ts = document.querySelector(".ts-ov"); if (ts) ts.remove();
  trView = "an"; trGoOpen(); toast(`Loaded their numbers: ${k.pct}% trade, ${k.cashPct}% cash`);
  return true;
}
function renderIfTrade() { shBadge(); }
// new messages or counter-offers on any of this phone's links
const shUnseen = () => SH.filter((x) => x.exp > Date.now() && x.last && (shNewMsgs(x).length || (x.last.counters || []).length > (x.seen || 0)));
function shBanner() {
  const n = shUnseen(); if (!n.length) return `<span id="tr-shnew" hidden></span>`;
  const k = n.reduce((a, x) => a + Math.max(shNewMsgs(x).length, 1), 0), who = n.length === 1 ? ` from ${esc(shThemL(n[0]))} · ${esc(shLbl(n[0]))}` : "";
  return `<div class="sv-on sh-new" id="tr-shnew" role="note"><span><b>${k === 1 ? "New message" : k + " new messages"}${who}</b> on ${n.length === 1 ? "your shared trade" : n.length + " shared trades"}</span><button type="button" class="pill" data-shopen="${n[0].code}">View</button></div>`;
}
function shBadge() { const b = $("tr-shnew"); if (b) b.outerHTML = shBanner(); }
let shPolling = false;
async function shPoll() {
  if (shPolling || document.hidden) return; shPolling = true;
  SH = SH.filter((x) => x.exp > Date.now()); shStore();
  for (const x of SH.slice(0, 15)) {
    try {
      const before = x.last ? shNewMsgs(x).length : 0; x.last = await shApi(x.code, "GET"); x.exp = x.last.exp;
      const n = shNewMsgs(x).length; if (n > before && !$("ppshare")) { shDing(); toast(`New message from ${shThemL(x)} · ${shLbl(x)}`, { label: "View", run: () => shPanel(x.code, null, "msg") }); }
    } catch {}
  }
  shStore(); shBadge(); shPolling = false;
}
document.addEventListener("click", (e) => { const b = e.target.closest("[data-shopen]"); if (b) shPanel(b.dataset.shopen, null, "msg"); });
// a tapped notification opens that trade's messages (?share=CODE), whether the app was closed or already open
function shOpenFromUrl(u) {
  const code = new URL(u || location.href, location.origin).searchParams.get("share"); if (!code) return;
  if (!u) history.replaceState(null, "", location.pathname + location.hash);
  if (SH.some((x) => x.code === code)) shPanel(code, null, "msg"); else toast("That shared trade was made on another phone, or its link has expired.");
}
setTimeout(() => shOpenFromUrl(), 600);
if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", (e) => { if (e.data && e.data.type === "pp-open") shOpenFromUrl(e.data.url); });
// the tab title counts unread messages
setInterval(() => { const n = shUnseen().reduce((a, x) => a + Math.max(shNewMsgs(x).length, 1), 0), base = document.title.replace(/^\(\d+\) /, ""); document.title = n ? `(${n}) ${base}` : base; shAppBadge(n); shLabelSync(); }, 3000);
setTimeout(shPoll, 3000); setInterval(shPoll, 60000); document.addEventListener("visibilitychange", () => { if (!document.hidden) shPoll(); });

/* Share collection: a link (and QR code) to a page where a customer flips through your cards (/c/CODE), picks the
   ones they want and sends you a trade request. You choose what's shared: everything, one portfolio, raw only or
   graded only. The page gets only name, set, number, condition, printing, quantity and price (your price if you set
   one, else the market price you see here); never what you paid, notes or portfolio names. Whenever your portfolio
   changes, the shared copy is updated a few seconds later, so the page follows your collection. One shared
   collection per phone; its code and key are kept here (pp_coll). */
var CL = (() => { try { const c = JSON.parse(localStorage.getItem("pp_coll") || "null"); return c && c.code && c.key && c.exp > Date.now() ? c : null; } catch { return null; } })();
var clT = null, clBusy = false;
const clStore = () => { try { if (CL) localStorage.setItem("pp_coll", JSON.stringify(CL)); else localStorage.removeItem("pp_coll"); } catch {} };
const clUrl = (code) => location.origin + "/c/" + code;
const clScopes = () => [["all", "Entire portfolio"], ["raw", "Raw cards only"], ["graded", "Graded cards only"], ["sealed", "Sealed only"], ...[...new Set(owned(P.items).map((x) => x.pf).filter(Boolean))].sort().map((p) => ["pf:" + p, "Portfolio: " + p])];
function clItems(scope) {
  return owned(P.items).filter((x) => scope === "raw" ? !isGraded(x) && !isSealed(x) : scope === "graded" ? isGraded(x) : scope === "sealed" ? isSealed(x) : scope && scope.startsWith("pf:") ? (x.pf || "") === scope.slice(3) : true);
}
function clPayload(scope) {
  return clItems(scope).map((x) => ({ id: x.id, name: x.name, set: x.set || "", num: x.num || "", cond: isSealed(x) ? "Sealed" : condLabel(x), var: x.var && x.var !== "Normal" ? x.var : "", qty: x.qty,
    px: x.mkt == null && !(x.ovr > 0) ? 0 : Math.round(unit(x) * 100) / 100, ...(x.tcgId ? { tcg: String(x.tcgId) } : {}), k: isSealed(x) ? "s" : isGraded(x) ? "g" : "r", img: x.img || "", l: langOf(x) === "en" ? "" : langOf(x), pf: x.pf || "" }));
}
const clHash = (a) => { let h = 0; const s = JSON.stringify(a); for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return String(h); };
async function clApi(method, body, path = "") {
  const r = await fetch("/api/coll/" + CL.code + path, { method, headers: { "Content-Type": "application/json", "x-share-key": CL.key }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 404 || r.status === 410) { CL = null; clStore(); }
  if (!r.ok) throw new Error(j.error || "Couldn't reach Price Plot. Try again.");
  return j;
}
// your portfolio changed: send the shared copy again a few seconds later (only if what's shared actually changed)
function clSoon() { clearTimeout(clT); clT = setTimeout(clSync, 1500); } // soon after a change, so open shared pages follow it
async function clSync() {
  if (!CL) return;
  if (clBusy) return clSoon(); // still sending the last change: send this one right after, instead of dropping it
  const cards = clPayload((CL.last && CL.last.opts && CL.last.opts.scope) || "all"), h = clHash(cards);
  if (h === CL.hash || !cards.length) return;
  clBusy = true;
  try { CL.last = await clApi("PUT", { cards }); CL.exp = CL.last.exp; CL.hash = h; clStore(); } catch { clT = setTimeout(clSync, 60000); } // couldn't reach Price Plot: try again in a minute
  clBusy = false;
}
const clNew = () => (CL && CL.last ? (CL.last.reqs || []).filter((r) => !r.done && r.at > (CL.seen || 0)) : []);
function clBtnSync() { const b = document.querySelector('#pf [data-pa="coll"]'); if (b) b.innerHTML = clBtnHTML(); }
const clBtnHTML = () => { const n = clNew().length; return `Share collection${n ? ` <span class="sh-dot">${n}</span>` : ""}`; };
async function clPoll() {
  if (!CL || document.hidden || $("ppcoll")) return;
  try { const before = clNew().length; CL.last = await clApi("GET"); CL.exp = CL.last.exp; clStore(); const n = clNew().length;
    if (n > before) { shDing(); toast(n === 1 ? "New request on your shared collection" : n + " new requests on your shared collection", { label: "View", run: () => clPanel("req") }); } } catch {}
  clBtnSync();
}
setTimeout(() => { clSync(); clPoll(); }, 5000); setInterval(clPoll, 120000); document.addEventListener("visibilitychange", () => { if (!document.hidden) { clPoll(); clSoon(); } });
// a tapped notification opens the requests (?coll=CODE)
function clOpenFromUrl(u) {
  const code = new URL(u || location.href, location.origin).searchParams.get("coll"); if (!code) return;
  if (!u) history.replaceState(null, "", location.pathname + location.hash);
  if (CL && CL.code === code) clPanel("req"); else toast("That shared collection was made on another phone, or its link has expired.");
}
setTimeout(() => clOpenFromUrl(), 700);
if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", (e) => { if (e.data && e.data.type === "pp-open") clOpenFromUrl(e.data.url); });
// a request's cards go onto your side of the trade analyzer (only cards still in your portfolio, up to how many you have)
async function clLoad(r) {
  if (TRD.give.length || TRD.get.length) {
    const v = await modal({ title: "You already have a trade going", text: "Add these cards to it, or start a new trade with just these?", buttons: [{ label: "Start a new trade", value: "new", kind: "primary" }, { label: "Add to current trade", value: "add" }, { label: "Cancel", value: null, kind: "plain" }] });
    if (!v) return false;
    if (v === "new") TRD = { give: [], get: [], pct: TRD.pct, cashPct: TRD.cashPct, cashIn: 0, cashOut: 0 };
  }
  let added = 0, gone = 0;
  for (const c of r.cards) { const x = P.items.find((y) => y.id === c.id && y.qty > 0); if (!x) { gone++; continue; }
    const have = TRD.give.find((t) => t.pid === x.id), q = Math.min(x.qty, c.q);
    if (have) have.qty = Math.min(x.qty, have.qty + q); else TRD.give.push(trCard({ ...x, pid: x.id, qty: q, max: x.qty, grade: isGraded(x) ? x.grade : "" }, "give"));
    added++; }
  // their side of a trade offer: their cards (priced fresh from TCGplayer; a value they typed stays when there's no TCGplayer match), the % they asked for and their cash
  const FULL = { NM: "Near Mint", LP: "Lightly Played", MP: "Moderately Played", HP: "Heavily Played", DMG: "Damaged" }, th = r.theirs || [];
  for (const c of th) { const t = trCard({ name: c.name, set: c.set, num: c.num, var: c.var, cond: FULL[c.cond] || "Near Mint", img: c.img, tcgId: c.tcg || null, qty: c.q, px: c.tcg ? null : c.px > 0 ? c.px : null }, "get"); TRD.get.push(t); if (t.px == null) trPrice(t); }
  if (r.kind === "trade" && r.pct && th.length) TRD.pct = r.pct;
  // their cash (or a buy offer) goes in the cash box, locked so it doesn't refill itself to even the deal
  const cashAdd = (r.cash || 0) + (r.kind === "buy" && r.offer != null ? r.offer : 0);
  if (cashAdd > 0) { if (trCashAuto()) { TRD.cashIn = 0; TRD.cashOut = 0; } TRD.cashIn = Math.round(((+TRD.cashIn || 0) + cashAdd) * 100) / 100; TRD.cashAuto = false; }
  trSave(); tradeOpen = true; editing = null; detail = null;
  const b = $("tb") && $("tb").querySelector('[data-t="pf"]'); if (b && tab !== "pf") b.click();
  render(); scrollTo(0, 0);
  toast(`Added ${added} card${added === 1 ? "" : "s"} to your side${gone ? ` · ${gone} no longer in your portfolio` : ""}${r.kind === "buy" && r.offer != null ? `. Their ${money(r.offer)} offer is in as cash` : r.kind === "trade" ? (th.length ? `, plus their ${th.length} card${th.length === 1 ? "" : "s"} at ${r.pct || TRD.pct}%${r.cash ? " and their cash" : ""}` : ". Add their cards to finish the trade.") : ""}`);
  return true;
}
const clWhen = (ms) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
function clReqHTML(r, hi) {
  const n = r.cards.reduce((a, c) => a + c.q, 0), v = r.cards.reduce((a, c) => a + c.q * c.px, 0), buy = r.kind === "buy", th = r.theirs || [];
  const row = (l, rt) => `<div style="display:flex;justify-content:space-between;gap:8px;padding:3px 0"><span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${l}</span>${rt}</div>`;
  const tm = th.reduce((a, c) => a + c.q * c.px, 0), cr = r.pct ? tm * r.pct / 100 : tm, bal = cr + (r.cash || 0) - v;
  const head = buy ? (r.offer != null ? `${esc(r.name || "Someone")} offers ${money(r.offer)} for ${n} card${n === 1 ? "" : "s"}` : `${esc(r.name || "Someone")} wants to buy ${n} card${n === 1 ? "" : "s"}`)
    : th.length || r.cash ? `${esc(r.name || "Someone")} offers a trade for ${n} card${n === 1 ? "" : "s"}` : `${esc(r.name || "Someone")} wants to trade for ${n} card${n === 1 ? "" : "s"}`;
  return `<div class="sh-co${r.at > hi && !r.done ? " new" : ""}"${r.done ? ' style="opacity:.6"' : ""}><div class="sh-coh"><b>${head}</b><span class="mu">${clWhen(r.at)}</span></div>
    ${r.contact ? `<div class="mu" style="font-size:12.5px">Reach them: <b style="color:var(--fg)">${esc(r.contact)}</b></div>` : ""}
    ${r.note ? `<div class="sh-q">“${esc(r.note)}”</div>` : ""}
    <div style="margin-top:6px;font-size:13px">${th.length ? `<div class="mu" style="font-size:11.5px;font-weight:700;text-transform:uppercase;letter-spacing:.03em">Your cards</div>` : ""}
    ${r.cards.map((c) => row(`${c.q > 1 ? c.q + " × " : ""}${esc(c.name)} <span class="mu">${esc([c.set, c.num, c.cond, c.pf].filter(Boolean).join(" · "))}</span>`,
      buy && c.off != null ? `<span style="text-align:right;white-space:nowrap"><b>${money(c.off * c.q)}</b> <span class="mu" style="font-size:11.5px">of ${c.px > 0 ? money(c.px * c.q) : "—"}</span></span>` : `<b>${c.px > 0 ? money(c.px * c.q) : "—"}</b>`)).join("")}
    <div style="display:flex;justify-content:space-between;border-top:1px solid var(--line);margin-top:4px;padding-top:4px"><span>Market value</span><b>${money(v)}</b></div>
    ${buy && r.offer != null ? `<div style="display:flex;justify-content:space-between;padding-top:2px"><span>Their offer${v > 0 ? ` <span class="mu">(${Math.round(r.offer / v * 100)}%)</span>` : ""}</span><b>${money(r.offer)}</b></div>` : ""}
    ${th.length ? `<div class="mu" style="font-size:11.5px;font-weight:700;text-transform:uppercase;letter-spacing:.03em;margin-top:10px">Their cards</div>
      ${th.map((c) => row(`${c.q > 1 ? c.q + " × " : ""}${esc(c.name)} <span class="mu">${esc([c.set, c.num, c.var, c.cond].filter(Boolean).join(" · "))}</span>`, `<b>${c.px > 0 ? money(c.px * c.q) : "—"}</b>`)).join("")}
      <div style="display:flex;justify-content:space-between;border-top:1px solid var(--line);margin-top:4px;padding-top:4px"><span>Their market value <span class="mu">(their numbers)</span></span><b>${money(tm)}</b></div>` : ""}
    ${!buy && (th.length || r.cash) ? `${r.pct && th.length ? row(`Trade % they asked for`, `<b>${r.pct}% · ${money(cr)}</b>`) : ""}${r.cash ? row("Cash they'd add", `<b>${money(r.cash)}</b>`) : ""}
      ${row(`<b>${Math.abs(bal) < 0.005 ? "Even" : bal > 0 ? "In your favor" : "Short for you"}</b>`, `<b style="color:${bal < -0.005 ? "var(--dn, #d92d20)" : "var(--up, #1a7f37)"}">${Math.abs(bal) < 0.005 ? "✓" : money(Math.abs(bal))}</b>`)}` : ""}</div>
    <button type="button" class="ppm-x primary" data-clload="${r.id}" style="width:100%;margin-top:10px">Load into trade analyzer</button>
    <div style="display:flex;gap:8px;margin-top:8px">${r.done ? "" : `<button type="button" class="ppm-x" data-cldone="${r.id}" style="flex:1">Mark done</button>`}<button type="button" class="ppm-x plain" data-cldrop="${r.id}" style="flex:1">Remove</button></div></div>`;
}
// the panel: make a link, or (once there is one) Link & settings and Requests
function clPanel(tab) {
  const old = $("ppcoll"); if (old) old.remove();
  const ov = document.createElement("div"); ov.className = "ppm-ov"; ov.id = "ppcoll";
  let busy = false, draft = { scope: "all", total: true, pfs: true, days: 30, name: shName };
  tab = tab || "link";
  const close = () => { removeEventListener("keydown", key); ov.remove(); clBtnSync(); }, key = (e) => { if (e.key === "Escape") close(); };
  const opt = (sel, k, v, label) => `<button type="button" class="sh-chip" data-cld="${k}" data-v="${v}" aria-pressed="${sel === v}">${label}</button>`;
  const scopeSel = (cur) => `<label class="sh-opt"><span>What to share</span><select data-clscope="1" style="font:inherit;font-size:15px;max-width:60%;border:1px solid var(--line);border-radius:8px;padding:5px 8px;background:var(--bg);color:var(--fg)">${clScopes().map(([k, l]) => `<option value="${esc(k)}" ${k === cur ? "selected" : ""}>${esc(l)} (${clItems(k).reduce((a, x) => a + (+x.qty || 0), 0).toLocaleString()} ${k === "raw" || k === "graded" ? "cards" : "items"})</option>`).join("")}</select></label>`;
  const sw = (attr, on, label, sub) => `<label class="sh-opt"><span>${label}${sub ? `<small class="mu" style="display:block;font-size:11.5px;font-weight:400">${sub}</small>` : ""}</span><span class="sh-sw"><input type="checkbox" ${attr} ${on ? "checked" : ""}><span></span></span></label>`;
  const paint = () => {
    if (!CL) {
      ov.innerHTML = `<div class="ppm sh" role="dialog" aria-modal="true" aria-label="Share your collection">
        <div class="sh-hd"><h3>Share your collection</h3><button type="button" class="pill" data-clx="1">Cancel</button></div>
        <p class="mu" style="font-size:13px;margin:8px 0 4px">Customers get a link (or scan a QR code) to flip through your cards, pick the ones they want and send you a trade request. They see names, conditions and prices only, never what you paid or your notes. The page updates as your portfolio changes.</p>
        <div class="sh-set">${scopeSel(draft.scope)}${sw('data-cltotal="1"', draft.total, "Show total value")}${sw('data-clpfs="1"', draft.pfs, "Show portfolio names", "Customers can switch between your portfolios and see which one each card is in")}
          <label class="sh-opt"><span>Show as</span><input data-clname="1" value="${esc(draft.name)}" placeholder="Your name or shop" maxlength="40" autocomplete="off"></label>
          <div class="sh-opt sh-optw"><span>Link works for</span><span class="sh-chips">${opt(draft.days, "days", 7, "7 days")}${opt(draft.days, "days", 30, "30 days")}${opt(draft.days, "days", 90, "90 days")}</span></div></div>
        <button type="button" class="ppm-x primary" data-clmake="1" style="width:100%;margin-top:14px" ${busy ? "disabled" : ""}>${busy ? "Making link…" : "Make link"}</button></div>`;
      return;
    }
    const hi = CL.seen || 0; // requests newer than this get the highlight
    if (tab === "req") { CL.seen = Math.max(CL.seen || 0, ...((CL.last && CL.last.reqs) || []).map((r) => r.at)); clStore(); }
    const L = CL.last || {}, o = L.opts || {}, url = clUrl(CL.code), paused = !!o.paused, ct = o.contact || shContact, reqs = (L.reqs || []).slice().reverse(), nNew = clNew().length;
    const evName = (e) => ({ made: "Link made", open: "Someone opened the link", request: "Trade request", paused: "You paused the link", resumed: "You turned the link back on" }[e.t] || e.t);
    const cf = (k, label, ph, type) => `<label class="sh-opt"><span>${label}</span><input data-clct="${k}" type="${type || "text"}" value="${esc(ct[k] || "")}" placeholder="${ph}" maxlength="${k === "other" ? 120 : 60}" autocomplete="off"></label>`;
    const pushLine = !shPushOK() ? "" : shPush && L.push ? `<div class="sh-ns">You get a notification on this phone for each request.</div>`
      : shIOS && !shStandalone ? `<div class="sh-ns">To get notifications on iPhone, add Price Plot to your Home Screen (Share, then Add to Home Screen) and open it from there.</div>`
      : `<div class="sh-ns"><button type="button" class="pill" data-clpush="1">Get notified of requests on this phone</button></div>`;
    const reqTab = `${paused ? `<div class="sh-pz">This link is paused, so customers can't see your cards or send requests. <button type="button" class="lnk" data-clpause="0">Turn it back on</button></div>` : ""}${pushLine}
      ${reqs.length ? reqs.map((r) => clReqHTML(r, hi)).join("") : `<p class="mu" style="margin:12px 0 4px;font-size:13.5px">No requests yet. When a customer picks cards and sends them, they show up here.</p>`}`;
    const linkTab = `<div class="mu" style="font-size:12.5px">${(L.n || 0).toLocaleString()} ${o.scope === "raw" || o.scope === "graded" ? "cards" : "items"} shared · updated ${L.upAt ? clWhen(L.upAt) : "—"} · link works until ${clWhen(CL.exp)}</div>
      ${paused ? `<div class="sh-pz">Paused. The link shows “paused” instead of your cards. <button type="button" class="lnk" data-clpause="0">Turn it back on</button></div>` : ""}
      <div class="sh-link"><span>${esc(url.replace(/^https?:\/\//, "").replace(/\/c\/.*/, "/c/"))}<b>${CL.code}</b></span><button type="button" class="pill" data-clcp="1">Copy</button></div>
      <div class="sh-acts">${navigator.share ? `<button type="button" class="pill" data-clsend="1">Send…</button>` : ""}<a class="pill" href="${url}?me=1" target="_blank" rel="noopener">Preview their page</a></div>
      <div class="sh-qr" aria-label="QR code for the link">${typeof qrSVG === "function" ? qrSVG(url, 200) : ""}</div>
      <p class="mu" style="font-size:12.5px;text-align:center;margin:0 0 6px">Have them scan this with their phone camera</p>
      <div class="sh-set">${scopeSel(o.scope || "all")}${sw('data-cltotal="1"', o.total !== false, "Show total value")}${sw('data-clpfs="1"', o.pfs !== false, "Show portfolio names", "Customers can switch between your portfolios and see which one each card is in")}
        <label class="sh-opt"><span>Show as</span><input data-clname="1" value="${esc(o.name || "")}" placeholder="Your name or shop" maxlength="40" autocomplete="off"></label>
        <div class="sh-opt sh-optw"><span>Link works for</span><span class="sh-chips">${opt(o.days, "days", 7, "7 days")}${opt(o.days, "days", 30, "30 days")}${opt(o.days, "days", 90, "90 days")}</span></div></div>
      <h4 class="sh-h4">Your contact info</h4>
      <p class="mu" style="font-size:12px;margin:0 0 2px">Shows on the page so customers can reach you, and stays after the link expires or you stop it. Shared with your trade links.</p>
      <div class="sh-set">${cf("ig", "Instagram", "@yourshop")}${cf("phone", "Phone", "Call or text", "tel")}${cf("email", "Email", "you@email.com", "email")}${cf("other", "Other", "Facebook, website, show table…")}</div>
      <h4 class="sh-h4">Activity</h4>${(L.events || []).slice().reverse().slice(0, 30).map((e) => `<div class="sh-ev"><i></i><div><b>${evName(e)}</b><div class="mu">${clWhen(e.at)}</div></div></div>`).join("") || `<div class="mu" style="font-size:13px">Nothing yet.</div>`}
      <button type="button" class="ppm-x danger" data-clstop="1" style="width:100%;margin-top:14px">Stop sharing</button>
      <button type="button" class="ppm-x" data-clpause="${paused ? 0 : 1}" style="width:100%;margin-top:8px">${paused ? "Resume sharing" : "Pause sharing"}</button>
      <p class="mu" style="font-size:11.5px;margin:6px 0 0;text-align:center">${paused ? "Turns the same link back on, with its requests." : "Pause hides your cards but keeps the link and its requests, so you can turn it back on."}</p>`;
    const pm = ov.querySelector(".ppm"), top = pm ? pm.scrollTop : 0;
    ov.innerHTML = `<div class="ppm sh" role="dialog" aria-modal="true" aria-label="Shared collection">
      <div class="sh-hd"><div style="min-width:0"><h3>Shared collection${paused ? ` <span class="sh-tag">Paused</span>` : ""}</h3><div class="mu" style="font-size:12.5px">${esc((clScopes().find((s) => s[0] === (o.scope || "all")) || ["", "All cards"])[1])}</div></div><button type="button" class="pill" data-clx="1">Done</button></div>
      <div class="sh-tabs" role="tablist"><button type="button" role="tab" data-cltab="link" aria-selected="${tab === "link"}">Link & settings</button><button type="button" role="tab" data-cltab="req" aria-selected="${tab === "req"}">Requests${nNew ? ` <span class="sh-dot">${nNew}</span>` : ""}</button></div>
      ${tab === "req" ? reqTab : linkTab}</div>`;
    const npm = ov.querySelector(".ppm"); if (npm) npm.scrollTop = top;
  };
  const save = async (body) => { if (busy || !CL) return; busy = true; try { CL.last = await clApi("PUT", body); CL.exp = CL.last.exp; clStore(); } catch (e) { toast(e.message); if (!CL) { busy = false; return close(); } } busy = false; paint(); };
  const make = async () => {
    const cards = clPayload(draft.scope); if (!cards.length) return toast("There are no cards to share in that choice.");
    if (cards.length > 4000) toast("Only the first 4,000 cards are shared.");
    busy = true; paint();
    try {
      shName = draft.name; try { localStorage.setItem("pp_share_name", shName); } catch {}
      const r = await fetch("/api/coll", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cards, opts: { name: draft.name, days: draft.days, total: draft.total, pfs: draft.pfs, scope: draft.scope, contact: shContact }, ...(shPush ? { ownerSub: shPush } : {}) }) });
      const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || "Couldn't make the link. Try again.");
      CL = { code: j.code, key: j.key, exp: j.exp, last: j, hash: clHash(cards), seen: Date.now() }; clStore(); tab = "link";
    } catch (e) { toast(e.message); }
    busy = false; paint(); clBtnSync();
  };
  ov.addEventListener("click", async (e) => {
    const t = e.target; if (t === ov) return close();
    const d = t.closest("[data-clx],[data-cltab],[data-cld],[data-clmake],[data-clcp],[data-clsend],[data-clstop],[data-clpause],[data-clload],[data-cldone],[data-cldrop],[data-clpush]"); if (!d) return;
    const ds = d.dataset;
    if (ds.clx) close();
    else if (ds.cltab) { tab = ds.cltab; paint(); }
    else if (ds.cld) { const v = +ds.v; if (!CL) { draft.days = v; paint(); } else save({ opts: { ...CL.last.opts, days: v } }); }
    else if (ds.clmake) make();
    else if (ds.clcp) copyLink(d, clUrl(CL.code));
    else if (ds.clsend) { try { await navigator.share({ title: (CL.last.opts.name || "My") + " collection", url: clUrl(CL.code) }); } catch {} }
    else if (ds.clpause) save({ opts: { ...CL.last.opts, paused: ds.clpause === "1" } });
    else if (ds.clstop) { const ok = await modal({ title: "Stop sharing your collection?", text: "The link stops working and its requests are deleted. Your contact info stays on the link so people can still reach you. To share again you'll make a new link.", buttons: [{ label: "Stop sharing", value: true, kind: "danger" }, { label: "Keep sharing", value: false, kind: "plain" }] });
      if (ok) { try { await clApi("DELETE"); } catch {} CL = null; clStore(); toast("Stopped sharing your collection"); close(); } }
    else if (ds.clload) { const r = (CL.last.reqs || []).find((y) => y.id === ds.clload); if (r && (await clLoad(r))) close(); }
    else if (ds.cldone) save({ done: [ds.cldone] });
    else if (ds.cldrop) save({ drop: [ds.cldrop] });
    else if (ds.clpush) { try { await shPushOn(CL.last.vapid); await save({ ownerSub: shPush }); toast("You'll get a notification for each request"); } catch (er) { toast(er.message || "Couldn't turn on notifications"); } }
  });
  ov.addEventListener("change", (e) => {
    const t = e.target;
    if (t.dataset.clscope) { if (!CL) { draft.scope = t.value; paint(); } else { const cards = clPayload(t.value); if (!cards.length) { toast("There are no cards in that choice."); return paint(); } CL.hash = clHash(cards); save({ cards, opts: { ...CL.last.opts, scope: t.value } }); } }
    else if (t.dataset.clpfs) { if (!CL) draft.pfs = t.checked; else save({ opts: { ...CL.last.opts, pfs: t.checked } }); }
    else if (t.dataset.cltotal) { if (!CL) draft.total = t.checked; else save({ opts: { ...CL.last.opts, total: t.checked } }); }
    else if (t.dataset.clname) { if (!CL) draft.name = t.value.trim(); else { shName = t.value.trim(); try { localStorage.setItem("pp_share_name", shName); } catch {} save({ opts: { ...CL.last.opts, name: shName } }); } }
    else if (t.dataset.clct && CL) { const c = { ...shContact }; ov.querySelectorAll("[data-clct]").forEach((i) => (c[i.dataset.clct] = i.value.trim())); shContact = c; try { localStorage.setItem(shContactKey, JSON.stringify(c)); } catch {} save({ opts: { ...CL.last.opts, contact: c } }); }
  });
  ov.addEventListener("input", (e) => { if (e.target.dataset.clname && !CL) draft.name = e.target.value.trim(); });
  addEventListener("keydown", key); document.body.appendChild(ov); paint();
  if (CL) clApi("GET").then((j) => { CL.last = j; CL.exp = j.exp; clStore(); if (document.body.contains(ov) && !ov.querySelector("input:focus,select:focus")) paint(); }).catch((e) => { if (!CL) { toast(e.message); paint(); } });
}

/* Complete trade: your cards leave the portfolio, theirs come in. What you gave (your cards at market, plus cash you
   added, less cash they added) becomes the cost of their cards, shared out by what each card was counted at (its market
   value × its own %), so a card bought at $16 is logged at $16. With no % on any card it's shared by market value. */
// what each card of `get` cost, each: `gave` shared out by price × %. byMk: by market value only
function trCosts(get, gave, each, pctOf, byMk) {
  const mk = get.map((c) => (each(c) || 0) * trQ(c)), cr = get.map((c, i) => mk[i] * (pctOf(c) || 0) / 100), sum = (a) => a.reduce((t, v) => t + v, 0);
  const w = !byMk && sum(cr) > 0 ? cr : sum(mk) > 0 ? mk : get.map(() => 1), W = sum(w);
  return get.map((c, i) => Math.round((gave * w[i] / W / trQ(c)) * 100) / 100);
}
async function trComplete() {
  const m = trMath(); if (!TRD.give.length && !TRD.get.length) return;
  const old = TRD.editOf ? TH.find((r) => r.id === TRD.editOf && r.st === "edit") : null;
  const gave = Math.max(0, m.give + (+TRD.cashOut || 0) - (+TRD.cashIn || 0));
  const costs = trCosts(TRD.get, gave, trEach, trPctOf), costEach = (c) => costs[TRD.get.indexOf(c)];
  let pfs = [...new Set(P.items.filter((x) => x.qty > 0 && x.pf).map((x) => x.pf))].sort();
  if (old && old.pf) pfs = [old.pf, ...pfs.filter((p) => p !== old.pf)];
  const li = (a) => a.length ? `<ul class="mg-l">${a.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : `<div class="mu" style="font-size:13px">None</div>`;
  const out = TRD.give.filter((c) => c.pid).map((c) => `${c.name} ×${trQ(c)}`), notOwned = TRD.give.filter((c) => !c.pid).length;
  const inn = TRD.get.map((c) => `${c.name} · ${condLabel(c)} ×${trQ(c)} · cost ${money(costEach(c))} each`);
  const pf = await modal({ title: old ? "Save changes to this trade?" : "Complete this trade?",
    text: `<b>Leaving your portfolio</b>${li(out)}${notOwned ? `<div class="mu" style="font-size:12.5px">${notOwned} card${notOwned === 1 ? " isn't" : "s aren't"} in your portfolio, so nothing to remove.</div>` : ""}<b>Coming in</b>${li(inn)}<div class="mu" style="font-size:12.5px">Their cards' cost is what you traded for them (${money(gave)}), shared by what each card was counted at. ${old ? "The trade keeps its date and place in your history." : "It's saved in your trade history, where you can edit or revert it."} Add them to:</div>`,
    buttons: [...(pfs.length ? pfs : ["Trades"]).map((p, i) => ({ label: p, value: p, kind: i === 0 ? "primary" : "" })), ...(pfs.length && !pfs.includes("Trades") ? [{ label: "New: Trades", value: "Trades" }] : []), { label: "Cancel", value: null, kind: "plain" }] });
  if (pf == null) return;
  thBackup(old ? "trade edit" : "trade");
  const rec = { pf, pct: TRD.pct, cashPct: TRD.cashPct, cashIn: +TRD.cashIn || 0, cashOut: +TRD.cashOut || 0,
    give: TRD.give.map((c) => ({ ...thClean(c), each: trEach(c) })),
    get: TRD.get.map((c) => { const each = trEach(c), g = trGraded(c);
      return { ...thClean(c), each, item: { pf, cat: "Pokemon", set: c.set, name: c.name, num: c.num, rarity: "", var: c.var, grade: g ? c.grade : "Ungraded", cond: c.cond, cost: costEach(c),
        ...(cfOn(c) ? { cp: c.cp, mktHi: c.pxHi > 0 ? c.pxHi : undefined, pHiT: c.pxHi > 0 ? Date.now() : undefined } : {}),
        mkt: cfOn(c) && !(c.own > 0) ? c.px ?? null : each ?? null, ...(g ? {} : c.px > 0 ? { mktV: 2, pT: Date.now() } : {}), ovr: 0, watch: false, added: today(), notes: "From a trade", img: c.img || undefined, tcgId: c.tcgId || undefined } }; }) };
  rec.val = { give: m.give, getMk: m.getMk, credit: m.credit, pos: m.pos };
  thApply(rec);
  if (old) { Object.assign(rec, { id: old.id, at: old.at, note: old.note || "", st: "done", log: [...(old.log || []), { at: Date.now(), what: thDiff(old, rec) }] }); TH = TH.map((r) => (r.id === old.id ? rec : r)); }
  else { Object.assign(rec, { id: uid(), at: Date.now(), note: "", st: "done", log: [{ at: Date.now(), what: "Trade logged from the analyzer" }] }); TH.unshift(rec); }
  thSave();
  if (TRD.savedId) { SV = SV.filter((r) => r.id !== TRD.savedId); svStore(); }
  TRD = { give: [], get: [], pct: TRD.pct, cashPct: TRD.cashPct, cashIn: 0, cashOut: 0 }; trSave(); tradeOpen = false; trView = "an";
  store(); snap(); render(); fillPrices(); scrollTo(0, 0);
  toast(old ? "Trade updated" : "Trade completed", { label: "Undo", run: undoImport });
}

/* ---------- saved trades ----------
   A trade still being worked out can be saved under a name and opened again later from the Saved view.
   Saved trades only hold the analyzer's contents (cards, prices you typed, trade %, cash): your portfolio isn't touched
   until you Complete the trade, which also takes it off the Saved list. Kept on this device. */
const SV_KEY = "pp_trade_saved";
let SV = (() => { try { const a = JSON.parse(localStorage.getItem(SV_KEY) || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } })();
function svStore() { try { localStorage.setItem(SV_KEY, JSON.stringify(SV)); } catch { toast("Couldn't save: this device's storage is full."); } }
// what's kept of the analyzer: each card without its looked-up prices (those are fetched fresh when it's opened)
const svCard = (c) => { const o = thClean(c); delete o.px; delete o.pxK; delete o.pxHi; delete o.pxHiK; delete o.est; delete o.live; return o; };
const svSnap = () => ({ give: TRD.give.map(svCard), get: TRD.get.map(svCard), pct: TRD.pct, cashPct: TRD.cashPct, cashIn: +TRD.cashIn || 0, cashOut: +TRD.cashOut || 0, cashAuto: trCashAuto() });
const svKey = (t) => JSON.stringify([t.give.map((c) => [c.name, c.set, c.num, c.cond, c.cp || 0, c.var, c.grade || "", trQ(c), c.own || 0, c.pct ?? null, c.pid || ""]), t.get.map((c) => [c.name, c.set, c.num, c.cond, c.cp || 0, c.var, c.grade || "", trQ(c), c.own || 0, c.pct ?? null]), +t.pct, +t.cashPct, +t.cashIn || 0, +t.cashOut || 0]);
const svBanner = () => `Saved trade: <b>${esc(TRD.savedName || "Untitled")}</b> <span class="mu">· ${svDirty() ? "changes not saved yet" : "up to date"}</span>`;
function svDirty() { const r = SV.find((x) => x.id === TRD.savedId); return !r || svKey(r.trd) !== svKey(svSnap()); }
// a small box asking for the trade's name
function svAskName(title, def, extra) {
  return new Promise((done) => {
    const ov = document.createElement("div"); ov.className = "ppm-ov";
    ov.innerHTML = `<form class="ppm sv-f" role="dialog" aria-modal="true" aria-labelledby="sv-t"><h3 id="sv-t">${esc(title)}</h3>
      <input class="sv-in" name="n" maxlength="60" value="${esc(def)}" placeholder="e.g. Mike at the card show" aria-label="Trade name" autocomplete="off">
      <div class="ppm-b"><button type="submit" class="ppm-x primary">Save</button>${extra ? `<button type="button" class="ppm-x" data-sv="new">${esc(extra)}</button>` : ""}<button type="button" class="ppm-x plain" data-sv="x">Cancel</button></div></form>`;
    const f = ov.querySelector("form"), inp = ov.querySelector("input"), close = (v) => { removeEventListener("keydown", key); ov.remove(); done(v); };
    const key = (e) => { if (e.key === "Escape") close(null); };
    const val = () => inp.value.trim() || def;
    f.addEventListener("submit", (e) => { e.preventDefault(); close({ name: val() }); });
    ov.addEventListener("click", (e) => { const b = e.target.closest("[data-sv]"); if (b) close(b.dataset.sv === "new" ? { name: val(), asNew: true } : null); else if (e.target === ov) close(null); });
    addEventListener("keydown", key); document.body.appendChild(ov); inp.focus(); inp.select();
  });
}
// a new saved trade's suggested name, like a shared trade's label: its most valuable card and how many more cards are in it
function svAutoName() {
  const cs = TRD.give.concat(TRD.get), val = (c) => (trEach(c) ?? 0) * trQ(c);
  if (!cs.length) return `Trade ${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
  const top = cs.reduce((a, c) => (val(c) > val(a) ? c : a), cs[0]), rest = cs.reduce((a, c) => a + trQ(c), 0) - 1;
  return `${top.name || "Trade"}${rest > 0 ? ` + ${rest} more` : ""}`.slice(0, 60);
}
// asNew: keep the saved trade as it was and save what's in the analyzer as a separate trade
async function svSave(asNew) {
  if (TRD.editOf || (!TRD.give.length && !TRD.get.length)) return false;
  const have = TRD.savedId && SV.find((r) => r.id === TRD.savedId);
  const def = have ? (asNew ? `${have.name} (copy)`.slice(0, 60) : have.name) : svAutoName();
  const a = have && asNew ? await svAskName("Save as a new trade", def).then((x) => x && { ...x, asNew: true })
    : await svAskName(have ? "Update saved trade" : "Save trade for later", def); if (!a) return false;
  const now = Date.now(), trd = svSnap();
  if (have && !a.asNew) { have.name = a.name; have.upd = now; have.trd = trd; SV = [have, ...SV.filter((r) => r !== have)]; }
  else { const r = { id: uid(), name: a.name, at: now, upd: now, trd }; SV.unshift(r); TRD.savedId = r.id; }
  TRD.savedName = a.name; svStore(); trSave(); render();
  toast(have && a.asNew ? `Saved “${a.name}” as a new trade. “${have.name}” is unchanged in Saved.` : `Saved “${a.name}”. Open it again from Saved.`); return true;
}
// New trade: save the one in the analyzer (named, to Saved) or clear it, then start with an empty analyzer
async function trNew() {
  if (TRD.editOf) return;
  const saved = TRD.savedId && SV.some((r) => r.id === TRD.savedId) && !svDirty();
  const v = await modal({ title: "Start a new trade?", text: saved ? `“${esc(TRD.savedName || "This trade")}” is already saved, so it stays in Saved either way.` : "Save this trade to open it again later from Saved, or clear the list to start over. Your portfolio isn't changed.",
    buttons: [{ label: "Save trade", value: "save", kind: "primary" }, { label: "Clear list", value: "clear", kind: "danger" }, { label: "Cancel", value: null, kind: "plain" }] });
  if (!v) return;
  if (v === "save" && !saved && !(await svSave())) return;
  const name = TRD.savedName;
  TRD = { give: [], get: [], pct: TRD.pct, cashPct: TRD.cashPct, cashIn: 0, cashOut: 0 }; trFind = ""; trSave(); render(); scrollTo(0, 0);
  toast(v === "save" ? `“${name}” is in Saved. New trade started.` : "List cleared. New trade started.");
}
async function svOpen(id) {
  const r = SV.find((x) => x.id === id); if (!r) return;
  if (TRD.editOf) { toast("Save or cancel the trade you're editing first"); trView = "an"; return render(); }
  const busy = (TRD.give.length || TRD.get.length) && TRD.savedId !== id && !(TRD.savedId && !svDirty());
  if (busy) {
    const v = await modal({ title: "Replace the trade in the analyzer?", text: "The analyzer has a trade that isn't saved. Save it first to keep it.", buttons: [{ label: "Save it first", value: "save", kind: "primary" }, { label: "Replace it", value: "go", kind: "danger" }, { label: "Cancel", value: null, kind: "plain" }] });
    if (!v) return; if (v === "save") { await svSave(); if (TRD.savedId && svDirty()) return; }
  }
  const back = (c) => { const o = { ...c, id: uid() }, x = o.pid && P.items.find((y) => y.id === o.pid); if (o.pid && !x) delete o.pid; else if (x) o.max = x.qty; return o; };
  TRD = { give: r.trd.give.map(back), get: r.trd.get.map(back), pct: r.trd.pct, cashPct: r.trd.cashPct, cashIn: r.trd.cashIn || 0, cashOut: r.trd.cashOut || 0, cashAuto: r.trd.cashAuto ?? true, savedId: r.id, savedName: r.name };
  trSave(); trView = "an"; render(); scrollTo(0, 0); toast(`Opened “${r.name}”`);
}
async function svRename(id) {
  const r = SV.find((x) => x.id === id); if (!r) return;
  const a = await svAskName("Rename trade", r.name); if (!a) return;
  r.name = a.name; if (TRD.savedId === id) { TRD.savedName = a.name; trSave(); } svStore(); render();
}
async function svDelete(id) {
  const r = SV.find((x) => x.id === id); if (!r) return;
  const ok = await modal({ title: "Delete this saved trade?", text: `“${esc(r.name)}” is removed from Saved. Your portfolio isn't changed.`, buttons: [{ label: "Delete", value: true, kind: "danger" }, { label: "Keep", value: false, kind: "primary" }] });
  if (!ok) return; SV = SV.filter((x) => x.id !== id); if (TRD.savedId === id) { delete TRD.savedId; delete TRD.savedName; trSave(); } svStore(); render();
}
function renderSaved(box) {
  const val = (a) => a.reduce((s, c) => s + (c.own > 0 ? c.own : 0) * trQ(c), 0);
  box.innerHTML = `<div class="tr th">${trTopHTML()}
    ${SV.length ? `<div class="th-list">${SV.map((r) => { const t = r.trd, n1 = t.give.reduce((a, c) => a + trQ(c), 0), n2 = t.get.reduce((a, c) => a + trQ(c), 0);
      return `<div class="th-c sv-c${TRD.savedId === r.id ? " sv-cur" : ""}">
      <button type="button" class="sv-open" data-svopen="${r.id}" aria-label="Open ${esc(r.name)}">
        <span class="th-ch"><span><b>${esc(r.name)}</b><span class="mu">Saved ${thDate(r.upd || r.at, true)}</span></span>${TRD.savedId === r.id ? `<span class="th-st ed">In analyzer</span>` : ""}</span>
        <span class="th-sides"><span class="th-sd"><span class="th-k">YOU GIVE · ${n1}</span><span class="th-pics">${thThumbs(t.give) || `<span class="mu">${t.cashOut > 0 ? "Cash only" : "Nothing yet"}</span>`}</span></span>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 7h12l-3-3M17 17H5l3 3"></path></svg>
          <span class="th-sd r"><span class="th-k">YOU GET · ${n2}</span><span class="th-pics">${thThumbs(t.get) || `<span class="mu">${t.cashIn > 0 ? "Cash only" : "Nothing yet"}</span>`}</span></span></span>
        <span class="th-ft"><span class="mu">Their cards at ${t.pct}%${t.cashIn > 0 ? ` · +${money(t.cashIn)} cash in` : ""}${t.cashOut > 0 ? ` · ${money(t.cashOut)} cash out` : ""}</span></span></button>
      <span class="sv-b"><button class="pill sm2" type="button" data-svopen="${r.id}">Open</button><button class="pill sm2" type="button" data-svren="${r.id}">Rename</button><button class="pill sm2 dl" type="button" data-svdel="${r.id}">Delete</button></span></div>`; }).join("")}</div>
    <div class="sm">Saved trades stay on this device. Opening one loads it into the analyzer with today's prices; completing it moves it to History.</div>`
    : `<p class="sm">No saved trades. In the analyzer, tap Save for later to keep a trade you're still working out, give it a name, and open it here anytime.</p>`}</div>`;
}

/* ---------- trade history ----------
   Every completed trade is kept on this device: what you gave and got, the prices and trade % used, and the cash.
   Revert puts your cards back and takes theirs out (the trade stays in history, marked Reverted, and can be restored).
   Edit reverts it, loads it back into the analyzer, and Save changes re-applies it in place, with a change log.
   If one of their cards has since left your portfolio (sold or traded on), that's flagged and skipped, never doubled. */
const TH_KEY = "pp_trade_hist", TH_MAX = 300;
let TH = (() => { try { const h = JSON.parse(localStorage.getItem(TH_KEY) || "[]"); return Array.isArray(h) ? h : []; } catch { return []; } })();
let trView = "an", trDet = null, thFilt = "all", thY = 0;
function thSave() { if (TH.length > TH_MAX) TH = TH.slice(0, TH_MAX); try { localStorage.setItem(TH_KEY, JSON.stringify(TH)); } catch { toast("Couldn't save trade history: this device's storage is full."); } }
function thBackup(source) { try { localStorage.setItem(UNDO_KEY, JSON.stringify({ at: Date.now(), source, P, TH, TRD })); } catch {} }
// a trade card as saved in history (working fields dropped)
function thClean(c) { const o = { ...c }; delete o.pxNote; delete o.liveT; delete o.each; delete o.took; delete o.snap; delete o.item; delete o.newId; return o; }
// make the portfolio changes a trade describes: your cards out (remembering how many and the card as it was), theirs in
function thApply(rec) {
  let short = 0;
  for (const c of rec.give) { c.took = 0; delete c.snap; const x = c.pid && P.items.find((y) => y.id === c.pid);
    if (x) { c.snap = { ...x }; c.took = Math.min(x.qty, trQ(c)); x.qty -= c.took; if (c.took < trQ(c)) short += trQ(c) - c.took; } }
  P.items = P.items.filter((x) => x.qty > 0 || x.watch);
  for (const c of rec.get) { c.newId = c.newId || uid(); const y = P.items.find((x) => x.id === c.newId);
    if (y) y.qty += trQ(c); else P.items.push({ ...c.item, id: c.newId, qty: trQ(c) }); }
  return short;
}
// works out their cards' cost again for saved trades whose total was shared by market value; returns how many changed
function thFixCosts() {
  let n = 0;
  for (const r of TH) {
    const get = r.get || [], give = r.give || []; if (!get.length || get.some((c) => !c.item)) continue;
    const gave = Math.max(0, give.reduce((a, c) => a + (c.each || 0) * trQ(c), 0) + (+r.cashOut || 0) - (+r.cashIn || 0));
    const each = (c) => c.each, pct = (c) => c.pct ?? (give.length ? r.pct : r.cashPct);
    const was = trCosts(get, gave, each, pct, true), now = trCosts(get, gave, each, pct);
    if (get.some((c, i) => Math.abs((c.item.cost || 0) - was[i]) > 0.011)) continue;
    get.forEach((c, i) => { if (Math.abs(now[i] - was[i]) < 0.011) return;
      const x = P.items.find((y) => y.id === c.newId); if (x && Math.abs((x.cost || 0) - c.item.cost) < 0.006) x.cost = now[i];
      c.item.cost = now[i]; n++; });
  }
  return n;
}
// how many of their cards are no longer in your portfolio (sold, traded on, or edited away)
function thMissing(rec) { return rec.get.reduce((a, c) => { const y = P.items.find((x) => x.id === c.newId); return a + Math.max(0, trQ(c) - (y ? y.qty : 0)); }, 0); }
// undo a trade's portfolio changes; their cards that are already gone are skipped
function thRevert(rec) {
  let miss = 0;
  for (const c of rec.get) { const y = P.items.find((x) => x.id === c.newId), take = y ? Math.min(y.qty, trQ(c)) : 0; if (y) y.qty -= take; miss += trQ(c) - take; }
  P.items = P.items.filter((x) => x.qty > 0 || x.watch);
  for (const c of rec.give) { if (!(c.took > 0)) continue; const x = P.items.find((y) => y.id === c.pid);
    if (x) x.qty += c.took; else if (c.snap) P.items.push({ ...c.snap, qty: c.took }); }
  return miss;
}
// the trade a portfolio card came in on. A re-import can give the card a new id, so it's then matched by what it is,
// but only when that points to a single trade.
function thFor(x) {
  const r = TH.find((t) => t.st !== "rev" && (t.get || []).some((c) => c.newId === x.id)); if (r) return r;
  const same = (c) => (c.tcgId && x.tcgId ? String(c.tcgId) === String(x.tcgId) : mName(c.name) === mName(x.name) && mNum(c.num) === mNum(x.num)) && trGraded(c) === isGraded(x);
  const a = TH.filter((t) => t.st === "done" && (t.get || []).some(same)); if (a.length < 2) return a[0] || null;
  const d = a.filter((t) => t.get.some((c) => same(c) && c.item && c.item.added === x.added)); return d.length === 1 ? d[0] : null;
}
// a card's note; in "From a trade", the word "trade" opens that trade (plain text if it's no longer in your history)
function noteHTML(x) {
  const m = !selMode && /\bfrom a (trade)\b/i.exec(x.notes), t = m && thFor(x); if (!t) return esc(x.notes);
  const i = m.index + m[0].length - m[1].length;
  return `${esc(x.notes.slice(0, i))}<button type="button" class="th-lk th-from" data-thfrom="${t.id}" aria-label="Open the trade ${esc(x.name)} came in on">${esc(m[1])}</button>${esc(x.notes.slice(i + m[1].length))}`;
}
// a trade opened from a portfolio card: ‹ Portfolio (or the phone's back) returns to the same spot in the list
let trFrom = null;
function thOpenFrom(id) {
  if (!TH.some((r) => r.id === id)) return;
  trFrom = { y: scrollY, v: trView }; tradeOpen = true; trView = "hist"; trDet = id; editing = null;
  try { history.pushState({ ppt: id }, ""); } catch {} render(); scrollTo(0, 0);
}
function thCloseFrom(viaHistory) {
  if (!trFrom) return; const f = trFrom; trFrom = null; tradeOpen = false; trView = f.v; trDet = null; render();
  if (tab === "pf") scrollTo(0, f.y);
  if (!viaHistory && history.state && history.state.ppt) try { history.back(); } catch {}
}
addEventListener("popstate", () => { if (trFrom && !(history.state && history.state.ppt)) thCloseFrom(true); });
const thLab = (c) => `${c.name} ${condLabel(c)}`;
// a short description of what an edit changed
function thDiff(a, b) {
  const out = [];
  for (const [side, who] of [["give", "your"], ["get", "their"]]) {
    const cnt = (list) => { const mp = new Map(); for (const c of list) { const k = thLab(c) + "|" + (c.var || ""); const e = mp.get(k) || { c, q: 0 }; e.q += trQ(c); mp.set(k, e); } return mp; };
    const A = cnt(a[side]), B = cnt(b[side]);
    for (const [k, e] of B) { const p = A.get(k)?.q || 0; if (e.q > p) out.push(`added ${e.q - p > 1 ? (e.q - p) + "× " : ""}${thLab(e.c)} (${who} side)`); }
    for (const [k, e] of A) { const n = B.get(k)?.q || 0; if (e.q > n) out.push(`removed ${e.q - n > 1 ? (e.q - n) + "× " : ""}${thLab(e.c)} (${who} side)`); }
  }
  if (a.pct !== b.pct) out.push(`trade % ${a.pct}% → ${b.pct}%`);
  if ((a.cashIn || 0) !== (b.cashIn || 0)) out.push(`cash they add ${money(a.cashIn || 0)} → ${money(b.cashIn || 0)}`);
  if ((a.cashOut || 0) !== (b.cashOut || 0)) out.push(`cash you add ${money(a.cashOut || 0)} → ${money(b.cashOut || 0)}`);
  const pr = (r) => r.give.concat(r.get).map((c) => (c.own > 0 ? c.own : "") + "/" + (c.pct ?? "")).join(",");
  if (!out.length && pr(a) !== pr(b)) out.push("prices or per-card % changed");
  return out.length ? "Edited: " + out.join("; ") : "Saved with no changes";
}
// today's value of one history card: their card's portfolio price while you still have it, else a looked-up price
function thNowEach(c) {
  if (c.side === "get") { const y = P.items.find((x) => x.id === c.newId); if (y && (y.ovr > 0 || y.mkt != null)) return unit(y); }
  return c.nowPx > 0 ? (cfOn(c) ? cfBlend(c.nowPx, c.nowPxHi, c.cp) : c.nowPx) : null;
}
// market difference for a trade: what you got (plus cash in) minus what you gave (plus cash out); "now" falls back to trade-time prices
function thNet(r, now) {
  let est = false; const v = (c) => { const n = now ? thNowEach(c) : null; if (now && n == null) est = true; return (n ?? c.each ?? 0) * trQ(c); };
  const net = r.get.reduce((a, c) => a + v(c), 0) - r.give.reduce((a, c) => a + v(c), 0) + (r.cashIn || 0) - (r.cashOut || 0);
  return { net, est };
}
// look up today's prices for cards that aren't in your portfolio (your traded-away cards; theirs once sold). Every 6 hours at most.
let thBusy = false;
async function thRefresh(list) {
  if (thBusy) return; thBusy = true; let changed = false;
  try {
    for (const r of list) for (const c of [...r.give, ...r.get]) {
      if (c.side === "get" && P.items.some((x) => x.id === c.newId)) continue;
      if (c.nowT && Date.now() - c.nowT < 6 * 3600e3) continue;
      c.nowT = Date.now();
      if (trGraded(c)) { const g = shortGrade(c.grade).toLowerCase(), m = P.items.find((x) => isGraded(x) && x.mkt > 0 && mName(x.name) === mName(c.name) && mNum(x.num) === mNum(c.num) && shortGrade(x.grade).toLowerCase() === g); if (m) { c.nowPx = m.mkt; changed = true; } continue; }
      if (!c.tcgId) continue;
      try { const j = await getJSON("/api/tcgprice?" + new URLSearchParams({ id: c.tcgId, cond: c.cond || "Near Mint", print: c.var || "", jp: /japan/i.test(c.set || "") ? "1" : "" })); if (j.market > 0) { c.nowPx = j.market; changed = true; }
        if (cfOn(c)) { const h = await cfPx(c.tcgId, cfHi(c.cond), c.var, /japan/i.test(c.set || "")); if (h > 0) c.nowPxHi = h; } } catch { c.nowT = 0; }
    }
  } finally { thBusy = false; }
  if (changed) { thSave(); if (tradeOpen && trView === "hist" && !(document.activeElement && document.activeElement.id === "th-note")) render(); }
}
const thDate = (t, time) => new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", ...(time ? { hour: "numeric", minute: "2-digit" } : {}) });
const thSign = (v) => `${v >= -0.005 ? "+" : "−"}${money(Math.abs(v))}`;
const thPic = (c) => c.img || (c.tcgId ? `https://tcgplayer-cdn.tcgplayer.com/product/${c.tcgId}_in_1000x1000.jpg` : "");
const TH_ST = { done: ["Completed", "ok"], rev: ["Reverted", "rv"], edit: ["Editing", "ed"] };
const thStat = (r) => (r.st === "done" && (r.log || []).some((l) => /^Edited/.test(l.what)) ? ["Edited", "ed"] : TH_ST[r.st] || TH_ST.done);
function thThumbs(list) {
  const pics = list.flatMap((c) => Array(Math.min(trQ(c), 3)).fill(c)).slice(0, 4);
  return pics.map((c) => { const p = thPic(c); return `<span class="th-pic">${p ? `<img src="${esc(p)}" alt="" loading="lazy">` : `<i>${esc(c.name.slice(0, 10))}</i>`}</span>`; }).join("") + (list.reduce((a, c) => a + trQ(c), 0) > 4 ? `<span class="th-more mu">+${list.reduce((a, c) => a + trQ(c), 0) - 4}</span>` : "");
}
function thCardHTML(r) {
  const [st, cls] = thStat(r), then = thNet(r, false), now = r.st === "done" ? thNet(r, true) : null;
  const gaveV = r.give.reduce((a, c) => a + (c.each || 0) * trQ(c), 0) + (r.cashOut || 0), gotV = r.get.reduce((a, c) => a + (c.each || 0) * trQ(c), 0) + (r.cashIn || 0);
  const terms = r.st === "rev" ? `Reverted ${thDate(r.revAt || r.at)} · cards put back` : r.st === "edit" ? "Being edited in the analyzer" : `Their cards at ${r.pct}%${r.cashIn > 0 ? ` · +${money(r.cashIn)} cash in` : ""}${r.cashOut > 0 ? ` · ${money(r.cashOut)} cash out` : ""}`;
  return `<button type="button" class="th-c${r.st === "rev" ? " rv" : ""}" data-thopen="${r.id}">
    <span class="th-ch"><span><b>${thDate(r.at)}</b><span class="mu">${esc(r.note || "Add who or where in the trade")}</span></span><span class="th-st ${cls}">${st}</span></span>
    <span class="th-sides"><span class="th-sd"><span class="th-k">YOU GAVE</span><span class="th-pics">${thThumbs(r.give) || `<span class="mu">Cash only</span>`}</span><b>${money(gaveV)}</b></span>
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 7h12l-3-3M17 17H5l3 3"></path></svg>
      <span class="th-sd r"><span class="th-k">YOU GOT</span><span class="th-pics">${thThumbs(r.get) || `<span class="mu">Cash only</span>`}</span><b>${money(gotV)}</b></span></span>
    <span class="th-ft"><span class="mu">${terms}</span><span class="th-dl">${now ? `<span style="color:var(${now.net >= -0.005 ? "--up" : "--dn"})">${thSign(now.net)}</span> <span class="mu">now${now.est ? "*" : ""}</span>` : `<span class="mu">${thSign(then.net)} at trade</span>`}</span></span>
  </button>`;
}
function renderHist(box) {
  const days30 = Date.now() - 30 * 864e5, recent = TH.filter((r) => r.st === "done" && r.at >= days30);
  const sum = recent.reduce((a, r) => { const n = thNet(r, true); a.net += n.net; a.est = a.est || n.est; return a; }, { net: 0, est: false });
  const list = TH.filter((r) => thFilt === "all" || (thFilt === "ed" ? thStat(r)[1] === "ed" : r.st === thFilt));
  const fl = [["all", "All"], ["done", "Completed"], ["ed", "Edited"], ["rev", "Reverted"]];
  box.innerHTML = `<div class="tr th">${trTopHTML()}
    ${TH.length ? `<div class="th-sum"><span><span class="mu">Last 30 days · ${recent.length} trade${recent.length === 1 ? "" : "s"}</span><span class="mu">Gained or lost since trading${sum.est ? "*" : ""}</span></span><b style="color:var(${sum.net >= -0.005 ? "--up" : "--dn"})">${thSign(sum.net)}</b></div>
    <div class="tk">${fl.map(([k, l]) => `<button class="pill" type="button" data-thf="${k}" aria-pressed="${thFilt === k}">${l}</button>`).join("")}</div>
    <div class="th-list">${list.map(thCardHTML).join("") || `<p class="sm">No trades here.</p>`}</div>
    <div class="sm">“Now” is the market difference at today's prices: their cards at your portfolio's price while you have them, other cards at TCGplayer's (graded at Collectr's).${sum.est || list.some((r) => r.st === "done" && thNet(r, true).est) ? " * Some cards don't have today's price yet, so their trade-time price is used." : ""} Tap a trade to edit or revert it.</div>`
    : `<p class="sm">No trades yet. When you complete a trade in the analyzer it's saved here, so you can look back at it, edit it, or revert it.</p>`}</div>`;
  thRefresh(TH.filter((r) => r.st === "done").slice(0, 40));
}
function thRowHTML(c) {
  const now = thNowEach(c), q = trQ(c), p = thPic(c), gone = c.side === "get" && !P.items.some((x) => x.id === c.newId);
  return `<div class="th-r"><span class="th-pic big">${p ? `<img src="${esc(p)}" alt="" loading="lazy">` : ""}</span>
    <span class="th-rm"><b class="ptn" data-ptn="h:${c.id}" role="link" tabindex="0">${esc(c.name)}</b><span class="mu">${esc([cfOn(c) ? condLabel(c) : c.grade ? shortGrade(c.grade) : c.cond || "Near Mint", c.var, c.set].filter(Boolean).join(" · "))}${q > 1 ? ` · ×${q}` : ""}${gone ? " · no longer in your portfolio" : ""}</span></span>
    <span class="th-rv"><b>${c.each != null ? money(c.each * q) : "—"}</b><span class="mu">now ${now != null ? money(now * q) : "—"}</span></span></div>`;
}
function renderHistDetail(box, r) {
  const [st, cls] = thStat(r), then = thNet(r, false), now = thNet(r, true), miss = r.st === "done" ? thMissing(r) : 0;
  const gaveV = r.give.reduce((a, c) => a + (c.each || 0) * trQ(c), 0), gotV = r.get.reduce((a, c) => a + (c.each || 0) * trQ(c), 0);
  box.innerHTML = `<div class="tr th">
    <div class="cdx-top"><button class="pill" type="button" data-th="${trFrom ? "from" : "list"}">‹ ${trFrom ? "Portfolio" : "History"}</button><span class="th-st ${cls}">${st}</span></div>
    <h3 class="th-h">Trade · ${thDate(r.at)}</h3>
    <label class="th-note"><span class="mu">Who or where</span><input id="th-note" type="text" maxlength="80" value="${esc(r.note || "")}" placeholder="e.g. Card show, booth 14" autocomplete="off"></label>
    <div class="th-sum two"><span><span class="mu">Net at trade</span><b>${thSign(then.net)}</b><span class="mu">their cards at ${r.pct}%${r.val ? ` · position ${thSign(r.val.pos)}` : ""}</span></span>
      <span><span class="mu">Net today${now.est ? "*" : ""}</span><b style="color:var(${now.net >= -0.005 ? "--up" : "--dn"})">${r.st === "rev" ? "—" : thSign(now.net)}</b><span class="mu">${r.st === "rev" ? "reverted" : "market prices"}</span></span></div>
    ${miss ? `<div class="th-warn" role="note">${miss === 1 ? "One" : miss} of their cards from this trade ${miss === 1 ? "is" : "are"} no longer in your portfolio (sold, traded on, or edited). Reverting puts your cards back but can't take out a card you don't have.</div>` : ""}
    <div class="th-box"><h4>You gave · ${money(gaveV)}${r.cashOut > 0 ? ` + ${money(r.cashOut)} cash` : ""}</h4>${r.give.map(thRowHTML).join("") || `<div class="mu th-e">No cards</div>`}</div>
    <div class="th-box"><h4>You got · ${money(gotV)}${r.cashIn > 0 ? ` + ${money(r.cashIn)} cash` : ""}</h4>${r.get.map(thRowHTML).join("") || `<div class="mu th-e">No cards</div>`}</div>
    <div class="th-box"><h4>Change history</h4><ul class="th-log">${(r.log || []).slice().reverse().map((l) => `<li><b>${esc(l.what)}</b><span class="mu">${thDate(l.at, true)}</span></li>`).join("")}</ul></div>
    <div class="th-act">${r.st === "done" ? `<button class="pill dl" type="button" data-th="revert" data-thid="${r.id}">Revert trade</button><button class="pill on" type="button" data-th="edit" data-thid="${r.id}">Edit trade</button>`
      : r.st === "rev" ? `<button class="pill" type="button" data-th="del" data-thid="${r.id}">Remove from history</button><button class="pill on" type="button" data-th="restore" data-thid="${r.id}">Restore trade</button>`
      : `<button class="pill on" type="button" data-th="cont">Continue editing</button>`}</div>
    ${r.st === "done" ? `<div class="sm">Removing a trade from history leaves your portfolio as it is. <button type="button" class="th-lk" data-th="del" data-thid="${r.id}">Remove from history</button></div>` : ""}
  </div>`;
  thRefresh([r]);
}
function trTopHTML() {
  const n = TH.length;
  return `<div class="cdx-top"><button class="pill" type="button" data-tx="back">‹ Portfolio</button>${trView === "an" && (TRD.give.length || TRD.get.length) ? `<button class="pill sm2" type="button" data-tx="clear">${TRD.editOf ? "Cancel edit" : "Clear"}</button>` : "<span></span>"}</div>
    <div class="seg th-seg" role="group" aria-label="Trade view"><button type="button" data-tx="an" aria-pressed="${trView === "an"}">Analyzer</button><button type="button" data-tx="saved" aria-pressed="${trView === "saved"}">Saved${SV.length ? ` (${SV.length})` : ""}</button><button type="button" data-tx="hist" aria-pressed="${trView === "hist"}">History${n ? ` (${n})` : ""}</button></div>`;
}
async function thRevertAsk(id) {
  const r = TH.find((x) => x.id === id); if (!r || r.st !== "done") return;
  const miss = thMissing(r);
  const ok = await modal({ title: "Revert this trade?", text: `Your cards go back into your portfolio and their cards come out.${miss ? ` <b>${miss === 1 ? "One" : miss} of their cards ${miss === 1 ? "is" : "are"} no longer in your portfolio</b>, so ${miss === 1 ? "it's" : "they're"} skipped.` : ""} The trade stays in your history, marked Reverted, and can be restored.`,
    buttons: [{ label: "Revert", value: true, kind: "danger" }, { label: "Keep", value: false, kind: "primary" }] });
  if (!ok) return;
  thBackup("revert"); const m = thRevert(r);
  r.st = "rev"; r.revAt = Date.now(); (r.log = r.log || []).push({ at: Date.now(), what: "Reverted" + (m ? ` (${m === 1 ? "one" : m} of their cards ${m === 1 ? "was" : "were"} already gone)` : "") });
  thSave(); store(); snap(); render(); toast("Trade reverted", { label: "Undo", run: undoImport });
}
async function thRestore(id) {
  const r = TH.find((x) => x.id === id); if (!r || r.st !== "rev") return;
  const ok = await modal({ title: "Restore this trade?", text: "Your cards come out of your portfolio again and their cards go back in.", buttons: [{ label: "Restore", value: true, kind: "primary" }, { label: "Cancel", value: false, kind: "plain" }] });
  if (!ok) return;
  thBackup("restore"); const short = thApply(r);
  r.st = "done"; delete r.revAt; r.log.push({ at: Date.now(), what: "Restored" + (short ? ` (${short === 1 ? "one" : short} of your cards ${short === 1 ? "wasn't" : "weren't"} in your portfolio to take out)` : "") });
  thSave(); store(); snap(); render(); toast("Trade restored", { label: "Undo", run: undoImport });
}
async function thEdit(id) {
  const r = TH.find((x) => x.id === id); if (!r || r.st !== "done") return;
  if (TRD.editOf) { toast("Save or cancel the trade you're editing first"); trView = "an"; trDet = null; return render(); }
  if (TRD.give.length || TRD.get.length) { const ok = await modal({ title: "Replace the trade in the analyzer?", text: "The cards in the analyzer now are cleared to load this trade.", buttons: [{ label: "Replace", value: true, kind: "danger" }, { label: "Keep", value: false, kind: "primary" }] }); if (!ok) return; }
  const miss = thMissing(r);
  if (miss) { const ok = await modal({ title: "Some of their cards are gone", text: `${miss === 1 ? "One" : miss} of their cards ${miss === 1 ? "is" : "are"} no longer in your portfolio. Editing still works, but ${miss === 1 ? "that card" : "those cards"} can't be taken out first, so saving may add ${miss === 1 ? "it" : "them"} back.`, buttons: [{ label: "Edit anyway", value: true, kind: "primary" }, { label: "Cancel", value: false, kind: "plain" }] }); if (!ok) return; }
  thRevert(r); r.st = "edit";
  const back = (c) => { const o = thClean(c), x = o.pid && P.items.find((y) => y.id === o.pid); o.id = uid(); if (x) o.max = x.qty; return o; };
  TRD = { give: r.give.map(back), get: r.get.map(back), pct: r.pct, cashPct: r.cashPct, cashIn: r.cashIn || 0, cashOut: r.cashOut || 0, editOf: r.id };
  thSave(); trSave(); store(); trView = "an"; trDet = null; tradeOpen = true; render(); scrollTo(0, 0);
  toast("Trade loaded into the analyzer. Change it, then Save changes.");
}
// put the trade back exactly as it was before Edit
function thCancelEdit() {
  const r = TH.find((x) => x.id === TRD.editOf);
  if (r && r.st === "edit") { thApply(r); r.st = "done"; thSave(); }
  TRD = { give: [], get: [], pct: TRD.pct, cashPct: TRD.cashPct, cashIn: 0, cashOut: 0 }; trSave(); store(); snap();
  if (r) { trView = "hist"; trDet = r.id; } render(); toast("Edit canceled: the trade is back as it was");
}
async function thDelete(id) {
  const r = TH.find((x) => x.id === id); if (!r) return;
  const ok = await modal({ title: "Remove from history?", text: `${r.st === "rev" ? "This reverted trade" : "This trade"} is removed from your history. Your portfolio isn't changed, and it can't be reverted afterward.`, buttons: [{ label: "Remove", value: true, kind: "danger" }, { label: "Keep", value: false, kind: "primary" }] });
  if (!ok) return;
  TH = TH.filter((x) => x.id !== id); thSave(); trDet = null; render();
}
document.addEventListener("click", (e) => {
  const root = e.target.closest && e.target.closest(".tr"); if (!root) return;
  const b = e.target.closest("button"); if (!b) return; const d = b.dataset;
  if (d.tx === "an" || d.tx === "hist" || d.tx === "saved") { trView = d.tx; trDet = null; render(); scrollTo(0, 0); }
  else if (d.svopen) svOpen(d.svopen);
  else if (d.svren) svRename(d.svren);
  else if (d.svdel) svDelete(d.svdel);
  else if (d.thf) { thFilt = d.thf; render(); }
  else if (d.thopen) { trDet = d.thopen; thY = scrollY; render(); scrollTo(0, 0); }
  else if (d.th === "from") thCloseFrom();
  else if (d.th === "list") { trDet = null; render(); scrollTo(0, thY || 0); }
  else if (d.th === "revert") thRevertAsk(d.thid);
  else if (d.th === "restore") thRestore(d.thid);
  else if (d.th === "edit") thEdit(d.thid);
  else if (d.th === "del") thDelete(d.thid);
  else if (d.th === "cont") { trView = "an"; trDet = null; render(); scrollTo(0, 0); }
});
// the +/− button beside a condition dropdown opens the fine-tune panel
document.addEventListener("click", async (e) => {
  const b = e.target.closest && e.target.closest("[data-tcf],[data-pcf]"); if (!b || b.disabled) return;
  if (b.dataset.tcf) {
    const c = [...TRD.give, ...TRD.get].find((x) => x.id === b.dataset.tcf); if (!c || c.grade) return;
    const r = await cfSheet({ cond: c.cond, cp: c.cp }, (cond) => (cond === c.cond && !cfOn(c) && c.px > 0 ? Promise.resolve(c.px) : cfPx(c.tcgId, cond, c.var, /japan/i.test(c.set || ""), true)));
    if (!r) return; c.cond = r.cond; c.cp = r.cp; trSave(); trPrice(c); render();
    return;
  }
  const fm = b.closest("form.pe"), sel = fm && fm.querySelector('select[name="cond"]'); if (!sel) return;
  const v = cfParse(sel.value); if (!CONDS.includes(v.cond)) return;
  const x = P.items.find((y) => y.id === fm.dataset.fid), pr = fm.querySelector('[name="var"]');
  const r = await cfSheet(v, (cond) => cfPx(x && x.tcgId, cond, pr ? pr.value : x && x.var, x ? isJp(x) : false));
  if (!r) return; cfSetSel(sel, r.cond, r.cp); pfFormMkt(fm);
});
// redraw a form's condition dropdown on a new choice (a fine-tuned spot goes back to its plain step) and its +/− button
function cfSetSel(sel, cond, cp) {
  const extras = [...sel.options].map((o) => o.value).filter((v) => !CONDS.includes(cfParse(v).cond));
  sel.innerHTML = cfOptsHTML(cond, cp, extras, cond);
  const b = sel.parentElement.querySelector(".cf-b"); if (b) { b.setAttribute("aria-pressed", cfFine(cp) ? "true" : "false"); b.disabled = !CONDS.includes(cond); }
}
document.addEventListener("change", (e) => { const t = e.target; if (t.name !== "cond" || !t.closest || !t.closest("form.pe")) return; const v = cfParse(t.value); cfSetSel(t, v.cond, v.cp); pfFormMkt(t.closest("form.pe")); });
document.addEventListener("change", (e) => { const t = e.target; if ((t.name !== "var" && t.name !== "grade") || !t.closest) return; const fm = t.closest("form.pe"); if (fm) pfFormMkt(fm); });
// the greyed market price in "Your price each" (and the % beside Paid each) follow the condition and printing picked in the edit form
let pfMkTok = 0;
async function pfFormMkt(fm) {
  const x = P.items.find((y) => y.id === fm.dataset.fid), ov = fm.querySelector('[name="ovr"]'), sel = fm.querySelector('select[name="cond"]'); if (!x || !ov || !sel) return;
  const gr = fm.querySelector('[name="grade"]'), pr = fm.querySelector('[name="var"]'), g = gr ? gr.value.trim() : "";
  if (g && !/^ungraded$/i.test(g)) { if (!isGraded(x) || shortGrade(g) !== shortGrade(x.grade)) ov.placeholder = "Graded price on save"; return; }
  const v = cfParse(sel.value), print = pr ? pr.value : x.var || "", tok = ++pfMkTok;
  let mk = null;
  if (!isGraded(x) && v.cond === x.cond && (v.cp || 0) === (x.cp || 0) && print === (x.var || "")) mk = cfOn(x) ? cfBlend(x.mkt, x.mktHi, x.cp) : x.mkt;
  else if (CONDS.includes(v.cond) && x.tcgId) {
    ov.placeholder = "Looking up market…";
    const [lo, hi] = await Promise.all([cfPx(x.tcgId, v.cond, print, isJp(x)), v.cp ? cfPx(x.tcgId, cfHi(v.cond), print, isJp(x)) : null]);
    if (tok !== pfMkTok || !fm.isConnected) return;
    mk = v.cp ? cfBlend(lo, hi, v.cp) : lo;
  }
  ov.placeholder = mk != null ? "Market " + money(mk) + (v.cp ? " (est.)" : "") : "Value per card";
  const pc = fm.querySelector('[name="costPct"]'), cost = fm.querySelector('[name="cost"]'); if (!pc) return;
  pc.dataset.mk = mk > 0 ? mk : ""; pc.disabled = !(mk > 0); pc.placeholder = mk > 0 ? "" : "–";
  pc.value = mk > 0 && cost && +cost.value > 0 ? String(Math.round((+cost.value / mk) * 1000) / 10) : "";
}
// a card picture that doesn't load leaves the plain placeholder
document.addEventListener("error", (e) => { if (e.target.tagName === "IMG" && e.target.closest(".th-pic")) e.target.remove(); }, true);
document.addEventListener("change", (e) => {
  if (e.target.id !== "th-note") return;
  const r = TH.find((x) => x.id === trDet); if (!r) return; r.note = e.target.value.trim().slice(0, 80); thSave();
});


function readStore() { try { const x = JSON.parse(localStorage.getItem(KEY) || "null"); if (!(x && Array.isArray(x.items))) return { items: [], asOf: null };
  for (const it of x.items) if (isSealed(it) && it.cond !== "Sealed") { it.cond = "Sealed"; it.sealed = true; delete it.cp; } return x; } catch { return { items: [], asOf: null }; } }
// sealed products (booster boxes, ETBs, tins...) have no condition. Collectr's file export doesn't always mark them,
// so a raw item with no card number and a sealed-product name counts as sealed too.
function isSealed(x) {
  if (!x) return false; if (x.cond === "Sealed" || x.sealed) return true;
  return !x.num && !(x.grade && !/^ungraded$/i.test(x.grade)) && /\b(booster (box|bundle|pack|display|case)|sleeved booster|elite trainer box|etb|blister|premium collection|collection box|build (&|and) battle|tin|starter deck|theme deck|battle deck|trainer kit)\b/i.test(x.name || "");
}
function store() { try { localStorage.setItem(KEY, JSON.stringify(P)); } catch { status("Couldn't save on this device: storage is full."); } setTimeout(() => { if (CL) clSoon(); }, 0); }
function hist() { try { const h = JSON.parse(localStorage.getItem(HKEY) || "{}"); return h && typeof h === "object" ? h : {}; } catch { return {}; } }
// each day: the total, what you'd paid in (cards with a cost) and the raw / graded / sealed split, for the value chart
function snap(date) { const h = hist(), o = owned(P.items), T = totals(o), sp = pcSplit(o), r2 = (v) => Math.round(v * 100) / 100; h[date || today()] = { v: r2(T.value), c: r2(T.cost), r: r2(sp.r), g: r2(sp.g), s: r2(sp.s) }; glSave(date || today()); try { localStorage.setItem(HKEY, JSON.stringify(h)); } catch {} }
const today = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const num = (v) => { if (v == null || v === "") return null; if (typeof v === "number") return isFinite(v) ? v : null; const n = parseFloat(String(v).replace(/[$,\s]/g, "")); return isFinite(n) ? n : null; };
const unit = (x) => (x.ovr > 0 ? x.ovr : (cfOn(x) ? cfBlend(x.mkt, x.mktHi, x.cp) : x.mkt) ?? 0);
const owned = (a) => a.filter((x) => x.qty > 0);
const keyOf = (x) => [x.pf, x.cat, x.set, x.name, x.num, x.var, x.grade, x.cond].map((s) => String(s || "").toLowerCase()).join("|");
function totals(a) { let value = 0, cost = 0, costed = 0, n = 0, graded = 0, sealed = 0;
  for (const x of a) { value += unit(x) * x.qty; n += x.qty; if (isGraded(x)) graded += x.qty; else if (isSealed(x)) sealed += x.qty; if (x.cost > 0) { cost += x.cost * x.qty; costed += unit(x) * x.qty; } }
  return { value, cost, costed, n, graded, sealed }; }
const isGraded = (x) => !!x.grade && !/^ungraded$/i.test(x.grade);
// "PSA 10.0 GEM - MT" -> "PSA 10"
function shortGrade(g) { const m = /^(PSA|BGS|Beckett|CGC|TAG|SGC|ACE)\s*(\d+(?:\.5)?)/i.exec(g || ""); return m ? m[1].toUpperCase().replace("BECKETT", "BGS") + " " + m[2] : g || ""; }
function status(t) { const s = $("pfs"); if (s) s.textContent = t || ""; }

/* ---------- reading files ---------- */
function parseCSV(t) {
  t = t.replace(/^﻿/, ""); const rows = []; let row = [], f = "", q = false;
  for (let i = 0; i < t.length; i++) { const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true; else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && t[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
    else f += c; }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ""));
}
let xlsxLib = null;
function loadXLSX() { return xlsxLib || (xlsxLib = new Promise((ok, no) => { const s = document.createElement("script");
  s.src = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js"; s.onload = () => ok(window.XLSX); s.onerror = () => { xlsxLib = null; no(new Error("couldn't load the Excel reader, check your connection")); }; document.head.appendChild(s); })); }
async function readFile(file) {
  if (/\.(xlsx|xls)$/i.test(file.name)) { const X = await loadXLSX(); const wb = X.read(await file.arrayBuffer(), { type: "array", cellDates: true });
    return X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: "" }).filter((r) => r.some((c) => String(c).trim() !== "")); }
  return parseCSV(await file.text());
}
// Collectr's columns (any order). Names are matched loosely so small wording changes still work.
const COLS = { conditionfinetune: "cp", portfolioname: "pf", category: "cat", set: "set", productname: "name", name: "name", cardname: "name", cardnumber: "num", number: "num", rarity: "rarity", variance: "var", printing: "var", grade: "grade", cardcondition: "cond", condition: "cond", averagecostpaid: "cost", costpaid: "cost", quantity: "qty", qty: "qty", priceoverride: "ovr", watchlist: "watch", dateadded: "added", notes: "notes" };
function toItems(rows) {
  if (rows.length < 2) throw new Error("the file has no rows");
  const head = rows[0].map((h) => String(h).toLowerCase().replace(/[^a-z0-9]/g, "")), idx = {};
  let asOf = null;
  head.forEach((h, i) => { if (h.startsWith("marketprice")) { idx.mkt = i; const m = /(\d{4})(\d{2})(\d{2})/.exec(h); if (m) asOf = m[1] + "-" + m[2] + "-" + m[3]; } else if (COLS[h] && idx[COLS[h]] == null) idx[COLS[h]] = i; });
  if (idx.name == null) throw new Error("this doesn't look like a Collectr or Price Plot export (no Product Name column)");
  const g = (r, k) => (idx[k] == null ? "" : r[idx[k]]), s = (r, k) => { const v = g(r, k); return v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? "").trim(); };
  const items = rows.slice(1).map((r) => {
    const name = s(r, "name"); if (!name) return null;
    const notes = s(r, "notes").replace(/^[\s;,.\-]+$/, "");
    return { id: uid(), pf: s(r, "pf"), cat: s(r, "cat"), set: s(r, "set"), name, num: s(r, "num"), rarity: s(r, "rarity"), var: s(r, "var"),
      grade: s(r, "grade"), cond: s(r, "cond"), cost: num(g(r, "cost")) || 0, qty: Math.max(0, Math.round(num(g(r, "qty")) || 0)),
      mkt: num(g(r, "mkt")), ovr: num(g(r, "ovr")) || 0, watch: /^(true|yes|1)$/i.test(s(r, "watch")), added: s(r, "added"), notes,
      ...(() => { const m = /\((\d{1,2})%\)/.exec(s(r, "cp")); return m && +m[1] > 0 ? { cp: +m[1] } : {}; })() };
  }).filter(Boolean);
  if (!items.length) throw new Error("no cards found in the file");
  return { items, asOf };
}

/* ---------- import flow ---------- */
async function onFile(file) {
  status("Reading " + file.name + "…");
  try { pending = toItems(await readFile(file)); pending.file = file.name; }
  catch (e) { pending = null; status("Import failed: " + e.message); return; }
  const o = owned(pending.items), pfs = new Set(o.map((x) => x.pf).filter(Boolean)), w = pending.items.filter((x) => x.watch).length;
  status(""); render();
  $("pfi").innerHTML = `<div><b>Found ${o.reduce((a, x) => a + x.qty, 0).toLocaleString()} cards</b> <span class="mu">(${o.length.toLocaleString()} entries${pfs.size ? " in " + pfs.size + " portfolio" + (pfs.size === 1 ? "" : "s") : ""}${w ? ", " + w + " on your watchlist" : ""}) worth ${money(totals(o).value)}${pending.asOf ? " as of " + pending.asOf : ""}.</span></div>
  <div class="bar">${P.items.length ? `<button class="pill" type="button" data-pa="merge">Add to my portfolio</button><button class="pill" type="button" data-pa="replace">Replace my portfolio</button>` : `<button class="pill on" type="button" data-pa="replace">Import</button>`}<button class="pill" type="button" data-pa="cancel">Cancel</button></div>
  ${P.items.length ? `<div class="sm">“Add” merges: quantities follow Collectr, what you paid in Price Plot is kept, and you see every change before it happens. “Replace” clears your current portfolio first.</div>` : ""}`;
  $("pfi").hidden = false;
}

/* ---------- merging a Collectr import into the portfolio ----------
   Collectr is the up-to-date count of what you own; Price Plot is where what you paid is kept.
   Cards are matched by the card itself (name without Collectr's notes, card number, set, printing, grade,
   condition), across portfolio names, so a card scanned into Price Plot meets its Collectr entry.
   - quantity follows Collectr
   - Price Plot's cost is kept; Collectr's cost is used only where Price Plot has none
   - more copies in Collectr: added (to a copy without a cost, or as a new entry with Collectr's cost)
   - fewer copies in Collectr: copies without a cost go first, then the oldest paid-for copies
   - cards only in Price Plot are kept unless you choose to remove them */
const mName = (s) => String(s || "").toLowerCase().replace(/\([^)]*\)/g, " ").replace(/\s+-\s+[\w/]+$/, " ").replace(/[^a-z0-9]+/g, " ").trim();
const mNum = (s) => { const t = String(s || "").toLowerCase().split("/")[0].replace(/[^a-z0-9]/g, ""); return /^\d+$/.test(t) ? String(+t) : t.replace(/^([a-z]+)0+(\d)/, "$1$2"); };
const SET_SKIP = new Set(["set", "the", "pokemon", "tcg", "and", "of", "series", "expansion", "promos", "promo"]);
const mSetWords = (s) => String(s || "").toLowerCase().replace(/\b(sv|swsh|sm|xy|bw|me)\d+[a-z]?\b/g, " ").split(/[^a-z0-9]+/).filter((w) => w && !SET_SKIP.has(w));
const mVar = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const mGrade = (x) => (isGraded(x) ? shortGrade(x.grade).toLowerCase() : "");
const mCond = (x) => (isGraded(x) ? "" : String(x.cond || "Near Mint").toLowerCase());
const mBase = (x) => [x.watch && !x.qty ? "w" : "o", mName(x.name), mNum(x.num), mGrade(x), mCond(x)].join("|");
function mSetFit(a, b) {
  if (a.tcgId && b.tcgId) return String(a.tcgId) === String(b.tcgId) ? 9 : -1;
  const wa = mSetWords(a.set), wb = mSetWords(b.set); if (!wa.length || !wb.length) return 1;
  const hit = wa.filter((w) => wb.includes(w)).length; return hit ? 2 + hit : -1;
}
const mVarFit = (a, b) => { const va = mVar(a.var), vb = mVar(b.var); return !va || !vb ? 1 : va === vb ? 2 : -1; };
const byAdded = (a, b) => String(a.added || "").localeCompare(String(b.added || ""));
// collectrPfs: every Collectr portfolio name. Copies in a Price Plot-only portfolio (like one made while scanning) count
// toward the matching Collectr card; copies in another Collectr portfolio belong to that portfolio's own row.
function planMerge(incoming, scopePfs, collectrPfs, links) {
  const cPfs = new Set([...(collectrPfs || []), ...incoming.map((r) => String(r.pf || ""))]);
  const items = P.items.map((x) => ({ ...x })), used = new Set(), plan = { same: [], up: [], down: [], added: [], addedRi: [], zeroRi: [], costFilled: 0, costKept: 0 };
  const groups = new Map(); items.forEach((x, i) => { const k = mBase(x); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); });
  const orig = items.length, made = new Set(); // made: extra copies created by this merge
  incoming.forEach((r, ri) => {
    let mine;
    if (links && links.has(ri)) { const li = links.get(ri); mine = li >= 0 && li < orig && !used.has(li) ? [li] : []; }
    else {
      const cand = (groups.get(mBase(r)) || []).filter((i) => !used.has(i) && mVarFit(items[i], r) > 0 && mSetFit(items[i], r) > 0);
      // this Collectr portfolio's copies, plus copies in Price Plot-only portfolios
      mine = cand.filter((i) => { const pf = String(items[i].pf || ""); return pf === String(r.pf || "") || !cPfs.has(pf); });
    }
    if (!mine.length) {
      if (!(r.qty > 0) && !r.watch) { plan.zeroRi.push(ri); return; } // at 0 in Collectr and not in Price Plot: nothing to add
      const x = { ...r, id: uid() }; items.push(x); plan.added.push(x); plan.addedRi.push(ri); return;
    }
    mine.forEach((i) => used.add(i));
    const es = mine.map((i) => items[i]), have = es.reduce((a, x) => a + (x.qty || 0), 0), want = r.qty || 0, label = r.name;
    for (const e of es) {
      if (!e.tcgId && r.tcgId) e.tcgId = r.tcgId; if (!e.img && r.img) { e.img = r.img; e.big = r.big; }
      // graded cards are valued at Collectr's price, so each import brings its latest; raw cards use TCGplayer's,
      // and Collectr's only fills one that has no price yet
      if (r.mkt != null && (isGraded(e) || e.mkt == null)) { e.mkt = r.mkt; if (isGraded(e)) { delete e.mktSrc; delete e.mktNote; delete e.mktV; delete e.gWant; } }
      if (r.watch) e.watch = true;
      if (r.cost > 0 && !(e.cost > 0) && e.qty > 0) { e.cost = r.cost; plan.costFilled++; } else if (e.cost > 0) plan.costKept++;
    }
    if (want === have) { plan.same.push(label); return; }
    if (want > have) {
      // extra copies have Collectr's condition and grade (the same as the card's own, unless you linked a different one)
      const extra = want - have, free = es.find((e) => !(e.cost > 0) && mCond(e) === mCond(r) && mGrade(e) === mGrade(r));
      if (free && !(r.cost > 0 && free.qty > 0)) { free.qty += extra; if (r.cost > 0) free.cost = r.cost; }
      else { const x = { ...es[0], id: uid(), qty: extra, cost: r.cost > 0 ? r.cost : 0, added: r.added || today(), cond: r.cond || es[0].cond, grade: r.grade || es[0].grade, var: r.var || es[0].var }; delete x.pT; delete x.mktV; items.push(x); made.add(x); }
      plan.up.push(`${label} +${extra}`);
    } else {
      let cut = have - want; const order = [...es.filter((e) => !(e.cost > 0)).sort(byAdded), ...es.filter((e) => e.cost > 0).sort(byAdded)], paid = [];
      for (const e of order) { if (!cut) break; const k = Math.min(cut, e.qty); e.qty -= k; cut -= k; if (e.cost > 0) paid.push(`${k} at ${money(e.cost)}`); }
      plan.down.push(`${label} −${have - want}${paid.length ? " (incl. " + paid.join(", ") + " paid)" : ""}`);
    }
  });
  // for each new card, the cards you already have that look like it (same name and number, any set, condition or portfolio),
  // so you can say it's more copies of one of them
  const looks = (x) => P.items.map((y, i) => i).filter((i) => !used.has(i) && P.items[i].qty > 0 && mName(P.items[i].name) === mName(x.name) && (!mNum(x.num) || !mNum(P.items[i].num) || mNum(x.num) === mNum(P.items[i].num)) && !!x.watch === !!P.items[i].watch);
  plan.cands = plan.added.map(looks);
  plan.zcands = plan.zeroRi.map((ri) => looks(incoming[ri]));
  // cards only in Price Plot, in the portfolios this import covers
  const inScope = (pf) => (scopePfs ? scopePfs.has(pf) : true) || !cPfs.has(pf);
  const onlyPP = items.map((x, i) => [x, i]).filter(([x, i]) => !used.has(i) && i < orig && !made.has(x) && x.qty > 0 && !plan.added.includes(x) && inScope(String(x.pf || "")));
  plan.onlyPP = onlyPP.map(([x]) => x);
  plan.items = items.filter((x) => x.qty > 0 || x.watch);
  return plan;
}
// the review window: what will change, before anything does. A new card that looks like one you already have gets a
// choice: keep it as a new card, or say it's more copies of that card. The summary recounts as you choose.
function mergeReview(make, source) {
  return new Promise((done) => {
    const links = new Map(); let rmOnly = false, plan = make(links);
    // a list showing its first few, with "…and N more" opening the rest (and staying open when the review recounts)
    const openLists = new Set();
    const li = (a, n = 8, k = "") => a.length ? `<ul class="mg-l">${a.slice(0, n).map((t) => `<li>${esc(t)}</li>`).join("")}</ul>${a.length > n ? `<details class="mg-more" data-mgk="${k}"${openLists.has(k) ? " open" : ""}><summary>…and ${a.length - n} more</summary><ul class="mg-l">${a.slice(n).map((t) => `<li>${esc(t)}</li>`).join("")}</ul></details>` : ""}` : "";
    const desc = (y) => [y.name + (y.num ? " " + y.num : ""), y.set, isGraded(y) ? shortGrade(y.grade) : COND_CODE[y.cond] || y.cond, y.var, "×" + y.qty, y.cost > 0 ? "paid " + money(y.cost) : "", y.pf].filter(Boolean).join(" · ");
    const ov = document.createElement("div"); ov.className = "ppm-ov";
    const draw = () => {
      const ask = [], plainNew = [], zero = (ri) => !(make.incoming[ri].qty > 0);
      plan.added.forEach((x, k) => (plan.cands[k].length ? ask : plainNew).push(k));
      // rows you've linked are no longer "new" or "sold", but they stay in the list so the choice can be changed
      const linked = [...links.keys()];
      const all = [...linked.map((ri) => ({ ri, x: make.incoming[ri], cands: make.candsFor(ri) })), ...ask.map((k) => ({ ri: plan.addedRi[k], x: plan.added[k], cands: plan.cands[k] })),
        ...plan.zeroRi.map((ri, k) => ({ ri, x: make.incoming[ri], cands: plan.zcands[k] })).filter((o) => o.cands.length)];
      const rows = all.filter((o) => !zero(o.ri)), zrows = all.filter((o) => zero(o.ri));
      const zIgnored = plan.zeroRi.length - plan.zeroRi.filter((ri, k) => plan.zcands[k].length).length;
      const pick = rows.length ? `<div class="mg-s"><b>Already have some of these?</b> <span class="mu">These look like cards in your portfolio. Choose “Same as…” if they're more copies of one; quantities then follow Collectr and what you paid is kept.</span></div>
        ${rows.map(({ ri, x, cands }) => `<div class="mg-p"><div>${esc(x.name)}${x.num ? " " + esc(x.num) : ""} <span class="mu">· ${esc([x.set, isGraded(x) ? shortGrade(x.grade) : COND_CODE[x.cond] || x.cond, x.var].filter(Boolean).join(" · "))} ×${x.qty}</span></div>
          <select data-mgl="${ri}" aria-label="Is this a new card?"><option value="-1">New card</option>${cands.map((i) => `<option value="${i}" ${links.get(ri) === i ? "selected" : ""}>Same as: ${esc(desc(P.items[i]))}</option>`).join("")}</select></div>`).join("")}` : "";
      const sold = zrows.length ? `<div class="mg-s"><b>Sold or removed in Collectr?</b> <span class="mu">Collectr has these at 0. If one is a card in your portfolio, choose it to remove it (or lower its count).</span></div>
        ${zrows.map(({ ri, x, cands }) => `<div class="mg-p"><div>${esc(x.name)}${x.num ? " " + esc(x.num) : ""} <span class="mu">· ${esc([x.set, isGraded(x) ? shortGrade(x.grade) : COND_CODE[x.cond] || x.cond, x.var].filter(Boolean).join(" · "))} · 0 in Collectr</span></div>
          <select data-mgl="${ri}" aria-label="Remove a card you sold?"><option value="-1">Keep (no change)</option>${cands.map((i) => `<option value="${i}" ${links.get(ri) === i ? "selected" : ""}>Remove: ${esc(desc(P.items[i]))}</option>`).join("")}</select></div>`).join("")}` : "";
      ov.innerHTML = `<div class="ppm mg" role="dialog" aria-modal="true" aria-labelledby="mg-t"><h3 id="mg-t">Merge ${esc(source)} into Price Plot</h3>
      <p class="mu" style="margin:0 0 8px">Nothing changes until you tap Merge, and you can undo it afterward.</p>
      <div class="mg-s"><b>${plan.same.length}</b> ${plan.same.length === 1 ? "card already matches" : "cards already match"} (no change)</div>
      ${plan.up.length ? `<div class="mg-s"><b>${plan.up.length}</b> with more copies in Collectr</div>${li(plan.up, 8, "up")}` : ""}
      ${plan.down.length ? `<div class="mg-s"><b>${plan.down.length}</b> with fewer copies in Collectr (copies without a cost are removed first)</div>${li(plan.down, 8, "down")}` : ""}
      ${plainNew.length + ask.length ? `<div class="mg-s"><b>${plainNew.length + ask.length}</b> new card${plainNew.length + ask.length === 1 ? "" : "s"}</div>${li(plainNew.map((k) => plan.added[k]).map((x) => `${x.name}${x.num ? " " + x.num : ""}${x.qty > 1 ? " ×" + x.qty : ""}`), 5, "new")}` : ""}
      ${pick}
      ${sold}${zIgnored ? `<div class="mg-s mu" style="font-size:13px">${zIgnored} other card${zIgnored === 1 ? " is" : "s are"} at 0 in Collectr and not in Price Plot, so nothing changes for ${zIgnored === 1 ? "it" : "them"}.</div>` : ""}
      <div class="mg-s">What you paid is kept on <b>${plan.costKept}</b> entr${plan.costKept === 1 ? "y" : "ies"}${plan.costFilled ? `; Collectr's cost fills in <b>${plan.costFilled}</b> that had none` : ""}.</div>
      ${plan.onlyPP.length ? `<div class="mg-s"><b>${plan.onlyPP.length}</b> card${plan.onlyPP.length === 1 ? " is" : "s are"} in Price Plot but not in this Collectr import</div>${li(plan.onlyPP.map((x) => `${x.name}${x.num ? " " + x.num : ""} ×${x.qty}${x.cost > 0 ? " · paid " + money(x.cost) : ""}${x.pf ? " · " + x.pf : ""}`), 6, "pp")}
        <label class="mg-c"><input type="checkbox" id="mg-rm" ${rmOnly ? "checked" : ""}> Remove these from Price Plot (leave unticked to keep them)</label>` : ""}
      <div class="ppm-b"><button type="button" class="ppm-x primary" data-mg="go">Merge</button><button type="button" class="ppm-x plain" data-mg="no">Cancel</button></div></div>`;
    };
    const close = (v) => { removeEventListener("keydown", key); ov.remove(); done(v); }, key = (e) => { if (e.key === "Escape") close(null); };
    ov.addEventListener("toggle", (e) => { const d = e.target; if (d.dataset && d.dataset.mgk != null) { if (d.open) openLists.add(d.dataset.mgk); else openLists.delete(d.dataset.mgk); } }, true);
    ov.addEventListener("click", (e) => { const b = e.target.closest("[data-mg]"); if (b) close(b.dataset.mg === "go" ? { plan, removeOnly: rmOnly } : null); else if (e.target === ov) close(null); });
    ov.addEventListener("change", (e) => {
      const t = e.target;
      if (t.id === "mg-rm") { rmOnly = t.checked; return; }
      if (t.dataset.mgl != null) { const ri = +t.dataset.mgl, v = +t.value; if (v >= 0) links.set(ri, v); else links.delete(ri);
        const top = ov.querySelector(".ppm").scrollTop; plan = make(links); draw(); ov.querySelector(".ppm").scrollTop = top; }
    });
    draw(); addEventListener("keydown", key); document.body.appendChild(ov); ov.querySelector("[data-mg=go]").focus();
  });
}
const UNDO_KEY = "pp_portfolio_undo";
async function smartMerge(incoming, source, scopePfs, collectrPfs) {
  // the possible "Same as" cards for a Collectr row, worked out once from a plan with no choices made
  const base = planMerge(incoming, scopePfs, collectrPfs), candMap = new Map([...base.addedRi.map((ri, k) => [ri, base.cands[k]]), ...base.zeroRi.map((ri, k) => [ri, base.zcands[k]])]);
  const make = (links) => planMerge(incoming, scopePfs, collectrPfs, links);
  make.incoming = incoming; make.candsFor = (ri) => candMap.get(ri) || [];
  const ok = await mergeReview(make, source); if (!ok) return false;
  const plan = ok.plan;
  try { localStorage.setItem(UNDO_KEY, JSON.stringify({ at: Date.now(), source, P })); } catch {}
  const drop = ok.removeOnly ? new Set(plan.onlyPP) : null;
  P = { ...P, items: drop ? plan.items.filter((x) => !drop.has(x)) : plan.items };
  return true;
}
function undoImport() {
  let u = null; try { u = JSON.parse(localStorage.getItem(UNDO_KEY) || "null"); } catch {}
  if (!u || !u.P || !Array.isArray(u.P.items)) return toast("Nothing to undo");
  P = u.P; if (Array.isArray(u.TH)) { TH = u.TH; thSave(); } if (u.source === "trade edit" && u.TRD && Array.isArray(u.TRD.give)) { TRD = u.TRD; trSave(); }
  try { localStorage.removeItem(UNDO_KEY); } catch {} store(); snap(); render();
  toast(/^bulk/.test(u.source || "") ? "Undid the change" : ({ trade: "Undid the trade", "trade edit": "Undid the trade edit", revert: "Undid the revert", restore: "Undid the restore" })[u.source] || "Undid the last import");
}
const canUndo = () => { try { const u = JSON.parse(localStorage.getItem(UNDO_KEY) || "null"); return !!(u && Date.now() - u.at < 14 * 864e5); } catch { return false; } };
async function applyImport(how) {
  if (!pending) return;
  if (how === "replace") { try { localStorage.setItem(UNDO_KEY, JSON.stringify({ at: Date.now(), source: pending.file, P })); } catch {} P = { ...P, items: pending.items }; }
  else if (!(await smartMerge(pending.items, pending.file || "Collectr file"))) return;
  P.asOf = pending.asOf || today(); P.source = pending.file; store(); snap(P.asOf);
  status(`Imported ${pending.items.length.toLocaleString()} rows from ${pending.file}.`); pending = null; $("pfi").hidden = true; view = "all"; shown = PAGE; render(); fillPrices();
  toast("Import done", { label: "Undo", run: undoImport });
}

/* ---------- drawing ---------- */
const PFF_OPTS = {
  kind: [["", "Any kind"], ["raw", "Raw"], ["graded", "Graded"], ["sealed", "Sealed"]],
  cond: [["", "Any condition"], ...["Near Mint", "Lightly Played", "Moderately Played", "Heavily Played", "Damaged"].map((c) => [c, c])],
  lang: [["", "Any language"], ["en", "English"], ["jp", "Japanese"], ["other", "Other languages"]] };
const PFF_NAMES = { kind: "Kind", cond: "Condition", lang: "Language", set: "Set", vmin: "Value from", vmax: "Value to" };
// a card's language from its set, category or name (Collectr marks Japanese cards in the set or category)
const langOf = (x) => { const t = [x.set, x.cat, x.name].join(" "); return /japan|\(jp\)/i.test(t) ? "jp" : /chinese|korean|korea|china|\((?:cn|sc|tc|kr|de|fr|it|es|pt|th|id)\)|german|french|italian|spanish|portuguese|thai|indonesian/i.test(t) ? "other" : "en"; };
// One-time fix for Japanese, Chinese and other-language cards: their pictures used to fall back to English cards
// (pokemontcg.io), and non-Japanese ones could pick up an English TCGplayer product and price. TCGplayer sells no
// Chinese, Korean or European-language cards, so those lose any TCGplayer match; Japanese cards with an English
// card's picture look theirs up again (now only among TCGplayer's Japanese products).
(() => {
  try { if (localStorage.getItem("pp_langfix") === "1") return; } catch { return; }
  let n = 0;
  for (const x of P.items) {
    const l = langOf(x); if (l === "en") continue;
    const ptcg = /pokemontcg\.io/i.test(String(x.img || "") + String(x.big || ""));
    if (l === "other" && x.tcgId && x.src !== "collectr-link") { x.tcgId = null; if (/tcgplayer-cdn/i.test(String(x.img || ""))) { x.img = undefined; x.big = undefined; }
      if (x.mktV === 2 && x.mktSrc !== "collectr") { x.mkt = null; x.mktV = 0; } n++; }
    if (ptcg) { x.img = undefined; x.big = undefined; delete x.imgT; n++; }
  }
  if (n) store();
  try { localStorage.setItem("pp_langfix", "1"); } catch {}
})();
// One-time re-check for Japanese cards whose TCGplayer product was found automatically: the first Japanese matching
// went by card number alone, so a Charizard 006 could get another set's Charizard 006. Those are looked up again
// (now the set has to match too). Cards from a Collectr link, or picked by hand in search, scan or a pasted link, stay.
(() => {
  try { if (localStorage.getItem("pp_jpfix2") === "1") return; } catch { return; }
  let n = 0;
  for (const x of P.items) if (langOf(x) === "jp" && x.tcgId && !x.tcgSure && x.src !== "collectr-link" && !isGraded(x)) {
    delete x.tcgId; x.img = undefined; x.big = undefined; delete x.imgT;
    if (x.mktV === 2 && x.mktSrc !== "collectr" && !(x.ovr > 0)) { x.mktV = 0; x.pTry = 0; }
    n++;
  }
  if (n) store();
  try { localStorage.setItem("pp_jpfix2", "1"); } catch {}
})();
// …and Japanese cards that found no picture or TCGplayer product before then (like old cards with no number, "-")
// get looked up again now, instead of waiting days for the usual retry
(() => {
  try { if (localStorage.getItem("pp_jpfix5") === "1") return; } catch { return; }
  let n = 0;
  for (const x of P.items) if (langOf(x) === "jp" && !x.tcgId && !isGraded(x)) { if (!x.img) { x.img = undefined; delete x.imgT; } x.pTry = 0; delete x.pWhy; n++; }
  if (n) store();
  try { localStorage.setItem("pp_jpfix5", "1"); } catch {}
})();
// Chinese cards without a picture look for one once more (now from TCGdex, for the sets it can be matched to)
(() => {
  try { if (localStorage.getItem("pp_cnfix1") === "1") return; } catch { return; }
  let n = 0;
  for (const x of P.items) if (/chinese|china|\(cn\)/i.test([x.set, x.cat, x.name].join(" ")) && !x.img && !x.tcgId) { x.img = undefined; delete x.imgT; n++; }
  if (n) store();
  try { localStorage.setItem("pp_cnfix1", "1"); } catch {}
})();
// English cards that weren't found on TCGplayer get looked up once more (searches with "&" in them, and promo
// numbers like SM247, used to miss)
(() => {
  try { if (localStorage.getItem("pp_enfix1") === "1") return; } catch { return; }
  let n = 0;
  for (const x of P.items) if (langOf(x) === "en" && !x.tcgId && x.qty > 0 && !isGraded(x)) { if (!x.img) { x.img = undefined; delete x.imgT; } x.pTry = 0; delete x.pWhy; n++; }
  if (n) store();
  try { localStorage.setItem("pp_enfix1", "1"); } catch {}
})();
const pffOn = () => Object.entries(PFF).filter(([, v]) => v !== "" && v != null);
const pffLabel = (k, v) => k === "set" ? v : k === "vmin" ? `≥ ${money(+v)} each` : k === "vmax" ? `≤ ${money(+v)} each` : ((PFF_OPTS[k] || []).find((o) => o[0] === v) || [, v])[1];
const isSealedX = (x) => isSealed(x);
function pffOk(x) {
  const f = PFF, g = isGraded(x), u = unit(x);
  if (f.kind === "raw" && (g || isSealedX(x))) return false; if (f.kind === "graded" && !g) return false; if (f.kind === "sealed" && !isSealedX(x)) return false;
  if (f.cond && (g || (x.cond || "Near Mint") !== f.cond)) return false;
  if (f.lang && langOf(x) !== f.lang) return false;
  if (f.vmin !== undefined && f.vmin !== "" && !(u >= +f.vmin)) return false; if (f.vmax !== undefined && f.vmax !== "" && !(u <= +f.vmax)) return false;
  if (f.set && (x.set || "") !== f.set) return false;
  return true;
}
function pffSet(k, v) { if (v === "" || v == null) delete PFF[k]; else PFF[k] = v; try { localStorage.setItem("pp_pffilter", JSON.stringify(PFF)); } catch {} shown = PAGE; render(); }
function sortSelHTML() {
  return `<select id="pfo" aria-label="Sort">${[["value", "Total value: high to low"], ["low", "Total value: low to high"], ["unit", "Individual value: high to low"], ["unitlow", "Individual value: low to high"], ["gain", "Gain: high to low"], ["gainlow", "Gain: low to high"], ["gainpct", "Gain %: high to low"], ["added", "Date added: newest first"], ["addedold", "Date added: oldest first"], ["name", "Name"]].map(([k, l]) => `<option value="${k}" ${k === sortBy ? "selected" : ""}>${l}</option>`).join("")}</select>`;
}
function pffHTML(sortSel) {
  const on = pffOn(), sets = [...new Set(owned(P.items).map((x) => x.set).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const sel = (k) => `<label><span>${PFF_NAMES[k]}</span><select data-pff="${k}">${PFF_OPTS[k].map(([v, l]) => `<option value="${esc(v)}" ${v === (PFF[k] || "") ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>`;
  return `<div class="pf-tools"><button type="button" class="pill rf-b" data-pffo="1" aria-expanded="${pffOpen}">Filter${on.length ? ` · ${on.length}` : ""} ▾</button>${sortSel}</div>
  <div class="rf pf-rf">${on.map(([k, v]) => `<button type="button" class="pill rf-c" data-pffx="${k}" aria-label="Remove filter ${esc(pffLabel(k, v))}">${esc(pffLabel(k, v))} ✕</button>`).join("")}
  ${pffOpen ? `<div class="rf-p">${sel("kind")}${sel("lang")}
    <label><span>Value each from $</span><input data-pff="vmin" type="number" min="0" step="any" inputmode="decimal" value="${esc(PFF.vmin ?? "")}" placeholder="0"></label>
    <label><span>to $</span><input data-pff="vmax" type="number" min="0" step="any" inputmode="decimal" value="${esc(PFF.vmax ?? "")}" placeholder="Any"></label>
    ${sel("cond")}<label><span>Set</span><select data-pff="set"><option value="">Any set</option>${sets.map((t) => `<option ${t === PFF.set ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>
    <div class="rf-a">${on.length ? `<button type="button" class="cs-back" data-pffc="1">Clear all</button>` : ""}<button type="button" class="cs-back" data-pffo="1">Done</button></div></div>` : ""}</div>`;
}
// does a card match what's typed in a search box (every word, in any order)
const findOk = (x, q) => { const t = [x.name, x.set, x.num, x.var, x.grade, x.cond, x.rarity, x.cat, x.notes].join(" ").toLowerCase(); return q.toLowerCase().split(/\s+/).filter(Boolean).every((y) => t.includes(y)); };
function filtered() {
  let a = view === "watch" ? P.items.filter((x) => x.watch) : owned(P.items).filter((x) => view === "all" || (x.pf || "Unsorted") === view);
  if (pffOn().length) a = a.filter(pffOk);
  if (findTxt) a = a.filter((x) => findOk(x, findTxt));
  const v = (x) => unit(x) * (view === "watch" ? 1 : x.qty);
  const S = { value: (a, b) => v(b) - v(a), low: (a, b) => v(a) - v(b), unit: (a, b) => unit(b) - unit(a), unitlow: (a, b) => unit(a) - unit(b), name: (a, b) => a.name.localeCompare(b.name), added: (a, b) => String(b.added).localeCompare(String(a.added)),
    gain: (a, b) => (b.cost > 0 ? (unit(b) - b.cost) * b.qty : -1e9) - (a.cost > 0 ? (unit(a) - a.cost) * a.qty : -1e9),
    // cards without a cost go last in every gain sort
    gainlow: (a, b) => (a.cost > 0 ? (unit(a) - a.cost) * a.qty : 1e9) - (b.cost > 0 ? (unit(b) - b.cost) * b.qty : 1e9),
    gainpct: (a, b) => (b.cost > 0 ? unit(b) / b.cost : -1e9) - (a.cost > 0 ? unit(a) / a.cost : -1e9),
    addedold: (a, b) => String(a.added || "9999").localeCompare(String(b.added || "9999")) };
  return a.slice().sort(S[sortBy] || S.value);
}
/* The portfolio value chart. Three looks, picked with the buttons above it and remembered on this phone:
   Value (what the app always opens on: a stock-style line you can drag across), Breakdown and Trade History (market value against what
   you paid in, with buys, sells and trades marked). Breakdown (raw cards, graded cards and sealed products stacked).
   Each day keeps its total, what you'd paid and the raw/graded/sealed split (days saved before the split
   existed have the total only; what you'd paid then is rebuilt from each card's cost and the day it was added). */
const PC_KEY = "pp_pfchart";
let PC = (() => { try { return { mode: "line", range: "all", hl: "", pick: "", cols: {}, order: ["r", "g", "s"], ...JSON.parse(localStorage.getItem(PC_KEY) || "{}") }; } catch { return { mode: "line", range: "all", hl: "", pick: "", cols: {}, order: ["r", "g", "s"] }; } })();
PC.mode = "line"; // the app always opens on the Value chart
if (!Array.isArray(PC.order) || PC.order.slice().sort().join() !== "g,r,s") PC.order = ["r", "g", "s"]; if (!PC.cols || typeof PC.cols !== "object") PC.cols = {};
const pcSave = () => { try { localStorage.setItem(PC_KEY, JSON.stringify({ range: PC.range, cols: PC.cols, order: PC.order })); } catch {} };
// Breakdown colors (tap a box to pick one) and order (press, hold and drag a box), kept on this phone
const PC_SW = ["#F59E0B", "#5aa9e6", "#9b8afb", "#4ccf74", "#ff6b5e", "#f472b6", "#2dd4bf", "#9aa0a6"];
const pcC = (k) => (/^#[0-9a-f]{6}$/i.test(PC.cols[k] || "") ? PC.cols[k] : PC_COL[k]);
const PC_R = [["1d", "1D", 1], ["2d", "2D", 2], ["1w", "1W", 7], ["1m", "1M", 30], ["3m", "3M", 91], ["6m", "6M", 182], ["1y", "1Y", 365], ["all", "All", 0]];
const PC_COL = { r: "#F59E0B", g: "#5aa9e6", s: "#9b8afb" }, PC_NAME = { r: "Raw", g: "Graded", s: "Sealed" };
let pcNow = null; // what the drag readout needs: the points on screen and how to place them
function pcSplit(items) { const o = { r: 0, g: 0, s: 0 }; for (const x of items) { const v = unit(x) * x.qty; if (isSealed(x)) o.s += v; else if (isGraded(x)) o.g += v; else o.r += v; } return o; }
function pcRows() {
  return Object.entries(hist()).sort((a, b) => a[0].localeCompare(b[0])).map(([d, x]) => (typeof x === "number" ? { d, v: x } : { d, ...x }))
    .map((r) => ({ ...r, t: Date.parse(r.d + "T12:00:00") })).filter((r) => r.v >= 0 && !isNaN(r.t));
}
// what you'd paid in on a day, for days saved before that was kept: cards you still own, by the day they were added
/* What you'd put in by a day: the cost of cards you bought outside the trade analyzer (imported or added by hand,
   including ones since traded or sold away there), then each completed deal's cash: a buy adds the cash you paid, a
   sell takes off the cash you got, and a mixed trade adds or takes off the cash that changed hands. A card-for-card
   swap moves no money, so it doesn't move this line. */
const pcDay = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const pcKind = (r) => ((r.give || []).length && (r.get || []).length ? "Trade" : (r.get || []).length ? "Buy" : "Sell");
function pcPaidFn() {
  const deals = TH.filter((r) => r.st === "done"), fromDeal = new Set(deals.flatMap((r) => (r.get || []).map((c) => c.newId).filter(Boolean)));
  const base = []; // [day, cost, how many] for cards added outside the analyzer (search, scan, import, by hand): each counts as a buy
  for (const x of P.items) if (x.qty > 0 && !x.watch && !fromDeal.has(x.id)) base.push([x.added || "", x.cost > 0 ? x.cost * x.qty : 0, x.qty, { x, q: x.qty }]);
  for (const r of deals) for (const c of r.give || []) if (c.snap && c.took > 0 && !fromDeal.has(c.pid)) base.push([c.snap.added || "", c.snap.cost > 0 ? c.snap.cost * c.took : 0, c.took, { x: c.snap, q: c.took, gone: r }]);
  const cash = deals.map((r) => [pcDay(r.at), (+r.cashOut || 0) - (+r.cashIn || 0)]);
  const f = (d) => { let v = 0; for (const [a, c] of base) if (!a || a <= d) v += c; for (const [a, c] of cash) if (a <= d) v += c; return Math.round(v * 100) / 100; };
  // those cards as buy markers, one per day they were added
  const byDay = new Map(); for (const [a, c, n, it] of base) if (a) { const y = byDay.get(a) || { n: 0, c: 0, items: [] }; y.n += n; y.c += c; y.items.push(it); byDay.set(a, y); }
  f.adds = [...byDay].map(([d, y]) => ({ d, ...y }));
  return f;
}
const pcD = (t, y) => new Date(t).toLocaleDateString(undefined, y ? { month: "short", day: "numeric", year: "numeric" } : { month: "short", day: "numeric" });
const pcK = (v) => (Math.abs(v) >= 1e4 ? "$" + (v / 1e3).toFixed(0) + "k" : Math.abs(v) >= 1e3 ? "$" + (v / 1e3).toFixed(1).replace(/\.0$/, "") + "k" : "$" + Math.round(v));
function pcStep(span) { const raw = span / 4, p = Math.pow(10, Math.floor(Math.log10(raw || 1))), n = raw / p; return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * p; }
function chart() {
  const all = pcRows();
  if (all.length < 2) return `<div class="sm">Value history starts now. Each time you import fresh prices (or edit a card), today's total is added here as a point.</div>`;
  const R = PC_R.find((r) => r[0] === PC.range) || PC_R[5], from = R[2] ? Date.now() - R[2] * 864e5 : 0;
  let rows = all.filter((r) => r.t >= from); const before = all.filter((r) => r.t < from).pop();
  if (before) rows = [{ ...before, t: from, d: new Date(from).toISOString().slice(0, 10), carried: true }, ...rows];
  if (rows.length < 2) rows = all.slice(-2);
  const W = 360, H = 200, m = { l: 4, r: 42, t: 12, b: 22 }, t0 = rows[0].t, t1 = rows[rows.length - 1].t;
  const X = (t) => m.l + ((t - t0) / (t1 - t0 || 1)) * (W - m.l - m.r);
  const mode = PC.mode, first = rows[0].v, last = rows[rows.length - 1].v, ch = last - first, up = ch >= 0, col = `var(${up ? "--up" : "--dn"})`;
  const since = R[2] ? { "1d": "past day", "2d": "past 2 days", "1w": "past week", "1m": "past month", "3m": "past 3 months", "6m": "past 6 months", "1y": "past year" }[R[0]] : "since " + pcD(t0, true);
  const pcPaid = mode === "paid" ? pcPaidFn() : null;
  const paid = rows.map((r) => (pcPaid ? pcPaid(r.carried ? pcDay(r.t) : r.d) : 0));
  let ys = rows.map((r) => r.v); if (mode === "paid") ys = ys.concat(paid);
  let lo = Math.min(...ys), hi = Math.max(...ys); if (mode === "split") lo = 0;
  const pad = (hi - lo) * 0.12 || hi * 0.05 || 1; if (mode !== "split") lo = Math.max(0, lo - pad); hi += pad;
  const Y = (v) => m.t + (1 - (v - lo) / (hi - lo || 1)) * (H - m.t - m.b);
  const line = (vals) => "M" + rows.map((r, i) => `${X(r.t).toFixed(1)},${Y(vals[i]).toFixed(1)}`).join("L");
  const back = (vals) => rows.map((r, i) => [r, i]).reverse().map(([r, i]) => `L${X(r.t).toFixed(1)},${Y(vals[i]).toFixed(1)}`).join("");
  const step = pcStep(hi - lo); let grid = "";
  for (let g = Math.ceil(lo / step) * step; g <= hi; g += step) { const y = Y(g); grid += `<line x1="${m.l}" x2="${W - m.r + 4}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" class="pc-g"/><text x="${W - m.r + 8}" y="${(y + 4).toFixed(1)}" class="pc-t">${pcK(g)}</text>`; }
  const xl = [[t0, "start"], [(t0 + t1) / 2, "middle"], [t1, "end"]].map(([t, a]) => `<text x="${X(t).toFixed(1)}" y="${H - 6}" text-anchor="${a}" class="pc-t">${pcD(t)}</text>`).join("");
  const seg = `<div class="seg pc-mode" role="group" aria-label="Chart type">${[["line", "Value"], ["split", "Breakdown"], ["paid", "Trade History"]].map(([k, l]) => `<button type="button" data-pcm="${k}" aria-pressed="${mode === k}">${l}</button>`).join("")}</div>`;
  const pills = `<div class="seg pc-rng" role="group" aria-label="Time range">${PC_R.map(([k, l]) => `<button type="button" data-pcr="${k}" aria-pressed="${R[0] === k}">${l}</button>`).join("")}</div>`;
  const chg = (a, b) => `${a >= 0 ? "▲ +" : "▼ −"}${money(Math.abs(a))}${b ? ` (${a >= 0 ? "+" : "−"}${Math.abs((a / b) * 100).toFixed(1)}%)` : ""}`;
  let top = "", body = "", below = "";
  pcNow = { rows, X, Y, W, H, m, mode, paid };
  if (mode === "line") {
    top = `<div class="pc-ch" style="color:${col}">${chg(ch, first)} <span class="mu">${since}</span></div>`;
    body = `<defs><linearGradient id="pcga" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:${col};stop-opacity:.32"/><stop offset="1" style="stop-color:${col};stop-opacity:0"/></linearGradient></defs>${grid}
      <line x1="${m.l}" x2="${W - m.r}" y1="${Y(first).toFixed(1)}" y2="${Y(first).toFixed(1)}" class="pc-base"/>
      <path d="${line(ys)}L${X(t1).toFixed(1)},${H - m.b}L${X(t0).toFixed(1)},${H - m.b}Z" fill="url(#pcga)"/>
      <path d="${line(ys)}" fill="none" stroke="${col}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${X(t1).toFixed(1)}" cy="${Y(last).toFixed(1)}" r="4" fill="${col}"/>`;
    const vs = rows.map((r) => r.v); let rise = null; for (let i = 1; i < rows.length; i++) { const d = rows[i].v - rows[i - 1].v; if (rise == null || d > rise.d) rise = { d, t: rows[i].t }; }
    below = `<div class="pc-stats"><div><span>High</span><b>${money(Math.max(...vs))}</b></div><div><span>Low</span><b>${money(Math.min(...vs))}</b></div><div><span>Biggest rise</span><b style="color:var(--up)">${rise && rise.d > 0 ? "+" + money(rise.d) : "—"}</b>${rise && rise.d > 0 ? `<small class="mu">${pcD(rise.t)}</small>` : ""}</div></div>
      <p class="pc-n mu">Drag across the chart to see any day. The dotted line is where the range started.</p>`;
  } else if (mode === "paid") {
    const lp = paid[paid.length - 1], g = last - lp, gc = `var(${g >= 0 ? "--up" : "--dn"})`;
    const evs = [];
    for (const r of TH) if (r.st === "done" && r.at >= t0 - 864e5 && r.at <= t1 + 864e5) {
      const nin = (r.get || []).reduce((a, c) => a + trQ(c), 0), nout = (r.give || []).reduce((a, c) => a + trQ(c), 0), cash = (+r.cashOut || 0) - (+r.cashIn || 0), k = pcKind(r);
      const cards = (n) => n + " card" + (n === 1 ? "" : "s");
      const what = k === "Buy" ? `${cards(nin)} for ${money(Math.max(0, cash))}` : k === "Sell" ? `${cards(nout)} for ${money(Math.max(0, -cash))}`
        : [`${nin} in, ${nout} out`, cash ? (cash > 0 ? money(cash) + " paid" : money(-cash) + " received") : "no cash"].join(" · ");
      evs.push({ t: Math.min(t1, Math.max(t0, r.at)), at: r.at, k, what, id: r.id }); }
    for (const a of pcPaid.adds) { const t = Date.parse(a.d + "T12:00:00"); if (t >= t0 - 864e5 && t <= t1 + 864e5) evs.push({ t: Math.min(t1, Math.max(t0, t)), at: t, k: "Buy", what: `${a.n} card${a.n === 1 ? "" : "s"} added${a.c > 0 ? " for " + money(a.c) : ", no price paid"}`, add: a }); }
    // buys push money in (red, up), sells take it out (green, down), mixed trades amber
    const EV = { Buy: ["var(--dn)", "▲"], Sell: ["var(--up)", "▼"], Trade: ["#F59E0B", "◆"] };
    // each marker sits on the dotted Paid line, where the line is at that day
    const onPaid = (t) => { let i = rows.findIndex((r) => r.t >= t); if (i <= 0) return Y(paid[Math.max(0, i)]); const a = rows[i - 1], b = rows[i], f = (t - a.t) / (b.t - a.t || 1); return Y(paid[i - 1] + (paid[i] - paid[i - 1]) * f); };
    const mark = (e, i) => { const x = +X(e.t).toFixed(1), y = +onPaid(e.t).toFixed(1), c = EV[e.k][0];
      const d = e.k === "Buy" ? `M${x - 6},${y + 5}L${x + 6},${y + 5}L${x},${y - 6}Z` : e.k === "Sell" ? `M${x - 6},${y - 5}L${x + 6},${y - 5}L${x},${y + 6}Z` : `M${x},${y - 7}L${x + 6},${y}L${x},${y + 7}L${x - 6},${y}Z`;
      return `<path d="${d}" fill="${c}" stroke="var(--bg)" stroke-width="1.5" stroke-linejoin="round" class="pc-ev" data-pce="${i}"><title>${e.k} · ${pcD(e.at)}</title></path>`; };
    evs.sort((a, b) => b.at - a.at); pcNow.evs = evs;
    /* The shading between the lines comes in columns, one from each deal to the next: green after money went in
       (a buy, or a trade where you paid cash), red after money came out (a sell, or a trade where you got cash).
       A trade with no cash keeps the color before it; before the first deal it's gray. */
    const flows = [...TH.filter((r) => r.st === "done").map((r) => { const k = pcKind(r), c = (+r.cashOut || 0) - (+r.cashIn || 0); return { at: r.at, v: k === "Buy" ? 1 : k === "Sell" ? -1 : Math.sign(c) }; }),
      ...pcPaid.adds.map((a) => ({ at: Date.parse(a.d + "T12:00:00"), v: 1 }))].sort((a, b) => a.at - b.at);
    const fcol = (v) => (v > 0 ? "var(--up)" : v < 0 ? "var(--dn)" : "var(--mut)");
    let cur = 0; const cuts = [];
    for (const f of flows) { if (f.at <= t0) { if (f.v) cur = f.v; continue; } if (f.at > t1) break; if (f.v && f.v !== cur) { cuts.push([X(f.at), f.v]); cur = f.v; } }
    let lastV = 0; for (const f of flows) { if (f.at > t0) break; if (f.v) lastV = f.v; }
    const cols = []; let x0 = m.l, v0 = lastV; for (const [x, v] of cuts) { if (x > x0) cols.push([x0, x, v0]); x0 = x; v0 = v; } cols.push([x0, W - m.r, v0]);
    const gap = `${line(rows.map((r) => r.v))}${back(paid)}Z`, cid = "pcc" + Math.random().toString(36).slice(2, 7);
    const shade = cols.map(([a, b, v], i) => `<clipPath id="${cid}${i}"><rect x="${a.toFixed(1)}" y="0" width="${Math.max(0, b - a).toFixed(1)}" height="${H}"/></clipPath><path d="${gap}" clip-path="url(#${cid}${i})" fill="${fcol(v)}" fill-opacity=".2"/>`).join("");
    top = `<div class="pc-ch" style="color:${gc}">${g >= 0 ? "▲ +" : "▼ −"}${money(Math.abs(g))} ${g >= 0 ? "gain" : "loss"} <span class="mu">on ${money(lp)} paid${lp > 0 ? ` (${g >= 0 ? "+" : "−"}${Math.abs((g / lp) * 100).toFixed(1)}%)` : ""}</span></div>
      <div class="pc-lg"><span><i style="background:var(--up)"></i>Market value</span><span><i class="dash"></i>Paid</span><span><i style="background:var(--up);opacity:.35;height:10px;width:10px"></i>Buying</span><span><i style="background:var(--dn);opacity:.35;height:10px;width:10px"></i>Selling</span></div>`;
    body = `${grid}${shade}
      <path d="${line(paid)}" fill="none" stroke="#F7B84B" stroke-width="2" stroke-dasharray="5 4"/>
      <path d="${line(rows.map((r) => r.v))}" fill="none" stroke="var(--up)" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>
      ${evs.map(mark).join("")}`;
    // the newest deal shows; the arrow opens the rest (four at a time, scrolling for older ones). Tap a deal for its summary.
    const row = (e, i) => `<button type="button" data-pce="${i}"><span><b style="color:${EV[e.k][0]}">${EV[e.k][1]}</b> ${e.k} · ${pcD(e.at)}</span><span class="mu">${esc(e.what)}</span></button>`;
    below = evs.length ? `<div class="pc-evw"><div class="pc-evs${PC.evOpen ? " open" : ""}">${(PC.evOpen ? evs : evs.slice(0, 1)).map(row).join("")}</div>
      ${evs.length > 1 ? `<button type="button" class="pc-evt" data-pcx="1" aria-expanded="${!!PC.evOpen}" aria-label="${PC.evOpen ? "Show only the latest" : `Show all ${evs.length}`}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>` : ""}</div>` : "";
  } else {
    const now = pcSplit(owned(P.items)), hl = PC_NAME[PC.hl] ? PC.hl : "", on = (k) => !hl || hl === k, saved = all.filter((r) => r.r != null);
    // every day gets a split: its own when saved, otherwise its total split by the mix of the nearest saved day
    // (today's mix when no day has one yet). Those estimated days are shaded lighter and marked "est."
    const mixOf = (r) => { const tot = r.r + r.g + r.s; return tot > 0 ? { r: r.r / tot, g: r.g / tot, s: r.s / tot } : null; };
    const nowMix = mixOf(now) || { r: 1, g: 0, s: 0 };
    const split = rows.map((r) => {
      if (r.r != null) return { r: r.r, g: r.g, s: r.s, est: false };
      let nb = null; for (const y of saved) if (!nb || Math.abs(y.t - r.t) < Math.abs(nb.t - r.t)) nb = y;
      const mx = (nb && mixOf(nb)) || nowMix; return { r: r.v * mx.r, g: r.v * mx.g, s: r.v * mx.s, est: true };
    });
    pcNow.split = split;
    const pl = (idx, vals) => "M" + idx.map((i) => `${X(rows[i].t).toFixed(1)},${Y(vals[i]).toFixed(1)}`).join("L");
    const pb = (idx, vals) => idx.slice().reverse().map((i) => `L${X(rows[i].t).toFixed(1)},${Y(vals[i]).toFixed(1)}`).join("");
    const z = (idx) => `L${X(rows[idx[idx.length - 1]].t).toFixed(1)},${Y(0).toFixed(1)}L${X(rows[idx[0]].t).toFixed(1)},${Y(0).toFixed(1)}Z`;
    // the layers stack in the boxes' order read from the right: the last box is the bottom layer, the first is on top.
    // A part held down on the chart (hl) moves to the bottom at full strength, with the other two faded above it.
    const up = PC.order.slice().reverse(), O = hl ? [hl, ...up.filter((k) => k !== hl)] : up, c0 = split.map((x) => x[O[0]]), c1 = split.map((x, i) => c0[i] + x[O[1]]), c2 = split.map((x, i) => c1[i] + x[O[2]]);
    const fo = (k, op) => (hl && k !== hl ? ".12" : op);
    const layers = (idx, op) => `<path data-pcb="${O[0]}" d="${pl(idx, c0)}${z(idx)}" fill="${pcC(O[0])}" fill-opacity="${fo(O[0], op)}"/><path data-pcb="${O[1]}" d="${pl(idx, c1)}${pb(idx, c0)}Z" fill="${pcC(O[1])}" fill-opacity="${fo(O[1], op)}"/><path data-pcb="${O[2]}" d="${pl(idx, c2)}${pb(idx, c1)}Z" fill="${pcC(O[2])}" fill-opacity="${fo(O[2], op)}"/>`;
    // all days lightly, then the stretches of saved days at full strength on top
    const runs = []; let run = [];
    split.forEach((x, i) => { if (!x.est) run.push(i); else { if (run.length >= 2) runs.push(run); run = []; } }); if (run.length >= 2) runs.push(run);
    const anyEst = split.some((x) => x.est);
    const bands = layers(rows.map((_, i) => i), anyEst ? ".38" : ".85") + runs.map((r) => layers(r, ".85")).join("");
    const fromS = split[0];
    top = `<div class="pc-ch" style="color:${col}">${chg(ch, first)} <span class="mu">${since}</span></div>`;
    body = `${grid}${bands}${hl ? `<path d="${line(c0)}" fill="none" stroke="${pcC(hl)}" stroke-width="2" stroke-linejoin="round"/>` : `<path d="${line(rows.map((r) => r.v))}" fill="none" stroke="${col}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>`}`;
    const pk = PC.pick && PC_NAME[PC.pick] ? PC.pick : "";
    below = `<div class="pc-chips">${PC.order.map((k) => { const a = fromS && fromS[k] > 0 ? ((now[k] - fromS[k]) / fromS[k]) * 100 : null;
      return `<button type="button" data-pcs="${k}" aria-expanded="${pk === k}" aria-label="${PC_NAME[k]}: change its color, or press and hold to move it" class="${on(k) ? "" : "off"}${pk === k ? " pk" : ""}"><span><i style="background:${pcC(k)}"></i>${PC_NAME[k]}</span><b>${money(now[k])}</b>${a != null ? `<small style="color:var(${a >= 0 ? "--up" : "--dn"})">${a >= 0 ? "+" : "−"}${Math.abs(a).toFixed(1)}%</small>` : ""}</button>`; }).join("")}</div>
      ${pk ? `<div class="pc-pick"><div class="pc-pkh"><b>${PC_NAME[pk]} color</b><button type="button" class="pill sm2" data-pcpx="1">Done</button></div>
        <div class="pc-sw" role="group" aria-label="${PC_NAME[pk]} color">${PC_SW.map((c) => `<button type="button" data-pcc="${c}" aria-label="${c}" aria-pressed="${pcC(pk).toLowerCase() === c.toLowerCase()}" style="background:${c}"></button>`).join("")}<label class="pc-cu" title="Any color"><span class="vh">Any color</span><input type="color" data-pccu="1" value="${pcC(pk)}"></label></div>
        ${PC.cols[pk] ? `<div class="pc-pka"><button type="button" class="pill sm2" data-pcrs="1">Reset color</button></div>` : ""}</div>` : ""}`;
  }
  return `${seg}${top}<div class="pc-w"><svg class="pc-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Portfolio value ${since}: ${money(first)} to ${money(last)}">${body}${xl}
    <g class="pc-hov" style="display:none"><line class="pc-x" y1="${m.t}" y2="${H - m.b}"/><circle class="pc-dot" r="5"/></g></svg><div class="pc-tip" hidden></div></div>${pills}${below}`;
}
/* ---------- gain and loss: tap the green or red number under the portfolio total ----------
   Every card with a price paid (in the portfolio you're looking at), what it cost against what it's worth now: a bar of
   gains against losses, three graphs (Breakdown over time, Tiles, Cost vs. Market) and the cards themselves. */
const GL_KEY = "pp_gl", GLH_KEY = "pp_gl_hist";
let GL = { open: false, d: { z: 1, x: 0, y: 0 }, mode: "split", range: "all", f: "all", q: "", sel: null, pin: null, hl: "", n: 50, y: 0 };
try { const g = localStorage.getItem(GL_KEY); if (["split", "tiles", "dots"].includes(g)) GL.mode = g; } catch {}
const glCounts = (x) => x.qty > 0 && x.cost > 0;
const glKind = (x) => (isSealed(x) ? "s" : isGraded(x) ? "g" : "r");
const glOf = (x) => (unit(x) - x.cost) * x.qty;
const glSum = (a) => { const o = { r: 0, g: 0, s: 0, c: 0, cr: 0, cg: 0, cs: 0 }; for (const x of a) { const k = glKind(x), c = x.cost * x.qty; o[k] += unit(x) * x.qty; o.c += c; o["c" + k] += c; } for (const k in o) o[k] = Math.round(o[k] * 100) / 100; return o; };
const glHist = () => { try { const h = JSON.parse(localStorage.getItem(GLH_KEY) || "null"); return h && h.d ? h : null; } catch { return null; } };
/* Each day keeps what the cards with a price paid were worth (raw, graded, sealed) and what they cost (in all, and for each type). Days before this
   was kept are filled in once, from when each card you have was added, at that day's prices (e: 1, drawn lighter). */
// cards by the day each was added, at their prices now: one point on that day and one the day before, up to `day`
function glBuilt(a, day) {
  const out = {}, prev = (d) => { const t = new Date(d + "T12:00:00"); t.setDate(t.getDate() - 1); return pcDay(t); };
  for (const d of new Set(a.map((x) => x.added).filter((d) => /^\d{4}-\d\d-\d\d$/.test(d || "") && d < day))) for (const y of [prev(d), d]) out[y] = { ...glSum(a.filter((x) => !x.added || x.added <= y)), e: 1 };
  return out;
}
function glSave(day) {
  const a = P.items.filter(glCounts); let h = glHist(); if (!h && !a.length) return;
  if (!h) { h = { from: day, d: {} };
    h.d = glBuilt(a, day); for (const k in h.d) if (!h.d[k].c) delete h.d[k]; }
  // days saved before the cost was kept for each type: worked out from the cards you'd added by then
  for (const [d, y] of Object.entries(h.d)) if (y.cr == null) { const b = glSum(a.filter((x) => !x.added || x.added <= d)); y.cr = b.cr; y.cg = b.cg; y.cs = b.cs; }
  h.d[day] = glSum(a); try { localStorage.setItem(GLH_KEY, JSON.stringify(h)); } catch {}
}
// the cards the graphs are about: the ones selected on this page, or the one tapped in the list (GL.pin)
const glPicked = () => (selMode ? (selIds.size ? glCards().filter((x) => selIds.has(x.id)) : []) : GL.pin ? glCards().filter((x) => x.id === GL.pin) : []);
const glCards = () => owned(P.items).filter((x) => x.cost > 0 && (view === "all" || view === "watch" || (x.pf || "Unsorted") === view));
// the cards listed under the graph, for the All / Up / Down picked and what's typed in the search box
const glList = () => glCards().filter((x) => (GL.f === "up" ? glOf(x) >= 0.005 : GL.f === "dn" ? glOf(x) <= -0.005 : true) && (!GL.q.trim() || findOk(x, GL.q))).sort((a, b) => (GL.f === "dn" ? glOf(a) - glOf(b) : glOf(b) - glOf(a)));
const selList = () => (GL.open ? glList() : filtered()); // what "Select all" covers
const glCol = (v) => `var(${v >= 0 ? "--up" : "--dn"})`;
const glAmt = (v) => `${v >= 0 ? "+" : "−"}${money(Math.abs(v))}`;
const glPaid = (x) => `${x.qty > 1 ? x.qty + " × " : ""}${money(x.cost)} paid → ${x.mkt == null && !(x.ovr > 0) ? "no price yet, counts as $0" : money(unit(x))}`;
function glSplitChart(cards, picked) {
  // selected cards: there's no saved daily price for a single card, so they're drawn from the day each was added
  const y = new Date(); y.setDate(y.getDate() - 1); if (picked) cards = picked;
  const h = glHist(), td = today(), yd = pcDay(y), days = picked ? { [yd]: { ...glSum(cards.filter((x) => !x.added || x.added <= yd)), e: 1 }, ...glBuilt(cards, td), [td]: glSum(cards) } : { ...(h ? h.d : {}), [td]: glSum(cards) };
  let all = Object.entries(days).filter(([d]) => d <= td).sort((a, b) => a[0].localeCompare(b[0])).map(([d, x]) => ({ d, ...x, v: x.r + x.g + x.s, t: Date.parse(d + "T12:00:00") })).filter((r) => r.t > 0);
  if (all.length < 2) return `<div class="sm">This graph starts today. Each day your prices update, another point is added.</div>`;
  const R = PC_R.find((r) => r[0] === GL.range) || PC_R[PC_R.length - 1], from = R[2] ? Date.now() - R[2] * 864e5 : 0;
  let rows = all.filter((r) => r.t >= from); const before = all.filter((r) => r.t < from).pop();
  if (before) rows = [{ ...before, t: from, carried: true }, ...rows]; if (rows.length < 2) rows = all.slice(-2);
  // one type picked: the graph, its scale, the paid line and the drag readout are all that type's
  const hl = PC_NAME[GL.hl] && cards.some((x) => glKind(x) === GL.hl) ? GL.hl : ""; if (hl) rows = rows.map((r) => ({ ...r, v: r[hl], c: r["c" + hl] || 0 }));
  const W = 360, H = 200, m = { l: 4, r: 42, t: 12, b: 22 }, t0 = rows[0].t, t1 = rows[rows.length - 1].t, hi = Math.max(1, ...rows.map((r) => Math.max(r.v, r.c))) * 1.12;
  const X = (t) => m.l + ((t - t0) / (t1 - t0 || 1)) * (W - m.l - m.r), Y = (v) => m.t + (1 - v / hi) * (H - m.t - m.b), pt = (r, v) => `${X(r.t).toFixed(1)},${Y(v).toFixed(1)}`;
  const step = pcStep(hi); let grid = ""; for (let g = 0; g <= hi; g += step) grid += `<line x1="${m.l}" x2="${W - m.r + 4}" y1="${Y(g).toFixed(1)}" y2="${Y(g).toFixed(1)}" class="pc-g"/><text x="${W - m.r + 8}" y="${(Y(g) + 4).toFixed(1)}" class="pc-t">${pcK(g)}</text>`;
  const O = hl ? [hl] : PC.order.slice().reverse();
  const at = (r, n) => O.slice(0, n).reduce((a, k) => a + r[k], 0);
  const layers = (a, op) => O.map((k, n) => `<path d="M${a.map((r) => pt(r, at(r, n + 1))).join("L")}L${a.slice().reverse().map((r) => pt(r, at(r, n))).join("L")}Z" fill="${pcC(k)}" fill-opacity="${op}"/>`).join("");
  // filled-in days lightly, saved days at full strength (the first saved day joins the two)
  const i = rows.findIndex((r) => !r.e), A = rows.slice(0, i + 1), B = rows.slice(i), last = rows[rows.length - 1], col = glCol(last.v - last.c);
  pcNow = { rows, X, Y, W, H, m, mode: "gl", paid: rows.map((r) => r.c) };
  const now = {}; for (const k of PC.order) { const c = cards.filter((x) => glKind(x) === k); now[k] = { v: c.reduce((a, x) => a + unit(x) * x.qty, 0), g: c.reduce((a, x) => a + glOf(x), 0), n: c.length }; }
  return `<div class="pc-lg"><span><i style="background:${col}"></i>${hl ? (picked ? "Selected " + PC_NAME[hl].toLowerCase() : PC_NAME[hl]) + " worth" : picked ? "Selected worth" : "Worth"}</span><span><i class="dash" style="border-color:var(--fg)"></i>${hl ? (picked ? "Selected " + PC_NAME[hl].toLowerCase() : PC_NAME[hl]) + " paid" : picked ? "Selected paid" : "Paid"}</span></div>
    <div class="pc-w"><svg class="pc-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${hl ? PC_NAME[hl] + " cards" : "Cards"} with a price paid: worth ${money(last.v)}, paid ${money(last.c)}">${grid}${A.length > 1 ? layers(A, ".38") : ""}${B.length > 1 ? layers(B, ".85") : ""}
      <path d="M${rows.map((r) => pt(r, r.v)).join("L")}" fill="none" stroke="${col}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>
      <path d="M${rows.map((r) => pt(r, r.c)).join("L")}" fill="none" stroke="var(--fg)" stroke-width="1.8" stroke-dasharray="5 4"/>
      ${[[t0, "start"], [(t0 + t1) / 2, "middle"], [t1, "end"]].map(([t, a]) => `<text x="${X(t).toFixed(1)}" y="${H - 6}" text-anchor="${a}" class="pc-t">${pcD(t)}</text>`).join("")}
      <g class="pc-hov" style="display:none"><line class="pc-x" y1="${m.t}" y2="${H - m.b}"/><circle class="pc-dot" r="5"/></g></svg><div class="pc-tip" hidden></div></div>
    <div class="seg pc-rng" role="group" aria-label="Time range">${PC_R.map(([k, l]) => `<button type="button" data-gl="range:${k}" aria-pressed="${R[0] === k}">${l}</button>`).join("")}</div>
    <div class="pc-chips">${PC.order.map((k) => `<button type="button" data-gl="hl:${k}" ${now[k].n ? "" : "disabled"} aria-pressed="${hl === k}" class="${hl && hl !== k ? "off" : ""}"><span><i style="background:${pcC(k)}"></i>${PC_NAME[k]}</span><b>${money(now[k].v)}</b>${now[k].n ? `<small style="color:${glCol(now[k].g)}">${glAmt(now[k].g)}</small>` : ""}</button>`).join("")}</div>
    ${hl ? `<p class="pc-n mu">Showing ${PC_NAME[hl].toLowerCase()} only. Tap ${PC_NAME[hl]} again to see everything.</p>` : ""}
    ${picked && !selMode ? `<p class="pc-n mu">This card from the day it was added, at today's price.</p>${glPick(cards, "")}` : picked ? `<p class="pc-n mu">Your ${cards.length} selected card${cards.length === 1 ? "" : "s"}, from the day each was added, at today's prices.</p>` : A.length > 1 ? `<p class="pc-n mu">Saved daily since ${pcD(Date.parse(h.from + "T12:00:00"), true)}. The lighter part before that is the cards you'd added by then, at that day's prices.</p>` : ""}`;
}
// rectangles filling w × h, each sized by its value (largest first), kept as square as they can be
function glSquares(list, x, y, w, h) {
  const out = [], tot = list.reduce((a, z) => a + z.v, 0); let q = list.map((z) => ({ ...z, a: (z.v / tot) * w * h }));
  const worst = (row, side) => { const s = row.reduce((a, z) => a + z.a, 0); return Math.max(...row.map((z) => Math.max((side * side * z.a) / (s * s), (s * s) / (side * side * z.a)))); };
  while (q.length) {
    const side = Math.min(w, h), row = [q.shift()]; while (q.length && worst([...row, q[0]], side) <= worst(row, side)) row.push(q.shift());
    const t = row.reduce((a, z) => a + z.a, 0) / side; let p = 0;
    for (const z of row) { const l = z.a / t; out.push(w >= h ? { ...z, px: x, y: y + p, w: t, h: l } : { ...z, px: x + p, y, w: l, h: t }); p += l; }
    if (w >= h) { x += t; w -= t; } else { y += t; h -= t; }
  }
  return out;
}
// Opens on the top movers; All shows every card that's up or down, its tile's area exactly in proportion to the dollars it has changed (green up, red down,
// biggest first). Every tile holds its name and amount, sized to fit it. Pinch to zoom: everything scales together, like
// a photo, so the smallest tiles' words become readable. The zoomed map scrolls.
const GL_TH = 580;
const glPen = document.createElement("canvas").getContext("2d"), glWd = new Map();
const glEm = (t, b) => { const k = (b ? "b" : "n") + t; let v = glWd.get(k); if (v == null) { glPen.font = `${b ? "bold " : ""}100px "Helvetica Neue",Helvetica,Arial,sans-serif`; v = (glPen.measureText(t).width / 100) * 1.06; if (glWd.size > 8000) glWd.clear(); glWd.set(k, v); } return v; }; // a text's width, in ems
// how many lines a name takes at font size f in a box w wide; 0 when its longest word doesn't fit
function glLines(words, w, f) { let n = 1, x = 0; const sp = 0.28; for (const t of words) { const l = glEm(t, true); if (l * f > w) return 0; if (x && (x + sp + l) * f > w) { n++; x = l; } else x += (x ? sp : 0) + l; } return n; }
// the largest size that shows the whole name and the amount; in a small tile with a long name, a readable size cut short
function glType(name, amt, w, h) {
  const words = name.split(/\s+/).filter(Boolean), aw = glEm(amt), LH = 1.2; let lo = 0, hi = Math.min(20, w / aw, h / (LH * 2)), top = hi, n = 1;
  const ok = (f) => { const k = glLines(words, w, f); return k && (k + 1) * LH * f <= h ? k : 0; };
  for (let i = 0; i < 12; i++) { const f = i ? (lo + hi) / 2 : hi, k = ok(f); if (k) { lo = f; n = k; if (!i) break; } else hi = f; }
  const cut = Math.min(8, top, w / 4.6); if (cut > lo) return { f: cut, n: Math.max(1, Math.floor(h / (LH * cut) + 0.01) - 1) };
  return { f: lo, n };
}
// one tile in a W × H map; pass back its text size through `t`
function glTile(z, W, H, on, t = {}) {
  const amt = (z.g > 0 ? "+" : "−") + "$" + (z.v < 10 ? z.v.toFixed(2) : Math.round(z.v).toLocaleString()), pad = Math.min(6, z.w * 0.06, z.h * 0.06); Object.assign(t, glType(z.x.name, amt, z.w - pad * 2, z.h - pad * 2));
  return `<button type="button" class="gl-t ${z.g > 0 ? "gu" : "gd"}${on.size ? (on.has(z.x.id) ? " sel" : " dim") : GL.sel === z.x.id ? " sel" : ""}" style="left:${((z.px / W) * 100).toFixed(4)}%;top:${((z.y / H) * 100).toFixed(4)}%;width:${((z.w / W) * 100).toFixed(4)}%;height:${((z.h / H) * 100).toFixed(4)}%;--p:${pad.toFixed(3)}px;--f:${t.f.toFixed(3)}px" data-gl="sel:${z.x.id}" aria-label="${esc(z.x.name)} ${amt}"><b style="-webkit-line-clamp:${t.n}">${esc(z.x.name)}</b><span>${amt}</span></button>`;
}
function glTiles(cards, picked) {
  const on = new Set((picked || []).map((x) => x.id)), W = 360, a = cards.map((x) => ({ x, g: glOf(x), v: Math.abs(glOf(x)) })).filter((z) => z.v >= 0.005).sort((p, q) => q.v - p.v);
  if (!a.length) return `<div class="sm">No card has gained or lost anything yet.</div>`;
  const head = `<div class="gl-th"><div class="pc-lg"><span><i style="background:#1a7f37;height:10px;width:10px"></i>Profit</span><span><i style="background:#c9281d;height:10px;width:10px"></i>Loss</span></div>
      <div class="seg gl-ta" role="group" aria-label="Which cards"><button type="button" data-gl="all:" aria-pressed="${!GL.all}">Top</button><button type="button" data-gl="all:1" aria-pressed="${!!GL.all}">All ${a.length.toLocaleString()}</button></div></div>`;
  if (!GL.all) {
    // the biggest gains over the biggest losses, each side to its own scale. Selected cards always get a tile (as many
    // as there's room for), taking the place of the smallest others
    const H = 390, top = (l, n) => l.sort((p, q) => on.has(q.x.id) - on.has(p.x.id) || q.v - p.v).slice(0, n).sort((p, q) => q.v - p.v), U = top(a.filter((z) => z.g > 0), 12), D = top(a.filter((z) => z.g < 0), 8), sum = (l) => l.reduce((s, z) => s + z.v, 0), u = sum(U), d = sum(D);
    const need = (n) => (n > 4 ? 104 : 60), hu = !d ? H : !u ? 0 : Math.round(Math.min(H - 4 - need(D.length), Math.max(need(U.length), ((H - 4) * u) / (u + d))));
    const put = (l, y, h) => (l.length ? glSquares(l, 0, y, W, h).map((z) => glTile(z, W, H, on)).join("") : ""), n = [...U, ...D].filter((z) => on.has(z.x.id)).length, many = (l, w, e) => l.length && `${l.length} biggest ${w}${l.length > 1 ? e : ""}`;
    const note = on.size && !selMode ? (n ? "" : "This card hasn't gained or lost anything, so it has no tile.") : on.size ? (n < on.size ? `Showing ${n} of your ${on.size} selected cards. Tap All to see the rest.` : "") : `Your ${[many(U, "gain", "s"), many(D, "loss", "es")].filter(Boolean).join(" and ")}. Tap All to see every card.`;
    return `${head}<div class="gl-tl gl-t1" style="height:${H}px;--z:1">${put(U, 0, hu)}${put(D, u ? hu + 4 : 0, u ? H - hu - 4 : H)}</div>${on.size ? (note ? `<p class="pc-n mu">${note}</p>` : "") + (selMode ? "" : glPick(cards, "")) : glPick(cards, note)}`;
  }
  const H = GL_TH; let least = 20;
  const body = glSquares(a, 0, 0, W, H).map((z) => { const t = {}, h = glTile(z, W, H, on, t); least = Math.min(least, t.f); return h; }).join("");
  GL.zm = Math.max(6, Math.min(30, 11 / least)); GL.z = Math.min(GL.z || 1, GL.zm); // far enough in to read the smallest tile
  return `${head}<div class="gl-tw"><div class="gl-tv" style="height:${H}px"><div class="gl-tl" style="width:${GL.z * 100}%;height:${H * GL.z}px;--z:${GL.z}">${body}</div></div>
      <button type="button" class="pill sm2 gl-rz" data-gl="zoom:1"${GL.z > 1.01 ? "" : " hidden"}>Reset zoom</button></div>${on.size ? (selMode ? "" : glPick(cards, "")) : glPick(cards, "Tile size is the dollar change. Pinch to zoom in")}`;
}
// the zoomed map stays where you scrolled it when the page redraws
document.addEventListener("scroll", (e) => { const t = e.target; if (t.classList && t.classList.contains("gl-tv") && t.isConnected && !t.pinch) { GL.sx = t.scrollLeft; GL.sy = t.scrollTop; } }, true);
function glTileAt() { const q = document.querySelector(".gl-sv"); if (q && !q.ready) { q.ready = true; glDotPinch(q); }
  const t = document.querySelector(".gl-tv"); if (!t) return; t.scrollLeft = GL.sx || 0; t.scrollTop = GL.sy || 0; if (!t.ready) { t.ready = true; glPinch(t); } }
// set the zoom for good: sizes and words are laid out again, so they're sharp
function glZoomTo(t, z, sx, sy) {
  const m = t.firstElementChild, lim = (v, n) => Math.max(0, Math.min(n, v)); z = lim(z, GL.zm); if (z < 1.02) z = 1;
  m.style.transform = ""; m.style.willChange = ""; m.style.width = z * 100 + "%"; m.style.height = GL_TH * z + "px"; m.style.setProperty("--z", z);
  GL.z = z; t.scrollLeft = GL.sx = lim(sx, t.clientWidth * (z - 1)); t.scrollTop = GL.sy = lim(sy, t.clientHeight * (z - 1));
  const b = t.parentNode.querySelector(".gl-rz"); if (b) b.hidden = z <= 1.01;
}
function glPinch(t) {
  const m = t.firstElementChild; let p = null, raf = 0;
  const two = (e) => { const r = t.getBoundingClientRect(), [a, b] = e.touches; return { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1, x: (a.clientX + b.clientX) / 2 - r.left, y: (a.clientY + b.clientY) / 2 - r.top }; };
  // while the fingers move, the map is only stretched (smooth); it's laid out again when they lift
  const draw = () => { raf = 0; if (!p) return; const lim = (v, n) => Math.max(0, Math.min(n, v)), k = p.z / p.z0;
    p.sx = lim(p.u * p.z - p.x, t.clientWidth * (p.z - 1)); p.sy = lim(p.v * p.z - p.y, t.clientHeight * (p.z - 1)); m.style.transform = `translate(${p.l0 - p.sx}px,${p.t0 - p.sy}px) scale(${k})`; };
  const end = () => { if (!p) return; cancelAnimationFrame(raf); raf = 0; draw(); const q = p; p = null; glZoomTo(t, q.z, q.sx, q.sy); t.pinch = false; };
  t.addEventListener("touchstart", (e) => { if (e.touches.length !== 2) return end(); e.preventDefault(); const q = two(e), z0 = GL.z || 1; t.pinch = true; m.style.transformOrigin = "0 0"; m.style.willChange = "transform";
    p = { d0: q.d, z0, z: z0, x: q.x, y: q.y, l0: t.scrollLeft, t0: t.scrollTop, u: (t.scrollLeft + q.x) / z0, v: (t.scrollTop + q.y) / z0, sx: t.scrollLeft, sy: t.scrollTop }; }, { passive: false });
  t.addEventListener("touchmove", (e) => { if (!p || e.touches.length < 2) return; e.preventDefault(); const q = two(e); p.z = Math.max(1, Math.min(GL.zm, p.z0 * (q.d / p.d0))); p.x = q.x; p.y = q.y; if (!raf) raf = requestAnimationFrame(draw); }, { passive: false });
  t.addEventListener("touchend", end); t.addEventListener("touchcancel", end);
  for (const k of ["gesturestart", "gesturechange"]) t.addEventListener(k, (e) => e.preventDefault()); // Safari's own page zoom
  // a trackpad pinch on a computer (or Ctrl and the wheel)
  t.addEventListener("wheel", (e) => { if (!e.ctrlKey) return; e.preventDefault(); const r = t.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, z0 = GL.z || 1, z = Math.max(1, Math.min(GL.zm, z0 * Math.exp(-e.deltaY * 0.01))); glZoomTo(t, z, ((t.scrollLeft + x) / z0) * z - x, ((t.scrollTop + y) / z0) * z - y); }, { passive: false });
}
/* Cost vs. Market. Pinch to zoom: the dollar scales change and the dots stay a tappable size. GL.d is the view: z how far
   in, x and y how far along (in graph widths and heights). */
const GD = { W: 360, H: 320, l: 46, r: 8, t: 10, b: 38, max: 40 }; GD.w = GD.W - GD.l - GD.r; GD.h = GD.H - GD.t - GD.b;
// round dollar amounts between two prices, far enough apart to read
function glTicks(v0, v1, at, gap) {
  const c = []; if (v0 <= 0) c.push(0);
  if (v1 > v0 * 4) { for (let e = 0.01; e <= v1; e *= 10) for (const k of [1, 2.5, 5]) { const v = +(k * e).toFixed(3); if (v >= v0 && v <= v1 && +v.toFixed(2) === v) c.push(v); } }
  else { const st = Math.max(0.01, pcStep(v1 - v0)); for (let v = Math.ceil(v0 / st) * st; v <= v1; v += st) c.push(+v.toFixed(2)); }
  const out = []; for (const v of c) if (!out.length || Math.abs(at(v) - at(out[out.length - 1])) >= gap) out.push(v); return out;
}
function glDotsSVG(cards, picked) {
  const on = new Set((picked || []).map((x) => x.id)), { W, H, l, r, t, b, w, h } = GD, d = GL.d;
  const pts = cards.map((x) => ({ x, p: x.cost * x.qty, n: unit(x) * x.qty })), mx = Math.max(1, ...pts.map((z) => Math.max(z.p, z.n))) * 1.08;
  // both scales squeeze high prices the same way, so cheap cards spread out and the break-even line stays straight
  const f = (v) => Math.sqrt(v / mx) * d.z, X = (v) => l + (f(v) - d.x) * w, Y = (v) => H - b - (f(v) - d.y) * h, val = (q) => Math.pow(Math.max(0, q) / d.z, 2) * mx;
  const tk = (v) => (v >= 1e4 ? "$" + +(v / 1e3).toFixed(1) + "k" : "$" + (v % 1 ? v.toFixed(2) : v.toLocaleString()));
  const tx = glTicks(val(d.x), val(d.x + 1), X, 46), ty = glTicks(val(d.y), val(d.y + 1), Y, 30);
  // the break-even line, where it crosses the view, with its name running along underneath
  const a0 = Math.max(d.x, d.y), a1 = Math.min(d.x + 1, d.y + 1), P = (q) => [l + (q - d.x) * w, H - b - (q - d.y) * h], A = P(0), B = P(d.z), ang = Math.atan2(h, w), m = P(a0 + (a1 - a0) * 0.74), bx = m[0] + Math.sin(ang) * 14, by = m[1] + Math.cos(ang) * 14;
  const hi = (z) => (on.size ? on.has(z.x.id) : z.x.id === GL.sel), grow = Math.min(2, Math.log2(d.z) * 0.7), small = (pts.length > 80 ? 4 : 6) + grow, big = (on.size > 12 ? 6 : 8) + grow / 2;
  const dot = (z) => `<circle data-id="${z.x.id}" cx="${X(z.p).toFixed(1)}" cy="${Y(z.n).toFixed(1)}" r="${(hi(z) ? big : small).toFixed(1)}" fill="${glCol(z.n - z.p)}" stroke="${hi(z) ? "#F59E0B" : "var(--bg)"}" stroke-width="${hi(z) ? 3 : 1.5}"${on.size && !hi(z) ? ' opacity=".22"' : ""}/>`;
  const seen = pts.filter((z) => { const q = X(z.p), y = Y(z.n); return q >= l - 1 && q <= W - r + 1 && y >= t - 1 && y <= H - b + 1; });
  return `<clipPath id="gl-cp"><rect x="${l}" y="${t}" width="${w}" height="${h}"/></clipPath>
      <g clip-path="url(#gl-cp)"><polygon points="${A} ${B} ${A[0]},${B[1]}" fill="var(--up)" fill-opacity=".08"/><polygon points="${A} ${B} ${B[0]},${A[1]}" fill="var(--dn)" fill-opacity=".07"/></g>
      ${ty.map((v) => `<line x1="${l}" x2="${W - r}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" class="pc-g"/><text x="${l - 6}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end" class="pc-t">${tk(v)}</text>`).join("")}
      ${tx.map((v) => `<text x="${X(v).toFixed(1)}" y="${H - b + 15}" text-anchor="middle" class="pc-t">${tk(v)}</text>`).join("")}
      <g clip-path="url(#gl-cp)"><line x1="${A[0]}" y1="${A[1]}" x2="${B[0]}" y2="${B[1]}" stroke="var(--mut)" stroke-width="1.5" stroke-dasharray="5 4"/></g>
      ${d.y + 1 > d.x + 0.3 ? `<text x="${l + 8}" y="${t + 16}" class="gl-tx" fill="var(--up)">Profit</text>` : ""}${d.y < d.x + 0.7 ? `<text x="${W - r - 8}" y="${H - b - 9}" text-anchor="end" class="gl-tx" fill="var(--dn)">Loss</text>` : ""}
      <text x="${l + w / 2}" y="${H - 5}" text-anchor="middle" class="pc-t">Price paid</text>
      ${seen.filter((z) => !hi(z)).map(dot).join("")}
      ${a1 - a0 > 0.35 ? `<text class="gl-be" text-anchor="middle" transform="translate(${bx.toFixed(1)} ${by.toFixed(1)}) rotate(${((-ang * 180) / Math.PI).toFixed(1)})">Break even</text>` : ""}${seen.filter(hi).map(dot).join("")}`;
}
function glDots(cards, picked) {
  return `<div class="gl-dw"><div class="gl-dh"><span class="mu">Market value</span><button type="button" class="pill sm2 gl-rz" data-gl="zoom:1"${GL.d.z > 1 ? "" : " hidden"}>Reset zoom</button></div>
    <svg class="gl-sv${GL.d.z > 1 ? " in" : ""}" viewBox="0 0 ${GD.W} ${GD.H}" role="img" aria-label="Price paid for each card against its market value">${glDotsSVG(cards, picked)}</svg></div>${picked && selMode ? "" : glPick(cards, "")}`;
}
function glDotView(z, x, y) {
  const lim = (v) => Math.max(0, Math.min(z - 1, v)); z = Math.max(1, Math.min(GD.max, z)); if (z < 1.02) z = 1; GL.d = { z, x: lim(x), y: lim(y) };
  const s = document.querySelector(".gl-sv"); if (!s) return; const p = glPicked(); s.innerHTML = glDotsSVG(glCards(), p.length ? p : null); s.classList.toggle("in", z > 1); s.parentNode.querySelector(".gl-rz").hidden = z === 1;
}
// two fingers zoom around the point between them; once zoomed in, one finger moves the graph
function glDotPinch(s) {
  let p = null, raf = 0, next = null;
  const at = (x, y) => { const r = s.getBoundingClientRect(), k = GD.W / r.width; return [((x - r.left) * k - GD.l) / GD.w, (GD.H - GD.b - (y - r.top) * k) / GD.h]; }; // a spot on screen, in graph widths and heights
  const go = (z, x, y) => { next = [z, x, y]; if (!raf) raf = requestAnimationFrame(() => { raf = 0; glDotView(...next); }); };
  const start = (e) => { const [a, b] = e.touches, d = GL.d; if (!a) { p = null; return; }
    const [x, y] = b ? at((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2) : at(a.clientX, a.clientY); p = { two: !!b, dist: b ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1 : 1, z: d.z, u: (d.x + x) / d.z, v: (d.y + y) / d.z }; };
  s.addEventListener("touchstart", (e) => { if (e.touches.length > 1) e.preventDefault(); if (raf) { cancelAnimationFrame(raf); raf = 0; glDotView(...next); } start(e); }, { passive: false });
  s.addEventListener("touchmove", (e) => { if (!p) return; const [a, b] = e.touches; if (!p.two && GL.d.z === 1) return; e.preventDefault(); // not zoomed: one finger scrolls the page
    if (p.two && !b) return; const [x, y] = p.two ? at((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2) : at(a.clientX, a.clientY), z = p.two ? Math.max(1, Math.min(GD.max, p.z * (Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / p.dist))) : p.z; go(z, p.u * z - x, p.v * z - y); }, { passive: false });
  const end = (e) => { if (raf) { cancelAnimationFrame(raf); raf = 0; glDotView(...next); } start(e); }; s.addEventListener("touchend", end); s.addEventListener("touchcancel", end);
  for (const k of ["gesturestart", "gesturechange"]) s.addEventListener(k, (e) => e.preventDefault());
  // on a computer: a trackpad pinch (or Ctrl and the wheel) zooms, and scrolling moves a zoomed graph
  s.addEventListener("wheel", (e) => { const d = GL.d; if (!e.ctrlKey && d.z === 1) return; e.preventDefault(); const r = s.getBoundingClientRect(), k = GD.W / r.width; if (!e.ctrlKey) return glDotView(d.z, d.x + (e.deltaX * k) / GD.w, d.y - (e.deltaY * k) / GD.h);
    const [x, y] = at(e.clientX, e.clientY), z = Math.max(1, Math.min(GD.max, d.z * Math.exp(-e.deltaY * 0.01))); glDotView(z, ((d.x + x) / d.z) * z - x, ((d.y + y) / d.z) * z - y); }, { passive: false });
}
function glPick(cards, hint) {
  const x = cards.find((y) => y.id === (GL.pin || GL.sel)); if (!x) return hint ? `<p class="pc-n mu">${hint}</p>` : ""; const g = glOf(x);
  return `<button type="button" class="gl-pk" data-gl="open:${x.id}"><span><b>${esc(x.name)}</b><span class="mu">${glPaid(x)}</span></span><b style="color:${glCol(g)}">${glAmt(g)} ›</b></button>`;
}
// a card on this page: its place in the list, what you paid against what it's worth, the gain or loss, and Edit.
// Built on the portfolio's rows, so the name, photo, swipe to remove and press and hold all work the same.
function glRow(x, i) {
  if (editing === x.id) return rowHTML(x);
  const v = glOf(x), on = selMode ? selIds.has(x.id) : GL.pin === x.id;
  return `<div class="pr${selMode ? " selm" : ""}${on ? " sel" : ""}" data-id="${x.id}"><button class="prx" type="button" data-trash="${x.id}" tabindex="-1" aria-label="Remove ${esc(x.name)}"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6"/></svg></button>
    <div class="prc gl-c">${selMode ? `<span class="pr-ck" role="checkbox" aria-checked="${on}" aria-label="Select ${esc(x.name)}"></span>` : `<span class="gl-n">${i + 1}</span>`}${thumb(x)}
      <div class="pm"><b class="ptn" data-ptn="${x.id}" role="link" tabindex="0" title="Open on the TCGplayer tab">${esc(x.name)}</b> ${condBadge(x)}<div class="mu">${esc([x.set, x.num].filter(Boolean).join(" · "))}</div><div class="mu">${glPaid(x)}</div></div>
      <div class="gl-v" style="color:${glCol(v)}"><b>${glAmt(v)}</b><span>${v >= 0 ? "+" : "−"}${Math.abs((v / (x.cost * x.qty)) * 100).toFixed(1)}%</span>${selMode ? "" : `<button class="pill sm2" type="button" data-ed="${x.id}" aria-label="Edit ${esc(x.name)}">Edit</button>`}</div></div></div>`;
}
// the bar above the graphs, for the selected cards while any are selected. It opens on what you paid (red) and your
// profit on top of it (green); tapping it switches to the cards that are up (green) against the ones down (red)
function glBar() {
  const p = glPicked(), a = p.length ? p : glCards(), seg = (v, c, op) => (v > 0 ? `<i style="flex:${v};background:var(${c})${op ? ";opacity:" + op : ""}"></i>` : ""), lab = (c, v, t) => `<span><b style="color:var(${c})">${v}</b> ${t}</span>`;
  let bar, l, r, next;
  if (GL.ud) {
    const up = a.filter((x) => glOf(x) >= 0.005), dn = a.filter((x) => glOf(x) <= -0.005), add = (q) => Math.abs(q.reduce((s, x) => s + glOf(x), 0)), u = add(up), d = add(dn);
    bar = seg(u, "--up") + seg(d, "--dn"); l = lab("--up", "+" + money(u), `on ${up.length}`); r = lab("--dn", "−" + money(d), `on ${dn.length}`); next = "paid and profit";
  } else {
    const T = totals(a), g = T.costed - T.cost;
    // at a loss, the faded end is the part of what you paid that's gone
    bar = g >= 0 ? seg(T.cost, "--dn") + seg(g, "--up") : seg(T.costed, "--dn") + seg(-g, "--dn", 0.35); l = lab("--dn", money(T.cost), "paid"); r = g >= 0 ? lab("--up", "+" + money(g), "profit") : lab("--dn", "−" + money(-g), "loss"); next = "cards up and down";
  }
  return `<button type="button" class="gl-bb" data-gl="bar:1" aria-label="Show ${next}"><span class="gl-bar">${bar}</span><span class="gl-ud">${l}<svg class="gl-sw" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 7h12l-3-3M17 17H5l3 3"/></svg>${r}</span></button>`;
}
// the graph picked above the list; while cards are selected it's about them
function glGraph() {
  const cards = glCards(), p = glPicked(), picked = p.length ? p : null, mode = view !== "all" && view !== "watch" && GL.mode === "split" ? "tiles" : GL.mode;
  return mode === "split" ? glSplitChart(cards, picked) : mode === "tiles" ? glTiles(cards, picked) : glDots(cards, picked);
}
// the bar while selecting on this page: what the selected cards come to, instead of the portfolio's Edit / Trade / Remove
function glSelBar() {
  if (!selMode) { const x = glPicked()[0]; if (!x) return ""; const g = glOf(x);
    return `<div class="pfsel-t"><b class="gl-pn">${esc(x.name)}</b><button type="button" class="cs-back" data-gl="unpin:1">Done</button></div>
    <div class="gl-sb"><span><b style="color:${glCol(g)}">${glAmt(g)} (${g >= 0 ? "+" : "−"}${Math.abs((g / (x.cost * x.qty)) * 100).toFixed(1)}%)</b><span class="mu">${glPaid(x)}</span></span><button type="button" class="pill on" data-gl="graph:1">See on graph ↑</button></div>`; }
  const p = glPicked(), T = totals(p), g = T.costed - T.cost, l = glList(), all = l.length && l.every((x) => selIds.has(x.id));
  return `<div class="pfsel-t"><b>${p.length} selected</b><span style="flex:1"></span><button type="button" class="cs-back" data-ps="all">${all ? "Select none" : `Select all ${l.length.toLocaleString()}`}</button><button type="button" class="cs-back" data-ps="done">Done</button></div>
    <div class="gl-sb">${p.length ? `<span><b style="color:${glCol(g)}">${glAmt(g)} (${g >= 0 ? "+" : "−"}${Math.abs((g / T.cost) * 100).toFixed(1)}%)</b><span class="mu">${money(T.cost)} paid → ${money(T.costed)}</span></span><button type="button" class="pill on" data-gl="graph:1">See on graph ↑</button>` : `<span class="mu">Tap cards to see them on the graph.</span>`}</div>`;
}
// the next 50 cards are added by themselves as you near the end of the list (the graphs above aren't redrawn)
let glObs = null;
function glMoreWatch() {
  const m = document.querySelector(".gl .gl-more"); if (glObs) glObs.disconnect(); if (!m) return;
  if (!glObs) glObs = new IntersectionObserver((es) => {
    if (!es.some((e) => e.isIntersecting)) return; glObs.disconnect();
    const end = document.querySelector(".gl .gl-more"), box = document.querySelector(".gl .gl-rows"); if (!GL.open || !end || !box) return;
    const list = glList(), from = GL.n, add = list.slice(from, from + 50); GL.n += 50;
    box.insertAdjacentHTML("beforeend", add.map((x, i) => glRow(x, from + i)).join("")); fetchImgs(add);
    if (GL.n >= list.length) end.remove(); else glObs.observe(end);
  }, { rootMargin: "0px 0px 600px 0px" });
  glObs.observe(m);
}
function renderGL(box) {
  const cards = glCards(); if (!cards.length) { GL.open = false; return false; }
  const g = (x) => glOf(x), up = cards.filter((x) => g(x) >= 0.005), dn = cards.filter((x) => g(x) <= -0.005), T = totals(cards), net = T.costed - T.cost;
  const one = view !== "all" && view !== "watch", modes = [...(one ? [] : [["split", "Breakdown"]]), ["tiles", "Tiles"], ["dots", "Cost vs. Market"]], mode = modes.some(([k]) => k === GL.mode) ? GL.mode : modes[0][0];
  // redrawn by itself (a price came in) while you're typing: the search box is left alone, so the keyboard stays up
  if (document.activeElement && document.activeElement.id === "glq" && box.contains(document.activeElement)) { glListDraw(); selSync(); return true; }
  box.innerHTML = `<div class="gl"><div class="cdx-top gl-top"><button class="pill" type="button" data-gl="back">‹ Portfolio</button><h3>Gain &amp; Loss</h3></div>
    <div class="gl-sum"><span class="mu">${cards.length.toLocaleString()} ${cards.length === 1 ? "entry" : "entries"} with a price paid${one ? " in " + esc(view) : ""}</span><b style="color:${glCol(net)}">${glAmt(net)} <span class="gl-pc">(${net >= 0 ? "+" : "−"}${Math.abs((net / T.cost) * 100).toFixed(1)}%)</span></b><span class="mu">${money(T.cost)} paid, now worth <b>${money(T.costed)}</b></span></div>
    <div class="gl-bw">${glBar()}</div>
    <div class="seg pc-mode" role="group" aria-label="Graph">${modes.map(([k, l]) => `<button type="button" data-gl="mode:${k}" aria-pressed="${mode === k}">${l}</button>`).join("")}</div>
    <div class="gl-ch">${glGraph()}</div>
    <div class="tk">${[["all", "All", cards], ["up", "Up", up], ["dn", "Down", dn]].map(([k, l, a]) => `<button class="pill" type="button" data-gl="f:${k}" aria-pressed="${GL.f === k}">${l} ${a.length}</button>`).join("")}</div>
    <div class="bar"><input id="glq" type="search" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="Search by name, set, number…" aria-label="Search these cards" value="${esc(GL.q)}" autocomplete="off"></div>
    <div class="sm">Tap a card to highlight it on the graph. Press and hold to select several.</div>
    <div class="gl-ls">${glListHTML()}</div>
    <div class="sm">Only cards with a price paid count here. Add one with Edit on any card.</div>${selMode || glPicked().length ? `<div id="pfsel" class="pfsel">${selBarHTML()}</div>` : ""}</div>`;
  glTileAt(); fetchImgs(glList().slice(0, GL.n)); glMoreWatch(); return true;
}
function glListHTML() {
  const list = glList(), rows = list.slice(0, GL.n), q = GL.q.trim();
  return `${q && list.length ? `<div class="sm">${list.length.toLocaleString()} ${list.length === 1 ? "entry matches" : "entries match"}</div>` : ""}<div class="gl-rows">${rows.map(glRow).join("") || `<p class="sm">${q ? `No cards match “${esc(q)}”${GL.f === "all" ? "" : GL.f === "up" ? " in Up" : " in Down"}.` : "No cards here."}</p>`}</div>
    ${list.some((x) => x.mktSrc === "pi" && isGraded(x) && !(x.ovr > 0)) ? `<div class="tr-cred">Slab prices by <a href="https://www.pokeinvest.io" target="_blank" rel="noopener">PokeInvest</a></div>` : ""}
    ${list.length > rows.length ? `<div class="gl-more" aria-hidden="true"></div>` : ""}`;
}
// redraw only the cards under the graph
function glListDraw() { const b = document.querySelector(".gl .gl-ls"); if (!b) return; b.innerHTML = glListHTML(); fetchImgs(glList().slice(0, GL.n)); glMoreWatch(); }
// a tap on the open part of a card: the graph shows just that card, like selecting it. A second tap lets it go
function glPin(id) { GL.pin = GL.pin === id ? null : id; GL.sel = null; pfKeep(id, selSync); }
let glQt; document.addEventListener("input", (e) => { if (e.target.id !== "glq") return; clearTimeout(glQt);
  glQt = setTimeout(() => { const was = GL.q.trim(); GL.q = e.target.value; if (!GL.open || GL.q.trim() === was) return; GL.n = 50; glListDraw(); const b = $("pfsel"); if (b) b.innerHTML = selBarHTML(); }, 200); });
document.addEventListener("keydown", (e) => { if (e.target.id === "glq" && e.key === "Enter") { e.preventDefault(); e.target.blur(); } });
const glQOff = () => { const a = document.activeElement; if (a && a.id === "glq") a.blur(); };
// a tap anywhere else on the page puts the keyboard away
document.addEventListener("click", (e) => { if (e.target.id !== "glq" && e.target.closest && e.target.closest("#pf .gl")) glQOff(); }, true);
function glShow() { GL = { ...GL, open: true, f: "all", q: "", sel: null, pin: null, hl: "", n: 50, ud: false, all: "", d: { z: 1, x: 0, y: 0 }, z: 1, sx: 0, sy: 0, y: scrollY }; editing = null; selMode = false; selIds.clear(); if (view === "all") glSave(today()); try { history.pushState({ ppg: 1 }, ""); } catch {} render(); scrollTo(0, 0); }
function glClose(viaHistory) { if (!GL.open) return; GL.open = false; editing = null; selMode = false; selIds.clear(); render(); if (tab === "pf") scrollTo(0, GL.y); if (!viaHistory && history.state && history.state.ppg) try { history.back(); } catch {} }
addEventListener("popstate", () => { const s = history.state; if (GL.open && !(s && (s.ppg || s.ppd))) glClose(true); });
document.addEventListener("click", (e) => {
  const b = e.target.closest && e.target.closest(".gl [data-gl]");
  if (b) { const [k, v] = b.dataset.gl.split(/:(.*)/);
    if (k === "back") return glClose(); if (k === "unpin") return glPin(GL.pin); if (k === "open") return openDetail(v);
    if (k === "bar") { GL.ud = !GL.ud; b.parentNode.innerHTML = glBar(); return; }
    if (k === "zoom") { const t = document.querySelector(".gl-tv"); if (t) glZoomTo(t, 1, 0, 0); else glDotView(1, 0, 0); return; }
    if (k === "all") { GL.all = v; GL.z = 1; GL.sx = GL.sy = 0; } else if (k === "mode") { GL.mode = v; GL.sel = null; GL.all = ""; GL.d = { z: 1, x: 0, y: 0 }; GL.z = 1; GL.sx = GL.sy = 0; try { localStorage.setItem(GL_KEY, v); } catch {} } else if (k === "hl") GL.hl = GL.hl === v ? "" : v;
    else if (k === "sel" && selMode) return selToggle(v); else if (k === "graph") { const c = document.querySelector(".gl .pc-mode"); if (c) c.scrollIntoView({ behavior: "smooth", block: "start" }); return; }
    else if (k === "f") { GL.f = v; GL.n = 50; } else if (k === "sel") { GL.sel = (GL.pin || GL.sel) === v ? null : v; GL.pin = null; } else GL[k] = v; // a second tap on a tile lets it go
    const y = scrollY; render(); scrollTo(0, y); return; }
  // the cost vs. market graph: the card whose dot is nearest the tap
  const s = e.target.closest && e.target.closest(".gl-sv"); if (!s) return;
  const bx = s.getBoundingClientRect(), x = e.clientX, y0 = e.clientY; let best = null, bd = 30;
  s.querySelectorAll("circle").forEach((c) => { const q = Math.hypot(bx.left + (+c.getAttribute("cx") / 360) * bx.width - x, bx.top + (+c.getAttribute("cy") / 320) * bx.height - y0); if (q < bd) { bd = q; best = c.dataset.id; } });
  if (best && selMode) return selToggle(best);
  if (best) { GL.sel = (GL.pin || GL.sel) === best ? null : best; GL.pin = null; const y = scrollY; render(); scrollTo(0, y); }
});
// any color, from the color wheel
document.addEventListener("input", (e) => { if (!e.target.dataset || !e.target.dataset.pccu || !PC.pick) return; PC.cols[PC.pick] = e.target.value; pcSave();
  const box = document.querySelector(".pch"); if (box) { box.innerHTML = chart(); } });
// press, hold and drag a Breakdown box to move it; the chart's layers follow the boxes' order (rightmost at the bottom)
let pcLP = null, pcDrag = null, pcNoClick = 0;
document.addEventListener("pointerdown", (e) => {
  const b = e.target.closest && e.target.closest(".pc-chips [data-pcs]"); if (!b) return;
  const x0 = e.clientX, y0 = e.clientY; clearTimeout(pcLP && pcLP.t);
  pcLP = { x0, y0, t: setTimeout(() => { pcDrag = { b, wrap: b.parentNode }; b.classList.add("lift"); b.parentNode.classList.add("dragging"); try { navigator.vibrate && navigator.vibrate(15); } catch {} }, 380) };
});
document.addEventListener("pointermove", (e) => {
  if (pcLP && !pcDrag && Math.hypot(e.clientX - pcLP.x0, e.clientY - pcLP.y0) > 8) { clearTimeout(pcLP.t); pcLP = null; }
  if (!pcDrag) return;
  const kids = [...pcDrag.wrap.querySelectorAll("[data-pcs]")], over = kids.find((k) => { const r = k.getBoundingClientRect(); return k !== pcDrag.b && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top - 20 && e.clientY <= r.bottom + 20; });
  if (over) { const a = kids.indexOf(pcDrag.b), z = kids.indexOf(over); pcDrag.wrap.insertBefore(pcDrag.b, a < z ? over.nextSibling : over); }
});
const pcDrop = () => {
  if (pcLP) { clearTimeout(pcLP.t); pcLP = null; } if (!pcDrag) return;
  PC.order = [...pcDrag.wrap.querySelectorAll("[data-pcs]")].map((k) => k.dataset.pcs); pcSave(); pcNoClick = Date.now(); pcDrag = null;
  const box = document.querySelector(".pch"); if (box) box.innerHTML = chart();
};
document.addEventListener("pointerup", pcDrop); document.addEventListener("pointercancel", pcDrop);
document.addEventListener("touchmove", (e) => { if (pcDrag) e.preventDefault(); }, { passive: false });
document.addEventListener("contextmenu", (e) => { if (e.target.closest && e.target.closest(".pc-chips")) e.preventDefault(); });
// press and hold a part of the Breakdown chart to see it on its own; tap it again to go back
let pcBP = null;
document.addEventListener("pointerdown", (e) => {
  const b = e.target.closest && e.target.closest("[data-pcb]"); if (!b) return;
  const k = b.dataset.pcb; clearTimeout(pcBP && pcBP.t);
  pcBP = { k, x0: e.clientX, y0: e.clientY, held: false, t: setTimeout(() => { pcBP.held = true; PC.hl = k; try { navigator.vibrate && navigator.vibrate(15); } catch {} const box = document.querySelector(".pch"); if (box) box.innerHTML = chart(); }, 450) };
});
document.addEventListener("pointermove", (e) => { if (pcBP && !pcBP.held && Math.hypot(e.clientX - pcBP.x0, e.clientY - pcBP.y0) > 10) { clearTimeout(pcBP.t); pcBP = null; } });
const pcBUp = () => {
  if (!pcBP) return; clearTimeout(pcBP.t); const was = pcBP; pcBP = null;
  if (!was.held && PC.hl && was.k === PC.hl) { PC.hl = ""; const box = document.querySelector(".pch"); if (box) box.innerHTML = chart(); }
};
document.addEventListener("pointerup", pcBUp); document.addEventListener("pointercancel", () => { if (pcBP) { clearTimeout(pcBP.t); pcBP = null; } });
document.addEventListener("contextmenu", (e) => { if (e.target.closest && e.target.closest(".pc-svg")) e.preventDefault(); });
// dragging across the chart: the day under your finger
function pcHover(svg, cx) {
  const N = pcNow; if (!N) return; const box = svg.getBoundingClientRect(), x = ((cx - box.left) / box.width) * N.W;
  let best = 0; for (let i = 1; i < N.rows.length; i++) if (Math.abs(N.X(N.rows[i].t) - x) < Math.abs(N.X(N.rows[best].t) - x)) best = i;
  const r = N.rows[best], px = N.X(r.t), py = N.Y(r.v), g = svg.querySelector(".pc-hov"), tip = svg.parentNode.querySelector(".pc-tip");
  g.style.display = ""; const ln = g.querySelector(".pc-x"); ln.setAttribute("x1", px); ln.setAttribute("x2", px); const d = g.querySelector(".pc-dot"); d.setAttribute("cx", px); d.setAttribute("cy", py);
  const extra = N.mode === "gl" ? ` · paid ${money(N.paid[best])} · ${r.v >= N.paid[best] ? "+" : "−"}${money(Math.abs(r.v - N.paid[best]))}` : N.mode === "paid" ? ` · paid ${money(N.paid[best])}` : N.mode === "split" && N.split && N.split[best] ? (({ r: a, g: b, s: c, est }) => ` · raw ${pcK(a)} · graded ${pcK(b)} · sealed ${pcK(c)}${est ? " (est.)" : ""}`)(N.split[best]) : "";
  tip.hidden = false; tip.innerHTML = `<b>${money(r.v)}</b> <span class="mu">${pcD(r.t, true)}${r.carried ? " (last saved before)" : ""}${extra}</span>`;
  const left = Math.max(0, Math.min(box.width - tip.offsetWidth, (px / N.W) * box.width - tip.offsetWidth / 2)); tip.style.left = left + "px";
}
function pcHide(w) { const g = w && w.querySelector(".pc-hov"), tip = w && w.querySelector(".pc-tip"); if (g) g.style.display = "none"; if (tip) tip.hidden = true; }
document.addEventListener("pointermove", (e) => { const s = e.target.closest && e.target.closest(".pc-svg"); if (s) pcHover(s, e.clientX); });
document.addEventListener("pointerdown", (e) => { const s = e.target.closest && e.target.closest(".pc-svg"); if (s && !e.target.closest(".pc-ev")) pcHover(s, e.clientX); });
document.addEventListener("pointerout", (e) => { const s = e.target.closest && e.target.closest(".pc-w"); if (s && !s.contains(e.relatedTarget)) pcHide(s); });
document.addEventListener("click", (e) => {
  const t = e.target.closest && e.target.closest("[data-pcm],[data-pcr],[data-pcs],[data-pce],[data-pcc],[data-pcrs],[data-pcpx],[data-pcx]"); if (!t) return;
  if (t.dataset.pcx) { PC.evOpen = !PC.evOpen; const box = document.querySelector(".pch"); if (box) box.innerHTML = chart(); return; }
  if (t.dataset.pcs && Date.now() - pcNoClick < 500) return; // the end of a drag isn't a tap
  if (t.dataset.pcc) { PC.cols[PC.pick] = t.dataset.pcc; pcSave(); }
  else if (t.dataset.pcrs) { delete PC.cols[PC.pick]; pcSave(); }
  else if (t.dataset.pcpx) PC.pick = "";
  else
  if (t.dataset.pcm) { PC.mode = t.dataset.pcm; PC.hl = ""; PC.pick = ""; pcSave(); }
  else if (t.dataset.pcr) { PC.range = t.dataset.pcr; pcSave(); }
  else if (t.dataset.pcs) PC.pick = PC.pick === t.dataset.pcs ? "" : t.dataset.pcs;
  else if (t.dataset.pce != null && pcNow && pcNow.evs) { const ev = pcNow.evs[+t.dataset.pce], rec = ev && ev.id && TH.find((r) => r.id === ev.id);
    if (rec) thSummary(rec); else if (ev && ev.add) addSummary(ev.add); else if (ev) toast(`${ev.k} · ${pcD(ev.at, true)}${ev.what ? ": " + ev.what : ""}`); return; }
  const box = document.querySelector(".pch"); if (box) box.innerHTML = chart();
});
function rowHTML(x) {
  const g = isGraded(x), line = view === "watch" ? unit(x) : unit(x) * x.qty, gain = x.cost > 0 && x.qty ? (unit(x) - x.cost) * x.qty : null;
  const meta = [x.set, x.num, x.var && x.var !== "Normal" ? x.var : "", x.cat && x.cat !== "Pokemon" ? x.cat : ""].filter(Boolean).map(esc).join(" · ");
  if (editing === x.id) return `<div class="pr" data-id="${x.id}">${form(x)}</div>`;
  return `<div class="pr${selMode ? " selm" : ""}${selMode && selIds.has(x.id) ? " sel" : ""}" data-id="${x.id}"><button class="prx" type="button" data-trash="${x.id}" tabindex="-1" aria-label="Remove ${esc(x.name)}"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6"/></svg></button><div class="prc">${selMode ? `<span class="pr-ck" role="checkbox" aria-checked="${selIds.has(x.id)}" aria-label="Select ${esc(x.name)}"></span>` : ""}${thumb(x)}<div class="pm"><b class="ptn" data-ptn="${x.id}" role="link" tabindex="0" title="Open on the TCGplayer tab">${esc(x.name)}</b> ${condBadge(x)}
  <div class="mu">${meta}${view === "all" && x.pf ? ` · <i>${esc(x.pf)}</i>` : ""}</div>
  <div class="mu">${view === "watch" ? "" : x.qty + " × "}${x.mkt == null && !(x.ovr > 0) ? "—" : money(unit(x)) + (view !== "watch" && x.qty > 1 ? " = " + money(line) : "")}${x.ovr > 0 ? ` <span title="Your own price, set in Collectr or here">(your price)</span>` : x.mkt == null ? (gpNow.has(x) ? ` (looking up ${esc(shortGrade(x.grade))} price…)` : isGraded(x) ? (x.pWhy ? ` (no price: ${esc(x.pWhy)})` : " (no price)") : pfq.includes(x) || pfRunning ? " (looking up price…)" : " (no price)") : gpSrc(x) ? ` <span title="${esc(x.mktNote || "")}">(${esc(shortGrade(x.grade))} sales)</span>` : x.mktSrc === "ebay" && !isGraded(x) ? ` <span title="The middle eBay asking price when you added it (TCGplayer sells no Chinese cards)">(eBay asking price)</span>` : x.mktV !== 2 && !isGraded(x) ? ` <span title="Collectr's price until TCGplayer's is found">(Collectr${pfq.includes(x) || (pfRunning && !x.pTry) ? " · looking up TCGplayer…" : x.pWhy ? " · " + esc(x.pWhy) : ""})</span>` : cfOn(x) ? ` <span title="Between TCGplayer's ${esc(x.cond)} and ${esc(cfHi(x.cond))} prices">(est.${x.mktHi > 0 ? "" : " · looking up " + COND_CODE[cfHi(x.cond)] + " price"})</span>` : x.mktEst ? ` <span title="No recent ${esc(x.cond || "")} sales on TCGplayer, so this is the Near Mint price with the usual discount for this condition">(est.)</span>` : ""}</div>${gain != null ? `<div class="mu pr-g">vs. ${money(x.cost)} paid · <span style="color:var(${gain >= 0 ? "--up" : "--dn"});font-weight:600;white-space:nowrap">${gain >= 0 ? "+" : "−"}${money(Math.abs(gain))} (${gain >= 0 ? "+" : "−"}${Math.abs((gain / (x.cost * x.qty)) * 100).toFixed(1)}%)</span></div>` : ""}
  ${x.notes ? `<div class="mu">${noteHTML(x)}</div>` : ""}</div>
  <div class="pv"><div class="pv-t"><b>${x.mkt == null && !(x.ovr > 0) ? "—" : money(unit(x))}</b>${selMode ? "" : `<button class="alb" type="button" data-alx="${x.id}" aria-label="Set alert for ${esc(x.name)}" title="Set alert"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg></button>`}</div>${selMode ? "" : `<div><button class="pill sm2" type="button" data-cmp="${x.id}">Comp</button><button class="pill sm2" type="button" data-ed="${x.id}">Edit</button>${view !== "watch" && x.qty > 0 ? `<button class="pill sm2 trb" type="button" data-trd="${x.id}" aria-label="Add ${esc(x.name)} to the trade" title="Add to trade">⇄</button>` : ""}</div>`}</div></div></div>`;
}
// "Paid each" with a small % box beside it: the % is of the card's market price. Typing either one fills in the other.
function costField(x) {
  const mk = x.mkt > 0 ? x.mkt : null, pc = mk && x.cost > 0 ? String(Math.round((x.cost / mk) * 1000) / 10) : "";
  return `<div class="pe-cl"><div class="pe-lh"><label for="pe-cost">Paid each ($)</label>
    <span class="pe-pct" title="${mk ? "Percent of the market price, " + money(mk) : "No market price yet"}"><input name="costPct" type="number" min="0" step="any" inputmode="decimal" aria-label="Paid as a percent of the market price" data-mk="${mk ?? ""}" value="${pc}" ${mk ? "" : "disabled placeholder=\"–\""}>%</span></div>
    <input id="pe-cost" name="cost" type="number" min="0" step="any" inputmode="decimal" value="${esc(x.cost || "")}"></div>`;
}
document.addEventListener("input", (e) => {
  const t = e.target, fm = t.closest && t.closest("form.pe"); if (!fm || (t.name !== "cost" && t.name !== "costPct")) return;
  const c = fm.querySelector('[name="cost"]'), p = fm.querySelector('[name="costPct"]'), mk = +p.dataset.mk; if (!(mk > 0)) return;
  if (t.name === "costPct") c.value = t.value === "" || !Number.isFinite(+t.value) ? "" : (Math.round(mk * +t.value) / 100).toFixed(2);
  else p.value = t.value === "" || !Number.isFinite(+t.value) ? "" : String(Math.round((+t.value / mk) * 1000) / 10);
});
const PRINTS_ANY = ["Normal", "Holofoil", "Reverse Holofoil", "1st Edition", "1st Edition Holofoil", "Unlimited", "Unlimited Holofoil"];
const printsCache = new Map();
// the card's own printing stays in its usual place in the list (or first, if TCGplayer doesn't list it)
function printOpts(list, cur) { const a = !cur || list.includes(cur) ? list.slice() : [cur, ...list]; return a.map((p) => `<option ${p === cur ? "selected" : ""}>${esc(p)}</option>`).join(""); }
function printField(x) {
  const known = x.tcgId && printsCache.get(String(x.tcgId));
  return `<label>Printing<select name="var" data-pr="${x.id || ""}">${known ? printOpts(known, x.var) : printOpts(x.tcgId || x.id ? [] : PRINTS_ANY, x.var || "")}${known ? "" : x.id ? `<option value="" disabled>Loading printings…</option>` : ""}</select></label>`;
}
// fill the dropdown with the printings TCGplayer has for this card (finding the card on TCGplayer first if needed)
async function loadPrints(x) {
  let list = null;
  try {
    if (!x.tcgId) { const j = await getJSON("/api/cardimg?" + new URLSearchParams({ name: x.name, set: x.set || "", num: x.num || "", cat: x.cat || "" })); if (j && j.tcgId) { x.tcgId = j.tcgId; if (!x.img && j.img) { x.img = j.img; x.big = j.big; } store(); } }
    if (x.tcgId) { list = printsCache.get(String(x.tcgId)); if (!list) { list = (await getJSON("/api/tcgprints?id=" + encodeURIComponent(x.tcgId))).prints || []; printsCache.set(String(x.tcgId), list); } }
  } catch {}
  const sel = document.querySelector(`#pf select[data-pr="${x.id}"]`); if (!sel) return;
  const cur = sel.value || x.var || "";
  sel.innerHTML = printOpts(list && list.length ? list : PRINTS_ANY, cur);
}
/* Grade: one box ("PSA 9") that opens a short picker: the grading company first, then one of its grades. It lists the
   companies and grades PokeInvest prices. A grade that isn't listed stays on its card as it is until you pick another. */
const halfGrades = (hi) => { const o = []; for (let v = hi; v >= 1; v -= 0.5) o.push(String(v)); return o; };
const wholeGrades = ["10", "9", "8", "7", "6", "5", "4", "3", "2", "1"];
const GR_SCALES = { PSA: wholeGrades, BGS: ["10 Black Label", "10", ...halfGrades(9.5)], CGC: ["10 Pristine", "10", ...halfGrades(9.5)], TAG: ["10", "9", ...halfGrades(8.5)], ACE: wholeGrades, SGC: ["10", ...halfGrades(9.5)] };
const GR_NAMES = { PSA: "PSA", BGS: "Beckett (BGS)", CGC: "CGC", TAG: "TAG", ACE: "ACE", SGC: "SGC" };
const grTop = (v) => v.replace(/^10 (.+)$/, "$1 10"); // "10 Pristine" is shown as "Pristine 10"
// a card's grade as this list writes it: "PSA 9", "BGS 10 Black Label"
function grKey(g) { const gi = selGrade(shortGrade(g)), t = gpTier({ grade: g }); return gi ? gi.g + " " + gi.n + (t === "black" ? " Black Label" : t === "pristine" ? " Pristine" : "") : g || ""; }
const grShow = (g) => { const k = grKey(g), m = /^(\S+) (10 .+)$/.exec(k); return m ? m[1] + " " + grTop(m[2]) : k; };
function gradeField(x) {
  const g = isGraded(x) ? x.grade : "";
  return `<div class="gr-f"><span id="gr-l">Grade</span><input type="hidden" name="grade" value="${esc(g)}"><button type="button" class="gr-b" data-grpick="1" aria-haspopup="dialog" aria-labelledby="gr-l gr-v"><span id="gr-v">${esc(g ? grShow(g) : "Raw (not graded)")}</span></button></div>`;
}
function grPick(btn) {
  const fm = btn.closest("form.pe"), out = fm.querySelector('[name="grade"]'), cur = grKey(out.value), ov = document.createElement("div"); ov.className = "ppm-ov"; let co = "";
  const close = () => { removeEventListener("keydown", key); ov.remove(); if (btn.isConnected) btn.focus(); };
  const key = (e) => { if (e.key === "Escape") close(); };
  const set = (g) => { if (g !== cur) out.value = g; btn.querySelector("span").textContent = out.value ? grShow(out.value) : "Raw (not graded)"; close(); pfFormMkt(fm); };
  const draw = () => {
    ov.innerHTML = `<div class="ppm" role="dialog" aria-modal="true" aria-labelledby="gr-h"><div class="gr-h">${co ? `<button type="button" class="pill" data-grback="1">‹ Back</button>` : ""}<h3 id="gr-h">${co ? `${GR_NAMES[co]} grade` : "Grading company"}</h3><button type="button" class="pe-x gr-x" data-grx="1" aria-label="Close">✕</button></div>
      ${co ? `<div class="gr-g">${GR_SCALES[co].map((v) => { const on = cur === co + " " + v; return `<button type="button" class="${/ /.test(v) ? "wide" : ""}" data-grset="${co} ${v}" aria-pressed="${on}">${grTop(v)}</button>`; }).join("")}</div>`
        : `<div class="gr-c"><button type="button" data-grset="" aria-pressed="${!cur}">Raw (not graded)</button>${Object.keys(GR_SCALES).map((k) => `<button type="button" data-grco="${k}" aria-pressed="${cur.startsWith(k + " ")}"><span>${GR_NAMES[k]}</span><span aria-hidden="true">›</span></button>`).join("")}</div>`}</div>`;
    (ov.querySelector('[aria-pressed="true"]') || ov.querySelector(".gr-g button, .gr-c button")).focus();
  };
  ov.addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) { if (e.target === ov) close(); return; } const d = b.dataset;
    if (d.grx) close(); else if (d.grback) { co = ""; draw(); } else if (d.grco) { co = d.grco; draw(); } else if (d.grset != null) set(d.grset); });
  addEventListener("keydown", key); document.body.appendChild(ov); draw();
}
document.addEventListener("click", (e) => { const b = e.target.closest && e.target.closest("[data-grpick]"); if (b) grPick(b); });
function form(x) {
  const f = (k, l, v, t = "text", extra = "") => `<label>${l}<input name="${k}" type="${t}" value="${esc(v ?? "")}" ${extra}></label>`;
  const pfs = [...new Set(P.items.map((y) => y.pf).filter(Boolean))];
  const pic = x.big || x.img;
  return `<form class="pe" data-fid="${x.id || ""}"><button type="button" class="pe-x" data-cx="1" aria-label="Close without saving">✕</button>
  ${x.id ? `<div class="pe-h"><button type="button" class="pe-pic" data-zm="${x.id}" aria-label="Enlarge the picture of ${esc(x.name)}" ${pic ? "" : "disabled"}>${pic ? `<img src="${esc(x.img || pic)}" alt="">` : ""}</button>
    <div class="pe-hm"><b class="ptn" data-ptn="${x.id}" role="link" tabindex="0" title="Open on the TCGplayer tab">${esc(x.name)}</b>${esc([x.set, x.num].filter(Boolean).join(" · "))}</div></div>` : ""}<div class="pg">${f("name", "Card name", x.name, "text", "required")}${f("set", "Set", x.set)}${f("num", "Number", x.num)}${printField(x)}
  ${isSealed(x) ? `<input type="hidden" name="cond" value="Sealed"><input type="hidden" name="grade" value="">` : `<label>Condition<span class="cf-row"><select name="cond">${cfOptsHTML(x.cond || "Near Mint", isGraded(x) ? 0 : x.cp, ["Sealed", ...(x.cond && !CONDS.includes(x.cond) && x.cond !== "Sealed" ? [x.cond] : [])], x.cond || "Near Mint")}</select>${cfBtn('data-pcf="1"', x.cond, isGraded(x) ? 0 : x.cp, x.cond && !CONDS.includes(x.cond))}</span></label>
  ${gradeField(x)}`}
  ${f("qty", "Quantity", x.qty ?? 1, "number", 'min="0" step="1" inputmode="numeric"')}${costField(x)}
  ${f("ovr", "Your price each ($)", x.ovr || "", "number", `min="0" step="any" inputmode="decimal" placeholder="${x.mkt != null ? "Market " + money(x.mkt) : "Value per card"}"`)}
  ${pfField(x.pf || (view !== "all" && view !== "watch" ? view : ""), pfs)}
  ${f("notes", "Notes", x.notes)}
  ${x.id && !isGraded(x) ? `<label style="grid-column:1/-1">TCGplayer link <span class="mu" style="font-weight:400">(wrong picture or price? paste the right card's link)</span><input name="tcgUrl" type="url" inputmode="url" autocomplete="off" value="${esc(x.tcgId ? "https://www.tcgplayer.com/product/" + x.tcgId : "")}" placeholder="https://www.tcgplayer.com/product/…"></label>` : ""}</div>
  <div class="bar"><button class="pill on" type="submit">Save</button><button class="pill" type="button" data-cx="1">Cancel</button>${x.id ? `<button class="pill dl" type="button" data-del="${x.id}">Delete</button>` : ""}</div>
  <div class="sm">Leave “Your price” blank to use the market price (TCGplayer's for raw cards). Add a grade and the card switches to that grade's price from real sales. The % beside Paid each is of that market price.</div></form>`;
}
// the card list under the search box: its count, the rows shown so far and the Show more button
/* The list's layout: rows (with Comp, Edit and ⇄), a grid of pictures, or a 4-across grid; remembered on this phone.
   In the grids, tap a card for its page (Comp, Edit and ⇄ are there); press and hold to select several, as in the list. */
let pfLayout = (() => { try { const v = localStorage.getItem("pp_pfview"); return ["list", "grid", "c4"].includes(v) ? v : "list"; } catch { return "list"; } })();
const PFV_IC = {
  list: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4.5" width="4" height="4" rx=".5"/><path d="M10 6.5h11"/><rect x="3" y="10" width="4" height="4" rx=".5"/><path d="M10 12h11"/><rect x="3" y="15.5" width="4" height="4" rx=".5"/><path d="M10 17.5h11"/></svg>`,
  grid: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/></svg>`,
  c4: `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${[3, 8, 13, 18].map((y) => [3, 8, 13, 18].map((x) => `<rect x="${x}" y="${y}" width="3.6" height="3.6" rx=".7"/>`).join("")).join("")}</svg>` };
const pfvHTML = () => `<div class="pfv" role="group" aria-label="Layout">${[["list", "List"], ["grid", "Grid"], ["c4", "Grid, 4 across"]].map(([k, l]) => `<button type="button" data-pfv="${k}" aria-label="${l}" aria-pressed="${pfLayout === k}">${PFV_IC[k]}</button>`).join("")}</div>`;
// the 4-across grid's condition badge, short so the price fits beside it: NM, LP, NM−, PSA 10
function condShort(x) {
  if (isSealed(x)) return "";
  if (isGraded(x)) return `<span class="cg gr">${esc(shortGrade(x.grade) + ({ black: " BL", pristine: " Pristine" }[gpTier(x)] || ""))}</span>`;
  const t = cfOn(x) ? cfName(x.cond, x.cp) : COND_CODE[x.cond] || x.cond || "NM", col = condColor(x.cond);
  return `<span class="cg${col ? " cc" : ""}"${col ? ` style="--cc:${col}"` : ""}>${esc(t)}</span>`;
}
function tileHTML(x) {
  if (editing === x.id) return `<div class="pr pt-e" data-id="${x.id}">${form(x)}</div>`;
  const price = x.mkt == null && !(x.ovr > 0) ? "—" : pfLayout === "c4" && unit(x) >= 1000 ? "$" + Math.round(unit(x)).toLocaleString() : money(unit(x)), u = x.img; // 4 across: no cents from $1,000 up, so it fits beside the badge
  return `<div class="pr pt${selMode && selIds.has(x.id) ? " sel" : ""}" data-id="${x.id}"><div class="prc">
    <span class="pt-i"${u ? "" : ' data-none="1"'}>${u ? `<img src="${esc(u)}" alt="" loading="lazy" onerror="this.parentNode.dataset.none=1;this.remove()">` : ""}${x.qty > 1 && view !== "watch" ? `<i class="pt-q">×${x.qty}</i>` : ""}${selMode ? `<i class="pt-k" aria-hidden="true"></i>` : ""}</span>
    <b class="pt-n">${esc(x.name)}</b><span class="pt-s mu">${esc([x.set, x.num].filter(Boolean).join(" · "))}</span>
    <span class="pt-p">${pfLayout === "c4" ? condShort(x) : condBadge(x)}<b>${price}</b></span></div></div>`;
}
function listHTML(list) {
  const fv = pffOn().length || findTxt.trim() ? list.reduce((a, x) => a + unit(x) * (view === "watch" ? 1 : x.qty), 0) : null;
  const rows = list.slice(0, shown);
  return `<div class="pfv-r"><div class="sm" style="flex:1;min-width:0">${list.length.toLocaleString()} ${list.length === 1 ? "entry" : "entries"}${findTxt.trim() || pffOn().length ? (list.length === 1 ? " matches" : " match") : ""}${fv != null && view !== "watch" ? ` · worth <b>${money(fv)}</b>` : ""}${selMode ? "" : ` · <span class="mu">press and hold a card to select several</span>`}</div>${pfvHTML()}</div>
  <div id="pfl2"${pfLayout === "list" ? "" : ` class="pfg${pfLayout === "c4" ? " c4" : ""}"`}>${rows.map(pfLayout === "list" ? rowHTML : tileHTML).join("")}</div>
  ${rows.some((x) => x.mktSrc === "pi" && isGraded(x) && !(x.ovr > 0)) ? `<div class="tr-cred">Slab prices by <a href="https://www.pokeinvest.io" target="_blank" rel="noopener">PokeInvest</a></div>` : ""}
  ${list.length > shown ? `<button class="pill" type="button" data-pa="more" style="margin-top:10px">Show ${Math.min(PAGE, list.length - shown)} more</button>` : ""}`;
}
// redraw only the list, leaving the search box (and everything above it) untouched, so typing doesn't move the page
function renderList() {
  const box = $("pflist"); if (!box || detail || editing) return render();
  const list = filtered(); box.innerHTML = listHTML(list); fetchImgs(list.slice(0, shown)); watchMore(); selSync();
}
function render() {
  const box = $("pf"); if (!box) return;
  if (detail) { const x = detailItem(); if (x) return renderDetail(box, x); detail = null; }
  if (!(tradeOpen && trView === "hist" && trDet)) trFrom = null;
  if (tradeOpen) { if (trView === "saved") return renderSaved(box); if (trView === "hist") { const r = trDet && TH.find((x) => x.id === trDet); if (r) return renderHistDetail(box, r); trDet = null; return renderHist(box); } return renderTrade(box); }
  if (GL.open && renderGL(box)) return;
  const o = owned(P.items), T = totals(o), pfs = [...new Set(o.map((x) => x.pf || "Unsorted"))].sort(), w = P.items.filter((x) => x.watch).length;
  if (view !== "all" && view !== "watch" && !pfs.includes(view)) view = "all";
  const list = filtered(), V = view === "all" || view === "watch" ? T : totals(o.filter((x) => (x.pf || "Unsorted") === view));
  const gl = V.cost > 0 ? V.costed - V.cost : null;
  box.innerHTML = `<div id="pfh"><div class="pt1"><span class="mu">${view === "all" ? "Total portfolio value" : view === "watch" ? "Watchlist" : esc(view)}</span>
   <b>${view === "watch" ? w + " card" + (w === 1 ? "" : "s") : money(V.value)}</b>
   ${view !== "watch" && gl != null ? `<span class="gl-l" style="color:var(${gl >= 0 ? "--up" : "--dn"});font-weight:600"><button type="button" class="gl-b" data-pa="gl" aria-label="${gl >= 0 ? "Up" : "Down"} ${money(Math.abs(gl))}: see the cards behind it">${gl >= 0 ? "▲ +" : "▼ −"}${money(Math.abs(gl))} ›</button> <span class="mu">on cards with a cost (${money(V.cost)} paid)</span></span>` : ""}</div>
   ${view !== "watch" ? `<div class="pst"><span><b>${(V.n - V.sealed - V.graded).toLocaleString()}</b> raw card${V.n - V.sealed - V.graded === 1 ? "" : "s"}</span><span><b>${V.graded}</b> graded</span><span><b>${V.sealed}</b> sealed</span><span><b>${pfs.length}</b> portfolio${pfs.length === 1 ? "" : "s"}</span>${P.asOf ? `<span>Prices as of <b>${esc(P.asOf)}</b></span>` : ""}</div>` : ""}</div>
${P.items.length ? `
  <div class="tk" id="pfv">${[["all", "All"], ...pfs.map((p) => [p, p]), ...(w ? [["watch", "Watchlist (" + w + ")"]] : [])].map(([k, l]) => `<button class="pill" type="button" data-pv="${esc(k)}" aria-pressed="${k === view}">${esc(l)}${k !== "all" && k !== "watch" ? ` <span class="mu">${money(totals(o.filter((x) => (x.pf || "Unsorted") === k)).value)}</span>` : ""}</button>`).join("")}</div>
` : ""}  <div class="pf-actw"><div class="bar pf-act"><span class="imp"><button class="pill on" type="button" data-pa="imp" aria-haspopup="true" aria-expanded="${impOpen}">Import portfolio ▾</button></span>
   <input id="pff" type="file" accept=".csv,.xlsx,.xls,text/csv" hidden><input id="pff2" type="file" accept=".csv,text/csv" hidden>
   ${P.items.length ? `<button class="pill" style="margin-left:auto" type="button" data-pa="coll">${clBtnHTML()}</button>` : ""}<button class="pill" style="${P.items.length ? "" : "margin-left:auto"}" type="button" data-pa="trade">⇄ Trade${TRD.give.length + TRD.get.length ? ` <span class="tr-n">${Math.min(TRD.give.length + TRD.get.length, 99)}${TRD.give.length + TRD.get.length > 99 ? "+" : ""}</span>` : ""}</button></div>
   <div class="imp-m" id="impm"${impOpen ? "" : " hidden"}><div class="imp-h">Import from</div>
    <label class="imp-i" for="pff">Collectr file <span>.xlsx or .csv export</span></label>
    <button class="imp-i" type="button" data-pa="clink">Collectr link <span>a shared portfolio link</span></button>
    <label class="imp-i" for="pff2">CSV file <span>a Price Plot or Collectr CSV</span></label>
    ${canUndo() ? `<button class="imp-i" type="button" data-pa="undo">Undo last import</button>` : ""}
    ${P.items.length ? `<div class="imp-sep"></div><button class="imp-i" type="button" data-pa="export">Export as CSV</button><button class="imp-i imp-dn" type="button" data-pa="clear">Clear all</button>` : ""}</div></div>
  ${cimpPanel()}<div class="sm" id="pfs">${pfText()}</div>${pfBarHTML()}<div id="pfi" class="pbx" hidden></div>
  ${editing === "new" ? `<div class="pbx">${form({ qty: 1 })}</div>` : ""}
  ${P.items.length ? `
  ${view === "all" ? `<div class="pch">${chart()}</div>` : ""}
  <div class="bar"><input id="pfq" type="search" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="Filter by name, set, number…" value="${esc(findTxt)}" autocomplete="off"><button class="pill pf-scan" type="button" data-ps="scan" aria-label="Scan cards to select them in your portfolio">📷 Scan</button>
</div>
  ${pffHTML(sortSelHTML())}
  <div id="pflist">${listHTML(list)}</div>${selMode ? `<div id="pfsel" class="pfsel">${selBarHTML()}</div>` : ""}`
  : `<p class="sm">Your portfolio is empty. Import a Collectr export (in Collectr: Portfolio → ⋯ → Export, then open the emailed file here), or add cards with the 📷 scanner or the TCGplayer tab’s Add to portfolio. Everything stays saved on this device.</p>`}`;
  if (P.items.length) fetchImgs(list.slice(0, shown));
  watchMore();
}
// the next 50 cards load by themselves as you scroll near the end of the list (the button still works too)
let moreObs = null;
function watchMore() {
  if (!("IntersectionObserver" in window)) return;
  if (!moreObs) moreObs = new IntersectionObserver((es) => {
    if (!es.some((e) => e.isIntersecting)) return;
    moreObs.disconnect();
    if (detail || editing) return;
    shown += PAGE; renderList();
  }, { rootMargin: "0px 0px 600px 0px" });
  moreObs.disconnect();
  const b = document.querySelector('#pf [data-pa="more"]'); if (b && !detail && !editing) moreObs.observe(b);
}

/* ---------- card pictures ---------- */
// Looked up once per card through the server (TCGplayer's catalog, which Collectr uses), then saved with the card.
const RETRY = 3 * 864e5, queue = [], busy = new Set();
let running = 0, saveT;
function thumb(x) {
  const inner = x.img ? `<img src="${esc(x.img)}" alt="" loading="lazy" onerror="this.parentNode.classList.add('none');this.remove()">` : "";
  const href = x.tcgId ? "https://www.tcgplayer.com/product/" + encodeURIComponent(x.tcgId) : x.big || x.img;
  return false && href && x.img ? `<a class="pi" data-pid="${x.id}" href="${esc(href)}" target="_blank" rel="noopener" aria-label="${esc(x.name)} picture">${inner}</a>`
    : `<span class="pi${x.img === null ? " none" : ""}" data-pid="${x.id}" aria-hidden="true">${inner}</span>`;
}
function wantImg(x) { return x.img === undefined || (x.img === null && Date.now() - (x.imgT || 0) > RETRY); }
function fetchImgs(list) {
  let ch = false;
  for (const x of list) {
    // a card whose TCGplayer product is already known (from Collectr, a search, a scan or a pasted link) uses that
    // product's picture: no lookup by name, which misses cards like World Championship deck exclusives
    if (!x.img && /^\d+$/.test(String(x.tcgId || ""))) { x.img = `https://tcgplayer-cdn.tcgplayer.com/product/${x.tcgId}_200w.jpg`; x.big = `https://tcgplayer-cdn.tcgplayer.com/product/${x.tcgId}_400w.jpg`; x.imgT = Date.now(); ch = true;
      const el = document.querySelector(`[data-pid="${x.id}"]`); if (el) el.outerHTML = thumb(x); { const t = document.querySelector(`#pf .pt[data-id="${x.id}"]`); if (t) t.outerHTML = tileHTML(x); } continue; }
    if (wantImg(x) && !busy.has(x.id)) { busy.add(x.id); queue.push(x); }
  }
  if (ch) { clearTimeout(saveT); saveT = setTimeout(store, 800); }
  pump();
}
function pump() {
  while (running < 3 && queue.length) {
    const x = queue.shift(); running++;
    fetch("/api/cardimg?" + new URLSearchParams({ name: x.name, set: x.set || "", num: x.num || "", cat: x.cat || "" }))
      .then((r) => (r.ok ? r.json() : null)).catch(() => null)
      .then((j) => {
        running--; busy.delete(x.id);
        if (j) { x.img = j.img || null; x.big = j.big || null; x.tcgId = x.tcgId || j.tcgId || null; x.imgT = Date.now(); }
        else { x.img = null; x.imgT = Date.now() - RETRY + 6e5; } // server unreachable: try again in 10 minutes
        const el = document.querySelector(`[data-pid="${x.id}"]`); if (el) el.outerHTML = thumb(x); { const t = document.querySelector(`#pf .pt[data-id="${x.id}"]`); if (t) t.outerHTML = tileHTML(x); }
        clearTimeout(saveT); saveT = setTimeout(store, 800);
        pump();
      });
  }
}

/* ---------- card page: eBay + TCGplayer comps (option H) ---------- */
// Tapping a card opens its comps: a fair price from both sites' sales, one chart of every sale, and each site's numbers.
// Numbers load only when a card is opened (and are kept for this visit), so the daily lookup limits stretch.
const COND_CODE = { "Near Mint": "NM", "Lightly Played": "LP", "Moderately Played": "MP", "Heavily Played": "HP", "Damaged": "DMG" };

/* ---------- in-between conditions (portfolio and trade analyzer) ----------
   A raw card can sit between two neighboring conditions: `cond` stays the lower one (so filters, imports and price
   lookups work as before) and `cp` is how far (1–99%) it is toward the next better one. NM− is 67% from LP toward NM,
   LP+ is 33%. Its value is TCGplayer's price for each of the two conditions, blended by that %, and marked est.
   Names: below 50% it's the lower condition + (LP+), above it the higher one − (NM−), exactly 50% is LP+/NM−. */
const cfHi = (cond) => CONDS[CONDS.indexOf(cond) - 1] || null;
const cfOn = (x) => !!x && x.cp > 0 && x.cp < 100 && CONDS.indexOf(x.cond) > 0 && !(x.grade && !/^ungraded$/i.test(x.grade));
const cfBlend = (lo, hi, cp) => (lo != null && hi > 0 ? lo + (hi - lo) * cp / 100 : lo);
function cfName(cond, cp) {
  const c = COND_CODE[cond] || cond || "NM"; if (!(cp > 0 && cp < 100) || CONDS.indexOf(cond) < 1) return c;
  const h = COND_CODE[cfHi(cond)];
  return cp === 50 ? `${c}+/${h}−` : cp < 50 ? c + "+" : h + "−";
}
// the short condition shown on a card: PSA 10, NM, LP+, NM−, LP+/NM−
const condLabel = (x) => (x.grade && !/^ungraded$/i.test(x.grade) ? shortGrade(x.grade) : cfOn(x) ? cfName(x.cond, x.cp) : COND_CODE[x.cond] || x.cond || "NM");
// a card's condition badge, in the TCGplayer tab's condition colors (NM blue, LP green, MP amber, HP red, DMG gray).
// LP+ takes LP's color, NM− takes NM's; exactly 50% (LP+/NM−) shows both.
function condColor(cond) {
  const t = [...(typeof TCOND_CARD !== "undefined" ? TCOND_CARD : []), ...(typeof TCOND_SEAL !== "undefined" ? TCOND_SEAL : [])].find((r) => r[0] === cond);
  return t ? t[2] : "";
}
function condBadge(x) {
  if (isSealed(x)) return "";
  if (isGraded(x)) return `<span class="cg gr">${esc(shortGrade(x.grade) + ({ black: " BL", pristine: " Pristine" }[gpTier(x)] || ""))}</span>`;
  const one = (txt, cond) => { const col = condColor(cond); return `<span class="cg${col ? " cc" : ""}"${col ? ` style="--cc:${col}"` : ""}>${esc(txt)}</span>`; };
  if (!cfOn(x)) return one(x.cond || "", x.cond);
  const lo = x.cond, hi = cfHi(lo);
  if (x.cp === 50) return `<span class="cg cc2" style="--cl:${condColor(lo)};--ch:${condColor(hi)}"><i>${COND_CODE[lo]}+</i>/<i>${COND_CODE[hi]}−</i></span>`;
  return x.cp < 50 ? one(COND_CODE[lo] + "+", lo) : one(COND_CODE[hi] + "−", hi);
}
// the condition dropdown: full conditions and the +/− steps, NM down to DMG
const CF_STEPS = CONDS.flatMap((c, i) => (i === 0 ? [[c, 0]] : [[c, 67], [c, 33], [c, 0]]));
const cfVal = (cond, cp) => (cp > 0 && cp < 100 ? cond + "|" + cp : cond);
function cfParse(v) { const [cond, q] = String(v || "").split("|"); const cp = Math.round(+q || 0); return { cond, cp: cp > 0 && cp < 100 && CONDS.indexOf(cond) > 0 ? cp : 0 }; }
// options for that dropdown. A fine-tuned spot takes the place of its step (it's still called LP+); exactly 50% gets its own entry.
// `extras` are other choices (Sealed, grades), selected when equal to `extraSel`.
function cfOptsHTML(cond, cp, extras = [], extraSel = "") {
  const list = CF_STEPS.map(([c, q]) => ({ c, q }));
  if (CONDS.indexOf(cond) > 0 && cp > 0 && cp < 100 && cp !== 33 && cp !== 67) {
    if (cp === 50) list.splice(list.findIndex((s) => s.c === cond && s.q === 33), 0, { c: cond, q: 50 });
    else { const s = list.find((s) => s.c === cond && s.q === (cp < 50 ? 33 : 67)); if (s) s.q = cp; }
  }
  const raw = CONDS.includes(cond) && !extras.includes(extraSel);
  return list.map((s) => `<option value="${esc(cfVal(s.c, s.q))}" ${raw && s.c === cond && s.q === (cp || 0) ? "selected" : ""}>${esc(s.q ? cfName(s.c, s.q) : s.c)}</option>`).join("")
    + extras.map((e) => `<option value="${esc(e)}" ${!raw && e === extraSel ? "selected" : ""}>${esc(e)}</option>`).join("");
}
// the +/− button beside a condition dropdown; dark when the card sits off the dropdown's own steps
const cfFine = (cp) => cp > 0 && cp !== 33 && cp !== 67;
const cfBtn = (attr, cond, cp, off) => `<button type="button" class="cf-b" ${attr} aria-label="Fine-tune condition" aria-pressed="${cfFine(cp) ? "true" : "false"}" ${off ? "disabled" : ""}>+/−</button>`;
// TCGplayer's price for a card in one condition (remembered for this visit)
const cfPxCache = new Map();
function cfPx(tcgId, cond, print, jp, live) {
  if (!tcgId || !CONDS.includes(cond)) return Promise.resolve(null);
  const k = [tcgId, cond, print || "", jp ? 1 : 0].join("|");
  if (!cfPxCache.has(k)) cfPxCache.set(k, getJSON("/api/tcgprice?" + new URLSearchParams({ id: tcgId, cond, print: print || "", jp: jp ? "1" : "", ...(live ? { live: "1" } : {}) }))
    .then((j) => (j.market > 0 ? j.market : null)).catch(() => { cfPxCache.delete(k); return null; }));
  return cfPxCache.get(k);
}
/* The fine-tune panel. Left: the lower condition ("Better than"); right: the next one up ("Worse than"), always neighbors.
   The slider is the % from left to right, with lines at 1/6, 33%, 50%, 67% and 5/6; it settles on 33/50/67 when let go
   within 2%. The exact % rides under the slider while you move it. Resolves { cond, cp } on Done, null if dismissed. */
function cfSheet(start, priceOf) {
  return new Promise((done) => {
    let i = CONDS.indexOf(start.cond); if (i < 0) i = 0;
    let lo = start.cp > 0 && i > 0 ? i : Math.max(1, i), p = start.cp > 0 && i > 0 ? start.cp : i === 0 ? 100 : 0;
    const px = {};
    const ov = document.createElement("div"); ov.className = "ppm-ov cf-ov";
    const pos = (q) => `calc(10px + (100% - 20px) * ${q / 100})`;
    ov.innerHTML = `<div class="cf-s" role="dialog" aria-modal="true" aria-labelledby="cf-t">
      <div class="cf-grip"></div>
      <div class="cf-hd"><div><span class="mu" id="cf-t">Exact condition</span><b id="cf-l"></b></div><div class="cf-pr"><b id="cf-p"></b><span class="mu" id="cf-e"></span></div></div>
      <div class="cf-sel"><label>Better than<select id="cf-lo">${CONDS.slice(1).map((c, k) => `<option value="${k + 1}">${COND_CODE[c]}</option>`).join("")}</select></label>
        <label class="r">Worse than<select id="cf-hi">${CONDS.slice(0, 4).map((c, k) => `<option value="${k}">${COND_CODE[c]}</option>`).join("")}</select></label></div>
      <div class="cf-sl"><input type="range" id="cf-r" min="0" max="100" step="1">${[16.5, 33, 50, 67, 83.5].map((q) => `<i class="${q % 1 ? "mn" : ""}" data-q="${q}" style="left:${pos(q)}"></i>`).join("")}</div>
      <div class="cf-bw"><span id="cf-bub"></span></div>
      <div class="cf-ft"><span id="cf-ln"></span><b id="cf-mid"></b><span id="cf-hn"></span></div>
      <button type="button" class="ppm-x primary cf-done" data-cfa="done">Done</button></div>`;
    const $c = (id) => ov.querySelector("#" + id);
    const need = (k) => { if (k in px) return; px[k] = undefined; priceOf(CONDS[k]).then((v) => { px[k] = v; upd(); }); };
    const m = (k) => (px[k] === undefined ? "…" : px[k] > 0 ? money(px[k]) : "—");
    function upd() {
      const hi = lo - 1; need(lo); need(hi);
      $c("cf-lo").value = String(lo); $c("cf-hi").value = String(hi); $c("cf-r").value = String(p);
      const full = p === 0 || p === 100, nm = p === 0 ? CONDS[lo] : p === 100 ? CONDS[hi] : null;
      $c("cf-l").textContent = nm ? COND_CODE[nm] : cfName(CONDS[lo], p);
      const a = px[lo], b = px[hi], v = p === 0 ? a : p === 100 ? b : a > 0 && b > 0 ? a + (b - a) * p / 100 : null;
      $c("cf-p").textContent = v > 0 ? money(v) : a === undefined || b === undefined ? "…" : "—";
      $c("cf-e").textContent = full ? "TCGplayer market" : `est. between ${COND_CODE[CONDS[lo]]} and ${COND_CODE[CONDS[hi]]}`;
      $c("cf-ln").innerHTML = `<b>${COND_CODE[CONDS[lo]]}</b> <span class="mu">${m(lo)}</span>`;
      $c("cf-hn").innerHTML = `<span class="mu">${m(hi)}</span> <b>${COND_CODE[CONDS[hi]]}</b>`;
      $c("cf-mid").textContent = full ? "" : cfName(CONDS[lo], p);
      const bub = $c("cf-bub"); bub.textContent = p + "%"; bub.style.left = pos(p);
      $c("cf-r").setAttribute("aria-label", `Percent of the way from ${CONDS[lo]} to ${CONDS[hi]}`);
      ov.querySelectorAll(".cf-sl i").forEach((t) => t.classList.toggle("on", +t.dataset.q === p));
    }
    const close = (v) => { removeEventListener("keydown", key); ov.remove(); done(v); };
    const key = (e) => { if (e.key === "Escape") close(null); };
    ov.addEventListener("click", (e) => { if (e.target === ov) close(null); else if (e.target.closest("[data-cfa=done]")) close(p === 0 ? { cond: CONDS[lo], cp: 0 } : p === 100 ? { cond: CONDS[lo - 1], cp: 0 } : { cond: CONDS[lo], cp: p }); });
    ov.addEventListener("input", (e) => { if (e.target.id === "cf-r") { p = +e.target.value; upd(); } });
    ov.addEventListener("change", (e) => {
      const t = e.target;
      if (t.id === "cf-r") { let v = +t.value; for (const q of [33, 50, 67]) if (Math.abs(v - q) <= 2) v = q; p = v; }
      else if (t.id === "cf-lo") lo = +t.value; else if (t.id === "cf-hi") lo = +t.value + 1;
      upd();
    });
    addEventListener("keydown", key); document.body.appendChild(ov); upd(); $c("cf-r").focus();
  });
}
const DRNG = [["14", "2W"], ["30", "1M"], ["90", "3M"], ["365", "1Y"]];
const compsCache = new Map();
let detail = null, drng = "30", listY = 0;
// preview: a scanned card (not in the portfolio yet) shown on the comps page; previewTab: the tab to go back to
let preview = null, previewTab = "";
const detailItem = () => P.items.find((y) => y.id === detail) || (preview && preview.id === detail ? preview : null);
function gradeOf(x) { const m = /^(PSA|BGS|Beckett|CGC|TAG|SGC|ACE)\s*(\d+(?:\.5)?)/i.exec(x.grade || ""); return isGraded(x) && m ? { g: m[1].toUpperCase().replace("BECKETT", "BGS"), n: +m[2] } : null; }
function compQuery(x) { return [x.name.replace(/\s*\((?:\d+|jp|japanese)\)\s*$/i, ""), x.num, isGraded(x) ? shortGrade(x.grade) : ""].filter(Boolean).join(" "); }
const getJSON = (u) => fetch(u).then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || "error " + r.status); return j; });
// The condition being looked at: a raw condition ("Near Mint") or a grade ("PSA 10"). Starts at the card's own, from Collectr.
const RAWC = ["Near Mint", "Lightly Played", "Moderately Played", "Heavily Played", "Damaged"];
let dsel = "Near Mint";
const selGrade = (sel) => { const m = /^(PSA|BGS|CGC|TAG|SGC|ACE)\s(\d+(?:\.5)?)$/.exec(sel || ""); return m ? { g: m[1], n: +m[2] } : null; };
const ownSel = (x) => (gradeOf(x) ? shortGrade(x.grade) : RAWC.includes(x.cond) ? x.cond : "Near Mint");
const selLabel = (sel) => COND_CODE[sel] || sel;
function condOptions(x) { const o = [...RAWC]; for (const g of [ownSel(x), "PSA 10", "PSA 9", "CGC 10", "TAG 10"]) if (!o.includes(g)) o.push(g); return o; }
// eBay sellers write the card's name and its own number ("Arceus VSTAR GG70"), not Collectr's notes ("(Secret)")
// or gallery numbers in full ("GG70/GG70"), so those are trimmed before searching
const ebName = (n) => String(n || "").replace(/\s*\([^)]*\)/g, " ").replace(/\s+-\s+\S+$/, "").replace(/\s+/g, " ").trim();
const ebNum = (n) => { n = String(n || "").trim(); const m = /^([a-z]{1,4}\d{1,3}[a-z]?)\s*\/\s*[a-z]{1,4}\d{1,3}$/i.exec(n); return m ? m[1] : n; };
// a slab's card for the server, so its sold sales come from PokeInvest's record (by TCGplayer id and printing)
const slabArgs = (x) => (x.tcgId ? { tcg: String(x.tcgId), print: x.var || "", name: ebName(x.name), num: x.num || "", set: x.set || "" } : {});
function queryFor(x, sel) { const gi = selGrade(sel); return [ebName(x.name), ebNum(x.num), gi ? gi.g + " " + gi.n : ""].filter(Boolean).join(" "); }
function loadPart(key, make) { if (!compsCache.has(key)) { const p = make(); compsCache.set(key, p); p.catch(() => compsCache.delete(key)); } return compsCache.get(key); }
async function loadComps(x, sel) {
  const gi = selGrade(sel), grader = gi ? (["PSA", "BGS", "CGC", "TAG"].includes(gi.g) ? gi.g : "all") : "raw", out = { ebay: null, tcg: null, warn: [] };
  const eb = loadPart(x.id + "|e|" + (gi ? gi.g + gi.n : "raw"), () => getJSON("/api/listings?" + new URLSearchParams({ q: queryFor(x, sel), grader, ...(gi ? slabArgs(x) : {}) })));
  const tp = gi ? Promise.resolve(null) : loadPart(x.id + "|t", async () => {
    if (!x.tcgId) { try { const j = await getJSON("/api/cardimg?" + new URLSearchParams({ name: x.name, set: x.set || "", num: x.num || "", cat: x.cat || "" })); if (j.tcgId) { x.tcgId = j.tcgId; if (j.img) { x.img = j.img; x.big = j.big; } x.imgT = Date.now(); store(); } } catch {} }
    if (!x.tcgId) throw new Error("couldn't find this card on TCGplayer");
    return getJSON("/api/tcgplayer?id=" + encodeURIComponent(x.tcgId));
  });
  const [e, t] = await Promise.allSettled([eb, tp]);
  if (e.status === "fulfilled") { out.ebay = e.value; for (const w of e.value.warnings || []) out.warn.push("eBay: " + w); } else out.warn.push("eBay: " + e.reason.message + ".");
  if (t.status === "fulfilled") out.tcg = t.value; else out.warn.push("TCGplayer: " + t.reason.message + ".");
  return out;
}
// eBay titles that look like the card but aren't the card itself (an oversized copy, a metal or custom card, a box)
const EB_JUNK = /\b(jumbo|oversize|oversized|large size|giant|metal|gold plated|gold card|custom|art card|acrylic|slab case|box|collection|tin|pin|coin|sticker|poster|code)\b/i;
const tcCond = (c) => { c = String(c || "").toLowerCase(); return c.startsWith("near mint") ? "Near Mint" : c.startsWith("lightly") ? "Lightly Played" : c.startsWith("moderately") ? "Moderately Played" : c.startsWith("heavily") ? "Heavily Played" : c.startsWith("damaged") ? "Damaged" : ""; };
const isJp = (x) => /japan/i.test(x.set || "") || /\(jp\)/i.test(x.name);
// ref: a trusted price for this card (TCGplayer's market price). eBay sales far from it are almost always a different item.
function ebayData(x, j, sel, ref) {
  const gi = selGrade(sel), cc = COND_CODE[sel] || "NM", jp = isJp(x), cut = { junk: 0, far: 0, lang: 0 };
  const L = ((j && j.listings) || []).filter((l) => l.rel !== false && l.price > 0)
    .filter((l) => (gi ? l.grader === gi.g && l.grade === gi.n : !l.grader && (l.cond === cc || (!l.cond && cc === "NM"))))
    .filter((l) => { if (EB_JUNK.test(l.title || "") && !EB_JUNK.test(x.name)) return cut.junk++, false;
      if (jp ? l.lang && l.lang !== "jp" : l.lang && l.lang !== "en") return cut.lang++, false;
      if (ref && !gi && (l.price < ref * 0.4 || l.price > ref * 2.5)) return cut.far++, false; return true; });
  let sold = L.filter((l) => l.type === "Sold").map((l) => ({ s: "e", price: l.price, t: Date.parse(l.date), url: l.url, title: l.title }));
  if (sold.length >= 8) { const a = sold.map((p) => p.price).sort((u, w) => u - w), q1 = a[Math.floor(a.length * 0.25)], q3 = a[Math.floor(a.length * 0.75)], iq = q3 - q1;
    const k = sold.filter((p) => p.price >= q1 - 1.5 * iq && p.price <= q3 + 1.5 * iq); cut.far += sold.length - k.length; sold = k; }
  return { sold, act: L.filter((l) => l.type !== "Sold").map((l) => ({ price: l.price })), soldOn: !!(j && j.soldEnabled), cut };
}
function tcgData(x, j, sel) {
  if (!j || selGrade(sel)) return { sold: [], act: [], market: null, url: null, weeks: [] };
  const want = sel, lc = (s) => String(s || "").toLowerCase(), jp = isJp(x);
  const langOk = (l) => !l.lang || (jp ? /japan/i.test(l.lang) : /english/i.test(l.lang));
  const strict = !!x.var && [...(j.sold || []), ...(j.listings || []), ...(j.hist || [])].some((l) => lc(l.print) === lc(x.var));
  const ok = (l) => tcCond(l.cond) === want && langOk(l) && (!strict || lc(l.print) === lc(x.var));
  // weekly sale ranges, oldest first: [start ms, lowest, highest, qty, sales, market price, …]
  const weeks = (j.hist || []).filter(ok).flatMap((s) => s.b).sort((a, b) => a[0] - b[0]);
  let market = null; for (const b of weeks) if (b[5]) market = b[5];
  const sold = (j.sold || []).filter(ok).map((l) => ({ s: "t", price: l.price, t: Date.parse(l.date), url: j.url }));
  // TCGplayer only shows a few single sales to the public, so each week's lowest and highest sale are added as points too
  const pts = [...sold];
  for (const b of weeks) { const t0 = b[0], t1 = t0 + 7 * 864e5, vals = b[4] > 1 && b[2] > b[1] ? [[b[1], 0.3], [b[2], 0.7]] : [[b[2] || b[1], 0.5]];
    for (const [v, f] of vals) if (v && !sold.some((q) => q.t >= t0 && q.t < t1 && Math.abs(q.price - v) < 0.01)) pts.push({ s: "t", price: v, t: Math.min(Date.now(), t0 + 7 * 864e5 * f), url: j.url, wk: true }); }
  return { sold: pts, act: (j.listings || []).filter(ok).map((l) => ({ price: l.price })), market, url: j.url, weeks };
}
const pq = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), i = (s.length - 1) * p, lo = Math.floor(i); return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo); };
function stats(sold, act, days) {
  const now = Date.now(), from = now - days * 864e5, w = sold.filter((s) => s.t >= from && s.t <= now + 864e5).sort((a, b) => a.t - b.t), ps = w.map((s) => s.price);
  const mid = from + (now - from) / 2, a = w.filter((s) => s.t < mid).map((s) => s.price), b = w.filter((s) => s.t >= mid).map((s) => s.price);
  return { n: w.length, med: pq(ps, 0.5), lo: pq(ps, 0.1), hi: pq(ps, 0.9), p25: pq(ps, 0.25), p75: pq(ps, 0.75), last: w[w.length - 1] || null,
    trend: a.length >= 2 && b.length >= 2 ? (pq(b, 0.5) / pq(a, 0.5) - 1) * 100 : null, cheap: act.length ? Math.min(...act.map((l) => l.price)) : null, nAct: act.length, pts: w, from, now };
}
const m0 = (v) => (v == null ? "—" : v >= 100 ? "$" + Math.round(v).toLocaleString() : money(v));
const ago = (t) => { const d = Math.floor((Date.now() - t) / 864e5); return d <= 0 ? "today" : d === 1 ? "yesterday" : d + " days ago"; };
const trendTxt = (v) => (v == null ? "" : `<span class="${v >= 0 ? "up" : "dn"}">${v >= 0 ? "▲" : "▼"} ${Math.abs(v).toFixed(1)}%</span>`);
// The comps chart zooms like the eBay and TCGplayer charts: two fingers pinch and slide, the mouse wheel zooms,
// dragging the price axis (right) or the date axis (bottom) stretches that axis, and "Reset zoom" goes back.
let CG = null, cview = null, cpd0 = 0, cpc = null, cax = null;
const CPT = new Map(), CW = 358, CH = 190, CM = { l: 4, r: 46, t: 10, b: 22 };
function chartSVG(S, all, fairLo, fairHi) {
  if (!all.length) { CG = null; return `<div class="cdx-empty">No sales in this time range yet.</div>`; }
  const ps = all.map((p) => p.price); let lo = Math.min(...ps), hi = Math.max(...ps); const pad = (hi - lo) * 0.12 || hi * 0.1 || 1; lo = Math.max(0, lo - pad); hi += pad;
  CG = { S, all, fairLo, fairHi, full: { x0: S.from, x1: S.now, y0: lo, y1: hi } };
  return `<div id="cdxc">${chartInner()}</div>`;
}
function cClamp(v) { const f = CG.full, fw = f.x1 - f.x0, fh = f.y1 - f.y0, w = Math.min(fw, Math.max(6 * 3600e3, v.x1 - v.x0)), h = Math.min(fh, Math.max(fh / 200, v.y1 - v.y0));
  const x0 = Math.min(Math.max(v.x0, f.x0), f.x1 - w), y0 = Math.min(Math.max(v.y0, f.y0), f.y1 - h); return { x0, x1: x0 + w, y0, y1: y0 + h }; }
function cSet(v) { if (!CG) return; cview = cClamp(v); const f = CG.full; if (cview.x1 - cview.x0 >= (f.x1 - f.x0) * 0.999 && cview.y1 - cview.y0 >= (f.y1 - f.y0) * 0.999) cview = null; const b = $("cdxc"); if (b) b.innerHTML = chartInner(); }
function chartInner() {
  const { S, all, fairLo, fairHi } = CG, v = cview ? cClamp(cview) : CG.full, m = CM, W = CW, H = CH, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const X = (t) => m.l + ((t - v.x0) / (v.x1 - v.x0)) * iw, Y = (p) => m.t + (1 - (p - v.y0) / (v.y1 - v.y0)) * ih;
  const ys = nice((v.y1 - v.y0) / 4); let g = `<defs><clipPath id="cdxcp"><rect x="${m.l}" y="${m.t}" width="${iw}" height="${ih}"/></clipPath></defs>`;
  for (let y = Math.ceil(v.y0 / ys - 1e-9) * ys; y <= v.y1 + 1e-9; y += ys) g += `<line x1="0" x2="${m.l + iw}" y1="${Y(y).toFixed(1)}" y2="${Y(y).toFixed(1)}" class="cdx-g"/><text x="${W}" y="${(Y(y) + 3).toFixed(1)}" text-anchor="end" class="cdx-t">${m0(+y.toFixed(2))}</text>`;
  g += `<g clip-path="url(#cdxcp)">`;
  if (fairLo != null) g += `<rect x="${m.l}" y="${Y(fairHi).toFixed(1)}" width="${iw}" height="${Math.max(2, Y(fairLo) - Y(fairHi)).toFixed(1)}" class="cdx-band"/>`;
  if (all.length >= 3) { const n = all.length, mx = all.reduce((a, p) => a + p.t, 0) / n, my = all.reduce((a, p) => a + p.price, 0) / n;
    let num = 0, den = 0; for (const p of all) { num += (p.t - mx) * (p.price - my); den += (p.t - mx) ** 2; } const k = den ? num / den : 0;
    const t0 = Math.min(...all.map((p) => p.t)), t1 = S.now; g += `<line x1="${X(t0).toFixed(1)}" y1="${Y(my + k * (t0 - mx)).toFixed(1)}" x2="${X(t1).toFixed(1)}" y2="${Y(my + k * (t1 - mx)).toFixed(1)}" class="cdx-tr"/>`; }
  const r = cview ? 5 : 4.5;
  for (const p of all) { const x = X(Math.min(p.t, S.now)), y = Y(p.price); if (x < m.l - 8 || x > m.l + iw + 8 || y < m.t - 8 || y > m.t + ih + 8) continue;
    const tip = `${p.s === "e" ? "eBay" : "TCGplayer"} ${money(p.price)}, ${p.wk ? "week of " + new Date(p.t).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : ago(p.t)}`;
    g += p.s === "e" ? `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" class="cdx-e" data-u="${esc(p.url || "")}"><title>${esc(tip)}</title></circle>` : `<rect x="${(x - r + 1).toFixed(1)}" y="${(y - r + 1).toFixed(1)}" width="${2 * r - 2}" height="${2 * r - 2}" class="cdx-c" data-u="${esc(p.url || "")}"><title>${esc(tip)}</title></rect>`; }
  g += `</g>`;
  const span = (v.x1 - v.x0) / 864e5, lf = span > 180 ? { month: "short", year: "2-digit" } : span > 3 ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", hour: "numeric" };
  for (let i = 0; i <= 2; i++) { const t = v.x0 + ((v.x1 - v.x0) * i) / 2, lbl = i === 2 && v.x1 >= S.now - 3600e3 ? "Today" : new Date(t).toLocaleDateString(undefined, lf);
    g += `<text x="${i === 0 ? m.l : i === 2 ? m.l + iw : X(t)}" y="${H - 5}" text-anchor="${i === 0 ? "start" : i === 2 ? "end" : "middle"}" class="cdx-t">${lbl}</text>`; }
  const pc = (n, d) => ((n / d) * 100).toFixed(2) + "%";
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Every sale on both sites in this time range">${g}</svg>
  <div class="az ay" data-cz="y" style="top:0;right:0;width:${pc(m.r, W)};height:${pc(m.t + ih, H)}"></div><div class="az ax" data-cz="x" style="left:0;bottom:0;width:${pc(m.l + iw, W)};height:${pc(m.b, H)}"></div>
  ${cview ? `<div class="zc"><button class="rs" type="button" data-czr="1">Reset zoom</button></div>` : ""}`;
}
{
  const inC = (e) => e.target && e.target.closest && e.target.closest("#cdxc");
  const frac = (cx, cy) => { const b = $("cdxc").querySelector("svg").getBoundingClientRect(), s = b.width / CW; return { fx: ((cx - b.left) / s - CM.l) / (CW - CM.l - CM.r), fy: ((cy - b.top) / s - CM.t) / (CH - CM.t - CM.b) }; };
  const mid = () => { const [a, b] = [...CPT.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }, dist = () => { const [a, b] = [...CPT.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  function gesture(pf, nf, f) { const v = cview || CG.full, w = v.x1 - v.x0, h = v.y1 - v.y0, cx = v.x0 + pf.fx * w, cy = v.y1 - pf.fy * h, nw = w * f, nh = h * f;
    cSet({ x0: cx - nf.fx * nw, x1: cx - nf.fx * nw + nw, y0: cy - (1 - nf.fy) * nh, y1: cy - (1 - nf.fy) * nh + nh }); }
  document.addEventListener("pointerdown", (e) => { const box = inC(e); if (!box || !CG || (e.target.closest && e.target.closest("button"))) return;
    const z = e.target.dataset && e.target.dataset.cz;
    if (z) { cax = { id: e.pointerId, z, x: e.clientX, y: e.clientY, v: { ...(cview || CG.full) } }; try { box.setPointerCapture(e.pointerId); } catch {} e.preventDefault(); return; }
    CPT.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (CPT.size === 2) { cpd0 = dist(); cpc = mid(); CPT.forEach((_, id) => { try { box.setPointerCapture(id); } catch {} }); } });
  document.addEventListener("pointermove", (e) => { if (!CG) return;
    if (cax && e.pointerId === cax.id) { const dx = e.clientX - cax.x, dy = e.clientY - cax.y, v = cax.v;
      if (cax.z === "y") { const h = (v.y1 - v.y0) * Math.exp(dy * 0.008), c = (v.y0 + v.y1) / 2; cSet({ x0: v.x0, x1: v.x1, y0: c - h / 2, y1: c + h / 2 }); }
      else { const w = (v.x1 - v.x0) * Math.exp(-dx * 0.008); cSet({ x0: v.x1 - w, x1: v.x1, y0: v.y0, y1: v.y1 }); } return; }
    if (!CPT.has(e.pointerId)) return; CPT.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (CPT.size === 2) { const nd = dist(), mm = mid(); if (cpd0 && nd && cpc) gesture(frac(cpc.x, cpc.y), frac(mm.x, mm.y), cpd0 / nd); cpd0 = nd; cpc = mm; } });
  const up = (e) => { if (cax && e.pointerId === cax.id) { cax = null; return; } CPT.delete(e.pointerId); cpd0 = 0; cpc = null; };
  document.addEventListener("pointerup", up); document.addEventListener("pointercancel", up);
  document.addEventListener("wheel", (e) => { if (!inC(e) || !CG) return; e.preventDefault(); const c = frac(e.clientX, e.clientY); c.fx = Math.min(1, Math.max(0, c.fx)); c.fy = Math.min(1, Math.max(0, c.fy));
    const f = Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.003), v = cview || CG.full, w = v.x1 - v.x0, hh = v.y1 - v.y0, cx = v.x0 + c.fx * w, cy = v.y1 - c.fy * hh;
    cSet({ x0: cx - c.fx * w * f, x1: cx - c.fx * w * f + w * f, y0: cy - (1 - c.fy) * hh * f, y1: cy - (1 - c.fy) * hh * f + hh * f }); }, { passive: false });
  ["gesturestart", "gesturechange", "gestureend"].forEach((t) => document.addEventListener(t, (e) => { if (inC(e)) e.preventDefault(); }, { passive: false }));
  document.addEventListener("touchmove", (e) => { if (inC(e) && e.touches.length > 1 && e.cancelable) e.preventDefault(); }, { passive: false });
}
function siteCard(name, cls, head, main, S, extra) {
  return `<div class="cdx-site"><div class="cdx-sh"><span><i class="${cls}"></i>${name}</span>${trendTxt(S.trend)}</div>
  <div><div class="cdx-k">${head}</div><div class="cdx-big">${m0(main)}</div></div>
  <div><div class="cdx-k">Sold range</div><div class="cdx-v">${S.n ? m0(S.lo) + " – " + m0(S.hi) : "—"}</div></div>
  <div><div class="cdx-k">Sales · last sold</div><div class="cdx-v">${S.n}${S.last ? " · " + m0(S.last.price) : ""}</div></div>
  <div><div class="cdx-k">Cheapest for sale</div><div class="cdx-v">${S.cheap != null ? m0(S.cheap) + ` <span class="mu">of ${S.nAct}</span>` : "—"}</div></div>${extra || ""}</div>`;
}
function renderDetail(box, x) {
  const gi = gradeOf(x), sld = isSealed(x), meta = [x.set, x.num, x.var].filter(Boolean).map(esc).join(" · ") + (sld ? "" : " · " + esc(gi ? shortGrade(x.grade) : condLabel(x)));
  const pic = x.img ? `<a class="cdx-pic" href="${esc(x.tcgId ? "https://www.tcgplayer.com/product/" + encodeURIComponent(x.tcgId) : x.big || x.img)}" target="_blank" rel="noopener" aria-label="${esc(x.name)} on TCGplayer"><img src="${esc(x.big || x.img)}" alt="${esc(x.name)}"></a>` : `<span class="cdx-pic none" aria-hidden="true"></span>`;
  const head = (fair) => `<div class="cdx-top"><button class="pill" type="button" data-dx="back">‹ ${x === preview ? "Scan list" : "Portfolio"}</button>${x === preview ? `<span class="mu">Scanned, not in your portfolio yet</span>` : `<span><button class="pill sm2" type="button" data-alx="${x.id}">Set alert</button><button class="pill sm2" type="button" data-ed="${x.id}">Edit</button></span>`}</div>
  <div class="cdx-hd">${pic}<div class="cdx-hm"><div class="cdx-name"><span class="ptn" data-ptn="${x.id}" role="link" tabindex="0" title="Open on the TCGplayer tab">${esc(x.name)}</span></div><div class="mu">${meta}</div>
    <div class="cdx-frow">${fair}<div class="cdx-hb"><button class="btn" type="button" data-dx="tcg" aria-label="TCGplayer chart">TCGplayer</button><button class="btn o" type="button" data-dx="ebay" aria-label="eBay chart">eBay</button></div></div></div></div>
  <div class="seg cdx-rg" role="group" aria-label="Time range">${DRNG.map(([k, l]) => `<button type="button" data-dr="${k}" aria-pressed="${k === drng}">${l}</button>`).join("")}</div>
  ${sld ? "" : `<div class="tk cdx-cd" role="group" aria-label="Condition">${condOptions(x).map((c) => `<button class="pill" type="button" data-dc="${esc(c)}" aria-pressed="${c === dsel}">${esc(selLabel(c))}${c === ownSel(x) ? " ★" : ""}</button>`).join("")}</div>`}`;
  const sel = dsel, own = sel === ownSel(x), sgi = selGrade(sel);
  box.innerHTML = head(`<div class="cdx-fair"><div class="cdx-fl">Combined market price</div><div class="cdx-fv">…</div><div class="cdx-fs">Loading eBay and TCGplayer sales…</div></div>`);
  loadComps(x, sel).then((R) => {
    if (detail !== x.id || dsel !== sel) return;
    const days = +drng, T = tcgData(x, R.tcg, sel), E = ebayData(x, R.ebay, sel, T.market), SE = stats(E.sold, E.act, days), ST = stats(T.sold, T.act, days);
    { const from = Date.now() - days * 864e5, wn = T.weeks.filter((b) => b[0] + 7 * 864e5 >= from).reduce((n, b) => n + (b[4] || 0), 0); if (wn > ST.n) ST.n = wn; }
    const all = [...SE.pts, ...ST.pts], SA = stats(all, [], days), fair = SA.med ?? T.market ?? SE.cheap, n = all.length;
    const fairBox = `<div class="cdx-fair"><div class="cdx-fl">Combined market price</div>
      <div class="cdx-fr"><span class="cdx-fv">${m0(fair)}</span>${SA.trend != null ? `<span class="cdx-ft">${SA.trend >= 0 ? "▲" : "▼"} ${Math.abs(SA.trend).toFixed(1)}%</span>` : ""}</div>
      <div class="cdx-fs">${n ? `${m0(SA.p25)} – ${m0(SA.p75)} · ${n} sale${n === 1 ? "" : "s"}` : SA.med == null && T.market != null ? "TCGplayer market price · no recent sales" : "No sales in this range"}</div></div>`;
    const tcgNote = sgi ? `<div class="cdx-k" style="margin-top:2px">TCGplayer doesn't sell graded cards</div>` : "";
    box.innerHTML = head(fairBox) + `<div class="cdx-ch">${chartSVG(SA, all, SA.p25, SA.p75)}</div>
    <div class="cdx-lg"><span><i class="cdx-ie"></i>eBay</span><span><i class="cdx-it"></i>TCGplayer</span><span><i class="cdx-ib"></i>Usual range</span></div>
    <div class="cdx-sites">${siteCard("eBay", "cdx-ie", "Median sold", SE.med, SE, E.soldOn ? "" : `<div class="cdx-k">eBay sold data is off</div>`)}${siteCard("TCGplayer", "cdx-it", T.market != null ? "Market price" : "Median sold", T.market ?? ST.med, ST, tcgNote)}</div>
    <div class="sm">${sld ? "" : esc(sgi ? sel + " sales only." : sel + " raw sales only.")}${own || sld ? "" : " ★ marks your copy's condition."} Tap a dot to open that sale.${E.cut.junk + E.cut.far + E.cut.lang ? ` Left out ${E.cut.junk + E.cut.far + E.cut.lang} eBay result${E.cut.junk + E.cut.far + E.cut.lang === 1 ? "" : "s"} that looked like a different item (jumbo or metal cards, other languages, or prices far from TCGplayer's).` : ""}${R.warn.length ? " " + esc(R.warn.join(" ")) : ""}</div>`;
  }).catch((e) => { if (detail === x.id) box.innerHTML = head(`<div class="cdx-fair"><div class="cdx-fs">Couldn't load comps: ${esc(e.message)}</div></div>`); });
}
function openDetail(id) { if (!P.items.some((y) => y.id === id)) return; listY = scrollY; detail = id; cview = null; dsel = ownSel(P.items.find((y) => y.id === id)); editing = null; gpOpen(P.items.find((y) => y.id === id)); try { history.pushState({ ppd: id }, ""); } catch {} render(); scrollTo(0, 0); }
// toTab: leaving for the eBay or TCGplayer tab, so a scanned card's page doesn't reopen the scan list on top of it
function closeDetail(viaHistory, toTab) { if (!detail) return; const wasPreview = !!(preview && preview.id === detail); detail = null; preview = null; render(); scrollTo(0, listY); if (!viaHistory && history.state && history.state.ppd) try { history.back(); } catch {}
  // a scanned card's comps go back to the tab you were on, with the scan list open again
  if (wasPreview && !toTab) { const b = previewTab && previewTab !== "pf" && $("tb").querySelector(`[data-t="${previewTab}"]`); if (b) b.click(); sqOpen(true); } }
// comps for a card in the scan list, before it's added to the portfolio
function sqComp(id) {
  const it = sqItem(id), c = it && it.pick >= 0 ? it.cards[it.pick] : null; if (!c) return;
  const x = { ...sqToItem(it, ""), id: "scan-" + it.id + "-" + it.pick, qty: 0 };
  if (!x.tcgId && c.tcgId) x.tcgId = c.tcgId;
  previewTab = typeof tab === "string" ? tab : ""; sqListMark(); const ov = $("ppscan"); if (ov) ov.remove(); sqView = null; syncScrollLock();
  const b = $("tb").querySelector('[data-t="pf"]'); if (b && tab !== "pf") b.click();
  preview = x; listY = 0; detail = x.id; cview = null; dsel = ownSel(x); editing = null; try { history.pushState({ ppd: x.id }, ""); } catch {} render(); scrollTo(0, 0);
}
addEventListener("popstate", () => { if (detail) closeDetail(true); });

/* ---------- pop-up windows and short notices ---------- */
// modal({ title, text, buttons: [{ label, value, kind: "primary" | "danger" }] }) → the tapped button's value, or null if dismissed
function modal({ title, text, buttons }) {
  return new Promise((done) => {
    const ov = document.createElement("div"); ov.className = "ppm-ov";
    ov.innerHTML = `<div class="ppm" role="dialog" aria-modal="true" aria-labelledby="ppm-t"><h3 id="ppm-t">${esc(title)}</h3>${text ? `<p>${text}</p>` : ""}
      <div class="ppm-b">${buttons.map((b, i) => `<button type="button" class="ppm-x ${b.kind || ""}" data-i="${i}">${esc(b.label)}</button>`).join("")}</div></div>`;
    const prev = document.activeElement, close = (v) => { removeEventListener("keydown", key); ov.remove(); try { prev && prev.focus && prev.focus(); } catch {} done(v); };
    const key = (e) => { if (e.key === "Escape") close(null); };
    ov.addEventListener("click", (e) => { const b = e.target.closest("[data-i]"); if (b) close(buttons[+b.dataset.i].value); else if (e.target === ov) close(null); });
    addEventListener("keydown", key); document.body.appendChild(ov); (ov.querySelector(".ppm-x.primary") || ov.querySelector(".ppm-x")).focus();
  });
}
let toastT;
// Copy a share link, with a small "Link copied" pop-up right above the button (and the button reads "Copied ✓" for a moment).
// Older browsers without the clipboard API copy through a hidden text box; if nothing works, the link is shown to copy by hand.
async function copyLink(btn, url) {
  let ok = false;
  try { await navigator.clipboard.writeText(url); ok = true; } catch {
    try { const ta = document.createElement("textarea"); ta.value = url; ta.setAttribute("readonly", ""); ta.style.cssText = "position:fixed;top:0;left:0;opacity:0"; document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, url.length); ok = document.execCommand("copy"); ta.remove(); } catch {}
  }
  if (!ok) { toast(url); return; }
  if (navigator.vibrate) try { navigator.vibrate(15); } catch {}
  document.querySelectorAll(".cp-pop").forEach((n) => n.remove());
  const pop = document.createElement("div"); pop.className = "cp-pop"; pop.setAttribute("role", "status"); pop.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>Link copied`;
  document.body.appendChild(pop);
  const r = btn && btn.isConnected ? btn.getBoundingClientRect() : null;
  if (r && r.width) { const w = pop.offsetWidth; pop.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + "px"; pop.style.top = Math.max(8, r.top - pop.offsetHeight - 8) + "px"; }
  else { pop.style.left = Math.max(8, (innerWidth - pop.offsetWidth) / 2) + "px"; pop.style.top = "calc(20px + env(safe-area-inset-top,0px))"; }
  requestAnimationFrame(() => pop.classList.add("show"));
  setTimeout(() => { pop.classList.remove("show"); setTimeout(() => pop.remove(), 250); }, 1800);
  if (btn && btn.isConnected) { const was = btn.textContent; btn.textContent = "Copied ✓"; btn.disabled = true; setTimeout(() => { if (btn.isConnected) { btn.textContent = was; btn.disabled = false; } }, 1800); }
}
function toast(msg, action) {
  let t = $("ppt"); if (!t) { t = document.createElement("div"); t.id = "ppt"; t.setAttribute("role", "status"); document.body.appendChild(t); }
  t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ""}`; t.className = "show";
  if (action) t.querySelector("button").onclick = () => { t.className = ""; action.run(); };
  clearTimeout(toastT); toastT = setTimeout(() => (t.className = ""), 4500);
}

/* ---------- add a card from the TCGplayer tab ---------- */
// Called by the TCGplayer tab's "Add to portfolio" button with the card on screen, its printing and the conditions picked there.
window.ppAddFromTcg = async (c, print, conds, slab) => {
  if (!c) return;
  const name = String(c.name || "").replace(/\s+-\s+[\w/]+$/, "").trim(), cond = slab ? "Near Mint" : conds && conds.length === 1 ? conds[0] : "Near Mint";
  const v = slab ? (slab.px > 0 ? { price: slab.px } : null) : (c.variants || []).find((k) => k.print === print && k.cond === cond && (k.lang || "English") === "English") || (c.variants || []).find((k) => k.print === print && k.cond === cond);
  const folders = [...new Set(P.items.filter((x) => x.qty > 0 && x.pf).map((x) => x.pf))].sort();
  let pf = folders[0] || "";
  if (folders.length > 1) {
    pf = await modal({ title: "Add to which portfolio?", text: `${esc(name)} · ${esc(c.set || "")}<br><span class="mu">${esc(slab ? slab.grade : cond)}${print ? " · " + esc(print) : ""} · 1 copy. You can change these later with Edit.</span>`,
      buttons: [...folders.map((f, i) => ({ label: f, value: f, kind: i === 0 ? "primary" : "" })), { label: "Cancel", value: null, kind: "plain" }] });
    if (pf == null) return;
  }
  const tid = c.tcgId || (String(c.tcgUrl || "").match(/product\/(\d+)/) || [])[1] || null;
  const x = { id: uid(), pf, cat: "Pokemon", set: c.set || "", name, num: c.numberText || (c.number && c.printedTotal && /^\d+$/.test(c.number) ? `${c.number}/${c.printedTotal}` : c.number || ""), rarity: c.rarity || "", var: print || "", grade: slab ? slab.grade : "Ungraded", cond, cost: 0, qty: 1,
    mkt: v && v.price != null ? +v.price : null, ...(v && v.price != null ? { mktV: 2, pT: Date.now() } : {}), ovr: 0, watch: false, added: today(), notes: "", tcgId: tid, ...(tid ? { tcgSure: true } : {}),
    img: tid ? `https://tcgplayer-cdn.tcgplayer.com/product/${tid}_200w.jpg` : undefined, big: tid ? `https://tcgplayer-cdn.tcgplayer.com/product/${tid}_400w.jpg` : undefined, imgT: tid ? Date.now() : 0 };
  const same = P.items.find((y) => y.qty > 0 && keyOf(y) === keyOf(x));
  if (same) { same.qty += 1; if (x.mkt != null) same.mkt = x.mkt; } else P.items.push(x);
  store(); snap(); render();
  toast(same ? `Added another ${name} to ${pf || "your portfolio"} (now ${same.qty})` : `Added ${name} to ${pf || "your portfolio"}`,
    { label: "View", run: () => { const b = $("tb").querySelector('[data-t="pf"]'); if (b) b.click(); view = pf || "all"; findTxt = ""; render(); scrollTo({ top: 0, behavior: "smooth" }); } });
};


/* ---------- a Chinese card from the search bar (TCGdex; TCGplayer sells no Chinese cards) ---------- */
// Its picture, name (Chinese and English), set and number; a price estimate from eBay listings (asking prices, not
// sales) that you can change; links to eBay sold listings and PriceCharting; and Add to portfolio or ⇄ Trade.
window.ppCnCard = async (c0) => {
  const old = $("ppcn"); if (old) old.remove();
  const ov = document.createElement("div"); ov.className = "ppm-ov"; ov.id = "ppcn";
  let c = { ...c0 }, est = undefined, cond = "Near Mint", px = "", busy = false;
  const close = () => { removeEventListener("keydown", key); ov.remove(); }, key = (e) => { if (e.key === "Escape") close(); };
  const label = () => (c.en ? `${c.en} (CN)` : c.name);
  const paint = () => {
    const pm = ov.querySelector(".ppm"), top = pm ? pm.scrollTop : 0, typed = ov.querySelector("#cn-px"); if (typed) px = typed.value;
    ov.innerHTML = `<div class="ppm" role="dialog" aria-modal="true" aria-labelledby="cn-t">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px"><div style="min-width:0"><h3 id="cn-t" style="margin:0">${esc(c.name)}</h3>${c.en ? `<div style="font-weight:700">${esc(c.en)}</div>` : ""}
        <div class="mu" style="font-size:13px">${esc([c.set, c.setCode, c.numberText ? "#" + c.numberText : ""].filter(Boolean).join(" · "))}</div><div class="mu" style="font-size:12.5px">${esc(c.langName || "Chinese")}${c.rarity && c.rarity !== c.langName ? " · " + esc(c.rarity) : ""}</div></div>
        <button type="button" class="pill" data-cnx="1">Close</button></div>
      ${c.big || c.image ? `<img src="${esc(c.big || c.image)}" alt="" style="display:block;width:62%;max-width:250px;margin:12px auto;border-radius:10px" onerror="this.remove()">` : ""}
      <div class="cs" style="margin-top:8px;font-size:13.5px">${est === undefined ? `<span class="mu">Checking eBay listings for a price…</span>`
        : !est || est.price == null ? `<span class="mu">No eBay listings found for this card. Set your own price below.</span>`
        : `<div>eBay asking price <b style="font-size:17px">${money(est.price)}</b></div><div class="mu" style="font-size:12.5px">Middle of ${est.n} listing${est.n === 1 ? "" : "s"}${est.n > 1 ? ` (${money(est.low)}–${money(est.high)})` : ""}. Asking prices, not sales: TCGplayer sells no Chinese cards.</div>`}
        ${est ? `<div style="display:flex;gap:14px;margin-top:6px;flex-wrap:wrap"><a href="${esc(est.soldUrl)}" target="_blank" rel="noopener" style="color:var(--link);font-weight:700">eBay sold listings ↗</a><a href="${esc(est.pcUrl)}" target="_blank" rel="noopener" style="color:var(--link);font-weight:700">PriceCharting ↗</a></div>` : ""}</div>
      <div class="pg" style="margin-top:10px"><label>Condition<select id="cn-cond">${CONDS.map((k) => `<option ${k === cond ? "selected" : ""}>${k}</option>`).join("")}</select></label>
        <label>Price each ($)<input id="cn-px" type="number" min="0" step="any" inputmode="decimal" value="${esc(px)}" placeholder="${est && est.price != null ? money(est.price) : "Your price"}"></label></div>
      <div class="ppm-b" style="margin-top:12px"><button type="button" class="ppm-x primary" data-cnadd="1" ${busy ? "disabled" : ""}>Add to portfolio</button><button type="button" class="ppm-x" data-cntr="1" ${busy ? "disabled" : ""}>⇄ Trade</button></div></div>`;
    const npm = ov.querySelector(".ppm"); if (npm) npm.scrollTop = top;
  };
  const price = () => { const v = num(($("cn-px") || {}).value); return v > 0 ? v : est && est.price > 0 ? est.price : null; };
  ov.addEventListener("change", (e) => { if (e.target.id === "cn-cond") cond = e.target.value; });
  ov.addEventListener("click", async (e) => {
    if (e.target === ov || e.target.closest("[data-cnx]")) return close();
    if (e.target.closest("[data-cnadd]")) {
      const folders = [...new Set(P.items.filter((x) => x.qty > 0 && x.pf).map((x) => x.pf))].sort();
      let pf = folders[0] || "";
      if (folders.length > 1) { pf = await modal({ title: "Add to which portfolio?", text: `${esc(label())} · ${esc(c.set || "")}`, buttons: [...folders.map((f, i) => ({ label: f, value: f, kind: i === 0 ? "primary" : "" })), { label: "Cancel", value: null, kind: "plain" }] }); if (pf == null) return; }
      const typed = num(($("cn-px") || {}).value), e0 = est && est.price > 0 ? est.price : null;
      const x = { id: uid(), pf, cat: "Pokemon", set: `${c.set || c.setCode || "Chinese"} (${c.langName || "Chinese"})`, name: label(), num: c.numberText || c.number || "", rarity: c.rarity || "", var: "", grade: "Ungraded", cond, cost: 0, qty: 1,
        mkt: e0, ...(e0 ? { mktSrc: "ebay", pT: Date.now() } : {}), ovr: typed > 0 && typed !== e0 ? typed : 0, watch: false, added: today(), notes: c.en ? c.name : "", src: "tcgdex", tdId: c.tdId,
        img: c.image || null, big: c.big || null, imgT: Date.now() };
      const same = P.items.find((y) => y.qty > 0 && keyOf(y) === keyOf(x));
      if (same) same.qty += 1; else P.items.push(x);
      store(); snap(); render(); close();
      toast(same ? `Added another ${label()} (now ${same.qty})` : `Added ${label()} to ${pf || "your portfolio"}`, { label: "View", run: () => { const b = $("tb").querySelector('[data-t="pf"]'); if (b) b.click(); view = pf || "all"; findTxt = ""; render(); scrollTo({ top: 0, behavior: "smooth" }); } });
    } else if (e.target.closest("[data-cntr]")) {
      const side = await trPickSide(1); if (!side) return;
      const r = trAddAny({ name: label(), set: `${c.set || c.setCode || "Chinese"} (${c.langName || "Chinese"})`, num: c.numberText || c.number || "", var: "", cond, grade: "", img: c.image || "", qty: 1, px: price() }, side);
      trSave(); if (!tradeOpen) render(); else trDraw(); close();
      if (r === "full") toast("Already in the trade at the full quantity you own", { label: "Open trade", run: trGoOpen }); else trAddedToast(1, side, 0);
    }
  });
  addEventListener("keydown", key); document.body.appendChild(ov); paint();
  // the full card (for its English name), then eBay's listings for it
  try { const j = await getJSON("/api/cncard?" + new URLSearchParams({ lang: c.lang, id: c.tdId })); c = { ...c, ...j }; } catch {}
  if (document.body.contains(ov)) paint();
  try { est = await getJSON("/api/cnprice?" + new URLSearchParams({ en: c.en || "", code: c.setCode || "", n: c.numberText || c.number || "" })); } catch { est = null; }
  if (document.body.contains(ov)) paint();
};
document.addEventListener("click", (e) => {
  const b = e.target.closest && e.target.closest("[data-pfv]"); if (!b) return;
  e.stopPropagation(); pfLayout = b.dataset.pfv; try { localStorage.setItem("pp_pfview", pfLayout); } catch {} renderList();
}, true);
/* ---------- swipe a card left to show the trash can ---------- */
let sw = null, swJust = 0;
// fingers on the screen: a second finger means a pinch (zoom), so any swipe in progress is dropped
const swFingers = new Set();
const swCancel = () => { if (!sw) return; const s = sw; sw = null; s.c.classList.remove("drag"); s.c.style.transform = ""; if (s.on) swJust = Date.now(); };
document.addEventListener("pointerdown", (e) => { if (e.pointerType === "touch") { swFingers.add(e.pointerId); if (swFingers.size > 1) swCancel(); } }, true);
const swLift = (e) => swFingers.delete(e.pointerId);
document.addEventListener("pointerup", swLift, true); document.addEventListener("pointercancel", swLift, true);
document.addEventListener("touchstart", (e) => { if (e.touches.length > 1) swCancel(); }, { passive: true, capture: true });
const closeSwipes = (except) => document.querySelectorAll("#pf .pr.open").forEach((r) => r !== except && r.classList.remove("open"));
document.addEventListener("pointerdown", (e) => {
  const c = e.target.closest && e.target.closest("#pf .prc"); if (!c || c.closest(".pfg") || selMode || e.button > 0 || swFingers.size > 1 || e.target.closest("button,a,input,select,label")) return;
  const row = c.parentNode; sw = { id: e.pointerId, row, c, x: e.clientX, y: e.clientY, base: row.classList.contains("open") ? -84 : 0, on: false };
});
document.addEventListener("pointermove", (e) => {
  if (!sw || e.pointerId !== sw.id) return; if (swFingers.size > 1) return swCancel(); const dx = e.clientX - sw.x, dy = e.clientY - sw.y;
  if (!sw.on) { if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.2) { sw.on = true; sw.c.classList.add("drag"); closeSwipes(sw.row); try { sw.c.setPointerCapture(e.pointerId); } catch {} } else if (Math.abs(dy) > 10) { sw = null; return; } }
  if (sw.on) sw.c.style.transform = `translateX(${Math.min(0, Math.max(-130, sw.base + dx))}px)`;
});
const swEnd = (e) => {
  if (!sw || e.pointerId !== sw.id) return; const s = sw; sw = null; if (!s.on) return;
  const t = s.base + (e.clientX - s.x); s.c.classList.remove("drag"); s.c.style.transform = ""; s.row.classList.toggle("open", t < -40); swJust = Date.now();
};
document.addEventListener("pointerup", swEnd); document.addEventListener("pointercancel", swEnd);
async function askRemove(id) {
  const x = P.items.find((y) => y.id === id); if (!x) return;
  const ok = await modal({ title: "Are you sure you want to remove this item from your portfolio?", text: esc(x.name) + (x.set ? ` · ${esc(x.set)}` : ""), buttons: [{ label: "Yes", value: true, kind: "danger" }, { label: "No", value: false, kind: "primary" }] });
  if (!ok) { closeSwipes(); return; }
  P.items = P.items.filter((y) => y.id !== id); if (editing === id) editing = null; store(); snap(); render();
  toast(`Removed ${x.name}`);
}

/* ---------- prices for cards that came in without one (TCGplayer market price) ---------- */
// Cards added from a Collectr link (or by hand) have no price yet. They're looked up a couple at a time through the
// same server lookup as the pictures, then saved with the card. Lookups that found nothing are retried after 3 days.
let pfq = [], pfRunning = 0, pfTotal = 0, pfDone = 0;
// Each card gets TCGplayer's market price for its own condition and printing. Cards whose price came from TCGplayer's
// search (older versions, which ignored condition and printing) are looked up again. Prices from a Collectr file and
// your own prices are left alone (the TCGplayer price is still fetched behind them, for when they are removed);
// graded cards have no TCGplayer price.
// every raw card gets TCGplayer's price for its condition and printing, including ones that came in with Collectr's
// price (that one stays until TCGplayer's arrives). Graded and Japanese cards keep Collectr's. A failed lookup is
// tried again a day later.
// TCGplayer's price for every raw card (Japanese included), for its condition and printing, refreshed once a day.
// Collectr's price shows only until TCGplayer's arrives. Graded cards keep Collectr's: TCGplayer sells no graded cards.
const needsPrice = (x, now) => x.qty > 0 && !isGraded(x) && (((x.mktV !== 2 || now - (x.pT || 0) > 864e5) && !(x.pTry && now - x.pTry < 864e5)) || (cfOn(x) && !(x.mktHi > 0) && !(x.pHiTry && now - x.pHiTry < 864e5)));
function fillPrices() {
  // graded prices found here are looked at again every 3 days (the old one stays if nothing newer is found)
  for (const x of P.items) if (x.qty > 0 && isGraded(x) && !gpNow.has(x) && !(x.pTry && Date.now() - x.pTry < 864e5) && ((gpSrc(x) && Date.now() - (x.pT || 0) > 3 * 864e5) || x.gWant)) gpLook(x);
  const now = Date.now(), want = P.items.filter((x) => needsPrice(x, now) && !pfq.includes(x));
  if (!want.length) return; pfq.push(...want); pfTotal += want.length; pricePump(); pfProgress();
}
// the TCGplayer price lookup's progress: "N of M" and a bar that fills as cards are priced
const pfBusy = () => pfq.length > 0 || pfRunning > 0;
function pfBarHTML() {
  const on = pfBusy() && pfTotal > 0, pc = on ? Math.min(100, (pfDone / pfTotal) * 100) : 0;
  return `<div class="pfb" id="pfb" role="progressbar" aria-label="TCGplayer prices looked up" aria-valuemin="0" aria-valuemax="${pfTotal}" aria-valuenow="${pfDone}"${on ? "" : " hidden"}><i style="width:${pc.toFixed(1)}%"></i></div>`;
}
const pfText = () => (pfBusy() && pfTotal > 0 && !pending ? `Looking up TCGplayer prices: ${pfDone.toLocaleString()} of ${pfTotal.toLocaleString()} (${Math.floor((pfDone / pfTotal) * 100)}%)…` : "");
function pfProgress() {
  const s = $("pfs"), b = $("pfb"), on = pfBusy() && pfTotal > 0;
  if (s && !pending) s.textContent = pfText();
  if (b) { b.hidden = !on; b.setAttribute("aria-valuemax", pfTotal); b.setAttribute("aria-valuenow", pfDone); b.firstElementChild.style.width = (on ? Math.min(100, (pfDone / pfTotal) * 100) : 0).toFixed(1) + "%"; }
}
/* A graded card's own price: when you add or change a grade, the raw price goes and the price for that grade is looked
   up: another copy of the same slab in your portfolio, then PokeInvest's median of real sales, then PSA's sold record
   (PSA slabs, only when it's surely the same card). No eBay lookups, and never an estimate from the raw price. */
const gpNow = new Set(); let gpLine = Promise.resolve();
const gpSrc = (x) => isGraded(x) && (x.mktSrc === "pi" || x.mktSrc === "psa"); // priced here, not by Collectr
// a graded card still holding the raw price it had before its grade was added
const gpStale = (x) => isGraded(x) && x.mktV === 2 && !x.mktSrc;
// the 10s that sell apart from an ordinary 10: a Beckett Black Label, and CGC's and TAG's Pristine 10 (a plain BGS 10
// is already called Pristine)
function gpTier(x) { const g = x.grade || ""; return /black\s*label/i.test(g) ? "black" : /pristine|perfect/i.test(g) && !/^(BGS|Beckett)/i.test(g) ? "pristine" : ""; }
const PI_GRADERS = ["PSA", "BGS", "CGC", "TAG", "ACE", "SGC"]; // the companies PokeInvest prices
async function gpFind(x, open) {
  const gi = selGrade(shortGrade(x.grade));
  if (!gi) return { why: "type the grader and number, like PSA 10" };
  if (langOf(x) === "other") return { why: "no graded prices for this language" };
  const twin = P.items.find((y) => y !== x && y.mkt > 0 && isGraded(y) && !gpStale(y) && !(gpSrc(y) && !(Date.now() - y.pT < 864e5)) && gpTier(y) === gpTier(x) && shortGrade(y.grade) === shortGrade(x.grade) && mVar(y.var) === mVar(x.var) && mName(y.name) === mName(x.name) && mNum(y.num) === mNum(x.num) && mSetFit(x, y) > 0);
  if (twin) return { px: twin.mkt, src: twin.mktSrc, note: twin.mktNote, t: twin.pT };
  if (!x.tcgId) { const j = await getJSON("/api/cardimg?" + new URLSearchParams({ name: x.name, set: x.set || "", num: x.num || "", cat: x.cat || "" })).catch(() => null);
    if (j && j.tcgId) { x.tcgId = j.tcgId; if (!x.img && j.img) { x.img = j.img; x.big = j.big; x.imgT = Date.now(); } } }
  const card = { tcg: x.tcgId || "", print: x.var || "", name: ebName(x.name), num: x.num || "", set: x.set || "" }, ask = async (u, q) => { try { const r = await fetch(u + new URLSearchParams(q)), j = await r.json(); return r.ok ? j : { fail: r.status !== 404 }; } catch { return { fail: true }; } };
  let fail = false;
  if (x.tcgId && PI_GRADERS.includes(gi.g)) { const j = await ask("/api/slab?", { ...card, grader: gi.g, grade: String(gi.n), tier: gpTier(x), ...(open ? { open: "1" } : {}) }); if (j.px > 0) return { px: j.px, src: "pi", note: j.note, t: j.at }; fail = !!j.fail; }
  if (gi.g === "PSA") { const j = await ask("/api/psaprice?", { ...card, grade: String(gi.n), jp: isJp(x) ? "1" : "" }); if (j.px > 0 && (j.sure || j.saved)) return { px: j.px, src: "psa", note: j.note }; }
  return { why: fail ? "graded prices didn't answer, trying again tomorrow" : `no ${grShow(x.grade)} sales found`, fail };
}
// opt.fresh: the grade just changed, so the raw price and (if you didn't retype it) your own raw price go;
// opt.say: tell you how it went
function gpLook(x, opt = {}) {
  const key = [x.grade, x.var, x.name, x.num].join("|"), same = () => P.items.includes(x) && isGraded(x) && [x.grade, x.var, x.name, x.num].join("|") === key;
  if (opt.fresh) { x.mkt = null; for (const k of ["mktV", "mktSrc", "mktNote", "mktEst", "mktLive", "mktHi", "pHiT", "pT", "pWhy", "cp"]) delete x[k]; x.gWant = true; }
  const i = pfq.indexOf(x); if (i >= 0) { pfq.splice(i, 1); pfTotal = Math.max(0, pfTotal - 1); }
  gpNow.add(x);
  return (gpLine = gpLine.then(async () => {
    if (!same()) return;
    const f = await gpFind(x, opt.open).catch(() => ({ why: "graded prices didn't answer, trying again tomorrow" })); if (!same()) return;
    x.pTry = Date.now(); const g = grShow(x.grade);
    if (f.px > 0) {
      const own = opt.dropOwn && x.ovr > 0 ? x.ovr : 0; if (own) x.ovr = 0;
      x.mkt = f.px; delete x.mktV; delete x.mktEst; delete x.pWhy; delete x.gWant; x.pT = f.t || Date.now();
      if (f.src) { x.mktSrc = f.src; x.mktNote = f.note || ""; } else { delete x.mktSrc; delete x.mktNote; }
      if (opt.say) toast(`${x.name} is now at its ${g} price: ${money(f.px)}${own ? ` (replaced your ${money(own)} raw price)` : ""}`);
    } else if (x.mkt == null) { x.pWhy = f.why; if (!f.fail) delete x.gWant; if (opt.say) toast(`${x.name}: ${f.why}${x.ovr > 0 ? ". Your own price is kept." : ". You can type one under Your price in Edit."}`); }
  }).catch(() => {}).then(() => { gpNow.delete(x); store(); snap(); if (!detail && !editing && !tradeOpen) (gpNow.size ? renderList : render)(); }));
}
// opening a slab priced here looks its price up again once it's over a day old (otherwise it waits for its 3 days)
function gpOpen(x) { if (x && x !== preview && gpSrc(x) && !gpNow.has(x) && !(Date.now() - x.pT < 864e5) && !(Date.now() - x.pTry < 36e5)) gpLook(x, { open: true }); }
async function priceOne(x) {
  if (isGraded(x)) return true; // graded while it waited in line: TCGplayer's raw price isn't its price
  if (langOf(x) === "other") { x.pWhy = "TCGplayer doesn't sell cards in this language"; return false; }
  if (!x.tcgId) { const j = await getJSON("/api/cardimg?" + new URLSearchParams({ name: x.name, set: x.set || "", num: x.num || "", cat: x.cat || "" })).catch(() => null);
    if (j && j.tcgId) { x.tcgId = j.tcgId; if (!x.img && j.img) { x.img = j.img; x.big = j.big; x.imgT = Date.now(); } } }
  if (!x.tcgId) { x.pWhy = "not found on TCGplayer"; return false; }
  // a live price set in the last day (from the trade analyzer) isn't replaced by the slower weekly figure
  if (cfOn(x) && (!(x.mktHi > 0) || Date.now() - (x.pHiT || 0) > 864e5)) await priceHi(x);
  if (x.mktLive && x.mktV === 2 && Date.now() - x.mktLive < 864e5 && x.mkt > 0) return true;
  const j = await getJSON("/api/tcgprice?" + new URLSearchParams({ id: x.tcgId, cond: x.cond || "Near Mint", print: x.var || "", jp: isJp(x) ? "1" : "" })).catch(() => null);
  if (isGraded(x)) return true;
  if (!j) { x.pWhy = "TCGplayer didn't answer, trying again tomorrow"; return false; }
  if (!(j.market > 0)) { x.pWhy = j.why || "no TCGplayer price"; return false; }
  x.mkt = j.market; x.mktEst = !!j.est; x.mktV = 2; x.pT = Date.now(); delete x.mktSrc; delete x.pWhy; return true;
}
// an in-between card's second price: TCGplayer's for the next better condition
async function priceHi(x) {
  if (!cfOn(x) || !x.tcgId) return; x.pHiTry = Date.now();
  const j = await getJSON("/api/tcgprice?" + new URLSearchParams({ id: x.tcgId, cond: cfHi(x.cond), print: x.var || "", jp: isJp(x) ? "1" : "" })).catch(() => null);
  if (j && j.market > 0) { x.mktHi = j.market; x.pHiT = Date.now(); }
}
function pricePump() {
  while (pfRunning < 2 && pfq.length) {
    const x = pfq.shift(); pfRunning++;
    priceOne(x).then((ok) => {
      pfRunning--; pfDone++; x.pTry = Date.now(); if (!ok && x.pT && x.mktV !== 2) { x.mkt = null; x.mktEst = false; }
      pfProgress();
      clearTimeout(saveT); saveT = setTimeout(store, 1500);
      if (!pfq.length && !pfRunning) { pfTotal = pfDone = 0; store(); snap(); if (!detail && !editing) render(); }
      else pricePump();
    });
  }
}

/* ---------- import from a Collectr showcase link (bookmark) ---------- */
// The "Send to Price Plot" bookmark runs on the showcase page in the person's own browser, reads the cards that page
// loaded, opens Price Plot at #collectr-import and hands the cards over with postMessage.
const COLLECTR_ORIGIN = /^https:\/\/([a-z0-9-]+\.)*getcollectr\.com$/;
let cimp = null; // { status: "waiting" | "ready" | "error", items, raw, msg }
function flat(o, pre = "", out = {}, depth = 0) {
  if (!o || typeof o !== "object" || depth > 3) return out;
  for (const [k, v] of Object.entries(o)) { const key = (pre ? pre + "." : "") + k.toLowerCase();
    if (v && typeof v === "object" && !Array.isArray(v)) flat(v, key, out, depth + 1); else if (v != null && typeof v !== "object") out[key] = v; }
  return out;
}
function pick(f, re, not) { for (const [k, v] of Object.entries(f)) { const leaf = k.split(".").pop(), full = k.replace(/\./g, "_"); if ((re.test(leaf) || re.test(full)) && !(not && not.test(k)) && String(v).trim() !== "") return v; } return null; }
const COND_NAMES = { nm: "Near Mint", lp: "Lightly Played", mp: "Moderately Played", hp: "Heavily Played", dmg: "Damaged", d: "Damaged" };
function normCond(c) { const s = String(c || "").trim(), l = s.toLowerCase(); if (!s) return "Near Mint";
  return l === "sealed" || l === "unopened" ? "Sealed" : l.startsWith("near mint") || l === "mint" ? "Near Mint" : l.startsWith("lightly") ? "Lightly Played" : l.startsWith("moderately") ? "Moderately Played" : l.startsWith("heavily") ? "Heavily Played" : l.startsWith("damaged") ? "Damaged" : COND_NAMES[l] || s; }
function mapCollectr(o) {
  const f = flat(o);
  const name = pick(f, /^(product_?name|card_?name|name|title)$/, /(collection|portfolio|group|set|user|account|condition|grad|rarity|category|line)[^.]*\./);
  if (!name) return null;
  const co0 = pick(f, /^(grad(e|ing)_?(company|service|provider|er)|grader|company)$/), company = /^(ungraded|raw|none|n\/?a)$/i.test(String(co0 ?? "").trim()) ? null : co0, gval = pick(f, /^(grade_?(label|value|number|score)?|grade)$/, /company|service/);
  let grade = "Ungraded";
  if (company && gval == null) grade = String(company).toUpperCase();
  else if (company && !/^ungraded$/i.test(String(gval))) { const gn = /\d+(?:\.\d)?/.exec(String(gval)); grade = `${String(company).toUpperCase()} ${gn ? gn[0] : gval}`; }
  else if (gval != null && /[a-z]{2,}\s*\d/i.test(String(gval))) grade = String(gval);
  const n = (v) => { const x = parseFloat(String(v ?? "").replace(/[$,]/g, "")); return isFinite(x) ? x : null; };
  // Collectr's product numbers are TCGplayer's for TCGplayer products; its own (Japanese and other) items are 10,000,000 and up
  const pid = pick(f, /^product_?id$/), tid = pick(f, /^(tcg_?player_?(product_?)?id|tcgplayerid|external_?product_?id)$/) || (pid && /^\d+$/.test(String(pid)) && +pid < 1e7 ? pid : null);
  const img = pick(f, /^(image_?url|img_?url|image|photo_?url|thumbnail)$/);
  return { id: uid(), pf: String(o.__pf || pick(f, /^(collection_?name|portfolio_?name|collection_?title)$/) || "").trim(),
    cat: String(pick(f, /^(product_?line(_?name)?|category(_?name)?|game|catalog_?category(_?name)?)$/) || "Pokemon").replace(/^pok[eé]mon.*$/i, "Pokemon"),
    set: String(pick(f, /^(catalog_?group(_?name)?|group_?name|set_?name|expansion(_?name)?|set)$/, /\.id$/) || "").trim(),
    name: String(name).trim(), num: String(pick(f, /^(card_?number|collector_?number|number)$/) || "").trim(), rarity: String(pick(f, /^rarity(_?name)?$/) || ""),
    var: String(pick(f, /^(variance|printing|variant|(product_?)?sub_?type(_?name)?)$/) || ""), grade, cond: o.is_card === false ? "Sealed" : grade === "Ungraded" ? normCond(pick(f, /^(card_?)?condition(_?name)?$/)) : "Near Mint",
    cost: n(pick(f, /^(average_?cost(_?paid)?|avg_?cost|purchase_?price|cost_?paid|cost_?basis|paid)$/)) || 0,
    qty: Math.max(1, Math.round(n(pick(f, /^(quantity|qty|count|owned_?quantity)$/)) || 1)),
    mkt: null, ovr: n(pick(f, /^price_?override$/)) || 0, watch: o.watchlist === true, added: today(), notes: "", sealed: o.is_card === false || undefined,
    tcgId: tid && /^\d+$/.test(String(tid)) ? String(tid) : null, img: /^https:\/\//.test(String(img || "")) ? String(img) : undefined, src: "collectr-link",
    ...jpPrice(o, name, f) };
}
// Japanese, Chinese and other-language cards keep the price Collectr lists (TCGplayer seldom has comps for Japanese
// cards and sells no Chinese, Korean or European-language ones)
function jpPrice(o, name, f) {
  const set = String(pick(f, /^(catalog_?group(_?name)?|group_?name|set_?name)$/) || ""), mp = parseFloat(o.market_price);
  return langOf({ set, name, cat: pick(f, /^(product_?line(_?name)?|category(_?name)?)$/) || "" }) !== "en" && mp > 0 ? { mkt: +mp.toFixed(2), mktSrc: "collectr" } : {};
}
function cimpReceive(d) {
  const items = (d.items || []).map(mapCollectr).filter(Boolean);
  cimp = items.length ? { status: "ready", items, raw: d } : { status: "error", raw: d, msg: "Couldn't read the cards from that page." };
  const b = $("tb").querySelector('[data-t="pf"]'); if (b && tab !== "pf") b.click(); detail = null; render(); scrollTo(0, 0);
}
addEventListener("message", (e) => { if (COLLECTR_ORIGIN.test(e.origin) && e.data && e.data.type === "collectr-import" && cimp && cimp.status === "waiting") cimpReceive(e.data); });
if (/^#ci=/.test(location.hash)) {
  const code = location.hash.slice(4); cimp = { status: "waiting" };
  try { history.replaceState(null, "", location.pathname); } catch {}
  setTimeout(() => { const b = $("tb").querySelector('[data-t="pf"]'); if (b) b.click(); render(); }, 0);
  (code === "bad" ? Promise.reject(new Error("The cards didn't come through. Go back to your Collectr showcase and run Send to Price Plot again.")) : getJSON("/api/handoff/" + encodeURIComponent(code)))
    .then((j) => { if (j.raw) cimpReceive(j.raw); else { cimp = { status: "ready", items: j.items || [], raw: { count: (j.items || []).length } }; render(); } })
    .catch((e) => { cimp = { status: "error", msg: e.message }; render(); });
} else if (location.hash === "#collectr-import") {
  cimp = { status: "waiting" };
  try { history.replaceState(null, "", location.pathname); } catch {}
  setTimeout(() => { const b = $("tb").querySelector('[data-t="pf"]'); if (b) b.click(); render(); }, 0);
  let tries = 0; const ping = setInterval(() => { if (!cimp || cimp.status !== "waiting" || ++tries > 90) { clearInterval(ping); if (cimp && cimp.status === "waiting") { cimp = { status: "error", msg: "No cards arrived from the Collectr tab. Keep that tab open, wait for your cards to show, and tap the bookmark again." }; render(); } return; }
    try { window.opener && window.opener.postMessage({ type: "pp-ready" }, "*"); } catch {} }, 700);
}
function cimpPanel() {
  if (!cimp) return "";
  if (cimp.status === "waiting") return `<div class="pbx"><b>Reading your Collectr showcase…</b><div class="sm">Keep the Collectr tab open. This can take a minute for big collections.</div></div>`;
  const diag = `<button class="pill" type="button" data-cx2="copy">Copy details for Claude</button><button class="pill" type="button" data-cx2="cancel">Close</button>`;
  if (cimp.status === "error") return `<div class="pbx"><b>${esc(cimp.msg || "Import didn't work.")}</b><div class="sm">Wait until all your cards show on the showcase page before tapping the bookmark. If it keeps failing, copy the details and send them to Claude.</div><div class="bar">${diag}</div></div>`;
  const it = cimp.items, copies = it.reduce((a, x) => a + x.qty, 0), pfs = new Set(it.map((x) => x.pf).filter(Boolean)), noSet = it.filter((x) => !x.set).length, nGr = it.reduce((a, x) => a + (isGraded(x) ? x.qty : 0), 0);
  return `<div class="pbx"><b>Found ${copies.toLocaleString()} card${copies === 1 ? "" : "s"}</b> <span class="mu">(${it.length.toLocaleString()} entries${pfs.size ? " in " + pfs.size + " portfolio" + (pfs.size === 1 ? "" : "s") : ""})</span>
  <div class="sm"><b>${nGr.toLocaleString()} graded</b>, ${(copies - nGr).toLocaleString()} raw or sealed.${nGr ? "" : " If some of these are graded, don't import yet: tap “Copy details for Claude” and paste it into your chat."}</div>
  <div class="cimp-l">${[...it.filter(isGraded), ...it.filter((x) => !isGraded(x))].slice(0, 6).map((x) => `<div>${esc(x.name)} <span class="mu">${esc([x.set, x.num].filter(Boolean).join(" · "))} · ${esc(isGraded(x) ? shortGrade(x.grade) : COND_CODE[x.cond] || x.cond)} × ${x.qty}</span></div>`).join("")}${it.length > 6 ? `<div class="mu">…and ${(it.length - 6).toLocaleString()} more</div>` : ""}</div>
  ${noSet > it.length / 2 ? `<div class="sm" style="color:var(--dn)">Most cards came in without a set name, so matching may be off. Copy the details for Claude if the cards look wrong.</div>` : ""}
  ${((cimp.raw && cimp.raw.log) || []).some((l) => /^PARTIAL/.test(l)) ? `<div class="sm" style="color:var(--dn)">Collectr asked Price Plot to slow down, so some cards may be missing. Import these now, then wait an hour, run Send to Price Plot again and tap “Add to my portfolio” to fill in the rest.</div>` : ""}
  ${cimp.raw && cimp.raw.portfolio ? `<div class="sm">These are the cards in <b>${esc(cimp.raw.portfolio)}</b>.${(cimp.raw.others || []).length ? ` To bring in ${esc(cimp.raw.others.join(" or "))}, switch the portfolio on your Collectr showcase, wait for it to load, and run Send to Price Plot again.` : ""}</div>` : ""}
  <div class="sm">Prices come from TCGplayer and fill in after import.</div>
  <div class="bar">${P.items.length ? `<button class="pill on" type="button" data-cx2="merge">Add to my portfolio</button><button class="pill" type="button" data-cx2="replace">${cimp.raw && cimp.raw.portfolio ? "Replace " + esc(cimp.raw.portfolio) + " only" : "Replace my portfolio"}</button>` : `<button class="pill on" type="button" data-cx2="replace">Import</button>`}
  ${typeof HOME_APP !== "undefined" && !HOME_APP ? `<button class="pill" type="button" data-cx2="code">Send to my Price Plot app</button>` : ""}${diag}</div></div>`;
}
async function cimpAction(a) {
  if (a === "cancel") { cimp = null; render(); return; }
  if (a === "copy") { const d = cimp.raw || {}, txt = JSON.stringify({ v: d.v, page: d.page, used: d.used, count: d.count, log: d.log, first: (d.items || []).slice(0, 2), sample: (d.sample || "").slice(0, 2500), mapped: (cimp.items || []).slice(0, 2) }, null, 1);
    try { await navigator.clipboard.writeText(txt); toast("Copied. Paste it into your chat with Claude."); } catch { modal({ title: "Copy these details", text: `<textarea readonly style="width:100%;height:160px;font:12px monospace">${esc(txt)}</textarea>`, buttons: [{ label: "Done", value: 1, kind: "primary" }] }); } return; }
  if (a === "code") {
    try { const r = await fetch("/api/handoff", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items: cimp.items }) }); const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status);
      await modal({ title: `Your code: ${j.code}`, text: "Open the Price Plot app from your home screen, go to Portfolio → From a Collectr link, and enter this code. It works once and expires in 30 minutes.", buttons: [{ label: "Done", value: 1, kind: "primary" }] });
    } catch (e) { toast("Couldn't make a code: " + e.message); } return; }
  if (a === "merge" || a === "replace") {
    const only = cimp.raw && cimp.raw.portfolio;
    if (a === "replace" && P.items.length && !(await modal({ title: only ? `Replace ${only}?` : "Replace your whole portfolio?", text: only ? `Every card in ${esc(only)} in Price Plot is removed first, then these Collectr cards are added. Your other portfolios aren't touched.` : "Every card in Price Plot is removed first, then your Collectr cards are added.", buttons: [{ label: "Replace", value: true, kind: "danger" }, { label: "Cancel", value: false }] }))) return;
    const items = cimp.items;
    if (a === "replace") { try { localStorage.setItem(UNDO_KEY, JSON.stringify({ at: Date.now(), source: "Collectr link", P })); } catch {} P = { ...P, items: only ? P.items.filter((x) => x.pf !== only).concat(items) : items }; }
    else if (!(await smartMerge(items, only ? `Collectr's ${only}` : "the Collectr link", only ? new Set([only]) : null, new Set([only, ...((cimp.raw && cimp.raw.others) || [])].filter(Boolean))))) return;
    P.source = "Collectr link"; store(); cimp = null; view = "all"; shown = PAGE; render(); fillPrices();
    toast(`Imported ${items.length.toLocaleString()} entries from Collectr`, { label: "Undo", run: undoImport });
  }
}
// The iCloud link of the shared "Send to Price Plot" Shortcut. Empty until it has been built and shared once.
const SHORTCUT_URL = "https://www.icloud.com/shortcuts/73e3a76a379841a097a0df146ef1da7e";
async function cimpSetup() {
  let code = "";
  try { code = await (await fetch("/collectr-bookmark.js", { cache: "no-store" })).text(); } catch {}
  const bm = code ? "javascript:" + encodeURIComponent(code.replace(/(^|\s)\/\*[\s\S]*?\*\//g, "$1").replace(/\n\s*/g, " ").trim()) : "";
  // Short version for Android, where pasting the full code is awkward: it loads collectr-bookmark.js from Price Plot each
  // time, so it also stays up to date. No spaces, so nothing gets re-encoded. If Collectr ever blocks it, it says so.
  const sbm = "javascript:((d,s)=>{s=d.createElement('script');s.src='https://price-plot.onrender.com/collectr-bookmark.js?'+Date.now();s.onerror=()=>alert('Price%20Plot%20could%20not%20load%20here.%20Use%20the%20full%20code%20instead.');d.body.append(s)})(document)";
  const chrome = `<ol>
    <li><button type="button" class="ppm-x primary" data-s="copybm">Copy bookmark code</button></li>
    <li><b>Make a bookmark:</b> on this page, tap Chrome's <b>⋮</b> (or <b>•••</b>) menu → the <b>☆</b> star or <b>Add to Bookmarks</b>. On a computer, press <b>Ctrl+D</b> (<b>⌘D</b> on a Mac).</li>
    <li><b>Paste the URL code:</b> open <b>Bookmarks</b>, find the new one, and choose <b>Edit</b>. Name it <b>Send to Price Plot</b>, replace its URL with the code you copied, and save.</li>
    <li><b>Send to bookmark:</b> open your Collectr showcase link in Chrome, choose your desired portfolio, and wait for your cards to load. Tap the address bar, type <b>Send to</b>, and tap <b>Send to Price Plot</b> in the suggestions. On a computer you can also click it in the bookmarks bar.</li></ol>
    ${bm ? `<p class="mu">On a computer, you can instead drag this to your bookmarks bar: <a class="pill" href="${esc(bm)}" onclick="return false">Send to Price Plot</a></p>` : ""}
    <p class="mu">If you sign into Chrome, a bookmark made on a computer shows up on your phone too.</p>`;
  // Android gets its own steps: Chrome drops "javascript:" from anything pasted in the address bar and searches Google
  // for the rest, and a bookmark opened from the Bookmarks list has no page to run on, so where to paste and tap matters
  const android = `<div class="cs-tip"><b>Don't paste the code in the address bar at the top.</b> Chrome will search Google for it instead. It goes in a bookmark's <b>URL</b> box.</div>
    <p><b>Once: make the bookmark</b></p><ol>
    <li><button type="button" class="ppm-x primary" data-s="copysbm">Copy short bookmark code</button></li>
    <li>In the Chrome app (not the Price Plot home-screen app), open any website. Tap <b>⋮</b> at the top right, then the <b>☆</b> star.</li>
    <li>Tap <b>⋮</b> → <b>Bookmarks</b> and find the one you just made (it may be inside <b>Mobile bookmarks</b>). Tap the <b>⋮</b> next to it → <b>Edit</b>.</li>
    <li>Change <b>Name</b> to <b>Send to Price Plot</b>.</li>
    <li>Clear the <b>URL</b> box, then hold your finger in it and tap <b>Paste</b>. It must start with <b>javascript:</b>. If that word is missing, type it at the very front, colon included. Tap the back arrow to save.</li></ol>
    <p><b>Each time: send your cards</b></p><ol>
    <li>Open your Collectr showcase link in Chrome, choose your portfolio, and wait for your cards to load.</li>
    <li>On that page, tap the address bar and type <b>Send to Price Plot</b>. Don't press Enter or Go.</li>
    <li>In the list below, tap the one with a <b>★ star</b> or <b>javascript:</b> under it. The ones with a magnifying glass are Google searches.</li></ol>
    <p class="mu">Opening it from the Bookmarks list won't work. It has to be tapped from the address bar while your cards are showing.</p>
    <details style="margin-top:8px"><summary class="mu">Says Price Plot could not load, or nothing happens?</summary><p class="mu">Edit the bookmark and replace its URL with the full code instead. It's much longer but does the same thing.</p><button type="button" class="pill" data-s="copybm">Copy full code</button></details>`;
  const use = `<p><b>Send to Shortcut:</b> open your Collectr showcase link in Safari, choose your desired portfolio, and wait for your cards to load. Tap <b>Share</b> (the square with an arrow), scroll down the list and tap <b>Send to Price Plot</b>. If it isn't there, tap <b>Edit Actions…</b> at the bottom and turn it on. Price Plot opens with your cards to review.</p>`;
  const build = `<ol>
    <li>Open the <b>Shortcuts</b> app, tap <b>+</b>, and name the shortcut <b>Send to Price Plot</b>.</li>
    <li>Add the action <b>Get Contents of URL</b> and set its address to <b>https://price-plot.onrender.com/collectr-bookmark.js</b>. This keeps the Shortcut up to date by itself.</li>
    <li>Add the action <b>Run JavaScript on Web Page</b> below it. Tap the blue word after "on" and pick <b>Shortcut Input</b>.</li>
    <li>Tap inside its code, select all and delete it. Then tap <b>Contents of URL</b> in the bar above the keyboard, so that's the only thing in the code box.</li>
    <li>Tap the shortcut's name at the top → <b>Details</b> → turn on <b>Show in Share Sheet</b>. At the top of the editor, tap the blue word after "Receive" and pick only <b>Safari web pages</b>. Tap <b>Done</b>.</li>
    <li>In <b>Settings → Apps → Shortcuts → Advanced</b>, turn on <b>Allow Running Scripts</b>.</li></ol>
    <p class="mu">If step 4 won't let you insert Contents of URL, paste the code instead: <button type="button" class="pill" data-s="copy" style="padding:3px 10px">Copy code</button> (you'd then repeat this whenever Price Plot updates it).</p>
    <p class="mu">To share it: in Shortcuts, hold the shortcut → <b>Share</b> → <b>Copy iCloud Link</b>, and send that link to Claude to update the Install button.</p>`;
  const ov = document.createElement("div"); ov.className = "ppm-ov";
  ov.innerHTML = `<div class="ppm cimp-s" role="dialog" aria-modal="true" aria-labelledby="cs-t"><h3 id="cs-t">Import from a Collectr link</h3>
  <div data-pane="pick">${typeof HOME_APP !== "undefined" && HOME_APP ? "" : `<div class="cs-tip"><b>For the best experience, add Price Plot to your Home Screen before importing your portfolio.</b>
    <details><summary>How</summary><p><b>iPhone (Safari or Chrome):</b> tap <b>Share</b> → <b>Add to Home Screen</b> → <b>Add</b>.<br><b>Android (Chrome):</b> tap <b>⋮</b> → <b>Add to Home screen</b> (or <b>Install app</b>).<br><b>Computer (Chrome or Edge):</b> click the install icon at the right of the address bar.</p></details></div>`}
  <p class="mu">Works without Collectr PRO. Which browser do you use to open your Collectr showcase?</p>
    <div class="cs-pick"><button type="button" data-s="safari"><b>Safari</b><span>iPhone or iPad</span></button><button type="button" data-s="chrome"><b>Chrome</b><span>iPhone or computer</span></button><button type="button" data-s="android" style="grid-column:1/-1"><b>Chrome</b><span>Android</span></button></div></div>
  <div data-pane="safari" hidden><button type="button" class="cs-back" data-s="pick">‹ Choose a different browser</button><p class="cs-h"><b>Safari</b> · iPhone or iPad</p>
  ${SHORTCUT_URL ? `<p><b>Once:</b></p><a class="ppm-x primary" style="display:flex;align-items:center;justify-content:center;text-decoration:none" href="${esc(SHORTCUT_URL)}" target="_blank" rel="noopener">Install the Shortcut</a>
    <p class="mu" style="margin-top:8px">Tap <b>Add Shortcut</b>. Then in <b>Settings → Apps → Shortcuts → Advanced</b>, turn on <b>Allow Running Scripts</b>.</p>${use}
    <details style="margin-top:8px"><summary class="mu">Build the Shortcut yourself instead</summary>${build}</details>`
  : `<p><b>Once — build the Shortcut</b> (about 2 minutes):</p>${build}${use}`}</div>
  <div data-pane="chrome" hidden><button type="button" class="cs-back" data-s="pick">‹ Choose a different browser</button><p class="cs-h"><b>Chrome</b> · iPhone or computer</p>${chrome}</div>
  <div data-pane="android" hidden><button type="button" class="cs-back" data-s="pick">‹ Choose a different browser</button><p class="cs-h"><b>Chrome</b> · Android</p>${android}</div>
  <p class="mu" style="margin-top:12px">Using the Price Plot home-screen app? After your browser shows your cards, tap “Send to my Price Plot app” there for a code, then enter it here:</p>
  <div class="cimp-c"><input id="cs-code" maxlength="6" placeholder="Code" autocapitalize="characters" autocomplete="off" aria-label="Import code"><button type="button" class="ppm-x" data-s="code">Get cards</button></div>
  <div class="ppm-b"><button type="button" class="ppm-x plain" data-s="close">Close</button></div></div>`;
  const close = () => ov.remove();
  ov.addEventListener("click", async (e) => { const s = e.target.closest("[data-s]")?.dataset.s; if (!s) { if (e.target === ov) close(); return; }
    if (s === "close") close();
    else if (s === "pick" || s === "safari" || s === "chrome" || s === "android") { ov.querySelectorAll("[data-pane]").forEach((p) => (p.hidden = p.dataset.pane !== s)); ov.querySelector(".ppm").scrollTop = 0; }
    else if (s === "copy") { if (!code) return toast("Couldn't load the code. Check your connection."); try { await navigator.clipboard.writeText(code); e.target.textContent = "Copied ✓"; } catch { const t = document.createElement("textarea"); t.value = code; t.style.cssText = "width:100%;height:90px;font:11px monospace"; e.target.replaceWith(t); t.select(); toast("Copy the code from the box."); } }
    else if (s === "copybm" || s === "copysbm") { const bmc = s === "copysbm" ? sbm : bm; if (!bmc) return toast("Couldn't load the code. Check your connection."); try { await navigator.clipboard.writeText(bmc); e.target.textContent = "Copied ✓"; } catch { const t = document.createElement("textarea"); t.value = bmc; t.style.cssText = "width:100%;height:90px;font:11px monospace"; e.target.replaceWith(t); t.select(); toast("Copy the code from the box."); } }
    else if (s === "code") { const c = ov.querySelector("#cs-code").value.trim(); if (!c) return;
      try { const r = await fetch("/api/handoff/" + encodeURIComponent(c)); const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status); close(); if (j.raw) cimpReceive(j.raw); else { cimp = { status: "ready", items: j.items, raw: { count: j.items.length } }; render(); } scrollTo(0, 0); }
      catch (err) { toast(err.message); } } });
  document.body.appendChild(ov);
}

/* ---------- card scanner ---------- */
// Take a photo of a card: the phone reads the text on it (free, in the browser), Price Plot finds the matching cards
// by name and number, and you pick the right one and add it to a portfolio.
let ocrWorker = null;
function loadOcr() {
  if (ocrWorker) return ocrWorker;
  ocrWorker = new Promise((ok, no) => {
    const s = document.createElement("script"); s.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
    s.onload = async () => { try { ok(await window.Tesseract.createWorker("eng")); } catch (e) { no(e); } };
    s.onerror = () => no(new Error("couldn't load the text reader, check your connection")); document.head.appendChild(s);
  });
  ocrWorker.catch(() => (ocrWorker = null));
  return ocrWorker;
}
// photo → a smaller, high-contrast gray image, which reads faster and better
function prepImage(file) {
  return new Promise((ok, no) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => { const sc = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement("canvas");
      c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc); const g = c.getContext("2d"); g.drawImage(img, 0, 0, c.width, c.height);
      const d = g.getImageData(0, 0, c.width, c.height), p = d.data;
      for (let i = 0; i < p.length; i += 4) { let v = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]; v = Math.max(0, Math.min(255, (v - 128) * 1.5 + 128)); p[i] = p[i + 1] = p[i + 2] = v; }
      // what the AI reads: the photo at up to 1600 pixels, big enough for the small number at the bottom of the card
      const shot = (sy, sh, max) => { const s2 = Math.min(1, max / Math.max(img.width, sh)), k = document.createElement("canvas"); k.width = Math.round(img.width * s2); k.height = Math.round(sh * s2);
        const q = k.getContext("2d"); q.imageSmoothingQuality = "high"; q.drawImage(img, 0, sy, img.width, sh, 0, 0, k.width, k.height); return k.toDataURL("image/jpeg", 0.85); };
      const photo = shot(0, img.height, 1600);
      // photos from the app's own camera are cut to the card, so its bottom edge (where the number is) also goes along in full detail
      const detail = file.ppCard ? shot(Math.round(img.height * 0.7), Math.round(img.height * 0.3), 1600) : "";
      g.putImageData(d, 0, 0); URL.revokeObjectURL(url); ok({ canvas: c, preview: photo, photo, detail }); };
    img.onerror = () => no(new Error("couldn't open that photo")); img.src = url;
  });
}
const SKIP_WORDS = /^(basic|stage|stage ?[12]|pok[eé]mon|trainer|item|supporter|stadium|energy|evolves|tool|ability|weakness|resistance|retreat|illus\.?|hp)$/i;
function parseCardText(text) {
  const lines = String(text || "").split(/\n+/).map((l) => l.trim()).filter(Boolean);
  let n = "", d = "";
  const m = /\b([A-Z]{0,4}\d{1,3}[a-z]?)\s*\/\s*([A-Z]{0,4}\d{1,3})\b/.exec(text);
  if (m) { n = m[1]; d = /^\d+$/.test(m[2]) ? String(+m[2]) : ""; }
  else { const p = /\b(SVP|SWSH|SM|XY|BW|DP|HGSS|SV)\s*-?\s*(\d{1,3})\b/i.exec(text); if (p) n = p[1].toUpperCase() + p[2].padStart(p[1].length > 2 ? 3 : 2, "0"); }
  let name = "";
  for (const l of lines.slice(0, 8)) {
    const w = l.replace(/[^A-Za-zÀ-ÿ'’&.\- ]/g, " ").split(/\s+/).filter((x) => x.length > 1 && !SKIP_WORDS.test(x));
    const t = w.join(" ").replace(/\bHP\b.*$/i, "").trim();
    if (t.replace(/[^A-Za-z]/g, "").length >= 3) { name = t.split(" ").slice(0, 4).join(" "); break; }
  }
  return { name, n, d };
}
// what was typed in the scan list's search: "Pikachu V 43/185", "pikachu v 043", "4/102 Charizard", "Umbreon VMAX TG23/TG30", "Pikachu SWSH061"
function sqParseTyped(q) {
  let s = String(q || "").replace(/\s+/g, " ").trim(), n = "", d = "";
  const sl = /(?:^|\s)#?([a-z]{0,5}\d{1,4}[a-z]?)\s*\/\s*([a-z]{0,5}\d{1,4})(?=\s|$)/i.exec(s);
  if (sl) { n = sl[1]; d = /^\d+$/.test(sl[2]) ? String(+sl[2]) : ""; s = (s.slice(0, sl.index) + " " + s.slice(sl.index + sl[0].length)).trim(); }
  else {
    // a lone collector number (the last one typed): digits, or a promo/gallery code like SWSH061 or TG05
    const re = /(?:^|\s)#?([a-z]{0,5}\d{1,4}[a-z]?)(?=\s|$)/gi; let m, last = null; while ((m = re.exec(s))) last = m;
    if (last) { n = last[1]; s = (s.slice(0, last.index) + " " + s.slice(last.index + last[0].length)).trim(); }
  }
  n = /^\d/.test(n) ? n.toLowerCase() : n.toUpperCase(); // 25a stays 25a; swsh061 becomes SWSH061
  return { name: s.replace(/\s+/g, " ").trim(), n, d };
}
/* Scan queue: take photos one after another (or pick several from the photo library). Each card is read in the
   background while you take the next, and the results build up in one list you can check, edit and add
   individually or all at once. The list is kept on this device (with small thumbnails) until you clear it. */
const SQ_KEY = "pp_scanq", SQ_MAX = 80, SQ_PARALLEL = 2;
let scanQ = (() => { try { const q = JSON.parse(localStorage.getItem(SQ_KEY) || "[]"); return Array.isArray(q) ? q : []; } catch { return []; } })();
// a card that was still being read when the page closed lost its photo
// a price lookup cut off when the page closed starts again
for (const it of scanQ) if (it.px === undefined) it.pxK = null;
for (const it of scanQ) if (it.st === "wait" || it.st === "reading") { it.st = "error"; it.err = "The photo was lost when the page closed. Scan this card again."; }
const sqPhotos = new Map(); // id -> { photo, canvas }, kept only until the card is read
// sqListY: where the scan list was scrolled to before you opened a card to change it (or its comps)
let sqListY = null;
let sqView = null, sqBusy = 0, sqDefaults = (() => { try { return JSON.parse(localStorage.getItem(SQ_KEY + "_d") || "{}"); } catch { return {}; } })();
function sqSave() {
  try { localStorage.setItem(SQ_KEY, JSON.stringify(scanQ.slice(-SQ_MAX))); localStorage.setItem(SQ_KEY + "_d", JSON.stringify(sqDefaults)); }
  catch { try { localStorage.setItem(SQ_KEY, JSON.stringify(scanQ.slice(-SQ_MAX).map((x) => ({ ...x, thumb: "" })))); } catch {} }
}
const sqItem = (id) => scanQ.find((x) => x.id === id);
const sqNum = (c) => (c ? `${c.number}${c.printedTotal && /^\d+$/.test(c.number) ? "/" + c.printedTotal : ""}` : "");
function sqThumb(dataUrl) {
  return new Promise((ok) => { const img = new Image(); img.onload = () => { const s = Math.min(1, 220 / Math.max(img.width, img.height)), c = document.createElement("canvas");
    c.width = Math.round(img.width * s); c.height = Math.round(img.height * s); c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); ok(c.toDataURL("image/jpeg", 0.7)); };
    img.onerror = () => ok(""); img.src = dataUrl; });
}

// add photos (File or Blob) to the list; reading starts right away, two at a time
async function sqAdd(files) {
  const list = [...files].filter(Boolean);
  for (const f of list) {
    const it = { id: uid(), st: "wait", thumb: "", cards: [], pick: -1, cond: "Near Mint", qty: 1, /* every new scan starts at Near Mint, whatever the last card was set to */ sel: true, added: Date.now() };
    scanQ.push(it);
    const lst = !sqView && document.querySelector("#ppscan .sq-list");
    if (lst) { lst.insertAdjacentHTML("beforeend", sqRowHTML(it)); const top = document.querySelector("#ppscan .sq-top .mu"); if (top) top.textContent = `${scanQ.length} card${scanQ.length === 1 ? "" : "s"}`; sqBar(); }
    else { sqView = null; sqRender(); }
    try { const im = await prepImage(f); sqPhotos.set(it.id, im); it.thumb = await sqThumb(im.preview); }
    catch (e) { it.st = "error"; it.err = "Couldn't open that photo: " + e.message; }
    sqRow(it); sqSave(); sqPump();
  }
  if (scanQ.length > SQ_MAX) toast(`The list keeps the last ${SQ_MAX} cards. Add or clear some to make room.`);
}
function sqPump() {
  while (sqBusy < SQ_PARALLEL) {
    const it = scanQ.find((x) => x.st === "wait" && sqPhotos.has(x.id)); if (!it) break;
    sqBusy++; it.st = "reading"; sqRow(it);
    sqRead(it).catch((e) => { it.st = "error"; it.err = "Couldn't read the card: " + e.message; })
      .finally(() => { sqBusy--; sqPhotos.delete(it.id); sqRow(it); sqBar(); sqSave(); sqPump(); });
  }
  sqCount();
}
async function sqRead(it) {
  const im = sqPhotos.get(it.id); it.aiErr = "";
  // the AI reads the whole card (edition, holo, language, stamps); text reading is the fallback
  try {
    let r, j;
    for (let t = 0; t < 4; t++) {
      r = await fetch("/api/scan-ai", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image: im.photo, detail: im.detail || "" }) }).catch(() => null);
      j = r ? await r.json().catch(() => null) : null;
      if (r && (r.ok || j) && !(r.status === 429 && t < 3 && !/today/i.test((j && j.error) || ""))) break;
      if (t === 3) break;
      it.note = r && r.status === 429 ? "Busy, waiting a moment…" : "Price Plot is starting up, trying again…"; sqRow(it);
      await new Promise((ok) => setTimeout(ok, r && r.status === 429 ? 15000 : 5000));
    }
    it.note = ""; j = j || {};
    if (!r) throw new Error("no connection");
    if (r.ok) { const a = j.read || {};
      it.ai = a; it.print = j.print || ""; it.grade = j.grade || ""; it.langNote = j.langNote || "";
      it.read = { name: a.name_english || a.name || "", n: a.number || "", d: a.set_total || "" };
      it.cards = j.cards || []; it.typed = false; it.pick = it.cards.length ? 0 : -1;
      it.art = j.art && j.art.found ? 1 : 0;
      it.unsure = a.found === false || !it.cards.length || (j.unsure != null ? j.unsure : a.confidence != null && +a.confidence < 0.6);
      it.err = a.found === false ? "Couldn't find a card in that photo. Try again closer, with less glare." : !it.cards.length ? "No matching cards found. Tap Fix to search." : "";
      it.st = "ready"; return; }
    it.aiErr = j.error || (r.status >= 502 ? "Price Plot's server was restarting" : "AI scan failed (" + r.status + ")");
  } catch (e) { it.aiErr = "AI scan failed: " + e.message; }
  it.ai = null; it.print = ""; it.grade = "";
  it.note = "Reading the text instead…"; sqRow(it);
  const w = await loadOcr(); const { data } = await w.recognize(im.canvas);
  await sqFind(it, parseCardText(data.text));
  it.unsure = true;
}
// typed: a search typed in by hand, so the matches are ranked by exactly what was typed (Pikachu V before Pikachu,
// the typed number before other numbers)
async function sqFind(it, read, typed) {
  it.read = read; it.err = ""; it.note = ""; it.manual = false; it.art = 0; it.okPf = false; sqGridN = 12;
  // a typed search also sends what the scan read (set, set total, language): it only orders cards that are equal on what was typed
  const a = it.ai || {}, hint = typed ? { m: "1", s: a.set_name || "", t: a.set_total || "", ...(/japan/i.test(a.language || "") ? { jp: "1" } : {}) } : {};
  try { const j = await getJSON("/api/scan-match?" + new URLSearchParams({ name: read.name || "", n: read.n || "", d: read.d || "", ...hint })); it.cards = j.cards || []; it.typed = !!typed; }
  catch (e) { it.cards = []; it.err = e.message; }
  it.pick = it.cards.length ? 0 : -1; if (!it.cards.length && !it.err) it.err = "No matching cards found. Tap Fix to search.";
  it.st = "ready"; it.pxK = null;
  if (it.pick >= 0) setTimeout(() => sqPrice(it), 0);
}

// --- TCGplayer market price for each scanned card, for its chosen condition and printing ---
const sqJp = (it, c) => /japan/i.test(c.set || "") || !!(it.ai && /japan/i.test(it.ai.language || ""));
function sqPrints(it, c) { if (!c) return []; let pr = c.prints && c.prints.length ? c.prints.slice() : ["Normal"]; if (it.print && !pr.includes(it.print)) pr = [it.print, ...pr]; return pr; }
const sqPxKey = (it) => [it.pick, it.cond || "Near Mint", it.print || "", sqOwnMode() ? (it.pid || "") + (it.mcond || "") : ""].join("|");
async function sqPrice(it) {
  const c = it.pick >= 0 ? it.cards[it.pick] : null; if (!c) return;
  if (!it.print) it.print = sqPrints(it, c)[0];
  const k = sqPxKey(it); if (it.pxK === k) return;
  it.pxK = k; it.px = undefined; it.pxEst = false; it.pxCond = "";
  // one of your cards in the trade: TCGplayer's live price for your copy's product, condition and printing.
  // When it differs from what your portfolio has, your portfolio is updated to it. Graded copies keep Collectr's price.
  // a price you typed in for your copy is its value; graded copies use Collectr's; finding cards in your portfolio uses
  // the portfolio's own price (nothing is looked up unless the condition is changed)
  const cp = sqOwnMode() && it.pid ? P.items.find((x) => x.id === it.pid) : null, same = cp && (!it.mcond || it.mcond === sqCopyCond(cp));
  it.pxSrc = "";
  const showCopy = () => { it.px = unit(cp); it.pxEst = !!cp.mktEst && !(cp.ovr > 0); it.pxCond = ""; it.pxSrc = cp.ovr > 0 ? "own" : isGraded(cp) ? "collectr" : ""; sqSave(); if (!sqView) sqRow(it); else sqBar(); };
  if (same && cp.ovr > 0) return showCopy();
  if (same && isGraded(cp)) { if (cp.mkt != null) showCopy(); else { it.px = null; sqSave(); if (!sqView) sqRow(it); } return; }
  if (same && sqTarget === "select" && cp.mkt != null) return showCopy();
  let px = null, est = false, cond = "", fbUsed = false, live = false;
  try {
    // cards matched through pokemontcg.io don't carry a TCGplayer product id yet: find it the same way card pictures are found
    let fb = null;
    if (!c.tcgId && !(cp && cp.tcgId)) { const j = await getJSON("/api/cardimg?" + new URLSearchParams({ name: c.name, set: c.set || "", num: sqNum(c), cat: "Pokemon" })); if (j.tcgId) c.tcgId = j.tcgId; else if (j.market > 0) fb = j.market; }
    const tid = (cp && cp.tcgId) || c.tcgId;
    if (tid) { const j = await getJSON("/api/tcgprice?" + new URLSearchParams({ id: tid, cond: it.cond || "Near Mint", print: it.print || "", jp: sqJp(it, c) ? "1" : "", ...(sqTarget === "trade" || sqTarget === "tradeGive" ? { live: "1" } : {}) })); px = j.market ?? null; est = !!j.est; cond = j.cond || ""; live = !!j.live; }
    else if (fb) { px = fb; est = true; fbUsed = true; }
  } catch {}
  if (it.pxK !== k) return; // the condition, printing or match changed while this was loading
  if (same && !(px > 0) && (cp.ovr > 0 || cp.mkt != null)) return showCopy(); // TCGplayer had nothing: your copy's price
  if (same && px > 0 && !fbUsed && sqTarget === "tradeGive") {
    if (!cp.tcgId && c.tcgId) cp.tcgId = c.tcgId;
    if (pfSetLive(cp, px, est, live)) trDraw();
  }
  it.px = px; it.pxEst = est; it.pxCond = cond; sqSave();
  if (!sqView) sqRow(it); else sqBar();
}
// price every card that has a match, two at a time
function sqPriceAll() {
  const todo = scanQ.filter((it) => it.pick >= 0 && it.pxK !== sqPxKey(it)); let i = 0;
  const next = () => { const it = todo[i++]; if (it) sqPrice(it).finally(next); };
  next(); next();
}
const sqVal = (it) => (it.px > 0 ? it.px * Math.max(1, Math.round(+it.qty || 1)) : 0);
function sqPriceHTML(it, c) {
  if (!c) return "";
  if (it.pxK !== sqPxKey(it) || it.px === undefined) return `<div class="sq-p mu">TCGplayer: looking up price…</div>`;
  if (!(it.px > 0)) return `<div class="sq-p mu">TCGplayer: no price found</div>`;
  const q = Math.max(1, Math.round(+it.qty || 1));
  const tip = it.pxEst ? ` <span class="mu" title="No recent sales in this condition on TCGplayer, so this is the Near Mint price with the usual discount">(est.)</span>` : "";
  return `<div class="sq-p">${it.pxSrc === "own" ? "Your price" : it.pxSrc === "collectr" ? "Collectr" : "TCGplayer"} <span class="sq-pv">${money(it.px)}</span>${q > 1 ? ` <span class="mu">× ${q} =</span> <span class="sq-pv">${money(it.px * q)}</span>` : ""}${tip}${it.grade && !it.pxSrc ? ` <span class="mu">(raw price, not graded)</span>` : ""}</div>`;
}

// --- Shadowless: Base Set cards only. TCGplayer lists the Shadowless print as its own product, so ticking the box swaps
// the matched card for that product (and back), and the price, sales and comps follow. ---
const sqIsBase = (c) => !!c && /^base( set)?( \(shadowless\))?$/i.test(String(c.set || "").trim());
const sqIsShadow = (c) => !!c && /shadowless/i.test(String(c.set || ""));
function sqShadowHTML(it, c) {
  if (!sqIsBase(c)) return "";
  return `<label class="sq-sh"><input type="checkbox" data-qsh="${it.id}" ${sqIsShadow(c) ? "checked" : ""} ${it.shBusy ? "disabled" : ""}> Shadowless${it.shBusy ? ` <span class="mu">finding it…</span>` : it.shErr ? ` <span class="sq-st warn">${esc(it.shErr)}</span>` : ""}</label>`;
}
async function sqShadow(it, on) {
  const c = it.pick >= 0 ? it.cards[it.pick] : null; if (!c || on === sqIsShadow(c)) return;
  it.shErr = "";
  // going back to the version the scan first matched, when there is one
  if (!on && it.shFrom != null && it.cards[it.shFrom] && !sqIsShadow(it.cards[it.shFrom])) { it.pick = it.shFrom; it.shFrom = null; sqSave(); return sqRow(it, true); }
  it.shBusy = true; sqRow(it, true);
  try {
    const j = await getJSON("/api/scan-edition?" + new URLSearchParams({ name: c.name, n: c.number, d: c.printedTotal || "", want: on ? "shadowless" : "unlimited" }));
    const nc = j.card, at = it.cards.findIndex((x) => x.tcgId && x.tcgId === nc.tcgId);
    const from = it.pick;
    it.pick = at >= 0 ? at : it.cards.push(nc) - 1;
    if (on) it.shFrom = from; else it.shFrom = null;
    // keep the printing: "Unlimited Holofoil" is just "Holofoil" on the Shadowless product
    const pr = String(it.print || "").replace(/^Unlimited /, ""), list = it.cards[it.pick].prints || [];
    it.print = list.includes(pr) ? pr : list[0] || pr;
  } catch (e) { it.shErr = e.message; }
  it.shBusy = false; sqSave(); sqRow(it, true);
}

// " (Japanese)" after a sale's condition when it isn't an English sale; English (or no language given) adds nothing
const langTag = (l) => { l = String(l || "").trim(); return !l || /^english$/i.test(l) ? "" : ` (${l})`; };
// --- recent TCGplayer sales for a scanned card: a fold-out list, loaded only when opened ---
const sqSalesData = new Map(), sqSalesJob = new Map(); // TCGplayer product id -> { sold, at } or { error }
async function sqSalesLoad(it) {
  const c = it.pick >= 0 ? it.cards[it.pick] : null; if (!c) return;
  if (!c.tcgId) { try { const j = await getJSON("/api/cardimg?" + new URLSearchParams({ name: c.name, set: c.set || "", num: sqNum(c), cat: "Pokemon" })); if (j.tcgId) c.tcgId = j.tcgId; } catch {} }
  const id = c.tcgId;
  if (!id) { sqSalesData.set("none:" + c.id, { error: "couldn't find this card on TCGplayer" }); return sqSalesPaint(it); }
  const have = sqSalesData.get(id); if (have && !have.error && Date.now() - have.at < 30 * 60e3) return sqSalesPaint(it);
  if (!sqSalesJob.has(id)) sqSalesJob.set(id, getJSON("/api/tcgplayer?id=" + encodeURIComponent(id))
    .then((j) => sqSalesData.set(id, j.soldErr && !(j.sold || []).length ? { error: "TCGplayer didn't answer, try again in a few minutes" } : { sold: j.sold || [], at: Date.now() }), (e) => sqSalesData.set(id, { error: e.message }))
    .finally(() => sqSalesJob.delete(id)));
  await sqSalesJob.get(id);
  for (const x of scanQ) if (x.lsOpen && x.pick >= 0 && x.cards[x.pick] && x.cards[x.pick].tcgId === id) sqSalesPaint(x);
}
// redraw only the sales fold-out, so tapping it (which focuses the row) still shows the list right away
function sqSalesPaint(it) {
  const el = document.querySelector(`#ppscan [data-qls="${it.id}"]`), c = it.pick >= 0 ? it.cards[it.pick] : null;
  if (el && c) el.outerHTML = sqSalesHTML(it, c);
}
function sqSalesHTML(it, c) {
  if (!c || !(it.px > 0) || it.pxK !== sqPxKey(it)) return "";
  const d = sqSalesData.get(c.tcgId || "") || sqSalesData.get("none:" + c.id);
  let body = `<div class="mu">Loading sales…</div>`;
  if (d && d.error) body = `<div class="mu">Sales unavailable (${esc(d.error)})</div>`;
  else if (d) {
    // the card's own condition and printing, in English unless it's a Japanese card
    const want = it.cond || "Near Mint", pr = String(it.print || "").toLowerCase(), jp = sqJp(it, c);
    // sales in every language are listed; anything not in English has its language noted after the condition
    const sorted = d.sold.slice().sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    const samePr = sorted.filter((x) => !pr || String(x.print || "").toLowerCase() === pr);
    // only the card's selected condition
    const list = samePr.filter((x) => tcCond(x.cond) === want).slice(0, 10), note = "";
    const day = (t) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", ...(Date.now() - Date.parse(t) > 300 * 864e5 ? { year: "numeric" } : {}) });
    body = list.length ? `${note ? `<div class="mu sq-lsn">${esc(note)}</div>` : ""}<ul class="sq-ls">${list.map((x) => `<li><span>${day(x.date)}</span><span class="mu">${esc(COND_CODE[tcCond(x.cond)] || tcCond(x.cond) || "")}${esc(langTag(x.lang))}${x.qty > 1 ? " ×" + x.qty : ""}</span><b>${money(x.price)}</b></li>`).join("")}</ul>`
      : `<div class="mu">No recent ${esc(COND_CODE[want] || want)} sales on TCGplayer for this printing.</div>`;
  }
  return `<details class="sq-lsd" data-qls="${it.id}"${it.lsOpen ? " open" : ""}><summary>Last sold<i class="sq-chev" aria-hidden="true"></i></summary>${it.lsOpen ? body : ""}</details>`;
}

// --- offer: a percentage of the TCGplayer market price, per card, or a dollar amount you type ---
const SQ_PRESETS = [60, 70, 75, 80, 85];
const sqPctOf = (it) => { const v = it.pct ?? sqDefaults.pct ?? 70; return Number.isFinite(+v) ? Math.min(200, Math.max(0, +v)) : 70; };
const sqPctTxt = (v) => String(Math.round(v * 10) / 10);
// a typed dollar offer is kept exactly (its % is worked out from it) until the % is changed or the market price changes
const sqTyped = (it) => it.offAmt != null && it.offK === sqPxKey(it);
const sqOffer = (it) => (!(it.px > 0) ? 0 : sqTyped(it) ? it.offAmt : Math.round(it.px * sqPctOf(it)) / 100); // each, to the cent
const sqOfferVal = (it) => sqOffer(it) * Math.max(1, Math.round(+it.qty || 1));
const sqOffTxt = (v) => (Math.round(v * 100) / 100).toFixed(2);
// the folded line: offer each, its %, and the total when there's more than one copy
function sqOfferSum(it) {
  const q = Math.max(1, Math.round(+it.qty || 1));
  return `<span class="sq-osl">Offer</span> <span class="sq-pv">${money(sqOffer(it))}</span> <span class="mu">· ${sqPctTxt(sqPctOf(it))}%${q > 1 ? ` · ${money(sqOfferVal(it))} for ${q}` : ""}</span><i class="sq-chev" aria-hidden="true"></i>`;
}
function sqOfferHTML(it, c) {
  if (!c || !(it.px > 0) || it.pxK !== sqPxKey(it)) return "";
  if (it.pct == null) it.pct = sqPctOf(it); // each card keeps its own %; the last one used is only where new cards start
  const v = sqPctOf(it);
  // folded into an "Offer" line so the list stays tidy; tap it to open the controls (stays open while you scan)
  return `<details class="sq-o" data-qo2="${it.id}"${it.offOpen ? " open" : ""}>
    <summary class="sq-os">${sqOfferSum(it)}</summary>
    <div class="sq-oc"><div class="sq-or"><div class="sq-ot"><label class="sq-od">Each $<input type="number" data-qoff="${it.id}" min="0" step="0.01" inputmode="decimal" value="${sqOffTxt(sqOffer(it))}" aria-label="Offer price each, in dollars"></label></div>
      <label class="sq-pn"><input type="number" data-qpct="${it.id}" min="0" max="200" step="0.5" inputmode="decimal" value="${sqPctTxt(v)}" aria-label="Offer percent of TCGplayer market">%</label></div>
    <input type="range" class="sq-rg" data-qpct="${it.id}" min="0" max="100" step="1" value="${Math.min(100, Math.round(v))}" aria-label="Offer percent of TCGplayer market">
    <div class="sq-pp">${SQ_PRESETS.map((x) => `<button type="button" class="sq-pb" data-qpp="${x}" data-qid="${it.id}" aria-pressed="${!sqTyped(it) && v === x}">${x}%</button>`).join("")}</div>
  </div></details>`;
}
// redraw the offer box in place (not the whole row), skipping the box being typed or dragged in
function sqOfferSync(it, from) {
  const box = document.querySelector(`#ppscan [data-qo2="${it.id}"]`);
  if (box) {
    const v = sqPctOf(it), n = box.querySelector("input[data-qpct][type=number]"), r = box.querySelector("input[type=range]"), o = box.querySelector("input[data-qoff]");
    box.querySelector(".sq-os").innerHTML = sqOfferSum(it);
    if (n && n !== from) n.value = sqPctTxt(v);
    if (r && r !== from) r.value = Math.min(100, Math.round(v));
    if (o && o !== from) o.value = sqOffTxt(sqOffer(it));
    box.querySelectorAll("[data-qpp]").forEach((b) => b.setAttribute("aria-pressed", String(!sqTyped(it) && +b.dataset.qpp === v)));
  }
  sqBar();
}
// --- offer for the whole list: the same controls as one card, acting on every priced card at once ---
let sqGoOpen = false;
const sqPriced = () => scanQ.filter((it) => it.pick >= 0 && it.px > 0 && it.pxK === sqPxKey(it));
function sqGroupStats() {
  const L = sqPriced(), market = L.reduce((a, it) => a + it.px * Math.max(1, Math.round(+it.qty || 1)), 0), offer = L.reduce((a, it) => a + sqOfferVal(it), 0);
  const pcts = new Set(L.map((it) => (sqTyped(it) ? "t" : sqPctOf(it))));
  // one shared % (when every card uses the same one), otherwise the overall % of market
  const same = pcts.size === 1 && !pcts.has("t") ? sqPctOf(L[0]) : null;
  return { L, market, offer, pct: same ?? (market ? Math.round((offer / market) * 1000) / 10 : sqDefaults.pct ?? 70), same, cards: L.reduce((a, it) => a + Math.max(1, Math.round(+it.qty || 1)), 0) };
}
function sqGroupSum(g) {
  return `<span class="sq-osl">Offer for all</span> <span class="sq-pv">${money(g.offer)}</span> <span class="mu">· ${sqPctTxt(g.pct)}%${g.same == null ? " overall" : ""} · ${g.cards} card${g.cards === 1 ? "" : "s"}</span><i class="sq-chev" aria-hidden="true"></i>`;
}
function sqGroupHTML() {
  const g = sqGroupStats();
  return `<details class="sq-o sq-go" id="sq-go"${sqGoOpen ? " open" : ""}${g.L.length ? "" : " hidden"}>
    <summary class="sq-os">${sqGroupSum(g)}</summary>
    <div class="sq-oc"><div class="sq-or"><div class="sq-ot"><label class="sq-od">Total $<input type="number" data-qgoff="1" min="0" step="0.01" inputmode="decimal" value="${sqOffTxt(g.offer)}" aria-label="Offer total for the whole list, in dollars"></label></div>
      <label class="sq-pn"><input type="number" data-qgpct="1" min="0" max="200" step="0.5" inputmode="decimal" value="${sqPctTxt(g.pct)}" aria-label="Offer percent of TCGplayer market for every card">%</label></div>
    <input type="range" class="sq-rg" data-qgpct="1" min="0" max="100" step="1" value="${Math.min(100, Math.round(g.pct))}" aria-label="Offer percent of TCGplayer market for every card">
    <div class="sq-pp">${SQ_PRESETS.map((x) => `<button type="button" class="sq-pb" data-qgpp="${x}" aria-pressed="${g.same === x}">${x}%</button>`).join("")}</div>
    <div class="mu sq-gn">Sets every priced card; you can still change any card on its own.</div></div>
  </details>`;
}
// update the list-wide box in place, leaving alone whatever is being typed in or dragged
function sqGroupSync() {
  const box = $("sq-go"); if (!box) return;
  const g = sqGroupStats(), act = document.activeElement;
  box.hidden = !g.L.length;
  box.querySelector(".sq-os").innerHTML = sqGroupSum(g);
  const o = box.querySelector("input[data-qgoff]"), n = box.querySelector("input[data-qgpct][type=number]"), r = box.querySelector("input[type=range]");
  if (o && o !== act) o.value = sqOffTxt(g.offer);
  if (n && n !== act) n.value = sqPctTxt(g.pct);
  if (r && r !== act) r.value = Math.min(100, Math.round(g.pct));
  box.querySelectorAll("[data-qgpp]").forEach((b) => b.setAttribute("aria-pressed", String(g.same === +b.dataset.qgpp)));
}
function sqGroupSetPct(v) {
  v = Math.min(200, Math.max(0, Math.round(+v * 10) / 10)); if (!Number.isFinite(v)) return;
  sqDefaults.pct = v;
  for (const it of sqPriced()) { it.pct = v; it.offAmt = null; sqOfferSync(it); }
  sqGroupSync();
}
// a typed total is shared out in proportion to each card's market price, to the cent, adding up exactly
function sqGroupSetTotal(amt) {
  const L = sqPriced(); if (!L.length) return;
  const q = (it) => Math.max(1, Math.round(+it.qty || 1)), market = L.reduce((a, it) => a + it.px * q(it), 0); if (!(market > 0)) return;
  amt = Math.min(Math.max(0, Math.round(+amt * 100) / 100), Math.round(market * 200) / 100); if (!Number.isFinite(amt)) return;
  const ratio = amt / market;
  for (const it of L) { it.offAmt = Math.round(it.px * ratio * 100) / 100; it.offK = sqPxKey(it); }
  // put the leftover cents on a single-copy card (or the largest one) so the total is exact
  let diff = Math.round((amt - L.reduce((a, it) => a + it.offAmt * q(it), 0)) * 100) / 100;
  if (diff) { const one = L.filter((it) => q(it) === 1).sort((a, b) => b.px - a.px)[0]; if (one) one.offAmt = Math.max(0, Math.round((one.offAmt + diff) * 100) / 100); }
  for (const it of L) { it.pct = Math.round((it.offAmt / it.px) * 1000) / 10; sqOfferSync(it); }
  sqGroupSync();
}
function sqSetPct(it, v, from) {
  v = Math.min(200, Math.max(0, Math.round(+v * 10) / 10)); if (!Number.isFinite(v)) return;
  it.pct = v; it.offAmt = null; sqDefaults.pct = v; // the next cards you scan start at the % you used last
  sqOfferSync(it, from);
}
function sqSetOffer(it, amt, from) {
  amt = Math.round(Math.max(0, +amt) * 100) / 100; if (!Number.isFinite(amt) || !(it.px > 0)) return;
  amt = Math.min(amt, Math.round(it.px * 200) / 100); // no more than 200% of market, like the % box
  it.offAmt = amt; it.offK = sqPxKey(it); it.pct = Math.round((amt / it.px) * 1000) / 10;
  sqOfferSync(it, from);
}

// --- the list window ---
// keep: coming back to the list (from a card's comps), so it opens where you left it instead of at the top
function sqOpen(keep) { if (!keep) sqListY = null; sqView = null; sqRender(); }
function sqListMark() { const ov = $("ppscan"), m = ov && ov.dataset.v === "list" && ov.querySelector(".ppm"); if (m) sqListY = m.scrollTop; }
// scanning your own cards for a trade: the scan finds the card, your portfolio says which copy (condition, grade, printing, value)
function sqMine(it, c) {
  const n = mName(c.name), k = mNum(sqNum(c));
  return owned(P.items).filter((x) => x.qty > 0 && mName(x.name) === n && mNum(x.num) === k && (!x.tcgId || !c.tcgId || String(x.tcgId) === String(c.tcgId)))
    .sort((a, b) => b.qty - a.qty);
}
function sqMinePick(it, mine) {
  if (it.pid && mine.some((x) => x.id === it.pid)) return it.pid;
  const g = (it.grade || "").trim(), x = (g ? mine.find((y) => isGraded(y) && shortGrade(y.grade) === shortGrade(g)) : mine.find((y) => !isGraded(y) && (y.cond || "Near Mint") === (it.cond || "Near Mint"))) || mine[0];
  return (it.pid = x ? x.id : null);
}
// in the trade's "your cards" scanner only cards you own are offered: the scan's matches are narrowed to your portfolio,
// and copies in your portfolio that fit what was read (name and number) are added as matches if the search missed them
function sqOwnFix(it) {
  if (!it.cards || it.st !== "ready") return [];
  const own = () => it.cards.map((c, i) => (sqMine(it, c).length ? i : -1)).filter((i) => i >= 0);
  const add = (x) => { if (it.cards.some((c) => c.id === "pf-" + x.id) || it.cards.some((y) => sqMine(it, y).some((m) => m.id === x.id))) return;
    it.cards.push({ id: "pf-" + x.id, tcgId: x.tcgId || null, name: x.name, number: String(x.num || "").split("/")[0], printedTotal: String(x.num || "").split("/")[1] || "", set: x.set || "", image: x.img || "", big: x.big || "", prints: x.var ? [x.var] : [], fromPf: true }); };
  // the number printed on the card (as read) decides between cards with the same name
  const r = it.read || {}, a = it.ai || {}, rn = new Set([r.n, a.number].filter(Boolean).map((n) => mNum(String(n).split("/")[0])).filter(Boolean));
  const rnm = new Set([r.name, a.name_english].filter(Boolean).map(mName).filter(Boolean));
  // how well a match fits what was read: the number counts most, then the name
  const fit = (i) => (rn.size && rn.has(mNum(it.cards[i].number)) ? 2 : 0) + (rnm.size && rnm.has(mName(it.cards[i].name)) ? 1 : 0);
  const full = (rn.size ? 2 : 0) + (rnm.size ? 1 : 0), agree = (i) => fit(i) === full;
  let o = own();
  // nothing the scan matched is in your portfolio, or only cards with a different number: search your portfolio
  // with what was read (name and/or number)
  if (!o.length || !o.some(agree)) for (const x of sqPfSearch(it)) add(x);
  o = own();
  const best = o.reduce((b, i) => (b == null || fit(i) > fit(b) ? i : b), null);
  it.notMine = !o.length;
  if (o.length && (!o.includes(it.pick) || (!it.manual && fit(best) > fit(it.pick)))) { it.pick = best; it.pxK = null; it.err = ""; it.unsure = false; it.sel = true; it.pid = null; it.okPf = false; }
  if (it.notMine) it.sel = false;
  return o;
}
// your portfolio searched with what the scan read (and the scan's own matches): name and number together first,
// then name with a partial number or the set size, then the name alone, then the number with the set size, then the number alone
const SQ_TOK_SKIP = new Set(["ex", "gx", "v", "vmax", "vstar", "the", "of", "and", "lv", "x", "star", "prime", "break", "tag", "team"]);
const sqToks = (s) => mName(s).split(" ").filter((w) => w.length > 2 && !SQ_TOK_SKIP.has(w));
function sqPfSearch(it) {
  const r = it.read || {}, a = it.ai || {};
  // what was read off the card comes first; the scan's own matches are only used for what wasn't read
  // (they can be a different card with the same name, like Pikachu 025/165 for a Pikachu Libre 14/30)
  const scan = it.cards.filter((c) => !c.fromPf), readAny = !!(r.name || a.name_english || a.name || r.n || a.number);
  const names = readAny ? [r.name, a.name_english, a.name].filter(Boolean) : scan.map((c) => c.name);
  const nums = (readAny ? [r.n, a.number].filter(Boolean) : scan.map((c) => c.number)).map((n) => mNum(String(n).split("/")[0])).filter(Boolean);
  const tots = (readAny ? [r.d, a.set_total].filter(Boolean) : scan.map((c) => c.printedTotal).filter(Boolean)).map((n) => mNum(String(n)));
  const nm = new Set(names.map(mName).filter(Boolean)), tk = new Set(names.flatMap(sqToks));
  if (!nm.size && !nums.length) return [];
  const scored = owned(P.items).filter((x) => x.qty > 0).map((x) => {
    const xn = mName(x.name), parts = String(x.num || "").split("/"), xk = mNum(parts[0]), xd = parts[1] ? mNum(parts[1]) : "";
    const exact = nm.has(xn), tok = !exact && sqToks(x.name).some((w) => tk.has(w)), num = !!xk && nums.includes(xk), tot = !!xd && tots.includes(xd);
    const sc = num && exact ? 10 : num && tok ? 8 : exact && tot ? 6 : exact ? 5 : num && tot ? 4 : tok && tot ? 3 : num ? 2 : 0;
    return { x, sc };
  }).filter((y) => y.sc > 0);
  if (!scored.length) return [];
  const top = Math.max(...scored.map((y) => y.sc));
  return scored.filter((y) => y.sc === top).sort((p, q) => q.x.qty - p.x.qty).slice(0, 8).map((y) => y.x);
}
function sqMineHTML(it, c) {
  const mine = sqMine(it, c);
  if (!mine.length) { it.pid = null; return `<div class="sq-mine"><span class="sq-st warn">Not in your portfolio</span><span class="mu">None of the matches for this photo are cards you own. Tap Change to search, or remove it.</span></div>`; }
  const pid = sqMinePick(it, mine);
  const one = new Set(mine.map((x) => x.pf)).size < 2, cp = mine.find((x) => x.id === pid), cpc = sqCopyCond(cp), cur = it.mcond || cpc;
  const csel = `<select class="sq-mcd" data-qf="mcond" data-qid="${it.id}" aria-label="Condition for the trade">${[...CONDS, ...TR_GRADES].map((o) => `<option value="${o}" ${o === cur ? "selected" : ""}>${COND_CODE[o] || o}</option>`).join("")}</select>`;
  return `<div class="sq-mine">${c.fromPf && !it.okPf ? `<span class="sq-st warn sq-chk">Found by searching your portfolio for what was read. Check it's the right card${it.cards.filter((y) => y.fromPf).length > 1 ? " (Change shows the others)" : ""}. <button type="button" class="sq-ok" data-qok="${it.id}">Yes, that's it</button></span>` : ""}<span class="mu">Your copy${mine.length > 1 ? " (tap one)" : ""}:</span>${mine.map((x) => `<button type="button" class="sq-mc" data-qown="${x.id}" data-qid="${it.id}" aria-pressed="${x.id === pid}">${esc(isGraded(x) ? shortGrade(x.grade) : COND_CODE[x.cond] || x.cond || "NM")}${x.var ? " · " + esc(x.var) : ""}${x.pf && !one ? " · " + esc(x.pf) : ""} · ×${x.qty}${x.mkt != null || x.ovr > 0 ? " · " + money(unit(x)) : ""}</button>`).join("")}${sqTarget === "select" ? `<span class="sq-mrow">${csel}</span>` : `<span class="sq-mrow">${csel}<label class="sq-mq">Qty <input data-qf="qty" data-qid="${it.id}" type="number" min="1" step="1" inputmode="numeric" value="${it.qty || 1}" aria-label="Quantity"></label></span>`}</div>`;
}
// the TCGplayer price shown for one of your cards follows the copy you're trading: its condition (or the one
// picked in the dropdown) and its printing
function sqMineSync(it) {
  const c = it.pick >= 0 ? it.cards[it.pick] : null; if (!c) return;
  const mine = sqMine(it, c); if (!mine.length) return;
  const cp = mine.find((x) => x.id === sqMinePick(it, mine)); if (!cp) return;
  const eff = it.mcond || sqCopyCond(cp);
  if (CONDS.includes(eff) && it.cond !== eff) it.cond = eff;
  if (cp.var && it.print !== cp.var) it.print = cp.var;
}
const sqCopyCond = (x) => (!x ? "Near Mint" : isGraded(x) ? shortGrade(x.grade) : x.cond || "Near Mint");
function sqPfs() { return [...new Set(P.items.filter((x) => x.qty > 0 && x.pf).map((x) => x.pf))].sort(); }
function sqRowHTML(it) {
  if (sqOwnMode()) { sqOwnFix(it); sqMineSync(it); }
  const c = it.pick >= 0 ? it.cards[it.pick] : null, a = it.ai;
  const status = it.st === "wait" ? "Waiting…" : it.st === "reading" ? (it.note || "Reading the card…") : it.st === "error" ? it.err : it.err ? it.err : it.unsure ? "Check this match" : "";
  const prints = sqPrints(it, c);
  if (c && !it.print) it.print = prints[0];
  const busy = it.st === "wait" || it.st === "reading";
  return `<div class="sq-r${busy ? " busy" : ""}${it.st === "error" || (it.st === "ready" && !c) ? " bad" : ""}" id="sq-${it.id}">
    <label class="sq-ck"><input type="checkbox" data-qk="${it.id}" ${it.sel ? "checked" : ""} ${c && !(sqOwnMode() && it.notMine) ? "" : "disabled"} aria-label="Select this card"></label>
    <button type="button" class="sq-pics" data-qo="${it.id}" aria-label="Fix or change the match">${it.thumb ? `<img src="${it.thumb}" alt="">` : `<span class="sq-ph"></span>`}${c ? `<img src="${esc(c.image)}" alt="" loading="lazy">` : busy ? `<span class="sq-spin" aria-hidden="true"></span>` : ""}</button>
    <div class="sq-t">
      ${c ? `<b class="ptn" data-ptn="sq:${it.id}" role="link" tabindex="0" title="Open on the TCGplayer tab">${esc(c.name)}</b><div class="mu">${esc(c.set || "")} · ${esc(sqNum(c))}${a && a.language && a.language !== "English" ? " · " + esc(a.language) : ""}</div>` : `<b>${busy ? "Scanning…" : "No match yet"}</b>`}
      ${status ? `<div class="sq-st${it.st === "error" || it.err || it.unsure ? " warn" : ""}">${esc(status)}</div>` : ""}
      ${c && it.grade ? `<div class="mu sq-g">Graded: ${esc(it.grade)}</div>` : ""}
      ${sqPriceHTML(it, c)}
    </div>
    <div class="sq-a">${busy ? "" : `<button type="button" class="sq-b" data-qo="${it.id}">${c ? "Change" : "Fix"}</button>`}${c && !busy ? `<button type="button" class="sq-b" data-qc="${it.id}">Comp</button>` : ""}<button type="button" class="sq-x" data-qx="${it.id}" aria-label="Remove from list">✕</button></div>
      ${sqSalesHTML(it, c)}
      ${c && sqOwnMode() ? sqMineHTML(it, c) : c ? `<div class="sq-f">
        <select data-qf="print" data-qid="${it.id}" aria-label="Printing">${prints.map((x) => `<option ${x === it.print ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>
        <select data-qf="cond" data-qid="${it.id}" aria-label="Condition">${CONDS.map((x) => `<option value="${x}" ${x === it.cond ? "selected" : ""}>${{ "Near Mint": "NM", "Lightly Played": "LP", "Moderately Played": "MP", "Heavily Played": "HP", Damaged: "DMG" }[x] || x}</option>`).join("")}</select>
        <input data-qf="qty" data-qid="${it.id}" type="number" min="1" step="1" inputmode="numeric" value="${it.qty || 1}" aria-label="Quantity">
      </div>` : ""}
      ${busy || sqOwnMode() ? "" : sqShadowHTML(it, c)}
      ${sqTarget ? "" : sqOfferHTML(it, c)}
  </div>`;
}
// Redraws one card's row. Android keeps a menu, checkbox or button focused after you use it (iPhone lets go of it), so
// a focused control never holds up the redraw: a box or menu that may still be in use stays exactly as it is while
// everything around it is redrawn, and any other control gets its focus back on the new row.
function sqRow(it, force) {
  const el = $("sq-" + it.id); if (!el || sqView) return;
  const f = document.activeElement, inRow = f !== el && el.contains(f);
  if (inRow && !force && f.matches("select,input:not([type=checkbox])")) sqRowAround(it, el, f);
  else {
    const key = inRow && ["qsh", "qk", "qf", "qpp", "qown", "ptn"].find((k) => f.dataset[k] != null), v = key && f.dataset[key], foldO = inRow && f.matches(".sq-os"), foldS = inRow && f.matches(".sq-lsd>summary");
    el.outerHTML = sqRowHTML(it);
    const row = inRow && $("sq-" + it.id), n = row && (key ? [...row.querySelectorAll(`[data-${key}]`)].find((x) => x.dataset[key] === v) : row.querySelector(foldO ? ".sq-os" : foldS ? ".sq-lsd>summary" : "#none"));
    if (n) n.focus({ preventScroll: true });
  }
  sqBar();
  if (it.pick >= 0 && it.pxK !== sqPxKey(it)) setTimeout(() => sqPrice(it), 0);
}
// redraw every part of the row except the one holding the focused box or menu (f), which only gets its values updated
function sqRowAround(it, el, f) {
  const t = document.createElement("template"); t.innerHTML = sqRowHTML(it).trim();
  const nw = t.content.firstElementChild, held = [...el.children].find((x) => x.contains(f)), twin = [...nw.children].find((x) => x.classList[0] === held.classList[0]);
  for (const x of [...el.children]) if (x !== held) x.remove();
  let after = false;
  for (const x of [...nw.children]) { if (x === twin) { after = true; continue; } if (after) el.append(x); else held.before(x); }
  el.className = nw.className;
  if (held.classList.contains("sq-o")) { if (twin) sqOfferSync(it, f); }
  else held.querySelectorAll("[data-qf]").forEach((x) => { if (x !== f && x.dataset.qf !== "mcond") x.value = x.dataset.qf === "qty" ? it.qty || 1 : it[x.dataset.qf]; });
}
function sqCount() { const n = scanQ.filter((x) => x.st === "wait" || x.st === "reading").length, el = $("sq-n"); if (el) el.textContent = n ? `${n} still reading` : ""; }
function sqBar() {
  const el = $("sq-bar"); if (!el) return;
  const ready = scanQ.filter((x) => x.pick >= 0), sel = ready.filter((x) => x.sel);
  const selV = sel.reduce((a, x) => a + sqVal(x), 0);
  const selPay = sel.reduce((a, x) => a + (x.pxK === sqPxKey(x) ? sqOfferVal(x) : 0), 0);
  if (sqTarget) { el.querySelector("[data-qa=add]").textContent = sqTarget === "select" ? (sel.length ? `Select ${sel.length} in your portfolio` : "Select in your portfolio") : sqTarget === "tradeGive" ? (sel.length ? `Add ${sel.length} of your cards` : "Add your cards") : sel.length ? `Add ${sel.length} of their cards` : "Add their cards"; const pg = el.querySelector(".pg"); if (pg) pg.style.display = "none"; }
  else el.querySelector("[data-qa=add]").textContent = sel.length ? `Add ${sel.length} card${sel.length === 1 ? "" : "s"} to portfolio${selPay ? " · paying " + money(selPay) : selV ? " · " + money(selV) : ""}` : "Add to portfolio";
  // the whole list's TCGplayer market value, counting quantities
  const tv = $("sq-v");
  if (tv) {
    const total = ready.reduce((a, x) => a + sqVal(x), 0), cards = ready.reduce((a, x) => a + Math.max(1, Math.round(+x.qty || 1)), 0);
    const wait = ready.filter((x) => x.pxK !== sqPxKey(x) || x.px === undefined).length, none = ready.filter((x) => x.pxK === sqPxKey(x) && x.px !== undefined && !(x.px > 0)).length;
    tv.innerHTML = ready.length ? `<span class="mu">${ready.some((x) => x.pxSrc === "own" || x.pxSrc === "collectr") ? "Value" : "TCGplayer market value"}</span> <b>${money(total)}</b> <span class="mu">for ${cards} card${cards === 1 ? "" : "s"}${sel.length && sel.length < ready.length ? ` · selected ${money(selV)}` : ""}${wait ? ` · ${wait} still pricing` : ""}${none ? ` · ${none} without a price` : ""}</span>`
      : "";
  }
  el.querySelector("[data-qa=add]").disabled = !sel.length;
  const tb = el.querySelector("[data-qa=trade]"); if (tb) { tb.disabled = !sel.length; tb.textContent = sel.length ? `⇄ Add ${sel.length} to trade` : "⇄ Add to trade"; }
  const ap = el.querySelector("[data-qa=apply]"); if (ap) { const n = sqEdits().length; ap.disabled = !n; ap.textContent = n ? `Apply changes (${n})` : "Apply changes"; }
  sqGroupSync();
  const all = el.querySelector("[data-qa=all]"); if (all) all.textContent = ready.length && sel.length === ready.length ? "Select none" : "Select all";
  const rm = document.querySelector("#ppscan [data-qa=rmsel]"); if (rm) rm.textContent = sel.length ? `Remove ${sel.length} from list` : "Remove from list", rm.disabled = !sel.length;
  sqCount();
}
function sqRender() { sqDraw(); if (window.ppBackSync) ppBackSync(); }
function sqDraw() {
  let ov = $("ppscan"); if (!ov) { ov = document.createElement("div"); ov.id = "ppscan"; ov.className = "ppm-ov"; document.body.appendChild(ov); }
  if (sqView) { ov.dataset.v = "card"; sqDetail(ov); sqGridWatch(); return; }
  // the list stays where it was: redrawn in place, or back from changing a card
  const was = ov.dataset.v === "list" && ov.querySelector(".ppm"), keepY = sqListY != null ? sqListY : was ? was.scrollTop : 0; sqListY = null; ov.dataset.v = "list";
  const pfs = sqPfs(), has = scanQ.length;
  ov.innerHTML = `<div class="ppm sqm" role="dialog" aria-modal="true" aria-labelledby="sc-t">
    <div class="sq-h"><h3 id="sc-t">${sqTarget === "select" ? "Find your cards" : sqTarget === "tradeGive" ? "Scan your cards" : sqTarget === "trade" ? "Scan their cards" : "Scan cards"}</h3><button type="button" class="ppm-x plain sq-close" data-qa="close">Close</button></div>
    <div class="sq-ph2"><button type="button" class="ppm-x primary" data-qa="cam">📷 Take photos</button><button type="button" class="ppm-x" data-qa="lib">🖼 Choose photos</button></div>
    ${has ? `<div class="sq-top"><span class="mu">${scanQ.length} card${scanQ.length === 1 ? "" : "s"}</span> <span class="mu" id="sq-n"></span><span style="flex:1"></span><button type="button" class="cs-back" data-qa="all">Select all</button></div>
      <div class="sq-top sq-top2"><button type="button" class="cs-back" data-qa="rmsel">Remove from list</button><span style="flex:1"></span><button type="button" class="cs-back sq-dl" data-qa="clear">Clear list</button></div>
      <div class="sq-v" id="sq-v"></div>
      ${sqTarget ? "" : sqGroupHTML()}
      <div class="sq-list">${scanQ.map(sqRowHTML).join("")}</div>
      <form id="sq-bar" class="sq-bar"><div class="pg">${pfField(sqDefaults.pf && (pfs.includes(sqDefaults.pf) || !pfs.length) ? sqDefaults.pf : pfs[0] || "", pfs)}
        <label>Condition for selected<select data-qa="cond"><option value="">Keep each</option>${CONDS.map((x) => `<option>${x}</option>`).join("")}</select></label></div>
        ${sqTarget === "select" ? `<button type="button" class="ppm-x sq-add sq-apply" data-qa="apply" disabled>Apply changes</button>` : ""}<button type="submit" class="ppm-x primary sq-add" data-qa="add">Add to portfolio</button>${sqTarget ? "" : `<button type="button" class="ppm-x sq-add sq-trd" data-qa="trade" disabled>⇄ Add to trade</button>`}</form>`
    : `<p class="mu" style="margin:10px 0 4px">Take a photo of each card, one after another. You don't have to wait: each card is read while you take the next, and they all collect here for you to check and add together.</p>
      <p class="mu" style="margin:0">Or choose photos you've already taken. You can pick several at once.</p>`}
  </div>`;
  sqBar(); sqPriceAll();
  if (keepY) ov.querySelector(".ppm").scrollTop = keepY; // after the list is filled in, so it lands on the same cards
}
function sqDetail(ov) {
  const it = sqItem(sqView); if (!it) { sqView = null; return sqRender(); }
  const own = sqOwnMode() ? sqOwnFix(it) : null;
  // the matches show 12 at a time; more load as you scroll to the end
  const gridAll = it.cards.map((_, i) => i).filter((i) => !(sqOwnMode() && !own.includes(i))), gridShow = new Set(gridAll.slice(0, sqGridN)), gridRest = gridAll.length - gridShow.size;
  const r = it.read || {}, a = it.ai, c = it.pick >= 0 ? it.cards[it.pick] : null;
  const saw = a && a.found !== false ? [a.name_english && a.name && a.name_english !== a.name ? `${a.name} (${a.name_english})` : a.name || a.name_english, a.number && (a.number + (a.set_total ? "/" + a.set_total : "")), a.set_name, a.language && a.language !== "English" ? a.language : "", a.edition && a.edition !== "Unlimited" ? a.edition : "", a.finish && a.finish !== "unknown" ? a.finish : "", a.stamp, it.grade].filter(Boolean).map(esc).join(" · ") : "";
  ov.innerHTML = `<div class="ppm sqm" role="dialog" aria-modal="true" aria-labelledby="sc-t">
    <div class="sq-h"><button type="button" class="cs-back" data-qa="list">‹ Back to list</button></div>
    ${it.thumb ? `<img class="sc-photo" src="${it.thumb}" alt="Your photo">` : ""}
    ${saw ? `<p class="sc-saw"><span class="mu">Read:</span> ${saw}${a._by ? ` <span class="mu">(${esc(String(a._by).split(" ")[0])}${a._secs ? ", " + (+a._secs).toFixed(1) + "s" : ""})</span>` : ""}</p>` : it.aiErr ? `<p class="sc-saw" style="color:var(--dn)">${esc(it.aiErr)}. Used basic text reading instead, which can't tell printings apart.</p>` : ""}
    ${it.art ? `<p class="sc-saw"><span class="mu">The number couldn't settle it, so this was matched by its artwork.</span></p>` : ""}
    ${it.langNote ? `<p class="sc-saw" style="color:var(--dn)">${esc(it.langNote)}</p>` : ""}
    ${c ? `<div class="ppm-b" style="margin:0 0 12px"><button type="button" class="ppm-x" data-qc="${it.id}">See comps for ${esc(c.name)}</button></div>` : ""}
    <form id="sq-search" class="cimp-c" style="margin:0 0 12px"><input name="q" type="search" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" value="${esc([r.name, r.n && (r.n + (r.d ? "/" + r.d : ""))].filter(Boolean).join(" "))}" placeholder="Name, number, set, e.g. Jigglypuff 134/214" aria-label="Card name and number" autocomplete="off" style="letter-spacing:0;text-transform:none"><button type="submit" class="ppm-x">Search</button></form>
    ${sqOwnMode() && !own.length ? `<p><b>None of the matches are cards in your portfolio.</b> <span class="mu">Search again above${sqTarget === "tradeGive" ? ", or use “Add from your portfolio” in the trade" : ""}.</span></p>`
      : it.cards.length ? `<p class="mu">${sqOwnMode() ? "Tap your card (only cards in your portfolio):" : "Tap your card:"}</p><div class="sc-grid">${it.cards.map((x, i) => (sqOwnMode() && !own.includes(i)) || !gridShow.has(i) ? "" : `<button type="button" data-qp="${i}"${i === it.pick ? ' class="best"' : ""}>${i === it.pick ? `<i class="sc-best">${it.manual ? "Chosen" : it.typed ? "Top result" : a && i === 0 ? "Best match" : "Chosen"}</i>` : ""}<img src="${esc(x.image)}" alt="" loading="lazy"><b>${esc(x.name)}</b><span>${esc(x.set || "")} · ${esc(sqNum(x))}</span></button>`).join("")}</div>${gridRest > 0 ? `<button type="button" class="sug-more" data-qmore="1">Show more (${gridRest})</button>` : ""}`
      : `<p><b>${esc(it.err || "No matching cards found.")}</b></p>`}
    <div class="ppm-b"><button type="button" class="ppm-x plain" data-qa="list">Back to list</button></div>
  </div>`;
}
function sqToItem(it, pf) {
  const c = it.cards[it.pick];
  return { id: uid(), pf, cat: "Pokemon", set: c.set || "", name: c.name, num: /^\d+$/.test(c.number) && c.printedTotal ? `${c.number}/${c.printedTotal}` : c.number, rarity: c.rarity || "",
    var: it.print || "", grade: (it.grade || "").trim() || "Ungraded", cond: it.cond || "Near Mint", qty: Math.max(1, Math.round(+it.qty || 1)), cost: it.pxK === sqPxKey(it) ? sqOffer(it) : 0, mkt: null, ovr: 0, watch: false, added: today(), notes: "",
    img: c.image, big: c.big, imgT: Date.now(), tcgId: c.tcgId || undefined, ...(c.tcgId ? { tcgSure: true } : {}),
    // the TCGplayer price already looked up while scanning, so the portfolio shows it right away
    ...(!it.grade && c.tcgId && it.pxK === sqPxKey(it) && it.px > 0 ? { mkt: it.px, mktEst: !!it.pxEst, mktV: 2, pT: Date.now() } : {}) };
}
let sqGridN = 12, sqGridObs = null;
function sqGridWatch() {
  const ov = $("ppscan"), b = ov && ov.querySelector("[data-qmore]"); if (sqGridObs) sqGridObs.disconnect(); if (!b || !("IntersectionObserver" in window)) return;
  sqGridObs = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { sqGridObs.disconnect(); sqGridMore(); } }, { root: ov.querySelector(".ppm"), rootMargin: "0px 0px 300px 0px" });
  sqGridObs.observe(b);
}
function sqGridMore() { const m = $("ppscan") && $("ppscan").querySelector(".ppm"), st = m ? m.scrollTop : 0; sqGridN += 12; sqRender(); const m2 = $("ppscan") && $("ppscan").querySelector(".ppm"); if (m2) m2.scrollTop = st; }
let sqTarget = null; // "trade" / "tradeGive" when the scanner was opened from the trade analyzer (their cards / your cards); "select" to select cards in the portfolio
// condition changes made while finding your cards, saved to those copies in the portfolio
function sqEdits() { return scanQ.filter((it) => it.pick >= 0 && it.pid && it.mcond && P.items.some((x) => x.id === it.pid && sqCopyCond(x) !== it.mcond)); }
function sqApplyEdits() {
  const list = sqEdits(); if (!list.length) return;
  selBackup("bulk edit");
  for (const it of list) { const x = P.items.find((y) => y.id === it.pid); if (!x) continue;
    if (TR_GRADES.includes(it.mcond)) x.grade = it.mcond; else { if (isGraded(x)) { x.mkt = null; delete x.mktSrc; delete x.mktNote; delete x.gWant; } x.cond = it.mcond; x.grade = "Ungraded"; }
    delete x.mktLive; delete x.pWhy; delete x.pTry;
    if (isGraded(x)) { gpLook(x, { fresh: true, dropOwn: true }); it.mcond = null; it.pxK = null; continue; }
    if (!isGraded(x) && it.pxK === sqPxKey(it) && it.px > 0 && !(x.ovr > 0)) { x.mkt = it.px; x.mktEst = !!it.pxEst; x.mktV = 2; x.pT = Date.now(); } else { delete x.pT; if (!isGraded(x)) x.mktV = 1; }
    it.mcond = null; it.pxK = null; }
  store(); snap(); render(); fillPrices(); sqRender();
  toast(`Saved the condition of ${list.length} card${list.length === 1 ? "" : "s"}`, { label: "Undo", run: () => { undoImport(); if ($("ppscan")) sqRender(); } });
}
function sqOwnMode() { return sqTarget === "tradeGive" || sqTarget === "select"; }
function sqAddSelected(fm) {
  if (sqTarget === "select") {
    const pick = scanQ.filter((x) => x.sel && x.pick >= 0 && sqMine(x, x.cards[x.pick]).length); if (!pick.length) return;
    for (const it of pick) { const mine = sqMine(it, it.cards[it.pick]), id = sqMinePick(it, mine); if (id) selIds.add(id); }
    scanQ = scanQ.filter((x) => !pick.includes(x)); sqSave(); sqTarget = null;
    const ov = $("ppscan"); if (ov) ov.remove(); tradeOpen = false; detail = null; selMode = false; selStart(); toast(`Selected ${pick.length} card${pick.length === 1 ? "" : "s"}`); return;
  }
  if (sqTarget === "tradeGive") {
    const pick = scanQ.filter((x) => x.sel && x.pick >= 0 && sqMine(x, x.cards[x.pick]).length); if (!pick.length) return;
    let short = 0;
    for (const it of pick) { const c = it.cards[it.pick], want = Math.max(1, Math.round(+it.qty || 1)), mine = sqMine(it, c), x = mine.length ? P.items.find((y) => y.id === sqMinePick(it, mine)) : null;
      if (x) { const mc = it.mcond && it.mcond !== sqCopyCond(x) ? it.mcond : null, gr = mc ? (TR_GRADES.includes(mc) ? mc : "") : isGraded(x) ? x.grade : "", cd = mc && !gr ? mc : x.cond;
        const have = TRD.give.find((t) => t.pid === x.id && (t.grade ? shortGrade(t.grade) : t.cond) === (gr ? shortGrade(gr) : cd)), now = have ? have.qty : 0, q = Math.min(x.qty, now + want); if (now + want > x.qty) short++;
        if (have) have.qty = q; else TRD.give.push(trCard({ ...x, pid: x.id, qty: q, max: x.qty, grade: gr, cond: cd }, "give")); }
    }
    scanQ = scanQ.filter((x) => !pick.includes(x)); sqSave(); trSave(); sqTarget = null;
    const ov = $("ppscan"); if (ov) ov.remove(); tradeOpen = true; render();
    toast(`Added ${pick.length} of your card${pick.length === 1 ? "" : "s"} to the trade${short ? ` (${short} capped at what you own)` : ""}`); return;
  }
  if (sqTarget === "trade") {
    const pick = scanQ.filter((x) => x.sel && x.pick >= 0); if (!pick.length) return;
    for (const it of pick) { const c = it.cards[it.pick], priced = it.pxK === sqPxKey(it) && it.px > 0 && !it.grade;
      TRD.get.push(trCard({ name: c.name, set: c.set, num: sqNum(c), var: it.print || "", cond: it.cond || "Near Mint", grade: it.grade || "", img: c.image, tcgId: c.tcgId, qty: Math.max(1, Math.round(+it.qty || 1)), px: priced ? it.px : null }, "get")); }
    scanQ = scanQ.filter((x) => !pick.includes(x)); sqSave(); trSave(); sqTarget = null;
    const ov = $("ppscan"); if (ov) ov.remove(); tradeOpen = true; render(); toast(`Added ${pick.length} card${pick.length === 1 ? "" : "s"} to the trade`); return;
  }
  const d = Object.fromEntries(new FormData(fm));
  if (d.pf === "__new") { d.pf = String(d.pfNew || "").trim(); if (!d.pf) { toast("Type a name for the new portfolio"); const i = fm.querySelector('[name="pfNew"]'); if (i) i.focus(); return; } }
  const pf = String(d.pf || "").trim(), pick = scanQ.filter((x) => x.sel && x.pick >= 0); if (!pick.length) return;
  let cards = 0;
  let paid = 0;
  for (const it of pick) {
    const x = sqToItem(it, pf); paid += x.cost * x.qty; cards += x.qty;
    // the offer is what you paid each: copies already in the portfolio average with it by quantity. If those copies have
    // no cost recorded (or these have none), they stay separate entries so neither gets a cost it didn't have.
    const same = P.items.find((y) => y.qty > 0 && keyOf(y) === keyOf(x) && (y.cost > 0) === (x.cost > 0));
    if (same) { if (x.cost > 0) same.cost = Math.round(((same.cost * same.qty + x.cost * x.qty) / (same.qty + x.qty)) * 100) / 100; same.qty += x.qty; }
    else P.items.push(x);
  }
  scanQ = scanQ.filter((x) => !pick.includes(x)); sqDefaults.pf = pf; sqSave(); store(); snap(); render(); fillPrices();
  toast(`Added ${cards} card${cards === 1 ? "" : "s"} to ${pf || "your portfolio"}${paid > 0 ? `, ${money(paid)} paid` : ""}`); sqRender();
}

// --- live camera: keeps the camera open so you can shoot card after card ---
let sqStream = null;
async function sqCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return sqPicker(true);
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } }, audio: false }); }
  catch (e) { if (e && e.name === "NotAllowedError") toast("Camera access was blocked, so the regular camera opens instead. Allow camera access for this site in Settings to shoot cards back to back."); return sqPicker(true); }
  sqStream = stream;
  // keep refocusing as you move from card to card, on cameras that can be told to
  try { const tr = stream.getVideoTracks()[0], cap = tr.getCapabilities ? tr.getCapabilities() : {}; if ((cap.focusMode || []).includes("continuous")) tr.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(() => {}); } catch {}
  if (window.ppZoomReset) ppZoomReset();
  const cv = document.createElement("div"); cv.id = "ppcam"; cv.className = "sq-cam";
  cv.innerHTML = `<video playsinline muted autoplay></video><div class="sq-guide" aria-hidden="true"></div><div class="sq-flash"></div>
    <div class="sq-camtop"><span id="sq-camn">Fill the outline with the card and tap the button</span></div>
    <div class="sq-cambar"><button type="button" class="sq-camdone" data-qc="done">Done</button><button type="button" class="sq-shut" data-qc="shot" aria-label="Take photo"></button><button type="button" class="sq-camlast" data-qc="done" aria-label="See list"><img alt=""><i></i></button></div>`;
  document.body.appendChild(cv); sqCamFit();
  const v = cv.querySelector("video"); v.srcObject = stream; v.play().catch(() => {});
  sqCamInfo();
}
function sqCamInfo() {
  const cv = $("ppcam"); if (!cv) return;
  const n = scanQ.filter((x) => x.st === "wait" || x.st === "reading").length, last = scanQ[scanQ.length - 1];
  cv.querySelector("#sq-camn").textContent = scanQ.length ? `${scanQ.length} in list${n ? ` · ${n} reading` : ""}` : "Fill the outline with the card and tap the button";
  const b = cv.querySelector(".sq-camlast"); if (last && last.thumb) { b.querySelector("img").src = last.thumb; b.querySelector("i").textContent = scanQ.length; b.classList.add("on"); }
}
function sqShot() {
  const cv = $("ppcam"), v = cv && cv.querySelector("video"); if (!v || !v.videoWidth) return;
  const c = document.createElement("canvas"); // only the card outline on screen is kept, with some room around it, so the card fills the photo that gets read
  const vr = v.getBoundingClientRect(), gr = cv.querySelector(".sq-guide").getBoundingClientRect(), k = Math.max(vr.width / v.videoWidth, vr.height / v.videoHeight), pad = gr.width * 0.12;
  const X = (x) => (x - vr.left - vr.width / 2) / k + v.videoWidth / 2, Y = (y) => (y - vr.top - vr.height / 2) / k + v.videoHeight / 2;
  const x0 = Math.max(0, X(gr.left - pad)), y0 = Math.max(0, Y(gr.top - pad)), x1 = Math.min(v.videoWidth, X(gr.right + pad)), y1 = Math.min(v.videoHeight, Y(gr.bottom + pad));
  c.width = Math.round(x1 - x0); c.height = Math.round(y1 - y0); c.getContext("2d").drawImage(v, x0, y0, x1 - x0, y1 - y0, 0, 0, c.width, c.height);
  const fl = cv.querySelector(".sq-flash"); fl.classList.remove("go"); void fl.offsetWidth; fl.classList.add("go");
  if (navigator.vibrate) navigator.vibrate(30);
  c.toBlob((b) => { if (b) { b.ppCard = true; sqAdd([b]).then(sqCamInfo); } }, "image/jpeg", 0.92);
}
function sqCamClose() { if (sqStream) { sqStream.getTracks().forEach((t) => t.stop()); sqStream = null; } const cv = $("ppcam"); if (cv) cv.remove(); if (window.ppZoomReset) ppZoomReset(); sqRender(); }
// the camera covers exactly what's on screen, so the capture button stays in view even while the page is zoomed
function sqCamFit() {
  const cv = $("ppcam"), vv = window.visualViewport; if (!cv || !vv) return;
  if (Math.abs(vv.scale - 1) < 0.01 && !vv.offsetLeft && !vv.offsetTop) { cv.style.cssText = ""; return; }
  cv.style.cssText = `inset:auto;left:${vv.offsetLeft}px;top:${vv.offsetTop}px;width:${vv.width}px;height:${vv.height}px`;
}
if (window.visualViewport) { visualViewport.addEventListener("resize", sqCamFit); visualViewport.addEventListener("scroll", sqCamFit); }
// the phone's own camera or photo library (several photos at once)
function sqPicker(camera) {
  const id = camera ? "pfcam" : "pflib"; let i = $(id);
  if (!i) { i = document.createElement("input"); i.type = "file"; i.accept = "image/*"; i.id = id; i.hidden = true; if (camera) i.setAttribute("capture", "environment"); else i.multiple = true; document.body.appendChild(i);
    i.addEventListener("change", () => { const f = [...i.files]; i.value = ""; if (f.length) { sqAdd(f); if (camera) setTimeout(() => toast("Tap Take photos again for the next card"), 400); } }); }
  i.click();
}

document.addEventListener("click", (e) => {
  if (e.target.closest && e.target.closest("#camb")) { sqTarget = null; sqOpen(); return; }
  const cam = $("ppcam");
  if (cam && cam.contains(e.target)) { const q = e.target.closest("[data-qc]")?.dataset.qc; if (q === "shot") sqShot(); else if (q === "done") sqCamClose(); return; }
  const ov = $("ppscan"); if (!ov || !ov.contains(e.target)) return;
  if (e.target === ov) { sqListY = null; ov.remove(); return; }
  const b = e.target.closest("button"); if (!b) return; const d = b.dataset;
  if (d.qa === "close") { sqListY = null; ov.remove(); }
  else if (d.qa === "trade") sqToTrade();
  else if (d.qa === "apply") sqApplyEdits();
  else if (d.qa === "cam") sqCamera();
  else if (d.qa === "lib") sqPicker(false);
  else if (d.qa === "list") { sqView = null; sqRender(); }
  else if (d.qa === "all") { const ready = scanQ.filter((x) => x.pick >= 0 && !(sqOwnMode() && x.notMine)), on = !(ready.length && ready.every((x) => x.sel)); ready.forEach((x) => (x.sel = on)); ov.querySelectorAll("[data-qk]").forEach((k) => { if (!k.disabled) k.checked = on; }); sqSave(); sqBar(); }
  else if (d.qa === "rmsel") { const n = scanQ.filter((x) => x.sel && x.pick >= 0).length; if (!n) return;
    modal({ title: `Remove ${n} card${n === 1 ? "" : "s"} from the list?`, text: "They won't be added to your portfolio.", buttons: [{ label: "Remove", kind: "danger", value: 1 }, { label: "Cancel", kind: "plain" }] })
      .then((v) => { if (v) { scanQ = scanQ.filter((x) => !(x.sel && x.pick >= 0)); sqSave(); sqRender(); } }); }
  else if (d.qa === "clear") modal({ title: "Clear the whole list?", text: "Cards you haven't added to your portfolio will be removed from this list.", buttons: [{ label: "Clear list", kind: "danger", value: 1 }, { label: "Cancel", kind: "plain" }] })
    .then((v) => { if (v) { scanQ = scanQ.filter((x) => x.st === "wait" || x.st === "reading"); sqSave(); sqRender(); } });
  else if (d.qo) { sqListMark(); sqView = d.qo; sqGridN = 12; sqRender(); ov.querySelector(".ppm").scrollTop = 0; }
  else if (d.qmore) sqGridMore();
  else if (d.qc) sqComp(d.qc);
  else if (d.qok) { const it = sqItem(d.qok); if (it) { it.okPf = true; sqSave(); const n = ov.querySelector(`#sq-${it.id} .sq-chk`); if (n) n.remove(); } }
  else if (d.qown) { const it = sqItem(d.qid); if (it) { it.pid = d.qown; it.mcond = null; it.okPf = true; sqSave(); sqRow(it, true); ov.querySelectorAll(`[data-qown][data-qid="${it.id}"]`).forEach((m) => m.setAttribute("aria-pressed", String(m.dataset.qown === d.qown))); } }
  else if (d.qgpp) { sqGroupSetPct(+d.qgpp); sqSave(); }
  else if (d.qpp) { const it = sqItem(d.qid); if (it) { sqSetPct(it, +d.qpp); sqSave(); } }
  else if (d.qx) { scanQ = scanQ.filter((x) => x.id !== d.qx); sqPhotos.delete(d.qx); sqSave(); const el = $("sq-" + d.qx); if (el) el.remove(); if (!scanQ.length) sqRender(); else sqBar(); }
  else if (d.qp != null) { const it = sqItem(sqView); if (it) { it.pick = +d.qp; it.manual = true; it.okPf = true; it.pid = null; it.unsure = false; it.err = ""; it.sel = true; sqSave(); } sqView = null; sqRender(); }
  else if (d.qa === "comps") { const it = sqItem(sqView), c = it && it.cards[it.pick]; if (!c) return; ov.remove(); syncScrollLock();
    $("q").value = `${c.name} ${/^\d+$/.test(c.number) && c.printedTotal ? c.number + "/" + c.printedTotal : c.number}`;
    const t = $("tb").querySelector('[data-t="ebay"]'); if (t && tab !== "ebay") t.click(); tcgQ = ""; load(); scrollTo({ top: 0, behavior: "smooth" }); }
});
document.addEventListener("change", (e) => {
  const t = e.target; if (!t.closest || !t.closest("#ppscan")) return;
  if (t.dataset.qk) { const it = sqItem(t.dataset.qk); if (it) it.sel = t.checked; sqSave(); sqBar(); }
  else if (t.dataset.qf === "mcond") { const it = sqItem(t.dataset.qid); if (!it) return; const c = it.cards[it.pick], mine = c ? sqMine(it, c) : [];
    // the selected copy stays selected (a 1st Edition card doesn't turn into your Unlimited one): only another copy of
    // the same printing that's already in that condition is used instead; otherwise your copy is priced in that condition
    const cur = mine.find((x) => x.id === it.pid), m = cur && mine.find((x) => sqCopyCond(x) === t.value && mVar(x.var) === mVar(cur.var) && String(x.tcgId || "") === String(cur.tcgId || ""));
    if (sqTarget === "select") it.mcond = cur && sqCopyCond(cur) === t.value ? null : t.value; // editing this copy: no switching
    else if (m) { it.pid = m.id; it.mcond = null; } else it.mcond = t.value;
    it.okPf = true; sqSave(); sqRow(it, true); }
  else if (t.dataset.qf) { const it = sqItem(t.dataset.qid); if (!it) return; if (t.dataset.qf === "qty") it.qty = Math.max(1, Math.round(+t.value || 1)); else it[t.dataset.qf] = t.value; sqSave();
    if (t.dataset.qf !== "qty") sqPrice(it); sqRow(it); }
  else if (t.dataset.qa === "cond" && t.value) { for (const it of scanQ) if (it.sel && it.pick >= 0) it.cond = t.value; sqSave();
    document.querySelectorAll("#ppscan select[data-qf=cond]").forEach((s) => { const it = sqItem(s.dataset.qid); if (it && it.sel) s.value = it.cond; }); toast(`Set ${t.value} for the selected cards`); t.value = ""; sqPriceAll(); for (const it of scanQ) if (it.sel && it.pick >= 0) sqRow(it); sqBar(); }
});
// the phone's Back button closes what's open instead of leaving the app: the camera, then a card opened from the scan
// list, then the window itself (back.js)
ppBack({ sel: "body > .ppm-ov, body > .sq-cam, body > .al-ov", extra: () => (sqView && $("ppscan") ? 1 : 0),
  close: (ov) => { if (ov.id === "ppcam") sqCamClose(); else if (ov.id === "ppscan" && sqView) { sqView = null; sqRender(); } else ov.click(); } });
// a box you tap in the list is brought out from behind the bar at the bottom of the window
document.addEventListener("focusin", (e) => { const t = e.target; if (!t.closest || !t.closest("#ppscan .sq-r") || !t.matches("input,select")) return;
  setTimeout(() => { const bar = $("sq-bar"), m = document.querySelector("#ppscan .ppm"); if (!bar || !m || document.activeElement !== t) return; const d = t.getBoundingClientRect().bottom + 10 - bar.getBoundingClientRect().top; if (d > 0) m.scrollTop += d; }, 60); });
document.addEventListener("submit", (e) => {
  if (e.target.id === "sq-search") { e.preventDefault(); const it = sqItem(sqView); if (!it) return;
    const q = new FormData(e.target).get("q") || "", r = sqParseTyped(q); if (!r.name && !r.n) return;
    const btn = e.target.querySelector("button"); btn.textContent = "Searching…"; btn.disabled = true;
    it.ai = it.ai ? { ...it.ai, _by: "" } : null;
    sqFind(it, r, true).then(() => { it.unsure = false; sqSave(); if (sqView === it.id) { sqRender(); const m = $("ppscan") && $("ppscan").querySelector(".ppm"); if (m) m.scrollTop = 0; } }); }
  else if (e.target.id === "sq-bar") { e.preventDefault(); sqAddSelected(e.target); }
});

/* ---------- actions ---------- */
function exportCSV() {
  const c = (v) => { v = v == null ? "" : String(v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const rows = [["Portfolio Name", "Category", "Set", "Product Name", "Card Number", "Rarity", "Variance", "Grade", "Card Condition", "Average Cost Paid", "Quantity", `Market Price (As of ${P.asOf || today()})`, "Price Override", "Watchlist", "Date Added", "Notes", "Condition Fine-tune"]];
  for (const x of P.items) rows.push([x.pf, x.cat, x.set, x.name, x.num, x.rarity, x.var, x.grade, x.cond, x.qty ? x.cost : "", x.qty || "", x.mkt ?? "", x.ovr || 0, x.watch, x.added, x.notes, cfOn(x) ? cfName(x.cond, x.cp) + " (" + x.cp + "%)" : ""]);
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([rows.map((r) => r.map(c).join(",")).join("\n")], { type: "text/csv" }));
  a.download = "price-plot-portfolio-" + today() + ".csv"; document.body.appendChild(a); a.click(); a.remove();
}
// Tapping a card's name anywhere (portfolio list, card page, edit forms, trade, trade summary) opens the TCGplayer
// tab on that card: its exact TCGplayer product, condition and printing when known. Graded cards open on Near Mint.
function ptnFind(id) {
  // a scanned card that isn't in a trade or the portfolio yet: its matched TCGplayer product, printing and condition
  if (/^sq:/.test(id)) { const it = sqItem(id.slice(3)); return it && it.pick >= 0 && it.cards[it.pick] ? sqToItem(it, "") : null; }
  return P.items.find((y) => y.id === id) || (preview && preview.id === id ? preview : null) || TRD.give.find((c) => c.id === id) || TRD.get.find((c) => c.id === id) || (/^a:/.test(id) ? addRows[+id.slice(2)] : null)
    || TH.flatMap((r) => [...(r.give || []), ...(r.get || [])]).find((c) => c.id === id.replace(/^h:/, "")) || null; }
// what the TCGplayer tab needs to show a card's exact product on its own, without a search: sealed products always go
// straight to it, and cards fall back to it when the condition-price service is out (daily limit) or can't find the product
function tcgPin(x, cond) {
  if (!x || !x.tcgId) return null;
  const sealed = isSealed(x);
  return { name: x.name || "", set: x.set || "", num: x.num || "", image: x.big || x.img || "", print: x.var && x.var !== "Normal" ? x.var : "", cond: sealed ? "Sealed" : CONDS.includes(cond) ? cond : "Near Mint", sealed };
}
async function openTcgFor(id) {
  const x = ptnFind(id); if (!x) return;
  if (ED) { await edClose(); if (ED) return; }
  // from the scan list: close it (the scanned cards stay in the list; Scan opens it again where you left off)
  if (/^sq:/.test(id)) { sqListMark(); const so = $("ppscan"); if (so) so.remove(); sqView = null; syncScrollLock(); }
  document.querySelectorAll(".ts-ov").forEach((o) => o.remove());
  if (detail) closeDetail(false, true);
  if (editing) { editing = null; render(); }
  if (P.items.includes(x)) gpOpen(x);
  const raw = !(x.grade && !/^ungraded$/i.test(x.grade));
  $("q").value = [ebName(x.name), ebNum(x.num)].filter(Boolean).join(" "); ppTcgFilter(raw ? x.cond || "Near Mint" : "Near Mint", x.var, x.tcgId, x.set, tcgPin(x, raw ? x.cond : "Near Mint")); tcgQ = "";
  const b = $("tb").querySelector('[data-t="tcg"]'); if (b && tab !== "tcg") b.click(); else loadTcg();
  scrollTo({ top: 0, behavior: "smooth" });
}
const ptnHit = (e) => { const n = e.target.closest && e.target.closest("[data-ptn]"); if (!n || (selMode && n.closest(".pr"))) return null; return n; };
document.addEventListener("click", (e) => { const n = ptnHit(e); if (!n) return; e.preventDefault(); e.stopPropagation(); openTcgFor(n.dataset.ptn); }, true);
document.addEventListener("keydown", (e) => { if (e.key !== "Enter" && e.key !== " ") return; const n = ptnHit(e); if (!n) return; e.preventDefault(); e.stopPropagation(); openTcgFor(n.dataset.ptn); }, true);
// The Comp button: TCGplayer is the market standard, so raw cards open the TCGplayer tab on their condition and printing
// (the eBay search waits until the eBay tab is opened). Graded cards open eBay on their grade, since TCGplayer has no graded sales.
function comp(x) {
  const name = ebName(x.name), num = ebNum(x.num), gi = gradeOf(x);
  if (gi) {
    $("q").value = [name, num, shortGrade(x.grade)].filter(Boolean).join(" "); ppEbayFilter(shortGrade(x.grade)); tcgQ = "";
    const b = $("tb").querySelector('[data-t="ebay"]'); if (b && tab !== "ebay") b.click(); else load(); // opening the tab runs the search
  } else {
    $("q").value = [name, num].filter(Boolean).join(" "); ppTcgFilter(x.cond || "Near Mint", x.var, x.tcgId, x.set, tcgPin(x, x.cond)); tcgQ = "";
    const b = $("tb").querySelector('[data-t="tcg"]'); if (b && tab !== "tcg") b.click(); else loadTcg();
  }
  scrollTo({ top: 0, behavior: "smooth" });
}
function saveForm(fm) {
  const d = Object.fromEntries(new FormData(fm)), id = fm.dataset.fid, old = P.items.find((x) => x.id === id), cv = cfParse(d.cond);
  if (d.pf === "__new") { d.pf = String(d.pfNew || "").trim(); if (!d.pf) { toast("Type a name for the new portfolio"); const i = fm.querySelector('[name="pfNew"]'); if (i) i.focus(); return; } } delete d.pfNew;
  const x = { ...(old || { id: uid(), cat: "Pokemon", rarity: "", mkt: null, watch: false, added: today() }),
    name: d.name.trim(), set: d.set.trim(), num: d.num.trim(), var: d.var.trim(), cond: CONDS.includes(cv.cond) ? cv.cond : d.cond, cp: cv.cp, grade: d.grade.trim() || "Ungraded",
    qty: Math.max(0, Math.round(num(d.qty) ?? 1)), cost: num(d.cost) || 0, ovr: num(d.ovr) || 0, pf: d.pf.trim(), notes: d.notes.trim() };
  if (!x.name) return;
  if (old && (old.name !== x.name || old.set !== x.set || old.num !== x.num)) { x.img = undefined; x.imgT = 0; delete x.tcgId; delete x.tcgSure; x.mktV = 0; x.pTry = 0; }
  // a pasted TCGplayer link (or product number) picks the card by hand: its picture and price come from that product
  let linked = false;
  if ("tcgUrl" in d) {
    const u = String(d.tcgUrl || "").trim(), tid = (u.match(/tcgplayer\.com\/product\/(\d+)/i) || u.match(/^(\d{3,9})$/) || [])[1] || "";
    if (u && !tid) { toast("That doesn't look like a TCGplayer card link"); return; }
    if (tid && tid !== String((old && old.tcgId) || "")) { x.tcgId = tid; x.tcgSure = true; x.img = `https://tcgplayer-cdn.tcgplayer.com/product/${tid}_200w.jpg`; x.big = `https://tcgplayer-cdn.tcgplayer.com/product/${tid}_400w.jpg`; x.imgT = Date.now(); linked = true; }
    else if (!u && old && old.tcgId) { delete x.tcgId; delete x.tcgSure; x.img = null; x.big = null; x.imgT = Date.now(); linked = true; }
    delete d.tcgUrl;
  }
  const repriced = old && !isGraded(x) && (linked || old.cond !== x.cond || old.var !== x.var || old.name !== x.name || isGraded(old));
  if (repriced) { x.mktV = 0; x.pTry = 0; delete x.mktLive; delete x.pWhy; delete x.mktEst; }
  if (old && (old.cond !== x.cond || old.var !== x.var || old.name !== x.name || !x.cp)) { delete x.mktHi; delete x.pHiT; x.pHiTry = 0; }
  if (!x.cp) delete x.cp;
  const unpriced = old && old.ovr > 0 && !(x.ovr > 0); if (unpriced) x.pTry = 0;
  // a grade added or changed: the card moves to its graded price
  const regraded = isGraded(x) && (!old || !isGraded(old) || shortGrade(old.grade) !== shortGrade(x.grade) || gpTier(old) !== gpTier(x) || gpStale(old) || old.mkt == null || (gpSrc(old) && old.var !== x.var));
  const dropOwn = regraded && old && old.ovr > 0 && old.ovr === x.ovr;
  if (old && isGraded(old) && !isGraded(x)) { x.mkt = null; delete old.mktSrc; delete x.mktSrc; delete old.mktNote; delete x.mktNote; delete old.gWant; delete x.gWant; }
  if (old) Object.assign(old, x); else P.items.push(x);
  if (regraded || (isGraded(x) && unpriced && x.mkt == null)) gpLook(old || x, { fresh: true, dropOwn, say: true });
  editing = null; store(); snap(); render();
  // you removed your own price: look this card's TCGplayer price up now, ahead of the background queue
  const it = old || x;
  if (unpriced && it.mkt == null && !isGraded(it)) {
    const i = pfq.indexOf(it); if (i >= 0) { pfq.splice(i, 1); pfTotal = Math.max(0, pfTotal - 1); }
    priceOne(it).then((ok) => { it.pTry = Date.now(); store(); snap(); if (!detail && !editing) render(); if (!ok) toast(`TCGplayer has no price for ${it.name} in ${it.cond || "this condition"}`); });
  }
  // a new condition or printing: look its TCGplayer price(s) up now, ahead of the background queue
  if (repriced && it.tcgId && !unpriced) {
    const i = pfq.indexOf(it); if (i >= 0) { pfq.splice(i, 1); pfTotal = Math.max(0, pfTotal - 1); }
    priceOne(it).then((ok) => { it.pTry = Date.now(); store(); snap(); if (!detail && !editing) render(); if (linked && !ok) toast(`TCGplayer has no price for that card in ${it.cond || "this condition"}`); });
  } else if (cfOn(it) && !(it.mktHi > 0) && it.tcgId) priceHi(it).then(() => { store(); snap(); if (!detail && !editing) render(); });
  fillPrices();
}
/* ---------- selecting several cards: press and hold a card, then tap others; edit or remove them together ---------- */
function selBarHTML() {
  if (GL.open) return glSelBar();
  const n = selIds.size, shownN = selList().length, cards = P.items.filter((x) => selIds.has(x.id)).reduce((a, x) => a + (x.qty || 0), 0);
  return `<div class="pfsel-t"><b>${n} selected</b>${n ? ` <span class="mu">${cards} card${cards === 1 ? "" : "s"}</span>` : ""}<span style="flex:1"></span>
    <button type="button" class="cs-back" data-ps="all">${shownN && selList().every((x) => selIds.has(x.id)) ? "Select none" : `Select all ${shownN.toLocaleString()}`}</button><button type="button" class="cs-back" data-ps="done">Done</button></div>
    <div class="pfsel-b"><button class="pill" type="button" data-ps="scan">📷 Scan</button><button class="pill on" type="button" data-ps="edit" ${n ? "" : "disabled"}>Edit ${n || ""}</button><button class="pill" type="button" data-ps="trade" ${n ? "" : "disabled"}>⇄ Trade</button><button class="pill dl" type="button" data-ps="rm" ${n ? "" : "disabled"}>Remove</button></div>`;
}
// update the checkmarks and the bar without redrawing the page
function selSync() {
  document.querySelectorAll("#pf .pr[data-id]").forEach((r) => { const on = selMode ? selIds.has(r.dataset.id) : GL.open && GL.pin === r.dataset.id; r.classList.toggle("sel", on); const k = r.querySelector(".pr-ck"); if (k) k.setAttribute("aria-checked", String(on)); });
  let b = $("pfsel"); if (GL.open && !selMode) { const g = document.querySelector("#pf .gl"), need = !!glPicked().length; if (b && !need) { b.remove(); b = null; } else if (!b && need && g) { b = document.createElement("div"); b.id = b.className = "pfsel"; g.appendChild(b); } }
  if (b) b.innerHTML = selBarHTML();
  if (GL.open) { const c = document.querySelector("#pf .gl-ch"); if (c) { const h = c.offsetHeight, y = c.getBoundingClientRect().bottom < 0; c.innerHTML = glGraph(); glTileAt(); const w = document.querySelector("#pf .gl-bw"); if (w) w.innerHTML = glBar(); if (y) scrollBy(0, c.offsetHeight - h); } } // the list stays put if the graph above it changes height
}
// redraw the portfolio while keeping a card at the same spot on screen (the one under your finger), so the page doesn't jump
function pfZoom(id) { const x = P.items.find((y) => y.id === id); if (x) ppZoom([x.tcgId ? `https://tcgplayer-cdn.tcgplayer.com/product/${x.tcgId}_in_1000x1000.jpg` : "", x.big, x.img], x.name); }
function pfKeep(id, draw) {
  const at = (k) => k && document.querySelector(`#pf .pr[data-id="${CSS.escape(k)}"]`);
  let r = at(id);
  if (!r) r = [...document.querySelectorAll("#pf .pr[data-id]")].find((x) => x.getBoundingClientRect().bottom > 0);
  const k = r && r.dataset.id, y0 = r ? r.getBoundingClientRect().top : null;
  draw();
  const r2 = at(k); if (r2 && y0 != null) { const dy = r2.getBoundingClientRect().top - y0; if (Math.abs(dy) > 0.5) scrollBy(0, dy); }
}
function selStart(id) { const was = selMode; selMode = true; GL.pin = null; if (GL.open) glQOff(); if (id) selIds.add(id); editing = null; closeSwipes(); if (!was) pfKeep(id, render); else selSync(); }
function selEnd() { selMode = false; selIds.clear(); pfKeep(null, render); }
function selToggle(id) { if (selIds.has(id)) selIds.delete(id); else selIds.add(id); selSync(); }
// press and hold
let lp = null;
document.addEventListener("pointerdown", (e) => {
  const c = e.target.closest && e.target.closest("#pf .prc"); if (!c || e.button > 0 || e.target.closest("button,a,input,select,label")) return;
  const row = c.closest(".pr[data-id]"); if (!row || editing === row.dataset.id) return;
  clearTimeout(lp && lp.t);
  lp = { id: e.pointerId, x: e.clientX, y: e.clientY, row, t: setTimeout(() => {
    if (!lp || swFingers.size > 1 || (sw && sw.on)) return; const id = lp.row.dataset.id; lp = null; sw = null;
    selJust = Date.now(); selJustId = id; try { navigator.vibrate && navigator.vibrate(15); } catch {}
    if (selMode) selToggle(id); else selStart(id);
  }, 450) };
});
const lpOff = (e) => { if (lp && (!e || e.pointerId === lp.id)) { clearTimeout(lp.t); lp = null; } };
document.addEventListener("pointermove", (e) => { if (lp && e.pointerId === lp.id && Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > 10) lpOff(e); });
document.addEventListener("pointerup", lpOff); document.addEventListener("pointercancel", lpOff);
document.addEventListener("contextmenu", (e) => { if (e.target.closest && e.target.closest("#pf .prc")) e.preventDefault(); });
// a copy of the portfolio from just before a change made to many cards at once, for Undo
function selBackup(what) { try { localStorage.setItem(UNDO_KEY, JSON.stringify({ at: Date.now(), source: what, P })); } catch {} }
async function selRemove() {
  const pick = P.items.filter((x) => selIds.has(x.id)); if (!pick.length) return;
  const ok = await modal({ title: `Remove ${pick.length} item${pick.length === 1 ? "" : "s"} from your portfolio?`, text: esc(pick.slice(0, 5).map((x) => x.name).join(", ") + (pick.length > 5 ? ` and ${pick.length - 5} more` : "")), buttons: [{ label: "Remove", value: true, kind: "danger" }, { label: "Keep", value: false, kind: "primary" }] });
  if (!ok) return;
  selBackup("bulk remove"); P.items = P.items.filter((x) => !selIds.has(x.id)); store(); snap(); selMode = false; selIds.clear(); render();
  toast(`Removed ${pick.length} item${pick.length === 1 ? "" : "s"}`, { label: "Undo", run: undoImport });
}
/* ---------- the edit window for the selected cards: each card edited on its own as you scroll, with the total value
   kept up to date, and an optional "Set the same for all". Nothing is saved until Apply changes. ---------- */
let ED = null; // { ids, d: Map(id -> draft fields), px: Map(key -> price | null | undefined) }
const edGr = (d) => (d.grade && !/^ungraded$/i.test(d.grade) ? shortGrade(d.grade) : "");
const edKey = (x, d) => [x.tcgId || "", d.cond || "Near Mint", d.var || "", edGr(d)].join("|");
const edChanged = (x, d) => ["cond", "var", "pf", "notes"].some((k) => (d[k] || "") !== (x[k] || "")) || edGr(d) !== (isGraded(x) ? shortGrade(x.grade) : "") || +d.qty !== +x.qty || +(d.cost || 0) !== +(x.cost || 0);
const edRegr = (x, d) => !!edGr(d) && edGr(d) !== (isGraded(x) ? shortGrade(x.grade) : ""); // a grade added or changed
// the price each for a card as edited: its own price while condition, printing and grade are unchanged
function edPrice(x, d) {
  if (x.ovr > 0 && !edRegr(x, d)) return x.ovr;
  const same = (d.cond || "") === (x.cond || "") && (d.var || "") === (x.var || "") && edGr(d) === (isGraded(x) ? shortGrade(x.grade) : "");
  if (same) return x.mkt != null ? x.mkt : null;
  if (edGr(d)) return P.items.find((y) => y !== x && y.mkt != null && isGraded(y) && shortGrade(y.grade) === edGr(d) && mName(y.name) === mName(x.name) && mNum(y.num) === mNum(x.num))?.mkt ?? null;
  return ED.px.get(edKey(x, d));
}
async function edLookup(x, d) {
  const k = edKey(x, d); if (edGr(d) || !x.tcgId || ED.px.has(k)) return;
  ED.px.set(k, undefined);
  try { const j = await getJSON("/api/tcgprice?" + new URLSearchParams({ id: x.tcgId, cond: d.cond || "Near Mint", print: d.var || "", jp: isJp(x) ? "1" : "" })); ED.px.set(k, j.market > 0 ? j.market : null); }
  catch { ED.px.set(k, null); }
  if (ED) { for (const id of ED.ids) { const y = P.items.find((z) => z.id === id), e = ED.d.get(id); if (y && e && edKey(y, e) === k) edRowPrice(y); } edTotal(); }
}
function edPriceHTML(x, d) {
  const px = edPrice(x, d), q = Math.max(0, Math.round(+d.qty || 0)), changed = px !== undefined && !((d.cond || "") === (x.cond || "") && (d.var || "") === (x.var || "") && edGr(d) === (isGraded(x) ? shortGrade(x.grade) : ""));
  if (px === undefined) return `<span class="mu">Looking up the price…</span>`;
  if (px == null) return `<span class="mu">${edGr(d) ? "The graded price is looked up when you apply" : "No price yet"}</span>`;
  return `<span class="mu">${x.ovr > 0 && !edRegr(x, d) ? "Your price" : edGr(d) ? "Graded price" : "TCGplayer"}</span> <b>${money(px)}</b>${q !== 1 ? ` <span class="mu">× ${q} = ${money(px * q)}</span>` : ""}${changed ? ` <span class="ed-new">new</span>` : ""}`;
}
function edRowHTML(x) {
  const d = ED.d.get(x.id), g = edGr(d), cur = g || d.cond || "Near Mint", mk = edPrice(x, d);
  const conds = [...CONDS, ...(d.cond === "Sealed" ? ["Sealed"] : []), ...TR_GRADES, ...(g && !TR_GRADES.includes(g) ? [g] : [])];
  const prints = printsCache.get(String(x.tcgId)) || (x.tcgId ? (d.var ? [d.var] : []) : PRINTS_ANY);
  const pfs = [...new Set(P.items.map((y) => y.pf).filter(Boolean))].sort();
  const pc = mk > 0 && d.cost > 0 ? String(Math.round((d.cost / mk) * 1000) / 10) : "";
  return `<div class="ed-r${edChanged(x, d) ? " chg" : ""}" id="ed-${x.id}">
    <button type="button" class="ed-pic" data-ezm="${x.id}" aria-label="Enlarge picture" ${x.img ? "" : "disabled"}>${x.img ? `<img src="${esc(x.img)}" alt="" loading="lazy">` : ""}</button>
    <div class="ed-t"><b class="ptn" data-ptn="${x.id}" role="link" tabindex="0" title="Open on the TCGplayer tab">${esc(x.name)}</b><div class="mu">${esc([x.set, x.num].filter(Boolean).join(" · "))}</div><div class="ed-p" data-epx="${x.id}">${edPriceHTML(x, d)}</div></div>
    <button type="button" class="sq-x" data-edrop="${x.id}" aria-label="Take off this list">✕</button>
    <div class="ed-f">
      ${isSealed(x) ? "" : `<label><span>Condition</span><select data-ef="cond" data-eid="${x.id}">${conds.map((o) => `<option value="${esc(o)}" ${o === cur ? "selected" : ""}>${esc(COND_CODE[o] || o)}</option>`).join("")}</select></label>`}
      <label><span>Printing</span><select data-ef="var" data-eid="${x.id}">${printOpts(prints, d.var || "")}</select></label>
      <label><span>Qty</span><input data-ef="qty" data-eid="${x.id}" type="number" min="0" step="1" inputmode="numeric" value="${esc(d.qty)}"></label>
      <label class="ed-pf"><span>Portfolio</span><select data-ef="pf" data-eid="${x.id}">${[...new Set([...pfs, d.pf].filter(Boolean))].map((p) => `<option ${p === d.pf ? "selected" : ""}>${esc(p)}</option>`).join("")}</select></label>
      <label class="ed-pt"><span>Paid</span><button type="button" class="ed-dd" data-eshow="${x.id}" aria-expanded="${!edHid(x.id)}" aria-label="${edHid(x.id) ? "Show" : "Hide"} what you paid">${edHid(x.id) ? "•••" : "Hide"}<i aria-hidden="true">${edHid(x.id) ? "▾" : "▴"}</i></button></label>
      ${edHid(x.id) ? "" : `<label class="ed-cost"><span>Paid each $</span><input data-ef="cost" data-eid="${x.id}" type="number" min="0" step="any" inputmode="decimal" value="${d.cost > 0 ? d.cost : ""}"></label>
      <label class="ed-pc"><span>% of market</span><input data-ef="pct" data-eid="${x.id}" type="number" min="0" step="any" inputmode="decimal" value="${pc}" ${mk > 0 ? "" : "disabled placeholder=\"–\""}></label>`}
    </div></div>`;
}
// Paid each is hidden in the multi-card editor behind a small "Paid ▾" dropdown on each card, until tapped
const edHid = (id) => !(ED && ED.show && ED.show.has(id));
function edRowPrice(x) {
  const el = document.querySelector(`#pfed [data-epx="${x.id}"]`), d = ED.d.get(x.id); if (!el || !d) return;
  el.innerHTML = edPriceHTML(x, d);
  const mk = edPrice(x, d), pc = document.querySelector(`#pfed [data-ef="pct"][data-eid="${x.id}"]`);
  if (pc && document.activeElement !== pc) { pc.disabled = !(mk > 0); pc.placeholder = mk > 0 ? "" : "–"; pc.value = mk > 0 && d.cost > 0 ? String(Math.round((d.cost / mk) * 1000) / 10) : ""; }
  const r = $("ed-" + x.id); if (r) r.classList.toggle("chg", edChanged(x, d));
}
function edTotal() {
  if (!ED) return; const el = $("ed-v"); if (!el) return;
  let v = 0, cards = 0, none = 0, wait = 0, chg = 0;
  for (const id of ED.ids) { const x = P.items.find((y) => y.id === id), d = ED.d.get(id); if (!x || !d) continue;
    const q = Math.max(0, Math.round(+d.qty || 0)), px = edPrice(x, d); cards += q; if (px === undefined) wait++; else if (px == null) none++; else v += px * q; if (edChanged(x, d)) chg++; }
  el.innerHTML = `<span class="mu">Market value</span> <b>${money(v)}</b> <span class="mu">for ${cards} card${cards === 1 ? "" : "s"}${wait ? ` · ${wait} pricing` : ""}${none ? ` · ${none} without a price` : ""}</span>`;
  const b = document.querySelector("#pfed [data-ea=apply]"); if (b) { b.disabled = !chg; b.textContent = chg ? `Apply changes (${chg} card${chg === 1 ? "" : "s"})` : "Apply changes"; }
}
function edOpen() {
  const ids = P.items.filter((x) => selIds.has(x.id)).map((x) => x.id); if (!ids.length) return;
  ED = { ids, d: new Map(), px: new Map(), show: new Set() };
  for (const id of ids) { const x = P.items.find((y) => y.id === id); ED.d.set(id, { cond: x.cond || "Near Mint", var: x.var || "", grade: isGraded(x) ? x.grade : "", qty: x.qty, cost: x.cost || 0, pf: x.pf || "", notes: x.notes || "" }); }
  edRender();
  // the printings each card comes in, two at a time
  const todo = ids.map((id) => P.items.find((y) => y.id === id)).filter((x) => x && x.tcgId && !printsCache.get(String(x.tcgId))); let i = 0;
  const next = async () => { const x = todo[i++]; if (!x || !ED) return;
    try { if (!printsCache.get(String(x.tcgId))) printsCache.set(String(x.tcgId), (await getJSON("/api/tcgprints?id=" + encodeURIComponent(x.tcgId))).prints || []); } catch {}
    const list = printsCache.get(String(x.tcgId)); const sel = document.querySelector(`#pfed [data-ef="var"][data-eid="${x.id}"]`);
    if (sel && list && list.length && ED) sel.innerHTML = printOpts(list, ED.d.get(x.id).var || ""); next(); };
  next(); next();
}
function edRender() {
  let ov = $("pfed"); if (!ov) { ov = document.createElement("div"); ov.id = "pfed"; ov.className = "ppm-ov"; document.body.appendChild(ov); }
  const items = ED.ids.map((id) => P.items.find((y) => y.id === id)).filter(Boolean), pfs = [...new Set(P.items.map((y) => y.pf).filter(Boolean))].sort();
  const keep = `<option value="">Keep each</option>`, opt = (v, l) => `<option value="${esc(v)}">${esc(l ?? v)}</option>`;
  ov.innerHTML = `<div class="ppm sqm" role="dialog" aria-modal="true" aria-labelledby="ed-h">
    <div class="sq-h"><h3 id="ed-h">Edit ${items.length} card${items.length === 1 ? "" : "s"}</h3><button type="button" class="ppm-x plain sq-close" data-ea="close">Close</button></div>
    <div class="sq-v" id="ed-v"></div>
    <details class="sq-o ed-all"${ED.allOpen ? " open" : ""}><summary class="sq-os"><b>Set the same for all</b> <span class="mu">optional</span></summary>
      <div class="ed-af">
        <label><span>Condition</span><select data-ea2="cond">${keep}${[...CONDS, ...TR_GRADES].map((c) => opt(c, COND_CODE[c] ? c : c)).join("")}</select></label>
        <label><span>Printing</span><select data-ea2="var">${keep}${PRINTS_ANY.map((c) => opt(c)).join("")}</select></label>
        <label><span>Portfolio</span><select data-ea2="pf">${keep}${pfs.map((c) => opt(c)).join("")}<option value="__new">+ New portfolio…</option></select></label>
        <label data-ea2for="pf" hidden><span>New portfolio name</span><input data-ea2="pfNew" autocomplete="off" placeholder="e.g. Binder 2"></label>
        <label><span>Paid each</span><select data-ea2="costHow">${keep}${opt("amt", "Set $ each")}${opt("pct", "Set % of market")}${opt("clear", "Clear")}</select></label>
        <label data-ea2for="costHow" hidden><span>Amount</span><input data-ea2="costV" type="number" min="0" step="any" inputmode="decimal"></label>
        <label><span>Quantity</span><select data-ea2="qtyHow">${keep}${opt("set", "Set each to")}</select></label>
        <label data-ea2for="qtyHow" hidden><span>Quantity each</span><input data-ea2="qtyV" type="number" min="0" step="1" inputmode="numeric"></label>
      </div>
      <button type="button" class="pill" data-ea="setall">Set for all ${items.length}</button> <span class="mu ed-hint">Fills these in on every card below; you can still change any card after.</span>
    </details>
    <div class="sq-list">${items.map(edRowHTML).join("")}</div>
    <div class="sq-bar ed-bar"><button type="button" class="ppm-x primary sq-add" data-ea="apply" disabled>Apply changes</button></div>
  </div>`;
  edTotal();
  for (const x of items) { const d = ED.d.get(x.id); if (edPrice(x, d) === undefined || (!ED.px.has(edKey(x, d)) && !edGr(d) && edPrice(x, d) == null)) edLookup(x, d); }
}
async function edClose(force) {
  if (!ED) return;
  const chg = ED.ids.filter((id) => { const x = P.items.find((y) => y.id === id); return x && edChanged(x, ED.d.get(id)); }).length;
  if (!force && chg && !(await modal({ title: `Discard changes to ${chg} card${chg === 1 ? "" : "s"}?`, text: "", buttons: [{ label: "Discard", value: true, kind: "danger" }, { label: "Keep editing", value: false, kind: "primary" }] }))) return;
  ED = null; const ov = $("pfed"); if (ov) ov.remove();
}
function edApply() {
  if (!ED) return;
  const chg = ED.ids.map((id) => P.items.find((y) => y.id === id)).filter((x) => x && edChanged(x, ED.d.get(x.id))); if (!chg.length) return;
  selBackup("bulk edit");
  for (const x of chg) {
    const d = ED.d.get(x.id), was = [x.cond, x.var, isGraded(x) ? shortGrade(x.grade) : ""].join("|"), px = edPrice(x, d), regr = edRegr(x, d), wasGr = isGraded(x);
    if (x.cond !== d.cond || edGr(d)) { delete x.cp; delete x.mktHi; delete x.pHiT; } x.cond = d.cond; x.var = d.var; x.grade = edGr(d) ? d.grade : "Ungraded"; x.qty = Math.max(0, Math.round(+d.qty || 0)); x.cost = Math.round((+d.cost || 0) * 100) / 100; x.pf = d.pf;
    if ([x.cond, x.var, isGraded(x) ? shortGrade(x.grade) : ""].join("|") !== was) {
      delete x.mktLive; delete x.pWhy; delete x.pTry;
      if (wasGr && !isGraded(x)) { x.mkt = null; delete x.mktSrc; delete x.mktNote; delete x.gWant; }
      if (regr) gpLook(x, { fresh: true, dropOwn: true });
      else if (px > 0 && !(x.ovr > 0)) { x.mkt = px; x.mktEst = false; x.mktV = isGraded(x) ? x.mktV : 2; x.pT = Date.now(); } else { delete x.pT; if (!isGraded(x)) x.mktV = 1; }
    }
  }
  store(); snap(); ED = null; const ov = $("pfed"); if (ov) ov.remove(); selMode = false; selIds.clear(); render(); fillPrices();
  toast(`Saved changes to ${chg.length} card${chg.length === 1 ? "" : "s"}`, { label: "Undo", run: undoImport });
}
function edSet(id, f, v) {
  const x = P.items.find((y) => y.id === id), d = ED && ED.d.get(id); if (!x || !d) return;
  if (f === "cond") { if (TR_GRADES.includes(v) || (!CONDS.includes(v) && v !== "Sealed" && v)) { d.grade = v; } else { d.cond = v; d.grade = ""; } }
  else if (f === "var") d.var = v; else if (f === "pf") d.pf = v;
  else if (f === "qty") d.qty = Math.max(0, Math.round(+v || 0));
  else if (f === "cost") { d.cost = +v > 0 ? Math.round(+v * 100) / 100 : 0; }
  else if (f === "pct") { const mk = edPrice(x, d); if (mk > 0) { d.cost = v === "" ? 0 : Math.round(mk * +v) / 100; const c = document.querySelector(`#pfed [data-ef="cost"][data-eid="${id}"]`); if (c) c.value = d.cost > 0 ? d.cost.toFixed(2) : ""; } }
  if (f === "cond" || f === "var") edLookup(x, d);
  edRowPrice(x); edTotal();
}
document.addEventListener("input", (e) => { const t = e.target; if (!ED || !t.closest || !t.closest("#pfed") || !t.dataset.ef) return; if (t.tagName !== "SELECT") edSet(t.dataset.eid, t.dataset.ef, t.value); });
document.addEventListener("change", (e) => { const t = e.target; if (!ED || !t.closest || !t.closest("#pfed")) return;
  if (t.dataset.ef) { if (t.tagName === "SELECT") edSet(t.dataset.eid, t.dataset.ef, t.value); return; }
  if (t.dataset.ea2) { const f = document.querySelector(`#pfed [data-ea2for="${t.dataset.ea2}"]`); if (f) { f.hidden = !t.value || t.value === "clear" || (t.dataset.ea2 === "pf" && t.value !== "__new"); if (!f.hidden) { const sp = f.querySelector("span"); if (t.dataset.ea2 === "costHow") sp.textContent = t.value === "pct" ? "Percent of market (%)" : "Amount ($ each)"; f.querySelector("input").focus(); } } }
});
document.addEventListener("click", async (e) => {
  const ov = $("pfed"); if (!ov || !ED || !ov.contains(e.target)) return;
  if (e.target === ov) return edClose();
  const b = e.target.closest("button"); if (!b) return; const d = b.dataset;
  if (d.ea === "close") edClose();
  else if (d.ea === "apply") edApply();
  else if (d.eshow) { const x = P.items.find((y) => y.id === d.eshow), r = $("ed-" + d.eshow); if (!x || !r) return; if (ED.show.has(x.id)) ED.show.delete(x.id); else ED.show.add(x.id); r.outerHTML = edRowHTML(x);
    const c = ov.querySelector(`[data-ef="cost"][data-eid="${x.id}"]`); if (c) c.focus({ preventScroll: true }); }
  else if (d.ezm) { const x = P.items.find((y) => y.id === d.ezm); if (x) ppZoom([x.tcgId ? `https://tcgplayer-cdn.tcgplayer.com/product/${x.tcgId}_in_1000x1000.jpg` : "", x.big, x.img], x.name); }
  else if (d.edrop) { ED.ids = ED.ids.filter((id) => id !== d.edrop); ED.d.delete(d.edrop); selIds.delete(d.edrop); selSync(); const r = $("ed-" + d.edrop); if (r) r.remove(); if (!ED.ids.length) return edClose(true); const h = $("ed-h"); if (h) h.textContent = `Edit ${ED.ids.length} card${ED.ids.length === 1 ? "" : "s"}`; edTotal(); }
  else if (d.ea === "setall") {
    const g = (k) => { const el = ov.querySelector(`[data-ea2="${k}"]`); return el ? el.value : ""; };
    let pf = g("pf"); if (pf === "__new") { pf = g("pfNew").trim(); if (!pf) { toast("Type a name for the new portfolio"); return; } }
    const cond = g("cond"), pr = g("var"), costHow = g("costHow"), costV = g("costV"), qtyHow = g("qtyHow"), qtyV = g("qtyV");
    if ((costHow === "amt" || costHow === "pct") && !(costV !== "" && +costV >= 0)) { toast("Type the amount"); return; }
    if (qtyHow && !(qtyV !== "" && +qtyV >= 0)) { toast("Type the quantity"); return; }
    if (!(cond || pr || pf || costHow || qtyHow)) { toast("Pick something to set for all"); return; }
    for (const id of ED.ids) { const x = P.items.find((y) => y.id === id), dd = ED.d.get(id); if (!x || !dd) continue;
      if (cond) { if (TR_GRADES.includes(cond)) dd.grade = cond; else { dd.cond = cond; dd.grade = ""; } }
      if (pr) dd.var = pr; if (pf) dd.pf = pf; if (qtyHow) dd.qty = Math.max(0, Math.round(+qtyV));
      if (costHow === "clear") dd.cost = 0; else if (costHow === "amt") dd.cost = Math.round(+costV * 100) / 100; }
    ED.allOpen = false; edRender();
    // a % of market waits for the new prices, then is worked out per card
    if (costHow === "pct") { const setPct = () => { for (const id of ED ? ED.ids : []) { const x = P.items.find((y) => y.id === id), dd = ED.d.get(id), mk = x && edPrice(x, dd); if (mk > 0) dd.cost = Math.round(mk * +costV) / 100; }
        if (ED) { edRender(); } };
      const wait = () => { if (!ED) return; if (ED.ids.some((id) => { const x = P.items.find((y) => y.id === id); return x && edPrice(x, ED.d.get(id)) === undefined; })) setTimeout(wait, 300); else setPct(); }; wait(); }
    toast(`Set for all ${ED.ids.length}. Check them, then Apply changes.`);
  }
});
document.addEventListener("toggle", (e) => { if (e.target.classList && e.target.classList.contains("ed-all") && ED) ED.allOpen = e.target.open; }, true);
function impMenu(open) { impOpen = !!open; const m = $("impm"), b = document.querySelector('[data-pa="imp"]'); if (!m) return; m.hidden = !open; if (b) b.setAttribute("aria-expanded", open ? "true" : "false"); }
document.addEventListener("click", (e) => { const m = $("impm"); if (!m || m.hidden) return;
  if (e.target.closest('[data-pa="imp"]')) return; if (!m.contains(e.target) || e.target.closest(".imp-i")) impMenu(false); }, true);
document.addEventListener("click", (e) => {
  const box = $("pf"); if (!box || !box.contains(e.target)) return;
  const dot = e.target.closest && e.target.closest("[data-u]"); if (dot) { if (dot.dataset.u) openLink(dot.dataset.u); return; }
  if (Date.now() - swJust < 400) return;
  const btn = e.target.closest("button");
  const openRow = document.querySelector("#pf .pr.open"); if (openRow && !(btn && btn.dataset.trash)) { closeSwipes(); return; }
  { const r = e.target.closest(".pr[data-id]"); if (r && r.dataset.id === selJustId && Date.now() - selJust < 1500) { selJustId = ""; return; } } // the release after a press and hold
  if (!btn) { const row = !e.target.closest("a,input,select,label,form") && e.target.closest(".pr[data-id]"); if (row && selMode) selToggle(row.dataset.id);
    else if (row && editing !== row.dataset.id && e.target.closest(".pi,.pt-i") && (P.items.find((y) => y.id === row.dataset.id) || {}).img) pfZoom(row.dataset.id); /* the photo enlarges; the rest of the card opens its page */ else if (row && editing !== row.dataset.id) { if (GL.open) glPin(row.dataset.id); else openDetail(row.dataset.id); } return; }
  const d = btn.dataset;
  if (d.thfrom) return thOpenFrom(d.thfrom);
  if (d.pffo) { pffOpen = !pffOpen; render(); return; }
  if (d.pffc) { PFF = {}; try { localStorage.removeItem("pp_pffilter"); } catch {} shown = PAGE; render(); return; }
  if (d.pffx) { pffSet(d.pffx, ""); return; }
  if (d.ps) { if (d.ps === "done") selEnd(); else if (d.ps === "all") { const l = selList(), all = l.length && l.every((x) => selIds.has(x.id)); l.forEach((x) => (all ? selIds.delete(x.id) : selIds.add(x.id))); selSync(); }
    else if (d.ps === "edit") edOpen(); else if (d.ps === "rm") selRemove(); else if (d.ps === "trade") trAddMany([...selIds]); else if (d.ps === "scan") { sqTarget = "select"; sqOpen(); } return; }
  if (d.czr) { cSet({ x0: -Infinity, x1: Infinity, y0: -Infinity, y1: Infinity }); return; }
  if (d.dr) { drng = d.dr; cview = null; render(); return; }
  if (d.dc) { dsel = d.dc; cview = null; render(); return; }
  if (d.dx) { const x = detailItem();
    if (d.dx === "back") closeDetail();
    else if (x && d.dx === "ebay") { const q = queryFor(x, dsel), sel = dsel; closeDetail(false, true); ppEbayFilter(sel); $("q").value = q; const b = $("tb").querySelector('[data-t="ebay"]'); if (b) b.click(); tcgQ = ""; load(); scrollTo({ top: 0, behavior: "smooth" }); }
    else if (x && d.dx === "tcg") { const sel = dsel; closeDetail(false, true); ppTcgFilter(selGrade(sel) ? x.cond : sel, x.var, x.tcgId, x.set, tcgPin(x, selGrade(sel) ? x.cond : sel)); $("q").value = queryFor(x, dsel); tcgQ = ""; const b = $("tb").querySelector('[data-t="tcg"]'); if (b) b.click(); scrollTo({ top: 0, behavior: "smooth" }); }
    return; }
  if (d.ed && detail) { detail = null; }
  if (d.pv != null) { view = d.pv; shown = PAGE; editing = null; render(); }
  else if (d.trd) trAddMany([d.trd]);
  else if (d.cmp) openDetail(d.cmp); // the card's comps page, the same one Comp opens from the scan list
  else if (d.ed) { editing = d.ed; render(); const x = P.items.find((y) => y.id === d.ed); if (x) loadPrints(x); }
  else if (d.zm) pfZoom(d.zm);
  else if (d.cx) { editing = null; render(); }
  else if (d.del) askRemove(d.del);
  else if (d.trash) askRemove(d.trash);
  else if (d.pa === "merge" || d.pa === "replace") applyImport(d.pa);
  else if (d.pa === "cancel") { pending = null; $("pfi").hidden = true; }
  else if (d.pa === "imp") { const m = $("impm"); impMenu(m && m.hidden); }
  else if (d.pa === "clink") cimpSetup();
  else if (d.cx2) cimpAction(d.cx2);
  else if (d.pa === "add") { editing = "new"; render(); }
  else if (d.pa === "coll") clPanel("link");
  else if (d.pa === "gl") glShow();
  else if (d.pa === "trade") { tradeOpen = true; editing = null; render(); scrollTo(0, 0); }
  else if (d.pa === "more") { shown += PAGE; render(); }
  else if (d.pa === "export") exportCSV();
  else if (d.pa === "undo") { modal({ title: "Undo the last import?", text: "Your portfolio goes back to how it was just before it. Changes you've made since then are undone too.", buttons: [{ label: "Undo", value: true, kind: "danger" }, { label: "Keep", value: false, kind: "primary" }] }).then((v) => { if (v) undoImport(); }); }
  else if (d.pa === "clear") { if (confirm("Remove every card from your portfolio on this device? Export a CSV first if you want a backup.")) { P = { items: [], asOf: null }; store(); try { localStorage.removeItem(HKEY); } catch {} try { localStorage.removeItem(GLH_KEY); } catch {} render(); } }
});
document.addEventListener("change", (e) => {
  if ((e.target.id === "pff" || e.target.id === "pff2") && e.target.files[0]) { onFile(e.target.files[0]); e.target.value = ""; }
  else if (e.target.id === "pfo") { sortBy = e.target.value; shown = PAGE; render(); }
});
document.addEventListener("input", (e) => {
  const t = e.target; if (!t.dataset || !t.dataset.qoff || !t.closest("#ppscan")) return;
  const it = sqItem(t.dataset.qoff); if (!it || t.value === "") return;
  sqSetOffer(it, t.value, t);
});
document.addEventListener("change", (e) => {
  const t = e.target; if (!t.dataset || !t.dataset.qsh || !t.closest("#ppscan")) return;
  const it = sqItem(t.dataset.qsh); if (it) sqShadow(it, t.checked);
});
document.addEventListener("input", (e) => {
  const t = e.target; if (!t.dataset || !t.closest || !t.closest("#sq-go") || t.value === "") return;
  if (t.dataset.qgpct) sqGroupSetPct(t.value); else if (t.dataset.qgoff) sqGroupSetTotal(t.value);
});
document.addEventListener("change", (e) => {
  const t = e.target; if (!t.dataset || !t.closest || !t.closest("#sq-go")) return;
  if (t.value !== "" && Number.isFinite(+t.value)) { if (t.dataset.qgpct) sqGroupSetPct(t.value); else if (t.dataset.qgoff) sqGroupSetTotal(t.value); }
  sqSave(); sqGroupSync();
  // tidy the box that was just finished (sqGroupSync leaves the focused one alone)
  const g = sqGroupStats(); if (t.dataset.qgoff) t.value = sqOffTxt(g.offer); else if (t.type === "range") t.value = Math.min(100, Math.round(g.pct)); else t.value = sqPctTxt(g.pct);
});
document.addEventListener("toggle", (e) => {
  const t = e.target; if (t && t.id === "sq-go") { sqGoOpen = t.open; return; }
  if (!t.dataset) return;
  if (t.dataset.qo2) { const it = sqItem(t.dataset.qo2); if (it) it.offOpen = t.open; }
  else if (t.dataset.qls) { const it = sqItem(t.dataset.qls); if (!it || it.lsOpen === t.open) return; it.lsOpen = t.open; if (t.open) { sqSalesPaint(it); sqSalesLoad(it); } }
}, true);
document.addEventListener("change", (e) => {
  const t = e.target; if (!t.dataset || !t.dataset.qoff || !t.closest("#ppscan")) return;
  const it = sqItem(t.dataset.qoff); if (!it) return;
  if (t.value !== "" && Number.isFinite(+t.value)) sqSetOffer(it, t.value);
  t.value = sqOffTxt(sqOffer(it)); sqSave();
});
document.addEventListener("input", (e) => {
  const t = e.target; if (!t.dataset || !t.dataset.qpct || !t.closest("#ppscan")) return;
  const it = sqItem(t.dataset.qpct); if (!it || t.value === "") return;
  sqSetPct(it, t.value, t);
});
document.addEventListener("change", (e) => {
  const t = e.target; if (!t.dataset || !t.dataset.qpct || !t.closest("#ppscan")) return;
  const it = sqItem(t.dataset.qpct); if (!it) return;
  if (t.value === "" || !Number.isFinite(+t.value)) t.value = sqPctTxt(sqPctOf(it)); else sqSetPct(it, t.value);
  t.value = t.type === "range" ? Math.min(100, Math.round(sqPctOf(it))) : sqPctTxt(sqPctOf(it)); sqSave();
});
let qt; document.addEventListener("input", (e) => { if (e.target.id !== "pfq") return; clearTimeout(qt);
  qt = setTimeout(() => { const prev = findTxt.trim(); findTxt = e.target.value;
    if (findTxt.trim() === prev) return; // only spaces changed: nothing to filter
    shown = PAGE; renderList(); }, 200); });
// while the search box is in use, the list keeps at least a screen of height, so fewer matches don't shrink the page under it
document.addEventListener("focusin", (e) => { const b = e.target.id === "pfq" ? $("pflist") : e.target.id === "glq" ? document.querySelector(".gl .gl-ls") : null; if (b) b.style.minHeight = innerHeight + "px"; });
document.addEventListener("focusout", (e) => { if (e.target.id === "pfq") { const b = $("pflist"); if (b) b.style.minHeight = ""; }
  // a moment later, so the tap that left the box still lands on the card under your finger
  if (e.target.id === "glq") setTimeout(() => { const b = document.querySelector(".gl .gl-ls"); if (b && document.activeElement.id !== "glq") b.style.minHeight = ""; }, 400); });
document.addEventListener("change", (e) => { const k = e.target.dataset && e.target.dataset.pff; if (!k || !e.target.closest("#pf")) return; const v = e.target.value.trim(); pffSet(k, (k === "vmin" || k === "vmax") && v !== "" ? String(Math.max(0, +v)) : v); });
document.addEventListener("keydown", (e) => { const k = e.target.dataset && e.target.dataset.pff; if (k && e.key === "Enter") { e.preventDefault(); e.target.blur(); } });
document.addEventListener("submit", (e) => { if (e.target.classList?.contains("pe") && e.target.id !== "be-f") { e.preventDefault(); saveForm(e.target); } });
render();
setTimeout(fillPrices, 1500);
// once: trades completed before each card kept its own price had the total shared by market value. Their cards' paid
// price is worked out again from the saved trade; one you've since changed by hand is left alone.
try { if (!localStorage.getItem("pp_trade_cost2")) { if (thFixCosts()) { thSave(); store(); snap(); render(); } localStorage.setItem("pp_trade_cost2", "1"); } } catch {}
// for alerts.js: the portfolio cards, each card's value, graded or not, and the toast
window.ppPf = { items: () => P.items, unit, isGraded, isSealed, toast };
})();

// Portfolio picker for the add/edit forms: a list of existing portfolios plus "New portfolio…", which shows a name box
function pfField(cur, pfs) {
  const list = [...new Set([...(pfs || []), ...(cur ? [cur] : [])])].filter(Boolean), isNew = !list.length;
  return `<label>Portfolio<select name="pf" data-pfsel>${list.map((p) => `<option value="${esc(p)}" ${p === cur ? "selected" : ""}>${esc(p)}</option>`).join("")}<option value="__new" ${isNew ? "selected" : ""}>+ New portfolio…</option></select></label>
  <label class="pfnew" ${isNew ? "" : "hidden"}>New portfolio name<input name="pfNew" placeholder="e.g. Binder 2" autocomplete="off"></label>`;
}
document.addEventListener("change", (e) => {
  const sel = e.target.closest && e.target.closest("select[data-pfsel]"); if (!sel) return;
  const box = sel.closest("label").nextElementSibling; if (!box || !box.classList.contains("pfnew")) return;
  box.hidden = sel.value !== "__new"; if (!box.hidden) box.querySelector("input").focus();
});

/* While a pop-up window (scan list, camera, a question) is open, the page behind it stays put. On iPhone a swipe on a
   window that can't scroll any further otherwise scrolls the page underneath. The page is pinned where it was and
   put back at the same spot when the last window closes. */
let lockY = null;
function syncScrollLock() {
  const open = !!document.querySelector("body > .ppm-ov, body > .sq-cam"), b = document.body.style;
  if (open && lockY == null) { lockY = scrollY; Object.assign(b, { position: "fixed", top: -lockY + "px", left: "0", right: "0", width: "100%", overflow: "hidden" }); }
  else if (!open && lockY != null) { const y = lockY; lockY = null; Object.assign(b, { position: "", top: "", left: "", right: "", width: "", overflow: "" }); scrollTo(0, y); }
}
new MutationObserver(syncScrollLock).observe(document.body, { childList: true });
syncScrollLock();

// once, after the "nearest condition" estimate was added: cards still on Collectr's price try TCGplayer again now
// (and again once TCGplayer's listed price per condition was used): cards on Collectr's price or an estimate look again now
try { if (!localStorage.getItem("pp_price_retry2")) { let n = 0; for (const x of P.items) if (!isGraded(x) && (x.mktV !== 2 || x.mktEst)) { x.pTry = 0; if (x.mktEst) x.mktV = 0; n++; } localStorage.setItem("pp_price_retry2", "1"); if (n) { store(); fillPrices(); } } } catch {}
// Price Plot opens on the Portfolio tab (the first one)
{ const b = $("tb").querySelector('[data-t="pf"]'); if (b && tab !== "pf") b.click(); }

/* Once a day the app sends the portfolio's slabs (TCGplayer id and printing only) to the server, which refreshes their
   graded prices with PokeInvest lookups left over at the end of its day, each one every 3rd day. */
setTimeout(() => {
  try {
    const k = "pp-slabwatch2", { items, isGraded } = window.ppPf, day = new Date().toISOString().slice(0, 10); if (localStorage.getItem(k) === day) return;
    const cards = items().filter((x) => x.qty > 0 && isGraded(x) && x.tcgId).map((x) => ({ tcg: String(x.tcgId), print: x.var || "", name: x.name, num: x.num || "", set: x.set || "" }));
    const seen = new Set(), uniq = cards.filter((c) => { const id = c.tcg + "|" + c.print; if (seen.has(id)) return false; seen.add(id); return true; });
    if (!uniq.length) { localStorage.setItem(k, day); return; }
    fetch("/api/slab/watch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cards: uniq.slice(0, 300) }) }).then((r) => { if (r.ok) localStorage.setItem(k, day); }).catch(() => {});
  } catch {}
}, 8000);
