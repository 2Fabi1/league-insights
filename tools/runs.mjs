// Downloads per-run detail for every league seed and writes site/data/runs.js.
// Sources: league API (which ranked match each seed was), Seed Manager (seed type),
// MCSR Ranked API (each player's timeline: splits, deaths, forfeits).
// Ranked API allows 500 requests / 10 min, so this paces itself and caches
// finished matches in tools/cache/ranked.json; reruns only fetch new seeds.
// Usage: node tools/runs.mjs   (add --cached-only to rebuild the bundle without downloading)
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const LEAGUE = "https://cautious-ox-332.convex.site";
const SEEDS = "https://pastel-shrimp-251.convex.site";
const RANKED = "https://api.mcsrranked.com";
const cacheFile = join(root, "tools", "cache", "ranked.json");
mkdirSync(dirname(cacheFile), { recursive: true });
const cache = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, "utf8")) : {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url, tries = 5) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": "league-insights-stats" } });
      if (res.status === 429) { await sleep(60000); continue; }
      if (res.ok) return await res.json();
      if (res.status === 404) return null;
    } catch {}
    await sleep(1000 * (i + 1));
  }
  return null;
}

// Event types in MCSR Ranked timelines that mark each stage of a run.
const SPLITS = {
  nether: "story.enter_the_nether",
  bastion: "nether.find_bastion",
  fortress: "nether.find_fortress",
  blind: "projectelo.timeline.blind_travel",
  stronghold: "story.follow_ender_eye",
  end: "story.enter_the_end",
};

function compact(detail) {
  const d = detail.data;
  const per = new Map();
  const get = (u) => { if (!per.has(u)) per.set(u, { ev: {}, deaths: [], blinds: 0, forfeit: null }); return per.get(u); };
  for (const e of d.timelines || []) {
    const p = get(e.uuid);
    if (e.type === "projectelo.timeline.death") p.deaths.push(e.time);
    else if (e.type === "projectelo.timeline.forfeit") p.forfeit = e.time;
    if (e.type === SPLITS.blind) p.blinds++;
    for (const [k, t] of Object.entries(SPLITS)) if (e.type === t && (p.ev[k] == null || e.time < p.ev[k])) p.ev[k] = e.time;
  }
  const done = new Map((d.completions || []).map((c) => [c.uuid, c.time]));
  const s = (ms) => (ms == null ? -1 : Math.round(ms / 1000));
  const runs = (d.players || []).map((pl) => {
    const p = per.get(pl.uuid) || { ev: {}, deaths: [], blinds: 0, forfeit: null };
    // [uuid, finish, nether, bastion, fortress, blind, stronghold, end, deathTimes, blindCount, forfeit]
    return [pl.uuid, s(done.get(pl.uuid)), ...Object.keys(SPLITS).map((k) => s(p.ev[k])), p.deaths.map(s), p.blinds, s(p.forfeit), pl.nickname];
  });
  return { date: d.date, runs };
}

// 1) which ranked match each league seed was, and its seed type
const out = [];
let pendingRanked = [];
for (let w = 1; w < 200; w++) {
  const leagues = await Promise.all([1, 2, 3, 4, 5, 6, 7].map(async (l) => [l, await get(`${LEAGUE}/api/weeks/matches?weekNumber=${w}&leagueTier=${l}`) || []]));
  const present = leagues.filter(([, m]) => m.length);
  if (!present.length) break;
  for (const [l, matches] of present) {
    const seeds = (await get(`${SEEDS}/api/seeds/history?weekNumber=${w}&leagueNumber=${l}`)) || [];
    const typeByOrder = new Map(seeds.map((s) => [s.order, s.type]));
    for (const m of matches) {
      const rec = { w, l, n: m.matchNumber, type: typeByOrder.get(m.matchNumber) || null, id: m.rankedMatchId };
      out.push(rec);
      if (m.rankedMatchId && !cache[m.rankedMatchId]) pendingRanked.push(m.rankedMatchId);
    }
  }
  process.stdout.write(`week ${w} listed\n`);
}

// 2) ranked match details, paced to ~45 requests per minute
if (process.argv.includes("--cached-only")) pendingRanked = []; // build from what's cached, no downloads
console.log(`${pendingRanked.length} ranked matches to download (${Object.keys(cache).length} cached)`);
let done = 0;
for (const id of pendingRanked) {
  const detail = await get(`${RANKED}/matches/${id}`);
  if (detail && detail.status === "success") cache[id] = compact(detail);
  done++;
  if (done % 25 === 0) { writeFileSync(cacheFile, JSON.stringify(cache)); console.log(`${done}/${pendingRanked.length}`); }
  await sleep(1300);
}
writeFileSync(cacheFile, JSON.stringify(cache));

// 3) write the compact bundle: a uuid table + one record per seed
const uuids = [], names = [], idx = new Map();
const U = (u, name) => { if (!idx.has(u)) { idx.set(u, uuids.length); uuids.push(u); names.push(name); } return idx.get(u); };
const TYPES = ["BURIED_TREASURE", "VILLAGE", "DESERT_TEMPLE", "JUNGLE_PYRAMID", "RUINED_PORTAL", "SHIPWRECK"];
const seeds = out.filter((r) => r.id && cache[r.id]).map((r) => {
  const c = cache[r.id];
  return [r.w, r.l, r.n, r.type ? TYPES.indexOf(r.type) : -1, c.date, c.runs.map(([u, ...rest]) => { const name = rest.pop(); return [U(u, name), ...rest]; })];
});
const file = join(root, "site", "data", "runs.js");
writeFileSync(file, "window.RL_RUNS=" + JSON.stringify({ generatedAt: new Date().toISOString(), types: TYPES, uuids, seeds }) + ";\n");
console.log(`wrote ${file}: ${seeds.length} seeds, ${uuids.length} players`);
