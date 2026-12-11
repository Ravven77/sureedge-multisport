
import express from "express";
import dotenv from "dotenv";

dotenv.config();

const app = express();
app.use(express.json());
app.use(express.static("public"));
app.get("/api/config", (_req, res) => {
  res.json({
    supabaseUrl: process.env.SUPABASE_URL || "",
    supabaseKey: process.env.SUPABASE_PUBLISHABLE_KEY || ""
  });
});
const PORT = process.env.PORT || 3000;
const ODDSRELAY_KEY = process.env.ODDSRELAY_KEY || "";
const BASE = "https://api.oddsrelay.io";
const MAX_PAGES = 20;

const ALLOWED = new Set([
  "bangbet_ng", "betway_ng", "footballcom_ng",
  "fortebet_ng", "livescore_bet_ng", "mozzartbet_ng",
  "msport_ng", "naijabet_ng", "nairabet_ng"
]);

const SPORTS = new Set([
  "soccer", "basketball", "tennis", "baseball",
  "ice_hockey", "american_football", "cricket", "rugby_union"
]);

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
  if (!ODDSRELAY_KEY) {
    throw new Error("OddsRelay API key is not configured on Render.");
  }

  const response = await fetch(`${BASE}${path}`, {
    headers: {
      Authorization: `Bearer ${ODDSRELAY_KEY}`,
      Accept: "application/json",
      "Accept-Encoding": "gzip"
    }
  });

  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      body?.error?.message ||
      body?.message ||
      body?.error ||
      `Odds provider returned HTTP ${response.status}`
    );
  }

  return body;
}

function arr(value) {
  return Array.isArray(value) ? value : [];
}

function normBook(value) {
  const name = String(value || "")
    .toLowerCase()
    .replace(/[\s_-]+/g, "");

  for (const [canonical, aliases] of Object.entries(BOOK_ALIASES)) {
    if (aliases.some(alias =>
      alias.toLowerCase().replace(/[\s_-]+/g, "") === name
    )) {
      return canonical;
    }
  }

  return null;
}

function getEvents(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload?.events)) return payload.events;
  if (Array.isArray(payload?.results)) return payload.results;
  if (Array.isArray(payload?.odds)) return payload.odds;
  return [];
}

function getLagosToday() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const values = {};
  for (const part of parts) values[part.type] = part.value;

  return `${values.year}-${values.month}-${values.day}`;
}

function getDateWindow(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error("Invalid date. Use YYYY-MM-DD.");
  }

  const [year, month, day] = date.split("-").map(Number);
  const check = new Date(Date.UTC(year, month - 1, day));

  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new Error("Please select a valid calendar date.");
  }

  // Nigeria uses UTC+1.
  const start = Date.UTC(year, month - 1, day) - 60 * 60 * 1000;
  const end = start + 24 * 60 * 60 * 1000;

  return {
    from: new Date(start).toISOString(),
    to: new Date(end).toISOString()
  };
}

function extractMarkets(event) {
  return arr(
    event.markets ||
    event.bookmakers?.flatMap(book => arr(book.markets)) ||
    event.odds
  );
}

