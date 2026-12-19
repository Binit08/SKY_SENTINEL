# SkySentinel — FlytBase Agentic AI Engineer Assignment Report

- **Live Deployed App:** https://skysentinel-tau.vercel.app
- **Backend API (Railway Docker):** https://api-production-ad53b685.up.railway.app
- **GitHub Repository:** https://github.com/Binit08/SKY_SENTINEL

> **Export Tip:** Open this Markdown file in Notion, Google Docs, or VS Code Markdown PDF, add 4–6 live screenshots from `https://skysentinel-tau.vercel.app`, and share as a public Google Drive PDF link alongside your deployed link and voiced walkthrough video.

---

## 1. Feature Specification

### Value to a Property Owner
A docked security drone or fixed perimeter camera produces continuous video and telemetry, but raw per-frame detections flood operators with duplicate alerts and miss temporal context (a person pausing briefly, tracker ID switches, or short feed dropouts). **SkySentinel** turns noisy observations into **evidence-backed, deduplicated security incidents** with explainable 100-pt priority scores, plain-language operator recommendations, synchronized footage replay, and verifiable Q&A — while refusing to invent personal identity, authorization, or intent.

### Core Requirements
1. **Observation Ingestion & Source Labeling:** Analyze both simulated 1 frame/s patrols (`north-gate-v1`, `night-yard-v1`) and 4 prerecorded real videos processed with **YOLO11n + ByteTrack** (`outdoor-real-v1`, `people-flow-real-v1`, `worker-zone-real-v1`, `gate-walk-real-v1`), clearly separating fixed-camera footage from simulated drone telemetry.
2. **Temporal Reasoning & Deterministic Rules:** Maintain context across track-ID switches and brief visibility gaps (zero time credit); evaluate 8 explainable rules (`gate_occupancy`, `loitering`, `restricted_zone`, `after_hours`, `vehicle_intrusion`, `crowd_formation`, `low_battery`, `signal_loss`) with **zero runtime dependence on an LLM**.
3. **Timestamp Indexing & Grounded Investigation:** Persist every one-second sample with integer media timestamps (`pts_us`, `pts_ms`) for time/object/zone queries, and expose 10 validated, read-only SQL tools to a **native Gemini 2.5 Flash function-calling agent** with clickable `?run=&seq=` links and deterministic offline fallback.

---

## 2. Architecture & Design

SkySentinel is implemented as a **modular monolith**: a **FastAPI + SQLite** backend (`backend/`) and a **Next.js 15 App Router** frontend (`web/`) acting as a same-origin BFF proxy. Every tick commits atomically in a single SQLite transaction (`run_frames + telemetry + events + run_incidents + cursor + change_log`) so alerts are never lost or duplicated across crashes or retries.

```mermaid
flowchart LR
    S["Simulated Patrols (1 frame/s)"] --> E["Temporal Rule Engine (8 Rules + 100-pt Score)"]
    V["4 Prerecorded Clips (YOLO11n + ByteTrack, 1 frame/s index)"] --> E
    E --> TX["Single Atomic DB Transaction (SQLite)"]
    TX --> F["run_frames & telemetry"]
    TX --> EV["events, run_incidents & incident_audit"]
    TX --> CL["monotonic change_log"]
    F --> T["10 Read-Only SQL Tools"]
    EV --> T
    T --> AI["Gemini 2.5 Flash Tool-Calling Agent (SQL Fallback)"]
    AI --> UI["Next.js 15 App (Hero + 10 Routes)"]
    CL --> UI
```

### Key Architectural Invariants
- **Single integer media timebase:** `pts_us` / `pts_ms` persisted per sample (half-open `[start_ms, end_ms)` queries).
- **Frozen analysis configs:** Every saved run freezes `config_hash`, ruleset, and zone polygons so historical replay and Simulation comparisons never drift.
- **Episode continuity vs. identity:** Occupancy rules tolerate brief visibility gaps (zero time credit) and survive raw tracker ID switches (`7 → 24`, `41 → 58`), explicitly flagging tracking uncertainty instead of claiming persistent identity.
- **Why SQL tools instead of dumping frames to an LLM?** Gemini 2.5 Flash handles planning, tool selection, reasoning, and plain-language explanation; SQL handles exact counting (`COUNT(*)`), timestamps, session scoping, and verifiable citations in `<1 ms` — preventing counting hallucinations and scaling cleanly to long patrols.
- **Hard failure isolation & OWASP alignment:** Strict enum/integer allow-lists in `_execute_tool()` (ASI02), max 4 tool steps, `20s` timeout, circuit breaker (3 failures → 60s cooldown), `$0.10`/run cap, per-session rate limits (`429`), strict JSON validation on incident AI notes, prompt-injection sanitization, and pure-React XSS-safe Markdown rendering.
- **Session isolation & concurrency:** Opaque `HttpOnly; SameSite=Strict` session cookies (`Secure` via `SKY_SECURE_COOKIE=1` in HTTPS production) or `Authorization: Bearer` tokens isolate every mission and run. Status updates enforce `If-Match` (`412` on stale revision), `Idempotency-Key` (`409` on conflict), and append-only `incident_audit`.

