# SkySentinel AI — FlytBase Agentic AI Engineer Assignment Report

> **Export Tip:** Open this Markdown file in Notion, Google Docs, or VS Code Markdown PDF to share as a public Google Drive PDF link alongside the deployed URL and voiced walkthrough video.

---

## 1. Feature Specification

### Value to a Property Owner
A docked security drone produces continuous video and telemetry, but raw per-frame detections flood operators with duplicate alerts and miss temporal context (e.g., a person pausing behind a pillar, tracker ID switches, or brief feed dropouts). **SkySentinel AI** converts noisy streams into **evidence-backed, deduplicated security episodes** with explainable risk scores, concrete operator recommendations, and auditable frame citations — while refusing to hallucinate unsupported claims like personal identity or intent.

### Core Requirements
1. **Continuous Telemetry & Video Observation Ingestion:** Process 1 Hz simulated patrols (`north-gate-v1`, `night-yard-v1`) and bounded uploaded clips (`.mp4/.mov/.webm/.mkv` via FFmpeg PTS extraction), explicitly labeling `simulated` vs. `runtime` data.
2. **Temporal Reasoning & Deterministic Security Alerts:** Maintain context across track-ID switches and brief visibility gaps; fire explainable rules (`gate_occupancy`, `loitering`, `restricted_zone`, `after_hours`, `vehicle_intrusion`, `crowd_formation`, `low_battery`, `signal_loss`) with 100-pt risk scoring and zero reliance on external LLM uptime.
3. **Frame-by-Frame Indexing, Search & Grounded Investigation:** Persist every frame with integer media timestamps (`pts_us`), queryable by object, zone, or time range, and expose 10 read-only SQL tools for follow-up Q&A with exact `[run=… | event=… | frames=… | t=…]` citations.

---

## 2. Architecture & Design

I chose a **modular monolith** (FastAPI + SQLite locally with PostgreSQL/Supabase parity schema, plus Next.js 15 App Router frontend acting as a same-origin BFF proxy) instead of premature microservices (Redis/LangGraph/Kafka). Every mutation commits atomically in a single DB transaction (`frames + telemetry + events + incidents + cursor + change_log`) so alerts can never be lost or duplicated across crashes or retries.

```mermaid
flowchart LR
    S["Versioned Scenarios / Server Clock (1 Hz)"] --> E["Temporal Rule Engine (8 Rules + 100-pt Risk)"]
    V["Uploaded Video (FFmpeg PTS + Optional YOLO11n)"] --> E
    E --> TX["Single Atomic DB Transaction (SQLite / Supabase PG)"]
    TX --> F["run_frames & telemetry"]
    TX --> EV["events, run_incidents & audit"]
    TX --> CL["monotonic change_log"]
    F --> T["10 Read-Only SQL Tools"]
    EV --> T
    T --> AI["Grounded Investigator (Deterministic SQL + Optional Gemini)"]
    AI --> UI["Next.js 15 Command Center (10 Pages)"]
    CL --> UI
```

### Key Architectural Invariants
- **Single integer media timebase:** `pts_us` / `pts_ms` persisted per frame; no mixing of wall clock and frame number.
- **Frozen run configs:** Every analysis run stores `config_hash`, ruleset, and zone polygons so historical replay never shifts when thresholds change.
- **Episode deduplication vs. identity:** Zone occupancy tolerates up to 2 unknown frames (zero time credit) and survives raw tracker ID switches (`7 → 24`, `41 → 58`), while explicitly flagging uncertainty instead of claiming persistent identity.
- **Hard failure isolation:** Critical alerts run deterministically offline. Optional Gemini enrichment has a `4.0 s` timeout, zero retries, circuit breaker (3 failures → 60 s cooldown), strict JSON schema validator verifying `evidence_ids`, `$0.02`/run cost cap, and caching in `ai_annotations`.
- **Session isolation & concurrency:** Every API read/write checks opaque `HttpOnly; SameSite=Strict` cookie or `Authorization: Bearer` hash. Incident lifecycle (`open → acknowledged → escalated → closed`) enforces `If-Match` (`412` on stale version), `Idempotency-Key` (`409` on mismatch), and append-only `incident_audit`.

---

## 3. Assumptions
- **Dataset & sensors:** Built-in patrols (`north-gate-v1`: 25 s daytime; `night-yard-v1`: 40 s after-hours at 02:15 IST) are simulated 1 Hz text/telemetry feeds clearly labeled in the UI. Real uploaded video uses FFmpeg frame extraction and optional `ultralytics` YOLO11n; when `ultralytics` is absent, uploaded clips honestly run in index-only mode without fabricated detections.
- **Fixed camera geometry:** Polygon zone rules assume a fixed or calibrated camera view with normalized `[0,1]` coordinates and bottom-center ground contact approximation.
- **Timezones:** `after_hours` rules convert `capture_anchor_utc + pts_ms` using `ZoneInfo(site_timezone)`. If the UTC anchor or timezone is unknown, the rule explicitly disables itself rather than guessing.
- **Identity & intent:** Raw track IDs are treated as provisional only; identity, authorization, and intent queries return `insufficient_evidence`.

