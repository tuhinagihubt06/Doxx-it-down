/* ============================================================
   OSINT Privacy Scanner — script.js
   ============================================================ */
"use strict";

let pieChartInst = null, dayChartInst = null;
const trendInstances = {};   // keyed by canvas id — trendChart / dashTrendChart

const CHART_TOOLTIP = {
  backgroundColor: "#0f1623", borderColor: "#1c2a3a", borderWidth: 1,
  titleColor: "#c9d8e8", bodyColor: "#4a6080",
  titleFont: { family: "'JetBrains Mono', monospace", size: 11 },
  bodyFont:  { family: "'JetBrains Mono', monospace", size: 11 },
};
const MONO = "'JetBrains Mono', monospace";

/* ─────────────────────────────────────
   BATCH SCAN — sequential, one username
   at a time, live progress via SSE
───────────────────────────────────── */

function parseUsernames(raw) {
  return raw.split(/[,\n]+/).map(s => s.trim()).filter(Boolean);
}

async function runScan() {
  const input = document.getElementById("usernameInput");
  const raw   = input.value.trim();

  if (!raw) { setStatus("⚠  Enter at least one username.", "err"); input.focus(); return; }

  const usernames = [...new Set(parseUsernames(raw))];  // dedupe
  const btn   = document.getElementById("scanBtn");
  const sweep = document.getElementById("scanSweep");

  btn.disabled = true;
  btn.classList.add("scanning");
  document.getElementById("scanBtnText").textContent = "SCANNING…";
  sweep.classList.add("active");

  const logCard = document.getElementById("scanLogCard");
  const log     = document.getElementById("scanLog");
  log.innerHTML = "";
  logCard.style.display = "block";

  for (let i = 0; i < usernames.length; i++) {
    const uname = usernames[i];
    setStatus(`> Scanning ${i + 1}/${usernames.length}: ${uname}`, "");
    logLine(`── Starting scan for '${uname}' ──`, "summary");

    try {
      await scanOne(uname);
    } catch (e) {
      logLine(`✖  Error scanning '${uname}': ${e.message}`, "error");
    }
  }

  btn.disabled = false;
  btn.classList.remove("scanning");
  document.getElementById("scanBtnText").textContent = "SCAN";
  sweep.classList.remove("active");

  setStatus(`✔  Completed ${usernames.length} scan${usernames.length > 1 ? "s" : ""}.`, "ok");
  loadDashboard();
}

// Opens an SSE connection for one username, streams live log lines,
// and updates the full results panel the moment it's done.
//
// Backend contract (privacy_scanner.py / app.py):
//   "result" events carry status as a STRING: "found" | "not_found" | "unverifiable"
//   "done"   events carry score, max_possible (NOT max_score), and platforms[]
function scanOne(username) {
  return new Promise((resolve, reject) => {
    const es = new EventSource(`/api/scan-stream?username=${encodeURIComponent(username)}`);

    es.onmessage = (event) => {
      const msg = JSON.parse(event.data);

      if (msg.type === "checking") {
        logLine(`>  Checking '${username}' on ${msg.platform}…`, "checking");

      } else if (msg.type === "result") {
        let text, cls;
        if (msg.status === "found") {
          text = `✔  '${username}' confirmed on ${msg.platform}`;
          cls  = "found";
        } else if (msg.status === "not_found") {
          text = `✗  '${username}' not found on ${msg.platform}`;
          cls  = "missing";
        } else {
          // "unverifiable" — auth wall, timeout, rate limit, unexpected status
          text = `❔  ${msg.platform} could not be verified — ${msg.detail}`;
          cls  = "checking";
        }
        logLine(text, cls);

      } else if (msg.type === "done") {
        const uv = (msg.platforms || []).filter(p => p.status === "unverifiable").length;
        const uvNote = uv > 0 ? ` (${uv} platform${uv > 1 ? "s" : ""} unverifiable)` : "";
        logLine(`── '${username}' complete: ${msg.score}/${msg.max_possible} (${msg.risk})${uvNote} ──`, "summary");
        es.close();
        renderResults(msg);      // live update of gauge/list/charts as each username finishes
        resolve(msg);

      } else if (msg.type === "error") {
        logLine(`✖  ${msg.message}`, "error");
        es.close();
        reject(new Error(msg.message));
      }
    };

    es.onerror = () => {
      es.close();
      reject(new Error("Connection lost — is Flask running?"));
    };
  });
}

