// Downloads every finished week from the public Ranked Leagues API and writes
// site/data/snapshot.js so the site loads instantly. The site still fetches
// any newer or live week from the API at runtime.
// Usage: node tools/snapshot.mjs
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const API = "https://cautious-ox-332.convex.site";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

async function get(path) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(API + path);
      if (res.ok) return await res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
  }
  throw new Error("failed " + path);
}

const packStanding = (s) => [s.playerId, s.name, s.uuid, s.rank, s.totalPoints, s.averageTimeMs, s.currentPercentage, s.averagePercentage, s.movement];
const packMatch = (m) => [m.matchNumber, m.winnerName, m.winnerUuid, m._id];

async function pool(tasks, n) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < tasks.length) { const k = i++; out[k] = await tasks[k](); }
  }));
  return out;
}

const current = await get("/api/weeks/current");
const liveWeek = current?.weekNumber ?? null;
const weeks = {};
let week = 1;
while (true) {
  if (week === liveWeek) break; // never snapshot a live week
  const leagues = await pool([1, 2, 3, 4, 5, 6, 7].map((l) => async () => {
    const [st, ma] = await Promise.all([
      get(`/api/weeks/standings?weekNumber=${week}&leagueTier=${l}`),
      get(`/api/weeks/matches?weekNumber=${week}&leagueTier=${l}`),
    ]);
    return [l, st, ma];
  }), 7);
  const present = leagues.filter(([, st]) => st.length);
  if (!present.length) break;
  weeks[week] = {};
  for (const [l, st, ma] of present) {
    weeks[week][l] = { s: st.map(packStanding), m: ma.map(packMatch) };
    // Per-seed points (weeks with rolling percentages) so Replay works without network access.
    if (week >= 26 && l <= 6) {
      const idx = new Map(st.map((r, i) => [r.playerId, i]));
      const per = await pool(ma.map((m) => () => get(`/api/matches/points?matchId=${m._id}`)), 8);
      weeks[week][l].p = per.map((list) => list.filter((e) => idx.has(e.playerId)).map((e) => [idx.get(e.playerId), e.pointsWon]));
    }
  }
  process.stdout.write(`week ${week}: leagues ${present.map((p) => p[0]).join(",")}\n`);
  week++;
}

const out = join(root, "site", "data", "snapshot.js");
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, "window.RL_SNAPSHOT=" + JSON.stringify({ generatedAt: new Date().toISOString(), weeks }) + ";\n");
console.log("wrote", out);
