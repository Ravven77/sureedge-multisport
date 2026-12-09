# SureEdge — Nigeria multi-sport arbitrage dashboard

## What it does
- Scans Nigeria odds from the OddsRelay raw odds feed.
- Supports football, basketball, tennis, baseball, ice hockey, American football, cricket and rugby union selectors.
- Checks the selected bookmakers (Stake, 1xBet, SportyBet and Bet9ja) against actual returned prices.
- Calculates arbitrage only when all outcomes in a market have prices.
- Splits the **total stake** proportionally and shows each leg, equalized return and theoretical profit.
- Does not place bets or invent missing odds.

## Important coverage limitation
The selected bookmakers are not verified as a complete four-bookmaker set across all sports in Nigeria. OddsRelay's published Nigeria coverage matrix currently lists 10 bookmakers and does not list Stake, 1xBet or Bet9ja in that matrix; SportyBet's listed sports also vary by published coverage pages. The app therefore shows only the selected bookmaker keys that actually appear in the live feed. It may show no arbitrage or no bookmaker coverage for some sports. Check your account's `/v2/coverage?region=ng` and `/v2/bookmakers?region=ng` responses before relying on it.

The current raw-feed parser supports common OddsRelay raw event/bookmaker/market/outcome structures. If the provider changes its response schema, update `buildOpportunities()` in `server.js` to match the exact response shape returned by your account.

## Setup
1. Install Node.js 18 or newer.
2. Extract this folder.
3. Copy `.env.example` to `.env`.
4. Create an OddsRelay account and obtain an API key. Add it to `.env` as `ODDSRELAY_KEY=...`.
5. In this folder run:
   ```bash
   npm install
   npm start
   ```
6. Open `http://localhost:3000`.

## Security
- Never put your API key in `public/index.html`.
- Do not commit `.env` or share your API key.
- For public deployment, use HTTPS and add login/rate limiting before exposing the dashboard.

## Calculation
For each complete market, let `S = sum(1 / odds_i)`.
- Arbitrage exists only if `S < 1`.
- Stake on outcome i = total stake × `(1 / odds_i) / S`.
- Equalized return = total stake / S.
- Theoretical profit = equalized return − total stake.

This calculation assumes all bets are accepted at the displayed prices and settled under compatible rules. Odds movement, stake limits, voids, dead heats, differing market rules and settlement delays can invalidate the hedge.
