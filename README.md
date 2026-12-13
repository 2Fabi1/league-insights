# League Insights (unofficial)

Power rankings, fun stats and live promotion/demotion predictions for MCSR Ranked Leagues.
It's a static site with no build step: `site/` can be hosted anywhere (GitHub Pages, Netlify, Cloudflare Pages).

## Run locally
```
npx http-server site -p 5180
```
Then open http://localhost:5180. Opening `site/index.html` directly also works. The bundled snapshot loads even without a server, and the live data comes from the public API.

## Pages
- **Predictions**: during a live week, each league's standings with promote/demote chances, "can still promote / can still be demoted / locked" status, and the weekly % each player needs. Between weeks, it shows a forecast for next week instead. Live data refreshes every 2 minutes.
- **Replay a past week**: rewind any finished week (26+) to after seed *k* and compare the prediction with what actually happened.
- **Power rankings**: one cross-league list, with risers and fallers and last-5 form.
- **Fun stats**: records, streaks, heartbreaks and two charts.
- **Players**: search, plus a profile page with league history and next-week odds.

## Data
- `site/data/snapshot.js` holds the finished weeks bundled with the site. The site also fetches newer or live weeks from `https://cautious-ox-332.convex.site` (the public Ranked Leagues API) and caches finished weeks in localStorage.
- Refresh the snapshot: `node tools/snapshot.mjs`

## Checks
- `node tools/test-engine.mjs` reproduces every official promotion and demotion since week 26 (1719/1719) and backtests the pre-week forecast.
- `node tools/backtest-midweek.mjs` replays weeks 27+ seed by seed. It checks that "can't promote", "can't be demoted" and "locked" calls are never contradicted (0 of 8,921).