function logLine(text, cls) {
  const log  = document.getElementById("scanLog");
  const time = new Date().toLocaleTimeString([], { hour12: false });
  const div  = document.createElement("div");
  div.className = `scan-log-line ${cls}`;
  const timeSpan = document.createElement("span");
  timeSpan.className = "lg-time";
  timeSpan.textContent = `[${time}]`;
  const textSpan = document.createElement("span");
  textSpan.className = "lg-text";
  textSpan.textContent = text;
  div.append(timeSpan, textSpan);
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}

document.getElementById("usernameInput")
  .addEventListener("keydown", e => { if (e.key === "Enter") runScan(); });

/* ─────────────────────────────────────
   RENDER RESULTS
───────────────────────────────────── */
function renderResults(data) {
  const section     = document.getElementById("resultsSection");
  const firstReveal = section.style.display === "none" || !section.style.display;
  section.style.cssText = "display:flex; flex-direction:column; gap:24px;";

  const pct    = data.max_possible > 0 ? data.score / data.max_possible : 0;
  const pctStr = data.max_possible > 0 ? `${(pct * 100).toFixed(0)}%` : "N/A";
  const colMap = { High: "#ff3b5c", Moderate: "#fbbf24", Low: "#00ff88", Unknown: "#4a6080" };
  const col    = colMap[data.risk] || "#00d4ff";

  // ── Gauge ──
  animateGauge(pct);
  document.getElementById("gaugePct").textContent = pctStr;

  const riskCard = document.getElementById("riskIcon").closest(".risk-card");
  riskCard.className = "card risk-card";
  const clsMap = { High: "risk-high", Moderate: "risk-mod", Low: "risk-low", Unknown: "risk-unknown" };
  if (clsMap[data.risk]) riskCard.classList.add(clsMap[data.risk]);

  const icons = { High: "◉", Moderate: "◎", Low: "○", Unknown: "❔" };
  document.getElementById("riskIcon").textContent  = icons[data.risk] || "◉";
  document.getElementById("riskLevel").textContent = data.risk.toUpperCase();

  const found         = data.platforms.filter(p => p.status === "found").length;
  const unverifiable  = data.platforms.filter(p => p.status === "unverifiable").length;
  document.getElementById("riskTarget").textContent = `target: ${data.username}`;
  document.getElementById("riskFound").textContent  = unverifiable > 0
    ? `${found}/${data.platforms.length} confirmed · ${unverifiable} unverifiable`
    : `${found}/${data.platforms.length} platforms confirmed`;

  const fill = document.getElementById("gaugeFill");
  fill.style.stroke = col;
  const circ = 251.3;
  setTimeout(() => { fill.style.strokeDashoffset = circ * (1 - pct); }, 80);

  // ── Score card ──
  countUp("scoreNumber", 0, data.score, 1100);
  document.getElementById("scoreDenom").textContent = data.max_possible > 0 ? `/${data.max_possible}` : " (unverifiable)";
  document.getElementById("scorePct").textContent   = pctStr;
  document.getElementById("scoreBadge").textContent = data.risk.toUpperCase();

  document.getElementById("expBarPct").textContent = pctStr;
  const expFill = document.getElementById("expFill");
  expFill.style.background = col;
  setTimeout(() => { expFill.style.width = `${pct * 100}%`; }, 80);

  // ── Platform list — three honest states, no fabricated bars ──
  // NOTE: the markup exposes this container as id="platformBars" (see index.html,
  // "PLATFORM ANALYSIS" card) — not "platformList". Guarded so a missing/renamed
  // element degrades gracefully instead of throwing and killing the rest of render.
  const container = document.getElementById("platformBars");
  if (container) {
    container.innerHTML = "";
    data.platforms.forEach((p, i) => {
      let stateCls, icon;
      if (p.status === "found")           { stateCls = "found";        icon = "✅"; }
      else if (p.status === "not_found")  { stateCls = "not-found";    icon = "❌"; }
      else                                 { stateCls = "unverifiable"; icon = "❔"; }

      const row = document.createElement("div");
      row.className = `platform-line ${stateCls}`;
      row.innerHTML = `
        <div class="pl-left">
          <span class="pl-icon">${icon}</span>
          <span class="pl-name">${esc(p.platform)}</span>
        </div>
        <span class="pl-detail">${esc(p.detail)}</span>
      `;
      container.appendChild(row);
      setTimeout(() => row.classList.add("show"), 60 * i + 100);
    });
  } else {
    console.warn("renderResults: #platformBars not found in DOM — skipping platform list render.");
  }

  const footnote = document.getElementById("platformFootnote");
  if (footnote) {
    footnote.textContent = unverifiable > 0
      ? `Score is calculated only from the ${data.platforms.length - unverifiable} platform(s) that could be verified. Unverifiable results are excluded — never assumed either way.`
      : "";
  }

  // ── Recommendations ──
  const RECS = {
    High: [
      "Change your username to something unique and non-identifiable.",
      "Use different usernames on each platform to prevent cross-platform correlation.",
      "Remove personal information — real name, birthdate — from all profiles.",
      "Review and tighten privacy settings on every platform detected.",
      "Enable two-factor authentication on all accounts immediately.",
    ],
    Moderate: [
      "Review visibility settings on platforms where you were detected.",
      "Consider changing your username if it contains personal information.",
      "Check for linked accounts or shared data that could expose you further.",
      "Use a unique, strong password on each platform.",
    ],
    Low: [
      "Your exposure is low — maintain good security habits going forward.",
      "Use strong, unique passwords for each account.",
      "Enable two-factor authentication wherever available.",
      "Periodically audit your profiles for any sensitive information.",
    ],
    Unknown: [
      "Every platform check was blocked or inconclusive this run — this is a lack of signal, not a lack of risk.",
      "Try scanning again later; several platforms rate-limit or auth-wall automated checks.",
      "In the meantime, follow general good practice: unique passwords and 2FA everywhere.",
    ],
  };
  document.getElementById("recsList").innerHTML = (RECS[data.risk] || []).map(r => `
    <div class="rec-item">
      <span class="rec-arrow">→</span>
      <span class="rec-text">${esc(r)}</span>
    </div>
  `).join("");

  // ── Charts tied to this results panel ──
  refreshAllCharts();
  loadDayChart();

  if (firstReveal) section.scrollIntoView({ behavior: "smooth", block: "start" });
}

