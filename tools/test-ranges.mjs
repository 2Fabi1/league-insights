// Checks that every player's real final weekly place falls inside the "possible placements"
// range computed after each seed, for weeks 27+ (uses bundled per-seed points; no network).
// Usage: node tools/test-ranges.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
globalThis.window = globalThis;
require("../site/data/snapshot.js");
const RL = require("../site/js/engine.js");
const W = globalThis.RL_SNAPSHOT.weeks;
const model = RL.buildModel(W);
let checks = 0, outside = 0, widthSum = 0, locked = 0;
for (const w of model.weeks.filter((w) => w > RL.PCT_START_WEEK)) for (const l of RL.LEAGUES) {
  const L = model.byWeek[w][l], raw = W[w][l];
  if (!L || !raw.p) continue;
  for (let k = 0; k < L.matches.length; k++) {
    const pts = new Array(L.rows.length).fill(0);
    raw.p.slice(0, k).forEach((list) => list.forEach(([i, v]) => { pts[i] += v; }));
    const players = L.rows.map((r, i) => ({ pid: r.pid, name: r.name, points: pts[i], timeSum: (r.time || RL.TIME_LIMIT[l]) * k, active: k > 0 && r.rank != null, history: r.histBefore || [], mu: RL.estimateSkill(model.players.get(r.pid), w).mu || RL.TIME_LIMIT[l], absent: r.rank == null, actual: r }));
    const sim = RL.simulateLeague({ league: l, players, playerCount: players.length, totalMatches: L.matches.length, doneMatches: k, limit: RL.TIME_LIMIT[l], iterations: 300 });
    for (const p of sim.players) {
      if (p.actual.rank == null || !p.range) continue;
      checks++; widthSum += p.range.worst - p.range.best;
      if (p.range.best === p.range.worst) locked++;
      if (p.actual.rank < p.range.best || p.actual.rank > p.range.worst) {
        outside++;
        if (outside < 10) console.log("OUTSIDE", w, l, "after", k, p.name, "actual", p.actual.rank, p.range);
      }
    }
  }
}
console.log(`${checks} ranges checked, ${outside} real finishes fell outside, avg width ${(widthSum / checks).toFixed(1)} places, ${locked} locked`);