---

## 3. Assumptions & Live Data Choices
- **Live database:** The deployed and local prototype runs **SQLite** (`sky.sqlite` locally, `/tmp/sky.sqlite` on Render). [backend/postgres_schema.sql](backend/postgres_schema.sql) is provided solely as an **unconnected future migration schema** for PostgreSQL/Supabase and is *not* used at runtime.
- **Datasets:**
  - `outdoor-real-v1` (54 s), `people-flow-real-v1` (50 s), `worker-zone-real-v1` (35 s), and `gate-walk-real-v1` (40 s) are **prerecorded fixed-camera clips** from `intel-iot-devkit/sample-videos`, processed offline with real **YOLO11n + ByteTrack** into compact H.264 videos (`web/public/demo/*.mp4`, ~7.5 MB total) + JSON detections (`scenarios/prerecorded/*.json`).
  - `north-gate-v1` (25 s daytime) and `night-yard-v1` (40 s overnight at `02:15 IST`) are **simulated** 1 frame/s patrols with synthetic telemetry.
- **Fixed-camera geometry:** Zone polygons assume normalized `[0,1]` coordinates on a fixed view with bottom-center ground contact points. Placeholder drone telemetry (battery, heading, speed, altitude) is hidden/disabled for fixed-camera recordings.
- **Timezones:** `after_hours` converts `capture_anchor_utc + pts_ms` via `ZoneInfo(site_timezone)` and disables itself if the anchor or timezone is unknown.
- **No identity or intent:** Track IDs are provisional only; identity, authorization, and intent queries return `insufficient_evidence`.

---

## 4. Tool Choices & Why
- **FastAPI + Pydantic v2:** Strict runtime validation (`extra="forbid"`), fast startup, automatic OpenAPI docs.
- **SQLite (live prototype):** Zero external outage risk, deterministic automated tests, atomic transactions, and sub-millisecond indexed lookups for a single-instance demo.
- **Native Gemini 2.5 Flash function calling (no LangChain):** ~150 lines over `httpx` gave full control over tool allow-lists, timeouts, cost caps, tracing, and deterministic offline fallback with zero framework bloat.
- **YOLO11n + ByteTrack (offline batch → bundled H.264):** Eliminated PyTorch RAM/OOM risk (~2 GB) on slim cloud Docker containers while letting reviewers inspect **4 real processed videos immediately**. The user-facing upload UI was intentionally removed from `/monitoring` so reviewers never encounter an index-only stub on the hosted link.
- **Next.js 15 + TypeScript + Tailwind v4 + Recharts + HTML5 Canvas:** Fast production build (`14/14` routes), same-origin BFF rewrites, high-contrast dark charcoal + burnt orange UI (`#111111` / `#f05a1f`), custom SkySentinel emblem & favicon, and high-contrast `@media print` PDF reports.

---

## 5. Testing Strategy & Real Findings

Automated test suite: **35 passing tests** (`.venv/bin/python -m unittest test_app test_v2 test_m3 test_m4`, ~**2.4 s**):
- **`test_app.py` (13):** Manual & server-owned patrols, ID switch (`7 → 24`), 1 s gap pause, 3 s long loss closing at last sighting, conflicting replay (`409`), out-of-order rejection, atomic DB rollback via injected SQLite trigger, concurrent client isolation, pause/resume without accruing dwell, restart recovery.
- **`test_v2.py` (11):** Midnight timezone wrap & missing-anchor disablement, 100-pt risk rubric & citation format, `night-yard-v1` overnight rules, `loitering`, `low_battery` recovery episode closure, 4-thread concurrent `If-Match` race (`1×200, 3×412`), `Idempotency-Key` replay/conflict, terminal `closed` state, append-only audit trail, Simulation rerun without mutating original run, cross-session isolation, CSP headers, v1 → v2 SQLite migration.
- **`test_m3.py` (6):** Prompt sanitization & strict JSON validation, circuit breaker trip/reset, all 10 SQL tools, native Gemini tool-calling loop (`gemini_agent`), tool-arg allow-list blocking SQLi-like arguments, **exact-timestamp queries (`00:08` hit, `00:29` unavailable gap, `09:59` out of range)**.
- **`test_m4.py` (5):** Benchmark artifact integrity, `outdoor-real-v1` end-to-end regression, backend upload security checks (extension/magic bytes/empty/path traversal), job isolation & cancel, temp-file cleanup on probe failure.

