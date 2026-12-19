# SkySentinel AI · Autonomous Drone Security Analyst Platform

Built for the **FlytBase Agentic AI Engineer** hiring assignment.

SkySentinel AI ingests drone patrol telemetry and frame observations, reasons temporally across track-ID switches and feed gaps, triggers deterministic security/safety alerts with 100-pt explainable risk scores, indexes every frame for time/object search, and provides evidence-backed citations and operator recommendations — **working fully offline without external API keys**, with optional bounded Gemini enrichment.

## Quick Start (Local)

### 1. Backend API (FastAPI + SQLite)
```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m uvicorn app:app --host 127.0.0.1 --port 8100
```
- Legacy console: http://127.0.0.1:8100/
- Interactive OpenAPI docs: http://127.0.0.1:8100/docs

### 2. Frontend Command Center (Next.js 15 + TypeScript + Tailwind)
```bash
cd web
npm install
npm run dev
```
Open **http://127.0.0.1:3000/dashboard**.

Next.js rewrites `/api/*`, `/health/*`, and `/missions/*` to `http://127.0.0.1:8100` so session cookies remain first-party (`HttpOnly`, `SameSite=Strict`).

## Application Pages (10/10)
1. `/dashboard` — Command Center (KPIs, one-sentence summary, live canvas feed, active alerts, battery/altitude chart)
2. `/monitoring` — Live Monitoring (server-owned 1 Hz patrol, polygon zone drawing, telemetry, frame index, bounded FFmpeg video upload)
3. `/incidents` — Incident Center (severity/status/zone filters, risk scores, citations)
4. `/incidents/[id]` — Incident Intelligence (100-pt risk breakdown, recommendation, uncertainty notes, before/during/after frame evidence, `If-Match` lifecycle controls, append-only audit trail)
5. `/analyst` — AI Investigator (natural-language Q&A backed by 10 read-only SQL tools, clickable follow-ups & citations, grounded `insufficient_evidence` refusal)
6. `/replay` — Mission Replay (frame-by-frame scrubber locked to original frozen config, jump-to-incident markers)
7. `/simulation` — Simulation Lab (re-run alternate rules/thresholds/dedup on recorded data without mutating original run, side-by-side Recharts diff)
8. `/analytics` — Analytics & Performance Lab (live charts from reproducible `evals/results/latest.json`)
9. `/reports` — Reports (one-sentence summary, coverage, recommendations, disclosed uncertainty, print/PDF export)
10. `/settings` — Settings (rule thresholds, after-hours schedule, IANA timezone, rule & dedup switches, health status)

## Testing & Benchmarks
```bash
# Run full backend test suite (28+ tests)
.venv/bin/python -m unittest test_app test_v2 test_m3 test_m4 -v

# Re-generate reproducible benchmark metrics (evals/results/latest.json)
.venv/bin/python -m evals.run_benchmarks

# Frontend typecheck & production build
cd web && npm run typecheck && npm run build
```

## Key Docs
- [SUBMISSION_REPORT.md](SUBMISSION_REPORT.md) — Complete assignment report (exportable to PDF / Google Doc)
- [DEMO_SCRIPT.md](DEMO_SCRIPT.md) — 6:30 voiced walkthrough script (80% demo / 20% process)
- [ARCHITECTURE.md](ARCHITECTURE.md) — Architecture review & invariants
- [PROJECT_SPEC.md](PROJECT_SPEC.md) — Structured project specification
- [backend/postgres_schema.sql](backend/postgres_schema.sql) — Production Supabase/PostgreSQL parity schema

## Honest Limitations & Labeling
- Built-in scenarios (`north-gate-v1`, `night-yard-v1`) are **simulated** 1 Hz text/telemetry observations clearly badged in the UI.
- Real video upload extracts and indexes frames via FFmpeg (`.mp4/.mov/.webm/.mkv`, max 50 MB). YOLO11n object detection is optional: without `ultralytics`, uploaded clips run in honest index-only mode without fabricating detections.
- Without `GEMINI_API_KEY`, `/analyst` and incident annotations execute via deterministic SQL tool routing and rule mapping (`mode: "deterministic_sql"` / `"deterministic_fallback"`).
- Raw tracker IDs are scoped per run and never treated as confirmed persistent identities.
