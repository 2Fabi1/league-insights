/* Ranked Leagues Insights — pure logic (no DOM). Works in the browser and in Node.
 * Rules mirror the official MCRL code (apps/bot/src/lib/league-movement.ts,
 * match-points.ts, backend/convex/lib/weekStandings.ts). */
(function (root) {
  "use strict";
  const RL = {};

  RL.SEEDS = { 1: 8, 2: 8, 3: 8, 4: 6, 5: 5, 6: 5, 7: 2 };
  // Observed per-league time limits (a run that does not finish counts as the limit).
  RL.TIME_LIMIT = { 1: 780000, 2: 900000, 3: 1020000, 4: 1200000, 5: 1500000, 6: 1800000, 7: 3600000 };
  RL.PCT_START_WEEK = 26; // first week the rolling 3-week percentages were used
  RL.LEAGUES = [1, 2, 3, 4, 5, 6];

  /* ---------------- rules ---------------- */
  RL.matchPoints = function (playerCount, placement) {
    const topHalf = Math.floor(playerCount / 2);
    if (placement > topHalf) return 1;
    const bonus = [5, 3, 1][placement - 1] || 0;
    return topHalf - placement + 1 + bonus;
  };

  RL.compareStanding = function (a, b) {
    return b.points - a.points || a.timeAvg - b.timeAvg || String(a.name).localeCompare(String(b.name));
  };

  /** participants in weekly order: [{points, history:number[]}] -> [{placement,cur,avg,movement}] */
  RL.projectMovement = function (league, participants) {
    const scoring = participants.filter((p) => p.points > 0).length;
    const res = participants.map((p, i) => {
      const cur = p.points > 0 ? (100 * (scoring - i)) / scoring : 0;
      const e = p.history.slice(-2).concat(cur);
      return { placement: i + 1, cur, avg: e.reduce((a, b) => a + b, 0) / e.length, movement: "none" };
    });
    const quota = Math.round(participants.length * 0.15);
    const ranked = res.slice().sort((a, b) => b.avg - a.avg || a.placement - b.placement);
    if (league > 1 && quota > 0) {
      res[0].movement = "promoted";
      let n = 0;
      for (const p of ranked) {
        if (n >= quota - 1) break;
        if (p === res[0]) continue;
        p.movement = "promoted";
        n++;
      }
    }
    if (league < 6) {
      const cands = ranked.filter((p) => p.movement !== "promoted").reverse();
      cands.forEach((p, i) => { if (p.avg === 0 || i < quota) p.movement = "demoted"; });
    }
    return res;
  };

  /** Next history after a week (promotion clears, demotion resets to one 85%). */
  RL.nextHistory = function (history, cur, movement) {
    if (movement === "demoted") return [85];
    if (movement === "promoted") return [];
    return history.concat(cur).slice(-2);
  };

  /* ---------------- model from API rows ---------------- */
  // snapshot row: [playerId, name, uuid, rank, points, avgTimeMs, curPct, avgPct, movement]
  RL.buildModel = function (weeksRaw) {
    const weeks = Object.keys(weeksRaw).map(Number).sort((a, b) => a - b);
    const players = new Map();
    const byWeek = {};
    const hist = new Map(); // pid -> rolling history (pct era)
    for (const w of weeks) {
      byWeek[w] = {};
      for (const lk of Object.keys(weeksRaw[w])) {
        const l = Number(lk);
        const raw = weeksRaw[w][lk];
        const rows = raw.s.map((r) => ({
          week: w, league: l, pid: r[0], name: r[1], uuid: r[2], rank: r[3], points: r[4],
          time: r[5], cur: r[6], avg: r[7], movement: r[8] || "none",
        }));
        const ranked = rows.filter((r) => r.rank != null);
        const scoring = ranked.filter((r) => r.points > 0).length;
        for (const r of rows) {
          // weekly performance (own computation also for pre-percentage weeks)
          r.perf = r.cur != null ? r.cur : r.rank != null ? (r.points > 0 ? (100 * (scoring - r.rank + 1)) / scoring : 0) : null;
          r.field = ranked.length;
          if (w >= RL.PCT_START_WEEK && l <= 6) {
            r.histBefore = (hist.get(r.pid) || []).slice(-2);
            if (r.cur != null) hist.set(r.pid, RL.nextHistory(hist.get(r.pid) || [], r.cur, r.movement));
          }
          let p = players.get(r.pid);
          if (!p) { p = { pid: r.pid, name: r.name, uuid: r.uuid, rows: [] }; players.set(r.pid, p); }
          p.name = r.name; p.uuid = r.uuid || p.uuid;
          p.rows.push(r);
        }
        byWeek[w][l] = { rows, matches: (raw.m || []).map((m) => ({ n: m[0], winner: m[1], winnerUuid: m[2], id: m[3] })) };
      }
    }
    for (const [pid, h] of hist) players.get(pid).history = h;
    for (const p of players.values()) {
      if (!p.history) p.history = [];
      p.played = p.rows.filter((r) => r.rank != null);
      p.last = p.rows[p.rows.length - 1];
    }
    return { weeks, byWeek, players, lastWeek: weeks[weeks.length - 1] };
  };

  /* ---------------- skill model ---------------- */
  function erf(x) { // Abramowitz-Stegun
    const s = Math.sign(x); x = Math.abs(x);
    const t = 1 / (1 + 0.3275911 * x);
    const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return s * y;
  }
  const Phi = (z) => 0.5 * (1 + erf(z / Math.SQRT2));
  const phi = (z) => Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI);
  // Tuned by backtesting pre-week forecasts on weeks 27+ (tools/test-engine.mjs).
  RL.params = { base: 150000, rel: 0.2, weekShock: 0.25, shrink: 0.5 };
  RL.spread = (mu) => RL.params.base + RL.params.rel * mu;
  function cappedMean(mu, L) {
    const s = RL.spread(mu), z = (L - mu) / s;
    return mu * Phi(z) - s * phi(z) + L * (1 - Phi(z));
  }
  /** Uncapped mean finish time that would produce this capped weekly average. */
  RL.uncap = function (avg, L) {
    if (avg >= L * 0.995) return L * 1.5;
    let lo = 60000, hi = L * 1.5;
    for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (cappedMean(m, L) < avg) lo = m; else hi = m; }
    return (lo + hi) / 2;
  };

  /** Estimated mean finish time (ms, uncapped) from a player's recent weeks. */
  RL.estimateSkill = function (player, beforeWeek, extra) {
    const rows = (player ? player.played : []).filter((r) => r.time != null && r.week < beforeWeek).slice(-6).reverse();
    let wsum = 0, sum = 0;
    rows.forEach((r, i) => { const w = Math.pow(0.7, i); wsum += w; sum += w * RL.uncap(r.time, RL.TIME_LIMIT[r.league]); });
    if (extra && extra.matches > 0 && extra.avg != null) {
      const w = extra.matches / 4; wsum += w; sum += w * RL.uncap(extra.avg, extra.limit);
    }
    return wsum ? { mu: sum / wsum, known: true } : { mu: null, known: false };
  };

  /* ---------------- simulation ---------------- */
  RL.rng = function (seed) {
    let s = seed >>> 0 || 1;
    return function () { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  };
  function gauss(r) { let u = 0; while (u === 0) u = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r()); }

  /**
   * Evaluate a league's week.
   * input: { league, playerCount, totalMatches, doneMatches, limit, iterations,
   *          players: [{ pid, name, points, timeSum, active(bool: has played), history, mu, absent }] }
   * returns per-player probabilities and scenario-based "still possible" flags.
   */
  RL.simulateLeague = function (input) {
    const { league, players, playerCount, totalMatches, doneMatches, limit } = input;
    const iterations = input.iterations || 3000;
    const remaining = Math.max(0, totalMatches - doneMatches);
    const N = players.length;
    const r = RL.rng(input.seed || 12345);
    const stats = players.map(() => ({ promo: 0, demo: 0, win: 0, pts: 0, rank: 0, top3: 0, places: new Array(N + 2).fill(0) }));
    const promoCuts = [], demoCuts = [];

    function evaluate(points, timeSum, active) {
      const parts = [];
      for (let i = 0; i < N; i++) if (active[i]) parts.push({ i, points: points[i], timeAvg: timeSum[i], name: players[i].name, history: players[i].history });
      parts.sort(RL.compareStanding);
      const mv = RL.projectMovement(league, parts);
      const out = new Array(N).fill(null);
      parts.forEach((p, k) => { out[p.i] = mv[k]; });
      return { out, parts, mv };
    }

    const baseActive = players.map((p) => !!p.active);
    function runMatches(orderFn) {
      const pts = players.map((p) => p.points), ts = players.map((p) => p.timeSum), act = baseActive.slice();
      for (let m = 0; m < remaining; m++) {
        const order = orderFn(m); // array of {i, t} finishers sorted; others DNF/absent
        const fin = new Set();
        order.forEach((o, k) => { pts[o.i] += RL.matchPoints(playerCount, k + 1); ts[o.i] += o.t; fin.add(o.i); act[o.i] = true; });
        for (let i = 0; i < N; i++) if (!fin.has(i)) { ts[i] += limit; if (!players[i].absent) act[i] = true; }
      }
      return { pts, ts, act };
    }

    // regress individual skill toward the field: weekly results are noisy
    const mus = players.map((p) => p.mu).sort((a, b) => a - b);
    const fieldMu = mus[mus.length >> 1];
    const baseMu = players.map((p) => p.mu * (1 - RL.params.shrink) + fieldMu * RL.params.shrink);
    const weekMu = baseMu.slice();
    for (let it = 0; it < iterations; it++) {
      // remaining-week form: some weeks a player is simply on (or off)
      const shockScale = RL.params.weekShock * Math.sqrt(remaining / Math.max(1, totalMatches));
      for (let i = 0; i < N; i++) weekMu[i] = baseMu[i] * Math.exp(shockScale * gauss(r));
      const res = runMatches(() => {
        const o = [];
        for (let i = 0; i < N; i++) {
          if (players[i].absent) continue;
          const mu = weekMu[i];
          const t = mu + RL.spread(mu) * gauss(r);
          if (t < limit) o.push({ i, t: Math.max(t, 240000) });
        }
        return o.sort((a, b) => a.t - b.t);
      });
      const { out, parts, mv } = evaluate(res.pts, res.ts, res.act);
      let pc = Infinity, dc = -Infinity;
      mv.forEach((m, k) => {
        if (m.movement === "promoted" && k > 0) pc = Math.min(pc, m.avg);
        if (m.movement === "demoted" && m.avg > 0) dc = Math.max(dc, m.avg);
      });
      if (pc < Infinity) promoCuts.push(pc);
      if (dc > -Infinity) demoCuts.push(dc);
      for (let i = 0; i < N; i++) {
        const s = stats[i], o = out[i];
        s.pts += res.pts[i];
        if (!o) continue;
        if (o.movement === "promoted") s.promo++;
        if (o.movement === "demoted") s.demo++;
        if (o.placement === 1) s.win++;
        if (o.placement <= 3) s.top3++;
        s.rank += o.placement;
        s.places[o.placement]++;
      }
      void parts;
    }

    // Deterministic extreme scenarios: can the player still reach / avoid an outcome?
    const curOrder = players.map((p, i) => i).sort((a, b) => players[a].points - players[b].points);
    const histOrder = players.map((p, i) => i).sort((a, b) => hAvg(players[a].history) - hAvg(players[b].history));
    function hAvg(h) { return h.length ? h.reduce((x, y) => x + y, 0) / h.length : 50; }
    const live = (i) => !players[i].absent;
    const T = (k) => 300000 + k * 1000;
    const scen = players.map((p, x) => {
      if (remaining === 0) return null;
      const best = [
        () => [{ i: x, t: T(0) }],
        () => [x].concat(curOrder.filter((i) => i !== x && live(i))).map((i, k) => ({ i, t: T(k) })),
        () => [x].concat(histOrder.filter((i) => i !== x && live(i))).map((i, k) => ({ i, t: T(k) })),
        () => [x].concat(curOrder.filter((i) => i !== x && live(i)).reverse()).map((i, k) => ({ i, t: T(k) })),
      ];
      const worst = [
        () => curOrder.filter((i) => i !== x && live(i)).map((i, k) => ({ i, t: T(k) })),
        () => curOrder.filter((i) => i !== x && live(i)).reverse().map((i, k) => ({ i, t: T(k) })),
        () => histOrder.filter((i) => i !== x && live(i)).map((i, k) => ({ i, t: T(k) })),
        () => curOrder.filter((i) => i !== x && live(i)).concat([x]).map((i, k) => ({ i, t: T(k) })),
      ];
      const promoIn = (fn) => { const res = runMatches(fn); const o = evaluate(res.pts, res.ts, res.act).out[x]; return o ? o.movement : "none"; };
      const bestM = best.map(promoIn), worstM = worst.map(promoIn);
      return {
        bestPromo: bestM.includes("promoted"), bestSafe: bestM.some((m) => m !== "demoted"),
        worstPromo: worstM.every((m) => m === "promoted"), worstDemo: worstM.includes("demoted"),
      };
    });

    const now = evaluate(players.map((p) => p.points), players.map((p) => p.timeSum), baseActive).out;
    const exact = RL.placementRange({ players, playerCount, remaining, now });
    function rangeFor(i, s) {
      const e = exact[i];
      if (!e) return null;
      const seen = [];
      s.places.forEach((c, k) => { if (c) seen.push(k); });
      // simulated outcomes are real possibilities, so they can only widen the exact bounds
      const best = Math.min(e.best, seen.length ? seen[0] : e.best);
      const worst = Math.max(e.worst, seen.length ? seen[seen.length - 1] : e.worst);
      const q = (f) => { let acc = 0; const tot = s.places.reduce((a, b) => a + b, 0); for (let k = 1; k < s.places.length; k++) { acc += s.places[k]; if (acc >= f * tot) return k; } return worst; };
      const total = s.places.reduce((a, b) => a + b, 0);
      return { best, worst, likelyLo: total ? Math.max(best, q(0.25)) : best, likelyHi: total ? Math.min(worst, q(0.75)) : worst, field: e.field };
    }
    const med = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };
    const promoCut = med(promoCuts), demoCut = med(demoCuts);

    return {
      remaining, promoCut, demoCut, iterations,
      players: players.map((p, i) => {
        const s = stats[i];
        const pP = s.promo / iterations, pD = s.demo / iterations;
        const sc = scen[i];
        const canPromote = league > 1 && (remaining === 0 ? now[i] && now[i].movement === "promoted" : pP > 0 || sc.bestPromo);
        const lockedPromote = league > 1 && (remaining === 0 ? canPromote : pP === 1 && sc.worstPromo);
        const canDemote = league < 6 && (remaining === 0 ? now[i] && now[i].movement === "demoted" : pD > 0 || sc.worstDemo);
        const lockedDemote = league < 6 && (remaining === 0 ? canDemote : pD === 1 && !sc.bestSafe);
        const histSum = p.history.slice(-2).reduce((a, b) => a + b, 0), n = p.history.slice(-2).length + 1;
        const need = (cut) => cut == null ? null : cut * n - histSum;
        return {
          ...p, now: now[i], pPromote: pP, pDemote: pD, pWin: s.win / iterations, pTop3: s.top3 / iterations,
          expPoints: s.pts / iterations, expRank: s.rank / Math.max(1, iterations - 0),
          range: rangeFor(i, s),
          canPromote, lockedPromote, canDemote, lockedDemote,
          needPromo: league > 1 ? need(promoCut) : null, needSafe: league < 6 ? need(demoCut) : null,
        };
      }),
    };
  };

  /**
   * Best and worst final weekly placement still possible for each player.
   * Best: the player wins every remaining seed and everyone else fails to finish.
   * Worst: the player fails every remaining seed while the others share out the
   * placements to overtake as many as possible (largest gap first each seed).
   * Ties on points are counted for the player in the best case and against them in the worst.
   */
  RL.placementRange = function ({ players, playerCount, remaining, now }) {
    const N = players.length;
    const canPlay = (i) => !players[i].absent;
    const inField = (i) => players[i].active || (remaining > 0 && canPlay(i));
    const field = players.filter((_, i) => inField(i)).length;
    const top = RL.matchPoints(playerCount, 1);
    return players.map((p, x) => {
      if (!inField(x)) return null;
      if (remaining === 0) { const pl = now[x] ? now[x].placement : field; return { best: pl, worst: pl, field }; }
      const pMax = p.points + remaining * top;
      let best = 1;
      for (let i = 0; i < N; i++) if (i !== x && inField(i) && players[i].points > pMax) best++;
      const px = p.points;
      const others = [];
      for (let i = 0; i < N; i++) if (i !== x && inField(i)) others.push(i);
      const already = others.filter((i) => players[i].points >= px).length;
      const chasers = others.filter((i) => players[i].points < px && canPlay(i)).sort((a, b) => players[b].points - players[a].points);
      const runners = others.filter(canPlay);
      let most = already;
      for (let s = chasers.length; s >= 1; s--) {
        const S = chasers.slice(0, s);
        const inS = new Set(S);
        const pts = new Map(runners.map((i) => [i, players[i].points]));
        for (let m = 0; m < remaining; m++) {
          const order = S.slice().sort((a, b) => (px - pts.get(b)) - (px - pts.get(a)))
            .concat(runners.filter((i) => !inS.has(i)));
          order.forEach((i, k) => pts.set(i, pts.get(i) + RL.matchPoints(playerCount, k + 1)));
        }
        if (S.every((i) => pts.get(i) >= px)) {
          let c = 0;
          for (const i of others) if ((pts.has(i) ? pts.get(i) : players[i].points) >= px) c++;
          most = Math.max(most, c);
          break;
        }
      }
      return { best, worst: Math.min(field, most + 1), field };
    });
  };

  /** Status label for a simulated player. */
  RL.status = function (p, league, remaining) {
    if (p.lockedPromote) return { key: "up-lock", label: remaining ? "Promotion locked" : "Promoted", icon: "▲" };
    if (p.lockedDemote) return { key: "down-lock", label: remaining ? "Demotion locked" : "Demoted", icon: "▼" };
    // "real" = it happened in at least one simulation; "remote" = only in an extreme scenario.
    const upReal = p.canPromote && p.pPromote > 0, downReal = p.canDemote && p.pDemote > 0;
    const upRemote = p.canPromote && !upReal, downRemote = p.canDemote && !downReal;
    if (upReal && downReal) return { key: "both", label: "Promotion or demotion possible", icon: "◇" };
    if (upReal) return { key: "up", label: "Can still promote", icon: "△" };
    if (downReal) return { key: "down", label: "Can still be demoted", icon: "▽" };
    if (downRemote) return { key: "remote", label: "Safe unless disaster strikes", icon: "○" };
    if (upRemote) return { key: "remote", label: "Promotion needs a miracle", icon: "○" };
    return { key: "safe", label: league === 1 ? "Can't be promoted (top league)" : "Locked in league", icon: "■" };
  };

  /* ---------------- power rankings ---------------- */
  /** Estimate how many weekly-% points one league is worth, per boundary, from players seen in both. */
  RL.leagueGaps = function (model) {
    const gaps = {};
    for (let L = 1; L <= 6; L++) {
      const diffs = [];
      for (const p of model.players.values()) {
        const a = p.played.filter((r) => r.league === L && r.perf != null).map((r) => r.perf);
        const b = p.played.filter((r) => r.league === L + 1 && r.perf != null).map((r) => r.perf);
        if (a.length && b.length) diffs.push(b.reduce((x, y) => x + y, 0) / b.length - a.reduce((x, y) => x + y, 0) / a.length);
      }
      const g = diffs.length >= 8 ? diffs.reduce((x, y) => x + y, 0) / diffs.length : 45;
      gaps[L] = Math.max(25, Math.min(80, g));
    }
    return gaps;
  };

  RL.powerRankings = function (model, asOfWeek, gaps) {
    const base = {}; let acc = 0;
    base[7] = -gaps[6];
    for (let L = 6; L >= 1; L--) { base[L] = acc; acc += gaps[L - 1] || gaps[L]; }
    // base[6]=0, base[5]=gap5, ... (higher is better)
    const out = [];
    for (const p of model.players.values()) {
      const rows = p.played.filter((r) => r.week <= asOfWeek && r.perf != null);
      if (!rows.length) continue;
      const last = rows[rows.length - 1];
      if (asOfWeek - last.week > 4) continue; // inactive
      const recent = rows.slice(-5).reverse();
      let ws = 0, s = 0;
      recent.forEach((r, i) => { const w = Math.pow(0.65, i); ws += w; s += w * (base[r.league] + r.perf); });
      let score = s / ws;
      if (recent.length < 3) score = score * (0.7 + 0.1 * recent.length) + (base[last.league] + 50) * (0.3 - 0.1 * recent.length);
      // movement this week shifts expectations a little
      const lastRow = p.rows.filter((r) => r.week <= asOfWeek).pop();
      out.push({ pid: p.pid, name: p.name, uuid: p.uuid, score, league: last.league, nextLeague: nextLeague(last), lastWeek: last.week, form: recent.slice().reverse(), apps: rows.length, lastRow });
    }
    out.sort((a, b) => b.score - a.score);
    out.forEach((o, i) => { o.rank = i + 1; });
    return out;
  };
  function nextLeague(r) {
    if (r.movement === "promoted") return Math.max(1, r.league - 1);
    if (r.movement === "demoted") return Math.min(6, r.league + 1);
    return Math.min(6, r.league);
  }
  RL.nextLeague = nextLeague;

  /* ---------------- fun stats ---------------- */
  RL.funStats = function (model) {
    const P = [...model.players.values()];
    const top = (arr, key, n = 5) => arr.filter((x) => x[key] > 0).sort((a, b) => b[key] - a[key]).slice(0, n);
    const per = P.map((p) => {
      const pl = p.played;
      let streak = 0, best = 0, prev = null;
      for (const r of pl) { streak = prev != null && r.week === prev + 1 ? streak + 1 : 1; best = Math.max(best, streak); prev = r.week; }
      let pingpong = 0;
      for (let i = 1; i < pl.length; i++) if (pl[i - 1].movement !== "none" && pl[i].movement !== "none" && pl[i - 1].movement !== pl[i].movement) pingpong++;
      const leagues = pl.map((r) => r.league);
      const first = pl[0];
      return {
        name: p.name, uuid: p.uuid, pid: p.pid,
        weeks: pl.length, streak: best,
        wins: pl.filter((r) => r.rank === 1).length,
        l1wins: pl.filter((r) => r.rank === 1 && r.league === 1).length,
        seconds: pl.filter((r) => r.rank === 2).length,
        promos: pl.filter((r) => r.movement === "promoted").length,
        demos: pl.filter((r) => r.movement === "demoted").length,
        moves: pl.filter((r) => r.movement !== "none").length,
        l1weeks: pl.filter((r) => r.league === 1).length,
        climb: first ? first.league - Math.min(...leagues) : 0,
        climbFrom: first ? first.league : null, climbTo: leagues.length ? Math.min(...leagues) : null,
        pingpong,
        totalPoints: pl.reduce((a, r) => a + r.points, 0),
        neverDemoted: pl.length >= 6 && !pl.some((r) => r.movement === "demoted") ? pl.length : 0,
      };
    });
    // match (seed) wins by uuid
    const seedWins = new Map(), weekSweep = [];
    for (const w of model.weeks) for (const l of Object.keys(model.byWeek[w])) {
      const per = {};
      for (const m of model.byWeek[w][l].matches) if (m.winner && m.winner !== "Unknown") {
        const k = m.winnerUuid || m.winner;
        seedWins.set(k, (seedWins.get(k) || { name: m.winner, uuid: m.winnerUuid, n: 0 }));
        seedWins.get(k).n++; seedWins.get(k).name = m.winner;
        per[k] = per[k] || { name: m.winner, uuid: m.winnerUuid, n: 0, week: w, league: +l, of: model.byWeek[w][l].matches.length };
        per[k].n++;
      }
      weekSweep.push(...Object.values(per));
    }
    // weekly records
    const weekRecs = [], heartbreak = [], escape = [], fastest = [];
    for (const w of model.weeks) for (const l of Object.keys(model.byWeek[w])) {
      const rows = model.byWeek[w][l].rows.filter((r) => r.rank != null).sort((a, b) => a.rank - b.rank);
      if (rows.length >= 2) weekRecs.push({ week: w, league: +l, a: rows[0], b: rows[1], gap: rows[0].points - rows[1].points, rel: rows[0].points ? (rows[0].points - rows[1].points) / rows[0].points : 0 });
      if (rows[0] && rows[0].time != null) fastest.push({ week: w, league: +l, r: rows.slice().sort((a, b) => a.time - b.time)[0] });
      if (w >= RL.PCT_START_WEEK && +l <= 6) {
        const byAvg = rows.filter((r) => r.avg != null).sort((a, b) => b.avg - a.avg);
        const notPromo = byAvg.filter((r) => r.movement !== "promoted");
        const promo = byAvg.filter((r) => r.movement === "promoted");
        if (+l > 1 && notPromo.length && promo.length) heartbreak.push({ week: w, league: +l, r: notPromo[0], cut: Math.min(...promo.map((r) => r.avg)) });
        const dem = byAvg.filter((r) => r.movement === "demoted" && r.avg > 0);
        const safe = byAvg.filter((r) => r.movement === "none");
        if (+l < 6 && dem.length && safe.length) escape.push({ week: w, league: +l, r: safe[safe.length - 1], line: Math.max(...dem.map((r) => r.avg)) });
      }
    }
    const escapeCount = new Map();
    for (const e of escape) { const k = e.r.pid; escapeCount.set(k, (escapeCount.get(k) || { name: e.r.name, uuid: e.r.uuid, n: 0 })); escapeCount.get(k).n++; }
    return {
      players: per,
      mostWeeks: top(per, "weeks"), streak: top(per, "streak"), wins: top(per, "wins"), l1wins: top(per, "l1wins"),
      bridesmaid: top(per, "seconds"), elevator: top(per, "moves"), climber: top(per, "climb"), l1weeks: top(per, "l1weeks"),
      pingpong: top(per, "pingpong"), neverDemoted: top(per, "neverDemoted"), points: top(per, "totalPoints"),
      seedWins: [...seedWins.values()].sort((a, b) => b.n - a.n).slice(0, 5),
      sweeps: weekSweep.filter((x) => x.of >= 5).sort((a, b) => b.n / b.of - a.n / a.of || b.n - a.n).slice(0, 5),
      dominant: weekRecs.slice().sort((a, b) => b.gap - a.gap).slice(0, 5),
      photo: weekRecs.filter((r) => r.b.points > 0).sort((a, b) => a.gap - b.gap || (a.b.time - a.a.time) - (b.b.time - b.a.time)).slice(0, 5),
      heartbreak: heartbreak.sort((a, b) => b.r.avg - a.r.avg).slice(0, 5),
      escapeClose: escape.map((e) => ({ ...e, margin: e.r.avg - e.line })).sort((a, b) => a.margin - b.margin).slice(0, 5),
      escapeArtist: [...escapeCount.values()].sort((a, b) => b.n - a.n).slice(0, 5),
      fastest: fastest.filter((f) => f.league === 1).sort((a, b) => a.r.time - b.r.time).slice(0, 5),
    };
  };

  if (typeof module !== "undefined" && module.exports) module.exports = RL;
  root.RL = RL;
})(typeof globalThis !== "undefined" ? globalThis : this);

