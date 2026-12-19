# SkySentinel — Drone Security Intelligence Platform

Built for the **FlytBase Agentic AI Engineer** hiring assignment.

- **Live App (Vercel):** **https://skysentinel-tau.vercel.app**
- **Backend API (Railway Docker):** **https://api-production-ad53b685.up.railway.app**
- **GitHub:** **https://github.com/Binit08/SKY_SENTINEL**

SkySentinel turns drone patrol telemetry and recorded site video into **evidence-backed, deduplicated security incidents** with explainable 100-pt priority scores, plain-language operator recommendations, synchronized video replay, and natural-language Q&A powered by **Gemini 2.5 Flash function calling** over 10 validated, read-only SQL tools. All critical alerts, risk scoring, and summaries run **100% deterministically offline** even without an API key.

---

## Bundled Scenarios (6 Live Out of the Box)
| Scenario | Source | Length | Contents / Detections | Incidents |
|---|---|---|---|---:|
| `outdoor-real-v1` | Recorded (YOLO11n + ByteTrack) | 54 s | `17 person, 8 car, 4 bicycle, 1 motorcycle` | 1 (`restricted_zone`) |
| `people-flow-real-v1` | Recorded (YOLO11n + ByteTrack) | 50 s | `34 person` | 2 (`restricted_zone`) |
| `worker-zone-real-v1` | Recorded (YOLO11n + ByteTrack) | 35 s | `25 person` | 2 (`restricted_zone`) |
| `gate-walk-real-v1` | Recorded (YOLO11n + ByteTrack) | 40 s | `29 person` | 0 *(normal/negative clip)* |
| `night-yard-v1` | Simulated (1 frame/s) | 40 s | Overnight patrol (02:15 IST) | 7 *(all overnight rules)* |
| `north-gate-v1` | Simulated (1 frame/s) | 25 s | Daytime gate patrol (ID switch + gap) | 1 (`gate_occupancy`) |

Real source videos come from `intel-iot-devkit/sample-videos` and are pre-processed into compact H.264 clips (`web/public/demo/*.mp4`, ~7.5 MB total) + JSON detections (`scenarios/prerecorded/*.json`).

---

## Quick Start (Local)

### 1. Backend API (FastAPI + SQLite)
```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
# Optional: create .env from .env.example to enable live Gemini 2.5 Flash tool calling
python -m uvicorn app:app --host 127.0.0.1 --port 8100
```
- Interactive OpenAPI docs: `http://127.0.0.1:8100/docs`
- Health check: `http://127.0.0.1:8100/api/health`

### 2. Frontend (Next.js 15 + TypeScript + Tailwind v4)
```bash
cd web
npm install
npm run dev
# Or run production build:
# npm run build && npm run start
```
Open **`http://127.0.0.1:3000`**. Next.js rewrites `/api/*`, `/health/*`, and `/missions/*` to `BACKEND_ORIGIN` (`http://127.0.0.1:8100`) so session cookies remain first-party (`HttpOnly`, `SameSite=Strict`).

### Optional: Re-process Local Video with YOLO11n + ByteTrack
```bash
python -m pip install -r requirements-cv.txt
PYTHONPATH=. python scripts/process_video_yolo.py \
  --input samples/your-clip.mp4 --name my-clip-v1 --max-seconds 40
```
Any JSON written to `scenarios/prerecorded/` loads automatically into `GET /api/scenarios`.

---

## Application Pages (Hero `/` + 10 Operational Routes)
1. **`/`** — Editorial landing hero with mouse-reactive CAD quadcopter & KPI strip
2. **`/dashboard`** — Recording/patrol launcher, summary, KPIs, site view & video, incidents list, telemetry chart *(drone/simulated only)*
3. **`/monitoring`** — Run-follow video & overlay sync, timeline playhead, Draw Zone tool (3+ corners), filtered samples, technical details drawer
4. **`/incidents`** — Filterable incident center (status, severity, zone) with readable activity/incident states
5. **`/incidents/[id]`** — Priority breakdown, recommendation, uncertainty notes, footage around the incident, status workflow, Generate AI Note, status history
6. **`/analyst`** — Grounded Investigator Q&A (exact-time `MM:SS` support, deduplicated incident links, `insufficient_evidence` refusals, expandable tool trace)
7. **`/replay`** — Synced video + overlay scrubber (`?run=&seq=` durable links), seeking indicator, incident jump markers, sample details
8. **`/simulation`** — Test alternate alert settings on recorded data without changing the original; saved immutable analyses
9. **`/analytics`** — Reproducible benchmark charts from `evals/results/latest.json` with qualified summary & expandable raw JSON
10. **`/reports`** — Printable/PDF report with summary, sampled availability, grouped shared recommendations, and high-contrast `@media print`
11. **`/settings`** — Alert thresholds, 24-hour site-time schedule, rule switches, grouping toggle, system status

---

## Testing, Benchmarks & Build
```bash
# Full backend test suite (35 passing tests)
.venv/bin/python -m unittest test_app test_v2 test_m3 test_m4

# Regenerate measured benchmarks -> evals/results/latest.json
.venv/bin/python -m evals.run_benchmarks

# Frontend typecheck & production build (14/14 routes)
cd web && npm run typecheck && npm run build
```

---

## Documentation Index
- **[PRD.md](PRD.md)** — Product Requirements Document (goals, non-goals, FR/NFR, acceptance criteria)
- **[ARCHITECTURE.md](ARCHITECTURE.md)** — Original architecture review, invariants & target production design
- **[SUBMISSION_REPORT.md](SUBMISSION_REPORT.md)** — FlytBase assignment report (ready for PDF / Google Doc export)
- **[DEMO_SCRIPT.md](DEMO_SCRIPT.md)** — 6:30 voiced walkthrough script (~80% demo / ~20% process)
- **[DEPLOYMENT.md](DEPLOYMENT.md)** — Render (Docker) + Vercel deployment guide & cloud limitations
- **[SECURITY.md](SECURITY.md)** — Implemented web/API/OWASP AI controls & honest known gaps
- **[PROJECT_SPEC.md](PROJECT_SPEC.md)** — Initial project specification
- **[backend/postgres_schema.sql](backend/postgres_schema.sql)** — *Unconnected* future PostgreSQL migration schema (live runtime uses **SQLite**)

---

## Honest Runtime Notes
- **Database:** Live runtime uses **SQLite** (`sky.sqlite` locally, `/tmp/sky.sqlite` on Render). `backend/postgres_schema.sql` is a future migration artifact and is **not connected at runtime**.
- **Sources:** `outdoor-real-v1`, `people-flow-real-v1`, `worker-zone-real-v1`, and `gate-walk-real-v1` are **prerecorded fixed-camera clips** processed offline with YOLO11n + ByteTrack (1 frame/s index). `north-gate-v1` and `night-yard-v1` are **simulated** 1 frame/s patrols.
- **No identity or intent:** Track IDs are provisional only; identity, authorization, and intent questions return `insufficient_evidence`.
- **Upload UI removed:** The hosted slim Docker image omits PyTorch/`ultralytics`, so arbitrary video upload was removed from `/monitoring` in favor of the 4 bundled real clips (the backend upload endpoint remains tested by `test_m4.py`).
