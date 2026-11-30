"use strict";

const COLORS = ["var(--c1)", "var(--c2)", "var(--c3)", "var(--c4)"];
const $ = (id) => document.getElementById(id);
const usd = (x) => (x < 0 ? "-$" : "$") + Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v;
    else e.setAttribute(k, v);
  }
  for (const kid of kids) e.append(kid);
  return e; // text goes through textContent/append only: no innerHTML with data
}

async function load() {
  // Published site: ONLY real shadow-mode data (data/arbitrage-shadow.json). The synthetic demo file is used on
  // localhost only, so a visitor never mistakes demo numbers for real ones.
  const local = ["localhost", "127.0.0.1", ""].includes(location.hostname);
  for (const url of local ? ["data/live.json", "data/arbitrage-shadow.json", "data/sample.json"] : ["data/arbitrage-shadow.json"]) {
    try {
      const r = await fetch(url, { cache: "no-store" });
      if (r.ok) return r.json();
    } catch (_) { /* try next */ }
  }
  throw new Error(local
    ? "Could not load any data file. Serve this folder over HTTP (e.g. `npx serve dashboard`); opening index.html directly from disk is blocked by the browser."
    : "No arbitrage shadow-mode data published yet (module 1). It appears here after `npm run export-dashboard -- --source rpc` has run and its output has been pushed.");
}

function renderStatus(d) {
  const s = $("status");
  s.replaceChildren(
    el("span", { class: "pill ok" }, d.status.dryRun ? "● DRY-RUN (no real transactions)" : "● LIVE"),
    el("span", { class: "pill " + (d.status.paused ? "bad" : "ok") }, d.status.paused ? "Auto-paused by risk engine" : "Risk engine: active"),
    el("span", { class: "pill" }, `Module 1 data: ${d.meta.dataSource}`),
  );
  const real = d.meta.dataSource !== "synthetic";
  const tag = $("m1-tag");
  tag.textContent = real ? "real on-chain data · shadow mode" : "synthetic demo data";
  if (real) tag.classList.add("real");
  const b = $("banner");
  b.hidden = false;
  b.replaceChildren(d.meta.dataSource === "synthetic"
    ? el("div", {}, el("strong", {}, "Module 1 (arbitrage) shows synthetic demo data. "), d.meta.note + " Module 2 (liquidation monitor) is separate and uses real on-chain reads.")
    : el("div", {}, el("strong", {}, "Shadow mode: real on-chain data, nothing is sent. "), d.meta.note));
}

// Plain-language reading of the arbitrage shadow data. Every number is computed here from the data file.
function renderInsights(d) {
  const box = $("m1-insights");
  if (d.meta.dataSource === "synthetic") { box.hidden = true; return; }
  const total = d.strategies.reduce((a, s) => a + s.routesEvaluated, 0);
  const prof = d.strategies.reduce((a, s) => a + s.profitableBeforeRisk, 0);
  const passed = d.trades.simulatedSucceeded;
  const ranked = d.strategies.filter((s) => s.bestNetProfitUsd !== null).sort((a, b) => b.bestNetProfitUsd - a.bestNetProfitUsd);
  const routes = [...new Set(d.recentOpportunities.map((o) => o.route))];
  const ul = el("ul", {});
  ul.append(el("li", {}, `${total.toLocaleString("en-US")} real routes were priced over ${d.status.cyclesRun.toLocaleString("en-US")} cycles. ${prof} of them (${total ? ((prof / total) * 100).toFixed(3) : 0}%) looked profitable on the quote before risk checks, ${passed} passed the risk limits, and 0 were executed.`));
  if (routes.length) ul.append(el("li", {}, `The candidates in the table below all come from ${routes.length === 1 ? "one route" : routes.length + " routes"}: ${routes.join(" ; ")}.`));
  if (ranked.length) {
    const positive = ranked.filter((s) => s.bestNetProfitUsd > 0).map((s) => s.name);
    const rest = ranked.filter((s) => s.bestNetProfitUsd <= 0).map((s) => s.name);
    ul.append(el("li", {}, "Best net result seen per strategy: " + ranked.map((s) => `${s.name} ${usd(s.bestNetProfitUsd)}`).join(", ") + "." +
      (positive.length ? ` Only ${positive.join(" and ")} ever went above zero${rest.length ? `; ${rest.join(" and ")} never did` : ""}.` : " No strategy ever went above zero.")));
  }
  ul.append(el("li", {}, "A quote is not a fill: no competing bots, latency or price movement after the quote are modelled, so these are measurements, not earnings."));
  box.hidden = false;
  box.replaceChildren(el("div", {}, el("strong", {}, "What this shows: "), ul));
}

