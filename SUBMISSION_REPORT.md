# SkySentinel — FlytBase Agentic AI Engineer Assignment Report

> **Export Tip:** Open this Markdown file in Notion, Google Docs, or VS Code Markdown PDF to share as a public Google Drive PDF link alongside the deployed URL and voiced walkthrough video.

---

## 1. Feature Specification

### Value to a Property Owner
A docked security drone produces continuous video and telemetry, but raw per-frame detections flood operators with duplicate alerts and miss temporal context (e.g., a person pausing behind a pillar, tracker ID switches, or brief feed dropouts). **SkySentinel** converts noisy streams into **evidence-backed, deduplicated security episodes** with explainable risk scores, concrete operator recommendations, and auditable frame citations — while refusing to hallucinate unsupported claims like personal identity or intent.

### Core Requirements
1. **Continuous Telemetry & Video Observation Ingestion:** Process 1 frame/second simulated patrols (`north-gate-v1`, `night-yard-v1`), a prerecorded outdoor video run processed with **YOLO11n + ByteTrack** (`outdoor-real-v1`, 54 s, 12 FPS tracking → 1 frame/s index), and bounded live video uploads (`.mp4/.mov/.webm/.mkv` via FFmpeg PTS extraction + real YOLO11n + ByteTrack when installed, honest index-only fallback on slim cloud builds).
2. **Temporal Reasoning & Deterministic Security Alerts:** Maintain context across track-ID switches and brief visibility gaps; fire explainable rules (`gate_occupancy`, `loitering`, `restricted_zone`, `after_hours`, `vehicle_intrusion`, `crowd_formation`, `low_battery`, `signal_loss`) with 100-pt risk scoring and zero reliance on external LLM uptime.
3. **Frame-by-Frame Indexing, Search & Grounded Investigation:** Persist every sampled frame with integer media timestamps (`pts_us`), queryable by object, zone, or time range, and expose 10 read-only SQL tools to a **native Gemini 2.5 Flash function-calling agent** (with deterministic SQL fallback) returning exact `[run=… | event=… | frames=… | t=…]` citations.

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
- **Hard failure isolation & OWASP hardening:** Critical alerts run deterministically offline. Native Gemini 2.5 Flash tool calling uses strict enum/integer argument allow-lists, up to 4 tool steps, `20 s` timeout, circuit breaker (3 failures → 60 s cooldown), strict JSON validation on annotations, `$0.02`/run cost cap, per-session sliding-window rate limits (`429`), and caching in `ai_annotations`. Raw internal exception strings are never returned to clients.
- **Session isolation & concurrency:** Every API read/write (including streamed uploaded video `GET /api/jobs/{id}/video`) checks opaque `HttpOnly; SameSite=Strict` cookie or `Authorization: Bearer` hash. Incident status changes (`open → acknowledged → escalated → closed`) enforce `If-Match` (`412` on stale revision), `Idempotency-Key` (`409` on mismatch), and append-only `incident_audit`.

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

Automated test suite: **34 passing tests** (`.venv/bin/python -m unittest test_app test_v2 test_m3 test_m4`, ~**2.1 s**):
- **Starter & Concurrency (`test_app.py`, 13 tests):** Manual & server-owned patrols, ID switch (`7 → 24`), 1 s gap pause, 3 s long loss closing at last sighting, conflicting replay (`409`), out-of-order rejection, atomic DB rollback via injected SQLite trigger, concurrent client isolation, pause/resume without accruing dwell, restart recovery.
- **v2 Rules, Lifecycle & Security (`test_v2.py`):** Midnight timezone wrap & disabled-when-anchor-missing, 100-pt risk scoring bounds & exact citation regex, `night-yard-v1` firing all overnight rules (`vehicle_intrusion`, `restricted_zone`, `after_hours`, `crowd_formation`, `low_battery`, `signal_loss`), `low_battery` recovery episode closure, concurrent 4-thread `If-Match` race (`1×200, 3×412`), `Idempotency-Key` replay/conflict, terminal `closed` state, append-only audit trail, Simulation rerun without mutating original run, Bearer/cookie cross-session isolation, strict CSP (no `unsafe-inline`), v1 → v2 SQLite migration.
- **AI Guardrails & Agent (`test_m3.py`):** Control-char sanitization, strict JSON validator rejecting fabricated `evidence_ids` & extra keys, circuit breaker trip/reset, all 10 SQL tools, native Gemini function-calling loop (`gemini_agent`), tool-arg allow-list blocking malformed LLM arguments, `insufficient_evidence` refusal on speculative identity/intent queries, annotation fallback & caching.
- **Benchmarks, Real CV & Upload Security (`test_m4.py`):** Real benchmark artifact integrity, `outdoor-real-v1` end-to-end YOLO11n+ByteTrack regression checks, rejection of invalid extensions (`.exe`), empty files, spoofed magic bytes, invalid FPS, path-traversal stripping (`../../etc/clip.mp4 → clip.mp4`), job isolation, and cancel.

