# Product Requirements Document (PRD) — SkySentinel

**Status:** Assignment Prototype (v2.0)  
**Last Updated:** 2026-12-19  
**Target:** FlytBase Agentic AI Engineer Hiring Assignment (48-hour build)

---

## 1. Problem Statement
Property owners using docked security drones or fixed perimeter cameras generate continuous video and telemetry. Raw per-frame object detectors create two operational failures:
1. **Alert fatigue:** Every frame containing a person or vehicle fires a duplicate alert, burying genuine incidents.
2. **Missing temporal & evidence context:** Isolated frames miss how activity evolves across tracker ID switches or brief signal dropouts, and operators cannot easily verify *why* an alert fired or ask grounded follow-up questions.

## 2. Product Vision & Value Proposition
**SkySentinel** converts noisy video detections and telemetry into **evidence-backed, deduplicated security incidents** with explainable priority scores, plain-language operator recommendations, synced video replay, and natural-language Q&A strictly grounded in indexed database records.

## 3. Target Users
- **Site Security Operator / Property Owner:** Needs clear alerts, readable timelines, synced footage replay, actionable recommendations, and exportable incident reports — without developer jargon.
- **Technical Evaluator / Engineer:** Needs reproducible benchmarks, transparent AI/CV limitations, deterministic fallbacks, auditable status transitions, and expandable technical details (IDs, citations, tool traces, config hashes).

## 4. Goals & Non-Goals

### Goals (In Scope)
- Process **simulated 1 frame/s patrols** and **prerecorded real video** (YOLO11n + ByteTrack) through a single deterministic rule engine and database schema.
- Deduplicate repeat detections into continuous incidents that tolerate brief visibility gaps (zero time credit) and raw track-ID switches while explicitly disclosing uncertainty.
- Keep all critical alerting and incident indexing **100% functional offline** without external LLM API keys.
- Provide a **native Gemini 2.5 Flash tool-calling Investigator** over 10 validated, read-only SQL tools with clickable timestamp citations and `insufficient_evidence` refusals for identity/intent/missing data.
- Clearly distinguish **recorded footage**, **simulated patrols**, **sampled seconds**, and **model-assisted notes**.

### Non-Goals (Out of Scope for Prototype)
- Live RTSP/WebRTC/MAVLink drone hardware ingestion.
- Personal identity recognition, facial recognition, license-plate reading, or intent inference.
- Multi-drone fleet orchestration or cross-camera vehicle re-identification.
- Enterprise SSO/RBAC (uses session isolation and generic `"operator"` actor attribution in this prototype).
- Live arbitrary video upload inside the hosted slim web deployment (removed from UI to prevent PyTorch OOM crashes on small cloud tiers; 4 real YOLO11n+ByteTrack clips are bundled instead).

## 5. Bundled Scenarios & Data Sources
| Scenario | Source Type | Duration | Contents |
|---|---|---|---|
| `outdoor-real-v1` | Prerecorded (real YOLO11n + ByteTrack) | 54 s | `17 person, 8 car, 4 bicycle, 1 motorcycle` (1 restricted-area incident) |
| `people-flow-real-v1` | Prerecorded (real YOLO11n + ByteTrack) | 50 s | `34 person` (2 restricted-area incidents) |
| `worker-zone-real-v1` | Prerecorded (real YOLO11n + ByteTrack) | 35 s | `25 person` (2 restricted-area incidents) |
| `gate-walk-real-v1` | Prerecorded (real YOLO11n + ByteTrack) | 40 s | `29 person` (0 incidents — normal/negative clip) |
| `night-yard-v1` | Simulated (1 frame/s server clock) | 40 s | Overnight patrol at 02:15 IST triggering 7 incidents |
| `north-gate-v1` | Simulated (1 frame/s server clock) | 25 s | Daytime gate patrol with ID switch (`7 → 24`) and 1 s gap |

## 6. Functional Requirements

### 6.1 Core Pipeline & Storage
- **FR-1 (Atomic commits):** Frame sample, telemetry, events, incidents, cursor, and monotonic `change_log` commit in a single SQLite transaction.
- **FR-2 (Integer timebase):** Every indexed sample stores integer presentation timestamps (`pts_us`, `pts_ms`) for exact range queries.
- **FR-3 (Frozen run config):** Every analysis run records `config_hash`, ruleset, and zone polygons so historical replay never drifts when settings change.
- **FR-4 (Source-aware telemetry):** Fixed-camera recordings never display placeholder drone battery, heading, speed, or altitude as real telemetry.

