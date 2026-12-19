# Deployment Guide — SkySentinel

SkySentinel is deployed as two lightweight services connected via a first-party proxy:
- **Frontend (Vercel):** **`https://skysentinel-tau.vercel.app`** (`binit08s-projects/skysentinel`, Root Directory: `web`)
- **Backend API (Railway Docker):** **`https://api-production-ad53b685.up.railway.app`** (project `skysentinel-api`, service `api`, region `ams`)
- **Source Repository (GitHub):** **`https://github.com/Binit08/SKY_SENTINEL`** (`master` branch)

Vercel rewrites `/api/*`, `/health/*`, and `/missions/*` to `BACKEND_ORIGIN` so `HttpOnly; SameSite=Strict; Secure` session cookies stay first-party and `GEMINI_API_KEY` stays strictly server-side.

---

## 1. Backend Deployment — Railway (Docker, Live)

Deployed straight from the repository root using [Dockerfile](Dockerfile), [railway.toml](railway.toml), and [.dockerignore](.dockerignore) (excludes `.env`, `.venv/`, `web/`, `samples/`, `uploads/`, and `*.sqlite`).

### Configured Environment Variables (Railway → `api` → Variables)
| Variable | Value / Source | Purpose |
|---|---|---|
| `SKY_DB` | `/tmp/sky.sqlite` | SQLite database path *(ephemeral on restarts — see §4)* |
| `SKY_SECURE_COOKIE` | `1` | Adds `Secure` flag to session cookies for HTTPS |
| `GEMINI_MODEL` | `gemini-2.5-flash` | Gemini model used by Investigator & AI Note |
| `GEMINI_API_KEY` | *(secret — set in Railway dashboard)* | Enables live Gemini 2.5 Flash tool calling (optional; deterministic SQL fallback runs if unset) |
| `SKY_ALLOWED_ORIGINS` | `https://skysentinel-tau.vercel.app` | Strict CORS allow-list (never `*`) |

### Container Details
- **Base image:** `python:3.12-slim` + `ffmpeg`/`ffprobe` (zero PyTorch in slim image).
- **Runtime user:** Non-root `appuser` with writable `/app/uploads`.
- **Port binding:** `sh -c "uvicorn app:app --host 0.0.0.0 --port ${PORT:-8100}"`.
- **Health check:** `GET /health/ready` (`healthcheckTimeout = 60`, `restartPolicyType = ON_FAILURE`).

### Redeploy via CLI
```bash
source "$HOME/.railway/env"
railway up --service api --detach
railway status
```

*(Note: Railway CLI printed a deprecation warning for `railway.toml` in favor of `.railway/railway.ts` IaC; `railway.toml` continues working until 2027-01-01.)*

---

## 2. Frontend Deployment — Vercel (Live)

Connected to **`Binit08/SKY_SENTINEL`** (`master` branch auto-deploys on push).

- **Project:** `binit08s-projects/skysentinel`
- **Root Directory:** `web`
- **Framework:** Next.js 15 (`14/14` routes compiled, including `/icon.png`)
- **Production Environment Variable:**
  - `BACKEND_ORIGIN` = `https://api-production-ad53b685.up.railway.app` *(no trailing slash)*
- **Static Assets Bundled in CDN:**
  - `web/public/demo/{outdoor-real-v1,people-flow-real-v1,worker-zone-real-v1,gate-walk-real-v1}.mp4` (~7.5 MB total)
  - `web/public/images/skysentinel-logo.png` and `web/src/app/icon.png`

### Redeploy via CLI
```bash
cd web
vercel deploy --prod --yes --scope binit08s-projects
```

---

## 3. Verified Production Checks (2026-12-20)
- **Routes & Assets (16/16 HTTP `200`):** `/`, `/dashboard`, `/monitoring`, `/incidents`, `/analyst`, `/replay`, `/simulation`, `/analytics`, `/reports`, `/settings`, `/icon.png`, `/images/skysentinel-logo.png`, and all 4 `/demo/*.mp4` videos.
- **API Proxy (Vercel → Railway):**
  - `GET /api/health` → `200` (`database: connected`, `engine_version: rules-v2`, `ai_provider: gemini / gemini-2.5-flash / ready`, `video_pipeline: ready`)
  - `GET /api/scenarios` → `200` (all 6 scenarios live)
- **Session Cookies & End-to-End Flow:**
  - Verified `set-cookie: sky_session=...; HttpOnly; Max-Age=86400; Path=/; SameSite=strict; Secure`
  - Verified mission create/start (`worker-zone-real-v1`), `snapshot` (`200`), `summary` (`200`), `telemetry` (`200`), and live `gemini_agent` tool calling (`search_frames`).

---

## 4. Known Cloud Behavior & Hardening Notes
- **Railway Free tier idle sleep:** Sleeps after ~5–10 min of inactivity and **auto-wakes** on the next incoming request (typically a few seconds).
- **Ephemeral `/tmp/sky.sqlite`:** Restarts/redeploys clear previously launched runs. The UI (`77b36f7`) automatically detects stale `activeMissionId`/`activeRunId` values, clears them, and stops `404` polling so recovery is seamless. To persist runs across restarts, attach a free 0.5 GB Railway Volume at `/data` and set `SKY_DB=/data/sky.sqlite`.
- **No PyTorch in slim cloud container:** All 4 real videos are pre-processed offline with YOLO11n + ByteTrack and bundled in `web/public/demo/`. The user upload UI is removed from `/monitoring` so reviewers never encounter an index-only stub.
- **Security housekeeping:**
  - Rotate `GEMINI_API_KEY` in Google AI Studio and update it directly via the Railway dashboard **Variables** UI (avoid passing secrets in CLI flags that echo stdout).
  - Enable 2FA on Vercel: `https://vercel.com/account/settings/authentication?setup=authenticator`.

---

## 5. Alternative Deployment Option — Render
[render.yaml](render.yaml) is retained in the repo if you ever want to deploy the exact same [Dockerfile](Dockerfile) to Render (`SKY_DB=/tmp/sky.sqlite`, `SKY_SECURE_COOKIE=1`, `GEMINI_MODEL=gemini-2.5-flash`, `SKY_ALLOWED_ORIGINS`, `GEMINI_API_KEY`).
