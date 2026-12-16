/* Alerts: the bell in the header opens the inbox; Watching lists every alert; Settings says how and when they come.
   "Set alert" on a card (TCGplayer tab or a portfolio card) opens the New alert sheet. The checks run on the server,
   so alerts arrive with the app closed. This phone's alerts are kept under a private key (pp_alerts), like a shared
   trade link: no account. */
(() => {
  const AK = "pp_alerts";
  let ME = (() => { try { const a = JSON.parse(localStorage.getItem(AK) || "null"); return a && a.id && a.key ? a : null; } catch { return null; } })();
  let D = null, INB = [], view = null, filt = "all", busy = false;
  const e = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const $id = (id) => document.getElementById(id);
  const money = (v) => "$" + Number(v).toLocaleString(undefined, { minimumFractionDigits: Number.isInteger(+v) ? 0 : 2, maximumFractionDigits: 2 });
  const CONDS = [["Near Mint", "NM"], ["Lightly Played", "LP"], ["Moderately Played", "MP"], ["Heavily Played", "HP"], ["Damaged", "DMG"]];
  const AB = { ...Object.fromEntries(CONDS), Sealed: "Sealed" };
  const tz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Chicago"; } catch { return "America/Chicago"; } };
  const toastA = (m) => (window.ppPf ? window.ppPf.toast(m) : alert(m));

  /* ---------- talking to the server ---------- */
  async function api(method, path, body) {
    const r = await fetch("/api/alerts" + path, { method, headers: { "Content-Type": "application/json", "x-alert-id": ME ? ME.id : "", "x-alert-key": ME ? ME.key : "" }, body: body ? JSON.stringify(body) : undefined, cache: "no-store" });
    const j = await r.json().catch(() => ({}));
    if (r.status === 404 && j.gone) { ME = null; D = null; try { localStorage.removeItem(AK); } catch {} }
    if (!r.ok) throw new Error(j.error || "Couldn't reach Price Plot. Try again.");
    return j;
  }
  async function pushNow() { try { if (!("serviceWorker" in navigator) || Notification.permission !== "granted") return null; const reg = await navigator.serviceWorker.ready, s = await reg.pushManager.getSubscription(); return s ? s.toJSON() : null; } catch { return null; } }
  // this phone's alert key: made the first time it's needed
  async function ensure() {
    if (ME && D) return D;
    if (ME) { try { D = await api("GET", ""); return D; } catch (er) { if (ME) throw er; } }
    const r = await fetch("/api/alerts/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tz: tz(), sub: await pushNow() }) });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || "Couldn't turn on alerts. Try again.");
    ME = { id: j.id, key: j.key }; try { localStorage.setItem(AK, JSON.stringify(ME)); } catch {}
    D = j; if (j.tz !== tz()) api("PUT", "", { tz: tz() }).catch(() => {});
    return D;
  }
  const put = async (body) => { await ensure(); D = await api("PUT", "", body); return D; };

  /* ---------- notifications on this phone ---------- */
  const pushOK = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const u8 = (b64) => { const s = atob((b64 + "===".slice((b64.length + 3) % 4)).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(s, (c) => c.charCodeAt(0)); };
  async function pushOn() {
    await ensure();
    const perm = await Notification.requestPermission();
    if (perm !== "granted") throw new Error(perm === "denied" ? "Notifications are blocked for Price Plot. Turn them on in your phone or browser settings." : "Notifications weren't turned on.");
    const reg = await navigator.serviceWorker.register("/sw.js"); await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    const cur = sub && sub.options && sub.options.applicationServerKey ? btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : null;
    if (sub && cur && cur !== D.vapid) { await sub.unsubscribe(); sub = null; }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: u8(D.vapid) });
    const j = sub.toJSON(); try { localStorage.setItem("pp_push", JSON.stringify(j)); } catch {}
    await put({ sub: j });
  }

  /* ---------- the bell and its count ---------- */
  function bell() {
    const hd = document.querySelector("header .hd"); if (!hd || $id("albell")) return;
    const b = document.createElement("button"); b.type = "button"; b.id = "albell"; b.className = "al-bell"; b.setAttribute("aria-label", "Alerts");
    b.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg><span class="al-n" id="aln" hidden></span>`;
    b.onclick = () => open("inbox");
    const thm = $id("thm"); if (thm && thm.nextSibling) hd.insertBefore(b, thm.nextSibling); else hd.appendChild(b);
  }
  function count(n) { const c = $id("aln"); if (!c) return; c.hidden = !n; c.textContent = n > 99 ? "99+" : String(n); const b = $id("albell"); if (b) b.setAttribute("aria-label", n ? `Alerts, ${n} new` : "Alerts"); }
  async function refreshCount() { if (!ME || document.hidden) return; try { D = await api("GET", ""); count(D.unread); } catch {} }

  /* ---------- the screens ---------- */
  const ICON = {
    under: ["#FDE7BE", "#92400E", '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.5"/>'],
    sold: ["#E3ECFA", "#24365C", '<circle cx="5" cy="17" r="1.6"/><circle cx="10" cy="11" r="1.6"/><circle cx="15" cy="14" r="1.6"/><circle cx="20" cy="6" r="1.6"/>'],
    cross: ["#FCE4E2", "#B42318", '<path d="M3 12h18"/><path d="M7 7l5-4 5 4"/><path d="M7 17l5 4 5-4"/>'],
    move: ["#FCE4E2", "#B42318", '<path d="M3 7l6 6 4-4 8 8"/><path d="M21 11v6h-6"/>'],
    digest: ["#E6F4EA", "#1a7f37", '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 15l3-3 3 2 4-5"/>'],
    supply: ["#EDEFF3", "#24365C", '<path d="M4 20V10"/><path d="M10 20V4"/><path d="M16 20v-6"/><path d="M3 20h18"/>'],
    grade: ["#EDEFF3", "#24365C", '<rect x="6" y="3" width="12" height="18" rx="2"/><path d="M9 7h6"/>'],
    search: ["#EDEFF3", "#24365C", '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>'],
    stale: ["#EDEFF3", "#24365C", '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'],
  };
  const KIND = { under: "Underpriced listing", sold: "New sold comp", cross: "Price alert", move: "Price move", digest: "Portfolio digest", supply: "Supply drying up", grade: "Grading spread", search: "Saved search", stale: "Reprice reminder" };
  const ic = (k) => { const [bg, fg, p] = ICON[k] || ICON.search; return `<span class="al-ic" style="background:${bg};color:${fg}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg></span>`; };
  const when = (t) => { const d = new Date(t), now = new Date(); const same = d.toDateString() === now.toDateString(); return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) + (same ? "" : ""); };
  const dayOf = (t) => { const d = new Date(t), n = new Date(), y = new Date(Date.now() - 864e5); return d.toDateString() === n.toDateString() ? "Today" : d.toDateString() === y.toDateString() ? "Yesterday" : d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" }); };
  const backBtn = (to, label) => `<button type="button" class="al-back" data-go="${to}" aria-label="${label}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg></button>`;
  const closeBtn = `<button type="button" class="al-back" data-go="close" aria-label="Close alerts"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`;

  function inboxHTML() {
    const G = { buy: ["under", "sold", "search"], market: ["cross", "move", "supply", "grade"], pf: ["digest", "stale"] };
    const list = INB.filter((m) => filt === "all" || (G[filt] || []).includes(m.kind)), unread = INB.filter((m) => !m.read).length;
    let out = "", last = "";
    for (const m of list) {
      const d = dayOf(m.at); if (d !== last) { out += `<div class="al-day">${e(d)}</div>`; last = d; }
      const [, fg] = ICON[m.kind] || ICON.search;
      out += `<div class="al-it${m.read ? "" : " new"}">${ic(m.kind)}<div class="al-b"><div class="al-k"><b style="color:${fg}">${e(KIND[m.kind] || "Alert")}</b><span>${when(m.at)}</span></div>
        <div class="al-t">${e(m.title)}</div><div class="al-x">${e(m.body)}</div>
        ${m.url || m.card ? `<div class="al-acts">${m.url ? `<button type="button" class="al-p" data-url="${e(m.url)}">${e(m.act || "Open")}</button>` : ""}${m.card ? `<button type="button" class="al-s" data-card="${e(m.card.name + (m.card.num ? " " + m.card.num : ""))}">Comps</button>` : ""}</div>` : ""}</div>
        ${m.read ? "" : `<span class="al-dot" aria-label="New"></span>`}</div>`;
    }
    const nw = D ? D.watches.length + D.searches.length : 0;
    return `<div class="al-hd"><div class="al-hl"><h2>Alerts</h2>${unread ? `<span class="al-cnt">${unread} new</span>` : ""}</div>
      <div class="al-hr"><button type="button" class="pill" data-go="watching">Watching${nw ? " " + nw : ""}</button><button type="button" class="al-back" data-go="settings" aria-label="Alert settings"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg></button>${closeBtn}</div></div>
      <div class="seg al-seg" role="group" aria-label="Filter alerts">${[["all", "All"], ["buy", "Buying"], ["market", "Market"], ["pf", "Portfolio"]].map(([k, l]) => `<button type="button" data-f="${k}" aria-pressed="${filt === k}">${l}</button>`).join("")}</div>
      ${out || `<p class="al-empty">${ME ? (INB.length ? "No alerts of this kind." : "No alerts yet. They show up here, and as notifications if you turn those on.") : "No alerts yet. Tap Set alert on any card (TCGplayer tab or a portfolio card) to start."}</p>`}
      ${INB.length ? `<p class="al-foot">Alerts are kept for 30 days.${D && D.set.quiet ? ` Quiet hours ${hr(D.set.qFrom)} to ${hr(D.set.qTo)}.` : ""} <button type="button" class="al-lnk" data-clear="1">Clear all</button></p>` : ""}`;
  }
  const hr = (h) => new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: "numeric" });

  // the New alert sheet: one card, the checks to turn on, and the numbers for each
  let NA = null;
  function naFrom(card, w) {
    const d = (k, v) => (w && w[k]) || v;
    return { card: { ...card }, wid: w ? w.id : null, mkt: card.mkt ?? null, mBusy: false,
      cross: { on: !!(w && w.cross), px: d("cross", {}).px || "" }, move: { on: !!(w && w.move), up: w && w.move ? w.move.up : true, down: w && w.move ? w.move.down : true, pct: d("move", {}).pct || 10 },
      under: { on: !!(w ? w.under : true), pct: d("under", {}).pct || 80 }, sold: { on: !!(w ? w.sold : true) }, supply: { on: !!(w && w.supply), pct: d("supply", {}).pct || 30 }, grade: { on: !!(w && w.grade), x: d("grade", {}).x || 3 } };
  }
  async function naPrice() {
    const c = NA.card; if (!c.tcg) return; NA.mBusy = true; paint();
    try { const r = await fetch("/api/tcgprice?" + new URLSearchParams({ id: c.tcg, cond: c.cond, print: c.print || "", jp: c.jp ? "1" : "", live: "1" })), j = await r.json(); NA.mkt = j.market > 0 ? j.market : null; }
    catch { NA.mkt = null; }
    NA.mBusy = false; if (view === "new") paint();
  }
  function newHTML() {
    const c = NA.card, m = NA.mkt; if (c.cond === "Sealed") NA.grade.on = false; const n = ["cross", "move", "under", "sold", "supply", "grade"].filter((k) => NA[k].on).length;
    const box = (k, inner) => `<div class="al-op${NA[k].on ? " on" : ""}"><input type="checkbox" id="na-${k}" data-on="${k}" ${NA[k].on ? "checked" : ""}><div>${inner}</div></div>`;
    const num = (k, f, v, w, pre, post, step) => `<span class="al-in">${pre || ""}<input type="number" inputmode="decimal" min="0" step="${step || "any"}" data-num="${k}.${f}" value="${e(v)}" aria-label="${e(k + " " + f)}" style="width:${w}px">${post || ""}</span>`;
    const tg = (f, l) => `<button type="button" class="al-tg" data-tg="${f}" aria-pressed="${!!NA.move[f]}">${NA.move[f] ? '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>' : ""}${l}</button>`;
    const at = m > 0 && NA.under.pct > 0 ? money(Math.round(m * NA.under.pct) / 100) : "";
    return `<div class="al-hd"><h2>${NA.wid ? "Edit alerts" : "New alert"}</h2><button type="button" class="pill" style="min-height:40px;font-weight:700" data-go="${NA.from || "close"}">Cancel</button></div>
      <div class="al-card">${c.img ? `<img src="${e(c.img)}" alt="" loading="lazy" onerror="this.remove()">` : `<span class="al-ph" aria-hidden="true"></span>`}<div style="min-width:0"><div class="al-cn">${e(c.name)}</div><div class="al-cs">${e([c.set, c.num, c.print].filter(Boolean).join(" · "))}</div>
        <div class="al-cr">${c.cond === "Sealed" ? `<b>Sealed</b>` : `<label class="vh" for="na-cond">Condition</label><select id="na-cond" data-cond="1">${CONDS.map(([v, a]) => `<option value="${v}"${v === c.cond ? " selected" : ""}>${a}</option>`).join("")}</select>`}<span>TCGplayer <b>${NA.mBusy ? "…" : m > 0 ? money(m) : "no price"}</b></span></div></div></div>
      ${c.graded ? `<p class="al-note">Alerts follow TCGplayer's raw card prices, so this graded card is watched at the condition picked here.</p>` : ""}
      ${c.tcg ? "" : `<p class="al-note">This card isn't matched to a TCGplayer product, so price alerts can't follow it. Open it on the TCGplayer tab and set the alert there.</p>`}
      <div class="al-lbl">Tell me when</div>
      ${box("cross", `<div class="al-row"><label for="na-cross"><b>Price crosses</b></label>${num("cross", "px", NA.cross.px, 70, "$")}</div>`)}
      ${box("move", `<div class="al-row"><label for="na-move"><b>Price moves</b></label>${tg("up", "Up")}${tg("down", "Down")}${num("move", "pct", NA.move.pct, 30, "", "%")}</div>`)}
      ${box("under", `<div class="al-row"><label for="na-under"><b>Listed under market</b></label>${num("under", "pct", NA.under.pct, 30, "", "%")}${at ? `<span class="al-eq">= <b>${at}</b></span>` : ""}</div><div class="al-d">A new eBay listing at or below this % of TCGplayer market. eBay is checked once a day.</div>`)}
      ${box("sold", `<label for="na-sold"><b>A new sale comes in</b></label><div class="al-d">Every new TCGplayer sale at this condition. Best for rare cards with few sales.</div>`)}
      ${box("supply", `<div class="al-row"><label for="na-supply"><b>Supply dries up</b></label>${num("supply", "pct", NA.supply.pct, 30, "", "%")}</div><div class="al-d">TCGplayer listings at this condition drop by this much or more in a week</div>`)}
      ${c.cond === "Sealed" ? "" : box("grade", `<div class="al-row"><label for="na-grade"><b>Worth grading</b></label>${num("grade", "x", NA.grade.x, 30, "", "×")}</div><div class="al-d">PSA 10 copies sell for this many times raw NM or more</div>`)}
      <button type="button" class="al-save" data-save="1" ${!n || !c.tcg ? "disabled" : ""}>${NA.wid ? (n ? "Save changes" : "Pick at least one") : n ? `Save ${n} alert${n === 1 ? "" : "s"}` : "Pick at least one"}</button>
      ${NA.wid ? `<button type="button" class="al-del" data-unwatch="${NA.wid}">Stop watching this card</button>` : `<p class="al-foot" style="text-align:center">Set alerts from any card: the TCGplayer tab or a portfolio card.</p>`}`;
  }
  const tagsOf = (w) => [w.cross && `Crosses ${money(w.cross.px)}`, w.move && `Moves ${w.move.up && w.move.down ? "±" : w.move.up ? "up " : "down "}${w.move.pct}%`, w.under && `Listed ≤${w.under.pct}%`, w.sold && "New sales", w.supply && `Supply drops ${w.supply.pct}%`, w.grade && `Worth grading ${w.grade.x}×`].filter(Boolean);
  function watchingHTML() {
    const W = D ? D.watches : [], S = D ? D.searches : [], ev = D ? `TCGplayer ${D.every === 60 ? "every hour" : `every ${D.every} minutes`}, eBay once a day` : "";
    const hitL = { cross: "Hit target", move: "Moved", sold: "New sale", supply: "Supply dropped", grade: "Worth grading" };
    return `<div class="al-hd">${backBtn("inbox", "Back to alerts")}<h2 style="flex:1">Watching</h2>${closeBtn}</div>
      ${D ? `<div class="al-info">${W.length} card${W.length === 1 ? "" : "s"} and ${S.length} saved search${S.length === 1 ? "" : "es"} · checked: ${ev} · <b>${D.ebayToday} of ${D.ebayDay.toLocaleString()}</b> eBay checks used today</div>` : ""}
      <div class="al-day">Cards</div>
      ${W.map((w) => `<div class="al-w">${w.img ? `<img src="${e(w.img)}" alt="" loading="lazy" onerror="this.remove()">` : `<span class="al-ph sm" aria-hidden="true"></span>`}<div style="min-width:0"><div class="al-cn">${e(w.name)}</div><div class="al-cs">${e(AB[w.cond] || w.cond)}${w.print ? " · " + e(w.print) : ""}${w.now ? " · " + money(w.now) : ""}</div>
        <div class="al-tags">${w.hit ? `<i class="hit">${e(hitL[w.hit] || "Alerted")}</i>` : ""}${tagsOf(w).map((t) => `<i>${e(t)}</i>`).join("")}</div></div><button type="button" class="pill" data-edit="${w.id}">Edit</button></div>`).join("") || `<p class="al-empty" style="padding:12px 0">No cards yet. Tap Set alert on a card in the TCGplayer tab or your portfolio.</p>`}
      <div class="al-day">Saved searches</div>
      ${S.map((s) => `<div class="al-w ns"><div style="min-width:0"><div class="al-cn">“${e(s.q)}”</div><div class="al-cs">New eBay listings · ${s.max ? "under " + money(s.max) : "any price"}</div></div><button type="button" class="pill" data-unsearch="${s.id}">Remove</button></div>`).join("")}
      <form class="al-sf" data-sform="1"><label class="vh" for="al-sq">Search eBay for</label><input id="al-sq" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="Search eBay for…" maxlength="120" autocomplete="off" enterkeyhint="done"><span class="al-in">$<input id="al-smax" type="number" inputmode="decimal" min="0" step="any" placeholder="Max" aria-label="Highest price (optional)" style="width:64px"></span><button type="submit" class="pill on">Add</button></form>
      <div class="al-day">Portfolio-wide</div>
      <div class="al-w ns"><div><div class="al-cn">${D && D.set.digest !== "off" ? `${D.set.digest === "daily" ? "Daily" : "Weekly (Mondays)"} digest at ${hr(D.set.dHour)}` : "Value digest is off"}</div><div class="al-cs">Total value change and biggest movers</div></div></div>
      <div class="al-w ns"><div><div class="al-cn">Reprice reminder ${D && D.set.stale ? "on" : "off"}</div><div class="al-cs">Graded cards and your own prices not updated in 30 days, Mondays</div></div></div>
      <p class="al-foot">Change these in <button type="button" class="al-lnk" data-go="settings">Alert settings</button>.</p>`;
  }
  function settingsHTML() {
    const S = D.set, sw = (k, label, sub) => `<label class="al-sw"><span><b>${label}</b>${sub ? `<span>${sub}</span>` : ""}</span><input type="checkbox" data-set="${k}" ${S[k] ? "checked" : ""}></label>`;
    const hours = (k) => `<select data-seth="${k}" aria-label="${k}">${Array.from({ length: 24 }, (_, h) => `<option value="${h}"${S[k] === h ? " selected" : ""}>${hr(h)}</option>`).join("")}</select>`;
    const pushRow = !pushOK() ? `<div class="al-sw"><span><b>Notifications on this phone</b><span>This browser can't get notifications.</span></span></div>`
      : iOS && !standalone ? `<div class="al-sw"><span><b>Notifications on this phone</b><span>On iPhone, add Price Plot to your Home Screen (Share, then Add to Home Screen) and open it from there.</span></span></div>`
      : `<label class="al-sw"><span><b>Notifications on this phone</b><span>${D.push ? `On. <button type="button" class="al-lnk" data-test="1">Send a test</button>` : "Off"}</span></span><input type="checkbox" data-push="1" ${D.push && Notification.permission === "granted" ? "checked" : ""}></label>`;
    return `<div class="al-hd">${backBtn("inbox", "Back to alerts")}<h2 style="flex:1">Alert settings</h2>${closeBtn}</div>
      <h3 class="al-day">How you get them</h3>${pushRow}
      ${D.emailOn ? `<div class="al-sw"><span><b>Email</b><span><input id="al-email" type="email" value="${e(D.email)}" placeholder="you@email.com" autocomplete="email"></span></span><select data-emode="1" aria-label="Which alerts to email">${[["off", "Off"], ["digest", "Digest only"], ["all", "Every alert"]].map(([v, l]) => `<option value="${v}"${D.emailMode === v ? " selected" : ""}>${l}</option>`).join("")}</select></div>` : ""}
      <div class="al-sw"><span><span>Every alert is also kept in the Alerts inbox for 30 days.</span></span></div>
      <h3 class="al-day">Buying</h3>${sw("under", "Underpriced listings", "New eBay listings under the % you set per card, checked once a day")}${sw("search", "Saved searches", "New eBay listings that match, checked once a day")}${sw("sold", "New sold comps", "A new sale on a card you watch")}
      <h3 class="al-day">Market</h3>${sw("move", "Price targets and % moves", "Up, down or both, from the price when you set it")}${sw("supply", "Supply drying up", "TCGplayer listings drop by the % you set, in a week")}${sw("grade", "Grading spread", "PSA 10 at the multiple you set over raw NM")}
      <h3 class="al-day">Your portfolio</h3>
      <div class="al-sw col"><b>Value digest</b><div class="seg al-seg" role="group" aria-label="Digest">${[["daily", "Daily"], ["weekly", "Weekly"], ["off", "Off"]].map(([v, l]) => `<button type="button" data-dig="${v}" aria-pressed="${S.digest === v}">${l}</button>`).join("")}</div>
        ${S.digest !== "off" ? `<span class="al-subl">Sent at ${hours("dHour")}${S.digest === "weekly" ? " on Mondays" : ""}. Only when your total moved 1% or more.</span>` : ""}</div>
      ${sw("stale", "Reprice reminder", "Graded cards and your own prices not updated in 30 days, Mondays")}
      <h3 class="al-day">Quiet hours and limits</h3>
      ${sw("quiet", "Quiet hours", "Alerts wait in the inbox")}
      ${S.quiet ? `<div class="al-sw"><span><span>From ${hours("qFrom")} to ${hours("qTo")}</span></span></div>${sw("qDeals", "Let deals through quiet hours", "Underpriced listings and saved searches can sell fast")}` : ""}
      <div class="al-sw"><span><b>Most per card</b><span>Same card, same kind of alert</span></span><select data-per="1" aria-label="Most alerts per card">${[[1, "1 a day"], [3, "3 a day"], [0, "No limit"]].map(([v, l]) => `<option value="${v}"${S.perCard === v ? " selected" : ""}>${l}</option>`).join("")}</select></div>
      <p class="al-foot">Shared trade message alerts are set on each shared trade.</p>`;
  }

  /* ---------- the overlay ---------- */
  function paint() {
    const ov = $id("alov"); if (!ov) return;
    const pane = ov.querySelector(".al-pane"), top = pane.scrollTop;
    pane.innerHTML = view === "inbox" ? inboxHTML() : view === "watching" ? watchingHTML() : view === "settings" ? (D ? settingsHTML() : `<p class="al-empty">Loading…</p>`) : view === "new" ? newHTML() : "";
    pane.scrollTop = top;
  }
  async function open(v, arg) {
    let ov = $id("alov");
    if (!ov) {
      ov = document.createElement("div"); ov.id = "alov"; ov.className = "al-ov"; ov.setAttribute("role", "dialog"); ov.setAttribute("aria-modal", "true"); ov.setAttribute("aria-label", "Alerts");
      ov.innerHTML = `<div class="al-pane"></div>`; document.body.appendChild(ov); wire(ov);
      document.documentElement.classList.add("al-lock");
    }
    const prev = view; view = v;
    if (v === "new") { NA = naFrom(arg.card, arg.w); NA.from = arg.from || (prev && prev !== "new" ? prev : "close"); if (NA.mkt == null) naPrice(); }
    ov.querySelector(".al-pane").scrollTop = 0; paint();
    if (v === "inbox" && ME) { try { const j = await api("GET", "/inbox"); INB = j.inbox; if (!D) D = await api("GET", ""); paint(); if (j.unread) setTimeout(() => api("POST", "/read", {}).then((r) => { count(r.unread); if (D) D.unread = r.unread; }).catch(() => {}), 1500); } catch (er) { toastA(er.message); } }
    if ((v === "settings" || v === "watching") && !D) { try { await ensure(); paint(); } catch (er) { toastA(er.message); } }
  }
  function close() { const ov = $id("alov"); if (ov) ov.remove(); view = null; document.documentElement.classList.remove("al-lock"); INB.forEach((m) => (m.read = true)); refreshCount(); }
  function wire(ov) {
    ov.addEventListener("click", async (ev) => {
      const t = ev.target, g = t.closest("[data-go]");
      if (g) { const to = g.dataset.go; return to === "close" ? close() : open(to); }
      if (t.closest("[data-f]")) { filt = t.closest("[data-f]").dataset.f; return paint(); }
      if (t.closest("[data-url]")) { const u = t.closest("[data-url]").dataset.url; if (typeof openLink === "function") openLink(u); else window.open(u, "_blank", "noopener"); return; }
      if (t.closest("[data-card]")) { const q = $id("q"), f = $id("f"); close(); if (q && f) { q.value = t.closest("[data-card]").dataset.card; const tb = document.querySelector('#tb [data-t="tcg"]'); if (tb) tb.click(); f.requestSubmit ? f.requestSubmit() : f.submit(); } return; }
      if (t.closest("[data-clear]")) { if (!confirm("Clear every alert in the inbox?")) return; try { await api("POST", "/clear"); INB = []; paint(); } catch (er) { toastA(er.message); } return; }
      if (t.closest("[data-edit]")) { const w = D.watches.find((y) => y.id === t.closest("[data-edit]").dataset.edit); if (w) open("new", { card: { name: w.name, set: w.set, num: w.num, tcg: w.tcg, cond: w.cond, print: w.print, jp: w.jp, img: w.img, mkt: w.now }, w, from: "watching" }); return; }
      if (t.closest("[data-unwatch]")) { if (!confirm("Stop watching this card? Its alerts are removed.")) return; try { await put({ unwatch: t.closest("[data-unwatch]").dataset.unwatch }); toastA("Stopped watching"); open(NA && NA.from && NA.from !== "close" ? NA.from : "watching"); } catch (er) { toastA(er.message); } return; }
      if (t.closest("[data-unsearch]")) { try { await put({ unsearch: t.closest("[data-unsearch]").dataset.unsearch }); paint(); } catch (er) { toastA(er.message); } return; }
      if (t.closest("[data-tg]")) { const f = t.closest("[data-tg]").dataset.tg; NA.move[f] = !NA.move[f]; if (NA.move.up || NA.move.down) NA.move.on = true; return paint(); }
      if (t.closest("[data-save]")) return naSave();
      if (t.closest("[data-dig]")) return set({ digest: t.closest("[data-dig]").dataset.dig });
      if (t.closest("[data-test]")) { ev.preventDefault(); try { const j = await api("POST", "/test", { sub: await pushNow() }), bad = (j.results || []).find((y) => !y.ok); toastA(bad ? `The test didn't go through (${bad.status || "no answer"}${bad.why ? ": " + bad.why : ""}).` : "Test sent. It should show up in a few seconds."); } catch (er) { toastA(er.message); } return; }
      if (t === ov) close();
    });
    ov.addEventListener("change", async (ev) => {
      const t = ev.target;
      if (t.dataset.on) { NA[t.dataset.on].on = t.checked; if (t.dataset.on === "move" && t.checked && !NA.move.up && !NA.move.down) { NA.move.up = NA.move.down = true; } return paint(); }
      if (t.dataset.cond) { NA.card.cond = t.value; NA.mkt = null; return naPrice(); }
      if (t.dataset.set) return set({ [t.dataset.set]: t.checked });
      if (t.dataset.seth) return set({ [t.dataset.seth]: +t.value });
      if (t.dataset.per) return set({ perCard: +t.value });
      if (t.dataset.emode) { try { await put({ emailMode: t.value, email: ($id("al-email") || {}).value || "" }); paint(); } catch (er) { toastA(er.message); paint(); } return; }
      if (t.id === "al-email") { try { await put({ email: t.value.trim() }); } catch (er) { toastA(er.message); } return; }
      if (t.dataset.push) { if (t.checked) { try { await pushOn(); toastA("Alerts will come to this phone"); } catch (er) { toastA(er.message); } } else { try { await put({ sub: null }); } catch (er) { toastA(er.message); } } return paint(); }
    });
    ov.addEventListener("input", (ev) => {
      const t = ev.target; if (!t.dataset.num || !NA) return;
      const [k, f] = t.dataset.num.split("."); NA[k][f] = t.value === "" ? "" : +t.value; if (!NA[k].on && t.value !== "") { NA[k].on = true; const cb = $id("na-" + k); if (cb) { cb.checked = true; cb.closest(".al-op").classList.add("on"); } }
      if (k === "under") { const eq = t.closest(".al-row").querySelector(".al-eq b"), m = NA.mkt; if (eq && m > 0) eq.textContent = money(Math.round(m * (+t.value || 0)) / 100); }
      const sv = ov.querySelector("[data-save]"), n = ["cross", "move", "under", "sold", "supply", "grade"].filter((x) => NA[x].on).length; if (sv && !NA.wid) sv.textContent = n ? `Save ${n} alert${n === 1 ? "" : "s"}` : "Pick at least one";
    });
    ov.addEventListener("submit", async (ev) => {
      if (!ev.target.dataset.sform) return; ev.preventDefault();
      const q = ($id("al-sq").value || "").trim(), max = +($id("al-smax").value || 0); if (!q) return;
      try { await put({ search: { q, max } }); toastA("Saved. New listings for it will show up here."); paint(); } catch (er) { toastA(er.message); }
    });
  }
  async function set(s) { if (busy) return; busy = true; try { await put({ set: s }); } catch (er) { toastA(er.message); } busy = false; paint(); }
  async function naSave() {
    const N = NA, c = N.card;
    if (N.cross.on && !(+N.cross.px > 0)) return toastA("Type the price to watch for");
    if (N.move.on && (!(+N.move.pct > 0) || (!N.move.up && !N.move.down))) return toastA("Pick up, down or both, and a %");
    if (N.under.on && !(+N.under.pct > 0)) return toastA("Type the % of market for listings");
    const w = { id: N.wid || undefined, name: c.name, set: c.set, num: c.num, tcg: c.tcg, cond: c.cond, print: c.print, jp: !!c.jp, img: c.img,
      cross: { on: N.cross.on, px: +N.cross.px }, move: { on: N.move.on, up: N.move.up, down: N.move.down, pct: +N.move.pct, base: N.mkt || undefined },
      under: { on: N.under.on, pct: +N.under.pct }, sold: { on: N.sold.on }, supply: { on: N.supply.on, pct: +N.supply.pct }, grade: { on: N.grade.on && c.cond !== "Sealed", x: +N.grade.x } };
    const b = $id("alov") && $id("alov").querySelector("[data-save]"); if (b) { b.disabled = true; b.textContent = "Saving…"; }
    try {
      await put({ watch: w });
      toastA(N.wid ? "Alerts updated" : "Alert set. You'll be told when it happens.");
      if (!N.wid && pushOK() && Notification.permission === "default" && !(iOS && !standalone) && confirm("Get these alerts as notifications on this phone?")) { try { await pushOn(); } catch (er) { toastA(er.message); } }
      N.from && N.from !== "close" ? open(N.from) : open("watching");
    } catch (er) { toastA(er.message); if (b) { b.disabled = false; paint(); } }
  }

  /* ---------- "Set alert" buttons on cards ---------- */
  // from a portfolio card (portfolio.js keeps the cards in P)
  // a card not matched to TCGplayer yet (often graded or imported ones) is looked up first, like the trade analyzer does
  async function fromPortfolio(id) {
    if (!window.ppPf) return null; const x = window.ppPf.items().find((y) => y.id === id); if (!x) return null;
    const graded = !!x.grade && !/^ungraded$/i.test(x.grade), sealed = window.ppPf.isSealed(x);
    let tcg = x.tcgId ? String(x.tcgId) : "", img = x.img || "";
    if (!tcg) { try { const r = await fetch("/api/cardimg?" + new URLSearchParams({ name: x.name, set: x.set || "", num: x.num || "", cat: x.cat || "Pokemon" })), j = await r.json(); if (j && j.tcgId) { tcg = String(j.tcgId); img = img || j.img || ""; } } catch {} }
    return { name: x.name, set: x.set || "", num: x.num || "", tcg, cond: sealed ? "Sealed" : graded ? "Near Mint" : CONDS.some(([v]) => v === x.cond) ? x.cond : "Near Mint", sealed, print: x.var || "", jp: /japan/i.test(x.set || ""), img, graded };
  }
  window.ppAlertNew = async (card) => {
    if (ME && !D) { try { D = await api("GET", ""); } catch {} }
    const w = D && D.watches.find((y) => y.tcg && y.tcg === card.tcg && y.cond === card.cond && (y.print || "") === (card.print || ""));
    open("new", { card, w, from: "close" });
  };
  document.addEventListener("click", async (ev) => {
    const a = ev.target.closest && ev.target.closest("[data-alx],[data-altcg]"); if (!a) return;
    ev.preventDefault(); ev.stopPropagation();
    if (a.dataset.alx) { const was = a.textContent; a.disabled = true; a.textContent = "Opening…"; const card = await fromPortfolio(a.dataset.alx); a.disabled = false; a.textContent = was; if (card) window.ppAlertNew(card); return; }
    if (window._alCard) window.ppAlertNew({ ...window._alCard });
  }, true);

  /* ---------- the portfolio, for the digest and the reprice reminder ---------- */
  let pfSent = "";
  function pfSync() {
    const F = window.ppPf; if (!ME || !D || !F || (D.set.digest === "off" && !D.set.stale)) return;
    const items = F.items().filter((x) => x.qty > 0);
    const cards = items.map((x) => { const g = F.isGraded(x), own = x.ovr > 0, v = +F.unit(x) || 0;
      return { k: x.id, name: x.name, tcg: x.tcgId ? String(x.tcgId) : "", cond: g ? "" : x.cond || "Near Mint", print: x.var || "", jp: /japan/i.test(x.set || ""), qty: x.qty, v, live: !g && !own && !!x.tcgId && !(x.cp > 0), mine: g || own, at: x.pT || Date.parse(x.added || "") || 0 }; });
    const sig = JSON.stringify(cards.map((c) => [c.k, c.qty, Math.round(c.v), c.at]));
    if (sig === pfSent && Date.now() - (D.pfAt || 0) < 12 * 3600e3) return;
    api("PUT", "", { pf: { cards } }).then((j) => { D = j; pfSent = sig; }).catch(() => {});
  }

  /* ---------- start ---------- */
  const css = document.createElement("style");
  css.textContent = `.al-bell{position:relative;flex:none;display:inline-flex;align-items:center;justify-content:center;width:40px;height:40px;border-radius:999px;border:1px solid var(--line);background:var(--bg);color:var(--fg);cursor:pointer}
.al-n{position:absolute;top:-4px;right:-4px;min-width:18px;height:18px;padding:0 5px;box-sizing:border-box;border-radius:999px;background:#F59E0B;color:#14213D;font:800 11px/18px "Helvetica Neue",Arial,sans-serif;text-align:center}
.al-lock,.al-lock body{overflow:hidden}
.al-ov{position:fixed;inset:0;z-index:60;background:rgba(0,0,0,.45);display:flex;justify-content:center;align-items:stretch}
.al-pane{width:100%;max-width:560px;background:var(--bg);color:var(--fg);overflow-y:auto;-webkit-overflow-scrolling:touch;padding:calc(env(safe-area-inset-top,0px) + 4px) 16px calc(env(safe-area-inset-bottom,0px) + 24px);box-sizing:border-box}
.al-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 0 10px;border-bottom:1px solid var(--line);position:sticky;top:-4px;background:var(--bg);z-index:1}
.al-hd h2{margin:0;font:700 24px/1.1 "Space Grotesk","Helvetica Neue",Arial,sans-serif;letter-spacing:-.5px}
.al-hl,.al-hr{display:flex;align-items:center;gap:6px}.al-hr .pill{min-height:40px;font-weight:700;white-space:nowrap;padding:6px 12px}
.al-cnt{background:#F59E0B;color:#14213D;font-weight:800;font-size:12px;border-radius:999px;padding:2px 8px;white-space:nowrap}
.al-back{display:inline-flex;align-items:center;justify-content:center;width:40px;height:40px;flex:none;border-radius:999px;border:1px solid var(--line);background:var(--bg);color:var(--fg);cursor:pointer}
.al-seg{margin:12px 0 4px;font-size:13px}.al-seg button{flex:1;min-height:36px}
.al-day{margin:14px 0 2px;font-size:12px;font-weight:700;color:var(--mut);text-transform:uppercase;letter-spacing:.4px}
.al-it{display:grid;grid-template-columns:36px minmax(0,1fr) 10px;gap:10px;padding:12px 10px;margin:0 -10px;border-bottom:1px solid var(--line)}
.al-it.new{background:rgba(245,158,11,.1)}
.al-ic{width:36px;height:36px;border-radius:10px;display:flex;align-items:center;justify-content:center}
.al-k{display:flex;justify-content:space-between;gap:8px;font-size:13px}.al-k span{font-size:12px;color:var(--mut);white-space:nowrap}
:root[data-theme="dark"] .al-k b{filter:brightness(1.8)}
.al-t{font-weight:700;margin-top:1px}.al-x{font-size:13px;overflow-wrap:anywhere}
.al-acts{display:flex;gap:8px;margin-top:8px}.al-acts button{border-radius:999px;min-height:36px;padding:0 14px;font:inherit;font-size:13px;font-weight:700;cursor:pointer}
.al-p{border:0;background:#F59E0B;color:#14213D}.al-s{border:1px solid var(--line);background:var(--bg);color:var(--fg)}
.al-dot{width:8px;height:8px;border-radius:50%;background:#F59E0B;margin-top:6px}
.al-empty{color:var(--mut);padding:28px 4px;text-align:center}
.al-foot{font-size:12px;color:var(--mut);margin:14px 0 0}
.al-lnk{border:0;background:none;padding:0;font:inherit;color:var(--link);font-weight:700;cursor:pointer}
.al-card{display:grid;grid-template-columns:52px minmax(0,1fr);gap:12px;align-items:center;padding:10px;background:var(--soft);border-radius:14px;margin-top:12px}
.al-card img,.al-ph{width:52px;height:72px;border-radius:6px;object-fit:cover;background:var(--line)}
.al-cn{font-weight:700}.al-cs{font-size:12.5px;color:var(--mut)}
.al-cr{display:flex;gap:8px;align-items:center;margin-top:4px;font-size:13px}.al-cr select{font-size:13px;font-weight:700;padding:4px 8px;border-radius:8px}
.al-note{font-size:12.5px;color:var(--mut);margin:8px 2px 0}
.al-lbl{margin:16px 0 8px;font-size:12px;font-weight:700;color:var(--mut);text-transform:uppercase;letter-spacing:.4px}
.al-op{display:grid;grid-template-columns:24px minmax(0,1fr);gap:10px;padding:12px;border:1px solid var(--line);border-radius:14px;margin-bottom:10px}
.al-op.on{border:2px solid #F59E0B;background:rgba(245,158,11,.08);padding:11px}
.al-op>input{width:20px;height:20px;margin:2px 0 0;accent-color:#F59E0B}
.al-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.al-row>label{margin-right:2px}
.al-d{font-size:12.5px;color:var(--mut);margin-top:4px}
.al-in{display:inline-flex;align-items:center;border:1px solid var(--bd);border-radius:10px;padding:0 6px;background:var(--bg);font-weight:700}
.al-in input{border:0;background:transparent;color:var(--fg);font:inherit;font-size:16px;font-weight:700;padding:6px 2px;outline:none;-moz-appearance:textfield}
.al-in input::-webkit-outer-spin-button,.al-in input::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}
.al-eq{font-size:13px;color:var(--mut)}.al-eq b{color:var(--fg)}
.al-tg{display:inline-flex;align-items:center;gap:3px;padding:6px 8px;border-radius:10px;border:1px solid var(--line);background:var(--bg);color:var(--mut);font:inherit;font-size:13px;font-weight:700;cursor:pointer;min-height:34px}
.al-tg[aria-pressed="true"]{background:#24365C;border-color:#24365C;color:#F7F7F5}
.al-save{display:block;width:100%;min-height:48px;margin-top:6px;border:0;border-radius:999px;background:#F59E0B;color:#14213D;font:inherit;font-weight:800;font-size:15px;cursor:pointer}.al-save:disabled{opacity:.5;cursor:default}
.al-del{display:block;width:100%;min-height:44px;margin-top:10px;border:1px solid var(--dn);border-radius:999px;background:var(--bg);color:var(--dn);font:inherit;font-weight:700;cursor:pointer}
.al-info{margin:10px -16px 0;padding:10px 16px;font-size:12.5px;color:var(--mut);background:var(--soft)}.al-info b{color:var(--fg)}
.al-w{display:grid;grid-template-columns:40px minmax(0,1fr) auto;gap:10px;align-items:center;padding:10px 0;border-bottom:1px solid var(--line)}.al-w.ns{grid-template-columns:minmax(0,1fr) auto}
.al-w img,.al-ph.sm{width:40px;height:56px;border-radius:5px;object-fit:cover;background:var(--line)}
.al-tags{display:flex;gap:4px;flex-wrap:wrap;margin-top:4px}.al-tags i{font-style:normal;font-size:11px;font-weight:700;padding:2px 6px;border-radius:5px;background:var(--soft)}.al-tags i.hit{background:#FCE4E2;color:#B42318}
.al-sf{display:flex;gap:6px;align-items:center;padding:10px 0;border-bottom:1px solid var(--line)}.al-sf>input{flex:1;min-width:0;font:inherit;font-size:16px;border:1px solid var(--bd);border-radius:10px;padding:7px 10px;background:var(--bg);color:var(--fg)}
.al-sw{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 0;border-top:1px solid var(--line)}.al-sw>span{display:flex;flex-direction:column}.al-sw>span>span{font-size:12.5px;color:var(--mut)}
.al-sw.col{flex-direction:column;align-items:stretch}.al-sw input[type=checkbox]{width:22px;height:22px;flex:none;accent-color:#F59E0B}
.al-sw input[type=email]{font:inherit;font-size:16px;border:1px solid var(--bd);border-radius:8px;padding:5px 8px;margin-top:4px;background:var(--bg);color:var(--fg);max-width:220px}
.al-sw select{font-size:13px;padding:5px 10px;border-radius:10px}
.al-subl{font-size:12.5px;color:var(--mut)}.al-subl select{font-size:13px;padding:2px 6px}
h3.al-day{margin-top:18px}`;
  document.head.appendChild(css);
  bell();
  if (ME) { refreshCount().then(pfSync); setInterval(refreshCount, 60e3); setTimeout(pfSync, 8000); }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { refreshCount(); if (view === "inbox") open("inbox"); } });
  // a tapped notification: the inbox
  const u = new URL(location.href);
  if (u.searchParams.get("alerts")) { u.searchParams.delete("alerts"); history.replaceState(null, "", u.pathname + (u.search || "") + u.hash); setTimeout(() => open("inbox"), 300); }
  if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", (ev) => { if (ev.data && ev.data.type === "pp-open" && /[?&]alerts=1/.test(ev.data.url || "")) open("inbox"); });
})();
