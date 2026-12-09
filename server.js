import express from "express";
import dotenv from "dotenv";
dotenv.config();

const app = express();
app.use(express.json());
app.use(express.static("public"));

const PORT = process.env.PORT || 3000;
const ODDSRELAY_KEY = process.env.ODDSRELAY_KEY || "";
const BASE = "https://api.oddsrelay.io";
const ALLOWED = new Set([
  "bangbet_ng",
  "betway_ng",
  "footballcom_ng",
  "fortebet_ng",
  "livescore_bet_ng",
  "mozzartbet_ng",
  "msport_ng",
  "naijabet_ng",
  "nairabet_ng"
]);
const SPORTS = new Set(["soccer","basketball","tennis","baseball","ice_hockey","american_football","cricket","rugby_union"]);
const BOOK_ALIASES = {
  bangbet_ng: ["bangbet_ng", "bangbet"],
  betway_ng: ["betway_ng", "betway"],
  footballcom_ng: ["footballcom_ng", "football.com"],
  fortebet_ng: ["fortebet_ng", "fortebet"],
  livescore_bet_ng: ["livescore_bet_ng", "livescore bet"],
  mozzartbet_ng: ["mozzartbet_ng", "mozzartbet"],
  msport_ng: ["msport_ng", "msport"],
  naijabet_ng: ["naijabet_ng", "naijabet"],
  nairabet_ng: ["nairabet_ng", "nairabet"]
};

