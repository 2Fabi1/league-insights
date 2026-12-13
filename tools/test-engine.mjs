// Checks the engine against real league history.
// Usage: node tools/test-engine.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
globalThis.window = globalThis;
require("../site/data/snapshot.js");
const RL = require("../site/js/engine.js");

if (process.env.RL_PARAMS) Object.assign(RL.params, JSON.parse(process.env.RL_PARAMS));
const model = RL.buildModel(globalThis.RL_SNAPSHOT.weeks);
let ok = 0, bad = 0;
for (const w of model.weeks) {
  if (w < RL.PCT_START_WEEK) continue;
  for (const l of RL.LEAGUES) {
    const L = model.byWeek[w][l];
    if (!L) continue;
    const parts = L.rows.filter((r) => r.rank != null).sort((a, b) => a.rank - b.rank)
      .map((r) => ({ points: r.points, history: r.histBefore, r }));
    const mv = RL.projectMovement(l, parts);
    mv.forEach((m, i) => {
      const r = parts[i].r;
      const good = m.movement === r.movement && Math.abs(m.avg - r.avg) < 1e-6 && Math.abs(m.cur - r.cur) < 1e-6;
      good ? ok++ : bad++;
      if (!good && bad < 10) console.log("mismatch", w, l, r.name, m, r.movement, r.avg);
    });
  }
}
console.log(`movement reproduction: ${ok} ok, ${bad} wrong`);

// Backtest pre-week predictions on the real rosters (0 matches played).
let brierP = 0, brierD = 0, n = 0, baseP = 0, baseD = 0;
const bins = Array.from({ length: 5 }, () => ({ p: 0, hit: 0, n: 0 }));
for (const w of model.weeks) {
  if (w < RL.PCT_START_WEEK + 1) continue;
  for (const l of RL.LEAGUES) {
    const L = model.byWeek[w][l];
    if (!L) continue;
    const rows = L.rows;
    const players = rows.map((r) => {
      const sk = RL.estimateSkill(model.players.get(r.pid), w);
      return { pid: r.pid, name: r.name, points: 0, timeSum: 0, active: false, history: r.histBefore, mu: sk.mu, absent: false };
    });
    const known = players.filter((p) => p.mu != null).map((p) => p.mu).sort((a, b) => a - b);
    const fallback = known.length ? known[Math.floor(known.length * 0.6)] : RL.TIME_LIMIT[l];
    players.forEach((p) => { if (p.mu == null) p.mu = fallback; });
    const res = RL.simulateLeague({ league: l, players, playerCount: rows.length, totalMatches: RL.SEEDS[l], doneMatches: 0, limit: RL.TIME_LIMIT[l], iterations: 600 });
    const rate = (k) => rows.filter((r) => r.rank != null && r.movement === k).length / rows.length;
    res.players.forEach((p, i) => {
      const r = rows[i];
      if (r.rank == null) return;
      const yP = r.movement === "promoted" ? 1 : 0, yD = r.movement === "demoted" ? 1 : 0;
      brierP += (p.pPromote - yP) ** 2; brierD += (p.pDemote - yD) ** 2;
      baseP += (rate("promoted") - yP) ** 2; baseD += (rate("demoted") - yD) ** 2;
      n++;
      const b = bins[Math.min(4, Math.floor(p.pPromote * 5))]; b.p += p.pPromote; b.hit += yP; b.n++;
    });
  }
}
console.log(`backtest over ${n} player-weeks`);
console.log(`promotion Brier ${(brierP / n).toFixed(4)} vs base-rate ${(baseP / n).toFixed(4)}`);
console.log(`demotion  Brier ${(brierD / n).toFixed(4)} vs base-rate ${(baseD / n).toFixed(4)}`);
bins.forEach((b, i) => b.n && console.log(`  P(promote) ${i * 20}-${i * 20 + 20}%: predicted ${(100 * b.p / b.n).toFixed(1)}%, actual ${(100 * b.hit / b.n).toFixed(1)}% (n=${b.n})`));