---

## 4. Tool Choices & Why
- **FastAPI + Pydantic v2:** Strict runtime validation (`extra="forbid"`), fast startup, automatic OpenAPI docs, zero boilerplate.
- **SQLite (dev) + PostgreSQL parity (`backend/postgres_schema.sql`):** Zero-friction local reproducibility and deterministic unit tests, with direct migration path to Supabase managed PostgreSQL.
- **Deterministic SQL rule engine before LLM:** Guarantees exact counts (`SELECT COUNT(*)`), zero hallucinated numbers, and 100% alert availability during API outages.
- **Optional Gemini Flash-Lite (event-triggered):** Triggered only on confirmed episodes or summaries — not every frame — cutting estimated API calls by **82.5%**.
- **Next.js 15 + TypeScript + Tailwind + Recharts + HTML5 Canvas:** Clean aerospace ops aesthetic (`#080D14` / `#22D3EE` / `#2DD4BF`), interactive polygon zone drawing, and same-origin API rewrites for secure first-party cookies.
- **Deferred (P2):** Redis, LangGraph, WebSockets (durable `change_log?after=` polling covers P0/P1 cleanly), `pgvector`, GPU workers, multi-drone coordination.

---

## 5. Testing Strategy & Results

Automated test suite: **28 passing tests** (`.venv/bin/python -m unittest test_app test_v2 test_m3 test_m4 -v`, **0.922s**):
- **Starter & Concurrency (`test_app.py`, 13 tests):** Manual & server-owned patrols, ID switch (`7 → 24`), 1 s gap pause, 3 s long loss closing at last sighting, conflicting replay (`409`), out-of-order rejection, atomic DB rollback via injected SQLite trigger, concurrent client isolation, pause/resume without accruing dwell, restart recovery.
- **v2 Rules, Lifecycle & Security (`test_v2.py`, 9 tests):** Midnight timezone wrap & disabled-when-anchor-missing, 100-pt risk scoring bounds & exact citation regex, `night-yard-v1` firing all 6 overnight rules (`vehicle_intrusion`, `restricted_zone`, `after_hours`, `crowd_formation`, `low_battery`, `signal_loss`), loitering threshold, `If-Match` `412`, `Idempotency-Key` replay/conflict, terminal `closed` state, append-only audit trail, Simulation Lab rerun without mutating original run, Bearer/cookie cross-session isolation, strict CSP (no `unsafe-inline`), v1 → v2 SQLite migration.
- **AI Guardrails (`test_m3.py`, 3 tests):** Control-char sanitization, strict JSON validator rejecting fabricated `evidence_ids` & extra keys, circuit breaker trip/reset, all 10 tools, `insufficient_evidence` refusal on speculative identity/intent queries, annotation fallback & caching.
- **Benchmarks & Upload Security (`test_m4.py`, 3 tests):** Real benchmark artifact integrity, rejection of invalid extensions (`.exe`), empty files, spoofed magic bytes, invalid FPS, path-traversal stripping (`../../etc/clip.mp4 → clip.mp4`), job isolation, and cancel.

**Real engineering bugs caught & fixed:**
1. During M1, `test_night_yard_triggers_all_expected_rules_and_telemetry` caught that `end_incident()` updated `end_seq` and `observed_ms` without updating accumulated `uncertainty_notes` and finalized risk scores (missing the ID switch `41 → 58` and gap at frame 14 that happened *after* the incident opened). Fixed in `backend/service.py`.
2. During real video processing on `person-bicycle-car-detection.mp4` (54 s, 12 FPS, 768×432), running **ByteTrack directly on 1 FPS subsampled frames yielded 0 confirmed detections** because ByteTrack requires consecutive frames for Kalman motion association and track confirmation. Switching to **native 12 FPS tracking + 1 Hz snapshot indexing** immediately recovered **30 real detections across 20 active frames** (`17 person`, `8 car`, `4 bicycle`, `1 motorcycle`), including persistent track `#1` crossing into the restricted yard (`4–5 s`) and multi-object scenes (`car + bicycle + person` at `47–49 s`).

---

## 6. Measured Experimentation & Benchmarks

Generated reproducibly via `.venv/bin/python -m evals.run_benchmarks` → `evals/results/latest.json`:

