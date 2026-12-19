# Security & AI Safety Model — SkySentinel

This document describes the **actual implemented controls** in SkySentinel alongside honest gaps that would need closure before production use.

---

## 1. Web & API Security Controls (Implemented)
- **Session isolation:** Every mission, run, frame, incident, event, telemetry row, and streamed video URL verifies ownership against the SHA-256 hash of an opaque session token (`HttpOnly`, `SameSite=Strict`, `max_age=24h`, `Secure` enabled via `SKY_SECURE_COOKIE=1` in HTTPS production) or `Authorization: Bearer` header. Cross-session requests return `404`.
- **Same-origin BFF proxy:** Next.js rewrites `/api/*`, `/health/*`, and `/missions/*` to `BACKEND_ORIGIN`, avoiding cross-origin cookie leaks and keeping `GEMINI_API_KEY` strictly server-side.
- **Strict CORS:** `SKY_ALLOWED_ORIGINS` rejects wildcard `*` and defaults to localhost origins only.
- **HTTP security headers:** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, and strict CSP on the FastAPI legacy console (no `unsafe-inline`).
- **Input validation & safe DB access:** Pydantic v2 (`extra="forbid"`) validates every request body; all SQL queries are parameterized (zero string-interpolated SQL).
- **Concurrency & audit integrity:** Incident status changes enforce `If-Match` revision locking (`412` on stale updates, verified via 4-thread concurrent race test: `1×200, 3×412`), `Idempotency-Key` replay/conflict detection (`409`), and append-only `incident_audit`.
- **Per-session sliding-window rate limits (`429` + `Retry-After`):** Applied to `/questions` (15/min), `/videos/upload` (6/min), and `/benchmarks/run` (3/min).
- **Upload pipeline defenses (`backend/video_pipeline.py`, backend-only):** Extension allow-list (`.mp4/.mov/.webm/.mkv`), container magic-byte checks, streaming byte-size cap (`413`), UUID-renamed storage inside `uploads/` with resolved path boundary checks, fixed-arg `ffprobe`/`ffmpeg` calls (never `shell=True`), cleanup in `finally:`, and 50-job FIFO eviction.
- **Non-root container:** [Dockerfile](Dockerfile) runs Uvicorn as unprivileged `appuser`.
- **Error hygiene:** Raw internal exception messages (`str(exc)`) are logged server-side and never leaked to clients.

## 2. AI & Agentic Safety Controls (OWASP LLM / Agentic Alignment)
- **Deterministic core:** All alerts, risk scores, citations, and one-sentence summaries execute without any LLM dependency.
- **Strict tool allow-lists (ASI02):** `_execute_tool()` validates every Gemini-supplied tool name, enum (`object_class`, `rule_id`, `zone`), and bounded integer before querying SQL. Malformed or injected arguments (e.g., SQLi-like strings) are rejected cleanly (`test_tool_arg_allowlist_blocks_malformed_llm_arguments`).
- **Read-only, run-scoped tools:** All 10 Investigator tools are strictly read-only and locked to the authenticated `run_id` and `owner_hash`.
- **Prompt-injection sanitization:** Frame descriptions and user prompts pass through `sanitize_untrusted_text()`, and the system prompt treats video/frame text as untrusted data.
- **Hallucination & speculation controls:**
  - Exact counts and timestamps come from SQL (`COUNT(*)`, `pts_ms`).
  - Time-specific queries (`"at 00:20"`) prefetch and verify that exact sample.
  - Identity, intent, authorization, and license-plate questions return `insufficient_evidence`.
  - AI annotations validate strict JSON schema, verify referenced `evidence_ids`, reject extra keys, and disclose model-assisted limitations.
- **Bounded spend & failure isolation:** Max 4 agent steps, `20s` timeout, circuit breaker (3 failures → 60s cooldown), `$0.10`/run cap, cached annotations in `ai_annotations`, and deterministic SQL fallback on outages.
- **XSS-safe rendering:** `/analyst` renders Markdown (`**bold**`, `*italic*`, `` `code` ``, `#` headings, links) with pure React elements — never `dangerouslySetInnerHTML`.

## 3. Secrets Handling
- `.env`, `samples/`, `uploads/`, and `*.pt` are gitignored.
- No API keys exist in `web/` or client bundles.

## 4. Honest Known Gaps (Before Production)
- **No user login / SSO / RBAC:** Session tokens isolate demos per browser, but audit records log a generic `"operator"` actor rather than an authenticated named user.
- **Single-instance SQLite:** No encryption-at-rest, automated backup/restore drills, or horizontal HA yet.
- **No independent penetration test or SOC/GDPR retention automation:** Recommended before handling real customer surveillance footage.

## 5. Reporting Issues
For prototype or security issues, open a private report with reproduction steps and affected endpoint/page (do not attach live API keys or `.env` files).
