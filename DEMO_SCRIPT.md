# SkySentinel AI — Voiced Demo Walkthrough Script (6:30 total)

> **CRITICAL PDF RULE:** Must be recorded **in your own voice** (5–8 minutes). A video without voiceover will be rejected. Split: **~80% Demo (~5:10)** + **~20% Process (~1:20)**.

---

## 0:00 – 0:30 · Hook & Problem (Demo)
- Show `/dashboard` (clean dark aerospace Command Center).
- **Say:** *"This is SkySentinel AI, my drone security analyst prototype for the FlytBase assignment. Instead of flooding operators with raw per-frame alerts, it tracks activity across time, survives tracker ID switches and brief feed gaps, raises deterministic alerts with risk scores and recommendations, and grounds every claim in frame citations."*

## 0:30 – 1:45 · Launch `night-yard-v1` & Spatial Monitoring (Demo)
- Select **`night-yard-v1` (40 s · After-hours)** → click **Launch Patrol**.
- Point out the **Simulated · 1 Hz Server Clock** badge and the **One-Sentence Run Summary** updating live.
- Switch to **`/monitoring`**: point out zones (`North Gate`, `Restricted Yard`), bounding boxes, track ID switch (`41 → 58`), amber `VISIBILITY UNKNOWN` gap overlay during the 4 s signal loss, telemetry grid, and frame filter dropdown (`car`, `person`, `unknown`).
- Briefly show **Draw Zone** (click 3 points on canvas) and the **Real Video Upload** FFmpeg pipeline (`.mp4/.mov/.webm/.mkv`, 50 MB cap).

## 1:45 – 2:45 · Incident Center, Risk Breakdown & Lifecycle (Demo)
- Go to **`/incidents`** → filter by severity/zone → click **Restricted zone entry**.
- On **`/incidents/[id]`**:
  - Show exact citation `[run=… | event=… | frames=… | t=…]`.
  - Read the **Recommended Action** and the amber **Uncertainty & Limits** box (*track ID changed `41 → 58`, 1 unknown frame got zero time credit*).
  - Walk through the **100-pt Risk Breakdown** (Zone 30, Time 20, Duration 20, Behavior 20, Prior 10).
  - Click **Acknowledge** → show `v1 → v2` optimistic concurrency header (`If-Match`) and the **Append-Only Audit Trail**.
  - Scroll the **Before / During / After Frame Evidence** table.

## 2:45 – 3:45 · Grounded AI Investigator & Reports (Demo)
- Open **`/analyst`**:
  - Click *"What was the lowest drone battery recorded?"* → show SQL tool trace (`get_telemetry`) and exact numbers.
  - Click *"Were there any signal loss or unknown visibility gaps?"* → show exact gap count & citations.
  - Click *"Who was the person at the gate?"* → highlight the **`insufficient_evidence`** refusal (*"never invents personal identity or intent"*).
- Open **`/reports`**: show the **One-Sentence Summary**, coverage %, recommendations, disclosed uncertainties, and **Print / Export PDF**.

## 3:45 – 4:30 · Mission Replay & Simulation Lab (Demo)
- Open **`/replay`**: scrub to an incident marker using the jump buttons, step frame-by-frame.
- Open **`/simulation`**: toggle **Episode Deduplication OFF** → click **Run Alternate Analysis** → show baseline vs. rerun bar chart (67 vs. 7 alerts!) while proving the original run stays immutable in the history table.

## 4:30 – 5:10 · Real Measured Benchmarks (Demo)
- Open **`/analytics`**: walk through the real measured charts from `evals/results/latest.json`:
  - **89.6% noise reduction** on `night-yard-v1` (`67 → 7` alerts)
  - **0.077 → 1.000 precision** (temporal vs. independent frames)
  - **82.5% estimated LLM cost reduction** (event-triggered vs. every frame)
  - **~7× faster** indexed SQL lookup vs. full-scan text match.
  - Briefly mention how it scales (Supabase PostgreSQL schema ready in `backend/postgres_schema.sql`, Dockerized single Uvicorn API, isolated YOLO11n worker next).

## 5:10 – 6:30 · Your Process & AI Usage (~20%)
- Show `ARCHITECTURE.md`, `git log --oneline`, and terminal running `.venv/bin/python -m unittest test_app test_v2 test_m3 test_m4`.
- **Say:**
  - *"Before prompting to build features, I audited the existing starter repo and wrote down strict invariants in `ARCHITECTURE.md` — single atomic DB transaction per tick, integer media timebase, session isolation, and deterministic fallback without an LLM key."*
  - *"I guided the AI agent milestone by milestone (M1 backend rules → M2 Next.js console → M3 10 SQL tools + Gemini guardrails → M4 benchmarks & FFmpeg pipeline). Automated tests actually caught a real bug where episode closure didn't refresh uncertainty notes after a mid-episode track ID switch — we fixed it immediately and added a regression test."*
  - *"All 28 automated tests pass offline in under a second. Thanks for watching!"*
