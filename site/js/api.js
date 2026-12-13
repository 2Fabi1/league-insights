/* Data loading: bundled snapshot + public Ranked Leagues API (CORS-enabled, read-only). */
(function () {
  "use strict";
  const API = "https://cautious-ox-332.convex.site";
  const CACHE_KEY = "rl-insights:weeks:v1";
  const POINTS_KEY = "rl-insights:points:v1";

  async function getJSON(path, tries = 3) {
    let lastErr;
    for (let i = 0; i < tries; i++) {
      try {
        const res = await fetch(API + path, { cache: "no-store" });
        if (res.ok) return await res.json();
        lastErr = new Error(res.status + " " + path);
      } catch (e) { lastErr = e; }
      await new Promise((r) => setTimeout(r, 400 * (i + 1)));
    }
    throw lastErr;
  }

  const pack = {
    s: (s) => [s.playerId, s.name, s.uuid, s.rank, s.totalPoints, s.averageTimeMs, s.currentPercentage, s.averagePercentage, s.movement],
    m: (m) => [m.matchNumber, m.winnerName, m.winnerUuid, m._id],
  };

  function readCache(key) { try { return JSON.parse(localStorage.getItem(key) || "{}"); } catch { return {}; } }
  function writeCache(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} }

  async function fetchWeek(week, leagues) {
    const out = {};
    let projected = false;
    await Promise.all(leagues.map(async (l) => {
      const [st, ma] = await Promise.all([
        getJSON(`/api/weeks/standings?weekNumber=${week}&leagueTier=${l}`),
        getJSON(`/api/weeks/matches?weekNumber=${week}&leagueTier=${l}`),
      ]);
      if (!st.length) return;
      if (st.some((r) => r.projected)) projected = true;
      out[l] = { s: st.map(pack.s), m: ma.map(pack.m), raw: st, rawMatches: ma };
    }));
    return { leagues: out, projected };
  }

  /** Loads everything. onStatus(text) reports progress. */
  async function loadAll(onStatus) {
    const snap = window.RL_SNAPSHOT || { weeks: {} };
    const weeks = Object.assign({}, snap.weeks, readCache(CACHE_KEY));
    let current = null, offline = false;
    try {
      onStatus && onStatus("Checking for a live week…");
      current = await getJSON("/api/weeks/current", 1);
    } catch { offline = true; }

    // Pick up finished weeks newer than the snapshot.
    if (!offline) {
      const cache = readCache(CACHE_KEY);
      let w = Math.max(0, ...Object.keys(weeks).map(Number)) + 1;
      for (let guard = 0; guard < 20; guard++, w++) {
        if (current && w >= current.weekNumber) break;
        onStatus && onStatus(`Loading week ${w}…`);
        let res;
        try { res = await fetchWeek(w, [1, 2, 3, 4, 5, 6, 7]); } catch { break; }
        const ls = Object.keys(res.leagues);
        if (!ls.length || res.projected) break;
        weeks[w] = {};
        for (const l of ls) weeks[w][l] = { s: res.leagues[l].s, m: res.leagues[l].m };
        cache[w] = weeks[w];
      }
      writeCache(CACHE_KEY, cache);
    }

    let live = null;
    if (current && current.competitions && current.competitions.length) {
      onStatus && onStatus(`Loading live week ${current.weekNumber}…`);
      const tiers = current.competitions.map((c) => c.leagueTier).filter((l) => l <= 6);
      const res = await fetchWeek(current.weekNumber, tiers);
      live = { week: current.weekNumber, leagues: {} };
      for (const c of current.competitions) {
        const L = res.leagues[c.leagueTier];
        if (!L) continue;
        live.leagues[c.leagueTier] = { standings: L.raw, matches: L.rawMatches, limit: c.maxTimeLimitMs || null, status: c.status };
      }
      if (!Object.keys(live.leagues).length) live = null;
    }
    return { weeks, live, offline, snapshotDate: snap.generatedAt };
  }

  /** Points per player for each match id (cached; finished matches never change). */
  async function matchPoints(ids, week, league) {
    // Bundled per-seed results first: they work even where outside requests are blocked.
    const snapL = window.RL_SNAPSHOT && window.RL_SNAPSHOT.weeks[week] && window.RL_SNAPSHOT.weeks[week][league];
    if (snapL && snapL.p && snapL.p.length === ids.length) {
      return snapL.p.map((list) => list.map(([i, pts]) => ({ playerId: snapL.s[i][0], pointsWon: pts })));
    }
    const cache = readCache(POINTS_KEY);
    const missing = ids.filter((id) => !cache[id]);
    await Promise.all(missing.map(async (id) => { cache[id] = await getJSON(`/api/matches/points?matchId=${encodeURIComponent(id)}`); }));
    if (missing.length) writeCache(POINTS_KEY, cache);
    return ids.map((id) => cache[id] || []);
  }

  window.RLApi = { loadAll, matchPoints, API };
})();
