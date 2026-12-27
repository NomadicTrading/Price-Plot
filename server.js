import "dotenv/config";
import fs from "node:fs";
import crypto from "node:crypto";
import express from "express";

const { EBAY_CLIENT_ID: ID, EBAY_CLIENT_SECRET: SECRET, PORT = 3000, ENABLE_SOLD } = process.env;
// Keys are only needed to fetch listings; the app still starts without them so the
// eBay account-deletion endpoint can answer. Names only are logged, never values.
console.log("Settings found:", ["EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET", "EBAY_VERIFICATION_TOKEN", "EBAY_ENDPOINT_URL"].filter((k) => process.env[k]).join(", ") || "none");
if (!ID || !SECRET) console.warn("EBAY_CLIENT_ID / EBAY_CLIENT_SECRET not set: listings will not load until they are added.");

const API = "https://api.ebay.com";
const MARKET = "EBAY_US";
const CATEGORY = process.env.CATEGORY || ""; // optional eBay category ID; blank searches everything, like eBay's search box
const MAX_RESULTS = Number(process.env.MAX_RESULTS) || 400; // cap on active listings per search; each 200 uses one of eBay's 5,000 daily calls
const LISTINGS_CACHE_MIN = Number(process.env.LISTINGS_CACHE_MINUTES) || 30; // how long a search's results are shared before asking eBay again
const catParam = CATEGORY ? { category_ids: CATEGORY } : {};
const SCOPE_BROWSE = "https://api.ebay.com/oauth/api_scope";
const SCOPE_INSIGHTS = "https://api.ebay.com/oauth/api_scope/buy.marketplace.insights";

const tokens = {};
async function token(scope) {
  if (!ID || !SECRET) throw new Error("eBay keys are not set yet");
  const t = tokens[scope];
  if (t && t.exp > Date.now() + 60000) return t.value;
  const r = await fetch(`${API}/identity/v1/oauth2/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: "Basic " + Buffer.from(`${ID}:${SECRET}`).toString("base64"),
    },
    body: new URLSearchParams({ grant_type: "client_credentials", scope }),
  });
  if (!r.ok) throw new Error(`eBay auth failed (${r.status}): ${await r.text()}`);
  const j = await r.json();
  tokens[scope] = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return j.access_token;
}

async function ebay(path, params, scope) {
  const r = await fetch(`${API}${path}?${new URLSearchParams(params)}`, {
    headers: { Authorization: `Bearer ${await token(scope)}`, "X-EBAY-C-MARKETPLACE-ID": MARKET },
  });
  if (!r.ok) throw new Error(`eBay ${r.status}: ${await r.text()}`);
  return r.json();
}

// Active listings: Browse API, 200 per page, up to MAX_RESULTS
async function active(q) {
  const out = [];
  for (let offset = 0; offset < MAX_RESULTS; offset += 200) {
    const j = await ebay(
      "/buy/browse/v1/item_summary/search",
      { q, ...catParam, limit: 200, offset },
      SCOPE_BROWSE
    );
    for (const i of j.itemSummaries || []) {
      if (i.price?.currency !== "USD") continue;
      out.push({
        type: "For sale",
        price: Number(i.price.value),
        date: new Date().toISOString(),
        title: i.title,
        url: i.itemWebUrl,
        bc: i.condition || "",
        fmt: (i.buyingOptions || []).includes("AUCTION") ? "auction" : "bin",
        offer: (i.buyingOptions || []).includes("BEST_OFFER"),
        ship: i.shippingOptions?.[0]?.shippingCost?.value != null ? Number(i.shippingOptions[0].shippingCost.value) : null,
        seller: i.seller?.username || "",
      });
    }
    if (!j.next) break;
  }
  return out;
}

// Grade detection from the listing title: PSA, BGS (Beckett), CGC, TAG
const GR = { PSA: "PSA", BGS: "(?:BGS|BECKETT)", CGC: "CGC", TAG: "TAG" };
function parseGrade(t) {
  for (const [g, p] of Object.entries(GR)) {
    const m = new RegExp(`\\b${p}\\s*#?\\s*(?:GEM\\s*MINT\\s*|MINT\\s*|NM-?MT\\s*|PRISTINE\\s*)?(\\d{1,2}(?:\\.\\d)?)\\b`, "i").exec(t);
    if (m) {
      const grade = Number(m[1]);
      // which kind of 10: BGS Black Label, or a Pristine 10 (CGC, TAG, BGS); null otherwise
      const sub = grade === 10 ? (/\bblack\s*label\b/i.test(t) ? "black" : /\bpristine\b/i.test(t) ? "pristine" : null) : null;
      return { grader: g, grade, sub };
    }
    // TAG needs a number, since "TAG TEAM" is a Pokémon card type
    if (g !== "TAG" && new RegExp(`\\b${p}\\b`, "i").test(t)) return { grader: g, grade: null };
  }
  return { grader: null, grade: null };
}

// Sold listings: Marketplace Insights API (restricted; needs eBay approval).
// It only reaches back 90 days, so every sale seen is saved to data/sold.json
// and kept for 1000 days. History past 90 days builds up as the app keeps running.
// Field names follow eBay's docs; untested until you have access.
const DB = "data/sold.json";
const YEAR = 1000 * 864e5; // how long saved sales are kept
// Saved data (sold history, the monthly request counter, recent lookups) lives in an Upstash Redis
// database when UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are set, so it survives restarts and
// redeploys. Without them it falls back to files in data/, which free Render wipes on every restart.
// Temporary entries are given an expiry, so the database never needs eviction.
const KV_URL = (process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/+$/, "");
const KV_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const kv = {
  on: !!(KV_URL && KV_TOKEN),
  async cmd(args) {
    const r = await fetch(KV_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${KV_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(8000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(j.error || `database returned ${r.status}`);
    return j.result;
  },
  async get(k) {
    if (!this.on) return null;
    try { const v = await this.cmd(["GET", "pp:" + k]); return v == null ? null : JSON.parse(v); }
    catch (e) { console.error("saved data read failed:", e.message); return null; }
  },
  async set(k, v, ttlSec) {
    if (!this.on) return;
    try { await this.cmd(["SET", "pp:" + k, JSON.stringify(v), ...(ttlSec ? ["EX", String(Math.max(1, Math.round(ttlSec)))] : [])]); }
    catch (e) { console.error("saved data write failed:", e.message); }
  },
};
kv.del = async function (k) { if (!this.on) return; try { await this.cmd(["DEL", "pp:" + k]); } catch (e) { console.error("saved data delete failed:", e.message); } };
console.log("Saved data:", kv.on ? "Upstash database" : "local files (lost on restart)");

// adds to an in-memory cache, dropping the oldest entry past max
const keep = (map, key, val, max) => { map.set(key, val); if (map.size > max) map.delete(map.keys().next().value); return val; };

let store = {};
try { store = JSON.parse(fs.readFileSync(DB, "utf8")); } catch {}
function save() {
  fs.mkdirSync("data", { recursive: true });
  fs.writeFileSync(DB, JSON.stringify(store));
}
// one search's saved sales, loaded from the database the first time it's needed
async function bucketFor(q) {
  if (!store[q]) {
    const saved = (await kv.get("sold:" + q)) || {}; if (!store[q]) store[q] = saved;
    // with a database, only the latest 500 stay in memory (the rest are read back when needed)
    if (kv.on) { const ks = Object.keys(store); if (ks.length > 500) delete store[ks[0]]; }
  }
  return store[q];
}
async function saveBucket(q) {
  if (!store[q]) return;
  if (kv.on) await kv.set("sold:" + q, store[q]);
  else save();
}

async function collectSold(q) {
  const bucket = await bucketFor(q);
  for (let offset = 0; offset < 200; offset += 50) {
    const j = await ebay(
      "/buy/marketplace_insights/v1_beta/item_sales/search",
      { q, ...catParam, limit: 50, offset },
      SCOPE_INSIGHTS
    );
    for (const i of j.itemSales || []) {
      if (i.lastSoldPrice?.currency !== "USD") continue;
      bucket[i.itemWebUrl] = {
        type: "Sold",
        price: Number(i.lastSoldPrice.value),
        date: i.lastSoldDate,
        title: i.title,
        url: i.itemWebUrl,
      };
    }
    if (!j.next) break;
  }
  for (const [u, x] of Object.entries(bucket)) if (Date.now() - new Date(x.date) > YEAR) delete bucket[u];
  await saveBucket(q);
  return Object.values(bucket);
}

// Sold listings from CompsAPI, an independent service (not run by eBay). Set COMPS_API_KEY to use it;
// it reaches back up to 3 years and includes each sale's link. Each page of up to 240 sales counts as
// one request against your plan. To stay inside the free 100 requests a month: a search is fetched at most
// once a day, only its first visit pulls several pages, later visits pull just the newest page and add it to
// the saved history, and a monthly counter stops requests before the plan runs out.
// Field names follow CompsAPI's docs; untested until you add a key.
const COMPS_KEY = process.env.COMPS_API_KEY;
const COMPS_MAX_PAGES = Math.max(1, Number(process.env.COMPS_MAX_PAGES) || 2);
const COMPS_LIMIT = Number(process.env.COMPS_MONTHLY_LIMIT) || 90;
const COMPS_REFRESH_MS = (Number(process.env.COMPS_REFRESH_HOURS) || 24) * 3600e3;
const USAGE = "data/usage.json";
let usage = {}, usageLoaded = false;
try { usage = JSON.parse(fs.readFileSync(USAGE, "utf8")); } catch {}
// CompsAPI's own count of this month's requests: asking doesn't use one. Remembered for 5 minutes.
let quota = null;
async function compsQuota(fresh) {
  if (!COMPS_KEY) return null;
  if (!fresh && quota && Date.now() - quota.at < 5 * 60e3) return quota;
  try {
    const r = await fetch("https://api.compsapi.com/v1/usage", { headers: { "X-API-Key": COMPS_KEY }, signal: AbortSignal.timeout(10000) });
    const j = await r.json();
    if (r.ok && j && j.monthly_quota != null) quota = { at: Date.now(), used: +j.monthly_used || 0, limit: +j.monthly_quota, plan: j.plan || "", raw: j };
  } catch {}
  return quota;
}
const resetDay = () => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const QUOTA_MSG = () => `this month's sold lookups are used up (resets ${resetDay()}), showing saved sales`;
async function useRequest() {
  const qt = await compsQuota();
  if (qt && qt.used >= qt.limit) return false;
  if (qt) qt.used++; // counted here too, so a burst of searches doesn't run past the limit between checks
  if (kv.on && !usageLoaded) { usage = (await kv.get("usage")) || usage; usageLoaded = true; }
  const month = new Date().toISOString().slice(0, 7);
  if (usage.month !== month) usage = { month, n: 0 };
  // Price Plot's own count only decides when CompsAPI's count isn't available: it also counts lookups that failed, so
  // it runs ahead of CompsAPI's (it stopped sold lookups at 90 while CompsAPI still had 12 of 100 left)
  if (!qt && usage.n >= COMPS_LIMIT) return false;
  usage.n++;
  if (kv.on) await kv.set("usage", usage, 62 * 864e2);
  else { fs.mkdirSync("data", { recursive: true }); fs.writeFileSync(USAGE, JSON.stringify(usage)); }
  return true;
}
const COMPS_DAYS = Math.min(1000, Number(process.env.COMPS_DAYS) || 1000);
const compsLog = []; // the last 25 sold lookups: what was asked and what came back, shown on /api/usage
function logComps(x) { compsLog.unshift({ at: new Date().toISOString(), ...x }); compsLog.length = Math.min(compsLog.length, 25); kv.set("compslog", compsLog, 14 * 864e2); }
async function compsGet(params) {
  const url = "https://api.compsapi.com/v1/sold?" + new URLSearchParams({ ...params, ...(CATEGORY ? { category: CATEGORY } : {}) });
  const go = () => fetch(url, { headers: { "X-API-Key": COMPS_KEY, "User-Agent": "price-plot/0.1" }, signal: AbortSignal.timeout(30000) });
  const once = async () => { const r = await go(), text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {} return { r, j, text }; };
  let out = await once();
  const used = (o) => o.r.status === 429 && /quota/i.test(o.text);
  // the free plan allows about 10 requests a minute: when it says to wait, wait (up to 20 seconds) and ask once more
  if (out.r.status === 429 && !used(out)) {
    const wait = Math.min(20, Math.max(1, Number(out.r.headers.get("retry-after")) || 7));
    await new Promise((ok) => setTimeout(ok, wait * 1000));
    out = await once();
  }
  if (used(out) && quota) quota.used = Math.max(quota.used, quota.limit); // remember it, so no more lookups are tried this month
  out.quotaUsedUp = used(out);
  return out;
}
let compsNote = "";
const pulled = {};
// two searches for the same thing at once share one lookup
const compsBusy = new Map();
function collectComps(q, maxPages, refreshMs) {
  if (!compsBusy.has(q)) compsBusy.set(q, collectCompsRun(q, maxPages, refreshMs).finally(() => compsBusy.delete(q)));
  return compsBusy.get(q);
}
async function collectCompsRun(q, maxPages = COMPS_MAX_PAGES, refreshMs = COMPS_REFRESH_MS) {
  const bucket = await bucketFor(q);
  if (pulled[q] == null) pulled[q] = (await kv.get("pulled:" + q)) || 0;
  if (pulled[q] && Date.now() - pulled[q] < refreshMs) return Object.values(bucket);
  const pages = Object.keys(bucket).length ? 1 : maxPages;
  let days = COMPS_DAYS;
  let got = 0;
  for (let page = 1; page <= pages; page++) {
    if (!(await useRequest())) {
      if (page === 1) throw new Error(QUOTA_MSG());
      break;
    }
    let { r, j, text, quotaUsedUp } = await compsGet({ q, days, size: 240, page });
    // the free plan is documented as 1 year of history; if it refuses a longer window, retry with 365 days
    if (!r.ok && days > 365 && [400, 402, 403, 422].includes(r.status)) {
      days = 365;
      compsNote = "Your sold-data plan seems to allow only 1 year of history, so sold sales are limited to that.";
      ({ r, j, text, quotaUsedUp } = await compsGet({ q, days, size: 240, page }));
    }
    if (!r.ok || !j) {
      logComps({ q, page, days, status: r.status, error: (j && (j.error || j.message || j.detail)) || text.slice(0, 200) });
      throw new Error(quotaUsedUp || r.status === 402 ? QUOTA_MSG() : r.status === 429 ? "sold-data service is busy, try again in a minute" : `sold-data service returned ${r.status}`);
    }
    const items = j.items || [];
    for (const i of items) {
      const price = Number(i.price), date = new Date(String(i.last_sold || "").replace(" ", "T") + (/Z|[+-]\d\d:?\d\d$/.test(i.last_sold || "") ? "" : "Z"));
      if (!(price > 0) || isNaN(date) || !i.url) continue;
      bucket[i.item_id || i.url] = { type: "Sold", price, date: date.toISOString(), title: i.title || "", url: i.url };
      got++;
    }
    logComps({ q, page, days, status: r.status, count: j.count ?? items.length, kept: got });
    if (!j.next_page) break;
  }
  pulled[q] = Date.now();
  await kv.set("pulled:" + q, pulled[q], Math.max(COMPS_REFRESH_MS, LITE_REFRESH_MS) / 1000);
  for (const [u, x] of Object.entries(bucket)) if (Date.now() - new Date(x.date) > YEAR) delete bucket[u];
  await saveBucket(q);
  return Object.values(bucket);
}

const SOLD_ON = !!COMPS_KEY || ENABLE_SOLD === "true";
const LITE_REFRESH_MS = 72 * 3600e3; // the trade analyzer's graded price lookups reuse a search pulled in the last 3 days
const collectSoldAny = (q, maxPages, refreshMs) => (COMPS_KEY ? collectComps(q, maxPages, refreshMs) : collectSold(q));

// Optional: re-collect sold sales for these searches every 6 hours, so the
// year of history keeps growing even when nobody is searching. Use the exact
// search text, including grader terms (see .env.example).
const WATCH = (process.env.WATCH || "").split("|").map((x) => x.trim()).filter(Boolean);
if (SOLD_ON && WATCH.length) {
  const run = () => WATCH.forEach((q) => collectSoldAny(q).catch((e) => console.error("watch:", q, e.message)));
  run();
  setInterval(run, 6 * 3600e3);
}

// ---- Search refinement: condition detection and "does this listing match the search?" ----
const norm = (t) => String(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/['\u2018\u2019.\-]/g, "");
const STOP = new Set(["the", "a", "an", "of", "and", "card", "cards", "pokemon", "tcg", "holo", "holographic", "rare", "set", "ccg"]);
const JUNK = /\b(lots?|bundle|proxy|proxies|custom|replica|reprint|fake|digital|code card|sealed|booster|bulk|binder|playmat|sleeves?|you pick|pick your|choose your|complete set|master set|empty box)\b/;

// "charizard 4/102 -jumbo" -> words to send to eBay, the card number, and words to exclude
function parseQuery(raw) {
  const parts = String(raw).trim().split(/\s+/).filter(Boolean);
  const ex = parts.filter((w) => w.length > 1 && w[0] === "-").map((w) => norm(w.slice(1)));
  // Collectr-style names carry notes like "(Secret)" or "(Full Art)" that eBay titles rarely repeat, and gallery
  // numbers like "GG70/GG70" or "TG05/TG30" are written on eBay as just "GG70": search by the card's own code
  const search = parts.filter((w) => !(w.length > 1 && w[0] === "-")).join(" ")
    .replace(/\((?:secret|full art|alt(?:ernate)? art|special illustration|illustration rare|hyper rare|gold|rainbow|shiny|promo|holo|reverse holo|[^)]*rare[^)]*)\)/gi, " ")
    .replace(/\b([a-z]{1,4}\d{1,3}[a-z]?)\s*\/\s*[a-z]{1,4}\d{1,3}\b/gi, "$1")
    .replace(/\s+/g, " ").trim();
  let num = null;
  const rest = search.replace(/(\d{1,3})\s*\/\s*(\d{1,3})/, (_, n, d) => ((num = { n: String(+n), d: String(+d) }), " "));
  const words = norm(rest).split(/\s+/).map((w) => w.replace(/[^a-z0-9]/g, "")).filter((w) => w && !STOP.has(w) && (w.length > 1 || /\d/.test(w)));
  return { search, ex, num, words };
}

// true when the listing looks like the card being searched for
function relevant(title, pq, rawQuery) {
  const t = norm(String(title).replace(/(\p{L})-(\p{L})/gu, "$1 $2"));
  if (pq.ex.some((w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[^a-z0-9]/g, "")}($|[^a-z0-9])`).test(t))) return false;
  if (!JUNK.test(norm(rawQuery)) && JUNK.test(t)) return false;
  for (const w of pq.words) if (!new RegExp(`(^|[^a-z0-9])${w}(s|es)?($|[^a-z0-9])`).test(t)) return false;
  if (pq.num) {
    const found = [...t.matchAll(/(\d{1,3})\s*\/\s*(\d{1,3})/g)];
    // a different card number in the title means a different card; no number at all can't be checked
    if (found.length && !found.some((m) => String(+m[1]) === pq.num.n && String(+m[2]) === pq.num.d)) return false;
  }
  return true;
}

// Raw-card condition from the title, falling back to eBay's own condition field.
const CONDS = [
  ["DMG", /\b(damaged|dmg)\b/],
  ["HP", /(?<!\d\s?)\b(heavily ?played|heavy ?play|hp)\b(?!\s?\d)/],
  ["MP", /\b(moderately ?played|moderate ?play|mp)\b/],
  ["LP", /\b(lightly ?played|light ?play|slightly ?played|lp)\b/],
  ["NM", /\b(near ?mint|nm|nmmt|mint)\b/],
];
const BCOND = [[/near mint/i, "NM"], [/lightly played/i, "LP"], [/moderately played/i, "MP"], [/heavily played/i, "HP"], [/damaged/i, "DMG"]];
function parseCond(title, browseCond) {
  const t = norm(title);
  for (const [c, re] of CONDS) if (re.test(t)) return c;
  for (const [re, c] of BCOND) if (re.test(browseCond || "")) return c;
  return null;
}

// Holo / reverse holo / non-holo from the title (null when the title does not say)
function parseFinish(title) {
  const t = norm(title);
  if (/\bnon ?holo(foil)?\b|\bno holo\b/.test(t)) return "nonholo";
  if (/\breverse\b|\brev ?holo\b/.test(t)) return "reverse";
  if (/\b(holo|holofoil|holographic)\b/.test(t)) return "holo";
  return null;
}

// Language, edition and shadowless, read from the title
function parseLang(title) {
  const t = norm(title);
  if (/\b(japanese|japan|jpn|jp)\b/.test(t)) return "jp";
  if (/\b(korean|korea|kor)\b/.test(t)) return "kr";
  if (/\b(chinese|china|chn|simplified|traditional chinese)\b/.test(t)) return "cn";
  if (/\b(german|french|spanish|italian|portuguese|dutch|thai|indonesian)\b/.test(t)) return "other";
  return null; // not stated, usually English
}
function parseEdition(title) {
  const t = norm(title);
  if (/\b(1st|first) ?(ed|edition)\b|\b1st\b/.test(t)) return "1st";
  if (/\bshadowless\b/.test(t) && !/\bnon ?shadowless\b/.test(t)) return "shadowless";
  if (/\bunlimited\b/.test(t)) return "unlimited";
  return null;
}

const GRADERS = { PSA: "PSA", BGS: "(BGS,Beckett)", CGC: "CGC", TAG: "TAG" };
const cache = new Map(); // results shared for LISTINGS_CACHE_MIN minutes, to stay well inside eBay's daily limit
const app = express();
// Express 4 doesn't catch errors thrown in async handlers, and an uncaught one stops the whole server.
// Wrap every handler so a bug answers that one request with an error instead.
for (const m of ["get", "post", "put", "delete"]) {
  const orig = app[m].bind(app);
  app[m] = (path, ...hs) => (m === "get" && hs.length === 0) ? orig(path) : orig(path, ...hs.map((h) => typeof h !== "function" || h.length > 3 ? h : (req, res, next) => {
    try { const p = h(req, res, next); if (p && typeof p.catch === "function") p.catch((e) => { console.error(req.path, e); if (!res.headersSent) res.status(500).json({ error: "Price Plot hit a bug: " + e.message }); }); }
    catch (e) { console.error(req.path, e); if (!res.headersSent) res.status(500).json({ error: "Price Plot hit a bug: " + e.message }); }
  }));
}
process.on("unhandledRejection", (e) => console.error("unhandled:", e));
app.use(express.static("public"));

// ---- PokeInvest: graded (slab) prices and the sales behind them ----
// PokeInvest files real completed sales (eBay, Goldin, Fanatics Collect, Heritage, MySlabs, Pristine) to one card and
// one grade, and publishes the median for every grade at PSA, CGC, BGS and TAG. Used for slabs only: raw cards stay
// on TCGplayer. Lookups go out without a key while today's 50 free ones last, then with POKEINVEST_KEY (1,000 a
// month) if it's set. Each card's prices are kept for 3 days. PokeInvest asks for a "Prices by
// PokeInvest" link wherever its numbers show.
const PI_KEY = (process.env.POKEINVEST_KEY || "").trim();
const PI_API = "https://www.pokeinvest.io/api";
const PI_FREE_DAY = 50;
const piErr = (msg, code) => Object.assign(new Error(msg), { code });
const pi = { day: "", free: 0, freeOut: false, outAt: 0, lastFreeAt: 0, usedHdr: null, limitHdr: null, keyUsed: null, keyLimit: null, lastErr: "", loaded: false, reset: { hour: 0, learned: false, seen: [] } };
// PokeInvest doesn't say when its no-key day starts over. Until Price Plot has seen it happen, it assumes midnight UTC;
// it learns the real hour from PokeInvest's own counter (X-Calls-Used going back down, or lookups working again after
// a refusal), so the count, and the end-of-day refresh below, follow PokeInvest's clock.
const piDayKey = () => new Date(Date.now() - pi.reset.hour * 3600e3).toISOString().slice(0, 10);
async function piLoad() {
  if (pi.loaded) return; pi.loaded = true;
  if (kv.on) try { const st = await kv.get("pi:state"); if (st) Object.assign(pi, { day: st.day || "", free: st.free || 0, freeOut: !!st.freeOut, outAt: st.outAt || 0, lastFreeAt: st.lastFreeAt || 0, usedHdr: st.usedHdr ?? null, reset: st.reset || pi.reset }); } catch {}
}
const piSave = () => (kv.on ? kv.set("pi:state", { day: pi.day, free: pi.free, freeOut: pi.freeOut, outAt: pi.outAt, lastFreeAt: pi.lastFreeAt, usedHdr: pi.usedHdr, reset: pi.reset }, 60 * 86400).catch(() => {}) : null);
// a reset happened between `from` and now: note the hour (only when that gap is under 2 hours, so the hour is close)
function piSawReset(from, now) {
  if (!from || now - from > 2 * 3600e3) return;
  const mid = new Date(from + (now - from) / 2), h = (mid.getUTCHours() + (mid.getUTCMinutes() >= 30 ? 1 : 0)) % 24;
  pi.reset.seen = [...(pi.reset.seen || []), h].slice(-7);
  const n = {}; for (const x of pi.reset.seen) n[x] = (n[x] || 0) + 1;
  pi.reset.hour = +Object.entries(n).sort((x, y) => y[1] - x[1])[0][0]; pi.reset.learned = true;
  console.log("PokeInvest no-key day seems to start at", pi.reset.hour + ":00 UTC");
}
async function piGet(path) {
  await piLoad();
  const now = Date.now(), day = piDayKey();
  let prev = null;
  if (pi.day !== day) { prev = { out: pi.freeOut, outAt: pi.outAt, used: pi.usedHdr, at: pi.lastFreeAt }; pi.day = day; pi.free = 0; pi.freeOut = false; pi.usedHdr = null; }
  const once = async (key) => {
    const r = await fetch(PI_API + path, { headers: { Accept: "application/json", "User-Agent": "price-plot/0.1", ...(key ? { "X-API-Key": key } : {}) }, signal: AbortSignal.timeout(15000) });
    const u = Number(r.headers.get("x-calls-used")), l = Number(r.headers.get("x-calls-limit")), hdr = r.headers.get("x-calls-used") != null && u >= 0;
    if (key) { if (hdr && l > 0) { pi.keyUsed = u; pi.keyLimit = l; } }
    else if (hdr) { if (pi.usedHdr != null && u < pi.usedHdr) piSawReset(pi.lastFreeAt, now); pi.usedHdr = u; if (l > 0) pi.limitHdr = l; }
    return r;
  };
  let r = null;
  // while PokeInvest is refusing no-key lookups, try again at most every 30 minutes (a refusal costs nothing); the
  // first one that works again marks the reset
  const retry = pi.freeOut && now - pi.outAt > 30 * 60e3;
  if ((!pi.freeOut || retry) && (retry || (pi.usedHdr ?? pi.free) < (pi.limitHdr || PI_FREE_DAY))) {
    pi.free++; r = await once("");
    if (r.status === 429 || r.status === 401 || r.status === 403) { if (!pi.freeOut) { pi.freeOut = true; } pi.outAt = now; r = null; }
    else {
      if (retry) { piSawReset(pi.outAt, now); pi.freeOut = false; pi.free = 1; }
      else if (prev && prev.out) piSawReset(prev.outAt, now);
      else if (prev && prev.used != null && pi.usedHdr != null && pi.usedHdr < prev.used) piSawReset(prev.at, now);
      pi.lastFreeAt = now;
    }
    piSave();
  }
  if (!r) {
    if (piTop.running) throw piErr("no free lookups left for the top-up", "quota"); // the top-up never spends the key
    if (!PI_KEY) { pi.lastErr = "free daily lookups used up"; throw piErr("PokeInvest's 50 free lookups for today are used up (add POKEINVEST_KEY in Render for more)", "quota"); }
    r = await once(PI_KEY);
    if (r.status === 429) { pi.lastErr = "monthly lookups used up"; throw piErr("PokeInvest's lookups for this month are used up", "quota"); }
    if (r.status === 401) { pi.lastErr = "key refused"; throw piErr("PokeInvest didn't accept POKEINVEST_KEY", "key"); }
  }
  if (r.status === 404) return null;
  if (!r.ok) { pi.lastErr = "returned " + r.status; throw piErr(`PokeInvest returned ${r.status}`, "other"); }
  pi.lastErr = "";
  return r.json();
}
// every object in a JSON answer (PokeInvest's search answer isn't documented, so it's read loosely)
function piObjs(v, out = [], d = 0) { if (!v || typeof v !== "object" || d > 8) return out; if (Array.isArray(v)) { for (const x of v) piObjs(x, out, d + 1); return out; } out.push(v); for (const k in v) piObjs(v[k], out, d + 1); return out; }
// A TCGplayer product covers 1st Edition and Unlimited (and Shadowless) together; PokeInvest keeps them as separate
// cards ("Charizard [1st Edition] #4"). So the printing decides which PokeInvest card a slab is.
const piEd = (s) => { s = String(s || "").toLowerCase(); return /1st|first ed/.test(s) ? "1st" : /shadowless/.test(s) ? "sl" : /reverse/.test(s) ? "rev" : ""; };
// a card's grade summary from PokeInvest (one lookup), kept 3 days with the time it was read. tk: the card's place in the
// refresh list, so any fresh read (opened by someone or the refresh below) restarts its 3 days.
async function piFetch(id, tk) {
  const j = (await piGet("/prices/" + encodeURIComponent(id))) || { none: true }; j._at = Date.now();
  await kv.set("pip:" + id, j, 3 * 86400); if (tk) await piMark(tk, j._at); return j;
}
// quiet: the refresh's own calls, which don't count as someone looking at the card
async function piCardFor(tcgId, print, name, num, set, quiet) {
  tcgId = String(tcgId || "").replace(/\D/g, ""); if (!tcgId) return null;
  if (!quiet) piNote({ tcg: tcgId, print, name, num, set });
  const want = piEd(print) || piEd(name) || piEd(set);
  const mk = `pimap:${tcgId}|${want}`, saved = await kv.get(mk);
  if (saved && saved.id) return saved;
  if (saved && saved.v === 2) return null; // "not there" answers from before the search fix are looked up again
  let hit = null;
  const p = await kv.get("pip:" + tcgId) || await piFetch(tcgId);
  if (p && !p.none && piEd(p.name) === want) hit = { id: tcgId, name: p.name || "", set: p.set_name || "", byTcg: true }; // same prices, already saved under the TCGplayer id
  // the card's answer names its other printings with their ids
  if (!hit && p && !p.none) {
    const o = (Array.isArray(p.other_printings) ? p.other_printings : []).find((x) => x && x.pokeinvest_id && piEd(x.name) === want);
    if (o) hit = { id: String(o.pokeinvest_id), name: String(o.name || ""), set: p.set_name || "" };
  }
  // otherwise PokeInvest's search (no key needed), then check the name says the same printing. PokeInvest leaves the
  // series off set names ("Deoxys", not "EX Deoxys"), and one word it doesn't know empties the whole answer.
  const bareSet = String(set || "").replace(/\([^)]*\)/g, " ").replace(/^\s*(ex|dp|bw|xy|sm|swsh\d*|sv\d*|me\d*)\b\s*[:\-–]?\s*/i, "").trim();
  for (const qSet of bareSet ? [bareSet, ""] : [""]) {
    if (hit || !name) break;
    const q = [String(name).replace(/\([^)]*\)/g, " "), want === "1st" ? "1st edition" : want === "sl" ? "shadowless" : want === "rev" ? "reverse holo" : "", String(num || "").split("/")[0], qSet].join(" ").replace(/\s+/g, " ").trim();
    const r = await fetch(PI_API + "/search?q=" + encodeURIComponent(q), { headers: { Accept: "application/json", "User-Agent": "price-plot/0.1" }, signal: AbortSignal.timeout(12000) }).catch(() => null);
    const j = r && r.ok ? await r.json().catch(() => null) : null;
    const n0 = String(num || "").split("/")[0].replace(/^0+(?=\d)/, "").toLowerCase(), words = norm(String(name)).replace(/\([^)]*\)/g, " ").split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !["ex", "the"].includes(w));
    const cands = piObjs(j).map((o) => ({ id: String(o.pokeinvest_id || o.id || "").trim(), name: String(o.name || o.title || ""), set: String(o.set_name || o.set || ""), num: String(o.number || o.card_number || "") }))
      .filter((c) => /^pi_\d+$|^\d+$/.test(c.id) && c.name && piEd(c.name) === want && words.every((w) => norm(c.name).includes(w)));
    const withNum = cands.filter((c) => { const cn = (c.num || (/#\s?(\w+)/.exec(c.name) || [])[1] || "").split("/")[0].replace(/^0+(?=\d)/, "").toLowerCase(); return !n0 || !cn || cn === n0; });
    const setW = norm(String(set || "")).split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !["pokemon", "set", "shadowless", "edition"].includes(w));
    withNum.sort((a, b) => setW.filter((w) => norm(b.set).includes(w)).length - setW.filter((w) => norm(a.set).includes(w)).length);
    // searched without the set: only a card whose set name matches
    if (withNum.length && !qSet && setW.length && !setW.some((w) => norm(withNum[0].set).includes(w))) continue;
    if (withNum.length) hit = { id: withNum[0].id, name: withNum[0].name, set: withNum[0].set };
  }
  await kv.set(mk, hit || { none: true, v: 2 }, (hit ? 30 : 3) * 86400);
  return hit;
}
// open: someone opened the card, so a price over a day old is read again (the saved one is used if that fails)
async function piPrices(id, { open, tk } = {}) {
  const saved = await kv.get("pip:" + id);
  if (saved && !(open && Date.now() - (saved._at || 0) > 864e5)) return saved.none ? null : saved;
  try { const j = await piFetch(id, tk); return j.none ? null : j; } catch (e) { if (saved) return saved.none ? null : saved; throw e; }
}
// ---- End-of-day top-up: spend the day's unused no-key lookups on cards people will look at again ----
// Cards come from slabs in portfolios (sent by the app once a day) and slabs recently viewed. 5 minutes before
// PokeInvest's no-key day starts over, Price Plot refreshes their grade summaries with whatever lookups are left
// (keeping 2 spare), oldest first. Each card takes every 3rd day's refresh (PI_EVERY: 3 days less some slack for the time
// of day), counted from its last fresh price, so opening a card and loading its price restarts its 3 days. It needs the
// server awake then: free Render sleeps after 15 minutes without visitors.
const piTop = { cards: null, last: null }, PI_EVERY = 60 * 3600e3;
function piTargets() { return (piTop.cards ||= (async () => (kv.on && (await kv.get("pi:targets").catch(() => null))) || {})()); }
const piSaveT = (t) => { clearTimeout(piTop.saveT); piTop.saveT = setTimeout(() => { if (kv.on) kv.set("pi:targets", t, 60 * 86400).catch(() => {}); }, 5000); };
async function piMark(k, at) { const t = await piTargets(); if (t[k]) { t[k].ref = at; piSaveT(t); } }
const piTKey = (c) => `${c.tcg}|${piEd(c.print)}`;
async function piNote(c, pf) {
  try {
    const t = await piTargets(), k = piTKey(c), was = t[k] || {};
    t[k] = { tcg: c.tcg, print: c.print || "", name: c.name || was.name || "", num: c.num || was.num || "", set: c.set || was.set || "", seen: Date.now(), pf: !!(pf || was.pf), ref: was.ref || 0 };
    const keys = Object.keys(t); if (keys.length > 400) keys.sort((x, y) => (t[x].pf - t[y].pf) || t[x].seen - t[y].seen).slice(0, keys.length - 400).forEach((x) => delete t[x]);
    piSaveT(t);
  } catch {}
}
app.post("/api/slab/watch", express.json({ limit: "64kb" }), async (req, res) => {
  const cards = Array.isArray(req.body && req.body.cards) ? req.body.cards.slice(0, 300) : [];
  for (const c of cards) { const tcg = String(c.tcg || "").replace(/\D/g, "").slice(0, 12); if (tcg) await piNote({ tcg, print: String(c.print || "").slice(0, 40), name: String(c.name || "").slice(0, 120), num: String(c.num || "").slice(0, 20), set: String(c.set || "").slice(0, 80) }, true); }
  res.json({ ok: true, n: cards.length });
});
async function piTopUp() {
  await piLoad();
  // while refused, check back every 30 minutes (a refusal costs nothing); the first answer that works shows when
  // PokeInvest's day started over, to within half an hour, and refreshes one card
  if (pi.freeOut && Date.now() - pi.outAt > 30 * 60e3 && !piTop.running) {
    const c = Object.values(await piTargets()).sort((x, y) => (y.pf - x.pf) || y.seen - x.seen)[0];
    if (c) { piTop.running = true; try { const card = await piCardFor(c.tcg, c.print, c.name, c.num, c.set, true); if (card) await piFetch(card.id, piTKey(c)); } catch {} finally { piTop.running = false; } }
    return;
  }
  const now = Date.now(), next = new Date(); next.setUTCHours(pi.reset.hour, 0, 0, 0); if (next.getTime() <= now) next.setUTCDate(next.getUTCDate() + 1);
  const mins = (next.getTime() - now) / 60e3;
  if (mins > 5 || mins < 0.25 || piTop.running) return;
  // the count saved from an earlier day doesn't count against today
  const left = (pi.limitHdr || PI_FREE_DAY) - (pi.day === piDayKey() ? pi.usedHdr ?? pi.free : 0) - 2;
  if (pi.freeOut || left <= 0) return;
  const t = await piTargets(), todo = Object.values(t).filter((c) => now - c.ref > PI_EVERY && (c.pf || now - c.seen < 3 * 86400e3)).sort((x, y) => (y.pf - x.pf) || x.ref - y.ref).slice(0, left);
  let done = 0; piTop.running = true;
  try { for (const c of todo) {
    if (pi.freeOut || Date.now() > next.getTime() - 10e3) break; // never into the new day's lookups
    try {
      const card = await piCardFor(c.tcg, c.print, c.name, c.num, c.set, true), saved = card && (await kv.get("pip:" + card.id));
      // already read in the last 3 days (opened, or another printing's lookup): no lookup spent
      if (saved && now - (saved._at || 0) < PI_EVERY) { await piMark(piTKey(c), saved._at); if (saved._at >= now) done++; continue; }
      if (card) await piFetch(card.id, piTKey(c)); else await piMark(piTKey(c), Date.now());
      done++;
    } catch (e) { if (e.code === "quota") break; }
  } } finally { piTop.running = false; }
  if (done) { piTop.last = { at: new Date().toISOString(), cards: done }; if (kv.on) kv.set("pi:targets", t, 60 * 86400).catch(() => {}); console.log("PokeInvest top-up: refreshed", done, "cards"); }
}
setInterval(() => piTopUp().catch((e) => console.error("PokeInvest top-up:", e.message)), 60e3);
const piGradeQ = (grader, grade) => `${grader === "BGS" ? "BGS" : grader} ${grade}`;
async function piSales(id, grader, grade) {
  // a year of sales (without ?days PokeInvest returns only the last few days)
  const key = `pis2:${id}|${grader || ""}|${grade || ""}`, saved = await kv.get(key); if (saved) return saved.list;
  const j = await piGet(`/sales/${encodeURIComponent(id)}?days=365${grader && grade ? "&grade=" + encodeURIComponent(piGradeQ(grader, grade)) : ""}`);
  const list = ((j && j.sales) || []).filter((s) => s && s.grader && Number(s.price_usd) > 0 && s.date && !s.outlier)
    .map((s) => ({ date: s.date, price: Number(s.price_usd), grader: String(s.grader).toUpperCase() === "BECKETT" ? "BGS" : String(s.grader).toUpperCase(), grade: String(s.grade), platform: String(s.platform || ""), type: String(s.sale_type || ""), title: String(s.title || ""), url: String(s.url || "") }));
  // slow cards (under 10 sales, or none in 2 weeks) are kept a week; busy ones a day
  const newest = list.reduce((m, x) => Math.max(m, Date.parse(x.date) || 0), 0), slow = list.length < 10 || Date.now() - newest > 14 * 864e5;
  await kv.set(key, { list }, slow ? 7 * 86400 : 86400); return list;
}
const piSameGrade = (a, b) => { const n = (x) => String(x ?? "").replace(/[^0-9.]/g, ""); return n(a) !== "" && +n(a) === +n(b); };
// Black Label and Pristine 10s have their own PokeInvest grades ("Pristine 10"), apart from a plain 10. A BGS 10 is
// called Pristine on its own label, so for Beckett only Black Label is apart.
const piTier = (s, grader) => (/black/i.test(s || "") ? "black" : /pristine|perfect/i.test(s || "") && grader !== "BGS" ? "pristine" : "");
// The price for one slab: PokeInvest's median at that grader and grade, or its latest sale when there are only 1-2
async function piSlab(c) {
  const card = await piCardFor(c.tcg, c.print, c.name, c.num, c.set); if (!card) return null;
  const p = await piPrices(card.id, { open: c.open, tk: piTKey(c) }), at0 = (p && p._at) || null, grader = c.grader === "BECKETT" ? "BGS" : c.grader, tier = c.tier || "";
  const row = p && (p.graded || []).find((g) => String(g.grader).toUpperCase() === grader && piSameGrade(g.grade, c.grade) && piTier(g.grade, grader) === tier);
  const link = p && p.url ? p.url : "https://www.pokeinvest.io";
  if (row && row.median_usd > 0) {
    const days = row.window_days || 90;
    return { px: row.median_usd, note: `PokeInvest · middle of ${row.sales} sale${row.sales === 1 ? "" : "s"}, last ${days >= 360 ? "year" : days + " days"}`, n: row.sales, low: row.low_usd ?? null, high: row.high_usd ?? null, newest: row.newest_sale || null, at: at0, card, link };
  }
  const what = { black: "Black Label ", pristine: "Pristine " }[tier] || "";
  const s = await piSales(card.id, grader, what + c.grade);
  const at = s.filter((x) => x.grader === grader && piSameGrade(x.grade, c.grade) && (piTier(x.grade, grader) || (+c.grade === 10 ? piTier(x.title, grader) : "")) === tier).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  if (at.length) { const days = Math.max(0, Math.round((Date.now() - Date.parse(at[0].date)) / 864e5)); return { px: at[0].price, note: `PokeInvest · last sold ${days === 0 ? "today" : days + " day" + (days === 1 ? "" : "s") + " ago"} (only ${at.length} sale${at.length === 1 ? "" : "s"})`, n: at.length, newest: at[0].date, at: at0, card, link, thin: true }; }
  return { px: null, note: `No ${grader} ${what}${c.grade} sales on PokeInvest`, card, link };
}
app.get("/api/slab", async (req, res) => {
  const q = { tcg: String(req.query.tcg || "").replace(/\D/g, "").slice(0, 12), grader: String(req.query.grader || "").toUpperCase(), grade: String(req.query.grade || "").replace(/[^0-9.]/g, "").slice(0, 4), tier: ["black", "pristine"].includes(req.query.tier) ? req.query.tier : "", print: String(req.query.print || "").slice(0, 40), name: String(req.query.name || "").slice(0, 120), num: String(req.query.num || "").slice(0, 20), set: String(req.query.set || "").slice(0, 80), open: req.query.open === "1" };
  if (!q.tcg || !["PSA", "BGS", "BECKETT", "CGC", "TAG", "ACE", "SGC"].includes(q.grader) || !q.grade) return res.status(400).json({ error: "Need the TCGplayer card, grader and grade" });
  try {
    const r = await piSlab(q);
    if (!r) return res.status(404).json({ error: "PokeInvest doesn't have this card", code: "nocard" });
    res.json({ ...r, attribution: "Prices by PokeInvest" });
  } catch (e) { if (!e.code) throw e; res.status(e.code === "quota" ? 429 : 502).json({ error: e.message, code: e.code }); }
});
// Hidden: what PokeInvest's sales answer holds for a card (count, dates, keys), to check its limits. /api/slab/sales?id=517045&q=days%3D365
app.get("/api/slab/sales", async (req, res) => {
  const id = String(req.query.id || "").replace(/[^a-z0-9_]/gi, "").slice(0, 20), q = String(req.query.q || "").replace(/[^a-z0-9=&+%. ]/gi, "").slice(0, 80);
  try { const j = await piGet(`/sales/${id}${q ? "?" + q : ""}`); const s = (j && j.sales) || []; res.json({ keys: j ? Object.keys(j) : null, top: j ? Object.fromEntries(Object.entries(j).filter(([k]) => k !== "sales")) : null, n: s.length, first: s[0] || null, last: s[s.length - 1] || null, platforms: [...new Set(s.map((x) => x.platform))] }); }
  catch (e) { res.json({ error: e.message }); }
});
// Hidden: the shape of PokeInvest's prices or population answer for a card. /api/slab/peek?kind=population&id=517045
app.get("/api/slab/peek", async (req, res) => {
  const id = String(req.query.id || "").replace(/[^a-z0-9_]/gi, "").slice(0, 20), kind = req.query.kind === "population" ? "population" : "prices";
  try { const j = kind === "prices" ? await piPrices(id) : await piGet(`/population/${id}`); res.json(JSON.parse(JSON.stringify(j, (k, v) => (Array.isArray(v) && v.length > 14 ? v.slice(0, 14) : v)))); }
  catch (e) { res.json({ error: e.message }); }
});
app.get("/api/slab/check", async (req, res) => { await piLoad(); const same = pi.day === piDayKey(); res.json({ key: !!PI_KEY, freeUsedToday: same ? pi.usedHdr ?? pi.free : 0, freeCountFrom: pi.usedHdr != null && same ? "PokeInvest" : "Price Plot", freeLimit: pi.limitHdr || PI_FREE_DAY, freeUsedUp: same && pi.freeOut, resetUTC: pi.reset.hour + ":00", resetLearned: !!pi.reset.learned, resetSeen: pi.reset.seen || [], keyUsed: pi.keyUsed, keyLimit: pi.keyLimit, lastError: pi.lastErr || null, lastTopUp: piTop.last || null }); });
// eBay sold slabs for the eBay tab, from PokeInvest's record (eBay sales only, each linking to its ended listing)
async function piEbaySlabs(tcg, grader, print, name, num, set) {
  const card = await piCardFor(tcg, print, name, num, set); if (!card) return null;
  const list = await piSales(card.id, "", "");
  return list.filter((s) => /ebay/i.test(s.platform) && s.grader === grader && /ebay\./i.test(s.url))
    .map((s) => ({ type: "Sold", price: s.price, date: new Date(s.date + (/T/.test(s.date) ? "" : "T12:00:00Z")).toISOString(), title: s.title || `${card.name} ${s.grader} ${s.grade}`, url: s.url, pi: { grader: s.grader, grade: Number(s.grade) || null, best: /offer/i.test(s.type) } }));
}

// The TCGplayer tab's Graded view: every eBay sale of this card's slabs that PokeInvest has recorded (newest 500, all
// graders and grades), PokeInvest's median for each grade, and live eBay listings of the card's slabs for one grader.
// Prices and sales are kept 24 hours (PokeInvest), listings 30 minutes.
const gradedLists = new Map();
const SPECIAL_EDS = [/\bstaff\b/i, /\bnational\s*champ/i, /\b(world|regional|state|city)\s*champ/i, /\bchampionships?\b/i, /\bpre-?release\b/i, /\bstamp(ed)?\b/i, /\bwinner\b/i, /\b(pokemon\s*)?league\b/i, /\bjumbo\b|\boversized?\b/i, /\bmisprint\b|\berror\b/i, /\bcosmos\b/i, /\bgamestop\b|\beb\s*games\b/i, /\bsdcc\b|\bcomic[\s-]*con\b/i, /\bdemo\b/i, /\bw\s*stamp\b/i];
const gName = (g, n, sub) => `${g} ${+n}${sub === "black" ? " Black Label" : sub === "pristine" ? " Pristine" : ""}`;
const piSub = (s) => (/black/i.test(s) ? "black" : /pristine/i.test(s) ? "pristine" : null);
app.get("/api/graded", async (req, res) => {
  const tcg = String(req.query.tcg || "").replace(/\D/g, "").slice(0, 12), grader = String(req.query.grader || "PSA").toUpperCase();
  const name = String(req.query.name || "").slice(0, 120), num = String(req.query.num || "").slice(0, 20), set = String(req.query.set || "").slice(0, 80), print = String(req.query.print || "").slice(0, 40);
  if (!tcg || !["PSA", "BGS", "CGC", "TAG"].includes(grader)) return res.status(400).json({ error: "Need the TCGplayer card and a grader" });
  const out = { grader, sales: [], listings: [], prices: [], warnings: [], attribution: "Prices by PokeInvest" };
  // sales and medians (PokeInvest)
  try {
    const card = await piCardFor(tcg, print, name, num, set);
    if (!card) out.warnings.push("PokeInvest doesn't have this card, so there are no graded sales.");
    else {
      out.card = { name: card.name, set: card.set };
      // sales one grade at a time: PokeInvest returns 50 sales a lookup without a key, newest first
      const want = String(req.query.grades || "").split(",").map((x) => x.trim()).filter((x) => x.startsWith(grader + " ")).slice(0, 4);
      const [p, ...lists] = await Promise.all([req.query.noprices ? null : piPrices(card.id, { open: true, tk: piTKey({ tcg, print }) }), ...want.map((g) => piSales(card.id, grader, g.slice(grader.length + 1)))]);
      const list = lists.flat();
      out.salesFor = want;
      // PSA population by grade (PokeInvest has it for PSA only), kept a week since it moves slowly
      if (grader === "PSA" && req.query.pop === "1") try {
        const pk = "pipop:" + card.id; let pop = await kv.get(pk);
        if (!pop) { const j = await piGet(`/population/${encodeURIComponent(card.id)}`); pop = j && j.population ? { by: j.population, gem: j.gem_rate_pct ?? null, at: j.psa_last_updated || null } : { none: true }; await kv.set(pk, pop, 30 * 86400); }
        if (!pop.none) out.pop = { by: Object.fromEntries(Object.entries(pop.by).filter(([k]) => /^psa_\d+$/.test(k)).map(([k, v]) => ["PSA " + k.slice(4), v])), total: pop.by.total ?? null, gem: pop.gem, at: pop.at };
      } catch (e) { out.warnings.push("PSA population unavailable right now."); }
      // gem rate: PSA 10s out of all PSA has graded, from the same answer as the prices (no extra lookup)
      const pp = p && p.population; if (grader === "PSA" && pp && pp.psa_total > 0 && pp.psa_10 != null) out.gem = { ten: +pp.psa_10, total: +pp.psa_total };
      out.prices = ((p && p.graded) || []).filter((r) => r.median_usd > 0).map((r) => { const g = String(r.grader).toUpperCase() === "BECKETT" ? "BGS" : String(r.grader).toUpperCase(); const n = parseFloat(String(r.grade).replace(/[^0-9.]/g, "")); return n ? { cond: gName(g, n, piSub(r.grade)), grader: g, median: r.median_usd, n: r.sales, days: r.window_days || null, low: r.low_usd ?? null, high: r.high_usd ?? null, newest: r.newest_sale && r.newest_sale.usd ? { date: r.newest_sale.date, usd: r.newest_sale.usd } : null } : null; }).filter(Boolean);
      out.sales = list.filter((s) => /ebay/i.test(s.platform) && /ebay\./i.test(s.url)).map((s) => { const n = parseFloat(String(s.grade).replace(/[^0-9.]/g, "")); return n ? { date: s.date, price: s.price, cond: gName(s.grader, n, piSub(s.grade) || (n === 10 ? parseGrade(s.title).sub : null)), grader: s.grader, title: s.title, url: s.url, offer: /offer/i.test(s.type) } : null; }).filter(Boolean);
    }
  } catch (e) { out.warnings.push("Graded sales unavailable right now: " + e.message); }
  // live eBay listings of this card's slabs for the chosen grader
  if (!req.query.nolistings) try {
    // the full number ("2/146") in the search, so eBay leaves out the same Pokémon's other cards
    const q = [name.replace(/\([^)]*\)/g, " "), String(num).trim(), grader === "BGS" ? "BGS" : grader].join(" ").replace(/\s+/g, " ").trim();
    const k = q.toLowerCase(), hit = gradedLists.get(k);
    let items = hit && Date.now() - hit.at < 30 * 60e3 ? hit.items : null;
    if (!items) { items = await active(q); gradedLists.set(k, { at: Date.now(), items }); if (gradedLists.size > 300) gradedLists.delete(gradedLists.keys().next().value); }
    const n0 = String(num).split("/")[0].replace(/^0+(?=\d)/, "").toLowerCase(), words = norm(name).replace(/\([^)]*\)/g, " ").split(/[^a-z0-9]+/).filter((w) => w.length > 1 && w !== "ex");
    const ed = piEd(print), titleEd = (t) => piEd(t);
    const setW = norm(set).replace(/\([^)]*\)/g, " ").split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !["pokemon", "the", "and", "set", "promo", "promos", "black", "star"].includes(w) && !/^(sv|swsh|sm|xy)\d*$/.test(w));
    out.listings = items.filter((x) => {
      const t = norm(x.title);
      if (JUNK.test(t) || /\b(frame|display|case only|stand|holder|magnetic|one touch|toploader|graded card slab case)\b/.test(t) || !words.every((w) => t.includes(w))) return false;
      // the card's own number: "2/146" (or 002/146) in the title, or "#2" / a lone "2" next to the set's name.
      // A bare number alone isn't enough: "Dragonite 2" also matches other Dragonites with a 2 in the title.
      if (n0) {
        const nn = n0.replace(/[^0-9a-z]/g, ""), den = (String(num).split("/")[1] || "").replace(/\D/g, "").replace(/^0+(?=\d)/, "");
        const full = den && new RegExp(`(^|[^0-9a-z])0*${nn}\\s*/\\s*0*${den}([^0-9]|$)`, "i").test(x.title);
        const other = new RegExp(`(^|[^0-9a-z])0*\\d{1,3}\\s*/\\s*0*\\d{1,3}([^0-9]|$)`).test(x.title) && !full; // another card's number
        const bare = new RegExp(`(#\\s*0*${nn}|(^|\\s)0*${nn})([^0-9a-z/]|$)`, "i").test(x.title);
        const setHit = setW.length ? setW.filter((w) => t.includes(w)).length >= Math.min(2, setW.length) : false;
        if (!full && (other || !(bare && setHit))) return false;
      }
      // the same printing: 1st Edition, reverse holo ("Rev Foil", "Reverse Holo") and Shadowless slabs are other cards
      const te = /\b(1st|first)\s*ed/i.test(x.title) ? "1st" : /\brev(erse)?\.?[\s-]*(holo|foil)|\brh\b/i.test(x.title) ? "rev" : /shadowless/i.test(x.title) ? "sl" : "";
      if (["1st", "rev", "sl"].some((k) => (ed === k) !== (te === k))) return false;
      // stamped and special versions (Staff, National Championships, Prerelease, league stamps, jumbo...) are other
      // cards: left out unless the card being looked up is one of them
      for (const re of SPECIAL_EDS) if (re.test(x.title) && !re.test(name + " " + set)) return false;
      return true;
    }).map((x) => { const gi = parseGrade(x.title); return gi.grader === grader && gi.grade ? { price: x.price, ship: x.ship, cond: gName(grader, gi.grade, gi.sub), title: x.title, url: x.url, seller: x.seller, qty: 1 } : null; }).filter(Boolean);
  } catch (e) { out.warnings.push("eBay listings unavailable right now: " + e.message); }
  res.json(out);
});