### Real Engineering Bugs & CV Failure Modes Discovered
1. **ByteTrack at 1 FPS yielded 0 detections (`scripts/process_video_yolo.py`):** ByteTrack needs consecutive frames for Kalman association. Switching to **native-FPS tracking → 1 frame/s snapshot index** recovered 30 real detections on `outdoor-real-v1`, 34 on `people-flow-real-v1`, 25 on `worker-zone-real-v1`, and 29 on `gate-walk-real-v1`.
2. **Overhead car failure mode (`car-detection.mp4`):** Tested Intel's `car-detection.mp4` (`12.5 FPS`) and found **0 confirmed ByteTrack detections at `conf=0.25`** (raw YOLO at `conf=0.15` produced `{'cell phone': 5, 'suitcase': 1, 'car': 1, 'airplane': 1, 'spoon': 1}`). Rather than shipping an empty/misleading clip, I dropped it and replaced it with `one-by-one-person-detection.mp4` (`gate-walk-real-v1`, 29 real detections, clean 0-incident negative test).
3. **Partial-person confirmation latency (`gate-walk-real-v1` at `00:23`):** Direct frame inspection showed **raw YOLO11n *did* detect the entering person at `t=23s` (`conf=0.341`, bottom edge `[y1=0.504, y2=0.996]`)**, above our `0.25` threshold, **but ByteTrack held back the newborn track until consecutive-frame confirmation at `t=24s` (`conf=0.926`, track `#5`)** — a real confirmation-latency vs. false-alarm trade-off.
4. **Cross-object zone bleed (`backend/temporal.py`):** On `outdoor-real-v1` frames 47–48, `car #33` was in `gate`/`perimeter` while `bicycle #35` was in `yard`, causing a false `vehicle_intrusion` in `yard`. Fixed with per-detection zone scoping.
5. **Self-counted `prior_incidents_count` on episode close (`backend/temporal.py`):** Fixed across all 8 rules (`max(0, prior_incidents_count - 1)`) so closing incidents never count themselves as prior incidents.
6. **Incomplete `end_incident()` metadata (`backend/service.py`):** Caught by unit tests — updated accumulated `uncertainty_notes` and finalized risk scores when episodes end after mid-episode ID switches or gaps.
7. **Half-open time interval bug (`backend/gemini_client.py`):** Exact-time queries originally passed `start_ms=sec*1000, end_ms=sec*1000` into a `pts_ms >= start_ms AND pts_ms < end_ms` query; fixed to `end_ms=(sec+1)*1000` and locked down with `test_exact_timestamp_queries_return_sample_or_insufficient_evidence`.
8. **UI/UX audit fixes:** Two-way `<video>` ↔ overlay run-follow sync (with `programmaticSeekRef` & live alignment status), custom-zone save visibility, durable `?run=&seq=` Replay links, high-contrast `@media print` PDF reports, readable client-facing copy with technical details in expandable `<details>`, and removal of source-inapplicable fixed-camera drone telemetry.

---

## 6. Measured Experimentation & Benchmarks

Generated reproducibly via `.venv/bin/python -m evals.run_benchmarks` → `evals/results/latest.json` (`2026-12-19T15:16:19Z`, `engine: rules-v2`, `source: measured_local_sqlite`):

