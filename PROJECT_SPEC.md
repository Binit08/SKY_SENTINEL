# SkySentinel AI — Autonomous Drone Security Intelligence Platform

**Assignment:** FlytBase Agentic AI Engineer (48-hour build window)
**Central differentiator:** Evidence-backed temporal intelligence — understanding how activity evolves over time, retaining contextual memory, explaining alerts, acknowledging uncertainty, and letting operators verify every claim against recorded observations.

## Ground Rules & Architecture Invariants
- Modular monolith: FastAPI + SQLite (local dev) with PostgreSQL (Supabase) migration parity.
- Single-writer atomic transactions per mission/run: commit frame, telemetry, state, events, incidents, cursor, and change log together.
- Deterministic security rules work even if Gemini API is unavailable.
- Session isolation on every read/write and media access.
- One integer media timebase (`pts_us` / `pts_ms`) and stable frame keys.
- Label every source explicitly: `simulated`, `prerecorded`, or `runtime`.
- Never treat track IDs as persistent identities or missing observations as confirmed activity.
- Never fabricate AI outputs, statistics, or benchmark metrics.
- Exact citation format: `[run=R12 | event=E04 | frames=4–16 | t=00:00:04.000–00:00:16.000]`.

## Core Requirements
### 1. Video & Telemetry Pipeline
`Validation -> Frame Extraction -> Timestamp Preservation -> Frame Sampling -> YOLO11 Detection -> ByteTrack Tracking -> Spatial Analysis -> Temporal Reasoning -> Event Generation -> Frame Indexing`
Supported classes: `person`, `car`, `truck`, `motorcycle`, `bicycle`, `bus`.

### 2. Temporal Reasoning & Memory
- Short-term memory: active tracks, recent observations, current zone state.
- Long-term memory: historical missions, runs, events, incidents.
- Semantic memory: natural-language retrieval of observations.
- Scoped tracking IDs per run/mission; brief detection gaps do not reset continuous zone occupancy; missing frames are explicitly marked `unknown`; uncertain matches flagged explicitly.

### 3. Deterministic Security Rule Engine
- Rules:
  - `loitering` (>120s configurable)
  - `gate_occupancy` (configurable, default 10s)
  - `restricted_zone` (entry with persistence)
  - `after_hours` (site timezone aware; disabled if capture UTC anchor unknown)
  - `vehicle_intrusion`
  - `crowd_formation` (>5 people)
  - `low_battery` (<20%)
  - `signal_loss`
- Risk scoring weights (100 pts total):
  - Zone sensitivity (30)
  - Time of occurrence (20)
  - Activity duration (20)
  - Behavior pattern (20)
  - Related prior incidents (10)
- Incident lifecycle: `open -> acknowledged -> escalated (optional) -> closed` (dismissal closes acknowledged with reason; append-only audit log; optimistic concurrency via `If-Match` / `412`; idempotency keys).

### 4. Agentic AI & Gemini Integration (P1)
Tools: `search_events`, `search_frames`, `get_object_history`, `get_incident_details`, `get_frame_evidence`, `get_zone_activity`, `get_telemetry`, `count_events`, `get_mission_summary`, `compare_analysis_runs`.
- Trigger Gemini only on meaningful events; structured JSON outputs; server-side keys; timeout + circuit breaker + token/cost budget + graceful fallback.
- SQL for exact counts/timestamps; `"insufficient evidence"` on missing data; frame text treated as untrusted input.

## Target Pages
1. `/dashboard` — Command Center
2. `/monitoring` — Live Monitoring
3. `/incidents` — Incident Center
4. `/incidents/[id]` — Incident Intelligence
5. `/analyst` — AI Investigator
6. `/replay` — Mission Replay
7. `/simulation` — Simulation Lab
8. `/analytics` — Analytics & Performance Lab
9. `/reports` — Reports
10. `/settings` — Settings

## Build Priorities
- **P0:** Command center, drone simulation & telemetry, frame indexing, contextual memory, security alerts & deduplication, configurable rules, evidence retrieval, object/timestamp search, incident lifecycle, automated tests, docs, deployment readiness.
- **P1:** Real video upload analysis (YOLO11n + ByteTrack), Gemini reasoning, AI Investigator, incident reconstruction, interactive zones, Simulation Lab, reproducible benchmarks.
- **P2 (deferred):** GPU workers, Redis, LangGraph, WebSockets, pgvector, multi-drone, vehicle re-ID.

## Evaluation Experiments
1. Independent frames vs. contextual temporal analysis
2. Per-frame alerts vs. episode-based deduplication
3. Detection-only vs. ByteTrack
4. Frame sampling: 1 FPS vs. 3 FPS vs. 5 FPS
5. Deterministic rules vs. hybrid AI reasoning
6. Structured search vs. semantic retrieval
7. Frequent vs. event-triggered Gemini reasoning