app.get("/api/listings", async (req, res) => {
  const base = String(req.query.q || "").trim().slice(0, 100);
  if (!base) return res.status(400).json({ error: "Missing q" });
  const g = GRADERS[req.query.grader]; // PSA, BGS, CGC or TAG; anything else adds no grader term
  const pq = parseQuery(base);
  if (!pq.search) return res.status(400).json({ error: "Add at least one search word" });
  const q = g ? `${pq.search} ${g}` : pq.search; // what eBay is asked for ("-word" exclusions are applied here instead)
  const tcg = String(req.query.tcg || "").replace(/\D/g, "").slice(0, 12), gk = String(req.query.grader || "").toUpperCase();
  const key = `${base}|${g || ""}|${g ? tcg : ""}|${g ? req.query.print || "" : ""}`;
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return res.json(hit.data);
  try {
    const warnings = [];
    // slabs with a known card: sold sales from PokeInvest's record instead of a sold-data lookup (saves those for raw)
    let piSold = null, piNote = "";
    if (false && g && tcg) { // off: one PokeInvest lookup here returned only a handful of this grader's sales
      try { piSold = await piEbaySlabs(tcg, gk, String(req.query.print || ""), String(req.query.name || ""), String(req.query.num || ""), String(req.query.set || "")); }
      catch (e) { piNote = e.message; }
      if (piSold && !piSold.length) piSold = null;
    }
    const [a, s] = await Promise.all([
      active(q),
      piSold ? piSold : SOLD_ON
        ? collectSoldAny(q, req.query.lite ? 1 : undefined, req.query.lite ? LITE_REFRESH_MS : undefined).catch((e) => (warnings.push("Sold data unavailable: " + e.message), Object.values(store[q] || {})))
        : [],
    ]);
    if (COMPS_KEY && compsNote && !piSold) warnings.push(compsNote);
    if (piNote) warnings.push("Slab sales from PokeInvest unavailable: " + piNote);
    const listings = [...s, ...a].map(({ bc, pi: pg, ...x }) => {
      const gi = pg ? { grader: pg.grader, grade: pg.grade, sub: pg.grade === 10 ? (/\bblack\s*label\b/i.test(x.title) ? "black" : /\bpristine\b/i.test(x.title) ? "pristine" : null) : null } : parseGrade(x.title);
      return { ...x, ...gi, cond: gi.grader ? null : parseCond(x.title, bc), fin: parseFinish(x.title), lang: parseLang(x.title), ed: parseEdition(x.title), rel: relevant(x.title, pq, base) };
    });
    const data = { listings, soldEnabled: SOLD_ON || !!piSold, warnings, ...(piSold ? { soldFrom: "PokeInvest", attribution: "Prices by PokeInvest" } : {}) };
    // sold data out for the month: kept as long as usual (asking again can't help, and each time spends eBay calls);
    // a passing failure is tried again after 2 minutes
    const soldOut = warnings.find((w) => w.startsWith("Sold data unavailable"));
    keep(cache, key, { exp: Date.now() + (soldOut && !/used up/.test(soldOut) ? 2 : LISTINGS_CACHE_MIN) * 60000, data }, 400);
    res.json(data);
  } catch (e) {
    console.error(e);
    res.status(502).json({ error: e.message });
  }
});

// TCGplayer prices per printing (low / mid / high / market) and the TCGplayer product link,
// via pokemontcg.io. TCGplayer does not offer condition-level prices or sold sales through a free feed.
const PTCG_KEY = process.env.POKEMONTCG_API_KEY;
const NAME_SKIP = new Set(["psa", "bgs", "beckett", "cgc", "tag", "nm", "lp", "mp", "hp", "dmg", "near", "mint", "lightly", "moderately", "heavily", "played", "gem", "1st", "edition", "shadowless", "unlimited", "reverse", "foil", "graded", "raw", "base", "set"]);
const tcgCache = new Map();
app.get("/api/tcg", async (req, res) => {
  const base = String(req.query.q || "").trim().slice(0, 100);
  if (!base) return res.status(400).json({ error: "Missing q" });
  const pq = parseQuery(base);
  // the link searches for the card itself, without grade or condition words
  const DROP = new Set(["psa", "bgs", "beckett", "cgc", "tag", "nm", "lp", "mp", "hp", "dmg", "near", "mint", "lightly", "moderately", "heavily", "played", "gem", "graded", "raw", "ungraded"]);
  let afterGrader = false;
  const linkWords = pq.search.split(/\s+/).filter((w) => {
    const n = norm(w).replace(/[^a-z0-9.]/g, "");
    if (DROP.has(n)) return (afterGrader = ["psa", "bgs", "beckett", "cgc", "tag"].includes(n)), false;
    if (afterGrader && /^\d+(\.\d)?$/.test(n)) return (afterGrader = false), false;
    afterGrader = false;
    return true;
  });
  const searchUrl = "https://www.tcgplayer.com/search/pokemon/product?" + new URLSearchParams({ productLineName: "pokemon", view: "grid", q: linkWords.join(" ") });
  const hit = tcgCache.get(base);
  if (hit && hit.exp > Date.now()) return res.json(hit.data);
  const tokens = norm(pq.search.replace(/\d{1,3}\s*\/\s*\d{1,3}/, " ")).split(/\s+/).map((w) => w.replace(/[^a-z0-9]/g, "")).filter((w) => w && !STOP.has(w) && !NAME_SKIP.has(w) && !/^\d+$/.test(w));
  let ptcgErr = null;
  try {
    let cards = [];
    // try the whole name first, then drop words from the end until something matches
    try {
    for (let k = Math.min(tokens.length, 4); k >= 1 && !cards.length; k--) {
      const use = tokens.slice(0, k);
      const q = [`name:"${use.join(" ")}"`, ...(pq.num ? [`number:${pq.num.n}`] : [])].join(" ");
      // pokemontcg.io often answers 502/503/504 when it's busy, so try up to 3 times, asking for fewer cards each time
      let r;
      for (let tries = 0; tries < 3; tries++) {
        const size = String(Math.round((pq.num ? 80 : 250) / (tries + 1)));
        r = await fetch("https://api.pokemontcg.io/v2/cards?" + new URLSearchParams({ q, pageSize: size, orderBy: "set.releaseDate", select: "id,name,number,set,images,tcgplayer" }), {
          headers: PTCG_KEY ? { "X-Api-Key": PTCG_KEY } : {},
          signal: AbortSignal.timeout(20000),
        }).catch(() => null);
        if (r && (r.ok || r.status < 500)) break;
        await new Promise((ok) => setTimeout(ok, 800 * (tries + 1)));
      }
      if (!r) throw new Error("the card price service didn't answer, try again in a minute");
      if (!r.ok) throw new Error(r.status >= 500 ? `the card price service is having trouble (${r.status}), try again in a minute` : `price service returned ${r.status}`);
      const got = (await r.json()).data || [];
      // keep cards whose name contains every searched word (the service also returns partial matches)
      cards = got.filter((c) => {
        const w = norm(c.name).replace(/[^a-z0-9 ]/g, " ").split(/\s+/);
        return use.every((t) => w.includes(t));
      });
    }
    } catch (e) { ptcgErr = e; cards = []; console.error("tcg search (pokemontcg.io):", e.message); }
    // pokemontcg.io is often slow or down, and it misses some cards: then use TCGplayer's own search instead
    if (!cards.length) {
      const tq = linkWords.join(" ").trim() || pq.search;
      let tc = [];
      try { tc = await tcgScan(pq.num ? `${tq.replace(/\d{1,3}\s*\/\s*\d{1,3}/, " ").trim()} ${pq.num.n}${pq.num.d ? "/" + pq.num.d : ""}` : tq); } catch (e) { console.error("tcg search (TCGplayer):", e.message); }
      if (!tc.length && pq.num) try { tc = await tcgScan(tq.replace(/\d{1,3}\s*\/\s*\d{1,3}/, " ").trim()); } catch {}
      if (!tc.length && ptcgErr) throw ptcgErr;
      const data = {
        searchUrl, source: "tcgplayer",
        cards: tc.slice(0, 12).map((c) => ({
          id: c.id, name: c.name, number: c.number, set: c.set, printedTotal: c.printedTotal, year: 0,
          exact: !!(pq.num && String(+c.number) === pq.num.n && (!pq.num.d || String(c.printedTotal) === pq.num.d)),
          finishes: [], image: c.image, tcgUrl: `https://www.tcgplayer.com/product/${c.tcgId}`, tcgId: c.tcgId, updated: null, prices: {},
        })).sort((x, y) => Number(y.exact) - Number(x.exact)),
      };
      if (data.cards.length) keep(tcgCache, base, { exp: Date.now() + 3600e3, data }, 500);
      return res.json(data);
    }
    const finishesOf = (p) => [...new Set(Object.keys(p || {}).map((k) => (/reverse/i.test(k) ? "reverse" : /normal/i.test(k) ? "nonholo" : "holo")))];
    const list = cards
      .map((c) => ({
        id: c.id, name: c.name, number: c.number, set: c.set?.name, setId: c.set?.id, printedTotal: c.set?.printedTotal,
        released: c.set?.releaseDate, year: Number(String(c.set?.releaseDate || "").slice(0, 4)) || 0,
        exact: !!(pq.num && String(c.set?.printedTotal) === pq.num.d && String(+c.number) === pq.num.n),
        finishes: finishesOf(c.tcgplayer?.prices),
        image: c.images?.small, tcgUrl: c.tcgplayer?.url, updated: c.tcgplayer?.updatedAt, prices: c.tcgplayer?.prices || {},
      }))
      .sort((x, y) => Number(y.exact) - Number(x.exact) || x.year - y.year);
    // full price details only for the first few cards, to keep the response small
    const data = { searchUrl, cards: list.map((c, i) => (i < 8 ? c : { ...c, image: undefined, tcgUrl: undefined, updated: undefined, prices: {} })) };
    keep(tcgCache, base, { exp: Date.now() + 3600e3, data }, 500);
    res.json(data);
  } catch (e) {
    console.error(e);
    res.status(502).json({ error: e.message, searchUrl });
  }
});

// Card scanner: the phone reads the card's name and number from a photo; this finds the matching cards on
// pokemontcg.io. The number with its set size (e.g. 199/165) usually pins the card down by itself.
const scanCache = new Map();
let ptcgOff = 0; // after it fails to answer, scans leave it alone for 10 minutes instead of each waiting for it
async function ptcg(q, size) {
  if (Date.now() < ptcgOff) throw new Error("the card lookup service isn't answering right now");
  for (let tries = 0; tries < 2; tries++) {
    const r = await fetch("https://api.pokemontcg.io/v2/cards?" + new URLSearchParams({ q, pageSize: String(size), orderBy: "-set.releaseDate", select: "id,name,number,set,images,tcgplayer,rarity" }), {
      headers: PTCG_KEY ? { "X-Api-Key": PTCG_KEY } : {}, signal: AbortSignal.timeout(12000) }).catch(() => null);
    if (r && r.ok) return (await r.json()).data || [];
    if (r && r.status < 500) throw new Error("card lookup returned " + r.status);
    await new Promise((ok) => setTimeout(ok, 700 * (tries + 1)));
  }
  ptcgOff = Date.now() + 10 * 60e3;
  throw new Error("the card lookup service didn't answer, try again in a minute");
}
// Second source for the scanner: TCGplayer's own search, which finds "49/82"-style numbers directly and covers more
// cards (Japanese included). Matches carry their TCGplayer product id, so prices are exact.
// sealed products (booster boxes, Elite Trainer Boxes, bundles, tins, packs...) are left out unless opts.sealed is set
const SEALED_RE = /\b(code card|booster|box|bundle|tin|deck|pack|blister|elite trainer|collection|case|display|premium|binder|portfolio|sleeves?|build & battle|stadium)\b/i;
async function tcgScan(q, opts = {}) {
  const j = await tpPost("https://mp-search-api.tcgplayer.com/v1/search/request?" + new URLSearchParams({ q: q.slice(0, 120), isList: "false" }), {
    algorithm: "sales_synonym_v2", from: opts.from || 0, size: opts.size || 24,
    filters: { term: { productLineName: opts.lines || ["pokemon", "pokemon-japan"], ...(opts.sets ? { setName: opts.sets } : {}) }, range: {}, match: {} },
    listingSearch: { context: { cart: {} }, filters: { term: { sellerStatus: "Live", channelId: 0 }, range: { quantity: { gte: 1 } }, exclude: { channelExclusion: 0 } } },
    context: { cart: {}, shippingCountry: "US", userProfile: {} }, settings: { useFuzzySearch: true, didYouMean: {} }, sort: {},
  });
  if (opts.raw) opts.raw.n = (((j.results || [])[0] || {}).results || []).length;
  // a Deck Exclusive card (said in its name, like "Pikachu (Deck Exclusive)", its set, like TCGplayer's "Deck Exclusives",
  // or its rarity) is a single card: the word "deck" in it doesn't make it a sealed deck
  const deckX = (r) => /deck[\s-]*exclusive/i.test([r.productName, r.setName, r.rarity, r.customAttributes?.rarityDbName].join(" "));
  const isSealed = (r) => !deckX(r) && (/sealed/i.test(r.productTypeName || "") || (!r.customAttributes?.number && SEALED_RE.test(r.productName || "")));
  return (((j.results || [])[0] || {}).results || []).filter((r) => r.productId && (opts.sealed || deckX(r) || (!/sealed/i.test(r.productTypeName || "") && !/\b(code card|booster|box|bundle|tin|deck|pack|blister)\b/i.test(r.productName || "")))).map((r) => {
    const id = String(Math.round(Number(r.productId))), sealed = isSealed(r), raw = sealed ? "" : String(r.customAttributes?.number || (/\s-\s([\w/]+)$/.exec(r.productName || "") || [])[1] || "");
    const [num, tot] = raw.split("/");
    return { raw, sealed, rel: Date.parse(r.customAttributes?.releaseDate || "") || null, market: Number(r.marketPrice) > 0 ? Number(r.marketPrice) : null, jp: /japan/i.test(r.productLineName || ""), id: "tcg-" + id, tcgId: id, name: String(r.productName || "").replace(/\s-\s[\w/]+$/, "").trim(), number: num || "", set: r.setName || "", printedTotal: tot ? +tot || tot : null, year: null,
      image: `https://tcgplayer-cdn.tcgplayer.com/product/${id}_200w.jpg`, big: `https://tcgplayer-cdn.tcgplayer.com/product/${id}_400w.jpg`, rarity: r.rarity || r.customAttributes?.rarityDbName || "",
      // HP and attacks, when TCGplayer has them: big print on the card, so they tell cards apart when the number can't be read
      ...(opts.stats ? { hp: String(r.customAttributes?.hp || "").replace(/\D/g, ""), atk: norm([1, 2, 3, 4].map((i) => r.customAttributes?.["attack" + i] || "").join(" ")) } : {}),
      prints: ["Normal", "Holofoil", "Reverse Holofoil", "1st Edition", "1st Edition Holofoil", "Unlimited", "Unlimited Holofoil"] };
  });
}
// English WOTC-era sets by the number after the slash. On a vintage card that number names the set (or one of two),
// so a set guess that doesn't fit it is wrong: Dark Exeggutor 33/105 is Neo Destiny, not Team Rocket (82 cards), even
// though "Dark" Pokémon make a reader think Team Rocket. Only used for vintage cards: modern sets reuse these sizes.
const VINTAGE_TOTALS = { 102: ["Base Set"], 64: ["Jungle", "Neo Revelation"], 62: ["Fossil"], 130: ["Base Set 2"], 82: ["Team Rocket"],
  132: ["Gym Heroes", "Gym Challenge"], 111: ["Neo Genesis"], 75: ["Neo Discovery"], 105: ["Neo Destiny"], 110: ["Legendary Collection"],
  165: ["Expedition Base Set"], 147: ["Aquapolis"], 144: ["Skyridge"] };