async function oddsRelay(path) {
  if (!ODDSRELAY_KEY) throw new Error("Add your OddsRelay API key to .env before scanning.");
  const r = await fetch(`${BASE}${path}`, {
    headers: { "Authorization": `Bearer ${ODDSRELAY_KEY}`, "Accept": "application/json" }
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.message || body.error || `Odds provider returned HTTP ${r.status}`);
  return body;
}
function arr(v) { return Array.isArray(v) ? v : []; }
function normBook(s) {
  const v = String(s || "").toLowerCase().replace(/[\s_-]+/g, "");
  for (const [canonical, aliases] of Object.entries(BOOK_ALIASES)) {
    if (aliases.some(a => a.toLowerCase().replace(/[\s_-]+/g, "") === v)) return canonical;
  }
  return null;
}
function getEvents(payload) {
  if (Array.isArray(payload)) return payload;
  for (const k of ["data","events","results","odds"]) {
    if (Array.isArray(payload?.[k])) return payload[k];
    if (Array.isArray(payload?.data?.[k])) return payload.data[k];
  }
  return [];
}
function extractMarkets(event) {
  return arr(event.markets || event.bookmakers?.flatMap?.(b => arr(b.markets)) || event.odds);
}
function buildOpportunities(events, totalStake) {
  const out = [];
  for (const event of events) {
    const books = arr(event.bookmakers);
    const marketMap = new Map();
    // Raw feeds commonly nest markets under each bookmaker.
    for (const book of books) {
      const bookName = normBook(book.key || book.name || book.bookmaker);
      if (!bookName || !ALLOWED.has(bookName)) continue;
      for (const market of arr(book.markets)) {
        const marketKey = `${market.key || market.name || "market"}|${market.point ?? market.line ?? ""}`;
        if (!marketMap.has(marketKey)) marketMap.set(marketKey, {name: market.title || market.name || market.key || "Market", outcomes: new Map()});
        const bucket = marketMap.get(marketKey);
        for (const outcome of arr(market.outcomes)) {
          const label = String(outcome.name || outcome.label || outcome.outcome || "");
          const price = Number(outcome.price ?? outcome.odds);
          if (!label || !Number.isFinite(price) || price <= 1) continue;
          const current = bucket.outcomes.get(label) || [];
          current.push({bookmaker: bookName, odds: price});
          bucket.outcomes.set(label, current);
        }
      }
    }
    // Some providers return one market list with bookmaker-specific odds maps.
    for (const market of extractMarkets(event)) {
      const key = `${market.key || market.name || "market"}|${market.point ?? market.line ?? ""}`;
      if (!marketMap.has(key)) marketMap.set(key, {name: market.title || market.name || market.key || "Market", outcomes: new Map()});
      const bucket = marketMap.get(key);
      for (const outcome of arr(market.outcomes)) {
        const label = String(outcome.name || outcome.label || outcome.outcome || "");
        if (!label) continue;
        const oddsMap = outcome.odds || outcome.bookmakers || {};
        const entries = Array.isArray(oddsMap) ? oddsMap.map(x => [x.bookmaker || x.key || x.name, x.price ?? x.odds]) : Object.entries(oddsMap);
        for (const [rawBook, rawPrice] of entries) {
          const bookmaker = normBook(rawBook), price = Number(rawPrice?.price ?? rawPrice?.odds ?? rawPrice);
          if (!bookmaker || !ALLOWED.has(bookmaker) || !Number.isFinite(price) || price <= 1) continue;
          const current = bucket.outcomes.get(label) || [];
          current.push({bookmaker, odds: price});
          bucket.outcomes.set(label, current);
        }
      }
    }
    for (const [marketKey, market] of marketMap) {
      const legs = [];
      for (const [outcome, prices] of market.outcomes) {
        const best = prices.sort((a,b) => b.odds-a.odds)[0];
        if (best) legs.push({outcome, ...best});
      }
      // A market is only usable if at least two outcomes have prices.
      if (legs.length < 2) continue;
      const implied = legs.reduce((sum, leg) => sum + 1/leg.odds, 0);
      if (implied >= 1) continue;
      const payout = totalStake / implied;
      const stakeLegs = legs.map(leg => ({...leg, stake: totalStake * (1/leg.odds) / implied, return: payout}));
      out.push({
        event: event.name || `${event.home_team || event.home || "Home"} vs ${event.away_team || event.away || "Away"}`,
        sport: event.sport_key || event.sport || "unknown",
        commence_time: event.commence_time || event.start_time || event.kickoff || null,
        market: market.name,
        implied_probability: implied,
        profit_percent: (1/implied - 1) * 100,
        total_stake: totalStake,
        guaranteed_return: payout,
        guaranteed_profit: payout-totalStake,
        legs: stakeLegs
      });
    }
  }
  return out.sort((a,b) => b.profit_percent-a.profit_percent);
}

app.get("/api/status", async (_req,res) => {
  if (!ODDSRELAY_KEY) return res.json({connected:false, message:"OddsRelay key not configured", supportedSports:[...SPORTS]});
  try {
    const [coverage, books] = await Promise.all([
      oddsRelay("/v2/coverage?region=ng"),
      oddsRelay("/v2/bookmakers?region=ng")
    ]);
    res.json({connected:true, coverage, bookmakers:books, supportedSports:[...SPORTS]});
  } catch (e) { res.status(502).json({connected:false,error:e.message}); }
});

app.get("/api/scan", async (req,res) => {
  try {
    const sport = String(req.query.sport || "soccer").toLowerCase();
    const stake = Number(req.query.stake || 7000);
    if (!SPORTS.has(sport)) return res.status(400).json({error:"Unsupported sport selected."});
    if (!Number.isFinite(stake) || stake <= 0) return res.status(400).json({error:"Enter a valid total stake."});
    // Request raw Nigeria board; the provider's actual response determines which
    // selected bookmaker prices are available. No missing price is synthesized.
    const data = await oddsRelay(`/v2/odds/raw?region=ng&sports=${encodeURIComponent(sport)}&markets=h2h`);
    const events = getEvents(data);
    const opportunities = buildOpportunities(events, stake);
    const returnedBooks = new Set();
    for (const ev of events) for (const b of arr(ev.bookmakers)) {
      const canonical = normBook(b.key || b.name || b.bookmaker);
      if (canonical) returnedBooks.add(canonical);
    }
    res.json({
      sport, region:"ng", checked_events:events.length,
      verified_bookmakers:[...returnedBooks],
      opportunities,
      fetched_at:new Date().toISOString(),
      note: events.length ? "Only odds returned by the provider were considered." : "No events were returned for this sport and region."
    });
  } catch (e) { res.status(502).json({error:e.message}); }
});

app.listen(PORT, () => console.log(`Multi-sport arbitrage dashboard running on http://localhost:${PORT}`));