| Experiment | Baseline | SkySentinel Result | Measured Impact |
|---|---|---|---|
| **Per-Frame vs. Episode Grouping** (`north-gate-v1`) | 6 alerts (43.13 ms) | **1 alert** (17.88 ms) | **83.3% fewer alerts** |
| **Per-Frame vs. Episode Grouping** (`night-yard-v1`) | 67 alerts (28.64 ms) | **7 alerts** (15.39 ms) | **89.6% fewer alerts** |
| **Independent Frames vs. Temporal Engine** (labeled sequence) | 26 alerts, 24 FP, **0.077 precision** | 2 alerts, **0 FP**, **1.000 precision**, 1.0 recall | **0 FPs on tested sequence** |
| **Raw ID Split vs. Continuity Tracking** (`north-gate-v1`) | 2 fragmented segments | **1 continuous episode** (discloses uncertainty) | No false reset on ID switch |
| **Sampling Rate (30 s clip)** | 1 FPS: 30 frames / 12.71 ms | 3 FPS: 13.53 ms · 5 FPS: 15.36 ms | All captured target episode |
| **Every-Frame vs. Event-Triggered Gemini** (40 s patrol, est.) | 40 calls (`$0.0198`) | **7 calls (`$0.00347`)** | **82.5% estimated call savings** |
| **Indexed SQL vs. Full-Scan Keyword Search** | 0.1901 ms avg | **0.1784 ms avg** | Equivalent on small local DB (grows with scale) |
| **Deterministic vs. Hybrid Fallback** (`night-yard-v1`) | 15.69 ms, `$0.00`, offline OK | 15.69 ms, `$0.00`, offline OK | Zero outage degradation |

*Honest note:* These benchmark repository test scenarios and reference pricing estimates — they do **not** represent general field accuracy across night, weather, occlusion, or moving drones.

---

## 7. Example Output & Grounded Refusals
- **Summary (`worker-zone-real-v1`):** *"In worker-zone-real-v1, two incidents were recorded (2 restricted zone) with a peak risk score of 61/100 (high), and all 35 one-second samples were available."*
- **Recommended action:** *"Check whether entry into yard was authorized; send an on-site team if it was unscheduled."*
- **Exact-time query (`/analyst`):** Asking *"What was detected at 00:20?"* prefetches and cites sample `seq 20` directly instead of returning a generic summary.
- **Speculative refusal (`/analyst`):** Asking *"Who is the person and what is their intent?"* returns `insufficient_evidence`.

---

## 8. AI Tool Usage & Process
I directed development incrementally using AI coding agents (Antigravity) from an architecture-first contract (`ARCHITECTURE.md`):
1. **Baseline audit first:** Verified the starter repo (13 tests, not 14 as spec claimed), initialized local git (`22bd2a1`), and documented strict invariants before adding features.
2. **Milestone-by-milestone execution with verification:**
   - `22bd2a1` (baseline) → `c3abcf5` (M1 backend rules/lifecycle) → `5862674` (M2 Next.js UI) → `3d103cf` (M3 AI tools & `/analyst`) → `db53daf` (M4 benchmarks/simulation/FFmpeg) → `d352203` (M5 docs/deploy config) → `72b5233` (first real YOLO11n clip) → `ea830d5` (native Gemini 2.5 Flash tool calling) → `15a0c4b`/`a3c0a36`/`f95644a` (3 audit passes) → `8ecbb13` (OWASP hardening) → `c74b72e` (editorial UI redesign) → `1f1377c` (4 real YOLO11n clips + dynamic registry + removed upload UI) → `0e2fb3e`/`66c1739`/`b9e6934`/`8179aee`/`ddfceda`/`99f73a0` (client wording, correctness fixes, exact-time queries, print PDF, logo & brand polish).
3. **Human-directed review loops:** Used automated tests plus structured interactive UI reviews to catch real bugs (ByteTrack 1 FPS drop-out, `car-detection.mp4` failure, `00:23` confirmation latency, zone bleed, self-counted risk scores, video/overlay desync, exact-time Investigator routing, and developer-heavy copy).

---

## 9. Known Prototype Limits & Scaling Roadmap
This is a **working assignment prototype**, not a field-ready production platform:
1. **Live drone ingestion & outbound alerting:** Add RTSP/MAVLink ingestion, time alignment, reconnect handling, and outbound alert delivery (SMS/Slack/webhook) with measured latency SLAs.
2. **Labeled field evaluation set:** Annotate real multi-condition footage (night/thermal, weather, occlusion, moving drone) to measure true detector/rule precision, recall, and confidence-threshold curves.
3. **Identity, auth & operations:** Replace generic `"operator"` actor attribution and session cookies with SSO/RBAC, named audit identity, automated backups/restore, load tests, and health alerting.
4. **PostgreSQL & isolated CV worker:** Migrate SQLite to managed PostgreSQL using [backend/postgres_schema.sql](backend/postgres_schema.sql) + Alembic migrations, and run YOLO11n + ByteTrack in a dedicated GPU/CPU worker queue (`FOR UPDATE SKIP LOCKED`, bounded buffers, `<70%` RSS budget).