const VINTAGE_SET_RE = /\b(base set|jungle|fossil|team rocket|gym (heroes|challenge)|neo (genesis|discovery|revelation|destiny)|legendary collection|expedition|aquapolis|skyridge)\b/i;
// the set to search for a card read as number/total: the guess when it fits the total, otherwise the only vintage set with
// that total (left as guessed when the card isn't vintage or the total fits two sets)
function fixSet(guess, d, year) {
  const sets = VINTAGE_TOTALS[+d]; guess = String(guess || "").trim();
  const yrs = String(year || "").match(/\b(19|20)\d\d\b/g) || [], vintage = (yrs.length && Math.max(...yrs.map(Number)) <= 2003) || VINTAGE_SET_RE.test(guess);
  if (!sets || !vintage) return guess;
  if (guess && sets.some((s) => sameWords(s, guess) >= 0.5 || norm(guess).includes(norm(s)))) return guess;
  return sets.length === 1 ? sets[0] : guess;
}
// a word read off the card matches a word of a card's name when it's the same, or off by one letter on a longer word:
// misprints on the card itself (Neo Destiny's "Dark Exeggcutor") or one letter misread. Words with digits must match exactly.
function nearWord(w, cw) {
  if (cw.includes(w)) return true;
  if (w.length < 6 || /\d/.test(w)) return false;
  return cw.some((x) => x.length >= 6 && !/\d/.test(x) && Math.abs(x.length - w.length) <= 1 && editDist(w, x) <= 1);
}
function editDist(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) { const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
  return prev[b.length];
}
// Finds candidate cards for a name and number: pokemontcg.io first, TCGplayer's search as a second source.
async function matchCards(name, n, d, opts = {}) {
  // one-letter words count too: the V in "Pikachu V" (or the trainer card N); dropping it made plain Pikachu match just as well
  const nn = /^\d+$/.test(n) ? String(+n) : n, words = norm(name).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  const errors = [];
  // pokemontcg.io and TCGplayer are asked at the same time: pokemontcg.io is often slow or down, and waiting
  // for it to fail first left only TCGplayer's fuzzy "did you mean" results (Houndour for Houndoom)
  const ptcgJob = opts.tcgOnly ? Promise.resolve([]) : (async () => {
    let cards = [];
    if (nn && d) cards = await ptcg(`number:${nn} set.printedTotal:${d}`, 30);
    if (!cards.length && nn && words.length) cards = await ptcg(`number:${nn} name:"${words[0]}*"`, 30);
    if (!cards.length && !(nn && d) && words.length) cards = await ptcg(`name:"${words.slice(0, 3).join(" ")}*"`, 40);
    if (!cards.length && nn && /[a-z]/i.test(nn)) cards = await ptcg(`number:${nn}`, 30);
    return cards;
  })().catch((e) => { errors.push("pokemontcg.io: " + e.message); return []; });
  const nm = words.slice(0, 3).join(" ");
  // three searches: name with number, name with set, and the name alone (TCGplayer's search sometimes drops the right card when the number is included)
  const tq = [...new Map([opts.tcgQuery || (nn && d ? `${nm} ${nn}/${d}` : nn ? `${nm} ${nn}` : ""), nm && opts.setName ? `${nm} ${opts.setName}` : nm && nn ? `${nm} ${nn}` : "", nm]
    .map((q) => String(q || "").trim()).filter(Boolean).map((q) => [q.toLowerCase(), q])).values()];
  const tcgJob = Promise.all(tq.map((q) => tcgScan(q, { stats: opts.deep, ...(opts.lines ? { lines: opts.lines } : {}) }).catch((e) => { errors.push("TCGplayer: " + e.message); return []; })));
  const cards = await ptcgJob;
  let list = cards.map((c) => ({
    id: c.id, name: c.name, number: c.number, set: c.set?.name, printedTotal: c.set?.printedTotal, year: Number(String(c.set?.releaseDate || "").slice(0, 4)) || null,
    image: c.images?.small, big: c.images?.large, rarity: c.rarity || "", tcgId: null,
    prints: Object.keys(c.tcgplayer?.prices || {}).map((k) => ({ normal: "Normal", holofoil: "Holofoil", reverseHolofoil: "Reverse Holofoil", "1stEditionHolofoil": "1st Edition Holofoil", "1stEditionNormal": "1st Edition", unlimitedHolofoil: "Unlimited Holofoil" }[k] || k)),
  }));
  // TCGplayer's results are used when pokemontcg.io found nothing, or when the printing matters (1st Edition,
  // Shadowless, Japanese, stamps): TCGplayer lists those as separate products
  const tcg = (await tcgJob).flat();
  const fullName = (c) => { const cw = norm(c.name).replace(/[^a-z0-9 ]/g, " ").split(/\s+/); return words.length && words.every((w) => nearWord(w, cw)); };
  const seen = new Set(list.map((c) => (c.name + "|" + c.set + "|" + c.number).toLowerCase()));
  const add = (arr) => { for (const c of arr) { const k = (c.name + "|" + c.set + "|" + c.number).toLowerCase(); if (!seen.has(k)) { seen.add(k); list.push(c); } } };
  if (!list.length || opts.alsoTcg || !list.some(fullName)) add(tcg);
  // Deep search. pokemontcg.io (the source that looks cards up by number) is often down, and TCGplayer's search
  // ignores "134/214" and returns the 24 best-selling cards with that name: Jigglypuff 134/214 from Lost Thunder never
  // showed up. So when no card with the read or typed number came back, TCGplayer is asked again: the name with the
  // set (when the set is known), and the name alone, several pages deep, so every printing of that card is there to rank.
  const cnum = (c) => String(c.number || "").toLowerCase().replace(/^0+(?=\d)/, "");
  // found already: the right number, the right set total (when read) and the whole name. Only the number and the first
  // word wasn't enough: Dark Dragonair 33/82 counted as finding Dark Exeggutor 33/105, so the deep search never ran.
  const tot = (c) => String(c.printedTotal || "").replace(/^0+(?=\d)/, "");
  const numHit = (c) => nn && cnum(c) === nn.toLowerCase() && (!d || !tot(c) || tot(c) === String(+d || d)) && (!words.length || fullName(c));
  if ((nn || opts.deep) && nm && !list.some(numHit)) {
    const lines = opts.lines || (opts.jp ? undefined : ["pokemon"]), jobs = [];
    // pages of 50; if TCGplayer won't give 50 at once, the same range in two pages of 25
    const page = (q, from) => tcgScan(q, { from, size: 50, lines, stats: opts.deep }).catch(() => Promise.all([tcgScan(q, { from, size: 25, lines, stats: opts.deep }), tcgScan(q, { from: from + 25, size: 25, lines, stats: opts.deep })]).then((x) => x.flat()));
    if (opts.setName) jobs.push(page(`${words[0]} ${String(opts.setName).replace(/&/g, " ")}`, 0));
    for (let p = 0; p < 4; p++) jobs.push(page(nm, p * 50));
    const more = (await Promise.all(jobs.map((j) => j.catch((e) => { errors.push("TCGplayer: " + e.message); return []; })))).flat();
    // only cards with the right number are worth adding from this deep a search (the rest is noise)
    // (a scan keeps every card with that name: the number may be unread or misread, and the artwork then decides)
    add(more.filter((c) => (nn && cnum(c) === nn.toLowerCase()) || (opts.deep && fullName(c)) || (opts.setName && sameWords(opts.setName, c.set || "") >= 0.5)));
    // still no card with that number and total, on a vintage set: go through the whole set on TCGplayer (its biggest
    // is 165 cards) and keep the card with that number. Finds it however its name is spelled or misread.
    const vset = nn && d && (VINTAGE_TOTALS[+d] || []).find((s) => opts.setName && sameWords(s, opts.setName) >= 0.5);
    if (vset && !list.some(numHit)) {
      const slug = vset.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      const sweep = (await Promise.all([0, 50, 100, 150].map((from) => tcgScan(vset, { from, size: 50, lines: ["pokemon"], sets: [slug] })
        .catch(() => tcgScan(`${vset} ${nn}`, { from, size: 50, lines: ["pokemon"] }).catch(() => []))))).flat();
      add(sweep.filter((c) => cnum(c) === nn.toLowerCase() && sameWords(vset, c.set || "") >= 0.5 && (!tot(c) || tot(c) === String(+d))));
    }
  }
  if (list.length) errors.length = 0;
  return { list, errors, nn, words, numHit };
}
// "Charizard jp", "pikachu japanese", "mew (JP)": the language words come out of the search and pick Japanese cards
const JP_WORDS = /\(\s*(?:jp|jpn|japanese)\s*\)|\b(?:jp|jpn|japanese|japan)\b/gi;
const takeJp = (q) => { const jp = JP_WORDS.test(q); JP_WORDS.lastIndex = 0; return { q: jp ? q.replace(JP_WORDS, " ").replace(/\s+/g, " ").trim() : q, jp }; };
const scoreCard = (c, nn, d, words, extra) => {
  const cw = norm(c.name).replace(/[^a-z0-9 ]/g, " ").split(/\s+/), hit = words.filter((w) => nearWord(w, cw)).length;
  // the name matters most: a card with the right number but another name (Houndour 133 for Houndoom 133) ranks low
  let sc = hit * 2 + (words.length && hit === words.length ? 6 : 0) - (words.length && !hit ? 8 : 0);
  const cn = String(c.number || "").toLowerCase().replace(/^0+(?=\d)/, ""); if (nn && cn === nn.toLowerCase()) sc += 5; if (d && String(c.printedTotal) === d) sc += 5;
  // words in the card's name that weren't read count against it: "Mew" is Mew, not Mewtwo & Mew GX (words in brackets
  // on TCGplayer's names, like (Full Art), don't count)
  sc -= 1.5 * norm(String(c.name || "").replace(/\([^)]*\)/g, " ")).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w && !words.some((t) => nearWord(t, [w]))).length;
  return sc + (extra ? extra(c) : 0);
};
// Ranking for a search typed into the scan list by hand: what was typed comes first, in this order:
// 1. every typed word is in the card's name (Pikachu V, not plain Pikachu or Pikachu VMAX)
// 2. the typed number, then the typed set total
// 3. the name is exactly what was typed, with no extra words (Charizard before Charizard ex)
// Words in brackets on TCGplayer's names, like (Full Art) or (Shadowless), don't count as extra words.
// Typed words can also name the set ("Jigglypuff Lost Thunder"). hint: what the scan read (set, set total, language),
// used only to order cards that are equal on everything typed.
const scoreTyped = (c, nn, d, words, hint = {}) => {
  const core = norm(String(c.name || "").replace(/\([^)]*\)/g, " ")).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  const setW = norm(String(c.set || "")).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  const hit = words.filter((w) => nearWord(w, core) || setW.includes(w)).length, full = words.length > 0 && hit === words.length;
  const extra = core.filter((w) => !words.some((t) => nearWord(t, [w]))).length;
  let sc = words.length ? (full ? 1000 : hit * 100 - (hit ? 0 : 2000)) : 0;
  const cn = String(c.number || "").toLowerCase().replace(/^0+(?=\d)/, "");
  const numOk = !nn || cn === nn.toLowerCase();
  if (nn) sc += numOk ? 500 : -50;
  // the set total only counts alongside the right number (a different card from the same set isn't closer)
  if (d && numOk) sc += String(c.printedTotal || "").replace(/^0+(?=\d)/, "") === d ? 200 : 0;
  sc += full && !extra ? 80 : -10 * extra;
  if (hint.set) sc += Math.round(sameWords(hint.set, c.set || "") * 60);
  if (hint.total && !d) sc += String(c.printedTotal || "").replace(/^0+(?=\d)/, "") === hint.total ? 40 : 0;
  if (!hint.jp && c.jp) sc -= 40; // a Japanese printing only when the card was read as Japanese
  return sc;
};
// Search bar suggestions: TCGplayer's matches for what's typed, one row per printing with its Near Mint market price.
// Printing prices come from each card's price history (remembered 24 hours), looked up for the top few cards only.
const sugCache = new Map();
// Refine options from the search box: type (cards / sealed), lang (en / jp), set, rarity, print, stype (kind of sealed product)
const STYPE = { box: [/booster box/i, "booster box"], etb: [/elite trainer box/i, "elite trainer box"], bundle: [/bundle/i, "booster bundle"], tin: [/\btins?\b/i, "tin"],
  collection: [/collection|premium|super premium/i, "collection"], pack: [/\bpacks?\b|blister|sleeved/i, "booster pack"], case: [/\bcase\b/i, "case"] };
// every printing of a card name with a given number (and set total, when typed), from up to 200 TCGplayer results for the name
const numCache = new Map();
async function sugByNumber(name, num, tot, lines) {
  const key = [name.toLowerCase(), num.toLowerCase(), tot || "", (lines || []).join()].join("|"), hit = numCache.get(key);
  if (hit && hit.exp > Date.now()) return hit.list;
  const z = (v) => String(v || "").toLowerCase().replace(/^([a-z]*)0+(?=\d)/, "$1"), want = z(num), wantT = tot ? z(tot) : "";
  // pages of 50; if TCGplayer won't give 50 at once, the same range in two pages of 25
  const pages = await Promise.all([0, 50, 100, 150].map((from) => tcgScan(name, { from, size: 50, lines }).catch(() => Promise.all([tcgScan(name, { from, size: 25, lines }), tcgScan(name, { from: from + 25, size: 25, lines })]).then((x) => x.flat()).catch(() => []))));
  // exact number first, then numbers that start with what was typed (a number half read off a photo: 8 → 85, 8x), then
  // numbers that contain it (85 → 185); the set total works the same way. Close matches come after every exact one.
  const rank = (c) => {
    const n = z(c.number), t = z(c.printedTotal), tOk = !wantT ? 0 : t === wantT ? 0 : t.startsWith(wantT) ? 1 : -1;
    if (tOk < 0 || !n) return -1;
    return (n === want ? 0 : n.startsWith(want) ? 2 : n.includes(want) ? 4 : -1) + (tOk && n === want ? 1 : 0) + (tOk && n !== want ? 1 : 0);
  };
  const seen = new Set(), hits = [];
  for (const c of pages.flat()) { if (seen.has(c.tcgId)) continue; const r = rank(c); if (r >= 0) { seen.add(c.tcgId); hits.push([r, c]); } }
  hits.sort((a, b) => a[0] - b[0] || (+z(a[1].number) || 0) - (+z(b[1].number) || 0));
  const list = hits.filter(([r]) => r <= 1).map(([, c]) => c).concat(hits.filter(([r]) => r > 1).slice(0, 40).map(([, c]) => ({ ...c, near: true })));
  numCache.set(key, { exp: Date.now() + 6 * 3600e3, list }); if (numCache.size > 2000) numCache.delete(numCache.keys().next().value);
  return list;
}
// "Charizard 1st", "pikachu reverse holo", "blastoise 1st ed holo": TCGplayer's product names never carry the printing
// (it's a variant of the product), so these words come out of the search and pick the printings shown instead
const PRINT_WORDS = [
  ["first", /\b(?:1st|first)(?:\s*ed(?:ition|\.)?)?(?=\s|$)/gi],
  ["unl", /\bunlimited\b/gi],
  ["rev", /\b(?:reverse|rev)(?:\s*holo(?:foil|graphic)?)?(?=\s|$)/gi],
  ["non", /\bnon[\s-]?holo(?:foil)?\b/gi],
  ["holo", /\bholo(?:foil|graphic)?\b/gi],
];
const takePrint = (q) => {
  const f = {};
  for (const [k, re] of PRINT_WORDS) { if (re.test(q)) { f[k] = true; re.lastIndex = 0; q = q.replace(re, " "); } re.lastIndex = 0; }
  q = q.replace(/\s+/g, " ").trim();
  let prints = null;
  if (f.rev) prints = ["reverse holofoil"];
  else if (f.first) prints = f.holo ? ["1st edition holofoil"] : f.non ? ["1st edition"] : ["1st edition", "1st edition holofoil"];
  else if (f.unl) prints = f.holo ? ["unlimited holofoil"] : f.non ? ["unlimited"] : ["unlimited", "unlimited holofoil"];
  else if (f.non) prints = ["normal", "1st edition", "unlimited"];
  else if (f.holo) prints = ["holofoil", "1st edition holofoil", "unlimited holofoil"];
  return { q, prints };
};
// Half-typed searches with more than one word ("azum neo", "chariz base", "azumarill gene"). TCGplayer's search finishes
// a half-typed word only when it's the whole search; next to another word it finds nothing, or unrelated cards. So each
// word is searched alone, the names and sets that come back show what it could be the start of (azum → Azumarill), and
// the search is run again with the finished words. Only cards where every typed word starts a word of the card are kept.
const sugWords = (t) => norm(t).split(/[^a-z0-9]+/).filter(Boolean);
const sugHay = (c) => sugWords([c.name, c.set, c.rarity].join(" "));
const sugNum = (v) => String(v || "").toLowerCase().replace(/^([a-z]*)0+(?=\d)/, "$1");
// does every typed word start a word of the card's name, set or rarity? A typed number can be the card's number instead.
function sugMatches(c, toks) {
  const hay = sugHay(c), n = sugNum(c.number), raw = String(c.raw || "").split("/").map(sugNum).join("/");
  return toks.every((t) => hay.some((h) => h.startsWith(t)) || (/\d/.test(t) && (t.includes("/") ? raw.startsWith(t) : !!n && n.startsWith(sugNum(t)))));
}
// the words typed, with "#085" and "85/202" kept as card numbers
const sugToks = (q) => q.split(/\s+/).flatMap((w) => { const m = /^#?([a-z]{0,4}\d{1,4}[a-z]?)(?:\/([a-z]{0,4}\d{1,4}))?$/i.exec(w); return m ? [m[2] ? sugNum(m[1]) + "/" + sugNum(m[2]) : m[1].toLowerCase()] : sugWords(w); });
const partWordCache = new Map(), partCache = new Map();
async function sugPartial(q, { key, lines, sealed, setName, fits }) {
  const hit = partCache.get(key); if (hit && hit.exp > Date.now()) return hit.list;
  const toks = sugToks(q), words = [...new Set(toks.filter((t) => t.length > 2 && !/\d/.test(t)))].sort((a, b) => b.length - a.length).slice(0, 3);
  if (!words.length || toks.length < 2) return [];
  let failed = false;
  const scan = (text, from = 0) => tcgScan(text, { from, size: 50, lines, sealed }).catch(() => tcgScan(text, { from, size: 24, lines, sealed })).catch(() => { failed = true; return []; });
  const scanWord = async (w, from = 0) => {
    const k = [w, from, (lines || []).join(), sealed].join("|"), h = partWordCache.get(k);
    if (h && h.exp > Date.now()) return h.list;
    const list = await scan(w, from);
    if (list.length) { partWordCache.set(k, { exp: Date.now() + 6 * 3600e3, list }); if (partWordCache.size > 500) partWordCache.delete(partWordCache.keys().next().value); }
    return list;
  };
  const alone = await Promise.all(words.map((w) => scanWord(w))), pool = alone.flat();
  // what each word could be the start of, the most common first; a word that's already whole stays as typed
  const ends = new Map(words.map((w) => {
    const n = new Map(); let whole = false;
    for (const c of pool) for (const h of new Set(sugHay(c))) if (h === w) whole = true; else if (h.startsWith(w)) n.set(h, (n.get(h) || 0) + 1);
    return [w, whole || !n.size ? [w] : [...n].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([h]) => h)];
  }));
  let combos = [[]];
  for (const t of toks) combos = combos.flatMap((c) => (ends.get(t) || [t]).map((e) => [...c, e]));
  const full = combos.map((c) => c.filter((t) => !/^[a-z]{0,4}\d+[a-z]?(\/\w+)?$/.test(t)).join(" ")).filter((t) => t && t !== toks.join(" "));
  const again = await Promise.all([...new Set(full)].slice(0, 6).map((t) => scan(setName && !t.includes(setName) ? `${t} ${setName}` : t)));
  const pick = (cards) => { const seen = new Set(); return cards.filter((c) => !seen.has(c.tcgId) && seen.add(c.tcgId) && fits(c) && sugMatches(c, toks)); };
  let list = pick([...again.flat(), ...pool]);
  // still nothing: look deeper through the cards of the longest word
  if (!list.length) list = pick((await Promise.all([50, 100, 150].map((from) => scanWord(words[0], from)))).flat());
  // cards before sealed products (unless a sealed product was typed), then cards whose name has more of the typed words
  const wantSealed = SEALED_RE.test(q), inName = (c) => { const nw = sugWords(c.name); return toks.filter((t) => nw.some((h) => h.startsWith(t))).length; };
  list = list.map((c, i) => [c, i, c.sealed && !wantSealed ? 1 : 0, inName(c)]).sort((a, b) => a[2] - b[2] || b[3] - a[3] || a[1] - b[1]).map(([c]) => c).slice(0, 120);
  if (failed && !list.length) throw new Error("TCGplayer didn't answer");
  if (!failed) { partCache.set(key, { exp: Date.now() + 6 * 3600e3, list }); if (partCache.size > 1000) partCache.delete(partCache.keys().next().value); }
  return list;
}
// Sort (next to Refine in the search bar): the order the results are listed in. Best match is TCGplayer's own order.
// For any other order the matches are gathered first (up to 200 while typing, 500 on the results page), then sorted, so
// the order holds for the whole list and not just the page on screen.
const SUG_SORTS = ["price", "pricelow", "new", "old", "name"];
const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" }).compare;
function sugCmp(sort, list) {
  // cards without a price go last either way, and close-number matches stay under the exact ones
  const price = (c) => ("nm" in c ? c.nm : c.market) ?? null, id = (c) => +c.tcgId || 0;
  // a card with no release date takes its set's (from another card of the set); still none: it goes last. Only when no card
  // has a date does TCGplayer's product number stand in (it counts up as products are added, but old Japanese cards were
  // added late, so it can't be mixed with real dates)
  const setRel = new Map(); for (const c of list) if (c.rel && !setRel.has(c.set)) setRel.set(c.set, c.rel);
  const rel = (c) => c.rel || setRel.get(c.set) || null;
  const f = { price: (a, b) => nulls(price(a), price(b)) ?? price(b) - price(a), pricelow: (a, b) => nulls(price(a), price(b)) ?? price(a) - price(b),
    new: (a, b) => (nulls(rel(a), rel(b)) ?? rel(b) - rel(a)) || id(b) - id(a), old: (a, b) => (nulls(rel(a), rel(b)) ?? rel(a) - rel(b)) || id(a) - id(b),
    name: (a, b) => byName(a.name, b.name) || byName(a.set || "", b.set || "") }[sort];
  const nulls = (x, y) => (x == null || y == null ? (x == null ? 1 : 0) - (y == null ? 1 : 0) : null);
  return (a, b) => (a.near ? 1 : 0) - (b.near ? 1 : 0) || f(a, b);
}
// one row per printing of each card, with its Near Mint market price (the card's overall price past the first `priced`)
async function sugRows(prods, priced) {
  const ORDER = ["normal", "holofoil", "reverse holofoil", "1st edition", "1st edition holofoil", "unlimited", "unlimited holofoil"];
  const rank = (p) => { const i = ORDER.indexOf(p.toLowerCase()); return i < 0 ? 99 : i; };
  // price histories, together, giving up after 6 seconds (the card's overall price is used instead)
  const hist = await Promise.all(prods.map((c, i) => i < priced ? Promise.race([tpLatest(c.tcgId).catch(() => null), new Promise((ok) => setTimeout(() => ok(null), 6000))]) : null));
  const items = [];
  prods.forEach((c, i) => {
    const base = { ...(c.near ? { near: true } : {}), tcgId: c.tcgId, name: c.name, numberText: c.raw || "", number: c.number, printedTotal: c.printedTotal, set: c.set, image: c.image, rarity: c.rarity, jp: c.jp, ...(c.sealed ? { sealed: true } : {}) };
    // sealed products have no condition on TCGplayer (they're listed as unopened)
    const rows = (hist[i] || []).filter((r) => (c.sealed ? !r.cond || r.cond === "Near Mint" : r.cond === "Near Mint") && (!r.lang || (c.jp ? /japan/i.test(r.lang) : /english/i.test(r.lang))));
    const byPrint = new Map(); for (const r of rows) if (!byPrint.has(r.print) || r.t > byPrint.get(r.print).t) byPrint.set(r.print, r);
    const prints = [...byPrint.values()].sort((a, b) => rank(a.print) - rank(b.print));
    if (prints.length) for (const r of prints) items.push({ ...base, print: r.print, nm: r.m });
    else items.push({ ...base, print: "", nm: c.market, overall: true });
  });
  return items;
}
// every match for a search, for sorting: { cards, capped } (capped: TCGplayer had more than were read)
const sugPoolCache = new Map();
async function sugPool(key, deep, { q, sq, R, DX, lines, fits, isDx }) {
  for (const d of deep ? [1] : [1, 0]) { const hit = sugPoolCache.get(d + "|" + key); if (hit && hit.exp > Date.now()) return hit.val; }
  const sealed = !DX && R.type !== "cards", sets = DX ? { sets: ["deck-exclusives"] } : {};
  let failed = 0, lastErr = null, full = false;
  const read = async (from, size) => { const raw = {}, list = await tcgScan(sq, { sealed, lines, ...sets, from, size, raw }); return { list, n: raw.n }; };
  // pages of 50; if TCGplayer won't give 50 at once, the same range in two pages of 25
  const page = (from) => read(from, 50).catch(async () => { const [a, b] = await Promise.all([read(from, 25), read(from + 25, 25)]); return { list: [...a.list, ...b.list], n: a.n + b.n }; })
    .catch((e) => { failed++; lastErr = e; return { list: [], n: 0 }; });
  const nm = /^(.*[a-z].*?)\s+#?([a-z]{0,4}\d{1,4}[a-z]?)(?:\s*\/\s*([a-z]{0,4}\d{1,4}))?$/i.exec(q);
  const numJob = nm && R.type !== "sealed" ? sugByNumber(nm[1].trim(), nm[2], nm[3], lines).catch(() => []) : [];
  const dxJob = !DX && !nm && R.type !== "sealed" ? tcgScan(q, { sealed: false, lines: ["pokemon"], sets: ["deck-exclusives"], size: 24 }).then((a) => a.filter(isDx)).catch(() => []) : [];
  let pages = await Promise.all([0, 50, 100, 150].map(page));
  full = pages[3].n >= 50;
  if (deep && full) { const rest = await Promise.all([200, 250, 300, 350, 400, 450].map(page)); full = rest[5].n >= 50; pages = [...pages, ...rest]; }
  const toks = sugToks(q), seen = new Set(), once = (l) => l.filter((c) => fits(c) && !seen.has(c.tcgId) && seen.add(c.tcgId));
  // TCGplayer also returns loosely related cards at the end of a search; sorted, they could land on top, so only cards
  // that have every word typed are kept (all of them when none does)
  const all = pages.flatMap((p) => p.list).filter((c) => !DX || isDx(c));
  let cards = once([...(await numJob), ...[...all, ...(await dxJob)].filter((c) => DX || sugMatches(c, toks))]);
  if (!cards.length && !DX && toks.length > 1) cards = once(await sugPartial(q, { key: [q.toLowerCase(), R.type, R.lang, R.set, R.rarity, R.stype].join("|"), lines, sealed, setName: R.set, fits }).catch(() => []));
  if (!cards.length && DX) cards = once((await tcgScan(sq, { sealed: false, lines, size: 48 }).catch(() => [])).filter(isDx));
  if (!cards.length) cards = once(all);
  if (!cards.length && failed) throw lastErr;
  const val = { cards, capped: full };
  if (!failed && cards.length) keep(sugPoolCache, (deep ? 1 : 0) + "|" + key, { exp: Date.now() + 6 * 3600e3, val }, 300);
  return val;
}
// One page of sorted results. Cards are put in order by their overall price, then opened into printings a dozen at a
// time; a printing is listed once no card still to come could go before it, so a card's dear Reverse Holofoil doesn't
// sit next to its cheap Normal. Two things keep a dear printing of a cheap card from turning up late: the lookups run a
// dozen cards ahead of the list, and cards from the old sets (where 1st Edition and Reverse Holofoil can be worth many
// times the card's overall price) are looked up first.
const sugSorted = new Map();
async function sugSortedPage(key, sort, deep, p, wantP, ctx) {
  const k = [sort, deep ? 1 : 0, key].join("|");
  let st = sugSorted.get(k);
  if (!st || st.exp < Date.now()) {
    const { cards, capped } = await sugPool(key, deep, ctx), cmp = sugCmp(sort, cards);
    st = keep(sugSorted, k, { exp: Date.now() + 3600e3, cards: [...cards].sort(cmp), cmp, capped, total: cards.length, early: sort.startsWith("price"), at: 0, wait: [], pages: [], busy: Promise.resolve() }, 300);
  }
  const open = async (part) => { const rows = await sugRows(part, part.length); return wantP ? rows.filter((x) => wantP.includes(String(x.print || "").toLowerCase())) : rows; };
  const fill = async () => {
    if (st.early) {
      const old = new Set(st.cards.filter((c) => !c.sealed && VINTAGE_SET_RE.test(c.set)).sort((a, b) => (b.market || 0) - (a.market || 0)).slice(0, 36));
      const ahead = [...old, ...st.cards.filter((c) => !old.has(c)).slice(0, 12)], got = new Set(ahead);
      const rows = []; for (let i = 0; i < ahead.length; i += 24) rows.push(...await open(ahead.slice(i, i + 24)));
      st.wait = rows.sort(st.cmp); st.cards = st.cards.filter((c) => !got.has(c)); st.early = false;
    }
    while (st.pages.length <= p && (st.at < st.cards.length || st.wait.length)) {
      const out = [];
      for (let n = 0; n < (wantP ? 8 : 4) && out.length < 12 && (st.at < st.cards.length || st.wait.length); n++) {
        // what's next before this dozen: rows up to there can go out, this dozen stays as the look-ahead
        const part = st.cards.slice(st.at, st.at + 12), next = part[0], rows = await open(part); st.at += part.length;
        if (!sort.startsWith("price")) { out.push(...rows); continue; }
        st.wait = [...st.wait, ...rows].sort(st.cmp);
        while (st.wait.length && (!next || st.cmp(st.wait[0], next) <= 0)) out.push(st.wait.shift());
      }
      st.pages.push(out);
    }
  };
  st.busy = st.busy.then(fill, fill); await st.busy;
  return { items: st.pages[p] || [], more: p + 1 < st.pages.length || st.at < st.cards.length || st.wait.length > 0, page: p, sort, ...(st.capped ? { capped: st.total } : {}) };
}
app.get("/api/suggest", async (req, res) => {
  const sort = SUG_SORTS.includes(req.query.sort) ? req.query.sort : "";
  const rawQ = String(req.query.q || "").replace(/\s+/g, " ").trim().slice(0, 80);
  // Chinese cards (the Refine language, a Chinese name, or "chinese"/"(CN)" in the search) come from TCGdex instead
  if (req.query.lang === "cn" || cnIntent(rawQ)) {
    if (+req.query.page > 0) return res.json({ items: [], more: false, page: +req.query.page });
    try { const items = await cnSearch(rawQ);
      // Chinese cards have no price or release date until they're opened, so only the name order applies
      if (sort === "name") items.sort((a, b) => byName(a.name, b.name) || byName(a.number, b.number));
      return res.json({ items, more: false, page: 0, cn: true }); } catch (e) { return res.status(502).json({ error: "The Chinese card list didn't answer. Try again in a minute." }); }
  }
  const tj = takeJp(rawQ), tp = takePrint(tj.q);
  // "deck exclusive(s)" typed: only TCGplayer's Deck Exclusives set (its cards are named like "Entei (SM Lost Thunder)",
  // so the words "deck exclusive" match nothing in the name and only pull up decks)
  const DX = /\bdeck[\s-]*exclusives?\b/i.test(tp.q), q = (DX ? tp.q.replace(/\bdeck[\s-]*exclusives?\b/gi, " ").replace(/\s+/g, " ").trim() : tp.q).slice(0, 80);
  if (q.length < 3) return res.json({ items: [] });
  const R = { type: ["cards", "sealed"].includes(req.query.type) ? req.query.type : "", lang: ["en", "jp"].includes(req.query.lang) ? req.query.lang : tj.jp ? "jp" : "",
    set: norm(String(req.query.set || "").slice(0, 60)).trim(), rarity: String(req.query.rarity || "").toLowerCase().slice(0, 40).trim(),
    print: String(req.query.print || "").toLowerCase().slice(0, 30).trim() || (tp.prints || []).join(","), stype: STYPE[req.query.stype] ? req.query.stype : "" };
  if (R.stype) R.type = "sealed";
  // pages of 12 TCGplayer results: the list loads the next page as you scroll
  const page0 = Math.max(0, Math.min(40, Math.floor(+req.query.page || 0))), PER = 12;
  const wantP = R.print ? R.print.split(",") : null;
  // the kind of sealed product is added to the search when it isn't in it already, so TCGplayer returns those first
  const sq = R.stype && !STYPE[R.stype][0].test(q) ? `${q} ${STYPE[R.stype][1]}` : R.set && !norm(q).includes(R.set) ? `${q} ${R.set}` : q;
  const fits = (c) => (R.type !== "cards" || !c.sealed) && (R.type !== "sealed" || c.sealed) && (!R.lang || (R.lang === "jp" ? c.jp : !c.jp)) &&
    (!R.set || norm(c.set).includes(R.set)) && (!R.rarity || String(c.rarity || "").toLowerCase() === R.rarity) && (!R.stype || STYPE[R.stype][0].test(c.name));
  const lines = R.lang === "en" ? ["pokemon"] : R.lang === "jp" ? ["pokemon-japan"] : undefined;
  const isDx = (c) => /deck[\s-]*exclusive/i.test(c.name + " " + c.set + " " + c.rarity);
  if (sort) {
    const key = [q.toLowerCase(), R.type, R.lang, R.set, R.rarity, R.print, R.stype, DX ? "dx" : ""].join("|");
    try { return res.json(await sugSortedPage(key, sort, req.query.deep === "1", Math.max(0, Math.min(150, Math.floor(+req.query.page || 0))), wantP, { q, sq, R, DX, lines, fits, isDx })); }
    catch (e) { return res.status(502).json({ error: e.message }); }
  }
  // a wanted printing (Refine, or "1st"/"reverse holo" typed) can be missing from a whole page of results (1st Edition
  // cards are a few old ones among many newer), so up to 4 pages are read until one has a match
  const run = async (p0) => {
  const key = [q.toLowerCase(), R.type, R.lang, R.set, R.rarity, R.print, R.stype, DX ? "dx" : "", p0].join("|"), hit = sugCache.get(key);
  if (hit && hit.exp > Date.now()) return hit.data;
  let page = p0 - 1, items = [], more = false, unsure = false; // unsure: the half-typed lookup didn't finish, so don't remember this answer
  for (let tries = 0; tries < (wantP ? 4 : 1); tries++) {
  page++;
  let prods; const raw = {};
  // a card number at the end ("Gengar 85", "gengar #085", "Gengar 85/202"): TCGplayer's search doesn't match 85 to
  // 085/202, so the name alone is searched several pages deep and the cards with that number come first
  const nm = /^(.*[a-z].*?)\s+#?([a-z]{0,4}\d{1,4}[a-z]?)(?:\s*\/\s*([a-z]{0,4}\d{1,4}))?$/i.exec(q);
  const numJob = nm && page === 0 && R.type !== "sealed" ? sugByNumber(nm[1].trim(), nm[2], nm[3], lines).catch(() => []) : Promise.resolve([]);
  // Deck Exclusive cards sell little, so a plain name search ranks them far down or leaves them out: the first page also
  // searches TCGplayer's Deck Exclusives set for the name and adds its cards whose name has every word typed
  const words = norm(nm ? nm[1] : q).split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !/^\d+$/.test(w));
  const dxJob = !DX && !nm && page === 0 && R.type !== "sealed" && words.length
    ? tcgScan(q, { sealed: false, lines: ["pokemon"], sets: ["deck-exclusives"], size: 24 }).then((a) => a.filter((c) => fits(c) && isDx(c) && words.every((w) => norm(c.name).includes(w)))).catch(() => [])
    : Promise.resolve([]);
  try { prods = (await tcgScan(sq, { sealed: !DX && R.type !== "cards", lines, ...(DX ? { sets: ["deck-exclusives"] } : {}), from: page * PER, size: PER, raw })).filter((c) => fits(c) && (!DX || isDx(c))); } catch (e) { if (!nm && !DX) throw e; prods = []; raw.n = 0; }
  // the set filter found nothing (or TCGplayer didn't take it): search the name and keep the cards marked Deck Exclusive
  if (DX && !prods.length && page === 0) { try { prods = (await tcgScan(sq, { sealed: false, lines, size: 48 })).filter((c) => fits(c) && isDx(c)); } catch {} raw.n = 0; }
  { const byNum = (await numJob).filter(fits); if (byNum.length) { const ids = new Set(byNum.map((c) => c.tcgId)); prods = [...byNum, ...prods.filter((c) => !ids.has(c.tcgId))]; } }
  { const dx = await dxJob; if (dx.length) { const ids = new Set(prods.map((c) => c.tcgId)); const add = dx.filter((c) => !ids.has(c.tcgId)); prods = [...prods.slice(0, PER), ...add, ...prods.slice(PER)]; } }
  more = raw.n >= PER;
  // none of these cards has every word typed: one of the words is probably only half typed
  if (!DX) {
    const pk = [q.toLowerCase(), R.type, R.lang, R.set, R.rarity, R.stype].join("|"), toks = sugToks(q), wantSealed = R.type === "sealed" || SEALED_RE.test(q);
    const known = page > 0 ? partCache.get(pk)?.list : null;
    if (known?.length || (page === 0 && toks.length > 1 && !prods.some((c) => (!c.sealed || wantSealed) && sugMatches(c, toks)))) {
      const found = known || await Promise.race([sugPartial(q, { key: pk, lines, sealed: R.type !== "cards", setName: R.set, fits }).catch(() => null), new Promise((ok) => setTimeout(() => ok(null), 8000))]) || (unsure = true, []);
      if (found.length) { prods = found.slice(page * PER, (page + 1) * PER); more = found.length > (page + 1) * PER; }
    }
  }
  items = await sugRows(prods, PER);
  if (wantP) items = items.filter((x) => wantP.includes(String(x.print || "").toLowerCase()));
  if (items.length || !more) break;
  }
  const data = { items, more, page };
  if ((items.length || more) && !unsure) { sugCache.set(key, { exp: Date.now() + 6 * 3600e3, data }); if (sugCache.size > 3000) sugCache.delete(sugCache.keys().next().value); }
  return data;
  };
  let data; try { data = await run(page0); } catch (e) { return res.status(502).json({ error: e.message }); }
  // with a wanted printing ("1st", "reverse holo", Refine), TCGplayer having more results doesn't mean any of them is
  // that printing: look at the next pages now, and only offer Show more when they hold another match (that page is then
  // saved, so Show more opens it at once)
  if (wantP && data.more && data.items.length && !data.checked) {
    try { const nx = await run(data.page + 1); if (!nx.items.length) data.more = false; } catch {}
    data.checked = true;
  }
  res.json(data);
});

