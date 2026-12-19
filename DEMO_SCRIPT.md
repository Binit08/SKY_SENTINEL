# SkySentinel — Voiced Demo Walkthrough Script (6:30 total)

> **CRITICAL PDF RULE:** Must be recorded **in your own voice** (5–8 minutes). A video without voiceover will be rejected. Split: **~80% Demo (~5:10)** + **~20% Process (~1:20)**.

---

## 0:00 – 0:30 · Hook & Problem (Demo)
- Start on **`/`** (show the SkySentinel emblem, mouse-reactive CAD quadcopter, and real KPI strip: `89.6%`, `1.000`, `82.5%`, `35/35`).
- **Say:** *"This is SkySentinel, my drone security analyst prototype for the FlytBase assignment. Instead of flooding operators with raw per-frame alerts, it groups activity over time, handles tracker ID switches and brief feed gaps, raises deterministic alerts with priority scores and recommendations, and grounds every Investigator answer in indexed database records."*

## 0:30 – 1:45 · Real YOLO11n Clips & Simulated Patrol (Demo)
- Open **`/dashboard`**: select **Industrial worker zone (35s · Recorded footage)** → click **Analyze Recording**.
  - Point out honest `Recorded Footage` badge, `Online` status, one-sentence **Summary**, **Site View and Video**, and **Incidents**.
- Switch to **Overnight yard patrol (`night-yard-v1`, 40s · Simulated patrol)** → click **Switch & Launch**.
  - Briefly show the live **Telemetry History** chart (only shown for drone/simulated patrols — hidden on fixed cameras!).
- Open **`/monitoring`**: show interactive timeline playhead, `Following analysis · 1 frame/s`, **Draw Zone** (mark 3 corners → show instant zone feedback & notice), **Sample Details**, and expandable **Technical details**.

## 1:45 – 2:45 · Incidents, Priority Breakdown & Status Workflow (Demo)
- Go to **`/incidents`** → click a **Restricted zone entry** incident.
- On **`/incidents/[id]`**:
  - Show `Open in Replay →`, **Recommended Action**, amber **Evidence Uncertainty & Limits** box, and **Risk Score Breakdown** (priority score, not a probability).
  - Click **Acknowledge** → try closing without a reason (rejected) → close with a reason → show **Status History**.
  - Click **Generate AI Note** → read the plain-language note + disclaimer, then expand **Technical details**.
  - Show **Footage Around the Incident** (`During` vs `Before or after`).

## 2:45 – 3:45 · Grounded AI Investigator & Reports (Demo)
- Open **`/analyst`**:
  - Ask *"What was detected at 00:20 in the selected recording?"* → show exact sample answer & clickable time link.
  - Ask *"When was a person seen in the restricted yard, and what evidence supports it?"* → show `Grounded in records`, deduplicated incident links, and expand **Technical details** (Gemini 2.5 Flash SQL tool trace!).
  - Ask *"Who is the person and what is their intent?"* → highlight **`Insufficient evidence`**.
  - **One-line explain:** *"The AI handles planning and explanation; SQL handles exact counting, timestamps, and citations."*
- Open **`/reports`**: show **Summary**, sampled seconds available, grouped shared recommendation, durable `?run=&seq=` links, and **Print / Export PDF** preview (high-contrast white paper!).

## 3:45 – 4:30 · Synced Replay & Simulation (Demo)
- Open **`/replay`** on `outdoor-real-v1` (multi-class: person, car, bicycle, motorcycle) or `worker-zone-real-v1` → click an incident marker → show synchronized video + overlay (`Seeking…` indicator).
- Open **`/simulation`**: toggle **Group repeat detections into one incident** OFF (or set consecutive samples to `3`) → click **Compare New Settings** → show original vs. new comparison (`avg score N/A` for 0 alerts!) while **Saved Analyses** stays immutable.

## 4:30 – 5:10 · Analytics & Honest Limits (Demo)
- Open **`/analytics`**: walk through real measured results from `evals/results/latest.json`:
  - **89.6% fewer alerts** on `night-yard-v1` (`67 → 7`)
  - **0.077 → 1.000 precision** on the built-in labeled sequence
  - **82.5% estimated AI call savings** (`40 → 7` calls)
  - Briefly note the honest limits: SQLite in the live prototype (PG schema ready for production), fixed-camera polygons, and 1 frame/s indexing.

## 5:10 – 6:30 · Your Process & AI Usage (~20%)
- Show `ARCHITECTURE.md`, `PRD.md`, `git log --oneline -n 12`, and run `.venv/bin/python -m unittest test_app test_v2 test_m3 test_m4`.
- **Say:**
  - *"Before prompting to build features, I audited the starter repo and locked down invariants in `ARCHITECTURE.md` — atomic transactions, integer timestamps, session isolation, and deterministic offline rules."*
  - *"I used AI coding agents milestone by milestone and caught real CV and engineering bugs through testing: ByteTrack dropping to 0 detections at 1 FPS (fixed by native-FPS tracking → 1 frame/s index), rejecting Intel's overhead `car-detection.mp4` clip when YOLO misclassified cars, investigating `gate-walk-real-v1` at `00:23` (raw YOLO detected at `0.341`, ByteTrack held confirmation until `00:24`), fixing cross-object zone bleed, and catching the half-open time-interval bug in exact-time Investigator queries."*
  - *"All 35 automated tests pass offline in ~2 seconds. Thanks for watching!"*