### 6.2 Security Rules & Priority Scoring (Deterministic)
- **FR-5 (8 Rules):** `gate_occupancy`, `loitering`, `restricted_zone`, `after_hours`, `vehicle_intrusion`, `crowd_formation`, `low_battery`, `signal_loss`.
- **FR-6 (Explainable 100-pt priority score, not a probability):** Zone sensitivity (30), Time of occurrence (20), Activity duration (20), Behavior pattern (20), Related prior incidents (10). Self-excluded (`max(0, prior - 1)`) on episode closure.
- **FR-7 (Incident status workflow):** `open → acknowledged → escalated → closed` with `If-Match` revision locking (`412`), `Idempotency-Key` protection (`409`), required reason on dismiss/close, and append-only `incident_audit`.

### 6.3 Investigator (Agentic AI)
- **FR-8 (10 Read-Only SQL Tools):** `search_events`, `search_frames`, `get_object_history`, `get_incident_details`, `get_frame_evidence`, `get_zone_activity`, `get_telemetry`, `count_events`, `get_mission_summary`, `compare_analysis_runs`.
- **FR-9 (Exact-time queries):** Queries referencing `MM:SS` or `frame N` prefetch and cite that exact one-second sample (or return `insufficient_evidence` when unavailable or out of range).
- **FR-10 (Grounding & refusal):** Speculative questions about identity, authorization, intent, or license plates return `insufficient_evidence`. Model-assisted notes carry an explicit non-independent-confirmation disclaimer.

### 6.4 Application Pages (10 Routes + Editorial Hero `/`)
| Route | Purpose |
|---|---|
| `/` | Brand hero with mouse-reactive CAD quadcopter, real KPI strip, links into the app |
| `/dashboard` | Recording/patrol launcher, one-sentence summary, KPIs, site view & video, incidents list, telemetry chart (simulated/drone only) |
| `/monitoring` | Run-follow video + overlay sync, interactive timeline playhead, Draw Zone tool (3+ corners), filtered sample list, technical details drawer |
| `/incidents` | Filterable incident center (status, severity, zone) with readable activity/incident states |
| `/incidents/[id]` | Priority breakdown, recommended action, uncertainty notes, footage around the incident, status workflow, Generate AI Note, status history |
| `/analyst` | Grounded Investigator Q&A, clickable incident/sample links, collapsible tool trace & exact citations |
| `/replay` | Synchronized video + overlay scrubber (`?run=&seq=` durable links), seeking indicator, incident jump markers, sample details |
| `/simulation` | Test alternate alert settings on recorded data without mutating original analyses; saved analysis history |
| `/analytics` | Reproducible benchmark charts with qualified test-results summary and expandable raw JSON |
| `/reports` | Printable/exportable report with summary, sampled availability, grouped shared recommendations, durable links, high-contrast `@media print` |
| `/settings` | Alert thresholds, 24-hour site-time schedule, rule switches, grouping toggle, system status |

## 7. Non-Functional Requirements
- **Offline resilience:** Critical alerts and summaries work with `GEMINI_API_KEY` unset or Gemini unavailable.
- **Security:** Session-scoped isolation (`HttpOnly`, `SameSite=Strict` cookie or `Authorization: Bearer`), strict CSP, per-session rate limits (`429`), strict tool argument allow-lists, prompt-injection sanitization.
- **Performance:** Indexed frame lookups complete in `<1 ms` on local SQLite; production Next.js build compiles cleanly with 0 TypeScript/lint errors.
- **Honesty & Accessibility:** Minimum `11px` readable contrast on dark charcoal (`#111111`/`#161616`) with burnt orange (`#f05a1f`) accent; clear loading states distinguishing pending data from confirmed empty results.

## 8. Acceptance Criteria (Verified)
- `35/35` automated backend tests passing (`test_app`, `test_v2`, `test_m3`, `test_m4`).
- `14/14` Next.js production routes compiling cleanly (including `/icon.png`).
- All 6 scenarios load dynamically via `GET /api/scenarios` and serve all 4 H.264 annotated demo videos with HTTP `200`.