/* ─────────────────────────────────────
   GAUGE NEEDLE ANIMATION
───────────────────────────────────── */
function animateGauge(pct) {
  const needle   = document.getElementById("gaugeNeedle");
  const target   = -90 + pct * 180;   // final angle, -90 (low) to +90 (high)
  const start    = performance.now();
  const duration = 1300;

  function step(now) {
    const t    = Math.min((now - start) / duration, 1);
    const ease = 1 - Math.pow(1 - t, 3);
    const angle = -90 + (target + 90) * ease;
    needle.setAttribute("transform", `rotate(${angle}, 100, 100)`);
    if (t < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

/* ─────────────────────────────────────
   ZONE BARS (LOW / MODERATE / HIGH)
───────────────────────────────────── */
function setZoneBars(low, mod, high) {
  const total = low + mod + high || 1;
  setTimeout(() => {
    document.getElementById("zLow").style.width  = `${(low  / total) * 100}%`;
    document.getElementById("zMod").style.width  = `${(mod  / total) * 100}%`;
    document.getElementById("zHigh").style.width = `${(high / total) * 100}%`;
  }, 200);
  document.getElementById("zLowVal").textContent  = low;
  document.getElementById("zModVal").textContent  = mod;
  document.getElementById("zHighVal").textContent = high;
}

/* ─────────────────────────────────────
   PIE + DAY CHARTS
───────────────────────────────────── */
// Single source of truth for one snapshot of /api/stats — feeds the pie
// chart, both trend charts, and the stat cards so they never disagree.
async function fetchStats() {
  const res = await fetch("/api/stats");
  return res.json();
}

async function refreshAllCharts() {
  try {
    const data = await fetchStats();
    renderPieChart(data);
    buildTrendChart("dashTrendChart", data.trend || []);
    applyStatCards(data);
  } catch (e) { console.error("Chart refresh error:", e); }
}

function renderPieChart(data) {
  const bd = {};
  (data.risk_breakdown || []).forEach(r => { bd[r.risk] = r.count; });

  const labels = ["High", "Moderate", "Low"];
  const values = [bd["High"] || 0, bd["Moderate"] || 0, bd["Low"] || 0];
  const colors = ["#ff3b5c", "#fbbf24", "#00ff88"];

  if (pieChartInst) pieChartInst.destroy();
  pieChartInst = new Chart(document.getElementById("pieChart").getContext("2d"), {
    type: "doughnut",
    data: { labels, datasets: [{
      data: values,
      backgroundColor: colors.map(c => c + "28"),
      borderColor: colors, borderWidth: 2,
      hoverBackgroundColor: colors.map(c => c + "55"),
    }]},
    options: {
      responsive: true, maintainAspectRatio: false, cutout: "70%",
      animation: { duration: 900, easing: "easeOutQuart" },
      plugins: { legend: { display: false }, tooltip: { ...CHART_TOOLTIP } },
    }
  });

  const leg = document.getElementById("pieLegend");
  leg.innerHTML = labels.map((l, i) => `
    <div class="pie-leg-item">
      <div class="pie-leg-dot" style="background:${colors[i]}"></div>
      <span>${l} ${values[i]}</span>
    </div>
  `).join("");
}

function applyStatCards(data) {
  const bd = {};
  (data.risk_breakdown || []).forEach(r => { bd[r.risk] = r.count; });
  document.getElementById("statTotal").textContent = data.total_scans || 0;
  document.getElementById("statHigh").textContent  = bd["High"]     || 0;
  document.getElementById("statMod").textContent   = bd["Moderate"] || 0;
  document.getElementById("statLow").textContent   = bd["Low"]      || 0;
  setZoneBars(bd["Low"] || 0, bd["Moderate"] || 0, bd["High"] || 0);
}

async function loadDayChart() {
  try {
    const res  = await fetch("/api/scans-per-day");
    const rows = await res.json();

    const order    = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
    const countMap = {};
    rows.forEach(r => { countMap[r.day] = r.count; });
    const values = order.map(d => countMap[d] || 0);
    const max    = Math.max(...values, 1);

    if (dayChartInst) dayChartInst.destroy();
    dayChartInst = new Chart(document.getElementById("dayChart").getContext("2d"), {
      type: "bar",
      data: { labels: order, datasets: [{
        data: values,
        backgroundColor: values.map(v =>
          v >= max * 0.66 ? "rgba(255,59,92,.5)" : v >= max * 0.33 ? "rgba(251,191,36,.5)" : "rgba(0,255,136,.5)"),
        borderColor: values.map(v =>
          v >= max * 0.66 ? "#ff3b5c" : v >= max * 0.33 ? "#fbbf24" : "#00ff88"),
        borderWidth: 1, borderRadius: 4,
      }]},
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { ...CHART_TOOLTIP } },
        scales: {
          x: { ticks: { color: "#4a6080", font: { family: MONO, size: 10 } }, grid: { color: "rgba(28,42,58,.6)" } },
          y: { ticks: { color: "#4a6080", font: { family: MONO, size: 10 }, precision: 0 }, grid: { color: "rgba(28,42,58,.6)" }, beginAtZero: true },
        }
      }
    });
  } catch (e) { console.error("Day chart error:", e); }
}

/* ─────────────────────────────────────
   TREND CHART — shared by both the
   scan-results card and the persistent
   dashboard card
───────────────────────────────────── */
function buildTrendChart(canvasId, trend) {
  const ctx = document.getElementById(canvasId);
  if (!ctx) return;   // canvas not in DOM (e.g. results section not built yet)

  if (trendInstances[canvasId]) trendInstances[canvasId].destroy();

  // No scans yet — leave a clean empty axis instead of a dead-looking blank box
  if (!trend.length) {
    trendInstances[canvasId] = new Chart(ctx.getContext("2d"), {
      type: "line",
      data: { labels: ["No data yet"], datasets: [{ data: [0], borderColor: "#1c2a3a", pointRadius: 0 }] },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { enabled: false } },
        scales: {
          x: { ticks: { color: "#4a6080", font: { family: MONO, size: 10 } }, grid: { display: false } },
          y: { display: false, beginAtZero: true },
        }
      }
    });
    return;
  }

  const labels = trend.map(r => r.timestamp.slice(5, 16));
  const values = trend.map(r => r.score);

  trendInstances[canvasId] = new Chart(ctx.getContext("2d"), {
    type: "line",
    data: { labels, datasets: [{
      data: values,
      borderColor: "#00d4ff",
      backgroundColor: "rgba(0,212,255,.06)",
      borderWidth: 2,
      pointBackgroundColor: "#00d4ff",
      pointRadius: 3,
      tension: 0.4,
      fill: true,
    }]},
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { ...CHART_TOOLTIP } },
      scales: {
        x: { ticks: { color: "#4a6080", font: { family: MONO, size: 9 }, maxRotation: 30 }, grid: { color: "rgba(28,42,58,.5)" } },
        y: { ticks: { color: "#4a6080", font: { family: MONO, size: 10 }, precision: 0 }, grid: { color: "rgba(28,42,58,.5)" }, beginAtZero: true },
      }
    }
  });
}

