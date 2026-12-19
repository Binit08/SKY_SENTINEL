# SkySentinel — Voiced Demo Walkthrough Script (6:30 total)

> **CRITICAL PDF RULE:** Must be recorded **in your own voice** (5–8 minutes). A video without voiceover will be rejected. Split: **~80% Demo (~5:10)** + **~20% Process (~1:20)**.

---

## 0:00 – 0:30 · Hook & Problem (Demo)
- Start on `/` (editorial hero with mouse-reactive CAD quadcopter) → click into `/dashboard`.
- **Say:** *"This is SkySentinel, my drone security analyst prototype for the FlytBase assignment. Instead of flooding operators with raw per-frame alerts, it tracks activity across time, survives tracker ID switches and brief feed gaps, raises deterministic alerts with risk scores and recommendations, and grounds every claim in frame citations."*

## 0:30 – 1:45 · `outdoor-real-v1` & `night-yard-v1` Monitoring (Demo)
- On **`/dashboard`**, show **`outdoor-real-v1` (54 s · Real YOLO11n+ByteTrack)** → **Analyze Recording** button (note honest `Recorded Footage` badge + `Online` DB status).
- Switch to **`night-yard-v1` (40 s · After-hours Simulated)** → click **Switch & Launch**.
- Point out the **One-Sentence Run Summary** updating live.
- Switch to **`/monitoring`**: point out zones (`North Gate`, `Restricted Yard`), bounding boxes, track ID switch (`41 → 58`), amber `VISIBILITY UNKNOWN` gap overlay, pause/resume sync, telemetry grid, **Draw Zone**, and the **Real Video Upload** pipeline (`.mp4/.mov/.webm/.mkv`, 50 MB cap, real YOLO11n+ByteTrack locally).

## 1:45 – 2:45 · Incident Center, Risk Breakdown & Status (Demo)
- Go to **`/incidents`** → filter by severity/zone → click **Restricted zone entry**.
- On **`/incidents/[id]`**:
  - Show exact citation `[run=… | event=… | frames=… | t=…]`.
  - Read the **Recommended Action** and amber **Evidence Uncertainty & Limits** box (*track ID changed `41 → 58`, 1 unknown frame got zero time credit*).
  - Walk through the **100-pt Risk Breakdown** (Zone 30, Time 20, Duration 20, Behavior 20, Prior 10).
  - Click **Acknowledge** → show `Revision 1 → 2` and **Status History**. Try closing without a reason (rejected) then with a reason.
  - Scroll the **Before / During / After Frame Evidence** table.

## 2:45 – 3:45 · Grounded AI Investigator & Reports (Demo)
- Open **`/analyst`**:
  - Click *"What was the lowest drone battery recorded?"* → show live Gemini 2.5 Flash tool-calling trace (`get_telemetry`) and exact numbers.
  - Click *"When was a person seen at the gate?"* → show timestamped evidence citations.
  - Ask *"Who is the person and what is their intent?"* → highlight the **`insufficient_evidence`** refusal (*"never invents personal identity or intent"*).
- Open **`/reports`**: show the **One-Sentence Summary**, sampled availability %, recommendations, disclosed uncertainties, and **Print / Export PDF**.

## 3:45 – 4:30 · Synced Replay & Simulation (Demo)
- Open **`/replay`** on `outdoor-real-v1`: click an incident marker → show two-way video ↔ overlay sync (`1 frame per second`), step frame-by-frame.
- Open **`/simulation`**: toggle **Episode Deduplication OFF** → click **Run Alternate Analysis** → show baseline vs. rerun bar chart (`67 vs. 7` alerts on `night-yard-v1`) while keeping the original run immutable.

## 4:30 – 5:10 · Measured Benchmarks (Demo)
- Open **`/analytics`**: walk through the charts from `evals/results/latest.json`:
  - **89.6% noise reduction** on `night-yard-v1` (`67 → 7` alerts)
  - **0.077 → 1.000 precision** (temporal vs. independent frames on repository scenarios)
  - **82.5% estimated LLM cost reduction** (event-triggered vs. every frame)
  - **~7× faster** indexed SQL lookup vs. full-scan text match.
  - Briefly expand **Technical Details** and note what's still needed for production (live RTSP/MAVLink, RBAC/SSO, labeled field test set).

## 5:10 – 6:30 · Your Process & AI Usage (~20%)
- Show `ARCHITECTURE.md`, `git log --oneline -n 12`, and terminal running `.venv/bin/python -m unittest test_app test_v2 test_m3 test_m4`.
- **Say:**
  - *"Before writing features, I audited the starter repo and locked down invariants in `ARCHITECTURE.md` — single atomic DB transaction per tick, integer media timebase, session isolation, and deterministic fallback without an LLM key."*
  - *"I built milestone by milestone with AI coding agents and used automated tests plus hands-on UI reviews to catch real bugs: ByteTrack failing at 1 FPS (fixed by native 12 FPS tracking + 1 frame/s index), cross-object zone bleed, self-counted prior incidents on episode close, and video/overlay desync."*
  - *"All 34 automated tests pass offline in ~2 seconds. Thanks for watching!"*