// The Shadowless (or regular Base Set) version of a Base Set card: TCGplayer lists them as separate products.
const editionCache = new Map();
app.get("/api/scan-edition", async (req, res) => {
  const name = String(req.query.name || "").replace(/\s+-\s+[\w/]+$/, "").replace(/["\\*:()]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  const n = String(+String(req.query.n || "").replace(/\D/g, "") || ""), d = String(req.query.d || "").replace(/\D/g, "").slice(0, 4) || "102";
  const want = req.query.want === "unlimited" ? "unlimited" : "shadowless";
  if (!name || !n) return res.status(400).json({ error: "Missing card name or number" });
  const key = [name.toLowerCase(), n, d, want].join("|"), hit = editionCache.get(key);
  if (hit && hit.exp > Date.now()) return res.json(hit.data);
  const words = norm(name).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 1);
  const fits = (c) => {
    const set = String(c.set || ""), cw = norm(c.name).replace(/[^a-z0-9 ]/g, " ").split(/\s+/);
    const setOk = want === "shadowless" ? /shadowless/i.test(set) : /^base set$/i.test(set.trim());
    return setOk && String(+c.number) === n && words.every((w) => cw.includes(w));
  };
  let found = null;
  try {
    for (const q of want === "shadowless" ? [`${name} Shadowless ${n}/${d}`, `${name} Base Set Shadowless`] : [`${name} Base Set ${n}/${d}`, `${name} Base Set`]) {
      found = (await tcgScan(q)).find(fits); if (found) break;
    }
  } catch (e) { return res.status(502).json({ error: "TCGplayer didn't answer: " + e.message }); }
  if (!found) return res.status(404).json({ error: want === "shadowless" ? "No Shadowless version of this card on TCGplayer" : "No regular Base Set version of this card on TCGplayer" });
  // the printings TCGplayer sells this product in (Holofoil or Normal; 1st Edition is its own choice)
  found.prints = ["Holofoil", "Normal", "1st Edition Holofoil", "1st Edition"];
  const data = { card: found };
  editionCache.set(key, { exp: Date.now() + 7 * 864e5, data });
  res.json(data);
});

app.get("/api/scan-match", async (req, res) => {
  const tj = takeJp(String(req.query.name || ""));
  const name = tj.q.replace(/["\\*:()]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  const n = String(req.query.n || "").replace(/[^a-z0-9]/gi, "").slice(0, 8), d = String(+String(req.query.d || "").replace(/\D/g, "").slice(0, 4) || "") || "";
  // m=1: typed in by hand, so ranked by exactly what was typed
  const typed = req.query.m === "1";
  if (!name && !n) return res.status(400).json({ error: "Nothing to look up" });
  // hints from the scan of this card: set name, set total, Japanese
  const hint = { set: String(req.query.s || "").replace(/["\\*:()]/g, " ").replace(/\s+/g, " ").trim().slice(0, 50), total: String(+String(req.query.t || "").replace(/\D/g, "").slice(0, 4) || "") || "", jp: req.query.jp === "1" || tj.jp };
  if (hint.total === "0") hint.total = "";
  if (!hint.jp && (d || hint.total)) hint.set = fixSet(hint.set, d || hint.total);
  const key = [name.toLowerCase(), n, d, typed ? "m" : "", hint.set.toLowerCase(), hint.total, hint.jp ? "jp" : ""].join("|"), hit = scanCache.get(key);
  if (hit && hit.exp > Date.now()) return res.json(hit.data);
  const { list: all, errors, nn, words } = await matchCards(name, n, d, typed ? { alsoTcg: true, setName: hint.set, jp: hint.jp } : {});
  const list = all.map((c) => ({ c, s: typed ? scoreTyped(c, nn, d, words, hint) : scoreCard(c, nn, d, words, (x) => (!hint.jp && x.jp ? -4 : 0)) })).sort((a, b) => b.s - a.s).slice(0, 30).map(({ c }) => c);
  if (!list.length && errors.length) return res.status(502).json({ error: "The card lookup didn't answer. Try again in a moment.", detail: errors });
  const data = { cards: list };
  if (list.length) { scanCache.set(key, { exp: Date.now() + 864e5, data }); if (scanCache.size > 2000) scanCache.delete(scanCache.keys().next().value); }
  res.json(data);
});

// AI card recognition: a vision model reads the whole photo (name, number, set, edition stamp, Shadowless, holo or
// reverse holo, language, promo stamps, graded slab) and Price Plot matches that to the exact product and printing.
// Needs ANTHROPIC_API_KEY in Render. Costs a fraction of a cent per scan, so it is rate-limited.
// Either service works: Claude (ANTHROPIC_API_KEY, paid per scan) or Google Gemini (GEMINI_API_KEY, which has a free
// tier). Claude is used when both are set. SCAN_MODEL picks the model for whichever is used.
const AI_KEY = process.env.ANTHROPIC_API_KEY, GEM_KEY = process.env.GEMINI_API_KEY;
// Gemini: Flash-Lite first (about a second per scan); 3.8 Flash as the backup (it is often overloaded on the free tier)
const GEM_LITE = process.env.GEMINI_SCAN_MODEL || "gemini-3.5-flash-lite", GEM_BIG = process.env.GEMINI_BACKUP_MODEL || "gemini-3.8-flash";
const AI_MODEL = AI_KEY ? process.env.SCAN_MODEL || "claude-haiku-5-5" : GEM_LITE, GEM_FALLBACK = GEM_BIG;
// The scan tries each service that has a key, in this order, moving on if one is busy, slow or failing:
// Claude (paid, if set) → Groq (free, fast) → Gemini Flash-Lite → OpenRouter (free) → Gemini 3.8 Flash.
const GROQ_KEY = process.env.GROQ_API_KEY, GROQ_MODEL = process.env.GROQ_SCAN_MODEL || "qwen/qwen3.8-27b";
const OR_KEY = process.env.OPENROUTER_API_KEY, OR_MODEL = process.env.OPENROUTER_SCAN_MODEL || "google/gemma-4-31b-it:free";
async function openaiStyle(url, key, model, img, prompt, ms, extraHeaders, extra) {
  const t0 = Date.now();
  const go = (more) => fetch(url, { method: "POST", signal: AbortSignal.timeout(ms), headers: { Authorization: "Bearer " + key, "content-type": "application/json", ...(extraHeaders || {}) },
    body: JSON.stringify({ model, max_tokens: 1500, temperature: 0, ...more, messages: [{ role: "user", content: [
      ...[].concat(img).map((x) => ({ type: "image_url", image_url: { url: "data:image/jpeg;base64," + x } })), { type: "text", text: prompt }] }] }) });
  let r = await go(extra || {}), j = await r.json().catch(() => ({}));
  // some models don't accept the "no thinking" setting; ask again without it
  if (!r.ok && r.status === 400 && extra?.reasoning_effort && /reasoning/i.test(JSON.stringify(j))) { const { reasoning_effort, ...rest } = extra; r = await go(rest); j = await r.json().catch(() => ({})); }
  if (!r.ok) throw new Error(j.error?.message || (typeof j.error === "string" ? j.error : "") || model + " returned " + r.status);
  const c = j.choices?.[0]?.message?.content; return { text: (Array.isArray(c) ? c.map((p) => p.text || "").join("") : String(c || "")).replace(/<think>[\s\S]*?<\/think>/g, ""), secs: (Date.now() - t0) / 1000 };
}
function aiChain() {
  const steps = [];
  if (AI_KEY) steps.push({ name: "Claude " + (process.env.SCAN_MODEL || "claude-haiku-5-5"), run: async (img, mime) => {
    const t0 = Date.now(), r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", signal: AbortSignal.timeout(30000),
      headers: { "x-api-key": AI_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: process.env.SCAN_MODEL || "claude-haiku-5-5", max_tokens: 1500, messages: [{ role: "user", content: [
        ...[].concat(img).map((x) => ({ type: "image", source: { type: "base64", media_type: mime, data: x } })), { type: "text", text: AI_PROMPT }] }] }) });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error?.message || "Claude returned " + r.status);
    return { text: (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join(""), secs: (Date.now() - t0) / 1000 }; } });
  // Gemini Flash-Lite reads small print (set totals, set symbols) more reliably; Groq is the fast backup when Gemini is busy
  if (GEM_KEY) steps.push({ name: "Gemini " + GEM_LITE, run: (img, mime) => gemini(GEM_LITE, [...[].concat(img).map((x) => ({ inline_data: { mime_type: mime, data: x } })), { text: AI_PROMPT }], true, 12000) });
  if (GROQ_KEY) steps.push({ name: "Groq " + GROQ_MODEL, run: (img) => openaiStyle("https://api.groq.com/openai/v1/chat/completions", GROQ_KEY, GROQ_MODEL, img, AI_PROMPT, 20000, null, { max_tokens: 450, reasoning_effort: "none" }) });
  if (OR_KEY) steps.push({ name: "OpenRouter " + OR_MODEL, run: (img) => openaiStyle("https://openrouter.ai/api/v1/chat/completions", OR_KEY, OR_MODEL, img, AI_PROMPT, 25000, { "HTTP-Referer": "https://price-plot.onrender.com", "X-Title": "Price Plot" }) });
  if (GEM_KEY && GEM_BIG !== GEM_LITE) steps.push({ name: "Gemini " + GEM_BIG, run: (img, mime) => gemini(GEM_BIG, [...[].concat(img).map((x) => ({ inline_data: { mime_type: mime, data: x } })), { text: AI_PROMPT }], true, 20000) });
  return steps;
}
async function aiRead(img, mime) {
  const errs = [];
  for (const st of aiChain()) {
    try { const out = await st.run(img, mime); const m = /\{[\s\S]*\}/.exec(out.text); if (!m) throw new Error("answer couldn't be read");
      return { read: JSON.parse(m[0]), by: st.name, secs: out.secs, skipped: errs }; }
    catch (e) { errs.push(st.name + ": " + e.message); }
  }
  throw new Error(errs.join("; ") || "no AI service is set up");
}
// One Gemini request: thinking turned down to "low" for speed (retried without it if the model refuses that setting)
async function gemini(model, parts, json, ms, more) {
  const go = async (cfg) => {
    const t0 = Date.now();
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST", signal: AbortSignal.timeout(ms), headers: { "x-goog-api-key": GEM_KEY, "content-type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: cfg }) });
    const j = await r.json().catch(() => ({}));
    return { r, j, secs: (Date.now() - t0) / 1000 };
  };
  const base = json ? { responseMimeType: "application/json", ...more } : { ...more };
  let out = await go({ ...base, thinkingConfig: { thinkingLevel: "low" } });
  if (!out.r.ok && out.r.status === 400 && /think/i.test(JSON.stringify(out.j))) out = await go(base);
  if (!out.r.ok) throw Object.assign(new Error(out.j.error?.message || "Gemini returned " + out.r.status), { status: out.r.status });
  return { text: ((out.j.candidates || [])[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || "").join(""), secs: out.secs };
}
const AI_DAILY = Number(process.env.SCAN_DAILY_LIMIT) || 500, AI_PER_IP_HOUR = Number(process.env.SCAN_PER_IP_HOUR) || 200;
const aiUse = { day: "", n: 0, ip: new Map() };
const AI_PROMPT = `You identify collectible trading cards from a phone photo. Look closely at the card, including small print. If there is a second picture, it is a close-up of the bottom of the same card: read the collector number from it.
Reply with ONLY a JSON object, no other text:
{"found":true|false,"game":"Pokemon"|"Magic"|"Yu-Gi-Oh"|"One Piece"|"other","language":"English"|"Japanese"|"Chinese"|"Korean"|"other",
"name":"card name exactly as printed, with everything that belongs to it: ex, EX, GX, V, VMAX, VSTAR, BREAK, a second Pokemon after &, or an owner such as Team Rocket's. The ex or V is often a stylized logo right after the name","name_english":"English name of the card (translate if not English)",
"number":"collector number before the slash, e.g. 49 or 199 or SWSH050 or TG05","set_total":"number after the slash, or null",
"hp":"the HP number, usually at the top right, or null","attacks":["names of the attacks printed on the card"],
"set_code":"set code printed on the card if any (e.g. SV2a, PAL, SWSH), or null","set_name":"your best guess of the set name, e.g. Team Rocket, Base Set, Scarlet & Violet 151",
"year":"copyright year on the card or null",
"edition":"1st Edition" ONLY if you can clearly see the small black circular "Edition 1" stamp (on vintage cards it sits just below the bottom-left corner of the artwork); "Shadowless" ONLY for a 1999 Base Set card where you can clearly see there is no drop shadow along the right edge of the art box; "Unlimited" if it is a vintage card and you can see that spot has no stamp; null if you cannot tell. Do not guess the edition from the set or the card's age,
"finish":"holo" (the artwork itself is foil) | "reverse holo" (the card body is foil but the artwork is not) | "non-holo" | "unknown",
"stamp":"any promo, prerelease, staff, set-logo or event stamp text, or null","graded":{"company":"PSA|BGS|CGC|TAG|SGC","grade":"10"} or null if not in a grading slab,
"confidence":0.0 to 1.0,"notes":"note on anything uncertain, 15 words at most"}
Be literal: report only what is visible in the photo. If something is too small, blurry or covered by glare to read, use null rather than guessing.`;
// Matching by artwork: when the number doesn't settle which card it is, the photo is compared with TCGplayer's pictures of
// the likely cards (up to 24 at once) and the AI says which one has the same artwork.
const artCache = new Map();
async function artPic(url) {
  if (artCache.has(url)) return artCache.get(url);
  const r = await fetch(url, { signal: AbortSignal.timeout(5000) }); if (!r.ok) throw new Error("picture returned " + r.status);
  const type = String(r.headers.get("content-type") || ""), mime = /png/i.test(type) ? "image/png" : /webp/i.test(type) ? "image/webp" : "image/jpeg";
  return keep(artCache, url, { mime, data: Buffer.from(await r.arrayBuffer()).toString("base64") }, 300);
}
const ART_ASK = (n) => `The first picture is a phone photo of a trading card. The ${n} pictures after it, numbered 1 to ${n} in order, are catalog pictures of cards that might be the same one.
Find the catalog picture that shows the same card. Compare the artwork itself: the Pokemon's pose, the background, the colors, the layout (small art box, full art, or art across the whole card) and the card's text. Ignore glare, sleeves, tilt and lighting. Cards with the same name often have completely different artwork.
Reply with ONLY a JSON object: {"match":number of the same card, or 0 if none has the same artwork,"same_art":[numbers of any other pictures with the very same artwork],"confidence":0.0 to 1.0}`;
async function artMatch(photo, cands) {
  const got = (await Promise.all(cands.slice(0, 24).map((c) => artPic(c.image).then((pic) => ({ c, pic }), () => null)))).filter(Boolean);
  if (!got.length) return null;
  const errs = [], read = (text, n) => {
    const j = JSON.parse((/\{[\s\S]*\}/.exec(text) || ["{}"])[0]), k = Math.round(+j.match);
    if (!(k >= 0 && k <= n)) throw new Error("answer couldn't be read");
    return { card: k ? got[k - 1].c : null, also: (Array.isArray(j.same_art) ? j.same_art : []).map((x) => got[Math.round(+x) - 1]).filter((x) => x && x !== got[k - 1]).map((x) => x.c), conf: Number.isFinite(+j.confidence) ? +j.confidence : 0.5, of: n };
  };
  const parts = [{ text: "Photo:" }, { inline_data: { mime_type: "image/jpeg", data: photo } }, ...got.flatMap(({ pic }, i) => [{ text: `Catalog picture ${i + 1}:` }, { inline_data: { mime_type: pic.mime, data: pic.data } }]), { text: ART_ASK(got.length) }];
  if (GEM_KEY) for (const [m, ms] of [[GEM_LITE, 12000], [GEM_BIG, 15000]]) {
    try { return { ...read((await gemini(m, parts, true, ms, { mediaResolution: "MEDIA_RESOLUTION_MEDIUM" })).text, got.length), by: m }; } catch (e) { errs.push(m + ": " + e.message); }
  }
  // Groq takes 5 pictures at most: the photo and the 4 likeliest cards
  if (GROQ_KEY) try { const n = Math.min(4, got.length); return { ...read((await openaiStyle("https://api.groq.com/openai/v1/chat/completions", GROQ_KEY, GROQ_MODEL, [photo, ...got.slice(0, n).map((x) => x.pic.data)], ART_ASK(n), 15000, null, { max_tokens: 200, reasoning_effort: "none" })).text, n), by: GROQ_MODEL }; } catch (e) { errs.push("Groq: " + e.message); }
  throw new Error(errs.join("; ") || "no AI service that can compare pictures");
}
// Open /api/scan-ai/check once to see which AI service is set up and whether a tiny test request works.
// Open /api/scan-ai/check to see which AI services are set up; add ?image=1 to run a real card photo through them
// (?only=Groq or ?only=Gemini etc. to test one).
app.get("/api/scan-ai/check", async (req, res) => {
  // ?photo=address runs a whole scan on a picture from a card site or an eBay listing; &nonum=1 pretends the number couldn't be read
  if (req.query.photo) {
    let u; try { u = new URL(String(req.query.photo)); } catch {}
    if (!u || u.protocol !== "https:" || !["i.ebayimg.com", "tcgplayer-cdn.tcgplayer.com", "images.pokemontcg.io"].includes(u.hostname)) return res.status(400).json({ error: "Use a picture from i.ebayimg.com, tcgplayer-cdn.tcgplayer.com or images.pokemontcg.io" });
    try {
      const t0 = Date.now(), ir = await fetch(u, { signal: AbortSignal.timeout(15000), redirect: "error" }); if (!ir.ok) throw new Error("the picture returned " + ir.status);
      const wait = aiAllow(req); if (wait) return res.status(429).json({ error: wait });
      const out = await scanCard([Buffer.from(await ir.arrayBuffer()).toString("base64")], req.query.nonum === "1");
      return res.json({ seconds: (Date.now() - t0) / 1000, by: out.by, art: out.art, unsure: out.unsure, read: out.read, cards: (out.cards || []).slice(0, 10).map((c) => ({ name: c.name, number: c.number, total: c.printedTotal, set: c.set, tcgId: c.tcgId, hp: c.hp, atk: String(c.atk || "").slice(0, 60) })), of: (out.cards || []).length });
    } catch (e) { return res.status(502).json({ error: e.message }); }
  }
  const steps = aiChain(), only = String(req.query.only || "").toLowerCase();
  const out = { order: steps.map((s) => s.name), keys: { claude: !!AI_KEY, groq: !!GROQ_KEY, gemini: !!GEM_KEY, openrouter: !!OR_KEY }, scansToday: aiUse.n, artworkLookupsToday: aiUse.artDay === new Date().toISOString().slice(0, 10) ? aiUse.art : 0, dailyLimit: AI_DAILY };
  if (!steps.length) return res.json({ ...out, ok: false, error: "No key found. Add GROQ_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY or ANTHROPIC_API_KEY in Render's Environment." });
  let photo = null;
  if (req.query.image) try { const ir = await fetch("https://images.pokemontcg.io/base5/49.png", { signal: AbortSignal.timeout(15000) }); photo = Buffer.from(await ir.arrayBuffer()).toString("base64"); } catch (e) { return res.json({ ...out, error: "couldn't load the sample card: " + e.message }); }
  const tests = {};
  for (const st of steps.filter((s) => !only || s.name.toLowerCase().includes(only))) {
    if (!photo) { tests[st.name] = "set up (add ?image=1 to test it with a card photo)"; continue; }
    try { const o = await st.run(photo, "image/png"); tests[st.name] = { ok: true, seconds: o.secs, read: o.text.slice(0, 500) }; }
    catch (e) { tests[st.name] = { ok: false, error: e.message }; }
    if (!only && Object.keys(tests).length >= 2) { tests.note = "stopped after two to keep this page quick; use ?only= to test the others"; break; }
  }
  res.json({ ...out, tests });
});