/* ---------------- per-run gameplay stats (MCSR Ranked match timelines) ---------------- */
(function (RL) {
  "use strict";
  // run row: [uuidIdx, finish, nether, bastion, fortress, blind, stronghold, end, deathTimes[], blindCount, forfeit]  (seconds, -1 = none)
  RL.TYPE_LABEL = { BURIED_TREASURE: "Buried treasure", VILLAGE: "Village", DESERT_TEMPLE: "Desert temple", JUNGLE_PYRAMID: "Jungle temple", RUINED_PORTAL: "Ruined portal", SHIPWRECK: "Shipwreck" };
  RL.SEGMENTS = [
    { key: "ow", label: "Overworld", from: null, to: "nether", desc: "spawn → entering the nether" },
    { key: "bastion", label: "Find bastion", from: "nether", to: "bastion", desc: "nether entry → reaching the bastion" },
    { key: "fortress", label: "Bastion → fortress", from: "bastion", to: "fortress", desc: "bastion → reaching the fortress" },
    { key: "blaze", label: "Fortress → blind", from: "fortress", to: "blind", desc: "fortress (blazes) → blind travel out of the nether" },
    { key: "sh", label: "Find stronghold", from: "blind", to: "stronghold", desc: "blind travel → entering the stronghold (eye throws, measuring, digging down)" },
    { key: "portal", label: "Find portal room", from: "stronghold", to: "end", desc: "entering the stronghold → jumping into the end" },
    { key: "endfight", label: "End fight", from: "end", to: "finish", desc: "entering the end → dragon killed" },
  ];
  const STAGES = ["nether", "bastion", "fortress", "blind", "stronghold", "end", "finish"];
  const med = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

  RL.buildRuns = function (data) {
    if (!data) return null;
    const byUuid = new Map();
    const seeds = data.seeds.map(([w, l, n, t, date, rows]) => {
      const type = t >= 0 ? data.types[t] : null;
      const runs = rows.map((r) => {
        const o = { uuid: data.uuids[r[0]], finish: r[1] >= 0 ? r[1] : null, deaths: r[8], blinds: r[9], forfeit: r[10] >= 0 ? r[10] : null };
        ["nether", "bastion", "fortress", "blind", "stronghold", "end"].forEach((k, i) => { o[k] = r[2 + i] >= 0 ? r[2 + i] : null; });
        return o;
      });
      const finishers = runs.filter((r) => r.finish != null).sort((a, b) => a.finish - b.finish);
      finishers.forEach((r, i) => { r.place = i + 1; });
      const seed = { w, l, n, type, date, runs, field: runs.length, finishers: finishers.length };
      // per-seed field medians for each segment, so players are compared on the same seed
      seed.segMed = {};
      for (const s of RL.SEGMENTS) seed.segMed[s.key] = med(runs.map((r) => segTime(r, s)).filter((v) => v != null));
      for (const r of runs) {
        r.seed = seed;
        // share of the field beaten on this seed (DNFs rank below all finishers, tied with each other)
        const below = r.place ? seed.field - r.place : 0;
        r.beat = seed.field > 1 ? (r.place ? below / (seed.field - 1) : 0) : null;
        if (!byUuid.has(r.uuid)) byUuid.set(r.uuid, []);
        byUuid.get(r.uuid).push(r);
      }
      return seed;
    });
    // league-wide "long stronghold search" threshold per league: 2x the league's median, at least 90 s
    const shMed = {};
    for (let l = 1; l <= 7; l++) shMed[l] = med(seeds.filter((s) => s.l === l).flatMap((s) => s.runs.map((r) => segTime(r, RL.SEGMENTS[4]))).filter((v) => v != null));
    return { seeds, byUuid, shMed, generatedAt: data.generatedAt };
  };

  function segTime(r, s) {
    const a = s.from == null ? 0 : r[s.from];
    const b = s.to === "finish" ? r.finish : r[s.to];
    if (a == null || b == null || b < a) return null;
    return b - a;
  }
  RL.segTime = segTime;

  function lastStage(r) {
    let st = "overworld";
    if (r.nether != null) st = "nether";
    if (r.blind != null) st = "stronghold";
    if (r.end != null) st = "end";
    return st;
  }
  function phaseAt(r, t) {
    if (r.nether == null || t < r.nether) return "overworld";
    if (r.blind == null || t < r.blind) return "nether";
    if (r.end == null || t < r.end) return "stronghold";
    return "end";
  }
  RL.phaseAt = phaseAt;

  RL.playerGameplay = function (R, uuid) {
    const runs = (R && R.byUuid.get(uuid)) || [];
    if (!runs.length) return null;
    const fin = runs.filter((r) => r.finish != null);
    const out = { runs, n: runs.length, finished: fin.length, finishRate: fin.length / runs.length };
    out.avgFinish = mean(fin.map((r) => r.finish));
    out.medFinish = med(fin.map((r) => r.finish));
    out.pb = fin.slice().sort((a, b) => a.finish - b.finish)[0] || null;
    out.wins = runs.filter((r) => r.place === 1).length;
    out.podiums = runs.filter((r) => r.place && r.place <= 3).length;
    out.beat = mean(runs.map((r) => r.beat).filter((v) => v != null));
    if (fin.length >= 3) {
      const m = out.avgFinish;
      out.sd = Math.sqrt(mean(fin.map((r) => (r.finish - m) ** 2)));
    }
    // seed types
    const types = {};
    for (const r of runs) {
      const t = r.seed.type || "UNKNOWN";
      (types[t] = types[t] || []).push(r);
    }
    out.types = Object.entries(types).filter(([t]) => t !== "UNKNOWN").map(([t, rs]) => {
      const f = rs.filter((r) => r.finish != null);
      return { type: t, label: RL.TYPE_LABEL[t] || t, n: rs.length, finishRate: f.length / rs.length, beat: mean(rs.map((r) => r.beat).filter((v) => v != null)), avg: mean(f.map((r) => r.finish)), best: f.length ? Math.min(...f.map((r) => r.finish)) : null, ow: mean(rs.map((r) => segTime(r, RL.SEGMENTS[0])).filter((v) => v != null)) };
    }).sort((a, b) => b.n - a.n);
    const ranked = out.types.filter((t) => t.n >= 3 && t.beat != null).sort((a, b) => b.beat - a.beat);
    out.favType = ranked[0] || null;
    out.worstType = ranked.length > 1 ? ranked[ranked.length - 1] : null;
    // segments vs the field on the same seed
    out.segments = RL.SEGMENTS.map((s) => {
      const mine = [], diffs = [];
      for (const r of runs) {
        const v = segTime(r, s);
        if (v == null) continue;
        mine.push(v);
        if (r.seed.segMed[s.key] != null) diffs.push(v - r.seed.segMed[s.key]);
      }
      return { ...s, n: mine.length, avg: mean(mine), med: med(mine), best: mine.length ? Math.min(...mine) : null, diff: diffs.length >= 3 ? med(diffs) : null };
    });
    const cmp = out.segments.filter((s) => s.diff != null && s.n >= 3);
    out.strength = cmp.slice().sort((a, b) => a.diff - b.diff)[0] || null;
    out.weakness = cmp.length > 1 ? cmp.slice().sort((a, b) => b.diff - a.diff)[0] : null;
    // stronghold searches: long blind → stronghold gaps (a likely mismeasure or bad blind)
    const shRuns = runs.filter((r) => segTime(r, RL.SEGMENTS[4]) != null);
    out.longSearch = shRuns.filter((r) => segTime(r, RL.SEGMENTS[4]) > Math.max(90, 2 * (R.shMed[r.seed.l] || 60)));
    out.reblind = runs.filter((r) => r.blinds > 1);
    out.shRuns = shRuns.length;
    // deaths
    const deathPhases = { overworld: 0, nether: 0, stronghold: 0, end: 0 };
    let deaths = 0;
    for (const r of runs) for (const t of r.deaths) { deaths++; deathPhases[phaseAt(r, t)]++; }
    out.deaths = deaths; out.deathPhases = deathPhases;
    out.deathRuns = runs.filter((r) => r.deaths.length).length;
    // how unfinished runs end
    const ends = { overworld: 0, nether: 0, stronghold: 0, end: 0 };
    const dnf = runs.filter((r) => r.finish == null);
    for (const r of dnf) ends[lastStage(r)]++;
    out.dnfStages = ends; out.dnf = dnf.length;
    out.forfeits = runs.filter((r) => r.forfeit != null).length;
    out.recent = runs.slice(-12);
    return out;
  };

  /** Short, quotable lines for a commentator. */
  const PHASE = { overworld: "the overworld", nether: "the nether", stronghold: "the stronghold", end: "the End" };
  RL.talkingPoints = function (g, fmt) {
    if (!g) return [];
    const pts = [];
    const pctS = (v) => Math.round(v * 100) + "%";
    pts.push(`Finishes ${pctS(g.finishRate)} of seeds (${g.finished}/${g.n})${g.wins ? `, with ${g.wins} seed win${g.wins === 1 ? "" : "s"}` : ""}.`);
    if (g.pb) pts.push(`League PB ${fmt(g.pb.finish)} on a ${(RL.TYPE_LABEL[g.pb.seed.type] || "seed").toLowerCase()} (week ${g.pb.seed.w}, League ${g.pb.seed.l}).`);
    if (g.favType) pts.push(`Best seed type: ${g.favType.label}, beating ${pctS(g.favType.beat)} of the field on average (${g.favType.n} seeds).`);
    if (g.worstType && g.worstType !== g.favType) pts.push(`Weakest seed type: ${g.worstType.label}, beating only ${pctS(g.worstType.beat)} of the field (${g.worstType.n} seeds).`);
    if (g.strength && g.strength.diff < 0) pts.push(`Biggest strength: ${g.strength.label.toLowerCase()}, typically ${Math.round(-g.strength.diff)}s faster than the rest of the lobby on the same seed.`);
    if (g.weakness && g.weakness.diff > 0) pts.push(`Loses the most time at ${g.weakness.label.toLowerCase()}: typically ${Math.round(g.weakness.diff)}s slower than the lobby.`);
    if (g.shRuns >= 3) pts.push(`Long stronghold searches (likely mismeasures) in ${g.longSearch.length} of ${g.shRuns} runs that reached blind travel (${pctS(g.longSearch.length / g.shRuns)}).`);
    if (g.deaths) {
      const worst = Object.entries(g.deathPhases).sort((a, b) => b[1] - a[1])[0];
      pts.push(`Dies in ${pctS(g.deathRuns / g.n)} of runs; most deaths happen in ${PHASE[worst[0]]} (${worst[1]} of ${g.deaths}).`);
    } else pts.push(`Has never died in a league seed (${g.n} seeds).`);
    if (g.dnf) {
      const where = Object.entries(g.dnfStages).sort((a, b) => b[1] - a[1])[0];
      pts.push(`When a run doesn't finish, it usually stops in ${PHASE[where[0]]} (${where[1]} of ${g.dnf}).`);
    }
    if (g.sd != null) pts.push(`Consistency: finish times usually within ±${fmt(g.sd)} of their ${fmt(g.avgFinish)} average.`);
    return pts;
  };
})(typeof globalThis !== "undefined" ? globalThis.RL : this.RL);

