# Deployment Guide — SkySentinel

SkySentinel deploys cleanly as two small, independent services:
- **Backend API (`Dockerfile`):** Slim Python 3.12 container with `ffmpeg`/`ffprobe`, FastAPI, SQLite, and bundled benchmark/scenario JSONs (zero PyTorch required).
- **Frontend (`web/`):** Next.js 15 App Router app on Vercel, proxying `/api/*`, `/health/*`, and `/missions/*` to the backend via `BACKEND_ORIGIN` so session cookies stay first-party.

---

## 1. Deploy Backend on Render (Docker)

1. Push the repository to GitHub (confirm `.env`, `samples/`, `uploads/`, and `*.pt` are **not** committed — `.gitignore` already excludes them).
2. In **Render → New → Blueprint** (or **Web Service → Docker**), select the repo root using [render.yaml](render.yaml) and [Dockerfile](Dockerfile).
3. Configure environment variables:

| Variable | Required | Value / Notes |
|---|---|---|
| `SKY_DB` | Yes | `/tmp/sky.sqlite` *(ephemeral on Free/Starter — see §4)* |
| `SKY_SECURE_COOKIE` | Yes | `1` *(adds `Secure` flag to `HttpOnly; SameSite=Strict` session cookies)* |
| `GEMINI_MODEL` | Optional | `gemini-2.5-flash` *(defaults to `gemini-2.5-flash-lite` if omitted)* |
| `GEMINI_API_KEY` | Optional | Your Gemini API key *(if unset, deterministic SQL fallback runs cleanly)* |
| `SKY_ALLOWED_ORIGINS` | Yes | Your Vercel HTTPS URL (e.g. `https://skysentinel.vercel.app`, comma-separated, never `*`) |

4. Wait for Render health check `GET /health/ready` → `200 OK`. Copy your public backend URL (no trailing slash).

*Note:* [Dockerfile](Dockerfile) automatically installs `ffmpeg` (`ffprobe`), creates writable `/app/uploads` for non-root `appuser`, and binds Uvicorn to `${PORT:-8100}` as required by Render/Railway.

---

## 2. Deploy Frontend on Vercel

1. In **Vercel → Add New Project**, import the same GitHub repository.
2. Set **Root Directory** to `web`.
3. Add environment variable:
   - `BACKEND_ORIGIN` = `https://<your-render-service>.onrender.com` *(no trailing slash)*
4. Deploy. All 4 annotated demo clips (`web/public/demo/*.mp4`, ~7.5 MB total), the CAD drone illustration, and the brand logo/favicon deploy automatically as static assets.

---

## 3. Post-Deploy Smoke Checklist (Incognito Window)
- [ ] Open `/` — hero, logo, favicon, and KPI strip (`35/35`) render cleanly.
- [ ] Open `/dashboard` — selector shows all **6** scenarios (4 recorded + 2 simulated).
- [ ] Click **Analyze Recording** on `worker-zone-real-v1` → video plays, 2 incidents appear, summary updates.
- [ ] Open `/incidents/[id]` → click **Acknowledge** → status becomes `ACKNOWLEDGED`, survives refresh.
- [ ] Open `/replay?run=<run_id>&seq=28` → video and schematic align at `00:28`.
- [ ] Open `/analyst` → ask `"What was detected at 00:20?"` (cites exact sample) and `"Who is the person?"` (`Insufficient evidence`).
- [ ] Open `/reports` → Print preview renders dark text on white paper with durable HTTPS `?run=&seq=` links.
- [ ] Open `/analytics` and `/settings` → benchmark charts and system status render cleanly.

---

## 4. Known Cloud Deployment Limitations
- **Ephemeral SQLite on Render Free/Starter:** Restarts or redeploys clear `/tmp/sky.sqlite`. This is fine for the demo because all 6 scenarios are bundled and relaunch fresh in one click. For permanent storage, attach a Render persistent disk or complete the PostgreSQL migration described in [backend/postgres_schema.sql](backend/postgres_schema.sql).
- **Slim Docker image has no PyTorch/`ultralytics`:** The upload UI is intentionally removed from `/monitoring` so reviewers on the hosted app never hit an index-only stub. The backend `/api/videos/upload` route remains for local CV execution and automated tests (`test_m4.py`).
- **Vercel rewrite body cap & timeouts:** Vercel rewrites cap request bodies around ~4.5 MB and enforce proxy timeouts on long requests. Keeping pre-computed YOLO11n+ByteTrack clips in `web/public/demo/` avoids both limits.
- **Render free-tier cold starts:** Free instances sleep after inactivity (~30–60 s wake-up). Open the live link a few minutes before recording or sharing with evaluators.
