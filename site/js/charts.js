/* Tiny SVG charts with hover tooltips. Colors come from CSS variables. */
(function () {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  const el = (tag, attrs, parent) => {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  };
  let tip;
  function tooltip() {
    if (!tip) { tip = document.createElement("div"); tip.className = "chart-tip"; document.body.appendChild(tip); }
    return tip;
  }
  function showTip(evt, html) {
    const t = tooltip();
    t.innerHTML = html; t.style.display = "block";
    const x = Math.min(evt.clientX + 14, window.innerWidth - t.offsetWidth - 8);
    const y = Math.max(8, evt.clientY - t.offsetHeight - 10);
    t.style.left = x + "px"; t.style.top = y + "px";
  }
  function hideTip() { if (tip) tip.style.display = "none"; }
  const nice = (max) => { const p = Math.pow(10, Math.floor(Math.log10(max || 1))); const m = max / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; };

  function frame(container, height) {
    container.innerHTML = "";
    const W = Math.max(320, container.clientWidth || 640), H = height || 260;
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, width: "100%", height: H, role: "img" }, container);
    svg.addEventListener("mouseleave", hideTip);
    return { svg, W, H, m: { l: 44, r: 16, t: 12, b: 28 } };
  }

  function axes(g, f, xs, xLabel, yMax, yFmt, yTicks) {
    const { W, H, m } = f;
    const ticks = yTicks || [0, yMax / 4, yMax / 2, (3 * yMax) / 4, yMax];
    for (const v of ticks) {
      const y = H - m.b - ((H - m.t - m.b) * v) / yMax;
      el("line", { x1: m.l, x2: W - m.r, y1: y, y2: y, class: "grid" }, g);
      el("text", { x: m.l - 6, y: y + 4, class: "axis", "text-anchor": "end" }, g).textContent = yFmt(v);
    }
    const step = Math.ceil(xs.length / 12);
    xs.forEach((x, i) => {
      if (i % step) return;
      el("text", { x: xLabel(i), y: H - 8, class: "axis", "text-anchor": "middle" }, g).textContent = x;
    });
  }

  /** Stacked bars. series: [{name, color, values[]}] aligned to xs. */
  function stackedBars(container, xs, series, opts = {}) {
    const f = frame(container, opts.height);
    const { svg, W, H, m } = f;
    const totals = xs.map((_, i) => series.reduce((a, s) => a + (s.values[i] || 0), 0));
    const yMax = nice(Math.max(...totals));
    const bw = (W - m.l - m.r) / xs.length;
    const xAt = (i) => m.l + bw * i + bw / 2;
    axes(svg, f, xs, xAt, yMax, (v) => Math.round(v));
    const ph = H - m.t - m.b;
    xs.forEach((x, i) => {
      let acc = 0;
      const g = el("g", {}, svg);
      series.forEach((s) => {
        const v = s.values[i] || 0;
        if (!v) return;
        const h = (ph * v) / yMax;
        const y = H - m.b - ((ph * (acc + v)) / yMax);
        el("rect", { x: m.l + bw * i + 1.5, y: y + 1, width: Math.max(1, bw - 3), height: Math.max(0, h - 2), rx: 2, fill: s.color }, g);
        acc += v;
      });
      const hit = el("rect", { x: m.l + bw * i, y: m.t, width: bw, height: ph, fill: "transparent" }, g);
      hit.addEventListener("mousemove", (e) => showTip(e, `<b>${opts.xName || ""} ${x}</b>` + series.slice().reverse().map((s) => s.values[i] ? `<div><i style="background:${s.color}"></i>${s.name}<span>${s.values[i]}</span></div>` : "").join("") + `<div class="tot">Total<span>${totals[i]}</span></div>`));
    });
  }

  /** Multi-line chart. series: [{name,color,values[] (null gaps)}]. */
  function lines(container, xs, series, opts = {}) {
    const f = frame(container, opts.height);
    const { svg, W, H, m } = f;
    m.r = 70;
    const all = series.flatMap((s) => s.values.filter((v) => v != null));
    const yMin = opts.yMin != null ? opts.yMin : 0, yMax = opts.yMax || nice(Math.max(...all));
    const ph = H - m.t - m.b;
    const xAt = (i) => m.l + ((W - m.l - m.r) * i) / Math.max(1, xs.length - 1);
    const yAt = (v) => H - m.b - (ph * (v - yMin)) / (yMax - yMin);
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((k) => yMin + k * (yMax - yMin));
    for (const v of ticks) {
      el("line", { x1: m.l, x2: W - m.r, y1: yAt(v), y2: yAt(v), class: "grid" }, svg);
      el("text", { x: m.l - 6, y: yAt(v) + 4, class: "axis", "text-anchor": "end" }, svg).textContent = (opts.yFmt || String)(v);
    }
    const step = Math.ceil(xs.length / 12);
    xs.forEach((x, i) => { if (!(i % step)) el("text", { x: xAt(i), y: H - 8, class: "axis", "text-anchor": "middle" }, svg).textContent = x; });
    const labels = [];
    series.forEach((s) => {
      let d = "", pen = false;
      s.values.forEach((v, i) => { if (v == null) { pen = false; return; } d += (pen ? "L" : "M") + xAt(i).toFixed(1) + " " + yAt(v).toFixed(1); pen = true; });
      el("path", { d, fill: "none", stroke: s.color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }, svg);
      const li = s.values.map((v, i) => (v != null ? i : -1)).filter((i) => i >= 0).pop();
      if (li != null) labels.push({ y: yAt(s.values[li]), x: xAt(li), name: s.name, color: s.color });
    });
    labels.sort((a, b) => a.y - b.y);
    for (let i = 1; i < labels.length; i++) if (labels[i].y - labels[i - 1].y < 13) labels[i].y = labels[i - 1].y + 13;
    labels.forEach((l) => {
      el("circle", { cx: l.x, cy: l.y, r: 3, fill: l.color }, svg);
      el("text", { x: W - m.r + 8, y: l.y + 4, class: "lbl" }, svg).textContent = l.name;
    });
    const cross = el("line", { y1: m.t, y2: H - m.b, class: "cross", visibility: "hidden" }, svg);
    const hit = el("rect", { x: m.l, y: m.t, width: W - m.l - m.r, height: ph, fill: "transparent" }, svg);
    hit.addEventListener("mousemove", (e) => {
      const r = svg.getBoundingClientRect();
      const px = ((e.clientX - r.left) / r.width) * W;
      const i = Math.max(0, Math.min(xs.length - 1, Math.round(((px - m.l) / (W - m.l - m.r)) * (xs.length - 1))));
      cross.setAttribute("x1", xAt(i)); cross.setAttribute("x2", xAt(i)); cross.setAttribute("visibility", "visible");
      showTip(e, `<b>${opts.xName || ""} ${xs[i]}</b>` + series.map((s) => s.values[i] != null ? `<div><i style="background:${s.color}"></i>${s.name}<span>${(opts.yFmt || String)(s.values[i])}</span></div>` : "").join(""));
    });
    hit.addEventListener("mouseleave", () => { cross.setAttribute("visibility", "hidden"); hideTip(); });
  }

  /** League-over-time chart for one player: league 1 at the top; dots sized by perf. */
  function leaguePath(container, points, opts = {}) {
    const f = frame(container, opts.height || 220);
    const { svg, W, H, m } = f;
    m.l = 70;
    const xs = points.map((p) => p.week);
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    const xAt = (w) => m.l + ((W - m.l - m.r) * (w - x0)) / Math.max(1, x1 - x0);
    const maxL = Math.max(6, ...points.map((p) => p.league));
    const yAt = (l) => m.t + ((H - m.t - m.b) * (l - 1 + 0.5)) / maxL;
    for (let l = 1; l <= maxL; l++) {
      el("line", { x1: m.l, x2: W - m.r, y1: yAt(l), y2: yAt(l), class: "grid" }, svg);
      el("text", { x: m.l - 8, y: yAt(l) + 4, class: "axis", "text-anchor": "end" }, svg).textContent = "League " + l;
    }
    const step = Math.ceil((x1 - x0 + 1) / 12);
    for (let w = x0; w <= x1; w += step) el("text", { x: xAt(w), y: H - 8, class: "axis", "text-anchor": "middle" }, svg).textContent = "W" + w;
    let d = "";
    points.forEach((p, i) => { d += (i ? "L" : "M") + xAt(p.week) + " " + yAt(p.league); });
    el("path", { d, fill: "none", stroke: "var(--text-3)", "stroke-width": 2, "stroke-dasharray": "3 4" }, svg);
    points.forEach((p) => {
      const c = el("circle", { cx: xAt(p.week), cy: yAt(p.league), r: 6, fill: `var(--l${Math.min(p.league, 7)})`, stroke: "var(--surface)", "stroke-width": 2 }, svg);
      const hit = el("circle", { cx: xAt(p.week), cy: yAt(p.league), r: 14, fill: "transparent" }, svg);
      hit.addEventListener("mousemove", (e) => showTip(e, p.tip));
      void c;
    });
  }

  window.RLCharts = { stackedBars, lines, leaguePath, hideTip, showTip };
})();