app.post("/api/scan-ai", express.json({ limit: "4mb" }), async (req, res) => {
  if (!aiChain().length) return res.status(503).json({ error: "AI scanning isn't set up (add GROQ_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY or ANTHROPIC_API_KEY)", off: true });
  const pics = [req.body?.image, req.body?.detail].map((x) => String(x || "").replace(/^data:image\/\w+;base64,/, ""));
  if (!pics[0] || pics[0].length + pics[1].length > 5.5e6) return res.status(400).json({ error: "Missing or too large photo" });
  const wait = aiAllow(req); if (wait) return res.status(429).json({ error: wait, off: true });
  try { res.json(await scanCard(pics.filter(Boolean))); }
  catch (e) { console.error("scan-ai:", e.message); res.status(502).json({ error: e.message, ...(e.read ? { read: e.read } : { off: true }) }); }
});
// counts a scan against today's and this phone's limits; returns what to say when one is used up
function aiAllow(req) {
  const today = new Date().toISOString().slice(0, 10), ip = String(req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim(), hour = Math.floor(Date.now() / 3600e3);
  if (aiUse.day !== today) { aiUse.day = today; aiUse.n = 0; aiUse.ip.clear(); }
  const per = aiUse.ip.get(ip), cnt = per && per.h === hour ? per.n : 0;
  if (aiUse.n >= AI_DAILY) return "Today's AI scan limit was reached; scanning falls back to reading text until tomorrow";
  if (cnt >= AI_PER_IP_HOUR) return "Too many scans this hour; try again a little later";
  aiUse.n++; aiUse.ip.set(ip, { h: hour, n: cnt + 1 }); return "";
}
// one scan. pics: the card's photo, then (from the app's camera) a close-up of its bottom edge
async function scanCard(pics, noNum) {
  let read;
  try {
    const out = await aiRead(pics, "image/jpeg"); read = out.read; read._by = out.by; read._secs = out.secs;
    if (out.skipped.length) console.log("scan-ai used", out.by, "after:", out.skipped.join(" | "));
  } catch (e) { throw new Error("AI scan failed: " + e.message); }
  if (!read || read.found === false) return { read: read || {}, cards: [] };
  if (noNum) read.number = read.set_total = null;
  const name = String(read.name_english || read.name || "").slice(0, 60), n = String(read.number || "").replace(/[^a-z0-9]/gi, "").slice(0, 8);
  const d = String(read.set_total || "").replace(/\D/g, "").slice(0, 4), jp = /japan/i.test(read.language || ""), ed = String(read.edition || ""), stamp = String(read.stamp || "");
  // a vintage set guess that doesn't fit the set total is replaced by the set that does (shown on the "Read:" line too)
  if (d && !jp) { const fx = fixSet(read.set_name, d, read.year); if (fx && fx !== String(read.set_name || "").trim()) { read.set_guess = read.set_name; read.set_name = fx; } }
  const special = jp || /1st|shadowless/i.test(ed) || !!stamp;
  const num = /^\d+$/.test(n) ? String(+n) : n;
  const mopts = { alsoTcg: special || !n, jp, deep: true, setName: String(read.set_name || "").replace(/["\\*:()]/g, " ").slice(0, 40),
    tcgQuery: [name, /shadowless/i.test(ed) ? "Shadowless" : "", /1st/i.test(ed) ? "1st Edition" : "", num && d ? `${num}/${d}` : num].filter(Boolean).join(" ") };
  // a Japanese card: only TCGplayer's Japanese products (pokemontcg.io has English cards only), and only if none
  // come back, every card, so the scan still offers something
  let { list: all, errors, nn, words, numHit } = await matchCards(name, n, d, jp ? { ...mopts, tcgOnly: true, lines: ["pokemon-japan"] } : mopts);
  if (jp && !all.length) ({ list: all, errors, nn, words, numHit } = await matchCards(name, n, d, mopts));
  const setGuess = String(read.set_name || "");
  const hp = String(read.hp || "").replace(/\D/g, ""), atks = (Array.isArray(read.attacks) ? read.attacks : []).map((x) => norm(String(x || "")).trim()).filter((x) => x.length > 3);
  const extra = (c) => {
    let x = setGuess ? sameWords(setGuess, c.set || "") * 4 : 0; const cs = String(c.set || "");
    if (/shadowless/i.test(ed)) x += /shadowless/i.test(cs) ? 4 : -2; else if (/shadowless/i.test(cs)) x -= 3;
    if (/1st/i.test(ed) && /1st edition/i.test(cs + " " + c.name)) x += 3;
    if (jp) x += /japan/i.test(cs) ? 4 : -4; else if (/japan/i.test(cs)) x -= 4;
    if (stamp && /promo|prerelease|staff|stamp/i.test(c.name + " " + cs + " " + (c.rarity || ""))) x += 2;
    if (hp && c.hp) x += hp === c.hp ? 3 : -3;
    if (atks.length && c.atk) x += (atks.filter((t) => c.atk.includes(t)).length / atks.length) * 4 - 1;
    return x;
  };
  const ranked = all.map((c) => ({ c, s: scoreCard(c, nn, d, words, extra) })).sort((a, b) => b.s - a.s);
  // the name and number (and set total, when it was read) agree on one card: that's it. Anything less, and the artwork decides.
  const hits = ranked.filter(({ c }) => numHit(c)), settled = hits.length && hits[0] === ranked[0] && (d ? true : new Set(hits.map(({ c }) => String(c.printedTotal || ""))).size === 1);
  let art = null, unsure = !settled;
  // Next, the big print, which costs nothing extra: cards with exactly this name, HP and attacks (and set total, when read).
  // A card TCGplayer has no HP or attacks for can't be ruled out, so it stays in. Only one left: that's the card, and the
  // artwork lookup (a second AI request) is skipped. Several left (the same card in different artwork): only those are compared.
  const cid = (c) => [norm(c.name).replace(/[^a-z0-9]/g, ""), String(c.number).replace(/^0+(?=\d)/, ""), String(c.printedTotal || c.set).replace(/^0+(?=\d)/, ""), !!c.jp].join("|");
  const core = (c) => norm(String(c.name || "").replace(/\([^)]*\)/g, " ")).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  const isJp = (c) => !!c.jp || /japan/i.test(c.set || ""), tot = (c) => String(c.printedTotal || "").replace(/^0+(?=\d)/, "");
  const peers = settled || !words.length || !hp ? [] : ranked.filter(({ c }) => { const w = core(c);
    return w.length === words.length && words.every((x) => nearWord(x, w)) && isJp(c) === jp && (!c.hp || c.hp === hp) && (!atks.length || !String(c.atk || "").trim() || atks.some((t) => c.atk.includes(t))) && (!d || !tot(c) || tot(c) === String(+d)); });
  const kinds = new Set(peers.map(({ c }) => cid(c))), sure = peers.find(({ c }) => c.hp === hp && (!atks.length || atks.some((t) => String(c.atk || "").includes(t))));
  const byStats = kinds.size === 1 && !!sure;
  if (byStats) {
    ranked.splice(0, ranked.length, sure, ...ranked.filter((x) => x !== sure));
    // a number was read but it isn't this card's: probably misread, so it's marked to check
    unsure = !!nn && !numHit(sure.c);
  }
  if (!settled && !byStats && ranked.length) {
    // likeliest first, one entry per card (the two lookup services name sets differently)
    const seen = new Set(), cands = (kinds.size > 1 ? peers : ranked).filter(({ c }) => c.image && !seen.has(cid(c)) && seen.add(cid(c))).map(({ c }) => c);
    try {
      aiUse.art = (aiUse.day === aiUse.artDay ? aiUse.art : 0) + 1; aiUse.artDay = aiUse.day;
      const m = await artMatch(pics[0], cands);
      if (m) {
        art = { found: !!m.card, conf: m.conf, of: m.of, same: m.also.length, by: m.by };
        if (m.card) {
          // same artwork on more than one card: the one that fits what was read best goes first, the others right after it
          const same = new Set([m.card, ...m.also]), first = ranked.filter((x) => same.has(x.c)), top = m.also.length ? first : [first.find((x) => x.c === m.card)];
          ranked.splice(0, ranked.length, ...top, ...ranked.filter((x) => !top.includes(x)));
          unsure = m.conf < 0.6 || m.also.length > 0;
        }
      }
    } catch (e) { console.error("scan art:", e.message); art = { error: e.message }; }
  }
  const list = ranked.slice(0, 30).map(({ c }) => c);
  // the printing to preselect, from what the photo shows
  const fin = String(read.finish || ""), want = /1st/i.test(ed) ? (/^holo$/i.test(fin) ? "1st Edition Holofoil" : "1st Edition") : /reverse/i.test(fin) ? "Reverse Holofoil" : /^holo$/i.test(fin) ? (/unlimited/i.test(ed) ? "Unlimited Holofoil" : "Holofoil") : /non/i.test(fin) ? "Normal" : "";
  const g = read.graded && read.graded.company ? `${String(read.graded.company).toUpperCase()} ${read.graded.grade || ""}`.trim() : "";
  if (!list.length && errors.length) throw Object.assign(new Error("The card lookup didn't answer. Try again in a moment."), { read });
  // Chinese and Korean cards: TCGplayer sells neither, so the matches are the English versions and the price is theirs
  const lang = /chinese/i.test(read.language || "") ? "Chinese" : /korean/i.test(read.language || "") ? "Korean" : "";
  return { read, cards: list, art, by: settled ? "number" : byStats ? "HP and attacks" : art && art.found ? "artwork" : "name", unsure, print: want, grade: g, ...(lang ? { langNote: `This looks like a ${lang} card. TCGplayer doesn't sell ${lang} cards, so these are the English versions and their prices are English prices. Set your own price for it.` } : {}) };
}

// TCGplayer market prices by condition and printing, with up to 1 year of daily history, via JustTCG
// (an independent service). Set JUSTTCG_API_KEY to use it. The free plan allows 100 requests a day and 1,000 a month, so
// only opening a card on the TCGplayer tab uses one, and each card's answer is kept for 24 hours (its prices update about
// daily). Everything that runs by itself or often (alerts, shared trades, the trade analyzer, the scanner, the portfolio)
// uses TCGplayer's own market prices instead, which cost nothing (see tcgMarket).
const JT_KEY = process.env.JUSTTCG_API_KEY;
const jtCache = new Map();
let jtLeft = null; // requests left today, as last reported by JustTCG
// what JustTCG last said about the plan's limits, and its own words when it last refused a lookup (see /api/justtcg/check)
const jtSeen = { usage: null, usageAt: null, refused: null, refusedAt: null };
// what a refusal means, and how long to leave JustTCG alone after it
const jtLimit = (t) => /month|total/i.test(t) ? ["this month's TCGplayer price lookups are used up", 6 * 3600e3] : /minute|too fast|per second/i.test(t) ? ["too many TCGplayer price lookups in a minute, try again shortly", 60e3]
  : /dail|day/i.test(t) ? ["the daily TCGplayer price limit was reached, try again tomorrow", 3600e3] : ["the TCGplayer price limit was reached", 10 * 60e3];
const jtPause = { until: 0, msg: "" };
// Price Plot's own count of the lookups it made this month, by day
let jtUse = { month: "", n: 0, days: {} }, jtUseLoad = null;
const jtUseReady = () => (jtUseLoad ||= kv.get("jtuse").then((v) => { if (v && v.month) jtUse = v; }).catch(() => {}));
async function jtCount() {
  await jtUseReady(); const day = new Date().toISOString().slice(0, 10), month = day.slice(0, 7);
  if (jtUse.month !== month) jtUse = { month, n: 0, days: {} };
  jtUse.n++; jtUse.days[day] = (jtUse.days[day] || 0) + 1; await kv.set("jtuse", jtUse, 62 * 864e2);
}
// the same question asked twice at once is one lookup
const jtBusy = new Map();
function jtCards(params) {
  const k = new URLSearchParams(params).toString(); if (jtBusy.has(k)) return jtBusy.get(k);
  const p = jtAsk(params).finally(() => jtBusy.delete(k)); jtBusy.set(k, p); return p;
}
async function jtAsk(params) {
  if (Date.now() < jtPause.until) throw new Error(jtPause.msg);
  const r = await fetch("https://api.justtcg.com/v1/cards?" + new URLSearchParams(params), {
    headers: { "x-api-key": JT_KEY },
    signal: AbortSignal.timeout(25000),
  });
  const j = await r.json().catch(() => ({}));
  const u = j._metadata || j.usage || {}, nums = Object.entries(u).filter(([k, v]) => /^api/i.test(k) && !/key/i.test(k) && ["string", "number"].includes(typeof v));
  if (nums.length) { jtSeen.usage = Object.fromEntries(nums); jtSeen.usageAt = new Date().toISOString(); }
  const said = [j.error, j.message, j.code].map((x) => x && typeof x === "object" ? x.message || x.code : x).filter(Boolean).join(" · ").slice(0, 300);
  if (r.ok) jtCount().catch(() => {});
  if (r.status === 429) { const [msg, ms] = jtLimit(said); jtPause.msg = msg; jtPause.until = Date.now() + ms; jtSeen.refused = said || "429 with no reason given"; jtSeen.refusedAt = new Date().toISOString(); }
  if (!r.ok) throw new Error(r.status === 429 ? jtPause.msg : r.status === 401 || r.status === 403 ? "the TCGplayer price key was refused, check JUSTTCG_API_KEY in Render" : j.error || `price service returned ${r.status}`);
  if (u.apiDailyRequestsRemaining != null) jtLeft = u.apiDailyRequestsRemaining;
  return j;
}
// "004/102", "4/102" or "4" -> { n: "4", d: "102" }
const splitNum = (x) => {
  const m = /(\d+)\s*\/\s*(\d+)/.exec(String(x || ""));
  if (m) return { n: String(+m[1]), d: String(+m[2]) };
  const k = /(\d+)/.exec(String(x || ""));
  return k ? { n: String(+k[1]), d: null } : null;
};
// Open /api/justtcg/check to see the limits JustTCG last reported (doesn't use a lookup)
app.get("/api/justtcg/check", async (req, res) => { await jtUseReady(); res.set("Cache-Control", "no-store").json({ key: !!JT_KEY, leftToday: jtLeft, ...jtSeen, pausedUntil: jtPause.until > Date.now() ? new Date(jtPause.until).toISOString() : null, countedByPricePlot: jtUse, note: "Filled in by the first lookup after a restart." }); });
app.get("/api/tcgmarket", async (req, res) => {
  if (!JT_KEY) return res.status(503).json({ error: "TCGplayer condition prices need JUSTTCG_API_KEY set in Render" });
  const base = String(req.query.q || "").trim().slice(0, 100);
  if (!base) return res.status(400).json({ error: "Missing q" });
  const pq = parseQuery(base);
  // the page may pass the exact card it already identified (name, set, number) so the search is precise
  const hintName = String(req.query.name || "").slice(0, 60).trim();
  const hintSet = norm(String(req.query.set || "").slice(0, 80));
  const num = req.query.n ? { n: String(+req.query.n), d: req.query.d ? String(+req.query.d) : null } : pq.num;
  const tid = String(req.query.tid || "").replace(/\D/g, "").slice(0, 12);
  const key = tid ? "tid|" + tid : [base, hintName, hintSet, num?.n, num?.d, tid].join("|").toLowerCase();
  const hit = jtCache.get(key);
  if (hit && hit.exp > Date.now()) return res.json({ ...hit.data, left: jtLeft });
  const saved = await kv.get("jt:" + key);
  if (saved && saved.exp > Date.now()) { keep(jtCache, key, saved, 80); return res.json({ ...saved.data, left: jtLeft }); }
  const tokens = norm(pq.search.replace(/\d{1,3}\s*\/\s*\d{1,3}/, " ")).split(/\s+/).map((w) => w.replace(/[^a-z0-9]/g, "")).filter((w) => w && !STOP.has(w) && !NAME_SKIP.has(w) && !/^\d+$/.test(w));
  const attempts = [...new Set([hintName, tokens.join(" "), tokens[0]].map((x) => (x || "").trim()).filter(Boolean))].slice(0, 2);
  const numOk = (c) => {
    if (!num) return false;
    const c2 = splitNum(c.number);
    return !!c2 && c2.n === num.n && (!num.d || !c2.d || c2.d === num.d);
  };
  try {
    let found = [];
    // the exact TCGplayer product when the page knows it (a portfolio card, a scanned card, a picked suggestion):
    // the Shadowless, 1st Edition or regular printing of a card share a name and number, so a search can pick the wrong one.
    // When JustTCG doesn't have the product, the page shows it from TCGplayer's own prices: searching JustTCG by name would
    // spend up to 6 more lookups on cards the page then throws away.
    if (tid) {
      const j = await jtCards({ tcgplayerId: tid, include_price_history: "true", priceHistoryDuration: "1y" });
      found = (j.data || []).filter((c) => c && String(c.tcgplayerId || "").replace(/\D/g, "") === tid);
    } else for (const q of attempts) {
      found = [];
      for (let offset = 0; offset < (num ? 60 : 20); offset += 20) {
        const j = await jtCards({ q, game: "pokemon", include_price_history: "true", priceHistoryDuration: "1y", limit: "20", offset: String(offset) });
        found.push(...(j.data || []));
        if (!num || found.some(numOk) || !(j.meta || j.pagination || {}).hasMore) break;
      }
      if (found.length && (!num || found.some(numOk))) break;
    }
    const words = new Set([...tokens, ...hintSet.split(/[^a-z0-9]+/)].filter(Boolean)); // "Base Set (Shadowless)" -> base, set, shadowless
    const setScore = (c) => norm(c.set_name || c.set || "").split(/[^a-z0-9]+/).filter((w) => words.has(w)).length;
    const seen = new Set();
    const cards = found
      .filter((c) => c && c.id && !seen.has(c.id) && seen.add(c.id))
      .map((c, i) => ({ c, i, exact: numOk(c) || (!!tid && String(c.tcgplayerId || "").replace(/\D/g, "") === tid), same: !!tid && String(c.tcgplayerId || "").replace(/\D/g, "") === tid, s: setScore(c) }))
      .sort((a, b) => Number(b.same) - Number(a.same) || Number(b.exact) - Number(a.exact) || b.s - a.s || a.i - b.i)
      .slice(0, 12)
      .map(({ c, exact }, k) => ({
        id: c.id,
        name: c.name,
        set: c.set_name || c.set,
        number: c.number,
        rarity: c.rarity,
        exact,
        tcgId: c.tcgplayerId ? String(c.tcgplayerId).replace(/\D/g, "") : null,
        tcgUrl: c.tcgplayerId ? `https://www.tcgplayer.com/product/${encodeURIComponent(c.tcgplayerId)}` : null,
        variants: (c.variants || []).filter((v) => v.price != null || (v.priceHistory || []).length).map((v) => ({
          cond: v.condition,
          print: v.printing || "Normal",
          lang: v.language || "English",
          price: v.price,
          ch7: v.priceChange7d ?? null,
          ch30: v.priceChange30d ?? null,
          updated: v.lastUpdated || null,
          // full history only for the first few cards, to keep the response small
          hist: k < 4 ? (v.priceHistory || []).filter((h) => h && h.p != null).map((h) => [h.t, h.p]) : [],
        })),
      }));
    const data = { cards };
    const entry = { exp: Date.now() + 24 * 3600e3, data };
    keep(jtCache, key, entry, 80); // each holds a year of daily prices, so only the latest stay in memory
    await kv.set("jt:" + key, entry, 24 * 3600);
    res.json({ ...data, left: jtLeft });
  } catch (e) {
    console.error(e);
    res.status(502).json({ error: e.message });
  }
});

// TCGplayer individual sold sales and live listings for one product, by condition and printing.
// These come from the same endpoints TCGplayer's own product page uses. They are not an official,
// documented API, so they can change or start refusing requests without notice; the page then says so.
// Every sale seen is saved (like eBay sold sales) so history builds past what TCGplayer shows at once.
const TP_HEAD = {
  "Content-Type": "application/json",
  Accept: "application/json, text/plain, */*",
  Origin: "https://www.tcgplayer.com",
  Referer: "https://www.tcgplayer.com/",
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36",
};
const TP_SALES_PAGES = Math.max(1, Number(process.env.TCG_SALES_PAGES) || 8); // 25 sales per page
const TP_LIST_PAGES = Math.max(1, Number(process.env.TCG_LISTING_PAGES) || 4); // 50 listings per page
// Optional: the sign-in cookie of a TCGplayer account made just for this app, so the sales feed returns more
// than the few sales it gives to visitors who aren't signed in. Paste either the whole Cookie header or just the
// value of TCGAuthTicket_Production into TCGPLAYER_COOKIE in Render. It is only sent to TCGplayer, never logged.
const TP_COOKIE_RAW = (process.env.TCGPLAYER_COOKIE || "").trim();
const TP_COOKIE = TP_COOKIE_RAW && !TP_COOKIE_RAW.includes("=") ? `TCGAuthTicket_Production=${TP_COOKIE_RAW}` : TP_COOKIE_RAW;
if (TP_COOKIE) console.log("TCGplayer sign-in cookie: set");
async function tpPost(url, body, signedIn) {
  const r = await fetch(url, { method: "POST", headers: signedIn && TP_COOKIE ? { ...TP_HEAD, Cookie: TP_COOKIE } : TP_HEAD, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) throw new Error(r.status === 403 || r.status === 429 ? "TCGplayer is refusing requests from the server right now" : `TCGplayer returned ${r.status}`);
  return j;
}
// Pages through TCGplayer's sales feed, newest first, until it runs out, reaches a year back, or hits maxPages.
// conditions: TCGplayer condition ids (1 Near Mint, 2 Lightly Played, 3 Moderately Played, 4 Heavily Played, 5 Damaged);
// empty means every condition. Returns the sales and whether more were left unread.
const TP_SALE_YEAR = 365 * 864e5;
async function tpSalesFeed(id, conditions, maxPages) {
  const out = [];
  let more = false, seen = 0;
  for (let p = 0; p < maxPages; p++) {
    const ask = () => tpPost(`https://mpapi.tcgplayer.com/v2/product/${id}/latestsales`, { conditions, languages: [], variants: [], listingType: "All", offset: seen, limit: 25 }, true);
    let j;
    try { j = await ask(); }
    catch (e) {
      // TCGplayer can answer 400 to a page past a card's last sale (when the sales fill the last page exactly):
      // keep the sales already read instead of losing them all. A first page that fails is tried once more.
      if (p > 0) { console.error(`tcg sales ${id} [${conditions}]: stopped at sale ${seen}:`, e.message); more = !/returned 400/.test(e.message); break; }
      await new Promise((ok) => setTimeout(ok, 800));
      j = await ask();
    }
    const d = j.data || [];
    seen += d.length;
    let oldest = Infinity;
    for (const s of d) {
      const price = Number(s.purchasePrice), date = new Date(s.orderDate);
      if (isNaN(date)) continue;
      oldest = Math.min(oldest, +date);
      if (!(price > 0)) continue;
      out.push({
        price, ship: s.shippingPrice != null ? Number(s.shippingPrice) : null, date: date.toISOString(),
        cond: s.condition || "", print: s.variant || "", lang: s.language || "", qty: Number(s.quantity) || 1,
        title: s.title || "", lt: s.listingType || "",
      });
    }
    // TCGplayer says whether there is a next page; a short page alone doesn't mean the end (it can return fewer than asked)
    // keep going while a page comes back full, or while TCGplayer says there's more
    const next = d.length >= 25 || j.nextPage === "Yes" || j.nextPage === true || (j.totalResults != null && out.length < Number(j.totalResults));
    if (!d.length || !next || Date.now() - oldest > TP_SALE_YEAR) { more = false; break; }
    more = true;
  }
  return { sales: out, more };
}
const TP_COND_IDS = { "Near Mint": 1, "Lightly Played": 2, "Moderately Played": 3, "Heavily Played": 4, "Damaged": 5 };
const TP_COND_PAGES = Math.max(0, Number(process.env.TCG_COND_SALES_PAGES) || 6); // per condition, 25 sales per page
// deep: also read each condition's own feed, so a filter like Lightly Played or Reverse Holofoil isn't left with only
// the few that fit in the newest mixed sales.
async function tpSales(id, deep) {
  let err = null;
  const all = await tpSalesFeed(id, [], TP_SALES_PAGES).catch((e) => { if (!deep || !TP_COND_PAGES) throw e; err = e; console.error(`tcg sales ${id}:`, e.message); return { sales: [] }; });
  // also read each condition's own feed: on busy cards the mixed feed is cut off, and when TCGplayer only hands out
  // a few sales per request (no sign-in, or an expired cookie) each condition still gets its own few
  if (!deep || !TP_COND_PAGES) return all.sales;
  const seen = new Set(all.sales.map((x) => [x.date, x.price, x.cond, x.print, x.lang, x.qty].join("|")));
  const out = [...all.sales];
  const conds = Object.entries(TP_COND_IDS);
  const runs = await Promise.all(conds.map(([name, cid]) => tpSalesFeed(id, [cid], TP_COND_PAGES).then((r) => ({ name, r })).catch((e) => (console.error("tcg sales", name + ":", e.message), null))));
  for (const run of runs) {
    if (!run) continue;
    // only trust the filtered feed if it really gave back that condition
    if (run.r.sales.some((x) => tpCond(x.cond) !== run.name)) { console.error("tcg sales: condition filter ignored for", run.name); continue; }
    for (const x of run.r.sales) { const k = [x.date, x.price, x.cond, x.print, x.lang, x.qty].join("|"); if (!seen.has(k)) { seen.add(k); out.push(x); } }
  }
  // the mixed feed failed: the conditions' own feeds stand in for it, unless none of them had anything either
  if (err && !out.length) throw err;
  return out;
}
async function tpListings(id) {
  const out = [];
  for (let p = 0; p < TP_LIST_PAGES; p++) {
    const j = await tpPost(`https://mp-search-api.tcgplayer.com/v1/product/${id}/listings`, {
      filters: { term: { sellerStatus: "Live", channelId: 0 }, range: { quantity: { gte: 1 } }, exclude: { channelExclusion: 0 } },
      from: p * 50, size: 50, sort: { field: "price+shipping", order: "asc" }, context: { shippingCountry: "US", cart: {} }, aggregations: ["listingType"],
    });
    const blk = (j.results || [])[0] || {}, rs = blk.results || [];
    for (const l of rs) {
      const price = Number(l.price);
      if (!(price > 0)) continue;
      out.push({
        price, ship: l.shippingPrice != null ? Number(l.shippingPrice) : null,
        cond: l.condition || "", print: l.printing || "", lang: l.language || "", qty: Number(l.quantity) || 1,
        seller: l.sellerName || "", direct: !!l.directProduct, title: l.customData?.title || "", lt: l.listingType || "",
      });
    }
    if (rs.length < 50 || (blk.totalResults != null && (p + 1) * 50 >= blk.totalResults)) break;
  }
  return out;
}
// Sales grouped by week (lowest and highest sale, number sold) for about a year, per condition and printing:
// the feed behind the price-history chart on TCGplayer's product page, which works without signing in.
async function tpHistory(id) {
  const r = await fetch(`https://infinite-api.tcgplayer.com/price/history/${id}/detailed?range=annual`, { headers: TP_HEAD, signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) throw new Error(r.status === 403 || r.status === 429 ? "TCGplayer is refusing requests from the server right now" : `TCGplayer returned ${r.status}`);
  const rows = Array.isArray(j) ? j : j.result || j.results || j.data || [];
  const num = (v) => (v == null || v === "" ? null : Number(v));
  return rows.map((s) => {
    const all = (s.buckets || []).map((k) => {
      const t = Date.parse(k.bucketStartDate);
      return [t, num(k.lowSalePrice), num(k.highSalePrice), num(k.quantitySold) || 0, num(k.transactionCount) || 0, num(k.marketPrice), num(k.lowSalePriceWithShipping), num(k.highSalePriceWithShipping)];
    }).filter((k) => !isNaN(k[0]));
    // TCGplayer lists a market price for each condition and printing every week, whether or not it sold:
    // mk/mt is the latest one. b keeps only the weeks with sales (for the sales chart).
    const lm = all.filter((k) => k[5] > 0).sort((x, y) => x[0] - y[0]).pop();
    // m: every week's market price [start ms, market], for a market line when there's no daily history (sealed products)
    return { cond: s.condition || "", print: s.variant || s.printing || "", lang: s.language || "", mk: lm ? lm[5] : null, mt: lm ? lm[0] : null,
      b: all.filter((k) => k[4] > 0 && k[1] > 0), m: all.filter((k) => k[5] > 0).sort((x, y) => x[0] - y[0]).map((k) => [k[0], k[5]]) };
  }).filter((s) => s.b.length || s.mk > 0);
}
// One card's TCGplayer market price for a given condition and printing (the latest week's market price from
// TCGplayer's price history), for the Portfolio list. Each product's history is remembered for 24 hours.
const tphCache = new Map(), tphBusy = new Map();
const tpCond = (c) => { c = String(c || "").toLowerCase(); return c.startsWith("near mint") ? "Near Mint" : c.startsWith("lightly") ? "Lightly Played" : c.startsWith("moderately") ? "Moderately Played" : c.startsWith("heavily") ? "Heavily Played" : c.startsWith("damaged") ? "Damaged" : ""; };
const COND_STEP = { "Near Mint": 1, "Lightly Played": 0.85, "Moderately Played": 0.7, "Heavily Played": 0.55, "Damaged": 0.4 };
// maxAge: how old a remembered answer may be (24 hours; 3 for a live price)
async function tpLatest(id, maxAge = 864e5) {
  const ok = (r) => r && r.list && Date.now() - r.at < maxAge;
  let rows = tphCache.get(id); if (ok(rows)) return rows.list;
  const saved = await kv.get("tph3:" + id); if (saved && (!rows || saved.at > rows.at)) { rows = saved; keep(tphCache, id, rows, 5000); }
  if (ok(rows)) return rows.list;
  if (!tphBusy.has(id)) tphBusy.set(id, (async () => {
    // the latest listed market price for each condition and printing (this week's figure is today's market price)
    const list = (await tpHistory(id)).map((s) => s.mk > 0 ? { cond: tpCond(s.cond), print: String(s.print || ""), lang: String(s.lang || ""), m: s.mk, t: s.mt } : null).filter(Boolean);
    const now = { at: Date.now(), list }; keep(tphCache, id, now, 5000); await kv.set("tph3:" + id, now, 2 * 864e2); return list;
  })().finally(() => tphBusy.delete(id)));
  try { return await tphBusy.get(id); } catch (e) { if (rows && rows.list) return rows.list; throw e; } // TCGplayer didn't answer: the last known prices
}
// The printings TCGplayer lists for a product (Holofoil, Reverse Holofoil, 1st Edition Holofoil...), for the portfolio's
// Edit form. Read from the product's price history, remembered for 24 hours.
app.get("/api/tcgprints", async (req, res) => {
  const id = String(req.query.id || "").replace(/\D/g, "").slice(0, 12);
  if (!id) return res.status(400).json({ error: "Missing TCGplayer product id" });
  try {
    const ORDER = ["normal", "holofoil", "reverse holofoil", "1st edition", "1st edition holofoil", "unlimited", "unlimited holofoil"];
    const rank = (p) => { const i = ORDER.indexOf(p.toLowerCase()); return i < 0 ? 99 : i; };
    const prints = [...new Set((await tpLatest(id)).map((r) => r.print).filter(Boolean))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    res.json({ prints });
  } catch (e) { res.status(502).json({ error: e.message }); }
});
// PSA cert lookup: a slab's cert number gives back the exact card and grade, from PSA's own public API (free,
// 100 calls a day). Set PSA_API_TOKEN (from psacard.com/publicapi) to turn it on. A cert never changes, so each
// answer is kept for 90 days and repeat lookups cost nothing.
const PSA_TOKEN = process.env.PSA_API_TOKEN;
const psaMem = new Map();
function psaCard(j) {
  const c = j && (j.PSACert || j.psaCert); if (!c || !(c.Subject || c.subject)) return null;
  const f = (k) => String(c[k] ?? c[k[0].toLowerCase() + k.slice(1)] ?? "").trim();
  const g = /(\d+(?:\.5)?)(?:\s*\([A-Z]+\))?\s*$/.exec(f("CardGrade"));
  return { cert: f("CertNumber"), subject: f("Subject"), num: f("CardNumber"), year: f("Year"), brand: f("Brand"), variety: f("Variety"), gradeText: f("CardGrade"), grade: g ? "PSA " + g[1] : "", spec: f("SpecID").replace(/\D/g, "") };
}
app.get("/api/psacert/check", (req, res) => res.json({ on: !!PSA_TOKEN }));
app.get("/api/psacert", async (req, res) => {
  const n = String(req.query.n || "").replace(/\D/g, "").slice(0, 12);
  if (n.length < 6) return res.status(400).json({ error: "That doesn't look like a PSA cert number" });
  if (!PSA_TOKEN) return res.status(503).json({ error: "PSA cert lookup isn't set up yet" });
  let hit = psaMem.get(n) || (await kv.get("psa:" + n));
  if (!hit) {
    const r = await fetch("https://api.psacard.com/publicapi/cert/GetByCertNumber/" + n, { headers: { Authorization: "bearer " + PSA_TOKEN }, signal: AbortSignal.timeout(12000) });
    if (r.status === 401 || r.status === 403) return res.status(502).json({ error: "PSA didn't accept the app's token" });
    if (r.status === 429) return res.status(429).json({ error: "Today's PSA lookups are used up (100 a day)" });
    const j = await r.json().catch(() => null); hit = psaCard(j);
    if (!r.ok || !hit) return res.status(404).json({ error: (j && j.ServerMessage && !/success/i.test(j.ServerMessage) ? "PSA: " + j.ServerMessage : "PSA has no card under that cert number") });
    await kv.set("psa:" + n, hit, 90 * 86400);
  }
  psaMem.set(n, hit); res.json(hit);
});

// ---- PSA graded prices from PSA's own sold-price record (Auction Prices Realized) ----
// PSA records real sales of PSA slabs (eBay, Goldin, Heritage, Fanatics and other auction houses) for every card,
// with the average and most recent price at each grade. It costs nothing and uses no eBay lookups, but psacard.com
// now asks visitors to sign in with a Collectors account. Make a free account just for Price Plot, sign in on
// psacard.com in Chrome, and paste the Cookie header of a psacard.com page into PSA_COOKIE in Render. It is only sent
// to psacard.com, never logged. Each card's prices are kept for 24 hours, and requests to PSA go out one at a time.
const PSA_COOKIE = (process.env.PSA_COOKIE || "").trim().replace(/^cookie:\s*/i, "");
if (PSA_COOKIE) console.log("PSA sign-in cookie: set");
const PSA_BASE = "https://www.psacard.com";
const PSA_HEAD = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8", "Accept-Language": "en-US,en;q=0.9" };
let psaChain = Promise.resolve(), psaLastErr = "", psaLastOk = 0;
const psaErr = (msg, code) => Object.assign(new Error(msg), { code });
// one request at a time, at least 0.8 s apart, following same-site redirects by hand so a sign-in redirect is caught
function psaGet(url) {
  const run = psaChain.then(async () => {
    try {
      let u = url;
      for (let hop = 0; hop < 4; hop++) {
        const r = await fetch(u, { headers: { ...PSA_HEAD, ...(PSA_COOKIE ? { Cookie: PSA_COOKIE } : {}) }, redirect: "manual", signal: AbortSignal.timeout(15000) });
        if (r.status >= 300 && r.status < 400) {
          const loc = new URL(r.headers.get("location") || "/", u);
          if (/signin|login/i.test(loc.href) || !/psacard\.com$/i.test(loc.hostname))
            throw psaErr(PSA_COOKIE ? "PSA's sign-in cookie has expired: copy a fresh one into PSA_COOKIE in Render" : "PSA prices need the PSA_COOKIE sign-in cookie in Render", "signin");
          u = loc.href; continue;
        }
        if (r.status === 403 || r.status === 429 || r.status === 503) throw psaErr("PSA is refusing requests from the server right now", "blocked");
        if (r.status === 404) throw psaErr("PSA has no page for that card", "missing");
        if (!r.ok) throw psaErr(`PSA returned ${r.status}`, "other");
        const text = await r.text();
        if (/just a moment|cf-chl|challenge-platform/i.test(text.slice(0, 4000)) && text.length < 40000) throw psaErr("PSA is refusing requests from the server right now", "blocked");
        psaLastOk = Date.now(); psaLastErr = "";
        return { text, url: u };
      }
      throw psaErr("PSA redirected too many times", "other");
    } catch (e) { psaLastErr = e.message; throw e; }
  });
  psaChain = run.catch(() => {}).then(() => new Promise((ok) => setTimeout(ok, 800)));
  return run;
}

const psaMoney = (v) => { const n = typeof v === "number" ? v : parseFloat(String(v ?? "").replace(/[$,\s]/g, "")); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null; };
const psaGradeKey = (g) => { const m = /(\d+(?:\.5)?)/.exec(String(g ?? "")); return m ? String(+m[1]) : /auth/i.test(String(g)) ? "Auth" : null; };
const psaText = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&middot;|&#183;/g, "·").replace(/\s+/g, " ");
// every JSON object embedded in the page's scripts (Next.js data, JSON-LD and the like)
function psaJsonBlobs(html) {
  const out = [];
  for (const m of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
    const body = m[1].trim(); if (!body || body.length < 20) continue;
    if (/^[\[{]/.test(body)) { try { out.push(JSON.parse(body)); continue; } catch {} }
    // self.__next_f.push([1,"...json..."]) chunks from Next.js
    for (const c of body.matchAll(/__next_f\.push\(\[\d+,\s*("(?:[^"\\]|\\.)*")\]\)/g)) {
      try { const s = JSON.parse(c[1]); const i = s.indexOf(":"); for (const part of [s, s.slice(i + 1)]) { try { out.push(JSON.parse(part)); break; } catch {} } } catch {}
    }
  }
  return out;
}
function psaWalk(v, fn, depth = 0) {
  if (!v || typeof v !== "object" || depth > 40) return;
  if (Array.isArray(v)) { for (const x of v) psaWalk(x, fn, depth + 1); return; }
  fn(v); for (const k in v) psaWalk(v[k], fn, depth + 1);
}
const psaKey = (o, re) => { for (const k in o) if (re.test(k) && o[k] != null && typeof o[k] !== "object") return o[k]; return undefined; };

// A card's page: prices by grade, and each recorded sale (date, grade, price, where it sold)
function psaParse(html) {
  const grades = {}, sales = [];
  const addSale = (t, grade, price, venue, cert) => {
    const g = psaGradeKey(grade), px = psaMoney(price), time = typeof t === "number" ? (t < 1e12 ? t * 1000 : t) : Date.parse(t);
    if (!g || !px || !(time > 0)) return;
    // the same sale read twice (page data and page text, dates in different time zones)
    if (sales.some((s) => s.grade === g && s.price === px && Math.abs(s.t - time) < 1.5 * 864e5)) return;
    sales.push({ t: time, grade: g, price: px, venue: String(venue || "").trim().slice(0, 40), cert: cert ? String(cert) : "" });
  };
  // 1) data embedded in the page
  for (const blob of psaJsonBlobs(html)) psaWalk(blob, (o) => {
    const grade = psaKey(o, /^(grade|gradeValue|cardGrade|psaGrade|gradeName)$/i);
    if (grade == null) return;
    const price = psaKey(o, /^(price|salePrice|soldPrice|realizedPrice|amount|finalPrice|hammerPrice)$/i), date = psaKey(o, /^(date|saleDate|soldDate|endDate|auctionDate|soldAt|dateSold)$/i);
    if (price != null && date != null) return addSale(date, grade, price, psaKey(o, /^(auctionHouse|venue|source|marketplace|seller|auctionHouseName)$/i), psaKey(o, /^(cert|certNumber|certNo)$/i));
    const avg = psaKey(o, /^(average|avg|averagePrice|avgPrice)$/i), last = psaKey(o, /^(mostRecent|mostRecentPrice|latestPrice|lastPrice|recentPrice)$/i), pop = psaKey(o, /^(population|pop|count|gradeCount)$/i);
    const g = psaGradeKey(grade);
    if (g && (avg != null || last != null)) grades[g] = { avg: psaMoney(avg), last: psaMoney(last), pop: Number(pop) || null, n: Number(psaKey(o, /^(sales|salesCount|numSales|count)$/i)) || null };
  });
  // 2) the page's text: the "prices by grade" table ("PSA 10 $227.50 $102.74 335 0") and the sales list
  const text = psaText(html);
  for (const m of text.matchAll(/\bPSA\s+(10|[1-9](?:\.5)?|1\.5|Auth)\s+(\$[\d,]+(?:\.\d+)?|-|—)\s+(\$[\d,]+(?:\.\d+)?|-|—)\s+([\d,]+)\s+([\d,]+)/g)) {
    const g = psaGradeKey(m[1]); if (!g || grades[g]) continue;
    grades[g] = { last: psaMoney(m[2]), avg: psaMoney(m[3]), pop: +m[4].replace(/,/g, "") || null, n: null };
  }
  {
    const dates = [...text.matchAll(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d{1,2}, \d{4}\b/g)];
    dates.forEach((d, i) => {
      const chunk = text.slice(d.index, Math.min(d.index + 220, i + 1 < dates.length ? dates[i + 1].index : text.length));
      const g = /\bPSA\s+(10|[1-9](?:\.5)?|1\.5)\b/.exec(chunk), p = /\$\s?([\d,]+(?:\.\d{1,2})?)/.exec(chunk);
      const v = /\b(eBay|Goldin|Heritage|Fanatics(?: Collect)?|PWCC|ALT|Probstein|Memory Lane|REA|Lelands|Courtyard|Whatnot|[A-Z][\w&' ]{1,25} Auctions?)\b/.exec(chunk);
      if (g && p) addSale(d[0], g[1], p[1], v && v[1]);
    });
  }
  sales.sort((a, b) => b.t - a.t);
  const title = (/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html) || /<title>([\s\S]*?)<\/title>/i.exec(html) || [])[1];
  return { grades, sales: sales.slice(0, 400), title: title ? psaText(title).trim().slice(0, 160) : "" };
}

const psaMem2 = new Map();
async function psaApr(spec) {
  spec = String(spec).replace(/\D/g, ""); if (!spec) throw psaErr("No PSA card id", "other");
  const m = psaMem2.get(spec); if (m && Date.now() - m.at < 24 * 3600e3) return m;
  const saved = await kv.get("psaapr:" + spec); if (saved) { psaMem2.set(spec, saved); return saved; }
  const { text, url } = await psaGet(`${PSA_BASE}/spec/psa/${spec}`);
  const d = { spec, url, at: Date.now(), ...psaParse(text) };
  if (!Object.keys(d.grades).length && !d.sales.length) throw psaErr("PSA's page for this card had no prices Price Plot could read", "unreadable");
  psaMem2.set(spec, d); await kv.set("psaapr:" + spec, d, 24 * 3600);
  return d;
}

// The price for one grade: the middle of recent sales at that grade, else PSA's own average for the grade
function psaPick(d, grade) {
  const g = psaGradeKey(grade), now = Date.now(), med = (a) => { a = a.slice().sort((u, w) => u - w); const n = a.length; return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2; };
  const at = d.sales.filter((s) => s.grade === g), r90 = at.filter((s) => now - s.t <= 90 * 864e5).slice(0, 12);
  if (r90.length >= 3) return { px: med(r90.map((s) => s.price)), note: `PSA sales record · middle of ${r90.length} sales, last 90 days`, n: r90.length };
  const yr = at.filter((s) => now - s.t <= 365 * 864e5).slice(0, 5);
  if (yr.length) { const days = Math.max(1, Math.round((now - yr[0].t) / 864e5)); return { px: med(yr.map((s) => s.price)), note: `PSA sales record · ${yr.length === 1 ? "1 sale" : "middle of " + yr.length + " sales"}, newest ${days} day${days === 1 ? "" : "s"} ago`, n: yr.length }; }
  const row = d.grades[g];
  if (row && (row.last || row.avg)) {
    if (at[0]) { const days = Math.round((now - at[0].t) / 864e5); return { px: at[0].price, note: `PSA sales record · last sale ${days > 365 ? Math.round(days / 365) + "+ years" : days + " days"} ago`, n: 1, old: true }; }
    return row.last ? { px: row.last, note: "PSA sales record · most recent sale", n: 1 } : { px: row.avg, note: "PSA sales record · average of recorded sales", n: row.n };
  }
  return { px: null, note: `PSA has no recorded sales at PSA ${g}`, n: 0 };
}

// Find PSA's id for a card using what TCGplayer knows about it: name, card number, set, the set's year, printing
// (1st Edition, reverse holo...) and language. PSA's search gives the candidates; each is scored on how many of those
// line up. A match you confirm (or one made from a slab's cert number) is saved for good, per TCGplayer card and printing.
const psaWords = (s) => norm(String(s || "")).replace(/\([^)]*\)/g, " ").split(/[^a-z0-9]+/).filter((w) => w && !["the", "of", "and", "pokemon", "card", "cards", "holo", "ex", "rare", "en", "tcg"].includes(w));
const psaNum = (n) => String(n || "").split("/")[0].replace(/^#/, "").replace(/^0+(?=\d)/, "").toLowerCase();
const psaMapKey = (tcgId, print) => tcgId ? `psamap:${String(tcgId).replace(/\D/g, "")}|${/1st/i.test(print || "") ? "1st" : /reverse/i.test(print || "") ? "rev" : /shadowless/i.test(print || "") ? "sl" : "std"}` : "";
async function psaSetYear(set, jp) {
  if (!set || jp) return null;
  const key = "psayear:" + norm(set), hit = await kv.get(key); if (hit) return hit.y || null;
  let y = null;
  try { const c = (await ptcg(`set.name:"${String(set).replace(/"/g, "")}"`, 1))[0]; y = Number(String(c?.set?.releaseDate || "").slice(0, 4)) || null; } catch { return null; }
  await kv.set(key, { y }, 180 * 86400); return y;
}
async function psaFind(name, num, set, jp, print, tcgId) {
  const mk = psaMapKey(tcgId, print);
  if (mk) { const m = await kv.get(mk); if (m && m.spec) return { ...m, sure: true, saved: true }; }
  const key = ["psaspec2", tcgId || "", norm(name), psaNum(num), norm(set || ""), jp ? "jp" : "", norm(print || "")].join("|");
  const saved = await kv.get(key); if (saved) return saved;
  const nameW = psaWords(name), setW = psaWords(set).filter((w) => !nameW.includes(w)), n = psaNum(num), year = await psaSetYear(set, jp);
  const want1st = /1st|first ed/i.test(print || "") || /\b1st\b/i.test(name), wantRev = /reverse/i.test(print || ""), wantSl = /shadowless/i.test([print, name, set].join(" "));
  const wantStamp = /stamp|staff|prerelease|pre-release/i.test(name);
  if (!nameW.length) throw psaErr("Need the card's name to find it on PSA", "other");
  const cands = new Map();
  const add = (spec, label, number, setName) => { spec = String(spec || "").replace(/\D/g, ""); if (!spec) return; const c = cands.get(spec) || { spec, label: "", number: "", set: "" }; c.label ||= String(label || ""); c.number ||= String(number || ""); c.set ||= String(setName || ""); cands.set(spec, c); };
  // two searches: name with number, and name with set (PSA's search can miss the card with one or the other)
  const qs = [...new Set([[name.replace(/\([^)]*\)/g, " "), n].filter(Boolean).join(" "), set ? [name.replace(/\([^)]*\)/g, " "), set].join(" ") : ""].map((q) => q.replace(/\s+/g, " ").trim()).filter(Boolean))];
  for (const q of qs) {
    const { text: html } = await psaGet(`${PSA_BASE}/auctionprices/search?q=${encodeURIComponent(q)}`);
    for (const blob of psaJsonBlobs(html)) psaWalk(blob, (o) => {
      const spec = psaKey(o, /^(specId|specID|SpecID|spec_id)$/); if (spec == null) return;
      add(spec, [psaKey(o, /^(year|Year)$/), psaKey(o, /^(subject|Subject|name|title|description|cardName)$/), psaKey(o, /^(variety|Variety)$/)].filter(Boolean).join(" "), psaKey(o, /^(cardNumber|CardNumber|number|cardNo)$/), psaKey(o, /^(setName|SetName|brand|Brand|set|category)$/));
    });
    for (const m of html.matchAll(/href="(\/(?:auctionprices\/[a-z0-9-]+\/([^/"?#]+)\/([^/"?#]+)\/(\d+)|spec\/psa\/(\d+))[^"]*)"(?=([\s\S]{0,400}))/gi)) {
      const near = psaText(m[6].split(/<a\b|href=/i)[0].replace(/^[^>]*>/, "")), num2 = (/#\s?([A-Za-z]{0,4}\d{1,4}[a-z]?)\b/.exec(near) || [])[1] || "";
      add(m[4] || m[5], near.slice(0, 140) || (m[3] ? m[3].replace(/-/g, " ") : ""), num2, m[2] ? m[2].replace(/-/g, " ") : "");
    }
  }
  const scored = [...cands.values()].map((c) => {
    const txt = norm(c.set + " " + c.label), lw = psaWords(txt), all = new Set(lw);
    if (!nameW.every((w) => all.has(w) || all.has(w + "s"))) return null;
    let s = 10; const why = [];
    const cn = psaNum(c.number);
    if (n && cn) { if (cn !== n) return null; s += 8; why.push("number"); }
    const cy = +((/\b(19[89]\d|20[0-4]\d)\b/.exec(c.set + " " + c.label) || [])[1] || 0);
    if (year && cy) { if (cy === year) { s += 4; why.push("year"); } else if (Math.abs(cy - year) === 1) s += 1; else s -= 6; }
    if (setW.length) { const f = setW.filter((w) => all.has(w)).length / setW.length; s += Math.round(6 * f); if (f >= 0.5) why.push("set"); else if (f === 0) s -= 3; }
    const isJp = all.has("japanese") || all.has("japan");
    s += jp ? (isJp ? 4 : -8) : isJp ? -8 : 0;
    const has1st = /\b1st\b|first edition/.test(txt), hasRev = /\breverse\b|rev foil/.test(txt), hasSl = /shadowless/.test(txt), hasStamp = /\bstamp|staff|prerelease|pre release/.test(txt);
    if (want1st !== has1st) s -= 8; if (wantRev !== hasRev) s -= 6; if (wantSl !== hasSl) s -= 6; if (!wantStamp && hasStamp) s -= 4;
    const setTxt = c.set.replace(/\b[a-z]/g, (x) => x.toUpperCase()), lbl = c.label.replace(/\s+/g, " ").trim();
    return { spec: c.spec, label: [setTxt, lbl, cn && !lbl.includes("#") ? "#" + c.number : ""].filter(Boolean).join(" · "), s, numOk: why.includes("number"), why };
  }).filter(Boolean).sort((a, b) => b.s - a.s);
  const list = scored.slice(0, 8).map((c) => ({ spec: c.spec, label: c.label.slice(0, 140) }));
  if (!scored.length) throw Object.assign(psaErr("PSA's sales record has no card matching that name" + (n ? " and number" : ""), "nomatch"), { cands: [] });
  const top = scored[0], gap = scored[1] ? top.s - scored[1].s : 99;
  // too close to call: show the choices instead of guessing
  if (gap < 3 && !(top.numOk && gap > 0)) throw Object.assign(psaErr("PSA has several cards that could be this one: pick the right one", "ambiguous"), { cands: list });
  const hit = { spec: top.spec, label: top.label.slice(0, 140), sure: top.numOk && (top.why.includes("year") || top.why.includes("set")) && gap >= 3, cands: list };
  await kv.set(key, hit, 30 * 86400);
  return hit;
}

async function psaCertSpec(n) {
  let hit = psaMem.get(n) || (await kv.get("psa:" + n));
  if ((!hit || !hit.spec) && PSA_TOKEN) {
    const r = await fetch("https://api.psacard.com/publicapi/cert/GetByCertNumber/" + n, { headers: { Authorization: "bearer " + PSA_TOKEN }, signal: AbortSignal.timeout(12000) });
    const j = r.ok ? await r.json().catch(() => null) : null; const c = psaCard(j);
    if (c) { hit = c; psaMem.set(n, c); await kv.set("psa:" + n, c, 90 * 86400); }
  }
  return hit && hit.spec ? hit.spec : null;
}

app.get("/api/psaprice/check", (req, res) => res.json({ on: !!PSA_COOKIE, lastError: psaLastErr || null, lastOk: psaLastOk || null }));
// ?grade=PSA 10 plus one of: spec (PSA's card id), cert (a slab's cert number), or name + num (+ set, jp=1)
app.get("/api/psaprice", async (req, res) => {
  if (!PSA_COOKIE) return res.status(503).json({ error: "PSA prices aren't set up yet", off: true });
  const grade = String(req.query.grade || "10");
  if (!psaGradeKey(grade)) return res.status(400).json({ error: "Which PSA grade?" });
  try {
    let spec = String(req.query.spec || "").replace(/\D/g, ""), match = null;
    const cert = String(req.query.cert || "").replace(/\D/g, "");
    const tcgId = String(req.query.tcg || "").replace(/\D/g, "").slice(0, 12), print = String(req.query.print || "").slice(0, 40);
    if (!spec && cert.length >= 6) { spec = (await psaCertSpec(cert)) || ""; if (spec && tcgId) await kv.set(psaMapKey(tcgId, print), { spec, label: "matched by cert number", by: "cert" }); }
    if (!spec) { match = await psaFind(String(req.query.name || "").slice(0, 120), String(req.query.num || "").slice(0, 20), String(req.query.set || "").slice(0, 80), req.query.jp === "1", print, tcgId); spec = match.spec; }
    const d = await psaApr(spec), pick = psaPick(d, grade), g = psaGradeKey(grade);
    res.json({ spec, url: d.url, title: d.title, label: match && match.label && match.by !== "cert" ? match.label : d.title, saved: !!(match && match.saved), match, grade: g, ...pick, sure: !match || match.sure, grades: d.grades, sales: d.sales.filter((s) => s.grade === g).slice(0, 30), at: d.at });
  } catch (e) {
    if (!e.code) throw e;
    res.status(e.code === "signin" || e.code === "blocked" ? 502 : 404).json({ error: e.message, code: e.code, cands: e.cands || [] });
  }
});
// "Not this card?": the PSA card picked for a TCGplayer card and printing, saved for everyone from now on
app.post("/api/psamatch", express.json({ limit: "4kb" }), async (req, res) => {
  const b = req.body || {}, spec = String(b.spec || "").replace(/\D/g, "").slice(0, 12), mk = psaMapKey(b.tcg, b.print);
  if (!spec || !mk) return res.status(400).json({ error: "Need the TCGplayer card and the PSA card" });
  await kv.set(mk, { spec, label: String(b.label || "").slice(0, 140), by: "user", at: Date.now() });
  res.json({ ok: true });
});
// Hidden: how a PSA card page reads, to check the setup or fix the reader if PSA changes its pages. /api/psaprice/debug?spec=544027
app.get("/api/psaprice/debug", async (req, res) => {
  if (!PSA_COOKIE) return res.json({ on: false });
  const spec = String(req.query.spec || "544027").replace(/\D/g, "");
  try {
    const { text, url } = await psaGet(`${PSA_BASE}/spec/psa/${spec}`), d = psaParse(text);
    res.json({ on: true, url, bytes: text.length, title: d.title, grades: d.grades, salesFound: d.sales.length, firstSales: d.sales.slice(0, 5), scripts: psaJsonBlobs(text).length, textStart: psaText(text).slice(0, 1500) });
  } catch (e) { res.json({ on: true, error: e.message, code: e.code || null }); }
});

// Printing names differ between sources: Collectr's "1st Edition Holofoil" is TCGplayer's "1st Edition" on vintage
// cards, and a plain "Holofoil" there is the "Unlimited" one. Finds the same printing in a product's list (or null).
const printKey = (p) => { p = String(p || "").toLowerCase(); return /1st|first ed/.test(p) ? "1st" : /reverse/.test(p) ? "rev" : /shadowless/.test(p) ? "sl" : /unlimited/.test(p) ? "unl" : /holo/.test(p) ? "holo" : /normal/.test(p) ? "norm" : p; };
function matchPrint(want, prints) {
  if (!want || !prints || !prints.length) return null;
  const w = String(want).toLowerCase(), ex = prints.find((p) => String(p).toLowerCase() === w); if (ex) return ex;
  const k = printKey(want), plain = (x) => x === "holo" || x === "norm" || x === "unl";
  const same = prints.filter((p) => { const pk = printKey(p); return pk === k || (plain(k) && plain(pk) && (k === "unl" || pk === "unl")); });
  if (!same.length) return null;
  const holo = /holo/i.test(want) && !/reverse/i.test(want);
  return same.find((p) => /holo/i.test(p) === holo) || same[0];
}
app.get("/api/tcgprice", async (req, res) => {
  const id = String(req.query.id || "").replace(/\D/g, "").slice(0, 12);
  if (!id) return res.status(400).json({ error: "Missing TCGplayer product id" });
  try { res.json(await tcgMarket(id, req.query.cond, req.query.print, req.query.jp === "1", req.query.live === "1")); }
  catch (e) { res.status(502).json({ error: e.message }); }
});
// one card's TCGplayer market price for a condition and printing. live: at most 3 hours old (trades, alerts, the scanner);
// otherwise up to a day old
async function tcgMarket(id, condIn, printIn, jp, live) {
  const cond = tpCond(condIn) || "Near Mint", print = String(printIn || "").toLowerCase().trim();
  {
    const rows = { list: await tpLatest(id, live ? 3 * 3600e3 : undefined) };
    const langOk = (r) => !r.lang || (jp ? /japan/i.test(r.lang) : /english/i.test(r.lang));
    let pool = rows.list.filter(langOk); if (!pool.length) pool = rows.list;
    const prints = [...new Set(pool.map((r) => r.print.toLowerCase()))];
    // the card's printing when TCGplayer has it; otherwise the printing with a Near Mint price (or any)
    let use = matchPrint(print, prints);
    if (!use) use = (pool.find((r) => r.cond === "Near Mint") || pool[0] || {}).print?.toLowerCase() ?? null;
    const same = pool.filter((r) => r.print.toLowerCase() === use);
    const exact = same.find((r) => r.cond === cond);
    if (exact) return { market: exact.m, cond, print: exact.print, est: false, ...(live ? { live: true } : {}) };
    // no sales in this condition: estimate from Near Mint with the usual condition discount
    const nm = same.find((r) => r.cond === "Near Mint");
    if (nm) return { market: +(nm.m * COND_STEP[cond]).toFixed(2), cond, print: nm.print, est: true };
    // sealed products are listed as "Unopened" rather than a card condition
    const sealed = same.find((r) => !r.cond) || pool.find((r) => !r.cond);
    if (sealed) return { market: sealed.m, cond: "Unopened", print: sealed.print, est: false };
    // no Near Mint sales either: estimate from the nearest condition that sold, in the same printing
    const near = same.filter((r) => COND_STEP[r.cond]).sort((a, b) => Math.abs(COND_STEP[a.cond] - COND_STEP[cond]) - Math.abs(COND_STEP[b.cond] - COND_STEP[cond]))[0];
    if (near) return { market: +(near.m * COND_STEP[cond] / COND_STEP[near.cond]).toFixed(2), cond, print: near.print, est: true, from: near.cond };
    return { market: null, cond, print: null, est: false, why: pool.length ? "no TCGplayer sales for this printing" : "no TCGplayer sales in the past year" };
  }
}
const tpCache = new Map();
app.get("/api/tcgplayer", async (req, res) => {
  const id = String(req.query.id || "").replace(/\D/g, "").slice(0, 12);
  if (!id) return res.status(400).json({ error: "Missing TCGplayer product id" });
  const hit = tpCache.get(id);
  if (hit && hit.exp > Date.now()) return res.json(hit.data);
  const warnings = [];
  const [s, l, hi] = await Promise.all([
    tpSales(id, true).catch((e) => (console.error("tcg sales:", e.message), warnings.push("Sold sales unavailable: " + e.message), null)),
    tpListings(id).catch((e) => (console.error("tcg listings:", e.message), warnings.push("Live listings unavailable: " + e.message), null)),
    tpHistory(id).catch((e) => (console.error("tcg history:", e.message), warnings.push("Weekly sales history unavailable: " + e.message), null)),
  ]);
  const key = "tcgsold:" + id;
  const bucket = await bucketFor(key);
  for (const x of s || []) bucket[[x.date, x.price, x.cond, x.print, x.lang, x.qty].join("|")] = x;
  for (const [k, x] of Object.entries(bucket)) if (Date.now() - new Date(x.date) > YEAR) delete bucket[k];
  if (s && s.length) await saveBucket(key);
  if (TP_COOKIE && s && s.length > 0 && s.length <= 5) warnings.push("Only a few recent sales came back even with the TCGplayer sign-in cookie, so it may have expired; copy a fresh one into TCGPLAYER_COOKIE in Render.");
  const sold = Object.values(bucket);
  if (!sold.length && !l && !hi) return res.status(502).json({ error: warnings.join(" ") });
  const data = { sold, listings: l || [], hist: hi || [], recent: s ? s.length : 0, soldErr: !s, warnings, url: `https://www.tcgplayer.com/product/${id}` };
  // a failed lookup is retried after 5 minutes instead of the usual cache time
  keep(tpCache, id, { exp: Date.now() + (s && l ? LISTINGS_CACHE_MIN : 5) * 60000, data }, 300);
  res.json(data);
});

// Card pictures for the Portfolio tab. Collectr's catalog comes from TCGplayer, so each card is looked up in
// TCGplayer's own search (covers raw, Japanese, sealed, Yu-Gi-Oh!, One Piece, Magic), and its product image is used.
// Pokémon cards fall back to pokemontcg.io if TCGplayer doesn't answer. Found pictures are remembered for 30 days
// (in the Upstash database when set), and misses for 1 day, so each card is only looked up once.
const imgCache = new Map(), imgMiss = new Map(); // found, and not found (tried again after a day)
let tpFindErrAt = 0; // when TCGplayer's search last failed, so an outage isn't remembered as "no such card"
const imgWords = (t) => norm(t).replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w && !["the", "of", "and", "pokemon", "tcg"].includes(w));
const sameWords = (a, b) => { const A = imgWords(a), B = new Set(imgWords(b)); if (!A.length || !B.size) return 0; return A.filter((w) => B.has(w)).length / Math.max(A.length, B.size); };
const cardNo = (n) => { const m = /^\s*([a-z]*)0*(\d+)([a-z]*)/i.exec(String(n || "").split("/")[0]); return m ? (m[1] + m[2] + m[3]).toLowerCase() : String(n || "").toLowerCase().trim(); };
const TP_LINES = { pokemon: null, yugioh: "yugioh", "one piece": "one-piece-card-game", "magic: the gathering": "magic" };
// A card's language from its name, set and category, the way Collectr marks them: "Charizard (JP)", "Base Set (Japanese)",
// "Pokemon Japan", "(CN)", "Simplified Chinese", "Korean"… "" means English (or not stated).
function cardLang(name, set, cat) {
  const t = [name, set, cat].join(" ");
  if (/\(jp\)|japan|japanese/i.test(t)) return "jp";
  if (/\(cn\)|\(sc\)|\(tc\)|chinese|china|\bs-?chinese\b|\bt-?chinese\b/i.test(t)) return "cn";
  if (/\(kr\)|korean|korea/i.test(t)) return "kr";
  if (/\((?:de|fr|it|es|pt|th|id)\)|german|french|italian|spanish|portuguese|thai|indonesian/i.test(t)) return "other";
  return "";
}
// the name and set without the language marks, so they match TCGplayer's Japanese products
const langClean = (s) => String(s || "").replace(/\s*\((?:jp|japanese|japan|cn|kr)\)\s*/gi, " ").replace(/\b(?:japanese|japan)\b/gi, " ").replace(/\s+/g, " ").trim();
async function tpFind(q, lines) { try { return await tpFindRun(q, lines); } catch (e) { tpFindErrAt = Date.now(); throw e; } }
async function tpFindRun(q, lines) {
  const j = await tpPost("https://mp-search-api.tcgplayer.com/v1/search/request?" + new URLSearchParams({ q: q.slice(0, 120), isList: "false" }), {
    algorithm: "sales_synonym_v2", from: 0, size: 24,
    filters: { term: lines ? { productLineName: lines } : {}, range: {}, match: {} },
    listingSearch: { context: { cart: {} }, filters: { term: { sellerStatus: "Live", channelId: 0 }, range: { quantity: { gte: 1 } }, exclude: { channelExclusion: 0 } } },
    context: { cart: {}, shippingCountry: "US", userProfile: {} }, settings: { useFuzzySearch: true, didYouMean: {} }, sort: {},
  });
  return ((j.results || [])[0] || {}).results || [];
}
// Japanese cards: only TCGplayer's Japanese products, searched a few ways (Collectr's Japanese set names often differ
// from TCGplayer's, e.g. "Base Set (Japanese)" is TCGplayer's "Expansion Pack"), so the card number and name decide.
// The set and (when TCGplayer has one) the number have to match: a wrong picture or price is worse than none.
// Collectr's names for the vintage Japanese sets (with "(Japanese)" taken off) and TCGplayer's for the same sets.
// TCGplayer's "Expansion Pack" is the Japanese Base Set (product 575604 is its Charizard).
const JP_SETS = { "base set": "Expansion Pack", "base": "Expansion Pack", "jungle": "Pokemon Jungle", "fossil": "Mystery of the Fossils",
  "team rocket": "Rocket Gang", "gym heroes": "Leaders' Stadium", "gym challenge": "Challenge from the Darkness",
  "neo genesis": "Gold, Silver, to a New World...", "neo discovery": "Crossing the Ruins...", "neo revelation": "Awakening Legends", "neo destiny": "Darkness, and to Light..." };
async function imgFromTcgplayerJp(name, set, num) {
  const nm = langClean(name).replace(/\s*\(\d+\)\s*$/, ""), st = langClean(set), alias = JP_SETS[norm(st).replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim()] || "", n = /[a-z0-9]/i.test(num) ? cardNo(num) : "", seen = new Map(); // "-" (no number, as on old Japanese cards) is no number
  for (const q of [alias ? `${nm} ${alias}` : "", `${nm} ${st}`, n ? `${nm} ${n}` : "", nm]) {
    if (!q) continue;
    for (const r of await tpFind(q, ["pokemon-japan"]).catch(() => [])) { const id = String(Math.round(Number(r.productId) || 0)); if (id !== "0" && !seen.has(id)) seen.set(id, r); }
    if (seen.size >= 24) break;
  }
  // Old Japanese sets have no set numbers: Collectr lists their Pokédex number instead (Metapod 011, Exeggcute 102),
  // which TCGplayer doesn't use. So for the vintage sets (the ones TCGplayer names differently) the number is ignored
  // and the name and set decide.
  const useN = alias ? "" : n, tot = (/\/\s*0*([a-z0-9]+)/i.exec(String(num || "")) || [])[1] || "";
  // set names compared loosely: "Miracle Twins" is TCGplayer's "SM11: Miracle Twin" (set codes and plurals don't count)
  const sw = (t) => imgWords(t).filter((w) => !/^[a-z]{1,4}\d{1,3}[a-z]?$/.test(w)).map((w) => w.replace(/s$/, ""));
  const setSim = (a, b) => { const A = sw(a), B = new Set(sw(b)); if (!A.length || !B.size) return 0; return A.filter((w) => B.has(w)).length / Math.max(A.length, B.size); };
  let best = null, bs = 0; const byName = [];
  for (const [id, r] of seen) {
    const rn = r.customAttributes?.number || (/\s-\s([\w/]+)$/.exec(r.productName || "") || [])[1] || "";
    const nameSc = sameWords(nm, String(r.productName || "").replace(/\s-\s[\w/]+$/, "").replace(/\s*\([^)]*\)\s*/g, " "));
    if (nameSc < 0.5) continue;
    if (/jumbo|oversize/i.test((r.productName || "") + " " + (r.setName || "")) !== /jumbo|oversize/i.test(name + " " + set)) continue; // not the jumbo version
    // the set has to match too (by its name or TCGplayer's name for it): a Charizard numbered 006 from another
    // Japanese set is a different card
    const setSc = Math.max(setSim(st, r.setName || ""), alias ? setSim(alias, r.setName || "") : 0);
    // a full number with its set total (063/101) is specific enough on its own: Collectr's English names for newer
    // Japanese sets often aren't TCGplayer's ("Mask of Change" is TCGplayer's "SV6: Transformation Mask")
    const rt = (/\/\s*0*([a-z0-9]+)/i.exec(rn) || [])[1] || "", full = !!(useN && tot && rn && cardNo(rn) === useN && rt.toLowerCase() === tot.toLowerCase());
    if (st && setSc < 0.34 && !full) continue;
    if (nameSc === 1 && setSc >= 0.5) byName.push({ id, r });
    if (useN && rn && cardNo(rn) !== useN) continue;
    if (useN && !rn && setSc < 0.5) continue;
    const sc = nameSc * 3 + setSc * 2 + (useN && rn ? 4 : 0);
    if (sc > bs) { bs = sc; best = { id, market: Number(r.marketPrice) > 0 ? Number(r.marketPrice) : null }; }
  }
  // the number didn't match anything, but exactly one card in that set has this name: that's the card
  // (Collectr's numbers for older Japanese cards often aren't TCGplayer's)
  if (!best && byName.length === 1) { const r = byName[0].r; best = { id: byName[0].id, market: Number(r.marketPrice) > 0 ? Number(r.marketPrice) : null }; bs = 3; }
  return best && bs >= 3 ? { img: `https://tcgplayer-cdn.tcgplayer.com/product/${best.id}_200w.jpg`, big: `https://tcgplayer-cdn.tcgplayer.com/product/${best.id}_400w.jpg`, tcgId: best.id, market: best.market, jp: true } : null;
}
async function imgFromTcgplayer(name, set, num, cat) {
  const line = TP_LINES[String(cat || "").toLowerCase()];
  const lines = line ? [line] : /pokemon/i.test(cat || "pokemon") ? ["pokemon"] : null; // English Pokémon cards: never a Japanese product
  // "&" and brackets confuse TCGplayer's search ("Reshiram & Charizard GX Sun & Moon Promo" found nothing)
  const clean = (t) => String(t || "").replace(/[&()]/g, " ").replace(/\s+/g, " ").trim();
  const n = /[a-z0-9]/i.test(num) ? cardNo(num) : "";
  // promo numbers like SM247 or SWSH050 name one card on their own, so the set name doesn't have to match
  // (Collectr's "Sun & Moon Promo" is TCGplayer's "SM Promos")
  const promo = /^[a-z]{2,5}\d{1,4}$/i.test(String(num || "").trim());
  const wantJumbo = /jumbo|oversize/i.test(name + " " + set);
  let best = null, bs = 0; const seen = new Set();
  for (const q of [`${clean(name)} ${clean(set)}`, n ? `${clean(name)} ${String(num).split("/")[0]}` : "", clean(name)]) {
    if (!q.trim()) continue;
    for (const r of await tpFind(q, lines).catch(() => [])) {
      const id = String(Math.round(Number(r.productId) || 0)); if (id === "0" || seen.has(id)) continue; seen.add(id);
      const rn = r.customAttributes?.number || (/\s-\s([\w/]+)$/.exec(r.productName || "") || [])[1] || "";
      const nameSc = sameWords(name, String(r.productName || "").replace(/\s-\s[\w/]+$/, ""));
      let sc = sameWords(set, r.setName || "") * 4 + nameSc * 3;
      if (n && rn) sc += cardNo(rn) === n ? (promo && nameSc >= 0.6 ? 8 : 4) : -2;
      if (!line && !/pokemon/i.test(r.productLineName || "pokemon")) sc -= 3;
      // many promos also come as a jumbo (oversized) card with the same name and number: only pick that one when it's the jumbo
      if (/jumbo|oversize/i.test((r.productName || "") + " " + (r.setName || "")) !== wantJumbo) sc -= 8;
      if (sc > bs) { bs = sc; best = { id, set: r.setName, market: Number(r.marketPrice) > 0 ? Number(r.marketPrice) : null, num: !!(n && rn && cardNo(rn) === n) }; }
    }
    if (best && best.num && bs >= 7) break; // the right number and name: no need to search again
  }
  return best && bs >= 3 ? { img: `https://tcgplayer-cdn.tcgplayer.com/product/${best.id}_200w.jpg`, big: `https://tcgplayer-cdn.tcgplayer.com/product/${best.id}_400w.jpg`, tcgId: best.id, market: best.market } : null;
}
async function imgFromPokemonTcg(name, set, num) {
  // pokemontcg.io spells GX and EX cards with a hyphen: "Reshiram & Charizard-GX", "Charizard-EX"
  const clean = name.replace(/\s*\([^)]*\)\s*/g, " ").replace(/["\\]/g, "").trim().replace(/\s+(GX|EX)$/, "-$1"); if (!clean) return null;
  const n = cardNo(num);
  const q = [`name:"${clean}"`, ...(n ? [`number:${n}`] : [])].join(" ");
  const r = await fetch("https://api.pokemontcg.io/v2/cards?" + new URLSearchParams({ q, pageSize: "40", select: "id,name,number,set,images,tcgplayer" }), { headers: PTCG_KEY ? { "X-Api-Key": PTCG_KEY } : {}, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error("pokemontcg.io returned " + r.status);
  const cards = (await r.json()).data || [];
  let best = null, bs = -1;
  for (const c of cards) { const sc = sameWords(set, c.set?.name || "") + (cardNo(c.number) === n ? 1 : 0); if (sc > bs) { bs = sc; best = c; } }
  const mk = best && Object.values(best.tcgplayer?.prices || {}).map((p) => p.market).find((v) => v > 0);
  return best && (bs > 0.3 || cards.length === 1) ? { img: best.images?.small, big: best.images?.large, tcgId: null, market: mk || null } : null;
}
app.get("/api/cardimg", async (req, res) => {
  const name = String(req.query.name || "").trim().slice(0, 100), set = String(req.query.set || "").trim().slice(0, 100);
  const num = String(req.query.num || "").trim().slice(0, 20), cat = String(req.query.cat || "").trim().slice(0, 40);
  if (!name) return res.status(400).json({ error: "Missing name" });
  // Japanese, Chinese, Korean and other-language cards never fall back to an English card: pokemontcg.io only has
  // English cards, and an English picture (and price) for a Japanese card is wrong. TCGplayer sells Japanese cards
  // but no Chinese or Korean ones, so those keep the picture Collectr gave them, or none.
  const lang = cardLang(name, set, cat);
  const key = (lang ? (lang === "cn" ? "img8:" : "img7:") + lang + ":" : "img2:") + [cat, set, name, num].map((x) => norm(x)).join("|");
  const miss = imgMiss.get(key); if (miss && miss.exp > Date.now()) return res.json(miss.out);
  const hit = imgCache.get(key) || (await kv.get(key));
  if (hit) return hit.img || hit.tcgId ? imgCache.set(key, hit) : 0, res.json(hit);
  let found = null; const t0 = Date.now();
  if (lang === "jp") { try { found = await imgFromTcgplayerJp(name, set, num); } catch (e) { console.error("card picture (TCGplayer Japan):", e.message); } }
  else if (lang === "cn") { try { found = await imgFromTcgdexCn(name, set, num); } catch (e) { console.error("card picture (TCGdex):", e.message); } }
  else if (!lang) {
    try { found = await imgFromTcgplayer(name, set, num, cat); } catch (e) { console.error("card picture (TCGplayer):", e.message); }
    if (!found && /pokemon/i.test(cat || "pokemon")) { try { found = await imgFromPokemonTcg(name, set, num); } catch (e) { console.error("card picture (pokemontcg):", e.message); } }
  }
  const out = found || { img: null, ...(lang ? { lang } : {}) };
  if (found) keep(imgCache, key, out, 5000); else if (tpFindErrAt >= t0) return res.json(out); else keep(imgMiss, key, { exp: Date.now() + 864e5, out }, 2000);
  await kv.set(key, out, found ? 30 * 864e2 : 864e2);
  res.json(out);
});

// A card's full collector number ("55/122") from TCGplayer, for cards saved with just "55". Found by TCGplayer
// product id (or name, set and number); remembered for six months.
app.get("/api/cardnum", async (req, res) => {
  const id = String(req.query.id || "").replace(/\D/g, "").slice(0, 12), name = String(req.query.name || "").trim().slice(0, 100), set = String(req.query.set || "").trim().slice(0, 100), num = String(req.query.num || "").trim().slice(0, 20);
  if (!name) return res.status(400).json({ error: "Missing name" });
  const key = "num:" + (id || [set, name, num].map((x) => norm(x)).join("|")), hit = imgCache.get(key) || (await kv.get(key));
  if (hit) return imgCache.set(key, hit), res.json(hit);
  let out = { num: "" };
  try {
    for (const q of [`${name} ${set}`, `${name} ${num}`]) {
      const list = await tcgScan(q, { size: 50 });
      const m = (id && list.find((c) => c.tcgId === id)) || (!id && list.find((c) => norm(c.name) === norm(name) && sameWords(set, c.set || "") >= 0.5 && cardNo(c.raw) === cardNo(num)));
      if (m && m.raw) { out = { num: m.raw }; break; }
    }
  } catch (e) { return res.status(502).json({ error: "TCGplayer didn't answer" }); }
  imgCache.set(key, out); await kv.set(key, out, out.num ? 180 * 864e2 : 7 * 864e2);
  res.json(out);
});

// Hand-off codes: a Collectr import read in Safari can be picked up in the home-screen app (which keeps its own,
// separate storage). The cards wait here for 30 minutes under a short code and are deleted once picked up.
const handoffs = new Map();
app.post("/api/handoff", express.json({ limit: "8mb" }), async (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 20000) : null;
  if (!items || !items.length) return res.status(400).json({ error: "No cards to hand off" });
  const abc = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; let code = "";
  for (let i = 0; i < 6; i++) code += abc[crypto.randomInt(abc.length)];
  const data = { items, made: Date.now() };
  handoffs.set(code, data); setTimeout(() => handoffs.delete(code), 30 * 60e3).unref?.();
  await kv.set("handoff:" + code, data, 30 * 60);
  res.json({ code });
});
// The Collectr bookmark sends the cards here with an ordinary form submit (from the showcase tab itself), and the
// browser is sent straight on to Price Plot with a code that picks them up.
// Hidden: sold-lookup usage this month (CompsAPI), not linked anywhere in the app. Open /api/usage to see it.
app.get("/api/usage", async (req, res) => {
  if (kv.on && !usageLoaded) { usage = (await kv.get("usage")) || usage; usageLoaded = true; }
  if (!compsLog.length) { const saved = await kv.get("compslog"); if (Array.isArray(saved)) compsLog.push(...saved); }
  // CompsAPI's own count of this month's requests (doesn't use a request)
  const qt0 = await compsQuota(true), service = qt0 ? qt0.raw : COMPS_KEY ? { error: "CompsAPI didn't answer" } : null;
  // ?test=card search: one live lookup (uses 1 sold lookup), showing exactly what came back and what Price Plot keeps
  let test;
  const tq = String(req.query.test || "").trim().slice(0, 100);
  if (tq && COMPS_KEY) {
    if (!(await useRequest())) test = { error: "monthly limit reached" };
    else try {
      const pq = parseQuery(tq), { r, j, text } = await compsGet({ q: pq.search, days: COMPS_DAYS, size: 240, page: 1 });
      const items = (j && j.items) || [];
      test = { q: pq.search, status: r.status, count: j ? j.count ?? items.length : null, returned: items.length, matchCard: items.filter((i) => relevant(i.title || "", pq, tq)).length,
        nextPage: j ? j.next_page ?? null : null, error: r.ok ? undefined : text.slice(0, 300),
        first: items.slice(0, 8).map((i) => ({ title: i.title, price: i.price, sold: i.last_sold, kept: relevant(i.title || "", pq, tq) })) };
      logComps({ q: pq.search, page: 1, days: COMPS_DAYS, status: r.status, count: test.count, test: true });
    } catch (e) { test = { error: e.message }; }
  }
  const month = new Date().toISOString().slice(0, 7), own = usage.month === month ? usage.n || 0 : 0;
  const qt = await compsQuota(), used = qt ? qt.used : own, limit = qt ? qt.limit : COMPS_LIMIT;
  const next = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1));
  res.set("Cache-Control", "no-store").json({
    soldLookupsLeft: COMPS_KEY ? Math.max(0, limit - used) : null,
    soldLookupsUsed: used,
    monthlyLimit: limit,
    plan: qt ? qt.plan : undefined,
    countFrom: qt ? "CompsAPI" : "Price Plot's own counter (CompsAPI didn't answer)",
    priceplotCounted: own,
    month,
    resets: next.toISOString(),
    soldSource: COMPS_KEY ? "CompsAPI" : ENABLE_SOLD === "true" ? "eBay Marketplace Insights (no monthly counter)" : "none set up",
    counterSaved: kv.on ? "Upstash database (survives restarts)" : "local file (resets when Render restarts)",
    ...(test ? { test } : {}),
    compsApiSays: service,
    recentLookups: compsLog.slice(0, 15),
    note: "Price Plot's own count of requests it sent; a request is used for each new search (up to " + COMPS_MAX_PAGES + " for a card's first search), and repeat searches within " + COMPS_REFRESH_MS / 3600e3 + " hours are free.",
  });
});
app.get("/api/ping", (req, res) => { res.set("Cache-Control", "no-store"); res.type("gif").send(Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64")); });
// reloading the hand-off page can't resend the cards; send the person to Price Plot with a note instead
app.get("/api/collectr-handoff", (req, res) => res.redirect(303, "/#ci=bad"));
app.post("/api/collectr-handoff", express.urlencoded({ extended: false, limit: "25mb" }), async (req, res) => {
  let raw; try { raw = JSON.parse(String(req.body?.data || "")); } catch { return res.redirect(303, "/#ci=bad"); }
  if (!raw || raw.type !== "collectr-import") return res.redirect(303, "/#ci=bad");
  const abc = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; let code = "";
  for (let i = 0; i < 6; i++) code += abc[crypto.randomInt(abc.length)];
  const data = { raw, made: Date.now() };
  handoffs.set(code, data); setTimeout(() => handoffs.delete(code), 30 * 60e3).unref?.();
  await kv.set("handoff:" + code, data, 30 * 60);
  res.redirect(303, "/#ci=" + code);
});
app.get("/api/handoff/:code", async (req, res) => {
  const code = String(req.params.code || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
  const data = handoffs.get(code) || (await kv.get("handoff:" + code));
  if (!data) return res.status(404).json({ error: "That code wasn't found or has expired (codes last 30 minutes)" });
  handoffs.delete(code); if (kv.on) kv.cmd(["DEL", "pp:handoff:" + code]).catch(() => {});
  res.json(data);
});

// eBay "Marketplace Account Deletion" notifications (required to keep your keys enabled).
// This app stores no eBay user data, so there is nothing to delete: we only answer eBay's
// challenge and acknowledge notifications.
const VERIFY = process.env.EBAY_VERIFICATION_TOKEN;
const ENDPOINT = process.env.EBAY_ENDPOINT_URL; // e.g. https://your-app.onrender.com/ebay/deletion
app.get("/ebay/deletion", (req, res) => {
  const code = String(req.query.challenge_code || "");
  if (!code || !VERIFY || !ENDPOINT) return res.status(400).json({ error: "Not configured" });
  const challengeResponse = crypto.createHash("sha256").update(code).update(VERIFY).update(ENDPOINT).digest("hex");
  res.status(200).json({ challengeResponse });
});
app.post("/ebay/deletion", (req, res) => res.sendStatus(200));

/* Shared trades. "Share with trader" in the trade summary saves a copy of the trade (cards, conditions,
   prices, the proposed %s) under a 5-letter code. Prices follow the market unless you lock them (see sharePrices). /t/CODE is a plain page for the other trader:
   no app, no account. They can move the %s you allow, send their numbers back as a counter-offer and message you;
   you see all of it in your share's Messages and Activity. The copy deletes itself when the link expires (24 hours,
   7 or 30 days), or right away with Stop sharing. Pause hides the trade but keeps the link, the chat and the history.
   Only the phone that made the link holds its key, which is needed to see activity, change settings or stop it.
   Your contact info outlives the link (a small "gone" record kept 180 days), so an expired link still says how to
   reach you. */
let pushSubject = process.env.VAPID_SUBJECT || ""; // who sends the pushes: this site's https address
const SHARE_DAYS = [1, 7, 30], SHARE_ABC = "abcdefghjkmnpqrstuvwxyz23456789";
const GONE_TTL = 180 * 864e5, MSG_MAX = 150, MSG_LEN = 800;
const shareMem = new Map(), goneMem = new Map(); // used when there's no database (lost on restart)
const shareGet = async (code) => { if (kv.on) return kv.get("share:" + code); const x = shareMem.get(code); return x && x.exp > Date.now() ? x : null; };
const sharePut = async (code, x) => { const ttl = (x.exp - Date.now()) / 1000; if (ttl <= 0) return shareDel(code); if (kv.on) await kv.set("share:" + code, x, ttl); else shareMem.set(code, x); };
const shareDel = async (code) => { if (kv.on) await kv.del("share:" + code); else shareMem.delete(code); };
// what's left once a link is gone: only your name and how to reach you
const goneGet = async (code) => { if (kv.on) return kv.get("sharegone:" + code); const g = goneMem.get(code); return g && g.until > Date.now() ? g : null; };
const gonePut = async (x) => { const g = { name: x.opts.name || "", contact: x.opts.contact || {}, until: x.exp + GONE_TTL }; if (kv.on) await kv.set("sharegone:" + x.code, g, (g.until - Date.now()) / 1000); else goneMem.set(x.code, g); };
const shareHash = (key) => crypto.createHash("sha256").update(String(key || "")).digest("hex");
const shareCode = (s) => (/^[a-z2-9]{5}$/.test(String(s || "")) ? String(s) : "");
const str = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
const strMl = (v, n) => String(v == null ? "" : v).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f]/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, n);
const numIn = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n * 100) / 100)) : null; };
const GONE_MSG = "This link has expired.";
// only what the other trader should see: no portfolio ids, costs or notes
function shareTrade(t) {
  const card = (c, side) => ({
    id: str(c.id, 24) || crypto.randomBytes(4).toString("hex"), name: str(c.name, 80), set: str(c.set, 80), num: str(c.num, 24), cond: str(c.cond, 24), var: str(c.var, 40),
    qty: Math.max(1, Math.min(999, Math.round(+c.qty || 1))), px: numIn(c.px, 0, 1e7), img: /^https:\/\/[^\s"'<>]{4,400}$/.test(String(c.img || "")) ? String(c.img) : "",
    ...(/^\d{1,9}$/.test(String(c.tcg || "")) ? { tcg: String(c.tcg) } : {}),
    ...(side === "get" && c.pct != null ? { pct: numIn(c.pct, 0, 200) } : {}),
    // lv: the card's price follows TCGplayer's market (raw cards priced from TCGplayer, not typed in or graded)
    ...(c.lv && /^\d{1,9}$/.test(String(c.tcg || "")) ? { lv: { cond: str(c.lv.cond, 24) || "Near Mint", print: str(c.lv.print, 40), jp: !!c.lv.jp } } : {}),
  });
  const give = (Array.isArray(t && t.give) ? t.give : []).slice(0, 150).map((c) => card(c, "give")), get = (Array.isArray(t && t.get) ? t.get : []).slice(0, 150).map((c) => card(c, "get"));
  return { give, get, pct: numIn(t && t.pct, 0, 200) ?? 80, cashPct: numIn(t && t.cashPct, 0, 200) ?? 70, cashIn: numIn(t && t.cashIn, 0, 1e7) || 0, cashOut: numIn(t && t.cashOut, 0, 1e7) || 0 };
}
// how to reach you, shown on the trade page and on an expired link
function shareContact(c) {
  c = c && typeof c === "object" ? c : {};
  const ig = str(c.ig, 40).replace(/^@+/, "").replace(/^https?:\/\/(www\.)?instagram\.com\//i, "").replace(/[/?#].*$/, "");
  return { ig: /^[A-Za-z0-9._]{1,30}$/.test(ig) ? ig : "", phone: str(c.phone, 30).replace(/[^\d+()\-. ]/g, ""), email: /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[^\s@<>"]{2,}$/.test(str(c.email, 254)) ? str(c.email, 254) : "", other: str(c.other, 120) };
}
function shareOpts(o, old = {}) {
  const a = (o && o.allow) || {}, oa = old.allow || { pct: true, cash: true, money: true, send: true };
  return { name: o && "name" in o ? str(o.name, 40) : old.name || "", days: SHARE_DAYS.includes(+(o && o.days)) ? +o.days : old.days || 7,
    allow: Object.fromEntries(["pct", "cash", "money", "send"].map((k) => [k, k in a ? !!a[k] : oa[k] !== false])),
    contact: o && "contact" in o ? shareContact(o.contact) : old.contact || shareContact({}), paused: o && "paused" in o ? !!o.paused : !!old.paused,
    lock: o && "lock" in o ? !!o.lock : !!old.lock, lockAt: o && "lock" in o ? (o.lock ? (old.lock ? old.lockAt : Date.now()) : 0) : old.lockAt || 0 };
}
/* Live prices. A shared trade follows the market by default, like a deal at a table: it's settled at the market value
   when it's done, not when it was proposed. Each card that follows TCGplayer (lv) remembers TCGplayer's price when it
   was shared (base) and its price on the trade then (px0, which keeps in-between conditions and the like); its price
   now is px0 moved by as much as TCGplayer's price has moved. Checked at most every 30 minutes (lookups are remembered
   for hours, so this costs little). Lock prices (vendor only) stops the updates and keeps the prices as they are. */
const SHARE_PX_MS = 30 * 60e3;
const sharePxBusy = new Set(); // shares whose prices are being looked up right now (one lookup at a time)
async function sharePrices(x, force) {
  if (!x.trade || (x.opts.lock && !force) || (!force && (Date.now() - (x.pAt || 0) < SHARE_PX_MS || sharePxBusy.has(x.code)))) return false;
  sharePxBusy.add(x.code);
  try { await sharePricesRun(x); } finally { sharePxBusy.delete(x.code); }
  return true; // ran (save the share so the 30-minute wait holds)
}
async function sharePricesRun(x) {
  const seen = new Map();
  for (const c of [...x.trade.give, ...x.trade.get]) {
    if (!c.lv || !c.tcg) continue;
    if (c.px0 == null) c.px0 = c.px;
    const k = [c.tcg, c.lv.cond, c.lv.print, c.lv.jp].join("|");
    let m = seen.get(k); if (m === undefined) { m = await tcgMarket(c.tcg, c.lv.cond, c.lv.print, c.lv.jp, true).catch(() => null); seen.set(k, m); }
    if (!m || !(m.market > 0)) continue;
    const src = "tp"; // "jt" on trades shared before JustTCG was left out of this
    if (!(c.base > 0) || c.src !== src) { c.base = m.market; c.src = src; c.px0 = c.px; continue; } // a new starting point (or the source changed)
    if (!(c.px0 > 0)) continue;
    const now = Math.round(c.px0 * m.market / c.base * 100) / 100;
    c.px = now;
  }
  x.pAt = Date.now();
}
// updates a share's prices and saves only those onto the newest copy, so a message sent meanwhile isn't lost
async function sharePricesSave(x) {
  if (x.opts.paused || !(await sharePrices(x))) return x;
  const y = await shareGet(x.code); if (!y || !y.trade) return x;
  const now = new Map([...x.trade.give, ...x.trade.get].map((c) => [c.id, c]));
  for (const c of [...y.trade.give, ...y.trade.get]) { const n = now.get(c.id); if (n && c.lv && n.lv && !y.opts.lock) { c.px = n.px; c.px0 = n.px0; c.base = n.base; c.src = n.src; } }
  y.pAt = x.pAt; await sharePut(y.code, y); return y;
}
// the trade as the other trader sees it: no starting prices kept for the live updates
const sharePublic = (t) => t && { ...t, give: t.give.map(({ px0, base, src, ...c }) => c), get: t.get.map(({ px0, base, src, ...c }) => c) };
// a push subscription from a browser: only the parts a push service needs, and only https endpoints
function pushSub(s) {
  if (!s || typeof s !== "object" || !s.keys) return null;
  const ep = String(s.endpoint || ""), p = String(s.keys.p256dh || ""), a = String(s.keys.auth || "");
  if (!/^https:\/\/[^\s"'<>]{8,800}$/.test(ep) || !/^[A-Za-z0-9_-]{80,100}$/.test(p) || !/^[A-Za-z0-9_-]{16,32}$/.test(a)) return null;
  return { endpoint: ep, keys: { p256dh: p, auth: a } };
}
const addSub = (list, s) => [s, ...(list || []).filter((y) => y.endpoint !== s.endpoint)].slice(0, 5);
const shareSeen = new Map(); // when the other trader's page last checked in (so no email while they're looking)
const seeHost = (req) => { if (!pushSubject && req.hostname && !/^(localhost|127\.|\[?::1)/.test(req.hostname)) pushSubject = "https://" + req.hostname; };
const msgsOf = (x) => (x.msgs || (x.msgs = []));
const themOf = (x) => (x.them || (x.them = { name: "", email: "", subs: [], mailAt: 0 }));
const themPublic = (x) => { const t = themOf(x); return { name: t.name, push: (t.subs || []).length > 0, email: !!t.email }; };
const shareOwner = (x) => ({ code: x.code, made: x.made, exp: x.exp, opts: x.opts, label: x.label || "", events: x.events, counters: x.counters, trade: sharePublic(x.trade), pAt: x.pAt || x.made, msgs: msgsOf(x), them: themPublic(x), push: (x.subs || []).length > 0, emailOn: MAIL_ON, vapid: VAPID.pub });
const shareView = (x) => ({ code: x.code, made: x.made, exp: x.exp, name: x.opts.name, allow: x.opts.allow, contact: x.opts.contact || {}, paused: !!x.opts.paused, trade: x.opts.paused ? null : sharePublic(x.trade),
  lock: !!x.opts.lock, lockAt: x.opts.lockAt || 0, pAt: x.pAt || x.made,
  msgs: msgsOf(x), them: themPublic(x), vapid: VAPID.pub, emailOn: MAIL_ON });
async function shareMine(req, res) {
  seeHost(req);
  const code = shareCode(req.params.code), x = code && (await shareGet(code));
  if (!x) { res.status(404).json({ error: GONE_MSG }); return null; }
  if (x.key !== shareHash(req.get("x-share-key") || req.query.key)) { res.status(403).json({ error: "This phone didn't make that link." }); return null; }
  return x;
}
// the trade page for a code, or why it isn't there (with your contact info if the link once existed)
async function shareOpen(req, res) {
  seeHost(req);
  const code = shareCode(req.params.code), x = code && (await shareGet(code));
  if (!x) { const g = code && (await goneGet(code)); res.status(404).json({ error: GONE_MSG, gone: true, name: g ? g.name : "", contact: g ? g.contact : {} }); return null; }
  return x;
}
app.post("/api/share", express.json({ limit: "1mb" }), async (req, res) => {
  const trade = shareTrade(req.body && req.body.trade);
  if (!trade.give.length && !trade.get.length) return res.status(400).json({ error: "Add cards to the trade first." });
  const opts = shareOpts(req.body && req.body.opts); opts.paused = false;
  let code = ""; for (let i = 0; i < 8 && !code; i++) { const c = Array.from(crypto.randomBytes(5), (b) => SHARE_ABC[b % SHARE_ABC.length]).join(""); if (!(await shareGet(c)) && !(await goneGet(c))) code = c; }
  if (!code) return res.status(503).json({ error: "Couldn't make a link right now. Try again." });
  const key = crypto.randomBytes(18).toString("base64url"), made = Date.now(), sub = pushSub(req.body && req.body.ownerSub);
  // label: your own name for the deal (saved trade name, or its top card), only ever shown to you
  const x = { code, key: shareHash(key), made, exp: made + opts.days * 864e5, opts, trade, label: str(req.body && req.body.label, 60), events: [{ t: "made", at: made }], counters: [], msgs: [], subs: sub ? [sub] : [] };
  await sharePrices(x, true); // each live card's starting TCGplayer price
  await sharePut(code, x); await gonePut(x);
  res.json({ ...shareOwner(x), key, saved: kv.on });
});
// your view of a link: settings, who opened it, counter-offers, messages
app.get("/api/share/:code", async (req, res) => { const x = await shareMine(req, res); if (!x) return; res.json(shareOwner(await sharePricesSave(x))); });
// change settings (name, how long it works, what they can change, contact info, pause) or put an updated trade on the same link
app.put("/api/share/:code", express.json({ limit: "1mb" }), async (req, res) => {
  const x = await shareMine(req, res); if (!x) return;
  const b = req.body || {}, wasPaused = !!x.opts.paused, wasLock = !!x.opts.lock;
  // locking keeps today's market prices: bring them up to date first
  if (b.opts && b.opts.lock && !wasLock) await sharePrices(x, true);
  if (b.opts) { x.opts = shareOpts(b.opts, x.opts); x.exp = x.made + x.opts.days * 864e5; }
  if (x.opts.paused !== wasPaused) { x.events.push({ t: x.opts.paused ? "paused" : "resumed", at: Date.now() }); x.events = x.events.slice(-60); }
  if (!!x.opts.lock !== wasLock) { x.events.push({ t: x.opts.lock ? "locked" : "unlocked", at: Date.now() }); x.events = x.events.slice(-60); if (!x.opts.lock) await sharePrices(x, true); }
  if (b.trade) { const t = shareTrade(b.trade); if (t.give.length || t.get.length) {
    // with prices locked, cards already on the trade keep their locked price (and their live-price starting point);
    // otherwise every card starts again from your app's price now and TCGplayer's price now
    if (x.opts.lock) { const was = new Map([...x.trade.give, ...x.trade.get].map((c) => [c.id, c]));
      for (const c of [...t.give, ...t.get]) { const o = was.get(c.id); if (o && o.cond === c.cond && o.var === c.var && o.tcg === c.tcg && JSON.stringify(o.lv || null) === JSON.stringify(c.lv || null)) { c.px = o.px; if (o.base > 0) { c.base = o.base; c.src = o.src; c.px0 = o.px0; } } } }
    x.trade = t; if (!x.opts.lock) await sharePrices(x, true); const at = Date.now(); x.events.push({ t: "updated", at }); x.events = x.events.slice(-60); msgsOf(x).push({ id: crypto.randomBytes(4).toString("hex"), by: "me", at, up: true }); x.msgs = x.msgs.slice(-MSG_MAX); } }
  const sub = pushSub(b.ownerSub); if (sub) x.subs = addSub(x.subs, sub); if (b.ownerSub === null) x.subs = [];
  if (b.label != null) x.label = str(b.label, 60);
  if (x.exp <= Date.now()) { await shareDel(x.code); return res.status(410).json({ error: "That makes the link already expired, so it was stopped." }); }
  await sharePut(x.code, x); await gonePut(x); res.json(shareOwner(x));
  if (b.trade) shareNotify(x, "them", { up: true });
});
// stop sharing: the trade, messages and history go; your name and contact info stay for an expired-link page
app.delete("/api/share/:code", async (req, res) => { const x = await shareMine(req, res); if (!x) return; await gonePut(x); await shareDel(x.code); res.json({ ok: true }); });
// the other trader's page asks for the trade; opening it shows in your Activity (at most once every 15 minutes)
app.get("/api/share/:code/view", async (req, res) => {
  let x = await shareOpen(req, res); if (!x) return;
  x = await sharePricesSave(x);
  if (req.query.me !== "1" && !x.opts.paused) { const last = [...x.events].reverse().find((e) => e.t === "open"); if (!last || Date.now() - last.at > 15 * 60e3) { x.events.push({ t: "open", at: Date.now() }); x.events = x.events.slice(-60); await sharePut(x.code, x); } }
  res.set("Cache-Control", "no-store").json(shareView(x));
});
// the trade page checks for new messages every few seconds while it's open
app.get("/api/share/:code/msgs", async (req, res) => {
  let x = await shareOpen(req, res); if (!x) return;
  const after = Number(req.query.after) || 0; if (req.query.me !== "1") shareSeen.set(x.code, Date.now());
  x = await sharePricesSave(x);
  // prices as they stand now (live trades move with the market), so an open page stays current
  const px = x.opts.paused || !x.trade ? null : Object.fromEntries([...x.trade.give, ...x.trade.get].map((c) => [c.id, c.px]));
  res.set("Cache-Control", "no-store").json({ msgs: msgsOf(x).filter((m) => m.at > after), paused: !!x.opts.paused, exp: x.exp, name: x.opts.name, contact: x.opts.contact || {}, them: themPublic(x), px, lock: !!x.opts.lock, lockAt: x.opts.lockAt || 0, pAt: x.pAt || x.made });
});
// a message from either side: yours carry the link's key, theirs don't
app.post("/api/share/:code/msg", express.json({ limit: "16kb" }), async (req, res) => {
  const b = req.body || {}, mine = !!req.get("x-share-key");
  const x = mine ? await shareMine(req, res) : await shareOpen(req, res); if (!x) return;
  const text = strMl(b.text, MSG_LEN); if (!text) return res.status(400).json({ error: "Type a message first." });
  if (msgsOf(x).length >= MSG_MAX && !mine) return res.status(429).json({ error: "This chat is full. Reach the vendor another way." });
  if (!mine) { const t = themOf(x); if (b.name != null) t.name = str(b.name, 40); const lastThem = [...x.msgs].reverse().find((m) => m.by === "them"); if (lastThem && Date.now() - lastThem.at < 800) return res.status(429).json({ error: "Slow down a little." }); }
  const m = { id: crypto.randomBytes(4).toString("hex"), by: mine ? "me" : "them", at: Date.now(), text };
  x.msgs.push(m); x.msgs = x.msgs.slice(-MSG_MAX); await sharePut(x.code, x);
  res.json({ ok: true, msg: m, them: themPublic(x) });
  shareNotify(x, mine ? "them" : "me", m);
});
// "Send a test notification" from your share panel: pushes to this link's phones and says what the push service answered
app.post("/api/share/:code/pushtest", express.json({ limit: "8kb" }), async (req, res) => {
  const x = await shareMine(req, res); if (!x) return;
  const sub = pushSub(req.body && req.body.sub); if (sub) { x.subs = addSub(x.subs, sub); await sharePut(x.code, x); }
  if (!(x.subs || []).length) return res.status(400).json({ error: "This phone isn't signed up for notifications on this link yet. Turn notifications on first." });
  const results = [];
  for (const s of x.subs) results.push({ host: new URL(s.endpoint).host, ...(await pushSend(s, { title: "Price Plot", body: "Test notification: message alerts are working.", url: "/?share=" + x.code, tag: "pp-test" })) });
  res.json({ results });
});
// the other trader: their name, and how they want to hear about your replies (push on this phone, email)
app.post("/api/share/:code/notify", express.json({ limit: "8kb" }), async (req, res) => {
  const x = await shareOpen(req, res); if (!x) return;
  const b = req.body || {}, t = themOf(x);
  if (b.name != null) t.name = str(b.name, 40);
  const sub = pushSub(b.sub); if (sub) t.subs = addSub(t.subs, sub);
  if (b.unsub) t.subs = (t.subs || []).filter((y) => y.endpoint !== String(b.unsub));
  if (b.email != null) { const e = str(b.email, 254); if (e && !/^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[^\s@<>"]{2,}$/.test(e)) return res.status(400).json({ error: "That email doesn't look right." }); t.email = MAIL_ON ? e : ""; }
  await sharePut(x.code, x); res.json({ ok: true, them: themPublic(x) });
});
// their numbers sent back (they also show in the chat)
app.post("/api/share/:code/counter", express.json({ limit: "64kb" }), async (req, res) => {
  const x = await shareOpen(req, res); if (!x) return;
  if (x.opts.paused) return res.status(403).json({ error: "This trade is paused right now." });
  if (!x.opts.allow.send) return res.status(403).json({ error: "Sending numbers back is turned off for this trade." });
  if (x.counters.length >= 30) return res.status(429).json({ error: "This trade has had a lot of offers sent already. Talk to the vendor directly." });
  const b = req.body || {}, A = x.opts.allow, t = x.trade, ids = new Set(t.get.map((c) => c.id));
  const cardPct = {}; if (A.pct && b.cardPct && typeof b.cardPct === "object") for (const [k, v] of Object.entries(b.cardPct)) { const n = numIn(v, 0, 200); if (ids.has(k) && n != null) cardPct[k] = n; }
  const k = { at: Date.now(), pct: A.pct ? numIn(b.pct, 0, 200) ?? t.pct : t.pct, cashPct: A.cash ? numIn(b.cashPct, 0, 200) ?? t.cashPct : t.cashPct,
    cashIn: A.money ? numIn(b.cashIn, 0, 1e7) || 0 : t.cashIn, cashOut: A.money ? numIn(b.cashOut, 0, 1e7) || 0 : t.cashOut, cardPct, note: str(b.note, 500) };
  if (b.name != null) themOf(x).name = str(b.name, 40);
  x.counters.push(k);
  const m = { id: crypto.randomBytes(4).toString("hex"), by: "them", at: k.at, ci: x.counters.length - 1, k: { pct: k.pct, cashPct: k.cashPct, cashIn: k.cashIn, cashOut: k.cashOut, per: Object.keys(cardPct).length > 0 }, ...(k.note ? { text: k.note } : {}) };
  msgsOf(x).push(m); x.msgs = x.msgs.slice(-MSG_MAX);
  await sharePut(x.code, x); res.json({ ok: true, msg: m });
  shareNotify(x, "me", m);
});
// a home-screen app made from one trade page opens on that trade (iPhone needs this for notifications)
app.get("/t/:code/app.webmanifest", (req, res) => {
  const code = shareCode(req.params.code); if (!code) return res.status(404).end();
  res.type("application/manifest+json").json({ name: "Trade · Price Plot", short_name: "Trade", start_url: "/t/" + code, scope: "/t/" + code, display: "standalone", background_color: "#ffffff", theme_color: "#14213D",
    icons: [{ src: "/brand/icon-192.png", sizes: "192x192", type: "image/png" }, { src: "/brand/icon-512.png", sizes: "512x512", type: "image/png" }] });
});
app.get("/t/:code", (req, res) => res.sendFile("t.html", { root: "public" }));

/* Shared collections. "Share collection" in the portfolio saves a copy of the cards you choose to share (all of them,
   one portfolio, raw only or graded only) under a 6-letter code. /c/CODE is a plain page where a customer flips through
   them (grid, 4-across or list), searches and filters, picks cards and sends you a trade request. No app, no account.
   The copy holds only what the customer sees: name, set, number, condition, printing, quantity and price. Never what
   you paid or notes. Portfolio names show (customers can switch portfolios) unless you turn that off. Your app sends the cards again whenever your portfolio changes, so the page
   follows your collection and its prices. Requests show in your Share collection panel, where Load into trade
   analyzer puts those cards on your side of a trade. Pause hides the cards but keeps the link; Stop sharing deletes
   the copy (your contact info stays, like an expired trade link). Only the phone that made the link holds its key. */
const COLL_DAYS = [7, 30, 90], COLL_MAX = 4000, COLL_REQ_MAX = 60;
const collMem = new Map();
const collCode = (s) => (/^[a-z2-9]{6}$/.test(String(s || "")) ? String(s) : "");
const collGet = async (code) => { if (kv.on) return kv.get("coll:" + code); const x = collMem.get(code); return x && x.exp > Date.now() ? x : null; };
const collPut = async (x) => { const ttl = (x.exp - Date.now()) / 1000; if (ttl <= 0) return collDel(x.code); collVer.set(x.code, { v: collV(x), exp: x.exp }); if (kv.on) await kv.set("coll:" + x.code, x, ttl); else collMem.set(x.code, x); };
const collDel = async (code) => { collVer.delete(code); if (kv.on) await kv.del("coll:" + code); else collMem.delete(code); };
// a short version of what the customer's page shows (the cards and the settings), so an open page can check every few
// seconds whether anything changed without reading the whole collection each time
const collVer = new Map();
const collV = (x) => crypto.createHash("sha1").update(String(x.upAt) + JSON.stringify(x.opts)).digest("base64url").slice(0, 12);
// one card, kept short so a big collection fits: [id, name, set, number, condition, printing, qty, price, tcgplayer id, kind (r raw, g graded, s sealed), picture, language ("" English, jp, other), portfolio name]
function collCards(a) {
  return (Array.isArray(a) ? a : []).slice(0, COLL_MAX).map((c) => {
    c = c && typeof c === "object" ? c : {};
    const tcg = /^\d{1,9}$/.test(String(c.tcg || "")) ? String(c.tcg) : "", img = !tcg && /^https:\/\/[^\s"'<>]{4,400}$/.test(String(c.img || "")) ? String(c.img) : "";
    return [str(c.id, 24), str(c.name, 80), str(c.set, 60), str(c.num, 20), str(c.cond, 20), str(c.var, 30), Math.max(1, Math.min(9999, Math.round(+c.qty || 1))), numIn(c.px, 0, 1e7) || 0, tcg, ["r", "g", "s"].includes(c.k) ? c.k : "r", img, ["jp", "other"].includes(c.l) ? c.l : "", str(c.pf, 40)];
  }).filter((c) => c[0] && c[1]);
}
function collOpts(o, old = {}) {
  o = o && typeof o === "object" ? o : {};
  return { name: "name" in o ? str(o.name, 40) : old.name || "", days: COLL_DAYS.includes(+o.days) ? +o.days : old.days || 30,
    contact: "contact" in o ? shareContact(o.contact) : old.contact || shareContact({}), paused: "paused" in o ? !!o.paused : !!old.paused,
    total: "total" in o ? !!o.total : old.total !== false, pfs: "pfs" in o ? !!o.pfs : old.pfs !== false, scope: "scope" in o ? str(o.scope, 60) : old.scope || "all" };
}
const collEv = (x, t) => { x.events.push({ t, at: Date.now() }); x.events = x.events.slice(-60); };
const collOwner = (x) => ({ code: x.code, made: x.made, exp: x.exp, opts: x.opts, n: x.cards.reduce((a, c) => a + c[6], 0), upAt: x.upAt, events: x.events, reqs: x.reqs, push: (x.subs || []).length > 0, vapid: VAPID.pub });
async function collMine(req, res) {
  seeHost(req);
  const code = collCode(req.params.code), x = code && (await collGet(code));
  if (!x) { res.status(404).json({ error: GONE_MSG }); return null; }
  if (x.key !== shareHash(req.get("x-share-key") || req.query.key)) { res.status(403).json({ error: "This phone didn't make that link." }); return null; }
  return x;
}
app.post("/api/coll", express.json({ limit: "3mb" }), async (req, res) => {
  const b = req.body || {}, cards = collCards(b.cards);
  if (!cards.length) return res.status(400).json({ error: "There are no cards to share." });
  const opts = collOpts(b.opts); opts.paused = false;
  let code = ""; for (let i = 0; i < 8 && !code; i++) { const c = Array.from(crypto.randomBytes(6), (y) => SHARE_ABC[y % SHARE_ABC.length]).join(""); if (!(await collGet(c)) && !(await goneGet(c))) code = c; }
  if (!code) return res.status(503).json({ error: "Couldn't make a link right now. Try again." });
  const key = crypto.randomBytes(18).toString("base64url"), made = Date.now(), sub = pushSub(b.ownerSub);
  const x = { code, key: shareHash(key), made, exp: made + opts.days * 864e5, opts, cards, upAt: made, events: [{ t: "made", at: made }], reqs: [], subs: sub ? [sub] : [] };
  await collPut(x); await gonePut(x);
  res.json({ ...collOwner(x), key, saved: kv.on });
});
app.get("/api/coll/:code", async (req, res) => { const x = await collMine(req, res); if (x) res.set("Cache-Control", "no-store").json(collOwner(x)); });
// new cards (your portfolio changed), settings, this phone's notifications, or requests you've dealt with
app.put("/api/coll/:code", express.json({ limit: "3mb" }), async (req, res) => {
  const x = await collMine(req, res); if (!x) return;
  const b = req.body || {}, wasPaused = !!x.opts.paused;
  if (b.cards) { const c = collCards(b.cards); if (c.length) { x.cards = c; x.upAt = Date.now(); } }
  if (b.opts) { x.opts = collOpts(b.opts, x.opts); x.exp = x.made + x.opts.days * 864e5; }
  if (x.opts.paused !== wasPaused) collEv(x, x.opts.paused ? "paused" : "resumed");
  if (Array.isArray(b.done)) { const d = new Set(b.done.map(String)); x.reqs = x.reqs.map((r) => (d.has(r.id) ? { ...r, done: true } : r)); }
  if (Array.isArray(b.drop)) { const d = new Set(b.drop.map(String)); x.reqs = x.reqs.filter((r) => !d.has(r.id)); }
  const sub = pushSub(b.ownerSub); if (sub) x.subs = addSub(x.subs, sub); if (b.ownerSub === null) x.subs = [];
  if (x.exp <= Date.now()) { await collDel(x.code); return res.status(410).json({ error: "That makes the link already expired, so it was stopped." }); }
  await collPut(x); await gonePut(x); res.json(collOwner(x));
});
app.delete("/api/coll/:code", async (req, res) => { const x = await collMine(req, res); if (!x) return; await gonePut(x); await collDel(x.code); res.json({ ok: true }); });
// the customer's page: the cards (unless paused), your name and contact info. Opening it shows in your activity (at most every 15 minutes)
app.get("/api/coll/:code/view", async (req, res) => {
  seeHost(req);
  const code = collCode(req.params.code), x = code && (await collGet(code));
  if (!x) { const g = code && (await goneGet(code)); return res.status(404).json({ error: GONE_MSG, gone: true, name: g ? g.name : "", contact: g ? g.contact : {} }); }
  if (req.query.me !== "1" && req.query.re !== "1" && !x.opts.paused) { const last = [...x.events].reverse().find((e) => e.t === "open"); if (!last || Date.now() - last.at > 15 * 60e3) { collEv(x, "open"); await collPut(x); } }
  collVer.set(x.code, { v: collV(x), exp: x.exp });
  res.set("Cache-Control", "no-store").json({ v: collV(x), code: x.code, exp: x.exp, name: x.opts.name, contact: x.opts.contact || {}, paused: !!x.opts.paused, total: x.opts.total !== false, upAt: x.upAt, cards: x.opts.paused ? [] : x.opts.pfs === false ? x.cards.map((c) => c.slice(0, 12)) : x.cards });
});
// a customer's trade request: the cards they picked (and how many), their name, how to reach them, a note
app.post("/api/coll/:code/request", express.json({ limit: "64kb" }), async (req, res) => {
  seeHost(req);
  const code = collCode(req.params.code), x = code && (await collGet(code));
  if (!x) return res.status(404).json({ error: GONE_MSG });
  if (x.opts.paused) return res.status(403).json({ error: "This collection is paused right now." });
  const b = req.body || {}, have = new Map(x.cards.map((c) => [c[0], c])), picks = [];
  for (const p of Array.isArray(b.ids) ? b.ids.slice(0, 300) : []) { const id = str(Array.isArray(p) ? p[0] : p, 24), c = have.get(id); if (c && !picks.some((q) => q[0] === id)) picks.push([id, Math.max(1, Math.min(c[6], Math.round(+(Array.isArray(p) ? p[1] : 1) || 1))), Array.isArray(p) && p[2] != null ? numIn(p[2], 0, 1e7) || 0 : null]); }
  if (!picks.length) return res.status(400).json({ error: "Pick at least one card." });
  const last = x.reqs[x.reqs.length - 1]; if (last && Date.now() - last.at < 5000) return res.status(429).json({ error: "Slow down a little." });
  if (x.reqs.length >= COLL_REQ_MAX) x.reqs = x.reqs.filter((r) => !r.done).slice(-(COLL_REQ_MAX - 1));
  if (x.reqs.length >= COLL_REQ_MAX) return res.status(429).json({ error: "The vendor has a lot of requests waiting. Reach them another way." });
  const kind = ["trade", "buy"].includes(b.kind) ? b.kind : "trade";
  // the cards as they were when asked for, so a request still makes sense if the collection changes later
  const cards = picks.map(([id, q, off]) => { const c = have.get(id); return { id, q, name: c[1], set: c[2], num: c[3], cond: c[4], px: c[7], pf: c[12] || "", ...(kind === "buy" && off != null ? { off } : {}) }; });
  // a trade offer: the customer's own cards (with the values they gave), the trade % they asked for, and cash they'd add
  const theirs = kind !== "trade" ? [] : (Array.isArray(b.theirs) ? b.theirs : []).slice(0, 60).map((c) => { c = c && typeof c === "object" ? c : {};
    return { name: str(c.name, 80), set: str(c.set, 60), num: str(c.num, 20), var: str(c.var, 30), cond: ["NM", "LP", "MP", "HP", "DMG"].includes(c.cond) ? c.cond : "NM",
      tcg: /^\d{1,9}$/.test(String(c.tcg || "")) ? String(c.tcg) : "", img: /^https:\/\/[^\s"'<>]{4,400}$/.test(String(c.img || "")) ? String(c.img) : "", q: Math.max(1, Math.min(99, Math.round(+c.q || 1))), px: numIn(c.px, 0, 1e7) || 0 }; }).filter((c) => c.name);
  const pct = Math.max(1, Math.min(100, Math.round(+b.pct || 0))) || null, cash = kind === "trade" ? numIn(b.cash, 0, 1e7) || 0 : 0;
  const offer = kind === "buy" && cards.some((c) => c.off != null) ? Math.round(cards.reduce((a, c) => a + (c.off != null ? c.off : c.px) * c.q, 0) * 100) / 100 : null;
  const r = { id: crypto.randomBytes(4).toString("hex"), at: Date.now(), kind, name: str(b.name, 40), contact: str(b.contact, 120), note: str(b.note, 500), cards,
    ...(pct ? { pct } : {}), ...(offer != null ? { offer } : {}), ...(theirs.length ? { theirs } : {}), ...(cash ? { cash } : {}) };
  x.reqs.push(r); collEv(x, "request"); await collPut(x);
  res.json({ ok: true, contact: x.opts.contact || {}, name: x.opts.name });
  try {
    const n = cards.reduce((a, c) => a + c.q, 0), v = cards.reduce((a, c) => a + c.q * c.px, 0), keep = [];
    const tn = theirs.reduce((a, c) => a + c.q, 0);
    const body = kind === "buy" && offer != null ? `${r.name || "Someone"} offers $${offer.toFixed(2)} for ${n} card${n === 1 ? "" : "s"}${v > 0 ? " ($" + v.toFixed(2) + " market)" : ""}${r.note ? " · " + r.note : ""}`
      : `${r.name || "Someone"} wants to ${kind === "buy" ? "buy" : "trade for"} ${n} card${n === 1 ? "" : "s"}${v > 0 ? " ($" + v.toFixed(2) + ")" : ""}${tn ? ` · offering ${tn} card${tn === 1 ? "" : "s"}${pct ? " at " + pct + "%" : ""}` : ""}${cash ? ` + $${cash.toFixed(2)}` : ""}${r.note ? " · " + r.note : ""}`;
    for (const s of x.subs || []) if (!(await pushSend(s, { title: kind === "buy" ? "New offer" : "New trade offer", body: body.slice(0, 180), url: "/?coll=" + x.code, tag: "pp-c-" + x.code })).gone) keep.push(s);
    if (keep.length !== (x.subs || []).length) { const y = await collGet(x.code); if (y) { y.subs = keep; await collPut(y); } }
  } catch (e) { console.error("notify failed:", e.message); }
});
// the open page asks this every few seconds: has the collection changed since it loaded?
app.get("/api/coll/:code/ver", async (req, res) => {
  const code = collCode(req.params.code); res.set("Cache-Control", "no-store");
  if (!code) return res.status(404).json({ gone: true });
  let h = collVer.get(code); if (h && h.exp <= Date.now()) { collVer.delete(code); h = null; }
  if (!h) { const x = await collGet(code); if (!x) return res.status(404).json({ gone: true }); h = { v: collV(x), exp: x.exp }; collVer.set(code, h); }
  res.json({ v: h.v });
});
app.get("/c/:code", (req, res) => res.sendFile("c.html", { root: "public" }));

/* Chinese cards. TCGplayer sells none, so they come from TCGdex (api.tcgdex.net: free, no key), which has the
   Traditional Chinese (zh-tw: Taiwan, Hong Kong) and Simplified Chinese (zh-cn: mainland) cards with pictures.
   The search bar finds them by the code and number printed on the card ("CSV2C 050", "SV2a 050/128 chinese"),
   by the number with its set total, or by the Chinese name. There's no free price feed for Chinese cards, so a
   card's price is estimated from eBay listings for it (asking prices) when it's opened, and you can set your own. */
const TD = "https://api.tcgdex.net/v2/", tdCache = new Map();
async function tdGet(path, hours = 24) {
  const hit = tdCache.get(path); if (hit && hit.exp > Date.now()) return hit.p;
  const p = fetch(TD + path, { signal: AbortSignal.timeout(15000) }).then(async (r) => { if (r.status === 404) return null; if (!r.ok) throw new Error("TCGdex returned " + r.status); return r.json(); });
  tdCache.set(path, { exp: Date.now() + hours * 3600e3, p }); if (tdCache.size > 800) tdCache.delete(tdCache.keys().next().value);
  try { return await p; } catch (e) { tdCache.delete(path); throw e; }
}
const CN_LANGS = { "zh-tw": "Traditional Chinese", "zh-cn": "Simplified Chinese" };
const CJK = /[㐀-鿿]/;
const CN_WORDS = /\(\s*(?:cn|sc|tc|chinese)\s*\)|\b(?:chinese|cn|zh|zh-?tw|zh-?cn|simplified|traditional|s-?chinese|t-?chinese)\b/gi;
// a code starting with CS is a Simplified Chinese set (CSV2C, CS4aC…)
const cnIntent = (q) => CJK.test(q) || /(?:^|\s)cs[a-z0-9]{1,6}(?:\s|$)/i.test(q) || /\(\s*(?:cn|sc|tc|chinese)\s*\)|\b(?:chinese|cn|simplified chinese|traditional chinese|s-?chinese|t-?chinese)\b/i.test(q);
const tdImg = (u, q) => (u ? `${u}/${q}.webp` : null);
const tdKey = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "");
// "CSV2C 050/128 Pikachu chinese" -> { langs, code: "csv2c", n: "50", d: "128", words: ["pikachu"] }
function cnParse(q) {
  const langs = /traditional|zh-?tw|t-?chinese|\(\s*tc\s*\)|taiwan|hong ?kong/i.test(q) ? ["zh-tw"] : /simplified|zh-?cn|s-?chinese|\(\s*sc\s*\)|mainland/i.test(q) ? ["zh-cn"] : ["zh-tw", "zh-cn"];
  let rest = q.replace(CN_WORDS, " ").replace(/\b(?:pokemon|pok[eé]mon|card|taiwan|hong ?kong|mainland)\b/gi, " ");
  let n = "", d = "";
  const m = /#?\b([a-z]{0,4}\d{1,4}[a-z]?)\s*\/\s*([a-z]{0,4}\d{1,4}[a-z]?)\b/i.exec(rest);
  if (m) { n = m[1]; d = m[2]; rest = rest.replace(m[0], " "); }
  const toks = rest.split(/\s+/).filter(Boolean); let code = "";
  for (const t of toks) if (!code && /^[a-z]{1,5}\d{1,3}[a-z]{0,3}$/i.test(t) && !/^\d+$/.test(t)) code = t;
  const left = toks.filter((t) => t !== code);
  if (!n) { const i = left.findIndex((t) => /^#?\d{1,4}[a-z]?$/i.test(t)); if (i >= 0) { n = left[i].replace(/^#/, ""); left.splice(i, 1); } }
  return { langs, code: tdKey(code), n: n ? cardNo(n) : "", d: d ? String(+d.replace(/\D/g, "") || d) : "", words: left.map((w) => w.toLowerCase()) };
}
async function cnSearch(q) {
  const P = cnParse(q), out = [];
  if (!P.code && !P.n && !P.words.length) return out;
  await Promise.all(P.langs.map(async (lang) => {
    const sets = (await tdGet(`${lang}/sets`).catch(() => null)) || [];
    let pick = [];
    if (P.code) pick = sets.filter((s) => tdKey(s.id) === P.code || tdKey(s.name).includes(P.code) || (s.abbreviation && Object.values(s.abbreviation).some((a) => tdKey(a) === P.code)));
    if (!pick.length && P.n && P.d) pick = sets.filter((s) => String((s.cardCount || {}).official) === P.d);
    pick = pick.slice(0, 6);
    if (pick.length) {
      for (const s of await Promise.all(pick.map((s) => tdGet(`${lang}/sets/${encodeURIComponent(s.id)}`).catch(() => null)))) {
        if (!s) continue;
        for (const c of s.cards || []) {
          if (P.n && cardNo(c.localId) !== P.n) continue;
          if (!P.n && P.words.length && !P.words.every((w) => String(c.name || "").toLowerCase().includes(w))) continue;
          out.push({ cn: true, lang, langName: CN_LANGS[lang], tdId: c.id, name: c.name, set: s.name, setCode: s.id, number: String(c.localId), printedTotal: (s.cardCount || {}).official || "",
            numberText: `${c.localId}${(s.cardCount || {}).official ? "/" + String((s.cardCount || {}).official).padStart(String(c.localId).length, "0") : ""}`, image: tdImg(c.image, "low"), big: tdImg(c.image, "high"), rarity: CN_LANGS[lang] });
        }
      }
    } else if (P.words.some((w) => CJK.test(w))) {
      // a Chinese name with no set: TCGdex's name search
      const name = P.words.filter((w) => CJK.test(w)).join(" ");
      for (const c of ((await tdGet(`${lang}/cards?name=${encodeURIComponent(name)}`, 6).catch(() => null)) || []).slice(0, 30)) {
        if (P.n && cardNo(c.localId) !== P.n) continue;
        out.push({ cn: true, lang, langName: CN_LANGS[lang], tdId: c.id, name: c.name, set: "", setCode: String(c.id).split("-").slice(0, -1).join("-"), number: String(c.localId), numberText: String(c.localId), image: tdImg(c.image, "low"), big: tdImg(c.image, "high"), rarity: CN_LANGS[lang] });
      }
    }
  }));
  return out.slice(0, 60);
}
// A Chinese card already in a portfolio (from Collectr): its TCGdex picture, when the set can be told from what
// Collectr gives. Collectr names the Simplified Chinese Gem Packs "Gem Pack Vol. 3" (code CBB3C) and numbers their
// cards "1405/07" (Pokémon 14, card 05 of its 7); promos carry their set in the number ("001/SV-P"); other sets work
// when their code is in the set name. No match: no picture (never a guess).
async function imgFromTcgdexCn(name, set, num) {
  const st = String(set || ""), nm = String(num || "").trim(), codes = [];
  const gp = /gem pack\s*(?:vol\.?|volume)?\s*(\d+)/i.exec(st); if (gp) codes.push(`CBB${gp[1]}C`);
  const tot = (/\/\s*([a-z][a-z0-9-]*)$/i.exec(nm) || [])[1]; if (tot && /[a-z]/i.test(tot)) codes.push(tot);
  for (const t of st.split(/[\s()[\]:,]+/)) if (/^[a-z]{1,5}\d{1,3}[a-z]{0,3}$/i.test(t) || /^[a-z]{1,3}-p$/i.test(t)) codes.push(t);
  if (!codes.length) return null;
  const first = nm.split("/")[0], digits = first.replace(/\D/g, ""), plain = digits.replace(/^0+(?=\d)/, "");
  for (const lang of /traditional|zh-?tw|t-?chinese|\(tc\)/i.test(st + " " + name) ? ["zh-tw"] : ["zh-cn", "zh-tw"]) {
    const sets = (await tdGet(`${lang}/sets`).catch(() => null)) || [];
    for (const code of codes) {
      const s = sets.find((x) => tdKey(x.id) === tdKey(code)); if (!s) continue;
      const full = await tdGet(`${lang}/sets/${encodeURIComponent(s.id)}`).catch(() => null); if (!full) continue;
      const hit = (full.cards || []).filter((c) => { const d = String(c.localId || "").split("/")[0].replace(/\D/g, ""); return d && (d === digits || d.replace(/^0+(?=\d)/, "") === plain); });
      if (hit.length === 1 && hit[0].image) return { img: tdImg(hit[0].image, "low"), big: tdImg(hit[0].image, "high"), tcgId: null, td: hit[0].id, market: null };
    }
  }
  return null;
}
app.get("/api/cnsearch", async (req, res) => {
  const q = String(req.query.q || "").trim().slice(0, 80); if (!q) return res.json({ items: [] });
  try { res.json({ items: await cnSearch(q) }); } catch (e) { res.status(502).json({ error: "The Chinese card list didn't answer. Try again in a minute." }); }
});
// one Chinese card in full, with its English name (from its Pokédex number, so eBay searches find it)
const pokeNames = new Map();
async function enPokemon(dex) {
  if (pokeNames.has(dex)) return pokeNames.get(dex);
  const p = fetch(`https://pokeapi.co/api/v2/pokemon-species/${dex}`, { signal: AbortSignal.timeout(10000) }).then((r) => (r.ok ? r.json() : null))
    .then((j) => { const n = j && (j.names || []).find((x) => x.language && x.language.name === "en"); return n ? n.name : j ? j.name.replace(/(^|-)([a-z])/g, (m, a, b) => (a ? " " : "") + b.toUpperCase()) : ""; }).catch(() => "").then((n) => { if (!n) pokeNames.delete(dex); return n; });
  pokeNames.set(dex, p); return p;
}
app.get("/api/cncard", async (req, res) => {
  const lang = CN_LANGS[req.query.lang] ? req.query.lang : "", id = String(req.query.id || "").slice(0, 60);
  if (!lang || !id) return res.status(400).json({ error: "Missing card" });
  try {
    const c = await tdGet(`${lang}/cards/${encodeURIComponent(id)}`, 72); if (!c) return res.status(404).json({ error: "Card not found" });
    const dex = Array.isArray(c.dexId) ? c.dexId[0] : null, base = dex ? await enPokemon(dex) : "";
    // the card's own tag, which stays in Latin letters on Chinese cards: ex, EX, V, VMAX, VSTAR, GX, BREAK…
    const tag = (/(?:^|[^a-z])(ex|EX|GX|V|VMAX|VSTAR|BREAK|LV\.?X|δ)\s*$/.exec(String(c.name || "")) || [])[1] || "";
    const s = c.set || {}, tot = (s.cardCount || {}).official || "";
    res.json({ cn: true, lang, langName: CN_LANGS[lang], tdId: c.id, name: c.name, en: base ? [base, tag].filter(Boolean).join(" ") : "", set: s.name || "", setCode: s.id || "",
      number: String(c.localId || ""), numberText: `${c.localId}${tot ? "/" + String(tot).padStart(String(c.localId).length, "0") : ""}`, rarity: c.rarity || "", image: tdImg(c.image, "low"), big: tdImg(c.image, "high"),
      variants: c.variants || {} });
  } catch (e) { res.status(502).json({ error: "The Chinese card list didn't answer. Try again in a minute." }); }
});
// an estimate from eBay listings for a Chinese card: the middle asking price of raw copies (not a sale price)
const cnPxCache = new Map();
app.get("/api/cnprice", async (req, res) => {
  const en = String(req.query.en || "").replace(/[^\w\s.'-]/g, " ").trim().slice(0, 40), code = String(req.query.code || "").replace(/[^\w-]/g, "").slice(0, 12);
  const n = String(req.query.n || "").replace(/[^\w/]/g, "").slice(0, 12);
  if (!en && !code) return res.status(400).json({ error: "Missing card" });
  const key = [en, code, n].join("|").toLowerCase(), hit = cnPxCache.get(key); if (hit && hit.exp > Date.now()) return res.json(hit.data);
  const num = n.split("/")[0], tries = [[ "pokemon chinese", en, code, num ], [ "pokemon chinese", en, num ], [ "pokemon chinese", code, num ]].map((a) => a.filter(Boolean).join(" ")).filter((q, i, A) => q.split(" ").length > 2 && A.indexOf(q) === i);
  try {
    let used = "", rows = [];
    for (const q of tries) {
      const got = (await active(q)).filter((x) => !parseGrade(x.title).grader && /chinese|\bcn\b|中文|简体|繁體|繁体/i.test(x.title) && (!num || new RegExp("\\b0*" + String(+num || num).replace(/\W/g, "") + "\\b").test(x.title)));
      if (got.length) { used = q; rows = got; break; }
    }
    const ps = rows.map((x) => x.price + (x.ship || 0)).filter((p) => p > 0).sort((a, b) => a - b);
    const mid = ps.length ? (ps.length % 2 ? ps[(ps.length - 1) / 2] : (ps[ps.length / 2 - 1] + ps[ps.length / 2]) / 2) : null;
    const data = { price: mid != null ? +mid.toFixed(2) : null, n: ps.length, low: ps[0] ?? null, high: ps[ps.length - 1] ?? null, q: used || tries[0] || "",
      soldUrl: "https://www.ebay.com/sch/i.html?" + new URLSearchParams({ _nkw: used || tries[0] || "", LH_Sold: "1", LH_Complete: "1" }),
      pcUrl: "https://www.pricecharting.com/search-products?" + new URLSearchParams({ q: ["pokemon chinese", en || "", num].filter(Boolean).join(" "), type: "prices" }) };
    cnPxCache.set(key, { exp: Date.now() + 6 * 3600e3, data }); if (cnPxCache.size > 3000) cnPxCache.delete(cnPxCache.keys().next().value);
    res.json(data);
  } catch (e) { res.status(502).json({ error: e.message }); }
});

/* Telling the other side about a new message.
   Push: standard Web Push (RFC 8291 encryption, VAPID sign-in), done with Node's own crypto so nothing extra is
   installed. The VAPID keys come from VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY if set, otherwise they're made once and
   kept in the database (without a database they change on every restart, and phones have to turn notifications on again).
   Email: Brevo's free plan (300 a day) when BREVO_API_KEY and EMAIL_FROM (an address verified in Brevo) are set. At most
   one email per trade every 15 minutes, and none while the person has the page open. */
const MAIL_KEY = process.env.BREVO_API_KEY || "", MAIL_FROM = process.env.EMAIL_FROM || "", MAIL_ON = !!(MAIL_KEY && MAIL_FROM);
const b64u = (b) => Buffer.from(b).toString("base64url");
const VAPID = { pub: "", priv: null };
async function vapidInit() {
  let pub = process.env.VAPID_PUBLIC_KEY || "", d = process.env.VAPID_PRIVATE_KEY || "";
  if (!(pub && d) && kv.on) {
    // a failed read must not make new keys (that would switch off every phone's notifications), so retry instead
    for (let i = 0; ; i++) {
      try { const v = await kv.cmd(["GET", "pp:vapid"]); const s = v == null ? null : JSON.parse(v); if (s && s.pub && s.d) ({ pub, d } = s); break; }
      catch (e) { console.error("push keys read failed, retrying:", e.message); await new Promise((r) => setTimeout(r, Math.min(60e3, 2e3 * 2 ** i))); }
    }
  }
  if (!(pub && d)) {
    const e = crypto.createECDH("prime256v1"); e.generateKeys(); pub = b64u(e.getPublicKey()); d = b64u(e.getPrivateKey());
    await kv.set("vapid", { pub, d });
  }
  const P = Buffer.from(pub, "base64url");
  VAPID.pub = pub; VAPID.priv = crypto.createPrivateKey({ key: { kty: "EC", crv: "P-256", d, x: b64u(P.subarray(1, 33)), y: b64u(P.subarray(33, 65)) }, format: "jwk" });
}
vapidInit().catch((e) => console.error("push keys:", e.message));
function hkdf(salt, ikm, info, len) { const prk = crypto.createHmac("sha256", salt).update(ikm).digest(); return crypto.createHmac("sha256", prk).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, len); }
// the encrypted body a push service passes on to the browser (aes128gcm, one record)
function pushEncrypt(sub, data) {
  const ua = Buffer.from(sub.keys.p256dh, "base64url"), auth = Buffer.from(sub.keys.auth, "base64url");
  const e = crypto.createECDH("prime256v1"); e.generateKeys(); const as = e.getPublicKey(), shared = e.computeSecret(ua), salt = crypto.randomBytes(16);
  const ikm = hkdf(auth, shared, Buffer.concat([Buffer.from("WebPush: info\0"), ua, as]), 32);
  const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16), nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
  const c = crypto.createCipheriv("aes-128-gcm", cek, nonce), body = Buffer.concat([c.update(Buffer.concat([Buffer.from(data), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21); salt.copy(head, 0); head.writeUInt32BE(4096, 16); head[20] = as.length;
  return Buffer.concat([head, as, body]);
}
function vapidAuth(endpoint) {
  const aud = new URL(endpoint).origin, h = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const p = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: pushSubject || "mailto:noreply@price-plot.app" }));
  const sig = crypto.sign("sha256", Buffer.from(h + "." + p), { key: VAPID.priv, dsaEncoding: "ieee-p1363" });
  return `vapid t=${h}.${p}.${b64u(sig)}, k=${VAPID.pub}`;
}
// what the push service said: ok, gone (that subscription is dead and should be dropped), status and its reason
async function pushSend(sub, obj) {
  if (!VAPID.priv) return { ok: false, gone: false, status: 0, why: "push keys aren't ready yet" };
  try {
    const r = await fetch(sub.endpoint, { method: "POST", headers: { "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: "high", Authorization: vapidAuth(sub.endpoint) },
      body: pushEncrypt(sub, JSON.stringify(obj)), signal: AbortSignal.timeout(8000) });
    if (r.ok) return { ok: true, gone: false, status: r.status };
    const why = (await r.text().catch(() => "")).slice(0, 200);
    console.error("push refused:", new URL(sub.endpoint).host, r.status, why);
    return { ok: false, gone: r.status === 404 || r.status === 410, status: r.status, why };
  } catch (e) { console.error("push failed:", e.message); return { ok: false, gone: false, status: 0, why: e.message }; }
}
async function mailSend(to, subject, text, html) {
  if (!MAIL_ON || !to) return;
  try {
    const r = await fetch("https://api.brevo.com/v3/smtp/email", { method: "POST", headers: { "api-key": MAIL_KEY, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ sender: { email: MAIL_FROM, name: "Price Plot" }, to: [{ email: to }], subject, textContent: text, htmlContent: html }), signal: AbortSignal.timeout(10000) });
    if (!r.ok) console.error("email refused:", r.status, (await r.text().catch(() => "")).slice(0, 200));
  } catch (e) { console.error("email failed:", e.message); }
}
const escH = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// to: "me" (you, the link's maker) or "them" (the other trader)
async function shareNotify(x, to, m) {
  try {
    const g = x.trade.give.length, r = x.trade.get.length; // no name: call them by role (both sides have cards: trader; only yours: buyer; only theirs: seller)
    const vendor = x.opts.name || "The vendor", them = themOf(x).name || "The " + (g && r ? "trader" : g ? "buyer" : r ? "seller" : "trader");
    const what = m.up ? "Updated the trade" : m.k ? `Sent numbers back: ${g && !r ? "$" + (+m.k.cashIn || 0).toFixed(2) + " cash" : `${m.k.pct}% trade, ${m.k.cashPct}% cash`}${m.text ? " · " + m.text : ""}` : m.text;
    const base = pushSubject || "";
    if (to === "me") {
      const keep = [];
      for (const s of x.subs || []) if (!(await pushSend(s, { title: x.label ? `${them} · ${x.label}` : them, body: what.slice(0, 180), url: "/?share=" + x.code, tag: "pp-" + x.code })).gone) keep.push(s);
      if (keep.length !== (x.subs || []).length) { const y = await shareGet(x.code); if (y) { y.subs = keep; await sharePut(x.code, y); } }
      return;
    }
    const t = themOf(x), keep = [];
    for (const s of t.subs || []) if (!(await pushSend(s, { title: vendor, body: what.slice(0, 180), url: "/t/" + x.code + "#chat", tag: "pp-" + x.code })).gone) keep.push(s);
    const y = await shareGet(x.code); if (!y) return; const yt = themOf(y);
    if (keep.length !== (t.subs || []).length) yt.subs = keep;
    // email: not if they have notifications on, not while they're on the page (they asked for messages in the last 40 seconds), at most every 15 minutes
    if (yt.email && !keep.length && Date.now() - (yt.mailAt || 0) > 15 * 60e3 && Date.now() - (shareSeen.get(x.code) || 0) > 40e3) {
      yt.mailAt = Date.now();
      const link = (base || "") + "/t/" + x.code + "#chat";
      mailSend(yt.email, `New message about your trade with ${vendor}`, `${vendor}: ${what}\n\nOpen the trade: ${link}\n\nYou get this because you asked for emails about this trade. They stop when the link expires.`,
        `<p style="font:15px/1.5 Helvetica,Arial,sans-serif;color:#191919"><b>${escH(vendor)}</b>: ${escH(what)}</p><p><a href="${escH(link)}" style="display:inline-block;background:#F59E0B;color:#14213D;font:700 15px Helvetica,Arial,sans-serif;text-decoration:none;padding:10px 18px;border-radius:999px">Open the trade</a></p><p style="font:12px Helvetica,Arial,sans-serif;color:#707070">You get this because you asked for emails about this trade. They stop when the link expires.</p>`);
    }
    await sharePut(x.code, y);
  } catch (e) { console.error("notify failed:", e.message); }
}

/* Alerts. Each phone that sets alerts gets its own private key (like a shared trade link: no account). Its alerts,
   settings and inbox are kept under al:<id>, and every phone's id is listed in "aldevs" so the checker can find it.
   The checker runs every 5 minutes while the server is awake, and /api/alerts/tick runs it from outside (a free
   scheduler such as cron-job.org, every 15 minutes, keeps Render awake so alerts are checked overnight too).
   TCGplayer checks run once an hour (ALERTS_EVERY_MINUTES), the same for everyone. eBay searches are the scarcest
   thing the app has, so everything that uses one (underpriced listings, saved searches, PSA 10 prices) runs once a
   day per card or search, plus once right when the alert is saved.
   Checks: price crosses a target (either way), price moves up/down by a % from the price when the alert was set,
   a new eBay listing under a % of TCGplayer market, a new TCGplayer sale, active TCGplayer listings dropping (once a
   day), PSA 10 vs raw NM (once a day, from eBay PSA 10 listings), saved eBay searches, a portfolio value digest and a
   weekly reminder about cards whose price you set yourself. */
const AL_EBAY_DAY = Number(process.env.ALERTS_EBAY_DAILY) || 500; const AL_EBAY_EVERY = 23 * 3600e3; // eBay calls alerts may use a day (eBay allows 5,000 in all)
const AL_EVERY = Math.max(15, Number(process.env.ALERTS_EVERY_MINUTES) || 60); // how often watched cards are checked
const AL_KEEP = 30 * 864e5, AL_INBOX = 200, AL_WATCH = 100, AL_SEARCH = 25;
const alMem = new Map(); let alDevsMem = [];
const alGet = async (id) => (kv.on ? kv.get("al:" + id) : alMem.get(id) || null);
const alPut = async (x) => { if (kv.on) await kv.set("al:" + x.id, x, 400 * 864e2); else alMem.set(x.id, x); };
const alDevs = async () => (kv.on ? (await kv.get("aldevs")) || [] : alDevsMem);
const alDevsPut = async (a) => { if (kv.on) await kv.set("aldevs", a); else alDevsMem = a; };
const alEbay = { day: "", n: 0 };
const alEbayOk = () => { const d = new Date().toISOString().slice(0, 10); if (alEbay.day !== d) { alEbay.day = d; alEbay.n = 0; } return alEbay.n < AL_EBAY_DAY; };
async function alSearch(q, max) {
  if (!alEbayOk()) throw new Error("today's eBay checks for alerts are used up");
  alEbay.n++;
  const filter = ["buyingOptions:{FIXED_PRICE}", ...(max > 0 ? [`price:[..${max}]`, "priceCurrency:USD"] : [])].join(",");
  const j = await ebay("/buy/browse/v1/item_summary/search", { q, ...catParam, limit: 50, sort: "newlyListed", filter }, SCOPE_BROWSE);
  return (j.itemSummaries || []).filter((i) => i.price?.currency === "USD").map((i) => ({ id: String(i.itemId || i.itemWebUrl), title: i.title || "", price: Number(i.price.value), url: i.itemWebUrl, bc: i.condition || "" }));
}
const AL_SET = { under: true, search: true, sold: true, move: true, supply: true, grade: true, digest: "daily", dHour: 6, stale: true, quiet: true, qFrom: 22, qTo: 8, qDeals: false, perCard: 1 };
function alSettings(s, old = AL_SET) {
  s = s && typeof s === "object" ? s : {}; const o = { ...AL_SET, ...old }; delete o.every;
  for (const k of ["under", "search", "sold", "move", "supply", "grade", "stale", "quiet", "qDeals"]) if (k in s) o[k] = !!s[k];
  if (["daily", "weekly", "off"].includes(s.digest)) o.digest = s.digest;
  for (const [k, lo, hi] of [["dHour", 0, 23], ["qFrom", 0, 23], ["qTo", 0, 23]]) if (k in s && Number.isInteger(+s[k])) o[k] = Math.min(hi, Math.max(lo, +s[k]));
  if ([1, 3, 0].includes(+s.perCard)) o.perCard = +s.perCard;
  return o;
}
const alNum = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? Math.round(n * 100) / 100 : null; };
// one watched card from the app: only the fields the checks need
function alWatch(w, old) {
  w = w && typeof w === "object" ? w : {}; old = old || {};
  const tcg = /^\d{1,9}$/.test(String(w.tcg || "")) ? String(w.tcg) : "";
  const o = { id: old.id || crypto.randomBytes(5).toString("hex"), made: old.made || Date.now(), name: str(w.name, 80), set: str(w.set, 80), num: str(w.num, 24), tcg,
    cond: w.cond === "Sealed" ? "Sealed" : tpCond(w.cond) || "Near Mint", print: str(w.print, 40), jp: !!w.jp, img: /^https:\/\/[^\s"'<>]{4,400}$/.test(String(w.img || "")) ? String(w.img) : "",
    cross: null, move: null, under: null, sold: null, supply: null, grade: null, st: old.st || {} };
  const same = old.tcg === o.tcg && old.cond === o.cond && old.print === o.print;
  const px = alNum(w.cross && w.cross.px, 0.01, 1e7); if (w.cross && w.cross.on && px) o.cross = { px, side: same && old.cross && old.cross.px === px ? old.cross.side : null };
  const mp = alNum(w.move && w.move.pct, 0.1, 1000), base = alNum(w.move && w.move.base, 0.01, 1e7);
  if (w.move && w.move.on && mp && (w.move.up || w.move.down)) o.move = { pct: mp, up: !!w.move.up, down: !!w.move.down, base: same && old.move && old.move.pct === mp ? old.move.base : base };
  const up = alNum(w.under && w.under.pct, 1, 150); if (w.under && w.under.on && up) o.under = { pct: up };
  if (w.sold && w.sold.on) o.sold = { on: true };
  const sp = alNum(w.supply && w.supply.pct, 1, 100); if (w.supply && w.supply.on && sp) o.supply = { pct: sp };
  const gx = alNum(w.grade && w.grade.x, 1.1, 100); if (w.grade && w.grade.on && gx && o.cond !== "Sealed") o.grade = { x: gx };
  if (!same) o.st = {};
  return o.name && (o.cross || o.move || o.under || o.sold || o.supply || o.grade) ? o : null;
}
function alSearchIn(s, old) { s = s && typeof s === "object" ? s : {}; old = old || {}; const q = str(s.q, 120); if (!q) return null;
  return { id: old.id || crypto.randomBytes(5).toString("hex"), q, max: alNum(s.max, 0.01, 1e7) || 0, seen: old.q === q ? old.seen || null : null, at: old.q === q ? old.at || 0 : 0, made: old.made || Date.now() }; }
// the phone's portfolio for the digest and the reprice reminder: value, and when you last set the price of each card
function alPf(p) {
  const cards = (Array.isArray(p && p.cards) ? p.cards : []).slice(0, 3000).map((c) => ({ k: str(c.k, 40), name: str(c.name, 80), tcg: /^\d{1,9}$/.test(String(c.tcg || "")) ? String(c.tcg) : "",
    cond: tpCond(c.cond) || "", print: str(c.print, 40), jp: !!c.jp, qty: Math.max(1, Math.min(9999, Math.round(+c.qty || 1))), v: alNum(c.v, 0, 1e7) || 0, live: !!c.live, mine: !!c.mine, at: Number(c.at) || 0 }));
  return { cards, at: Date.now() };
}
const alPublic = (x) => ({ id: x.id, set: x.set, tz: x.tz, email: x.email || "", emailMode: x.emailMode || "off", emailOn: MAIL_ON, push: (x.subs || []).length > 0, vapid: VAPID.pub,
  watches: x.watches.map(({ st, ...w }) => ({ ...w, hit: st.hit || null, now: st.px ?? null })), searches: x.searches.map(({ seen, at, ...s }) => s), pfAt: x.pf ? x.pf.at : 0,
  unread: x.inbox.filter((m) => !m.read).length, every: AL_EVERY, ebayToday: alEbay.day === new Date().toISOString().slice(0, 10) ? alEbay.n : 0, ebayDay: AL_EBAY_DAY, lastRun: x.lastRun || 0 });
async function alMine(req, res) {
  seeHost(req);
  const id = String(req.get("x-alert-id") || "").replace(/[^a-f0-9]/g, "").slice(0, 24), x = id && (await alGet(id));
  if (!x || x.key !== shareHash(req.get("x-alert-key"))) { res.status(404).json({ error: "This phone's alerts weren't found. Set an alert to start again.", gone: true }); return null; }
  return x;
}
app.post("/api/alerts/register", express.json({ limit: "16kb" }), async (req, res) => {
  seeHost(req);
  const id = crypto.randomBytes(8).toString("hex"), key = crypto.randomBytes(18).toString("base64url"), b = req.body || {};
  const x = { id, key: shareHash(key), made: Date.now(), tz: str(b.tz, 60) || "America/Chicago", set: alSettings(b.set), subs: [], email: "", emailMode: "off", watches: [], searches: [], inbox: [], pf: null, dg: null, lastRun: 0 };
  const sub = pushSub(b.sub); if (sub) x.subs = [sub];
  await alPut(x); const all = await alDevs(); all.push(id); await alDevsPut(all.slice(-5000));
  res.json({ ...alPublic(x), key, saved: kv.on });
});
app.get("/api/alerts", async (req, res) => { const x = await alMine(req, res); if (x) res.set("Cache-Control", "no-store").json(alPublic(x)); });
app.put("/api/alerts", express.json({ limit: "2mb" }), async (req, res) => {
  const x = await alMine(req, res); if (!x) return; const b = req.body || {};
  if (b.set) x.set = alSettings(b.set, x.set);
  if (b.tz) x.tz = str(b.tz, 60);
  const sub = pushSub(b.sub); if (sub) x.subs = addSub(x.subs, sub); if (b.sub === null) x.subs = [];
  if (b.email != null) { const e = str(b.email, 254); if (e && !/^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[^\s@<>"]{2,}$/.test(e)) return res.status(400).json({ error: "That email doesn't look right." }); x.email = MAIL_ON ? e : ""; }
  if (["off", "digest", "all"].includes(b.emailMode)) x.emailMode = b.emailMode;
  if (b.watch) { const old = x.watches.find((w) => w.id === b.watch.id), w = alWatch(b.watch, old);
    if (old) { if (w) x.watches[x.watches.indexOf(old)] = w; else x.watches = x.watches.filter((y) => y !== old); }
    else if (w) { if (x.watches.length >= AL_WATCH) return res.status(400).json({ error: `You can watch up to ${AL_WATCH} cards.` }); x.watches.unshift(w); } }
  if (b.unwatch) x.watches = x.watches.filter((w) => w.id !== b.unwatch);
  if (b.search) { const old = x.searches.find((s) => s.id === b.search.id), s = alSearchIn(b.search, old);
    if (old) { if (s) x.searches[x.searches.indexOf(old)] = s; } else if (s) { if (x.searches.length >= AL_SEARCH) return res.status(400).json({ error: `You can save up to ${AL_SEARCH} searches.` }); x.searches.unshift(s); } }
  if (b.unsearch) x.searches = x.searches.filter((s) => s.id !== b.unsearch);
  if (b.pf) x.pf = alPf(b.pf);
  await alPut(x); res.json(alPublic(x));
  // a new or changed alert is checked right away (its starting price, the listings already up)
  const only = b.watch ? (x.watches.find((w) => w.id === b.watch.id) || x.watches[0] || {}).id : b.search ? (x.searches.find((y) => y.id === b.search.id) || x.searches[0] || {}).id : null;
  if (only) alRun(x.id, false, only).catch((e) => console.error("alerts:", e.message));
});
app.delete("/api/alerts", async (req, res) => { const x = await alMine(req, res); if (!x) return; if (kv.on) await kv.del("al:" + x.id); else alMem.delete(x.id); await alDevsPut((await alDevs()).filter((i) => i !== x.id)); res.json({ ok: true }); });
app.get("/api/alerts/inbox", async (req, res) => {
  const x = await alMine(req, res); if (!x) return;
  res.set("Cache-Control", "no-store").json({ inbox: x.inbox, unread: x.inbox.filter((m) => !m.read).length });
});
app.post("/api/alerts/read", express.json({ limit: "16kb" }), async (req, res) => {
  const x = await alMine(req, res); if (!x) return; const ids = Array.isArray(req.body && req.body.ids) ? new Set(req.body.ids.map(String)) : null;
  for (const m of x.inbox) if (!ids || ids.has(m.id)) m.read = true;
  await alPut(x); res.json({ ok: true, unread: x.inbox.filter((m) => !m.read).length });
});
app.post("/api/alerts/clear", async (req, res) => { const x = await alMine(req, res); if (!x) return; x.inbox = []; await alPut(x); res.json({ ok: true }); });
app.post("/api/alerts/test", express.json({ limit: "8kb" }), async (req, res) => {
  const x = await alMine(req, res); if (!x) return;
  const sub = pushSub(req.body && req.body.sub); if (sub) { x.subs = addSub(x.subs, sub); await alPut(x); }
  if (!(x.subs || []).length) return res.status(400).json({ error: "Notifications aren't on for this phone yet." });
  const results = []; for (const s of x.subs) results.push({ host: new URL(s.endpoint).host, ...(await pushSend(s, { title: "Price Plot", body: "Test alert: notifications are working.", url: "/?alerts=1", tag: "pp-test" })) });
  res.json({ results });
});
// run the checker from outside (a free scheduler), at most once every 4 minutes
let alTickAt = 0;
app.get("/api/alerts/tick", (req, res) => { res.set("Cache-Control", "no-store"); seeHost(req); if (Date.now() - alTickAt > 4 * 60e3) { alTickAt = Date.now(); alRunAll().catch((e) => console.error("alerts:", e.message)); } res.json({ ok: true }); });
setInterval(() => { if (Date.now() - alTickAt > 4 * 60e3) { alTickAt = Date.now(); alRunAll().catch((e) => console.error("alerts:", e.message)); } }, 5 * 60e3);

// local hour and day in the phone's time zone
function alLocal(tz, t = Date.now()) {
  try { const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz || "America/Chicago", hour: "numeric", hourCycle: "h23", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(t)).map((y) => [y.type, y.value]));
    return { hour: +p.hour % 24, wd: p.weekday, day: `${p.year}-${p.month}-${p.day}` }; } catch { return alLocal("America/Chicago", t); }
}
const alQuiet = (x) => { if (!x.set.quiet) return false; const h = alLocal(x.tz).hour, a = x.set.qFrom, b = x.set.qTo; return a === b ? false : a < b ? h >= a && h < b : h >= a || h < b; };
const money2 = (v) => "$" + Number(v).toLocaleString("en-US", { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
const COND_AB = { "Near Mint": "NM", "Lightly Played": "LP", "Moderately Played": "MP", "Heavily Played": "HP", Damaged: "DMG", Sealed: "Sealed" };
// a TCGplayer sale or listing at the watched condition (sealed products have just the one)
const alCondOk = (w, c) => w.cond === "Sealed" || tpCond(c) === w.cond;
const alCardName = (w) => `${w.name}${w.print && !/^normal$/i.test(w.print) ? " · " + w.print : ""} · ${COND_AB[w.cond] || w.cond}`;
// an alert: into the inbox, then a notification (unless it's quiet hours) and an email (if asked for)
async function alSend(x, m, w) {
  const now = Date.now(), lim = x.set.perCard;
  if (w && lim) { const k = "n_" + m.kind, day = alLocal(x.tz).day, c = w.st[k] && w.st[k].day === day ? w.st[k] : { day, n: 0 }; if (c.n >= lim) return; c.n++; w.st[k] = c; }
  const msg = { id: crypto.randomBytes(5).toString("hex"), at: now, read: false, ...m, ...(w ? { wid: w.id, card: { name: w.name, set: w.set, num: w.num, tcg: w.tcg, cond: w.cond, print: w.print, img: w.img } } : {}) };
  x.inbox.unshift(msg); x.inbox = x.inbox.filter((y) => now - y.at < AL_KEEP).slice(0, AL_INBOX);
  const deal = m.kind === "under" || m.kind === "search", quiet = alQuiet(x) && !(deal && x.set.qDeals);
  if (!quiet && (x.subs || []).length) {
    const keep = []; for (const s of x.subs) { if (!(await pushSend(s, { title: m.title, body: m.body.slice(0, 180), url: "/?alerts=1", tag: "pp-al-" + (w ? w.id + m.kind : msg.id) })).gone) keep.push(s); else (x._gone = x._gone || []).push(s.endpoint); }
    x.subs = keep;
  }
  if (x.email && (x.emailMode === "all" || (x.emailMode === "digest" && m.kind === "digest"))) {
    const link = (pushSubject || "") + "/?alerts=1";
    mailSend(x.email, m.title, `${m.title}\n${m.body}\n\nOpen Price Plot: ${link}`, `<p style="font:15px/1.5 Helvetica,Arial,sans-serif;color:#191919"><b>${escH(m.title)}</b><br>${escH(m.body).replace(/\n/g, "<br>")}</p>${m.url ? `<p><a href="${escH(m.url)}" style="color:#B45309;font:700 15px Helvetica,Arial,sans-serif">${escH(m.act || "Open")}</a></p>` : ""}<p><a href="${escH(link)}" style="display:inline-block;background:#F59E0B;color:#14213D;font:700 15px Helvetica,Arial,sans-serif;text-decoration:none;padding:10px 18px;border-radius:999px">Open Price Plot</a></p>`);
  }
}
const alPx = async (w) => { const m = await tcgMarket(w.tcg, w.cond, w.print, w.jp, true).catch(() => null); return m && m.market > 0 ? m.market : null; };
const alQ = (w) => `${w.name.replace(/\s*\([^)]*\)/g, "")} ${w.num || ""}`.trim();
async function alCheckWatch(x, w, first) {
  const S = x.set, st = w.st, now = Date.now(), daily = now - (st.dayAt || 0) > 20 * 3600e3;
  const px = w.tcg ? await alPx(w) : null;
  if (px) st.px = px;
  // price crosses a target, either way
  if (w.cross && px && S.move) { const side = px >= w.cross.px ? "above" : "below";
    if (w.cross.side && side !== w.cross.side) { await alSend(x, { kind: "cross", group: "market", title: `${w.name} crossed ${money2(w.cross.px)}`, body: `${alCardName(w)} is now ${money2(px)} on TCGplayer, ${side} your ${money2(w.cross.px)} target.` }, w); st.hit = "cross"; }
    w.cross.side = side; }
  // price moves up/down by a %, from the price when the alert was set (then from the price it alerted at)
  if (w.move && px && S.move) { if (!(w.move.base > 0)) w.move.base = px; else { const ch = (px - w.move.base) / w.move.base * 100;
    if ((w.move.up && ch >= w.move.pct) || (w.move.down && ch <= -w.move.pct)) { await alSend(x, { kind: "move", group: "market", title: `${w.name} ${ch > 0 ? "up" : "down"} ${Math.abs(ch).toFixed(1)}%`, body: `${alCardName(w)} went from ${money2(w.move.base)} to ${money2(px)} on TCGplayer.` }, w); w.move.base = px; st.hit = "move"; } } }
  // a new eBay listing at or under a % of TCGplayer market (raw, same condition or none given)
  if (w.under && px && S.under && alEbayOk() && (first || now - (st.uAt || 0) > AL_EBAY_EVERY)) {
    st.uAt = now;
    const lim = Math.round(px * w.under.pct) / 100, q = alQ(w), pq = parseQuery(q), seen = new Set(st.useen || []);
    const items = await alSearch(q, lim).catch((e) => (console.error("alerts eBay:", e.message), null));
    if (items) { const ab = COND_AB[w.cond];
      const fits = items.filter((i) => i.price <= lim && relevant(i.title, pq, q) && !parseGrade(i.title).grader && (() => { const c = parseCond(i.title, i.bc); return w.cond === "Sealed" || !c || c === ab; })());
      if (st.useen) for (const i of fits.filter((y) => !seen.has(y.id)).slice(0, 3))
        await alSend(x, { kind: "under", group: "buy", title: `Underpriced: ${w.name}`, body: `Listed on eBay for ${money2(i.price)}, ${Math.round(i.price / px * 100)}% of TCGplayer market (${money2(px)}). ${i.title}`, url: i.url, act: "View listing" }, w);
      st.useen = [...new Set([...items.map((i) => i.id), ...(st.useen || [])])].slice(0, 300); } }
  // a new TCGplayer sale at this condition and printing
  if (w.sold && w.tcg && S.sold && (first || now - (st.soldAt || 0) > 55 * 60e3)) {
    st.soldAt = now;
    const sales = await tpSales(w.tcg).catch(() => null);
    if (sales) { const pr = (w.print || "").toLowerCase(), mine = sales.filter((s) => alCondOk(w, s.cond) && (!pr || s.print.toLowerCase() === pr) && (w.jp ? /japan/i.test(s.lang) : !/japan/i.test(s.lang || "")))
        .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
      const last = st.lastSale || 0, fresh = mine.filter((s) => Date.parse(s.date) > last);
      if (last && fresh.length) { const s = fresh[0], prev = mine.find((y) => Date.parse(y.date) <= last), gap = prev ? Math.round((Date.parse(s.date) - Date.parse(prev.date)) / 864e5) : null;
        await alSend(x, { kind: "sold", group: "buy", title: `New sale: ${w.name}`, body: `${alCardName(w)} sold on TCGplayer for ${money2(s.price)}${fresh.length > 1 ? ` (${fresh.length} new sales)` : ""}.${gap >= 14 ? ` First sale${w.cond === "Sealed" ? "" : " at this condition"} in ${gap} days.` : ""}`, url: `https://www.tcgplayer.com/product/${w.tcg}`, act: "Open on TCGplayer" }, w); st.hit = "sold"; }
      if (mine.length) st.lastSale = Math.max(last, Date.parse(mine[0].date)); else if (!last) st.lastSale = 1; } }
  if (daily) {
    st.dayAt = now;
    // supply: active TCGplayer listings at this condition and printing, once a day, against a week ago
    if (w.supply && w.tcg && S.supply) { const ls = await tpListings(w.tcg).catch(() => null);
      if (ls) { const pr = (w.print || "").toLowerCase(), n = ls.filter((l) => alCondOk(w, l.cond) && (!pr || l.print.toLowerCase() === pr) && (w.jp ? /japan/i.test(l.lang) : !/japan/i.test(l.lang || ""))).length;
        const h = (st.sup || []).filter((y) => now - y[0] < 9 * 864e5); const old = h.find((y) => now - y[0] >= 6 * 864e5);
        if (old && old[1] >= 4 && n <= old[1] * (1 - w.supply.pct / 100) && now - (st.supAt || 0) > 6 * 864e5) { st.supAt = now; await alSend(x, { kind: "supply", group: "market", title: `Supply drying up: ${w.name}`, body: `${alCardName(w)}: TCGplayer listings down ${Math.round((1 - n / old[1]) * 100)}% this week (${old[1]} to ${n}).` }, w); st.hit = "supply"; }
        h.push([now, n]); st.sup = h; } }
    // worth grading: PSA 10 (middle eBay PSA 10 listing) against raw NM on TCGplayer
    if (w.grade && w.tcg && S.grade && w.cond !== "Sealed" && alEbayOk()) { const nm = w.cond === "Near Mint" ? px : (await tcgMarket(w.tcg, "Near Mint", w.print, w.jp, true).catch(() => null))?.market;
      if (nm > 0) { const q = alQ(w) + " psa 10", pq = parseQuery(alQ(w)), items = await alSearch(q, 0).catch(() => null);
        const p10 = (items || []).filter((i) => relevant(i.title, pq, alQ(w)) && (() => { const g = parseGrade(i.title); return g.grader === "PSA" && g.grade === 10; })()).map((i) => i.price).sort((a, b) => a - b);
        if (p10.length >= 3) { const mid = p10[Math.floor(p10.length / 2)], r = mid / nm; st.gr = Math.round(r * 10) / 10;
          if (r >= w.grade.x && now - (st.grAt || 0) > 7 * 864e5) { st.grAt = now; await alSend(x, { kind: "grade", group: "market", title: `Worth grading: ${w.name}`, body: `PSA 10 copies are listed around ${money2(mid)} on eBay, ${r.toFixed(1)}× raw NM (${money2(nm)}).` }, w); st.hit = "grade"; } } } }
  }
}
async function alCheckSearch(x, s, first) {
  if (!x.set.search || !alEbayOk() || (!first && Date.now() - (s.at || 0) < AL_EBAY_EVERY)) return;
  s.at = Date.now();
  const items = await alSearch(s.q, s.max).catch(() => null); if (!items) return;
  const seen = new Set(s.seen || []), fresh = s.seen ? items.filter((i) => !seen.has(i.id)) : [];
  if (fresh.length) { const lo = Math.min(...fresh.map((i) => i.price));
    await alSend(x, { kind: "search", group: "buy", title: `“${s.q}”: ${fresh.length} new listing${fresh.length === 1 ? "" : "s"}`, body: `${fresh.length === 1 ? fresh[0].title + " · " : ""}lowest ${money2(lo)} on eBay`, url: fresh.length === 1 ? fresh[0].url : `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(s.q)}&_sop=10`, act: fresh.length === 1 ? "View listing" : "See them on eBay", sq: s.q }); }
  s.seen = [...new Set([...items.map((i) => i.id), ...(s.seen || [])])].slice(0, 300);
}
// the value digest (daily or weekly, Mondays, at the hour picked) and the weekly reprice reminder
// biggest movers go by the price change of one copy, not times how many you own
async function alPortfolio(x) {
  const S = x.set, L = alLocal(x.tz), pf = x.pf; if (!pf || !pf.cards.length) return;
  x.dg = x.dg || {};
  if (S.digest !== "off" && L.hour >= S.dHour && x.dg.day !== L.day && (S.digest === "daily" || L.wd === "Mon")) {
    x.dg.day = L.day; const vals = {}; let total = 0;
    for (const c of pf.cards) { let v = c.v; if (c.live && c.tcg) { const m = await tcgMarket(c.tcg, c.cond, c.print, c.jp, false).catch(() => null); if (m && m.market > 0) v = m.market; } vals[c.k] = v; total += v * c.qty; }
    const prev = x.dg.total, pv = x.dg.vals || {};
    if (prev > 0 && Math.abs(total - prev) / prev >= 0.01) {
      const mv = pf.cards.filter((c) => pv[c.k] != null).map((c) => ({ name: c.name, d: vals[c.k] - pv[c.k] })).filter((y) => Math.abs(y.d) >= 1).sort((a, b) => Math.abs(b.d) - Math.abs(a.d)).slice(0, 3);
      const d = total - prev;
      await alSend(x, { kind: "digest", group: "pf", title: `Portfolio ${d >= 0 ? "+" : "−"}${money2(Math.abs(Math.round(d)))} (${d >= 0 ? "+" : "−"}${Math.abs(d / prev * 100).toFixed(1)}%)`, body: `Now ${money2(Math.round(total))}${S.digest === "weekly" ? " this week" : " since yesterday"}.${mv.length ? " Biggest movers: " + mv.map((y) => `${y.name} ${y.d >= 0 ? "+" : "−"}${money2(Math.abs(Math.round(y.d)))}`).join(", ") : ""}` });
    }
    x.dg.total = total; x.dg.vals = vals;
  }
  if (S.stale && L.hour >= 8 && L.wd === "Mon" && x.dg.staleDay !== L.day) {
    x.dg.staleDay = L.day; const old = pf.cards.filter((c) => c.mine && c.at && Date.now() - c.at > 30 * 864e5);
    if (old.length) await alSend(x, { kind: "stale", group: "pf", title: `${old.length} card${old.length === 1 ? "" : "s"} not repriced in 30+ days`, body: `Prices you set yourself (graded and your own prices): ${old.slice(0, 4).map((c) => c.name).join(", ")}${old.length > 4 ? ` and ${old.length - 4} more` : ""}. Worth a look before your next show.` });
  }
}
const alBusy = new Set();
// only: just one new or changed alert or search, checked right away (its starting price, the listings already up)
async function alRun(id, force, only) {
  if (alBusy.has(id)) { if (only) setTimeout(() => alRun(id, force, only).catch(() => {}), 20e3); return; } alBusy.add(id);
  try {
    const x = await alGet(id); if (!x) return;
    if (only) {
      for (const w of x.watches.filter((y) => y.id === only)) { try { await alCheckWatch(x, w, true); } catch (e) { console.error("alert check:", w.name, e.message); } }
      for (const s of x.searches.filter((y) => y.id === only)) { try { await alCheckSearch(x, s, true); } catch (e) { console.error("alert search:", s.q, e.message); } }
      return await alSave(x);
    }
    if (!force && Date.now() - (x.lastRun || 0) < AL_EVERY * 60e3 - 60e3) { const sig = () => [x.dg && x.dg.day, x.dg && x.dg.staleDay, x.inbox[0] && x.inbox[0].id].join("|"), was = sig(); await alPortfolio(x); if (sig() !== was) await alSave(x); return; }
    x.lastRun = Date.now();
    for (const w of x.watches) { try { await alCheckWatch(x, w, false); } catch (e) { console.error("alert check:", w.name, e.message); } }
    for (const s of x.searches) { try { await alCheckSearch(x, s); } catch (e) { console.error("alert search:", s.q, e.message); } }
    await alPortfolio(x).catch((e) => console.error("alert digest:", e.message));
    await alSave(x);
  } finally { alBusy.delete(id); }
}
// save the checks' results onto the newest copy, so settings or alerts changed in the app meanwhile aren't lost
async function alSave(x) {
  const y = await alGet(x.id); if (!y) return;
  const byId = new Map(x.watches.map((w) => [w.id, w])), sById = new Map(x.searches.map((s) => [s.id, s]));
  for (const w of y.watches) { const n = byId.get(w.id); if (n && n.tcg === w.tcg && n.cond === w.cond && n.print === w.print) { w.st = n.st; if (w.cross && n.cross && w.cross.px === n.cross.px) w.cross.side = n.cross.side; if (w.move && n.move && w.move.pct === n.move.pct) w.move.base = n.move.base; } }
  for (const s of y.searches) { const n = sById.get(s.id); if (n && n.q === s.q) { s.seen = n.seen; s.at = n.at; } }
  const ids = new Set(y.inbox.map((m) => m.id)); y.inbox = [...x.inbox.filter((m) => !ids.has(m.id)), ...y.inbox].sort((a, b) => b.at - a.at).slice(0, AL_INBOX);
  y.subs = (y.subs || []).filter((s) => !(x._gone || []).includes(s.endpoint)); // drop phones the push service says are gone
  y.lastRun = Math.max(y.lastRun || 0, x.lastRun || 0); y.dg = x.dg || y.dg;
  await alPut(y);
}
async function alRunAll() { for (const id of await alDevs()) await alRun(id).catch((e) => console.error("alerts:", e.message)); }

app.listen(PORT, () => console.log(`Running at http://localhost:${PORT}`));