/* ─────────────────────────────────────
   DASHBOARD
───────────────────────────────────── */
async function loadDashboard() {
  try {
    const data = await fetchStats();
    const bd   = {};
    (data.risk_breakdown || []).forEach(r => { bd[r.risk] = r.count; });

    document.getElementById("dbTotal").textContent = data.total_scans ?? "—";
    document.getElementById("dbHigh").textContent  = bd["High"]     ?? 0;
    document.getElementById("dbMod").textContent   = bd["Moderate"] ?? 0;
    document.getElementById("dbLow").textContent   = bd["Low"]      ?? 0;
    document.getElementById("dbTop").textContent   = data.most_scanned?.username ?? "—";

    buildTrendChart("dashTrendChart", data.trend || []);
  } catch (e) { console.error("Dashboard error:", e); }

  loadHistory();
}

/* ─────────────────────────────────────
   HISTORY TABLE
───────────────────────────────────── */
async function loadHistory(username = null) {
  try {
    const url = username
      ? `/api/search?username=${encodeURIComponent(username)}`
      : "/api/history?limit=10";
    const res  = await fetch(url);
    const rows = await res.json();
    renderTable(Array.isArray(rows) ? rows : []);
  } catch (e) { console.error("History error:", e); }
}

async function searchHistory() {
  const q = document.getElementById("historySearch").value.trim();
  await loadHistory(q || null);
}
document.getElementById("historySearch")
  .addEventListener("keydown", e => { if (e.key === "Enter") searchHistory(); });

function renderTable(rows) {
  const tbody = document.getElementById("historyBody");
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="4" class="table-empty">No records found.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows.map(r => `
    <tr>
      <td>${esc(r.username)}</td>
      <td>${r.score}</td>
      <td><span class="rbadge ${esc(r.risk)}">${esc(r.risk)}</span></td>
      <td>${esc(r.timestamp)}</td>
    </tr>
  `).join("");
}

/* ─────────────────────────────────────
   UTILITIES
───────────────────────────────────── */
function setStatus(msg, type = "") {
  const el = document.getElementById("statusBar");
  el.textContent = msg;
  el.className   = `status-bar ${type}`.trim();
}

function countUp(id, from, to, duration) {
  const el    = document.getElementById(id);
  const start = performance.now();
  function step(now) {
    const t = Math.min((now - start) / duration, 1);
    el.textContent = Math.round(from + (to - from) * (1 - Math.pow(1 - t, 3)));
    if (t < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

function esc(str) {
  return String(str)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/* ─────────────────────────────────────
   INIT
───────────────────────────────────── */
document.addEventListener("DOMContentLoaded", loadDashboard);