| Experiment | Baseline | SkySentinel Result | Measured Impact |
|---|---|---|---|
| **Per-frame vs. Episode Dedup** (`north-gate-v1`) | 6 alerts (21.25 ms) | **1 alert** (13.51 ms) | **83.3% noise reduction** |
| **Per-frame vs. Episode Dedup** (`night-yard-v1`) | 67 alerts (27.49 ms) | **7 alerts** (15.06 ms) | **89.6% noise reduction** |
| **Independent Frames vs. Temporal Engine** (labeled clip, 2 true episodes) | 26 alerts, 24 FP, **0.077 precision** | 2 alerts, **0 FP**, **1.000 precision**, 1.0 recall | **Eliminated all 24 FPs** |
| **Raw ID Split vs. Continuity Tracking** (`north-gate-v1`) | 2 fragmented segments | **1 continuous episode** (discloses uncertainty) | No false reset on ID switch |
| **Sampling Rate (30 s clip)** | 1 FPS: 30 frames / 13.95 ms | 3 FPS: 15.12 ms · 5 FPS: 16.15 ms | All captured target episode |
| **Frequent vs. Event-Triggered Gemini** (40 s patrol, Flash-Lite ref rates) | 40 calls (`$0.0198`) | **7 calls (`$0.00347`)** | **82.5% cost reduction** |
| **Indexed SQL vs. Full-Scan Keyword Search** (100 runs) | 0.2066 ms avg | **0.0295 ms avg** | **~7× faster** |
| **Deterministic vs. Hybrid Fallback** (`night-yard-v1`) | 16.89 ms, `$0.00`, offline OK | 16.89 ms, `$0.00`, offline OK | Zero outage degradation |

---

## 7. Example Output & Recommendations
- **One-sentence summary (`night-yard-v1`):** *"Over 40 indexed second(s) in night-yard-v1 (simulated), SkySentinel raised 7 deduplicated incident(s) — vehicle intrusion (1), after hours (2), restricted zone (1), crowd formation (1), low battery (1), signal loss (1) — peaking at risk 91/100 (critical) across 87.5% confirmed visibility (5 unknown gap frame(s))."*
- **Grounded alert & recommendation:**
  - *Restricted zone entry: Restricted Yard* — citation `[run=R_... | event=E_... | frames=8–9 | t=00:00:08.000–00:00:09.000]`
  - Uncertainty: *"Raw track ID changed (41 -> 58); continuity is zone occupancy, not confirmed identity. 1 unknown/missing frame(s) during episode received zero time credit."*
  - Recommendation: *"Verify access clearance for yard immediately and dispatch on-site check if unscheduled. Note: verify manually due to tracking/visibility uncertainty."*
- **Speculative refusal (`/analyst`):** Asking *"Who is the person and what is their intent?"* returns `insufficient_evidence` instead of guessing.

---

## 8. AI Tool Usage & Process
I directed development incrementally using Antigravity/AI coding agents with an architecture-first contract (`ARCHITECTURE.md`):
1. **Started from a baseline contract & tests:** Audited the 13-test starter repo first, flagged real mismatches (e.g., `index.html` was still browser-driven instead of calling server-owned endpoints, and no local `.git` existed yet), and committed the baseline before refactoring.
2. **Enforced strict invariants in prompts:** Demanded atomic transactions, `run_id` scoping, exact citation format, `If-Match` optimistic locking, zero fabricated benchmarks, and deterministic fallbacks without `GEMINI_API_KEY`.
3. **Caught & fixed real issues through testing:** Used automated tests to catch the missing post-open uncertainty update in `end_incident()`, missing `python-multipart` (replaced with streaming raw-byte upload validation), and Next.js cookie proxying (solved via `next.config.ts` same-origin rewrites).
4. **Milestone commits:** `22bd2a1` (baseline) → `c3abcf5` (M1 backend) → `5862674` (M2 Next.js UI) → `3d103cf` (M3 AI tools & `/analyst`) → `db53daf` (M4 Simulation Lab, benchmarks, FFmpeg pipeline) → final submission polish.

---

## 9. Scaling Roadmap & Next Steps
1. **Production database:** Switch SQLite adapter to Supabase PostgreSQL (`backend/postgres_schema.sql`) via TLS session pooler (`pool_size=3, max_overflow=1`) + Alembic migrations.
2. **Isolated vision worker:** Run YOLO11n + ByteTrack in a dedicated GPU/CPU worker process claiming jobs with `FOR UPDATE SKIP LOCKED`, bounded 2-sample decode queue, and `<70%` peak RSS budget — keeping PyTorch out of the web API container.
3. **Live streaming & semantic retrieval:** Add cursor-backed WSS (`/runs/{id}/stream?after=`) and optional `pgvector` embeddings strictly scoped per authorized `run_id`.
4. **Multi-drone & field evaluation:** Tune tracklet IoU/gap thresholds against real labeled drone footage rather than simulated sequences.
5. **New tools explored:** Integer media timebases (`pts_us`), optimistic concurrency (`If-Match`/`412` + `Idempotency-Key`), monotonic per-run `change_log` cursors, Recharts data visualization, and HTML5 Canvas normalized polygon drawing.
