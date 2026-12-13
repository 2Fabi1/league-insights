/* Ranked Leagues Insights — UI */
(function () {
  "use strict";
  const RL = window.RL, Api = window.RLApi, Charts = window.RLCharts;
  const $ = (s, r = document) => r.querySelector(s);
  const app = $("#app");
  const S = { model: null, gaps: null, live: null, data: null, simCache: new Map(), fun: null, power: new Map() };

  /* ---------- helpers ---------- */
  // Plain head shown when skin images can't load (offline, or a host that blocks outside images).
  const FACE = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" shape-rendering="crispEdges"><rect width="8" height="8" fill="#3a3f4b"/><rect y="0" width="8" height="2" fill="#2a2e37"/><rect x="1" y="4" width="2" height="1" fill="#c9ced8"/><rect x="5" y="4" width="2" height="1" fill="#c9ced8"/><rect x="3" y="6" width="2" height="1" fill="#2a2e37"/></svg>');
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pct = (v, d = 0) => (v == null ? "–" : v.toFixed(d) + "%");
  const prob = (p) => (p >= 0.995 && p < 1 ? ">99%" : p > 0 && p < 0.005 ? "<1%" : Math.round(p * 100) + "%");
  const fmtTime = (ms) => { if (ms == null) return "–"; const s = Math.round(ms / 1000); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
  const head = (p, size = 24) => `<img class="head" width="${size}" height="${size}" loading="lazy" alt="" src="https://mc-heads.net/avatar/${encodeURIComponent(p.uuid || p.name)}/64" onerror="this.onerror=null;this.src='${FACE}'">`;
  const plink = (p) => `<a class="player" href="#/player/${encodeURIComponent(p.pid)}">${head(p)}<span>${esc(p.name)}</span></a>`;
  const lchip = (l) => `<span class="lchip l${l}">L${l}</span>`;
  const mvIcon = (m) => (m === "promoted" ? `<span class="mv up" title="Promoted">▲ Promoted</span>` : m === "demoted" ? `<span class="mv down" title="Demoted">▼ Demoted</span>` : `<span class="mv none">–</span>`);
  const bar = (p, cls, tipText) => `<div class="pbar ${cls}"${tipText ? ` data-tip="${esc(tipText)}"` : ""}><div style="width:${Math.max(p > 0 ? 2 : 0, p * 100)}%"></div><span>${prob(p)}</span></div>`;
  const tipAttr = (t) => (t ? ` data-tip="${esc(t)}"` : "");

  /* ---------- hover explanations ---------- */
  // ctx: { league, sim, active, mode: "live" | "forecast" | "replay" }
  function whenText(ctx) {
    const n = ctx.sim.iterations.toLocaleString();
    return ctx.sim.remaining ? `${n} simulated finishes of the week` : "the final standings";
  }
  function promoTip(p, ctx) {
    const done = !ctx.sim.remaining, n = whenText(ctx);
    if (done) return p.now && p.now.movement === "promoted" ? "Promoted: the week is over and this is the final result." : "Not promoted: the week is over.";
    if (p.lockedPromote) return `Promotion is certain: it happened in all ${n}, and in every worst case we tried (failing every remaining seed while rivals finish).`;
    if (!p.canPromote) return "Promotion is no longer possible: even winning every remaining seed while every rival fails to finish isn't enough.";
    if (p.pPromote === 0) return `Promotion never happened in ${n}. It's only possible in an extreme case, such as winning every remaining seed while the players around them struggle.`;
    let t = `Promoted in ${prob(p.pPromote)} of ${n}.`;
    if (p.pWin > 0) t += ` That includes a ${prob(p.pWin)} chance to win the week, which always promotes.`;
    if (p.needPromo != null && p.needPromo > 0 && p.needPromo <= 100) t += ` A typical promotion line needs about ${Math.ceil(p.needPromo)}% this week (≈ top ${Math.max(1, Math.floor(ctx.active * (1 - p.needPromo / 100)) + 1)} of ${ctx.active}).`;
    if (ctx.mode === "forecast") t += " Based on recent finish times and the 3-week history; it assumes the same players sign up again.";
    return t;
  }
  function demoTip(p, ctx) {
    const done = !ctx.sim.remaining, n = whenText(ctx);
    if (done) return p.now && p.now.movement === "demoted" ? "Demoted: the week is over and this is the final result." : "Not demoted: the week is over.";
    if (p.lockedDemote) return `Demotion is certain: it happened in all ${n}, and even winning every remaining seed wouldn't save them.`;
    if (!p.canDemote) return "Demotion is no longer possible: even failing every remaining seed while rivals finish keeps them above the line.";
    if (p.pDemote === 0) return `Demotion never happened in ${n}. It's only possible in an extreme case, such as failing to finish every remaining seed while the players below them do well.`;
    let t = `Demoted in ${prob(p.pDemote)} of ${n}.`;
    if (p.needSafe != null && p.needSafe > 0 && p.needSafe <= 100) t += ` To stay above a typical demotion line they need about ${Math.ceil(p.needSafe)}% this week.`;
    else if (p.needSafe != null && p.needSafe <= 0) t += " Any scoring finish usually keeps them above the typical demotion line; the risk comes from scoring nothing.";
    if (ctx.mode === "forecast") t += " Based on recent finish times and the 3-week history; it assumes the same players sign up again.";
    return t;
  }
  function statusTip(st) {
    return {
      "up-lock": "Promotion can't be taken away any more.",
      "down-lock": "Demotion can't be avoided any more.",
      both: "Both a promotion and a demotion happened in at least one simulated finish.",
      up: "Promotion happened in at least one simulated finish. Demotion is either impossible or only possible in an extreme case.",
      down: "Demotion happened in at least one simulated finish. Promotion is either impossible or only possible in an extreme case.",
      remote: "Nothing changes in any simulated finish. It can only change in an extreme case, like failing (or winning) every remaining seed.",
      safe: "Neither a promotion nor a demotion is possible any more: they stay in this league.",
    }[st.key] || "";
  }
  function weekTip(p) {
    if (!p.now) return "";
    if (p.now.cur === 0) return "0%: no points scored yet. Ending the week on 0 points means an automatic demotion.";
    return `Weekly %: (a − n + 1) / a, where a is the number of players who have scored and n is the place. Place ${p.now.placement} gives ${p.now.cur.toFixed(1)}%.`;
  }
  function avgTip(p) {
    if (!p.now) return "";
    const h = p.history.slice(-2);
    return h.length ? `Average of earlier week${h.length > 1 ? "s" : ""} (${h.map((x) => x.toFixed(1) + "%").join(", ")}) and this week's ${p.now.cur.toFixed(1)}% = ${p.now.avg.toFixed(1)}%. Promotions and demotions are decided on this number.` : `No earlier weeks count (new, or history cleared by a promotion), so this week's % is the whole average.`;
  }
  document.addEventListener("mouseover", (e) => {
    const el = e.target.closest && e.target.closest("[data-tip]");
    if (!el) return;
    const move = (ev) => Charts.showTip(ev, `<div class="tip-text">${esc(el.dataset.tip)}</div>`);
    move(e);
    el.addEventListener("mousemove", move);
    el.addEventListener("mouseleave", () => { el.removeEventListener("mousemove", move); Charts.hideTip(); }, { once: true });
  });
  const leagueTabs = (cur, hrefFn, leagues = RL.LEAGUES) => `<nav class="tabs">${leagues.map((l) => `<a class="tab ${l === cur ? "on" : ""} l${l}" href="${hrefFn(l)}">League ${l}</a>`).join("")}</nav>`;

  function needText(v, a, canWin) {
    if (v == null) return "";
    if (v <= 0) return "any finish";
    if (v > 100) return canWin ? "only by winning the week" : "out of reach";
    const rank = Math.max(1, Math.floor(a * (1 - v / 100)) + 1);
    return `≥${Math.ceil(v)}% (≈ top ${rank} of ${a})`;
  }

  function statusBadge(st) { return `<span class="status ${st.key}"${tipAttr(statusTip(st))}><b>${st.icon}</b> ${esc(st.label)}</span>`; }

  /* ---------- possible final placements (range chart) ---------- */
  function rangeChart(sim, league, live) {
    const rows = sim.players.filter((p) => p.range);
    if (!rows.length) return "";
    const N = Math.max(...rows.map((p) => p.range.field));
    rows.sort((a, b) => (a.now && b.now ? a.now.placement - b.now.placement : a.now ? -1 : b.now ? 1 : 0) || a.expRank - b.expRank);
    const col = (k) => `${((k - 1) / N) * 100}%`;
    const span = (a, b) => `${((b - a + 1) / N) * 100}%`;
    const step = N <= 25 ? 1 : 5;
    const heads = Array.from({ length: N }, (_, i) => i + 1).map((k) => `<span style="left:${col(k)};width:${span(k, k)}" class="${k === 1 && league > 1 ? "win" : ""}">${k === 1 || k % step === 0 ? k : ""}</span>`).join("");
    const done = sim.remaining === 0;
    return `<section class="panel range-panel">
      <h3>${done ? "Final placements" : sim.remaining && !live ? "Possible final placements" : "Possible final placements"}</h3>
      <p class="muted">Highest to lowest weekly finish still possible for every player${sim.remaining ? ` with ${sim.remaining} seed${sim.remaining === 1 ? "" : "s"} left` : ""}.${league > 1 ? ` Finishing 1st always promotes. Other promotions and demotions depend on the 3-week average, not just this place.` : ""}</p>
      <div class="range-legend"><span><i class="lg-pos"></i>Possible</span><span><i class="lg-lik l${league}"></i>Likely (middle half of simulations)</span><span><i class="lg-cur"></i>Current place</span><span><i class="lg-lock"></i>Locked in</span></div>
      <div class="scroll"><div class="range">
        <div class="rr rh"><span></span><span></span><div class="track heads">${heads}</div></div>
        ${rows.map((p) => {
          const r = p.range, lockedIn = r.best === r.worst;
          const cur = p.now && !done ? p.now.placement : null;
          return `<div class="rr"><span class="num">${p.now ? p.now.placement : "–"}</span>${plink(p)}
            <div class="track l${league}">
              <div class="grid-lines" style="background-size:${100 / N}% 100%"></div>
              ${lockedIn ? `<div class="lock" style="left:${col(r.best)};width:${span(r.best, r.best)}"><b>${r.best}</b></div>${r.best > N * 0.7 ? `<span class="lock-txt" style="right:calc(100% - ${col(r.best)} + 6px)">Locked in</span>` : `<span class="lock-txt" style="left:calc(${col(r.best)} + ${span(1, 1)} + 6px)">Locked in</span>`}`
                : `<div class="pos" style="left:${col(r.best)};width:${span(r.best, r.worst)}" title="Possible: ${r.best}–${r.worst}"></div>
                   <div class="lik" style="left:${col(r.likelyLo)};width:${span(r.likelyLo, r.likelyHi)}" title="Likely: ${r.likelyLo}–${r.likelyHi}"></div>
                   ${[r.best, r.worst].filter((k) => k !== cur).map((k) => `<div class="end" style="left:${col(k)};width:${span(k, k)}"><b>${k}</b></div>`).join("")}
                   ${cur ? `<div class="cur" style="left:${col(cur)};width:${span(cur, cur)}" title="Current place ${cur}"><b>${cur}</b></div>` : ""}`}
            </div></div>`;
        }).join("")}
      </div></div></section>`;
  }

  /* ---------- building league inputs ---------- */
  function fallbackMu(players, league) {
    const known = players.filter((p) => p.mu != null).map((p) => p.mu).sort((a, b) => a - b);
    return known.length ? known[Math.floor(known.length * 0.6)] : RL.TIME_LIMIT[league];
  }

  function liveInput(league) {
    const L = S.live.leagues[league];
    const limit = L.limit || RL.TIME_LIMIT[league];
    const done = L.matches.filter((m) => m.winnerName).length || L.matches.length;
    const players = L.standings.map((s) => {
      const mp = S.model.players.get(s.playerId);
      const sk = RL.estimateSkill(mp, S.live.week, { matches: done, avg: s.averageTimeMs, limit });
      return {
        pid: s.playerId, name: s.name, uuid: s.uuid, points: s.totalPoints, timeSum: (s.averageTimeMs || 0) * done,
        active: s.averageTimeMs != null, history: mp ? mp.history.slice(-2) : [], mu: sk.mu, newPlayer: !mp,
        absent: s.averageTimeMs == null && done >= 2, apiMovement: s.movement, avgPct: s.averagePercentage, curPct: s.currentPercentage,
      };
    });
    const fb = fallbackMu(players, league);
    players.forEach((p) => { if (p.mu == null) p.mu = fb; });
    return { league, players, playerCount: players.length, totalMatches: RL.SEEDS[league], doneMatches: done, limit, iterations: 4000 };
  }

  function forecastRosters() {
    const w = S.model.lastWeek, ros = {};
    for (const l of Object.keys(S.model.byWeek[w])) for (const r of S.model.byWeek[w][l].rows) {
      if (r.rank == null) continue;
      const nl = RL.nextLeague(r);
      (ros[nl] = ros[nl] || []).push(r);
    }
    return ros;
  }
  function forecastInput(league) {
    const ros = forecastRosters()[league] || [];
    const next = S.model.lastWeek + 1;
    const players = ros.map((r) => {
      const mp = S.model.players.get(r.pid);
      return { pid: r.pid, name: mp.name, uuid: mp.uuid, points: 0, timeSum: 0, active: false, history: mp.history.slice(-2), mu: RL.estimateSkill(mp, next).mu, absent: false, from: r };
    });
    const fb = fallbackMu(players, league);
    players.forEach((p) => { if (p.mu == null) p.mu = fb; });
    return { league, players, playerCount: players.length, totalMatches: RL.SEEDS[league], doneMatches: 0, limit: RL.TIME_LIMIT[league], iterations: 4000 };
  }

  function simulate(key, input) {
    if (!S.simCache.has(key)) S.simCache.set(key, RL.simulateLeague(input));
    return S.simCache.get(key);
  }

  /* ---------- predictions page ---------- */
  function renderPredict(league) {
    league = league || 1;
    const live = !!S.live;
    const week = live ? S.live.week : S.model.lastWeek + 1;
    const leagues = live ? RL.LEAGUES.filter((l) => S.live.leagues[l]) : RL.LEAGUES.filter((l) => (forecastRosters()[l] || []).length);
    if (!leagues.includes(league)) league = leagues[0];
    const input = live ? liveInput(league) : forecastInput(league);
    const sim = simulate((live ? "live" : "fc") + league, input);
    const active = sim.players.filter((p) => !p.absent).length;
    const quota = Math.round(active * 0.15);
    const rows = sim.players.slice().sort((a, b) =>
      live ? (a.now && b.now ? a.now.placement - b.now.placement : a.now ? -1 : b.now ? 1 : 0) : b.pPromote - a.pPromote || a.pDemote - b.pDemote);

    const top = sim.players.slice().sort((a, b) => b.pPromote - a.pPromote).slice(0, 3);
    const risk = sim.players.slice().sort((a, b) => b.pDemote - a.pDemote).slice(0, 3);
    const winner = sim.players.slice().sort((a, b) => b.pWin - a.pWin)[0];
    const alive = sim.players.filter((p) => p.canPromote && !p.lockedPromote && p.pPromote > 0).length;
    const aliveRemote = sim.players.filter((p) => p.canPromote && !p.lockedPromote && p.pPromote === 0).length;
    const danger = sim.players.filter((p) => p.canDemote && !p.lockedDemote && p.pDemote > 0).length;
    const dangerRemote = sim.players.filter((p) => p.canDemote && !p.lockedDemote && p.pDemote === 0).length;
    const ctx = { league, sim, active, mode: live ? "live" : "forecast" };

    app.innerHTML = `
      <section class="hero">
        <div>
          <div class="eyebrow">${live ? `<span class="dot live"></span> Live now` : `Next week forecast`}</div>
          <h1>Week ${week} ${live ? "— who's going up, who's going down" : "— who will promote and demote?"}</h1>
          <p class="lede">${live
            ? `${sim.remaining ? `${input.doneMatches} of ${input.totalMatches} seeds played in League ${league}. Every remaining seed is simulated ${input.iterations.toLocaleString()} times, plus best/worst-case scenarios for each player.` : `All seeds played in League ${league}: these are the final projected movements.`}`
            : `No week is live right now. This assumes everyone who played week ${S.model.lastWeek} plays again in their new league, and simulates the whole week ${input.iterations.toLocaleString()} times using each player's recent times and 3-week history.`}</p>
        </div>
        <div class="mode-switch"><a class="btn on" href="#/predict">${live ? "Live week" : "Forecast"}</a><a class="btn" href="#/replay">Replay a past week</a></div>
      </section>
      ${leagueTabs(league, (l) => "#/predict/" + l, leagues)}
      <section class="cards">
        <div class="card"><div class="k">Players</div><div class="v">${active}</div><div class="s">${quota} promote · ${quota} demote${league === 1 ? " (no promotion from L1)" : ""}${league === 6 ? " (no demotion from L6)" : ""}</div></div>
        <div class="card"><div class="k">Seeds</div><div class="v">${input.doneMatches}<small>/${input.totalMatches}</small></div><div class="s">${sim.remaining ? sim.remaining + " still to play" : "week complete"}</div></div>
        ${league > 1 ? `<div class="card"${tipAttr(`In the simulations, the lowest 3-week average that still earned a promotion (not counting the weekly winner, who always promotes) was usually around ${pct(sim.promoCut, 1)}. It moves with how everyone else does, so treat it as a guide.`)}><div class="k">Promotion line</div><div class="v">${pct(sim.promoCut)}</div><div class="s">typical lowest 3-week avg that still promotes</div></div>` : ""}
        ${league < 6 ? `<div class="card"${tipAttr(`In the simulations, the highest 3-week average that still got demoted was usually around ${pct(sim.demoCut, 1)}. Finish above it and you're usually safe. Ending the week on 0 points always demotes.`)}><div class="k">Demotion line</div><div class="v">${pct(sim.demoCut)}</div><div class="s">typical highest 3-week avg that still gets demoted</div></div>` : ""}
        <div class="card"><div class="k">Favourite to win the week</div><div class="v small">${winner ? plink(winner) : "–"}</div><div class="s">${winner ? prob(winner.pWin) + " to finish 1st" : ""}</div></div>
      </section>
      ${rangeChart(sim, league, live)}
      <section class="split">
        ${league > 1 ? `<div class="panel"><h3><span class="up">▲</span> Promotion race</h3><ol class="mini">${top.map((p) => `<li>${plink(p)} ${bar(p.pPromote, "up", promoTip(p, ctx))}</li>`).join("")}</ol><p class="muted">${alive} player${alive === 1 ? "" : "s"} can realistically still promote${aliveRemote ? `, ${aliveRemote} more only with a miracle` : ""}.</p></div>` : `<div class="panel"><h3>Top league</h3><p class="muted">Nobody promotes out of League 1. Winning here is the crown.</p></div>`}
        ${league < 6 ? `<div class="panel"><h3><span class="down">▼</span> Danger zone</h3><ol class="mini">${risk.map((p) => `<li>${plink(p)} ${bar(p.pDemote, "down", demoTip(p, ctx))}</li>`).join("")}</ol><p class="muted">${danger} player${danger === 1 ? "" : "s"} realistically at risk${dangerRemote ? `, ${dangerRemote} more only if disaster strikes` : ""}.</p></div>` : `<div class="panel"><h3>Bottom league</h3><p class="muted">Nobody is demoted from League 6.</p></div>`}
      </section>
      <section class="panel">
        <div class="table-wrap"><table class="grid-table">
          <thead><tr>
            <th>#</th><th>Player</th>
            ${live ? `<th class="num">Pts</th><th class="num">Week %</th><th class="num">3-wk avg</th><th>If it ended now</th>` : `<th>Came from</th><th class="num">History</th>`}
            ${league > 1 ? `<th>Promote</th>` : ""}${league < 6 ? `<th>Demote</th>` : ""}
            <th>Status</th>
            ${sim.remaining ? `<th>Weekly % needed${live ? " (final)" : ""}</th>` : ""}
          </tr></thead>
          <tbody>${rows.map((p, i) => {
            const st = RL.status(p, league, sim.remaining);
            const need = [];
            if (sim.remaining && p.needPromo != null && p.canPromote && !p.lockedPromote) need.push(`<span class="up">▲</span> promote: ${needText(p.needPromo, active, true)}`);
            if (sim.remaining && p.needSafe != null && p.canDemote && !p.lockedDemote) need.push(p.needSafe <= 0 ? `<span class="down">▼</span> stay up: any scoring finish usually enough` : `<span class="down">▼</span> stay up: ${needText(p.needSafe + 0.01, active)}`);
            return `<tr class="${p.absent ? "dim" : ""}">
              <td class="num">${live ? (p.now ? p.now.placement : "–") : i + 1}</td>
              <td>${plink(p)}${p.newPlayer ? ` <span class="tag">new</span>` : ""}${p.absent ? ` <span class="tag">no-show</span>` : ""}</td>
              ${live ? `<td class="num">${p.points}</td><td class="num"><span class="tipped"${tipAttr(weekTip(p))}>${p.now ? pct(p.now.cur) : "–"}</span></td><td class="num"><span class="tipped"${tipAttr(avgTip(p))}>${p.now ? pct(p.now.avg, 1) : "–"}</span></td><td>${p.now ? mvIcon(p.now.movement) : "–"}</td>`
                : `<td>${p.from ? lchip(p.from.league) + " " + (p.from.movement === "promoted" ? `<span class="up">▲</span>` : p.from.movement === "demoted" ? `<span class="down">▼</span>` : "") : ""}</td><td class="num">${p.history.length ? p.history.map((h) => pct(h)).join(" · ") : `<span class="muted">fresh</span>`}</td>`}
              ${league > 1 ? `<td>${bar(p.pPromote, "up", promoTip(p, ctx))}</td>` : ""}${league < 6 ? `<td>${bar(p.pDemote, "down", demoTip(p, ctx))}</td>` : ""}
              <td>${statusBadge(st)}</td>
              ${sim.remaining ? `<td class="need">${need.join("<br>") || `<span class="muted">–</span>`}</td>` : ""}
            </tr>`; }).join("")}</tbody>
        </table></div>
        <details class="how"><summary>How these predictions work</summary>
          <p>The rules are the official ones: points per seed are <code>players/2 − (place−1) + bonus</code> (top half only, else 1 point; a DNF is 0). The weekly % is <code>(a − n + 1)/a</code> where <i>a</i> is the number of players who scored. Movement uses the average of this week and up to two earlier weeks: the weekly winner plus the best averages promote (15% of players), the worst averages demote, and an average of 0 always demotes. A promotion clears your history; a demotion resets it to a single 85%. This site reproduces all ${S.model ? "1,700+" : ""} published movements since week ${RL.PCT_START_WEEK} exactly.</p>
          <p>For the seeds still to be played, each player gets a finish-time distribution estimated from their recent weekly averages (a DNF counts as the time limit), pulled halfway toward the league's typical player, plus a random "form" swing for the week. Checked against weeks 27–${S.model.lastWeek}, predictions in the 40–60% range came true about 46% of the time.</p>
          <p><b>"Can still promote / be demoted"</b> means it happened in at least one simulated outcome or in one of several extreme scenarios (the player wins every remaining seed, or fails every remaining seed while rivals finish). <b>Locked</b> means it happened in every simulation and every worst case. These are strong checks, not a formal proof — but replaying weeks 27–37 seed by seed (8,921 calls), none of them was ever contradicted by the final result. The "weekly % needed" column uses the typical promotion and demotion lines from the simulations.</p>
        </details>
      </section>`;
  }

  /* ---------- replay (time machine) ---------- */
  async function renderReplay(week, league, k) {
    const weeks = S.model.weeks.filter((w) => w >= RL.PCT_START_WEEK);
    week = weeks.includes(week) ? week : weeks[weeks.length - 1];
    const leagues = RL.LEAGUES.filter((l) => S.model.byWeek[week][l]);
    league = leagues.includes(league) ? league : leagues[0];
    const L = S.model.byWeek[week][league];
    const total = L.matches.length;
    k = k == null || isNaN(k) ? Math.floor(total / 2) : Math.max(0, Math.min(total, k));
    app.innerHTML = `
      <section class="hero"><div>
        <div class="eyebrow">Time machine</div>
        <h1>Replay week ${week}, League ${league}</h1>
        <p class="lede">Rewind a finished week to any point and see what the predictor would have said then, next to what actually happened.</p></div>
        <div class="mode-switch"><a class="btn" href="#/predict">${S.live ? "Live week" : "Forecast"}</a><a class="btn on" href="#/replay">Replay a past week</a></div>
      </section>
      <section class="panel controls">
        <label>Week <select id="rw">${weeks.slice().reverse().map((w) => `<option ${w === week ? "selected" : ""}>${w}</option>`).join("")}</select></label>
        ${leagueTabs(league, (l) => `#/replay/${week}/${l}/${k}`, leagues)}
        <label class="slider">After seed <b id="rkv">${k}</b> of ${total}<input id="rk" type="range" min="0" max="${total}" value="${k}"></label>
      </section>
      <section id="replay-body" class="panel"><p class="muted">Loading match results…</p></section>`;
    $("#rw").onchange = (e) => { location.hash = `#/replay/${e.target.value}/${league}/${k}`; };
    const rk = $("#rk");
    rk.oninput = () => { $("#rkv").textContent = rk.value; };
    rk.onchange = () => { location.hash = `#/replay/${week}/${league}/${rk.value}`; };

    let perMatch;
    try { perMatch = await Api.matchPoints(L.matches.map((m) => m.id), week, league); }
    catch { $("#replay-body").innerHTML = `<p class="muted">Couldn't load match results from the Ranked Leagues API. Check your connection and try again.</p>`; return; }
    const pts = new Map();
    perMatch.slice(0, k).forEach((list) => list.forEach((e) => { pts.set(e.playerId, (pts.get(e.playerId) || 0) + e.pointsWon); }));
    const players = L.rows.map((r) => {
      const mp = S.model.players.get(r.pid);
      return { pid: r.pid, name: r.name, uuid: r.uuid, points: pts.get(r.pid) || 0, timeSum: (r.time || RL.TIME_LIMIT[league]) * k, active: k > 0 && r.rank != null, history: r.histBefore || [], mu: RL.estimateSkill(mp, week).mu, absent: r.rank == null, actual: r };
    });
    const fb = fallbackMu(players, league);
    players.forEach((p) => { if (p.mu == null) p.mu = fb; });
    const sim = RL.simulateLeague({ league, players, playerCount: players.length, totalMatches: total, doneMatches: k, limit: RL.TIME_LIMIT[league], iterations: 3000 });
    const rctx = { league, sim, active: players.filter((p) => !p.absent).length, mode: "replay" };
    const rows = sim.players.slice().sort((a, b) => (a.now && b.now ? a.now.placement - b.now.placement : a.now ? -1 : b.now ? 1 : 0));
    let right = 0, n = 0;
    rows.forEach((p) => {
      if (p.actual.rank == null) return;
      const pred = p.pPromote >= 0.5 ? "promoted" : p.pDemote >= 0.5 ? "demoted" : "none";
      n++; if (pred === p.actual.movement) right++;
    });
    const surprises = rows.filter((p) => (p.actual.movement === "promoted" && !p.canPromote && league > 1) || (p.actual.movement === "demoted" && !p.canDemote && league < 6)).length;
    $("#replay-body").innerHTML = `
      <div class="cards inline">
        <div class="card"><div class="k">Most-likely call correct</div><div class="v">${right}<small>/${n}</small></div><div class="s">players whose final movement matched the likeliest outcome</div></div>
        <div class="card"><div class="k">Locked in after seed ${k}</div><div class="v">${rows.filter((p) => p.lockedPromote || p.lockedDemote).length}</div><div class="s">promotions or demotions already certain</div></div>
        <div class="card"><div class="k">"Impossible" outcomes</div><div class="v">${surprises}</div><div class="s">movements the predictor had ruled out (should be 0)</div></div>
      </div>
      ${rangeChart(sim, league, true).replace('<section class="panel range-panel">', '<section class="range-panel inner">')}
      <div class="table-wrap"><table class="grid-table">
        <thead><tr><th>#</th><th>Player</th><th class="num">Pts</th><th>If it ended here</th>${league > 1 ? "<th>Promote</th>" : ""}${league < 6 ? "<th>Demote</th>" : ""}<th>Status then</th><th>What actually happened</th></tr></thead>
        <tbody>${rows.map((p) => `<tr class="${p.absent ? "dim" : ""}">
          <td class="num">${p.now ? p.now.placement : "–"}</td><td>${plink(p)}</td><td class="num">${p.points}</td>
          <td>${p.now ? mvIcon(p.now.movement) : "–"}</td>
          ${league > 1 ? `<td>${bar(p.pPromote, "up", promoTip(p, rctx))}</td>` : ""}${league < 6 ? `<td>${bar(p.pDemote, "down", demoTip(p, rctx))}</td>` : ""}
          <td>${statusBadge(RL.status(p, league, sim.remaining))}</td>
          <td>${p.actual.rank == null ? `<span class="muted">didn't play</span>` : `#${p.actual.rank} ${mvIcon(p.actual.movement)}`}</td></tr>`).join("")}</tbody>
      </table></div>
      <p class="muted small">Players who never played that week are shown as no-shows (the live API reports this too). Tie-breaks mid-week use each player's final average time, since per-seed times aren't in the public API.</p>`;
  }

  /* ---------- power rankings ---------- */
  function power(week) {
    if (!S.power.has(week)) S.power.set(week, RL.powerRankings(S.model, week, S.gaps));
    return S.power.get(week);
  }
  function renderPower(week, filter) {
    const weeks = S.model.weeks;
    week = weeks.includes(week) ? week : S.model.lastWeek;
    const prevWeek = weeks[weeks.indexOf(week) - 1];
    const list = power(week);
    const prev = prevWeek ? new Map(power(prevWeek).map((p) => [p.pid, p.rank])) : new Map();
    const shown = filter ? list.filter((p) => p.nextLeague === filter) : list;
    const risers = list.filter((p) => prev.has(p.pid)).map((p) => ({ ...p, d: prev.get(p.pid) - p.rank })).sort((a, b) => b.d - a.d);
    const gapsTxt = [1, 2, 3, 4, 5].map((l) => `L${l}↔L${l + 1}: ${Math.round(S.gaps[l])} pts`).join(" · ");
    app.innerHTML = `
      <section class="hero"><div>
        <div class="eyebrow">Power rankings</div>
        <h1>The ${list.length} active players, all leagues in one list</h1>
        <p class="lede">One number per player, built from their last five weeks: what league they played in and how well they did there, with recent weeks counting most.</p></div>
        <label class="asof">As of week <select id="pw">${weeks.slice().reverse().map((w) => `<option ${w === week ? "selected" : ""}>${w}</option>`).join("")}</select></label>
      </section>
      <section class="split">
        <div class="panel"><h3>🚀 Biggest risers</h3><ol class="mini">${risers.slice(0, 5).map((p) => `<li>${plink(p)} <span><span class="up">▲ ${p.d}</span> <span class="muted">now #${p.rank}</span></span></li>`).join("") || `<li class="muted">No previous week to compare.</li>`}</ol></div>
        <div class="panel"><h3>📉 Biggest fallers</h3><ol class="mini">${risers.slice(-5).reverse().filter((p) => p.d < 0).map((p) => `<li>${plink(p)} <span><span class="down">▼ ${-p.d}</span> <span class="muted">now #${p.rank}</span></span></li>`).join("") || `<li class="muted">Nobody fell.</li>`}</ol></div>
      </section>
      <nav class="tabs"><a class="tab ${!filter ? "on" : ""}" href="#/power/${week}">All</a>${RL.LEAGUES.map((l) => `<a class="tab l${l} ${filter === l ? "on" : ""}" href="#/power/${week}/${l}">Next in L${l}</a>`).join("")}</nav>
      <section class="panel"><div class="table-wrap"><table class="grid-table">
        <thead><tr><th>#</th><th>±</th><th>Player</th><th class="num">Power</th><th>Last league</th><th>Next week</th><th>Form (last 5, oldest → newest)</th><th class="num">Weeks</th></tr></thead>
        <tbody>${shown.map((p) => {
          const d = prev.has(p.pid) ? prev.get(p.pid) - p.rank : null;
          return `<tr><td class="num">${p.rank}</td>
            <td class="num">${d == null ? `<span class="tag">new</span>` : d > 0 ? `<span class="up">▲${d}</span>` : d < 0 ? `<span class="down">▼${-d}</span>` : `<span class="muted">–</span>`}</td>
            <td>${plink(p)}</td><td class="num"><b>${Math.round(p.score)}</b></td>
            <td>${lchip(p.league)} ${p.lastRow && p.lastRow.week === p.lastWeek ? mvIcon(p.lastRow.movement) : ""}</td><td>${lchip(p.nextLeague)}</td>
            <td><div class="form">${p.form.map((r) => `<span class="fb l${r.league}" title="Week ${r.week}, League ${r.league}: ${pct(r.perf)} (#${r.rank})"><i style="height:${Math.max(6, r.perf)}%"></i></span>`).join("")}</div></td>
            <td class="num">${p.apps}</td></tr>`; }).join("")}</tbody></table></div>
        <details class="how"><summary>How the power score works</summary>
          <p>Each week a player plays gets a value: their weekly % (official formula) plus a bonus for how strong that league is. The league bonuses are measured from players who have played in two neighbouring leagues, by comparing their average weekly % in each: ${gapsTxt}. The score is a recency-weighted average of the last five weeks played (each older week counts 65% as much as the next). Players with fewer than three weeks are pulled toward their league's middle, and anyone who hasn't played for more than four weeks drops off the list.</p>
        </details></section>`;
    $("#pw").onchange = (e) => { location.hash = `#/power/${e.target.value}${filter ? "/" + filter : ""}`; };
  }

  /* ---------- fun stats ---------- */
  function renderStats() {
    const F = S.fun || (S.fun = RL.funStats(S.model));
    const G = S.runs ? (S.gl || (S.gl = RL.gameplayLeaders(S.runs))) : null;
    const gp = (x) => { const p = S.byUuid.get(x.uuid); return { ...x, p: p ? { pid: p.pid, name: p.name, uuid: p.uuid } : { name: x.uuid.slice(0, 8), uuid: x.uuid } }; };
    const pl = (x) => x.pid ? plink(x) : `${head(x)} <span>${esc(x.name)}</span>`;
    const card = (emoji, title, sub, items, val) => `<div class="stat-card"><h3><span>${emoji}</span>${title}</h3><p class="muted">${sub}</p><ol>${items.map((x) => `<li>${pl(x.p || x)}<b>${val(x)}</b></li>`).join("") || "<li class='muted'>Not enough data yet</li>"}</ol></div>`;
    const wl = (x) => `W${x.week} L${x.league}`;
    app.innerHTML = `
      <section class="hero"><div><div class="eyebrow">Fun statistics</div><h1>Records, streaks and heartbreaks</h1>
        <p class="lede">Weeks 1–${S.model.lastWeek}, every league. Hover a chart for exact numbers.</p></div></section>
      <section class="panel"><h3>Players per week, by league</h3><div id="ch-players" class="chart"></div>
        <div class="legend">${[1, 2, 3, 4, 5, 6, 7].map((l) => `<span><i class="l${l}"></i>League ${l}</span>`).join("")}</div></section>
      <section class="panel"><h3>Winner's average time per week</h3><p class="muted">A DNF counts as the league's time limit, so lower is faster.</p><div id="ch-times" class="chart"></div></section>
      <section class="stat-grid">
        ${card("👑", "Most weekly wins", "1st place in any league", F.wins, (x) => x.wins)}
        ${card("🏆", "League 1 champions", "Weekly wins in the top league", F.l1wins, (x) => x.l1wins)}
        ${card("⚔️", "Most seed wins", "Individual seeds finished first", F.seedWins, (x) => x.n)}
        ${card("🧹", "Best single week", "Most seeds won in one week", F.sweeps.map((x) => ({ ...x, p: x })), (x) => `${x.n}/${x.of} · ${wl(x)}`)}
        ${card("🥈", "The bridesmaid", "Most 2nd-place weeks", F.bridesmaid, (x) => x.seconds)}
        ${card("🛗", "The elevator", "Most promotions + demotions", F.elevator, (x) => `${x.promos}▲ ${x.demos}▼`)}
        ${card("🏓", "Ping-pong", "Moved up then straight back down (or vice versa)", F.pingpong, (x) => x.pingpong + "×")}
        ${card("🧗", "Biggest climb", "Leagues gained from first week to best", F.climber, (x) => `L${x.climbFrom} → L${x.climbTo}`)}
        ${card("🏰", "League 1 residents", "Weeks played in League 1", F.l1weeks, (x) => x.l1weeks)}
        ${card("📅", "Iron player", "Most weeks played", F.mostWeeks, (x) => x.weeks)}
        ${card("🔥", "Longest streak", "Consecutive weeks played", F.streak, (x) => x.streak + " wks")}
        ${card("🛡️", "Never demoted", "Most weeks without a single demotion (6+ weeks)", F.neverDemoted, (x) => x.neverDemoted + " wks")}
        ${card("💥", "Most dominant week", "Biggest points lead over 2nd", F.dominant.map((x) => ({ ...x, p: x.a })), (x) => `+${x.gap} · ${wl(x)}`)}
        ${card("📸", "Photo finish", "Closest weekly win", F.photo.map((x) => ({ ...x, p: x.a })), (x) => `${x.gap ? "+" + x.gap + " pts" : "tie on pts"} · ${wl(x)}`)}
        ${card("⚡", "Fastest League 1 week", "Lowest average time in a week", F.fastest.map((x) => ({ ...x, p: x.r })), (x) => `${fmtTime(x.r.time)} · W${x.week}`)}
        ${card("💔", "So close", "Best 3-week average that still didn't promote", F.heartbreak.map((x) => ({ ...x, p: x.r })), (x) => `${pct(x.r.avg, 1)} · ${wl(x)}`)}
        ${card("😅", "Escape artist", "Times finished just above the demotion line", F.escapeArtist, (x) => x.n + "×")}
        ${card("🪂", "Closest escape", "Smallest margin over the demotion line", F.escapeClose.map((x) => ({ ...x, p: x.r })), (x) => `+${x.margin.toFixed(2)}% · ${wl(x)}`)}
        ${card("💯", "Career points", "All points ever scored", F.points, (x) => x.totalPoints)}
      </section>
      ${G ? `<section class="hero sub"><div><h2>Gameplay records</h2><p class="lede">From the MCSR Ranked match timeline of every league seed. Players need ${G.minRuns}+ seeds to qualify.</p></div></section>
      <section class="stat-grid">
        ${card("🏃", "Fastest overworld", "Median time from spawn to the nether", G.ow.map(gp), (x) => fmtS(x.ow))}
        ${card("🧭", "Best stronghold finder", "Median time from blind travel to the stronghold", G.sh.map(gp), (x) => fmtS(x.sh))}
        ${card("🐉", "Fastest end fight", "Median time from entering the end to the kill", G.ef.map(gp), (x) => fmtS(x.ef))}
        ${card("⏱️", "Fastest league seeds", "Personal best completion", G.pbs.map(gp), (x) => fmtS(x.pb))}
        ${card("✅", "Always finishes", "Highest finish rate", G.finish.map(gp), (x) => Math.round(x.finishRate * 100) + "%")}
        ${card("🧘", "Cleanest runs", "Fewest deaths per seed", G.cleanest.map(gp), (x) => x.deathsPer.toFixed(2))}
        ${card("☠️", "Living dangerously", "Most deaths per seed", G.deaths.map(gp), (x) => x.deathsPer.toFixed(2))}
        ${card("📐", "Mismeasure magnet", "Highest share of long stronghold searches", G.mismeasure.map(gp), (x) => Math.round(x.longRate * 100) + "%")}
      </section>` : ""}`;
    const weeks = S.model.weeks;
    Charts.stackedBars($("#ch-players"), weeks, [1, 2, 3, 4, 5, 6, 7].map((l) => ({
      name: "League " + l, color: `var(--l${l})`,
      values: weeks.map((w) => (S.model.byWeek[w][l] ? S.model.byWeek[w][l].rows.filter((r) => r.rank != null).length : 0)),
    })).filter((s) => s.values.some((v) => v)), { xName: "Week" });
    Charts.lines($("#ch-times"), weeks, RL.LEAGUES.map((l) => ({
      name: "League " + l, color: `var(--l${l})`,
      values: weeks.map((w) => { const L = S.model.byWeek[w][l]; const r = L && L.rows.find((x) => x.rank === 1); return r && r.time != null ? r.time / 60000 : null; }),
    })), { xName: "Week", yFmt: (v) => v.toFixed(0) + " min", yMin: 5, yMax: 30 });
  }

  /* ---------- per-player gameplay ---------- */
  const fmtS = (sec) => { if (sec == null) return "–"; const s = Math.round(sec); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
  const signedS = (d) => (d == null ? "–" : (d < 0 ? "−" : "+") + Math.abs(Math.round(d)) + "s");
  function gameplaySection(p) {
    const g = S.runs && p.uuid ? RL.playerGameplay(S.runs, p.uuid) : null;
    if (!g) return `<section class="panel"><h3>Gameplay</h3><p class="muted">No per-seed match data for this player yet.</p></section>`;
    const pts = RL.talkingPoints(g, fmtS);
    const tr = S.traits ? RL.playerTraits(S.traits, p.uuid) : null;
    if (tr && tr.chips.length) pts.unshift(`Runner type: ${tr.chips.slice(0, 3).map((c) => c.label).join(", ")}.`);
    const traitsHtml = !tr ? (S.traits ? `<section class="panel"><h3>Runner traits</h3><p class="muted">Traits need at least ${S.traits.minRuns} league seeds (${g.n} so far).</p></section>` : "") : `
      <section class="panel traits"><h3>Runner traits</h3>
        <p class="muted small">Compared with all ${tr.pool} players who have ${S.traits.minRuns}+ league seeds. Speed is measured against the lobby on the same seed, so league and seed difficulty cancel out. Hover for details.</p>
        <div class="chips">${tr.chips.map((c) => `<span class="chip ${c.tone}"${tipAttr(c.note)}>${esc(c.label)}</span>`).join("") || `<span class="muted">No standout traits: close to the middle of the pack everywhere.</span>`}</div>
        <div class="axes">${tr.axes.map((a) => `<div class="axis"${tipAttr(`${a.label}: better than ${Math.round(a.p * 100)}% of players. ${a.note}`)}><span>${esc(a.label)}</span><div class="pbar2"><i style="width:${Math.max(2, a.p * 100)}%" class="${a.p >= 0.8 ? "hi" : a.p <= 0.2 ? "lo" : ""}"></i><b style="left:50%"></b></div><span class="num">${Math.round(a.p * 100)}</span></div>`).join("")}</div>
        <p class="muted small">Bars are percentiles: 50 is the middle of the pack, higher is better.</p>
      </section>`;
    const typeRows = g.types.map((t) => `<tr${tipAttr(`${t.label}: ${t.n} seeds played. Beats ${Math.round((t.beat || 0) * 100)}% of the lobby on average (a DNF beats nobody). Finishes ${Math.round(t.finishRate * 100)}% of them.`)}>
      <td>${esc(t.label)} ${g.favType === t ? `<span class="tag good">best</span>` : g.worstType === t ? `<span class="tag bad">worst</span>` : ""}</td>
      <td class="num">${t.n}</td>
      <td><div class="hbar"><i style="width:${Math.round((t.beat || 0) * 100)}%"></i><span>${Math.round((t.beat || 0) * 100)}%</span></div></td>
      <td class="num">${Math.round(t.finishRate * 100)}%</td><td class="num">${fmtS(t.avg)}</td><td class="num">${fmtS(t.best)}</td><td class="num">${fmtS(t.ow)}</td></tr>`).join("");
    const maxDiff = Math.max(30, ...g.segments.filter((s) => s.diff != null).map((s) => Math.abs(s.diff)));
    const segRows = g.segments.map((s) => {
      const w = s.diff == null ? 0 : (Math.abs(s.diff) / maxDiff) * 50;
      return `<div class="seg"${tipAttr(`${s.label} (${s.desc}). Average ${fmtS(s.avg)}, best ${fmtS(s.best)} over ${s.n} runs. ${s.diff == null ? "Not enough runs to compare." : `On the same seeds the rest of the lobby took ${s.diff < 0 ? Math.round(-s.diff) + "s longer" : Math.round(s.diff) + "s less"} (typical difference).`}`)}>
        <span class="seg-l">${esc(s.label)}</span><span class="num seg-v">${fmtS(s.avg)}</span>
        <div class="div-bar"><i class="mid"></i>${s.diff == null ? "" : `<b class="${s.diff < 0 ? "fast" : "slow"}" style="${s.diff < 0 ? `right:50%` : `left:50%`};width:${w}%"></b>`}</div>
        <span class="num seg-d ${s.diff == null ? "muted" : s.diff < 0 ? "fast-t" : "slow-t"}">${s.diff == null ? "–" : signedS(s.diff)}</span></div>`;
    }).join("");
    const phases = ["overworld", "nether", "stronghold", "end"];
    const phaseBars = (obj, total) => phases.map((k) => `<div class="phase"><span>${k[0].toUpperCase() + k.slice(1)}</span><div class="hbar"><i style="width:${total ? (obj[k] / total) * 100 : 0}%"></i><span>${obj[k]}</span></div></div>`).join("");
    const log = g.runs.slice().reverse().map((r) => {
      const sh = RL.segTime(r, RL.SEGMENTS[4]);
      const long = g.longSearch.includes(r);
      return `<tr><td><a href="#/replay/${r.seed.w}/${r.seed.l}/${r.seed.n}">W${r.seed.w}</a></td><td>${lchip(r.seed.l)}</td><td class="num">${r.seed.n}</td><td>${esc(RL.TYPE_LABEL[r.seed.type] || "–")}</td>
        <td class="num">${r.place ? `#${r.place}<span class="muted"> / ${r.seed.field}</span>` : `<span class="muted">DNF</span>`}</td><td class="num">${fmtS(r.finish)}</td>
        <td class="num">${fmtS(r.nether)}</td><td class="num">${fmtS(r.blind)}</td><td class="num${long ? " slow-t" : ""}">${fmtS(sh)}</td><td class="num">${fmtS(r.end)}</td>
        <td class="num">${r.deaths.length || ""}</td>
        <td>${[long ? `<span class="tag bad"${tipAttr("Blind travel to stronghold took over twice the league's usual time: likely a mismeasure or a bad blind.")}>long search</span>` : "", r.blinds > 1 ? `<span class="tag">re-blind</span>` : "", r.forfeit != null ? `<span class="tag">forfeit ${fmtS(r.forfeit)}</span>` : "", r.place === 1 ? `<span class="tag good">won</span>` : ""].join(" ")}</td></tr>`;
    }).join("");
    return `
      <section class="panel cheat"><div class="cheat-h"><h3>Commentator cheat sheet</h3><button id="copy-cheat" class="btn-s">Copy</button></div>
        <ul>${pts.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
        <p class="muted small">From ${g.n} league seeds (MCSR Ranked match timelines). Hover any number below for details.</p></section>
      ${traitsHtml}
      <section class="cards">
        <div class="card"${tipAttr("Share of league seeds where they killed the dragon before the time limit.")}><div class="k">Finish rate</div><div class="v">${Math.round(g.finishRate * 100)}%</div><div class="s">${g.finished} of ${g.n} seeds</div></div>
        <div class="card"${tipAttr("Fastest completed league seed.")}><div class="k">League PB</div><div class="v">${fmtS(g.pb && g.pb.finish)}</div><div class="s">${g.pb ? `W${g.pb.seed.w} · ${esc(RL.TYPE_LABEL[g.pb.seed.type] || "")}` : ""}</div></div>
        <div class="card"${tipAttr("On average, the share of the other players on the same seed they finished ahead of. A DNF beats nobody.")}><div class="k">Beats the lobby</div><div class="v">${Math.round((g.beat || 0) * 100)}%</div><div class="s">${g.wins} seed win${g.wins === 1 ? "" : "s"} · ${g.podiums} podiums</div></div>
        <div class="card"${tipAttr("Runs where blind travel to entering the stronghold took more than twice the league's usual time (and over 90s). Usually a mismeasure, a bad blind or a hard dig. The data can't tell these apart, so treat it as an estimate.")}><div class="k">Long stronghold searches</div><div class="v">${g.longSearch.length}<small>/${g.shRuns}</small></div><div class="s">likely mismeasures${g.reblind.length ? ` · ${g.reblind.length} re-blinds` : ""}</div></div>
        <div class="card"${tipAttr("Deaths across all league seeds, and how many runs had at least one death.")}><div class="k">Deaths</div><div class="v">${g.deaths}</div><div class="s">in ${g.deathRuns} of ${g.n} runs</div></div>
      </section>
      <section class="split">
        <div class="panel"><h3>Seed types</h3><div class="table-wrap"><table class="grid-table compact">
          <thead><tr><th>Type</th><th class="num">Seeds</th><th>Beats lobby</th><th class="num">Finish</th><th class="num">Avg time</th><th class="num">Best</th><th class="num">Avg overworld</th></tr></thead><tbody>${typeRows || `<tr><td colspan="7" class="muted">Seed types are only recorded from about week 10 onward.</td></tr>`}</tbody></table></div></div>
        <div class="panel"><h3>Where time is won and lost</h3><p class="muted small">Typical difference from the rest of the lobby on the same seed. <span class="fast-t">Left = faster</span>, <span class="slow-t">right = slower</span>.</p>${segRows}</div>
      </section>
      <section class="split">
        <div class="panel"><h3>Where they die</h3>${g.deaths ? phaseBars(g.deathPhases, g.deaths) : `<p class="muted">No deaths recorded.</p>`}</div>
        <div class="panel"><h3>Where unfinished runs end</h3>${g.dnf ? phaseBars(g.dnfStages, g.dnf) : `<p class="muted">Every run finished.</p>`}${g.forfeits ? `<p class="muted small">${g.forfeits} forfeit${g.forfeits === 1 ? "" : "s"}.</p>` : ""}</div>
      </section>
      <section class="panel"><details><summary><b>Every league seed (${g.n})</b></summary><div class="table-wrap"><table class="grid-table compact">
        <thead><tr><th>Week</th><th>League</th><th class="num">Seed</th><th>Type</th><th class="num">Place</th><th class="num">Time</th><th class="num">Nether</th><th class="num">Blind</th><th class="num">Blind → SH</th><th class="num">End</th><th class="num">Deaths</th><th></th></tr></thead>
        <tbody>${log}</tbody></table></div></details></section>`;
  }

  /* ---------- player profile ---------- */
  function renderPlayer(pid) {
    const p = S.model.players.get(pid);
    if (!p) { app.innerHTML = `<section class="hero"><h1>Player not found</h1><p><a href="#/players">Search players</a></p></section>`; return; }
    const pl = p.played;
    const F = S.fun || (S.fun = RL.funStats(S.model));
    const me = F.players.find((x) => x.pid === pid) || {};
    const pr = power(S.model.lastWeek).find((x) => x.pid === pid);
    const last = p.rows[p.rows.length - 1];
    const nextL = last ? RL.nextLeague(last) : null;
    const best = pl.length ? Math.min(...pl.map((r) => r.league)) : null;
    const liveRow = S.live && Object.entries(S.live.leagues).map(([l, L]) => [l, L.standings.find((s) => s.playerId === pid)]).find((x) => x[1]);
    const oddsLeague = liveRow ? +liveRow[0] : nextL;
    let odds = null;
    if (oddsLeague) {
      const sim = S.live ? (S.live.leagues[oddsLeague] && simulate("live" + oddsLeague, liveInput(oddsLeague))) : simulate("fc" + oddsLeague, forecastInput(oddsLeague));
      odds = sim && sim.players.find((x) => x.pid === pid);
    }
    app.innerHTML = `
      <section class="hero profile">${head(p, 72)}<div>
        <div class="eyebrow">Player</div><h1>${esc(p.name)}</h1>
        <p class="lede">${pl.length} week${pl.length === 1 ? "" : "s"} played · best league ${best ?? "–"} · ${me.wins || 0} weekly win${me.wins === 1 ? "" : "s"} · ${me.promos || 0}▲ ${me.demos || 0}▼${pr ? ` · power rank <b>#${pr.rank}</b>` : ""}</p></div></section>
      <section class="cards">
        <div class="card"><div class="k">${liveRow ? "Playing now" : "Next week"}</div><div class="v">${liveRow ? lchip(+liveRow[0]) : nextL ? lchip(nextL) : "–"}</div><div class="s">${liveRow ? `<a href="#/predict/${liveRow[0]}">see live predictions →</a>` : last ? `after week ${last.week}: ${last.movement === "none" ? "stayed" : last.movement}` : ""}</div></div>
        <div class="card"><div class="k">History carried into next week</div><div class="v small">${p.history.length ? p.history.map((h) => pct(h, 1)).join(" · ") : "empty"}</div><div class="s">${p.history.length ? "averaged with next week's %" : "next week's % alone decides"}</div></div>
        <div class="card"><div class="k">${S.live ? "This week's odds" : "Next week's odds"}</div><div class="v small">${odds ? `<span class="up">▲ ${prob(odds.pPromote)}</span> &nbsp; <span class="down">▼ ${prob(odds.pDemote)}</span>` : "–"}</div><div class="s">${odds ? `<a href="#/predict/${oddsLeague}">chance to promote / be demoted →</a>` : "not in a forecast roster"}</div></div>
        <div class="card"><div class="k">Seed wins</div><div class="v">${(F.seedWins.find((x) => x.uuid === p.uuid) || {}).n || S.model.weeks.reduce((a, w) => a + Object.values(S.model.byWeek[w]).reduce((b, L) => b + L.matches.filter((m) => m.winnerUuid === p.uuid).length, 0), 0)}</div><div class="s">seeds finished first</div></div>
      </section>
      ${gameplaySection(p)}
      <section class="panel"><h3>League by week</h3><div id="ch-path" class="chart"></div></section>
      <section class="panel"><div class="table-wrap"><table class="grid-table">
        <thead><tr><th>Week</th><th>League</th><th class="num">Place</th><th class="num">Pts</th><th class="num">Avg time</th><th class="num">Week %</th><th class="num">3-wk avg</th><th>Result</th></tr></thead>
        <tbody>${p.rows.slice().reverse().map((r) => `<tr class="${r.rank == null ? "dim" : ""}"><td><a href="#/replay/${r.week}/${r.league}/${(S.model.byWeek[r.week][r.league].matches.length)}">W${r.week}</a></td><td>${lchip(r.league)}</td>
          <td class="num">${r.rank != null ? "#" + r.rank + `<span class="muted"> / ${r.field}</span>` : "missed"}</td><td class="num">${r.points}</td><td class="num">${fmtTime(r.time)}</td>
          <td class="num">${pct(r.perf, 1)}</td><td class="num">${pct(r.avg, 1)}</td><td>${mvIcon(r.movement)}</td></tr>`).join("")}</tbody></table></div></section>`;
    const cb = $("#copy-cheat");
    if (cb) cb.onclick = async () => {
      const text = [...document.querySelectorAll(".cheat li")].map((li) => "• " + li.textContent).join("\n");
      try { await navigator.clipboard.writeText(p.name + "\n" + text); cb.textContent = "Copied"; } catch { cb.textContent = "Copy failed"; }
      setTimeout(() => { cb.textContent = "Copy"; }, 1500);
    };
    Charts.leaguePath($("#ch-path"), pl.map((r) => ({ week: r.week, league: r.league, tip: `<b>Week ${r.week} · League ${r.league}</b><div>Place<span>#${r.rank} of ${r.field}</span></div><div>Points<span>${r.points}</span></div><div>Week %<span>${pct(r.perf, 1)}</span></div><div>Result<span>${r.movement}</span></div>` })));
  }

  function renderPlayers(q) {
    const all = [...S.model.players.values()].filter((p) => p.played.length);
    const term = (q || "").toLowerCase();
    const list = all.filter((p) => !term || p.name.toLowerCase().includes(term)).sort((a, b) => b.played.length - a.played.length).slice(0, 120);
    app.innerHTML = `<section class="hero"><div><div class="eyebrow">Players</div><h1>Find a player</h1></div></section>
      <section class="panel"><input id="pq" class="search big" placeholder="Minecraft name…" value="${esc(q || "")}" autofocus>
      <div class="player-grid">${list.map((p) => `<a class="pcard" href="#/player/${encodeURIComponent(p.pid)}">${head(p, 32)}<div><b>${esc(p.name)}</b><span class="muted">${p.played.length} wks · now ${lchip(RL.nextLeague(p.rows[p.rows.length - 1]))}</span></div></a>`).join("")}</div></section>`;
    const inp = $("#pq");
    inp.oninput = () => { history.replaceState(null, "", "#/players/" + encodeURIComponent(inp.value)); renderPlayersList(inp.value); };
    inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length);
  }
  function renderPlayersList(q) {
    const term = q.toLowerCase();
    const list = [...S.model.players.values()].filter((p) => p.played.length && p.name.toLowerCase().includes(term)).sort((a, b) => b.played.length - a.played.length).slice(0, 120);
    $(".player-grid").innerHTML = list.map((p) => `<a class="pcard" href="#/player/${encodeURIComponent(p.pid)}">${head(p, 32)}<div><b>${esc(p.name)}</b><span class="muted">${p.played.length} wks · now ${lchip(RL.nextLeague(p.rows[p.rows.length - 1]))}</span></div></a>`).join("") || `<p class="muted">No player matches “${esc(q)}”.</p>`;
  }

  /* ---------- router ---------- */
  function route() {
    Charts.hideTip();
    const parts = location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
    const [page, a, b, c] = parts;
    document.querySelectorAll(".nav a[data-page]").forEach((n) => n.classList.toggle("on", n.dataset.page === (page || "predict") || (page === "replay" && n.dataset.page === "predict") || (page === "player" && n.dataset.page === "players")));
    window.scrollTo(0, 0);
    if (!page || page === "predict") renderPredict(+a || 1);
    else if (page === "replay") renderReplay(+a, +b, c != null ? +c : null);
    else if (page === "power") renderPower(+a, +b || null);
    else if (page === "stats") renderStats();
    else if (page === "player") renderPlayer(a);
    else if (page === "players") renderPlayers(a || "");
    else renderPredict(1);
  }

  async function start() {
    const status = $("#load-status");
    try {
      S.data = await Api.loadAll((t) => { status.textContent = t; });
    } catch (e) {
      status.textContent = "Couldn't load data: " + e.message;
      return;
    }
    S.live = S.data.live;
    S.model = RL.buildModel(S.data.weeks);
    S.gaps = RL.leagueGaps(S.model);
    S.runs = RL.buildRuns(window.RL_RUNS);
    S.traits = S.runs ? RL.buildTraits(S.runs) : null;
    S.byUuid = new Map([...S.model.players.values()].filter((p) => p.uuid).map((p) => [p.uuid, p]));
    const badge = $("#data-badge");
    badge.innerHTML = S.data.offline ? `Saved data through week ${S.model.lastWeek} · live updates unavailable here` : S.live ? `<span class="dot live"></span> Week ${S.live.week} live` : `Up to date · week ${S.model.lastWeek} final`;
    const dl = $("#names");
    dl.innerHTML = [...S.model.players.values()].filter((p) => p.played.length).map((p) => `<option value="${esc(p.name)}">`).join("");
    const gs = $("#gsearch");
    gs.onchange = () => {
      const t = gs.value.trim().toLowerCase();
      const hit = [...S.model.players.values()].find((p) => p.name.toLowerCase() === t);
      location.hash = hit ? "#/player/" + encodeURIComponent(hit.pid) : "#/players/" + encodeURIComponent(gs.value);
      gs.value = "";
    };
    window.addEventListener("hashchange", route);
    let rz; window.addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => { const p = location.hash.split("/")[1]; if (p === "stats" || p === "player") route(); }, 250); });
    route();
    // Live weeks: refresh every 2 minutes.
    if (S.live) setInterval(async () => {
      try {
        const d = await Api.loadAll(() => {});
        if (d.live) { S.live = d.live; S.simCache.clear(); const p = location.hash.split("/")[1]; if (!p || p === "predict") route(); }
      } catch {}
    }, 120000);
  }
  start();
})();