function renderKpis(d) {
  const real = d.meta.dataSource !== "synthetic";
  const found = d.strategies.reduce((a, s) => a + s.profitableBeforeRisk, 0);
  const net = d.strategies.reduce((a, s) => a + s.estimatedNetProfitUsd, 0);
  const tiles = [
    ["Opportunities found", found, "profitable before risk checks"],
    ["Simulated trades", d.trades.simulated, real ? "quote-only: the price said profitable, nothing was executed" : `${d.trades.simulatedSucceeded} ok · ${d.trades.simulatedFailed} failed`],
    ["Executed trades", d.trades.executed, "this version cannot send transactions"],
    ["Gas actually spent", usd(d.gas.gasActuallySpentUsd), `est. for simulated: ${usd(d.gas.estimatedGasOfSimulatedTradesUsd)}`],
    ["Est. net profit", usd(net), real ? "sum of single-quote snapshots, not realised" : "simulated, not realised"],
  ];
  $("kpis").replaceChildren(...tiles.map(([label, value, note]) =>
    el("div", { class: "kpi" }, el("div", { class: "label" }, label), el("div", { class: "value" }, String(value)), el("div", { class: "note" }, note))));
}

function renderStrategies(d) {
  const body = document.querySelector("#strategies tbody");
  body.replaceChildren(...d.strategies.map((s) => {
    const cls = s.estimatedNetProfitUsd > 0 ? "n pos" : "n";
    return el("tr", {},
      el("td", {}, s.name),
      el("td", {}, el("span", { class: "tag" }, !s.enabled ? "disabled" : s.routesEvaluated === 0 ? "enabled · no data" : "enabled")),
      el("td", { class: "n" }, s.routesEvaluated.toLocaleString("en-US")),
      el("td", { class: "n" }, String(s.profitableBeforeRisk)),
      el("td", { class: "n" }, String(s.rejectedByRisk)),
      el("td", { class: "n" }, String(s.simulatedOk)),
      el("td", { class: "n" }, String(s.simulatedRevert)),
      el("td", { class: cls }, usd(s.estimatedNetProfitUsd)));
  }));
}

function renderOpps(d) {
  const body = document.querySelector("#opps tbody");
  if (!d.recentOpportunities.length) {
    body.replaceChildren(el("tr", {}, el("td", { colspan: "6", class: "empty" }, "No opportunities recorded yet.")));
    return;
  }
  body.replaceChildren(...d.recentOpportunities.map((o) =>
    el("tr", {},
      el("td", {}, String(o.cycle)),
      el("td", {}, o.strategy),
      el("td", { title: o.route }, o.route.length > 56 ? o.route.slice(0, 55) + "…" : o.route),
      el("td", { class: "n" }, "$" + o.amountInUsd.toLocaleString("en-US")),
      el("td", { class: "n " + (o.netProfitUsd >= 0 ? "pos" : "neg") }, usd(o.netProfitUsd)),
      el("td", {}, el("span", { class: "tag " + o.status, title: o.reason || "" }, o.status.replace("_", " "))))));
}

