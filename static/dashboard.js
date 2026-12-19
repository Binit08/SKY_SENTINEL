/* Server-owned patrol dashboard (strict CSP, zero innerHTML). */
const $ = (id) => document.getElementById(id);

const fmtTime = (seq) => {
  const s = Math.max(0, Number(seq) || 0);
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}`;
};

let missionId = null;
let runId = null;
let snapshot = null;
let pollTimer = null;
let filterRev = 0;

async function api(path, method = "GET", body = null) {
  const opts = { method, headers: {} };
  if (body !== null) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: `HTTP ${res.status}` }));
    throw new Error(err.detail || `Request failed (${res.status})`);
  }
  return res.json();
}

function clearError() {
  $("error").textContent = "";
}

function showError(err) {
  $("error").textContent = err.message || String(err);
}

function setStatusBadge(status) {
  const el = $("status");
  el.textContent = (status || "ready").toUpperCase();
  el.className = "badge " + (status === "running" ? "badge-ok" : status === "interrupted" ? "badge-crit" : "");
}

function paint() {
  const s = snapshot;
  const f = s?.latest_frame || null;
  const status = s?.status || "ready";
  const total =
    s?.total_frames ||
    ($("scenario").value === "outdoor-real-v1" ? 54 : $("scenario").value === "night-yard-v1" ? 40 : 25);

  $("clock").textContent = fmtTime(f ? f.seq : 0);
  setStatusBadge(status);
  $("desc").textContent = f ? f.description : "Waiting for first server-owned observation";

  const tel = s?.latest_telemetry;
  const batt = tel && tel.battery_pct !== null ? `${tel.battery_pct.toFixed(1)}%` : "—";
  const sig = tel ? (tel.signal_ok ? "OK" : "LOST") : "—";
  const alt = f ? `${f.altitude_m} m` : "—";
  const tid = f && f.raw_id !== null && f.raw_id !== undefined ? `#${f.raw_id}` : "—";
  const obs = ((s?.state?.observed_ms || 0) / 1000).toFixed(0);
  $("meta").textContent = f
    ? `Source: ${s.source_type} · Zone: ${f.zone} · Alt: ${alt} · Track: ${tid} · Batt: ${batt} · Link: ${sig} · Gate obs: ${obs} s`
    : "Simulated text frames · 1 Hz · Server-owned clock";

  const go = $("go");
  if (status === "running") go.textContent = "Pause";
  else if (status === "paused" || status === "interrupted") go.textContent = "Resume";
  else if (status === "complete") go.textContent = "Run again";
  else go.textContent = "Start patrol";

  $("scenario").disabled = status === "running";
  $("threshold").disabled = status === "running";
  $("strip-end").textContent = fmtTime(total - 1);

  const incidents = s?.incidents || [];
  $("incident-count").textContent = `${incidents.length} alert${incidents.length === 1 ? "" : "s"}`;
  renderIncidents(incidents);
}

function renderStrip(frames, total) {
  const bySeq = new Map();
  for (const f of frames) bySeq.set(f.seq, f.object);
  const nodes = [];
  for (let i = 0; i < total; i++) {
    const cell = document.createElement("i");
    const obj = bySeq.get(i);
    if (obj) cell.className = obj;
    cell.title = `${fmtTime(i)} · ${obj || "pending"}`;
    nodes.push(cell);
  }
  $("strip").replaceChildren(...nodes);
}

function renderIncidents(incidents) {
  const box = $("incidents");
  if (!incidents.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "No rule violations triggered yet.";
    box.replaceChildren(empty);
    return;
  }
  const nodes = incidents.map((inc) => {
    const card = document.createElement("div");
    card.className = "inc-card";

    const top = document.createElement("div");
    top.className = "row";

    const title = document.createElement("span");
    title.className = "inc-title";
    title.textContent = inc.title;

    const pill = document.createElement("span");
    pill.className = "badge " + (inc.severity === "critical" || inc.severity === "high" ? "badge-crit" : "");
    pill.textContent = `${inc.severity} · risk ${inc.risk_score}/100 · ${inc.status}`;
    top.append(title, pill);

    const cite = document.createElement("div");
    cite.className = "inc-cite";
    cite.textContent = inc.citation;

    card.append(top, cite);
    if (inc.uncertainty_notes) {
      const note = document.createElement("div");
      note.className = "inc-note";
      note.textContent = `Uncertainty: ${inc.uncertainty_notes}`;
      card.append(note);
    }
    return card;
  });
  box.replaceChildren(...nodes);
}

async function refreshFrames() {
  if (!runId) {
    renderStrip(
      [],
      $("scenario").value === "outdoor-real-v1" ? 54 : $("scenario").value === "night-yard-v1" ? 40 : 25
    );
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "Start a patrol to inspect committed observations.";
    $("log").replaceChildren(empty);
    return;
  }
  const rev = ++filterRev;
  const allFrames = await api(`/api/runs/${encodeURIComponent(runId)}/frames?limit=200`);
  if (rev !== filterRev) return;
  const total = snapshot?.total_frames || allFrames.length || 25;
  renderStrip(allFrames, total);

  const filter = $("filter").value;
  const rows = filter ? allFrames.filter((f) => f.object === filter) : allFrames;
  if (!rows.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "No matching observations committed.";
    $("log").replaceChildren(empty);
    return;
  }
  const nodes = rows
    .slice()
    .reverse()
    .map((f) => {
      const row = document.createElement("div");
      row.className = "log-row";
      const vals = [
        fmtTime(f.seq),
        f.zone,
        f.description,
        f.raw_id !== null && f.raw_id !== undefined ? `#${f.raw_id}` : "—",
      ];
      for (const v of vals) {
        const span = document.createElement("span");
        span.textContent = v;
        row.append(span);
      }
      return row;
    });
  $("log").replaceChildren(...nodes);
}

async function refreshSnapshot() {
  if (!runId) return;
  snapshot = await api(`/api/runs/${encodeURIComponent(runId)}/snapshot`);
  paint();
  await refreshFrames();
  if (snapshot.status !== "running" && pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    refreshSnapshot().catch(showError);
  }, 800);
}

async function createAndStart() {
  clearError();
  const scenario = $("scenario").value;
  const threshold = Number($("threshold").value);
  const created = await api("/api/missions", "POST", { scenario, threshold_s: threshold });
  missionId = created.mission_id;
  runId = created.run_id;
  snapshot = await api(`/api/missions/${encodeURIComponent(missionId)}/start`, "POST");
  paint();
  await refreshFrames();
  startPolling();
}

async function onGo() {
  clearError();
  try {
    if (!missionId || snapshot?.status === "complete") {
      await createAndStart();
    } else if (snapshot?.status === "running") {
      snapshot = await api(`/api/missions/${encodeURIComponent(missionId)}/pause`, "POST");
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      paint();
    } else {
      snapshot = await api(`/api/missions/${encodeURIComponent(missionId)}/resume`, "POST");
      paint();
      startPolling();
    }
  } catch (err) {
    showError(err);
  }
}

function onReset() {
  clearError();
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  missionId = null;
  runId = null;
  snapshot = null;
  paint();
  refreshFrames().catch(showError);
}

$("go").addEventListener("click", onGo);
$("reset").addEventListener("click", onReset);
$("filter").addEventListener("change", () => refreshFrames().catch(showError));
$("scenario").addEventListener("change", onReset);

async function init() {
  paint();
  await refreshFrames();
  const health = await api("/api/health").catch(() => null);
  if (health) {
    $("health").textContent = `engine ${health.engine_version} · db ${health.database} · ai ${health.ai_provider.status}`;
  }
}

init().catch(showError);