function buildOpportunities(events, totalStake) {
  const opportunities = [];

  for (const event of events) {
    const marketMap = new Map();

    for (const book of arr(event.bookmakers)) {
      const bookmaker = normBook(
        book.key || book.name || book.bookmaker
      );

      if (!bookmaker || !ALLOWED.has(bookmaker)) continue;

      for (const market of arr(book.markets)) {
        const key = `${market.key || market.name || "market"}|${market.point ?? market.line ?? ""}`;

        if (!marketMap.has(key)) {
          marketMap.set(key, {
            name: market.title || market.name || market.key || "Market",
            outcomes: new Map()
          });
        }

        const bucket = marketMap.get(key);

        for (const outcome of arr(market.outcomes)) {
          const label = String(
            outcome.side || outcome.name || outcome.label || outcome.outcome || ""
          );

          const price = Number(outcome.price ?? outcome.odds);

          if (!label || !Number.isFinite(price) || price <= 1) continue;

          const current = bucket.outcomes.get(label) || [];
          current.push({ bookmaker, odds: price });
          bucket.outcomes.set(label, current);
        }
      }
    }

    for (const market of extractMarkets(event)) {
      const key = `${market.key || market.name || "market"}|${market.point ?? market.line ?? ""}`;

      if (!marketMap.has(key)) {
        marketMap.set(key, {
          name: market.title || market.name || market.key || "Market",
          outcomes: new Map()
        });
      }

      const bucket = marketMap.get(key);

      for (const outcome of arr(market.outcomes)) {
        const label = String(
          outcome.side || outcome.name || outcome.label || outcome.outcome || ""
        );

        if (!label) continue;

        const oddsMap = outcome.odds || outcome.bookmakers || {};
        const entries = Array.isArray(oddsMap)
          ? oddsMap.map(item => [
              item.bookmaker || item.key || item.name,
              item.price ?? item.odds
            ])
          : Object.entries(oddsMap);

        for (const [rawBook, rawPrice] of entries) {
          const bookmaker = normBook(rawBook);
          const price = Number(
            rawPrice?.price ?? rawPrice?.odds ?? rawPrice
          );

          if (
            !bookmaker ||
            !ALLOWED.has(bookmaker) ||
            !Number.isFinite(price) ||
            price <= 1
          ) continue;

          const current = bucket.outcomes.get(label) || [];
          current.push({ bookmaker, odds: price });
          bucket.outcomes.set(label, current);
        }
      }
    }

    for (const market of marketMap.values()) {
      const legs = [];

      for (const [outcome, prices] of market.outcomes) {
        const best = [...prices].sort((a, b) => b.odds - a.odds)[0];
        if (best) legs.push({ outcome, ...best });
      }

      if (legs.length < 2) continue;

      const implied = legs.reduce(
        (sum, leg) => sum + 1 / leg.odds,
        0
      );

      if (implied >= 1) continue;

      const payout = totalStake / implied;

      const stakeLegs = legs.map(leg => ({
        ...leg,
        stake: totalStake * (1 / leg.odds) / implied,
        return: payout
      }));

      opportunities.push({
        event: event.name ||
          `${event.home_team || event.home || "Home"} vs ${event.away_team || event.away || "Away"}`,
        event_id: event.event_id || event.id || null,
        sport: event.sport_key || event.sport || "unknown",
        commence_time: event.commence_time || event.start_time || null,
        market: market.name,
        implied_probability: implied,
        profit_percent: (1 / implied - 1) * 100,
        total_stake: totalStake,
        guaranteed_return: payout,
        guaranteed_profit: payout - totalStake,
        legs: stakeLegs
      });
    }
  }

  return opportunities.sort(
    (a, b) => b.profit_percent - a.profit_percent
  );
}

app.get("/api/status", async (_req, res) => {
  if (!ODDSRELAY_KEY) {
    return res.json({
      connected: false,
      message: "OddsRelay key not configured",
      supportedSports: [...SPORTS]
    });
  }

  try {
    const [coverage, bookmakers] = await Promise.all([
      oddsRelay("/v2/coverage?region=ng"),
      oddsRelay("/v2/bookmakers?region=ng")
    ]);

    res.json({
      connected: true,
      coverage,
      bookmakers,
      supportedSports: [...SPORTS]
    });
  } catch (error) {
    res.status(502).json({
      connected: false,
      error: error.message
    });
  }
});

app.get("/api/scan", async (req, res) => {
  try {
    const sport = String(req.query.sport || "soccer").toLowerCase();
    const stake = Number(req.query.stake || 7000);
    const date = String(req.query.date || getLagosToday());
    const match = String(req.query.match || "").trim();

    if (!SPORTS.has(sport)) {
      return res.status(400).json({
        error: "Unsupported sport selected."
      });
    }

    if (!Number.isFinite(stake) || stake <= 0) {
      return res.status(400).json({
        error: "Enter a valid total stake."
      });
    }

    const window = getDateWindow(date);

    
const params = new URLSearchParams({
  region: "ng",
  sports: sport,
  bookmakers: [...ALLOWED].join(","),
  markets: "h2h",
  commenceTimeFrom: window.from,
  commenceTimeTo: window.to
});

// Check the price first. Quotes are free.
const quoteParams = new URLSearchParams(params);
quoteParams.set("quote", "true");

const quote = await oddsRelay(
  `/v2/odds/raw?${quoteParams.toString()}`
);

const quotedCost = Number(quote.cost);
const remainingTokens = Number(quote.remaining);

if (
  !Number.isFinite(quotedCost) ||
  !Number.isFinite(remainingTokens)
) {
  throw new Error("Could not verify the OddsRelay token cost.");
}

if (quotedCost > remainingTokens) {
  return res.status(402).json({
    error: "Not enough OddsRelay tokens for this scan.",
    estimated_cost: quotedCost,
    remaining_tokens: remainingTokens,
    message: "Your scan has not been charged. Try again when your allowance resets."
  });
}

    let cursor = null;
    let pages = 0;
    const allEvents = [];
    const seen = new Set();

    do {
      if (pages >= MAX_PAGES) break;

      const pageParams = new URLSearchParams(params);

      if (cursor) pageParams.set("cursor", cursor);

      const data = await oddsRelay(
        `/v2/odds/raw?${pageParams.toString()}`
      );

      pages++;

      for (const event of getEvents(data)) {
        const id = event.event_id || event.id ||
          `${event.home_team}-${event.away_team}-${event.commence_time}`;

        if (!seen.has(id)) {
          seen.add(id);
          allEvents.push(event);
        }
      }

      cursor = data?.meta?.next_cursor || null;

    } while (cursor);

    const matchingEvents = match
      ? allEvents.filter(event => {
          const name = (
            event.name ||
            `${event.home_team || ""} ${event.away_team || ""} ${event.event_name || ""}`
          ).toLowerCase();

          return name.includes(match.toLowerCase());
        })
      : allEvents;

    const opportunities = buildOpportunities(
      matchingEvents,
      stake
    );

    const returnedBooks = new Set();

    for (const event of matchingEvents) {
      for (const book of arr(event.bookmakers)) {
        const canonical = normBook(
          book.key || book.name || book.bookmaker
        );

        if (canonical) returnedBooks.add(canonical);
      }
    }

    res.json({
      sport,
      region: "ng",
      selected_date: date,
      searched_match: match || null,
      checked_events: matchingEvents.length,
      events_before_match_search: allEvents.length,
      pages_checked: pages,
      more_pages_available: Boolean(cursor),
      verified_bookmakers: [...returnedBooks],
      opportunities,debug_sample_event: matchingEvents[0] || null,
      fetched_at: new Date().toISOString(),
      note: matchingEvents.length
        ? "Only bookmaker odds actually returned by OddsRelay were considered."
        : "No matching events were returned for this sport, date and match search."
    });

  } catch (error) {
    res.status(502).json({
      error: error.message
    });
  }
});