(function (RL) {
  "use strict";
  /** League-wide gameplay leaderboards from the per-run data. */
  RL.gameplayLeaders = function (R, minRuns = 10) {
    if (!R) return null;
    const med = (a) => { const s = a.slice().sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
    const rows = [];
    for (const [uuid, runs] of R.byUuid) {
      if (runs.length < minRuns) continue;
      const seg = (i) => runs.map((r) => RL.segTime(r, RL.SEGMENTS[i])).filter((v) => v != null);
      const ow = seg(0), sh = seg(4), ef = seg(6);
      const fin = runs.filter((r) => r.finish != null);
      const shRuns = runs.filter((r) => RL.segTime(r, RL.SEGMENTS[4]) != null);
      const long = shRuns.filter((r) => RL.segTime(r, RL.SEGMENTS[4]) > Math.max(90, 2 * (R.shMed[r.seed.l] || 60))).length;
      rows.push({
        uuid, n: runs.length,
        ow: ow.length >= 5 ? med(ow) : null, sh: sh.length >= 5 ? med(sh) : null, ef: ef.length >= 5 ? med(ef) : null,
        finishRate: fin.length / runs.length,
        deathsPer: runs.reduce((a, r) => a + r.deaths.length, 0) / runs.length,
        longRate: shRuns.length >= 5 ? long / shRuns.length : null,
        wins: runs.filter((r) => r.place === 1).length,
        pb: fin.length ? Math.min(...fin.map((r) => r.finish)) : null,
      });
    }
    const top = (key, asc, n = 5) => rows.filter((r) => r[key] != null).sort((a, b) => (asc ? a[key] - b[key] : b[key] - a[key])).slice(0, n);
    return {
      minRuns, ow: top("ow", true), sh: top("sh", true), ef: top("ef", true), finish: top("finishRate", false),
      deaths: top("deathsPer", false), mismeasure: top("longRate", false), cleanest: top("deathsPer", true),
      pbs: top("pb", true),
    };
  };
})(globalThis.RL);

(function (RL) {
  "use strict";
  /**
   * Runner traits: per-player style metrics, ranked as percentiles against every
   * player with at least `minRuns` league seeds. Speed metrics compare each run
   * with the rest of the lobby on the same seed, so league and seed difficulty cancel out.
   */
  const med = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const sd = (a) => { const m = mean(a); return a.length > 2 ? Math.sqrt(mean(a.map((x) => (x - m) ** 2))) : null; };

  function seedRanks(seed) {
    if (seed._ranks) return seed._ranks;
    // place in the lobby at nether entry (players who never entered rank last)
    const order = seed.runs.slice().sort((a, b) => (a.nether ?? 1e9) - (b.nether ?? 1e9));
    const r = new Map();
    order.forEach((run, i) => r.set(run, run.nether == null ? seed.field : i + 1));
    seed._ranks = r;
    return r;
  }

  function metrics(R, runs) {
    const diffs = (i) => runs.map((r) => { const v = RL.segTime(r, RL.SEGMENTS[i]); const m = r.seed.segMed[RL.SEGMENTS[i].key]; return v != null && m != null ? v - m : null; }).filter((v) => v != null);
    const neg = (v) => (v == null ? null : -v); // faster = higher score
    const ow = diffs(0), nether = [1, 2, 3].map(diffs), sh = diffs(4), sh2 = diffs(5), end = diffs(6);
    // nether as a whole: nether entry -> blind
    const netherAll = runs.map((r) => {
      if (r.nether == null || r.blind == null) return null;
      const field = r.seed.runs.filter((x) => x.nether != null && x.blind != null).map((x) => x.blind - x.nether);
      const m = med(field);
      return m == null ? null : r.blind - r.nether - m;
    }).filter((v) => v != null);
    const beats = runs.map((r) => r.beat).filter((v) => v != null);
    // places gained from nether entry to the finish, as a share of the lobby
    const gained = runs.filter((r) => r.seed.field > 2 && r.nether != null).map((r) => {
      const early = seedRanks(r.seed).get(r);
      const final = r.place || r.seed.field;
      return (early - final) / (r.seed.field - 1);
    });
    const shRuns = runs.filter((r) => RL.segTime(r, RL.SEGMENTS[4]) != null);
    const long = shRuns.filter((r) => RL.segTime(r, RL.SEGMENTS[4]) > Math.max(90, 2 * (R.shMed[r.seed.l] || 60))).length;
    const fin = runs.filter((r) => r.finish != null);
    // type spread: best minus worst seed-type performance
    const byType = {};
    for (const r of runs) if (r.seed.type && r.beat != null) (byType[r.seed.type] = byType[r.seed.type] || []).push(r.beat);
    const typeMeans = Object.values(byType).filter((a) => a.length >= 3).map(mean);
    // late seeds in a week vs early seeds
    const early = runs.filter((r) => r.seed.n <= 2 && r.beat != null).map((r) => r.beat);
    const late = runs.filter((r) => r.seed.n >= 5 && r.beat != null).map((r) => r.beat);
    // improvement: last third vs first third of their runs
    const third = Math.floor(beats.length / 3);
    const dnf = runs.filter((r) => r.finish == null);
    return {
      ow: neg(med(ow)), nether: neg(med(netherAll)), sh: neg(med(sh)), portal: neg(med(sh2)), end: neg(med(end)),
      consistency: beats.length >= 6 ? -sd(beats) : null,
      safety: -(runs.reduce((a, r) => a + r.deaths.length, 0) / runs.length),
      finish: fin.length / runs.length,
      closer: gained.length >= 6 ? mean(gained) : null,
      measure: shRuns.length >= 6 ? -(long / shRuns.length) : null,
      grit: dnf.length >= 3 ? -(dnf.filter((r) => r.forfeit != null).length / dnf.length) : null,
      specialist: typeMeans.length >= 3 ? Math.max(...typeMeans) - Math.min(...typeMeans) : null,
      stamina: early.length >= 3 && late.length >= 3 ? mean(late) - mean(early) : null,
      trend: third >= 3 ? mean(beats.slice(-third)) - mean(beats.slice(0, third)) : null,
      raw: { ow: med(ow), nether: med(netherAll), sh: med(sh), portal: med(sh2), end: med(end), beatSd: sd(beats), deathsPer: runs.reduce((a, r) => a + r.deaths.length, 0) / runs.length, gained: mean(gained), longRate: shRuns.length ? long / shRuns.length : null, shN: shRuns.length, forfeitShare: dnf.length ? dnf.filter((r) => r.forfeit != null).length / dnf.length : null, typeSpread: typeMeans.length >= 3 ? Math.max(...typeMeans) - Math.min(...typeMeans) : null, early: mean(early), late: mean(late), first: third >= 3 ? mean(beats.slice(0, third)) : null, last: third >= 3 ? mean(beats.slice(-third)) : null },
    };
  }

  RL.buildTraits = function (R, minRuns = 10) {
    if (!R) return null;
    const all = [];
    for (const [uuid, runs] of R.byUuid) if (runs.length >= minRuns) all.push({ uuid, n: runs.length, m: metrics(R, runs) });
    const keys = Object.keys(all[0] ? all[0].m : {}).filter((k) => k !== "raw");
    const pct = {};
    for (const k of keys) {
      const vals = all.map((a) => a.m[k]).filter((v) => v != null).sort((x, y) => x - y);
      pct[k] = (v) => {
        if (v == null || vals.length < 5) return null;
        let lo = 0, hi = vals.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (vals[mid] < v) lo = mid + 1; else hi = mid; }
        let eq = lo; while (eq < vals.length && vals[eq] === v) eq++;
        return ((lo + eq) / 2) / vals.length; // mid-rank percentile, 0..1
      };
      // strict versions for trait chips, so a big tie (e.g. many players at 0) can't all qualify
      pct[k].below = (v) => (v == null || vals.length < 5 ? null : vals.filter((x) => x < v).length / vals.length);
      pct[k].atOrBelow = (v) => (v == null || vals.length < 5 ? null : vals.filter((x) => x <= v).length / vals.length);
    }
    const byUuid = new Map(all.map((a) => [a.uuid, a]));
    return { minRuns, count: all.length, pct, byUuid };
  };

  const fmtS = (s) => { if (s == null) return "–"; const a = Math.abs(Math.round(s)); return a >= 60 ? Math.floor(a / 60) + ":" + String(a % 60).padStart(2, "0") : a + "s"; };
  const pc = (v) => Math.round(v * 100) + "%";

  /** Skill axes (0..1 percentiles) plus named trait chips for one player. */
  RL.playerTraits = function (T, uuid) {
    const me = T && T.byUuid.get(uuid);
    if (!me) return null;
    const m = me.m, raw = m.raw, P = (k) => T.pct[k](m[k]);
    const vs = (d) => (d == null ? "" : d <= 0 ? `${fmtS(-d)} faster than the lobby` : `${fmtS(d)} slower than the lobby`);
    const axes = [
      { key: "ow", label: "Overworld", p: P("ow"), note: `Typically ${vs(raw.ow)} from spawn to the nether.` },
      { key: "nether", label: "Nether", p: P("nether"), note: `Typically ${vs(raw.nether)} from nether entry to blind travel.` },
      { key: "sh", label: "Stronghold finding", p: P("sh"), note: `Typically ${vs(raw.sh)} from blind travel to the stronghold.` },
      { key: "portal", label: "Stronghold navigation", p: P("portal"), note: `Typically ${vs(raw.portal)} from the stronghold to the end portal.` },
      { key: "end", label: "End fight", p: P("end"), note: `Typically ${vs(raw.end)} from entering the end to the kill.` },
      { key: "consistency", label: "Consistency", p: P("consistency"), note: `How much their result swings from seed to seed (spread of lobby share beaten: ${raw.beatSd != null ? pc(raw.beatSd) : "–"}). Higher = steadier.` },
      { key: "safety", label: "Safety", p: P("safety"), note: `${raw.deathsPer.toFixed(2)} deaths per seed. Higher = dies less.` },
      { key: "closer", label: "Late-run gains", p: P("closer"), note: raw.gained == null ? "" : `On average they ${raw.gained >= 0 ? "gain" : "lose"} ${pc(Math.abs(raw.gained))} of the lobby in places between nether entry and the finish.` },
    ].filter((a) => a.p != null);
    const hiAt = (k, q) => { const v = T.pct[k].below(m[k]); return v != null && v >= q; };
    const loAt = (k, q) => { const v = T.pct[k].atOrBelow(m[k]); return v != null && v <= q; };
    const hi = (k) => hiAt(k, 0.8), lo = (k) => loAt(k, 0.2);
    const chips = [];
    const add = (tone, label, note) => chips.push({ tone, label, note });
    if (hi("ow")) add("good", "Overworld demon", `Top ${pc(1 - P("ow"))} for overworld speed: ${vs(raw.ow)}.`);
    if (hi("nether")) add("good", "Nether specialist", `Top ${pc(1 - P("nether"))} through the nether: ${vs(raw.nether)}.`);
    if (hi("sh")) add("good", "Stronghold sniper", `Top ${pc(1 - P("sh"))} at finding the stronghold: ${vs(raw.sh)}.`);
    if (hi("end")) add("good", "Dragon slayer", `Top ${pc(1 - P("end"))} in the end fight: ${vs(raw.end)}.`);
    if (lo("ow")) add("bad", "Slow overworld", `Bottom ${pc(P("ow"))} for overworld speed: ${vs(raw.ow)}.`);
    if (lo("sh")) add("bad", "Measuring woes", `Bottom ${pc(P("sh"))} at finding the stronghold: ${vs(raw.sh)}.`);
    if (lo("end")) add("bad", "Shaky end fights", `Bottom ${pc(P("end"))} in the end: ${vs(raw.end)}.`);
    if ((hi("measure") || (raw.longRate === 0 && raw.shN >= 15)) && raw.longRate != null) add("good", "Precise measurer", raw.longRate === 0 ? `Not a single long stronghold search in ${raw.shN} runs that reached blind travel.` : `Long stronghold searches in only ${pc(raw.longRate)} of runs.`);
    if (lo("measure") && raw.longRate != null) add("bad", "Mismeasure-prone", `Long stronghold searches in ${pc(raw.longRate)} of runs that reached blind travel.`);
    const fast = ["ow", "nether", "sh", "end"].map((k) => P(k)).filter((v) => v != null);
    const fastAvg = fast.length ? mean(fast) : null;
    if (lo("safety") && fastAvg != null && fastAvg >= 0.6) add("neutral", "High risk, high reward", `Fast splits but ${raw.deathsPer.toFixed(2)} deaths per seed.`);
    else if (lo("safety")) add("bad", "Living dangerously", `${raw.deathsPer.toFixed(2)} deaths per seed, more than ${pc(1 - P("safety"))} of players.`);
    if (hi("safety") && hiAt("finish", 0.6)) add("good", "Safe and steady", `Rarely dies (${raw.deathsPer.toFixed(2)} per seed) and finishes ${pc(m.finish)} of seeds.`);
    if (hi("consistency")) add("good", "Metronome", "Results barely change from seed to seed.");
    if (lo("consistency")) add("neutral", "Boom or bust", "Results swing a lot from seed to seed: capable of big wins and big misses.");
    if (hi("closer")) add("good", "Closer", `Gains ${pc(raw.gained)} of the lobby in places after entering the nether.`);
    if (lo("closer")) add("neutral", "Front-runner", `Usually ahead early, then gives back ${pc(-raw.gained)} of the lobby after the nether.`);
    if (hi("grit")) add("good", "Never gives up", `Forfeits only ${pc(raw.forfeitShare)} of unfinished runs.`);
    if (lo("grit")) add("neutral", "Quick to forfeit", `${pc(raw.forfeitShare)} of unfinished runs end in a forfeit.`);
    if (hi("specialist")) add("neutral", "Seed-type specialist", `Big gap between best and worst seed type (${pc(raw.typeSpread)} of the lobby).`);
    if (lo("specialist")) add("good", "All-rounder", "Performs about the same on every seed type.");
    if (hiAt("stamina", 0.85)) add("good", "Strong late in the week", `Beats ${pc(raw.late)} of the lobby on seeds 5+ vs ${pc(raw.early)} on seeds 1–2.`);
    if (loAt("stamina", 0.15)) add("neutral", "Strong early in the week", `Beats ${pc(raw.early)} of the lobby on seeds 1–2 but ${pc(raw.late)} on seeds 5+.`);
    if (hiAt("trend", 0.85)) add("good", "On the rise", `Beats ${pc(raw.last)} of the lobby in recent seeds vs ${pc(raw.first)} in their first ones (even though moving up a league makes lobbies tougher).`);
    return { n: me.n, axes, chips, pool: T.count };
  };
})(globalThis.RL);