const SVG = "http://www.w3.org/2000/svg";
function svg(tag, attrs = {}, text) {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

function renderChart(d) {
  const pts = d.series;
  // a strategy with no value at any point (it priced no route) is left out of the chart instead of drawn as $0
  const names = d.strategies.map((s) => s.name).filter((n) => pts.some((p) => p.cumNetUsd[n] !== null && p.cumNetUsd[n] !== undefined));
  const box = $("chart");
  if (!pts.length) { box.replaceChildren(el("div", { class: "empty" }, "No data.")); return; }
  const W = 720, H = 280, L = 52, R = 16, T = 12, B = 28;
  const vals = pts.flatMap((p) => names.map((n) => p.cumNetUsd[n] ?? 0));
  const max = Math.max(1, ...vals), min = Math.min(0, ...vals);
  const x = (i) => L + (i / Math.max(1, pts.length - 1)) * (W - L - R);
  const y = (v) => T + (1 - (v - min) / (max - min)) * (H - T - B);
  const s = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-labelledby": "ct cd" });
  const label = d.meta.seriesLabel || "Cumulative estimated net profit per strategy";
  $("chart-h").textContent = label;
  if (d.meta.seriesHint) $("chart-hint").textContent = d.meta.seriesHint;
  s.append(svg("title", { id: "ct" }, label),
           svg("desc", { id: "cd" }, "Line chart over scan cycles; values are simulated estimates."));
  for (let i = 0; i <= 4; i++) {
    const v = min + ((max - min) * i) / 4;
    s.append(svg("line", { class: "grid", x1: L, x2: W - R, y1: y(v), y2: y(v) }),
             svg("text", { x: L - 6, y: y(v) + 4, "text-anchor": "end" }, "$" + v.toFixed(v >= 10 ? 0 : 1)));
  }
  s.append(svg("text", { x: L, y: H - 6 }, `cycle ${pts[0].cycle}`),
           svg("text", { x: W - R, y: H - 6, "text-anchor": "end" }, `cycle ${pts[pts.length - 1].cycle}`));
  names.forEach((n, k) => {
    const path = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.cumNetUsd[n] ?? 0).toFixed(1)}`).join(" ");
    s.append(svg("path", { d: path, fill: "none", stroke: COLORS[k % COLORS.length], "stroke-width": 2, "stroke-linejoin": "round" }));
  });
  box.replaceChildren(s);
  $("legend").replaceChildren(...names.map((n, k) => {
    const i = el("i"); i.style.background = COLORS[k % COLORS.length];
    return el("li", {}, i, n);
  }));
}

function renderCaveats(d) {
  const box = $("caveats");
  const items = d.meta.caveats || [];
  box.hidden = items.length === 0;
  const ul = el("ul", {});
  items.forEach((t) => ul.append(el("li", {}, t)));
  box.replaceChildren(el("div", {}, el("strong", {}, "Read before interpreting: "), ul));
}

function renderMeta(d) {
  $("meta").textContent = `Generated ${new Date(d.meta.generatedAt).toLocaleString()} · ${d.status.cyclesRun} scan cycles${d.meta.seed !== undefined ? ` · seed ${d.meta.seed}` : ""}`;
}

async function loadShadow() {
  try {
    const r = await fetch("data/shadow.json", { cache: "no-store" });
    return r.ok ? await r.json() : null;
  } catch (_) { return null; }
}

function renderShadow(sh) {
  if (!sh) { $("shadow-empty").hidden = false; return; }
  const m = sh.meta, last = sh.latest;
  $("shadow-body").hidden = false;
  const tiles = [
    ["Observed", `${m.hoursObserved} h`, `${m.cycles} cycles · ${m.accountsWatched} accounts watched` + (m.spanHours > m.hoursObserved + 0.5 ? ` · monitor was off for part of a ${m.spanHours} h span` : "")],
    ["Cycles with a liquidatable account", m.cyclesWithLiquidatable, "health factor below 1"],
    ["Dry-run 'would attempt'", m.cyclesWithWouldAttempt, "passed the same risk limits as module 1"],
    ["Est. gross bonus if all won", usd(m.estimatedGrossBonusUsdIfAllWon), "ESTIMATE, not earnings: ignores swap cost and competition"],
    ["Executed transactions", 0, "this tool has no wallet"],
  ];
  $("shadow-kpis").replaceChildren(...tiles.map(([label, value, note]) =>
    el("div", { class: "kpi" }, el("div", { class: "label" }, label), el("div", { class: "value" }, String(value)), el("div", { class: "note" }, note))));

  // Plain-language reading, computed from the plotted series (which keeps every point where an account got close).
  {
    const hfs = sh.series.map((p) => p.minHf).filter((x) => typeof x === "number");
    const lowest = hfs.length ? Math.min(...hfs) : null;
    const peakWatch = Math.max(0, ...sh.series.map((p) => p.watch));
    const peakRisk = Math.max(0, ...sh.series.map((p) => p.atRisk));
    const parts = [];
    if (lowest !== null) parts.push(`Closest approach in the plotted series: health factor ${lowest.toFixed(4)} (liquidation starts below 1.0000, so about ${((lowest - 1) * 100).toFixed(1)}% above it).`);
    parts.push(`At most ${peakWatch} accounts were in the watch band (below 1.10) and ${peakRisk} in the at-risk band (below 1.02) at the same time.`);
    parts.push(m.cyclesWithLiquidatable === 0 ? "No watched account became liquidatable in this period: that is the real result, not a gap in the data." : `${m.cyclesWithLiquidatable} cycles had a liquidatable account.`);
    $("shadow-insight").textContent = parts.join(" ");
  }

  const pts = sh.series, box = $("shadow-chart");
  if (pts.length < 2) {
    box.replaceChildren(el("div", { class: "empty" }, "Need at least 2 cycles to draw a chart."));
  } else {
    const lines = [["liquidatable", "Liquidatable (hf < 1)", 3], ["atRisk", "At risk (hf < 1.02)", 1], ["watch", "Watch (hf < 1.10)", 2]];
    const W = 720, H = 220, L = 40, R = 16, T = 12, B = 28;
    const max = Math.max(1, ...pts.flatMap((p) => lines.map(([k]) => p[k])));
    const x = (i) => L + (i / (pts.length - 1)) * (W - L - R);
    const y = (v) => T + (1 - v / max) * (H - T - B);
    const s = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-labelledby": "sht shd" });
    s.append(svg("title", { id: "sht" }, "Accounts near liquidation over time"), svg("desc", { id: "shd" }, "Counts of watched accounts per risk band at each recorded cycle."));
    for (let i = 0; i <= 4; i++) {
      const v = (max * i) / 4;
      s.append(svg("line", { class: "grid", x1: L, x2: W - R, y1: y(v), y2: y(v) }), svg("text", { x: L - 6, y: y(v) + 4, "text-anchor": "end" }, String(Math.round(v))));
    }
    s.append(svg("text", { x: L, y: H - 6 }, new Date(pts[0].t).toLocaleString()), svg("text", { x: W - R, y: H - 6, "text-anchor": "end" }, new Date(pts[pts.length - 1].t).toLocaleString()));
    for (const [k, , ci] of lines) {
      const path = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join(" ");
      s.append(svg("path", { d: path, fill: "none", stroke: COLORS[ci], "stroke-width": 2, "stroke-linejoin": "round" }));
    }
    box.replaceChildren(s);
    $("shadow-legend").replaceChildren(...lines.map(([, label, ci]) => { const i = el("i"); i.style.background = COLORS[ci]; return el("li", {}, i, label); }));
  }

  const body = document.querySelector("#shadow-rows tbody");
  const rows = last ? last.rows.slice(0, 10) : [];
  if (!rows.length) body.replaceChildren(el("tr", {}, el("td", { colspan: "6", class: "empty" }, "No account was in a risk band at the last cycle.")));
  else body.replaceChildren(...rows.map((r) => {
    const a = r.assets;
    const detail = a && a.debtSymbol ? `${a.debtSymbol} / ${a.collateralSymbol || "?"} / ${a.lender || "no lender"}` : "";
    const dec = r.estimate ? (r.estimate.decision === "would_attempt" ? "would attempt" : "reject: " + (r.estimate.reason || "")) : "";
    return el("tr", {}, el("td", {}, r.band.replace("_", " ")), el("td", { class: "n" }, r.hf.toFixed(4)), el("td", { class: "n" }, "$" + Math.round(r.debtUsd).toLocaleString("en-US")),
      el("td", { title: r.user }, r.user.slice(0, 6) + "…" + r.user.slice(-4)), el("td", {}, detail), el("td", {}, dec));
  }));

  const ul = el("ul", {});
  (m.caveats || []).forEach((t) => ul.append(el("li", {}, t)));
  $("shadow-caveats").replaceChildren(el("div", {}, el("strong", {}, "Read before interpreting: "), ul,
    el("div", {}, `Source: ${m.dataSource}. Generated ${new Date(m.generatedAt).toLocaleString()}.`)));
}

// ---------------------------------------------------------------- measured studies (parsed from docs/reports)
const num = (t) => Number(String(t).replace(/[$,%\s]/g, "").replace(/^-$/, "NaN"));
const looksNumeric = (t) => /^[-+]?\$?-?[\d,]+(\.\d+)?%?$/.test(String(t).trim());

function studyTable(t) {
  const wrap = el("div", { class: "scroll" });
  const table = el("table", {});
  table.append(el("thead", {}, el("tr", {}, ...t.columns.map((c, i) => el("th", { class: i > 0 && t.rows.some((r) => looksNumeric(r[i] || "")) ? "n" : "" }, c)))));
  table.append(el("tbody", {}, ...t.rows.map((r) => el("tr", {}, ...t.columns.map((_, i) => el("td", { class: i > 0 && looksNumeric(r[i] || "") ? "n" : "" }, r[i] ?? ""))))));
  wrap.append(table);
  return wrap;
}

function renderStudyBlocks(blocks) {
  const out = [];
  for (const b of blocks) {
    if (b.type === "heading") out.push(el("h" + Math.min(5, b.level + 2), {}, b.text));
    else if (b.type === "text") out.push(el("p", { class: "study-text" }, b.text));
    else if (b.type === "list") out.push(el("ul", { class: "study-list" }, ...b.items.map((t) => el("li", {}, t))));
    else if (b.type === "table") out.push(studyTable(b));
  }
  return out;
}

function barChart(boxId, labels, values, color) {
  const W = 720, H = 220, L = 52, R = 12, T = 12, B = 30;
  const max = Math.max(1, ...values);
  const bw = (W - L - R) / values.length;
  const y = (v) => T + (1 - v / max) * (H - T - B);
  const s = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Bar chart" });
  for (let i = 0; i <= 4; i++) {
    const v = (max * i) / 4;
    s.append(svg("line", { class: "grid", x1: L, x2: W - R, y1: y(v), y2: y(v) }), svg("text", { x: L - 6, y: y(v) + 4, "text-anchor": "end" }, "$" + Math.round(v).toLocaleString("en-US")));
  }
  values.forEach((v, i) => {
    const r = svg("rect", { x: L + i * bw + 1, y: y(v), width: Math.max(1, bw - 2), height: Math.max(0, H - B - y(v)), fill: color });
    r.append(svg("title", {}, `${labels[i]}: $${Math.round(v).toLocaleString("en-US")}`));
    s.append(r);
  });
  s.append(svg("text", { x: L, y: H - 8 }, labels[0]), svg("text", { x: W - R, y: H - 8, "text-anchor": "end" }, labels[labels.length - 1]));
  $(boxId).replaceChildren(s);
}

function renderStudies(d) {
  if (!d || !d.studies || !d.studies.length) { $("studies-empty").hidden = false; return; }
  // headline numbers are sums of the per-day table of the 30-day liquidation report (computed here, labelled as such)
  const liq = d.studies.find((s) => s.id === "liq-30d");
  const perDay = liq && liq.blocks.find((b) => b.type === "table" && b.columns[0] === "Day" && b.columns.includes("Gross bonus total (USD)"));
  if (perDay) {
    const ci = perDay.columns.indexOf("Liquidations"), gi = perDay.columns.indexOf("Gross bonus total (USD)");
    const labels = perDay.rows.map((r) => r[0]);
    const gross = perDay.rows.map((r) => num(r[gi]) || 0);
    const n = perDay.rows.reduce((a, r) => a + (num(r[ci]) || 0), 0);
    const total = gross.reduce((a, b) => a + b, 0);
    const top7 = [...gross].sort((a, b) => b - a).slice(0, 7).reduce((a, b) => a + b, 0);
    const speed = liq.blocks.find((b) => b.type === "table" && b.columns[0] === "Measure");
    const sameBlock = speed && speed.rows.find((x) => x[0].startsWith("Same block"));
    const tiles = [
      ["Liquidations, 30 days", n.toLocaleString("en-US"), "sum of the per-day table"],
      ["Gross bonus, whole market", usd(total), "all liquidators together, before swap cost, gas and fees"],
      ["Share in the 7 best days", Math.round((top7 / total) * 100) + "%", "the prize comes in bursts"],
      ["Taken in the same block", sameBlock ? sameBlock[1] : "n/a", "of the sampled liquidations (see the speed table)"],
    ];
    $("studies-kpis").hidden = false;
    $("studies-kpis").replaceChildren(...tiles.map(([label, value, note]) => el("div", { class: "kpi" }, el("div", { class: "label" }, label), el("div", { class: "value" }, String(value)), el("div", { class: "note" }, note))));
    $("studies-chart-wrap").hidden = false;
    $("studies-chart-h").textContent = "Gross liquidation bonus per day, all liquidators (USD, Aave V3 on Arbitrum)";
    barChart("studies-chart", labels, gross, "var(--c2)");
  }
  const groups = [["liquidation", "Liquidation module"], ["arbitrage", "Arbitrage module"]];
  $("studies-body").replaceChildren(...groups.flatMap(([mod, title]) => {
    const list = d.studies.filter((s) => s.module === mod);
    if (!list.length) return [];
    return [el("h3", {}, title), ...list.map((s) => {
      const det = el("details", { class: "study" });
      det.append(el("summary", {}, s.label), el("div", { class: "study-body" }, ...renderStudyBlocks(s.blocks), el("p", { class: "hint" }, `Source file: docs/reports/${s.source}`)));
      return det;
    })];
  }));
}

async function loadStudies() {
  try {
    const r = await fetch("data/studies.json", { cache: "no-store" });
    return r.ok ? await r.json() : null;
  } catch (_) { return null; }
}
loadStudies().then(renderStudies);

loadShadow().then(renderShadow);

load().then((d) => {
  renderStatus(d); renderInsights(d); renderKpis(d); renderStrategies(d); renderChart(d); renderCaveats(d); renderOpps(d); renderMeta(d);
}).catch((e) => {
  const box = $("error");
  box.hidden = false;
  box.replaceChildren(el("div", {}, e.message));
});