// SUREEDGE PREDICTIONS MARKET DISCOVERY
app.get("/api/predictions/markets", async (_req, res) => {
  try {
    const data = await oddsRelay("/v2/sports?region=ng");

    res.json({
      region: "ng",
      sports: ["soccer", "basketball"],
      available_markets: data,
      fetched_at: new Date().toISOString()
    });
  } catch (error) {
    res.status(502).json({
      error: error.message
    });
  }
});


// SUREEDGE FOOTBALL & BASKETBALL FIXTURES
app.get("/api/predictions/events", async (req, res) => {
  try {
    const date = String(req.query.date || "");
    const window = date ? getDateWindow(date) : null;

    const loadSport = async (sport) => {
      let cursor = null;
      let pages = 0;
      let reachedEnd = false;

      const events = [];
      const seen = new Set();

      do {
        const params = new URLSearchParams({
          region: "ng",
          sport
        });

        if (cursor) params.set("cursor", cursor);

        const result = await oddsRelay(
          `/v2/events?${params.toString()}`
        );

        pages++;

        const pageEvents = arr(result.data);

        for (const event of pageEvents) {
          if (!seen.has(event.id)) {
            seen.add(event.id);

            const kickoff = Date.parse(event.commence_time);

            if (
              !window ||
              (
                Number.isFinite(kickoff) &&
                kickoff >= Date.parse(window.from) &&
                kickoff < Date.parse(window.to)
              )
            ) {
              events.push(event);
            }
          }
        }

        const times = pageEvents
          .map(event => Date.parse(event.commence_time))
          .filter(Number.isFinite);

        if (
          window &&
          times.length &&
          Math.max(...times) >= Date.parse(window.to)
        ) {
          reachedEnd = true;
        }

        cursor = result.meta?.next_cursor || null;

        

      } while (
        cursor &&
        pages < MAX_PAGES &&
        !reachedEnd
      );

      return {
        meta: { count: events.length },
        data: events,
        pages_checked: pages,
        more_pages_available: Boolean(cursor) && !reachedEnd
      };
    };

    const [football, basketball] = await Promise.all([
      loadSport("soccer"),
      loadSport("basketball")
    ]);

    res.json({
      region: "ng",
      selected_date: date || null,
      sports: {
        soccer: football,
        basketball: basketball
      },
      fetched_at: new Date().toISOString()
    });

  } catch (error) {
    res.status(502).json({
      error: error.message
    });
  }
});

// SUREEDGE BASKETBALL FIXTURES TEST
app.get("/api/predictions/basketball", async (_req, res) => {
  try {
    const result = await oddsRelay(
      "/v2/events?region=ng&sport=basketball"
    );

    res.json({
      sport: "basketball",
      total_events: result.meta?.count || result.data?.length || 0,
      events: (result.data || []).slice(0, 20)
    });
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

// SUREEDGE INDIVIDUAL MATCH ODDS
app.get("/api/predictions/event/:id/odds", async (req, res) => {
  try {
    const eventId = req.params.id;

    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(eventId)) {
      return res.status(400).json({
        error: "Invalid match ID."
      });
    }

    const result = await oddsRelay(
      `/v2/odds/event/${encodeURIComponent(eventId)}?region=ng`
    );

    res.json({
      event_id: eventId,
      odds: result,
      fetched_at: new Date().toISOString()
    });
  } catch (error) {
    res.status(502).json({
      error: error.message
    });
  }
});

app.listen(PORT, () => {
  console.log(
    `Multi-sport arbitrage dashboard running on port ${PORT}`
  );
});

