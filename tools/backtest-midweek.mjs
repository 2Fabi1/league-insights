// Mid-week backtest: replays every finished week (27+) after each seed and checks
// that "can't promote / can't be demoted / locked" calls never contradict the result.
// Usage: node tools/backtest-midweek.mjs   (downloads per-seed points from the API)
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
globalThis.window = globalThis;
require("../site/data/snapshot.js");
const RL = require("../site/js/engine.js");
const API = "https://cautious-ox-332.convex.site";
const model = RL.buildModel(globalThis.RL_SNAPSHOT.weeks);

async function get(path) {
  for (let i = 0; i < 4; i++) { try { const r = await fetch(API + path); if (r.ok) return r.json(); } catch {} await new Promise((r) => setTimeout(r, 500)); }
  throw new Error(path);
}

let wrong = 0, checks = 0, brier = 0, bn = 0;
const byK = {};
for (const w of model.weeks.filter((w) => w > RL.PCT_START_WEEK)) {
  for (const l of RL.LEAGUES) {
    const L = model.byWeek[w][l];
    if (!L) continue;
    const per = await Promise.all(L.matches.map((m) => get(`/api/matches/points?matchId=${m.id}`)));
    for (let k = 1; k < L.matches.length; k++) {
      const pts = new Map();
      per.slice(0, k).forEach((list) => list.forEach((e) => pts.set(e.playerId, (pts.get(e.playerId) || 0) + e.pointsWon)));
      const players = L.rows.map((r) => ({ pid: r.pid, name: r.name, points: pts.get(r.pid) || 0, timeSum: (r.time || RL.TIME_LIMIT[l]) * k, active: r.rank != null, history: r.histBefore || [], mu: RL.estimateSkill(model.players.get(r.pid), w).mu, absent: r.rank == null, actual: r }));
      const known = players.filter((p) => p.mu != null).map((p) => p.mu).sort((a, b) => a - b);
      players.forEach((p) => { if (p.mu == null) p.mu = known[Math.floor(known.length * 0.6)] || RL.TIME_LIMIT[l]; });
      const sim = RL.simulateLeague({ league: l, players, playerCount: players.length, totalMatches: L.matches.length, doneMatches: k, limit: RL.TIME_LIMIT[l], iterations: 800 });
      for (const p of sim.players) {
        if (p.actual.rank == null) continue;
        const m = p.actual.movement;
        const bad = (m === "promoted" && !p.canPromote) || (m === "demoted" && !p.canDemote) || (p.lockedPromote && m !== "promoted") || (p.lockedDemote && m !== "demoted");
        checks++;
        if (bad) { wrong++; if (wrong < 15) console.log("WRONG", w, l, "after", k, p.name, m, { can: p.canPromote, canD: p.canDemote, lp: p.lockedPromote, ld: p.lockedDemote, pP: p.pPromote, pD: p.pDemote }); }
        const kk = Math.round((k / L.matches.length) * 4) / 4;
        byK[kk] = byK[kk] || { b: 0, n: 0 };
        const e = (p.pPromote - (m === "promoted")) ** 2 + (p.pDemote - (m === "demoted")) ** 2;
        byK[kk].b += e; byK[kk].n++;
        brier += e; bn++;
      }
    }
    process.stdout.write(".");
  }
}
console.log(`\n${checks} mid-week calls checked, ${wrong} contradicted by the final result`);
for (const k of Object.keys(byK).sort()) console.log(`  ${Math.round(k * 100)}% of week played: combined Brier ${(byK[k].b / byK[k].n).toFixed(4)}`);