**Real engineering bugs caught & fixed:**
1. **Incomplete `end_incident()` metadata (`backend/service.py`):** `test_night_yard_triggers_all_expected_rules_and_telemetry` caught that `end_incident()` updated `end_seq` and `observed_ms` without updating accumulated `uncertainty_notes` and finalized risk scores (missing the ID switch `41 → 58` and gap at frame 14). Fixed across all rules.
2. **Self-counted `prior_incidents_count` on episode close (`backend/temporal.py`):** Fixed across all 8 rules (`max(0, prior_incidents_count - 1)`) so closing an incident does not count itself as a prior incident and skew risk scores (`56 vs 61`).
3. **ByteTrack at 1 FPS yielded 0 detections (`scripts/process_video_yolo.py`):** ByteTrack requires consecutive frames for Kalman association. Switching to **native 12 FPS tracking + 1 frame/s snapshot indexing** recovered **30 real detections across 20 active frames** (`17 person`, `8 car`, `4 bicycle`, `1 motorcycle`) on `person-bicycle-car-detection.mp4`.
4. **Cross-object zone bleed (`backend/temporal.py`):** On `outdoor-real-v1` frames 47–48, `car #33` was in `gate`/`perimeter` while `bicycle #35` was in `yard`, causing a false `vehicle_intrusion` in `yard`. Scoped zone evaluation per detection in `detections[]`.
5. **UI/UX audit fixes:** Two-way `<video>` ↔ overlay/timeline sync on both `/replay` and `/monitoring`, safe React Markdown rendering in `/analyst`, friendly validation messages that clear immediately on edit, pause-boundary frame-index sync, instant navigation progress indicator, higher-contrast labels, and honest source/coverage wording (`Online` vs. `Live`, `event records` vs. fired alerts, `1 frame per second`).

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
- **One-sentence summary (`outdoor-real-v1`):** *"In outdoor-real-v1, one restricted-yard incident (restricted zone) was recorded with a peak risk score of 61/100 (high), and all 54 sampled seconds were available."*
- **Grounded alert & recommendation:**
  - *Restricted zone entry: Restricted Yard* — citation `[run=R_... | event=E_... | frames=8–9 | t=00:00:08.000–00:00:09.000]`
  - Uncertainty: *"Raw track ID changed (41 -> 58); continuity is zone occupancy, not confirmed identity. 1 unknown/missing frame(s) during episode received zero time credit."*
  - Recommendation: *"Check whether entry into yard was authorized; send an on-site team if it was unscheduled. Note: verify manually due to tracking/visibility uncertainty."*
- **Speculative refusal (`/analyst`):** Asking *"Who is the person and what is their intent?"* returns `insufficient_evidence` instead of guessing.

---

## 8. AI Tool Usage & Process
I directed development incrementally using Antigravity/AI coding agents with an architecture-first contract (`ARCHITECTURE.md`):
1. **Started from a baseline contract & tests:** Audited the 13-test starter repo first, flagged real mismatches (e.g., `index.html` was still browser-driven instead of calling server-owned endpoints, and no local `.git` existed yet), and committed the baseline before refactoring.
2. **Enforced strict invariants in prompts:** Demanded atomic transactions, `run_id` scoping, exact citation format, `If-Match` optimistic locking, zero fabricated benchmarks, and deterministic fallbacks without `GEMINI_API_KEY`.
3. **Caught & fixed real issues through testing & user reviews:** Used automated tests and hands-on UI reviews to catch the missing post-open uncertainty update in `end_incident()`, self-counted `prior_incidents_count`, ByteTrack 1 FPS drop-out, per-detection zone bleed, two-way video desync, stale validation errors, and misleading copy.
4. **Milestone commits:** `22bd2a1` (baseline) → `c3abcf5` (M1) → `5862674` (M2) → `3d103cf` (M3) → `db53daf` (M4) → `d352203` (M5) → `72b5233` (YOLO11n+ByteTrack) → `ea830d5` (native Gemini agent) → `15a0c4b`/`a3c0a36`/`f95644a` (audits) → `8ecbb13` (OWASP) → `c74b72e` (UI redesign) → `2f0a92b` (live video upload) → `f07cb87`/`a85d9d2`/`81496b5` (review & copy fixes).

---

## 9. Known Prototype Limits & Scaling Roadmap
This build is a **verified assignment prototype**, not a field-ready production deployment:
1. **Real ingestion & alerting:** Built-in patrols are simulated (`north-gate-v1`, `night-yard-v1`) or prerecorded fixed-camera footage (`outdoor-real-v1`). Production requires live RTSP/MAVLink drone ingestion, time-alignment verification, reconnect handling, and outbound operator notifications (SMS/webhook/Slack) with delivery SLAs.
2. **Representative field accuracy:** Displayed benchmarks measure repository scenarios, not field accuracy across night, weather, occlusion, and drone motion. A labeled evaluation set is needed before field deployment.
3. **Identity, auth & operations:** Incident history currently records a generic `operator` actor under session isolation; production needs SSO/RBAC, per-user accountable audit identity, encryption/retention policies, load tests, backup/restore drills, and alerting on service health.
4. **Production database & isolated vision worker:** Switch SQLite to Supabase PostgreSQL (`backend/postgres_schema.sql`) + Alembic migrations; move YOLO11n + ByteTrack into a dedicated GPU/CPU worker claiming jobs with `FOR UPDATE SKIP LOCKED` and `<70%` peak RSS budget.
