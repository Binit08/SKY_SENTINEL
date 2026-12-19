"""FastAPI router and app factory for SkySentinel modular monolith."""
import hashlib
import json
import logging
import os
import secrets
import shutil
import sqlite3
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from pathlib import Path
from threading import Event, Lock, Thread
from typing import Callable

from fastapi import FastAPI, Header, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from pydantic import BaseModel, ConfigDict, Field

from backend import ai_tools
from backend import db as db_mod
from backend import gemini_client
from backend import service
from backend import video_pipeline
from evals import run_benchmarks
from backend.incidents import apply_incident_action, serialize_incident
from backend.models import Frame, IncidentActionRequest, MissionCreate, RerunRequest
from backend.rules import ENGINE_VERSION
from backend.scenarios import SCENARIO_META, SCENARIOS
from backend.temporal import STEP_MS

ROOT_DIR = Path(__file__).resolve().parent.parent
_BENCH_LOCK = Lock()
_RATE_LOCK = Lock()
_RATE_BUCKETS: dict[str, deque[float]] = defaultdict(deque)


def _check_rate_limit(bucket_key: str, max_requests: int, window_s: float = 60.0) -> None:
    """Sliding-window rate limiter to mitigate unbounded consumption / DoW."""
    now = time.monotonic()
    with _RATE_LOCK:
        dq = _RATE_BUCKETS[bucket_key]
        while dq and now - dq[0] > window_s:
            dq.popleft()
        if len(dq) >= max_requests:
            raise HTTPException(
                429,
                f"Rate limit exceeded ({max_requests} requests per {int(window_s)} s). Retry shortly.",
                headers={"Retry-After": str(int(window_s))},
            )
        dq.append(now)
STATIC_DIR = ROOT_DIR / "static"
SESSION_COOKIE = "sky_session"

# Runtime hooks (overridden cleanly by app.py so unit tests can patch app.DB and app.clock_ms)
_db_path_fn: Callable[[], str] = db_mod.get_db_path
_clock_ms_fn: Callable[[], int] = service.clock_ms


def configure_runtime(db_path_fn: Callable[[], str], clock_ms_fn: Callable[[], int]) -> None:
    global _db_path_fn, _clock_ms_fn
    _db_path_fn = db_path_fn
    _clock_ms_fn = clock_ms_fn
    # Keep db_mod.get_db_path synchronized for direct callers
    db_mod.get_db_path = db_path_fn


def _tx(write: bool = False):
    return db_mod.transaction(db_path=_db_path_fn(), write=write)


def _owner(request: Request, response: Response | None = None) -> str:
    """Resolve opaque session token from Authorization header or HttpOnly cookie."""
    auth_header = request.headers.get("authorization", "")
    token = ""
    if auth_header.lower().startswith("bearer "):
        token = auth_header[7:].strip()
    if not token:
        token = request.cookies.get(SESSION_COOKIE, "")
    if not token:
        if response is None:
            raise HTTPException(404, "Unknown mission")
        token = secrets.token_urlsafe(32)
        # TODO(security): In HTTPS production, rename cookie to __Host-sky_session,
        # set secure=True, and pair with a double-submit CSRF token for mutations.
        response.set_cookie(
            SESSION_COOKIE,
            token,
            httponly=True,
            samesite="strict",
            max_age=60 * 60 * 24,  # 24h explicit session expiry
            path="/",
        )
    return hashlib.sha256(token.encode()).hexdigest()


def _run_clock(stop: Event) -> None:
    interrupted = False
    while not stop.wait(0.2):
        try:
            if interrupted:
                service.interrupt_running()
                interrupted = False
            service.run_due(clock_fn=_clock_ms_fn)
        except sqlite3.Error:
            logging.exception("Patrol clock lost database access")
            interrupted = True
            stop.wait(1)


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    try:
        service.interrupt_running()
    except sqlite3.Error:
        logging.exception("Unable to reset running missions on startup")
    stop = Event()
    worker = Thread(target=_run_clock, args=(stop,), name="patrol-clock", daemon=True)
    worker.start()
    try:
        yield
    finally:
        stop.set()
        worker.join(timeout=2)


def _allowed_origins() -> list[str]:
    env_val = os.getenv("SKY_ALLOWED_ORIGINS", "")
    if env_val.strip():
        return [o.strip() for o in env_val.split(",") if o.strip() and o.strip() != "*"]
    return [
        "http://127.0.0.1:3000",
        "http://localhost:3000",
        "http://127.0.0.1:8100",
        "http://localhost:8100",
    ]


def create_app() -> FastAPI:
    app = FastAPI(title="SkySentinel AI • Command Platform", version="2.0.0", lifespan=_lifespan)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=_allowed_origins(),
        allow_credentials=True,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type", "Authorization", "If-Match", "Idempotency-Key"],
        expose_headers=["ETag"],
    )

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        if request.url.path == "/" or request.url.path.endswith(".html"):
            response.headers.setdefault(
                "Content-Security-Policy",
                "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
                "connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
            )
        elif request.url.path.startswith(("/api/", "/missions")):
            response.headers.setdefault("Cache-Control", "no-store")
        return response

    @app.exception_handler(sqlite3.OperationalError)
    def unavailable(_request: Request, _exc: sqlite3.OperationalError):
        return JSONResponse({"detail": "Patrol database unavailable"}, status_code=503)

    if STATIC_DIR.exists():
        app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

    # ── Static starter UI & Health ───────────────────────────────────────────
    @app.get("/")
    def home():
        return FileResponse(ROOT_DIR / "index.html")

    @app.get("/health/live")
    def health_live():
        return {"status": "ok"}

    @app.get("/health/ready")
    def health_ready():
        with _tx() as con:
            con.execute("SELECT id FROM missions JOIN mission_control USING(id) LIMIT 1")
        return {"status": "ok"}

    @app.get("/api/health")
    def api_health():
        db_ok = True
        try:
            with _tx() as con:
                con.execute("SELECT 1").fetchone()
        except sqlite3.Error:
            db_ok = False
        return {
            "status": "ok" if db_ok else "degraded",
            "database": "connected" if db_ok else "unavailable",
            "engine_version": ENGINE_VERSION,
            "ai_provider": gemini_client.provider_status(),
            "video_pipeline": {
                "status": "ready" if shutil.which("ffmpeg") else "ffmpeg_missing",
                "yolo_available": video_pipeline.has_yolo_runtime(),
                "note": (
                    "FFmpeg frame extraction active."
                    + (" YOLO11n available." if video_pipeline.has_yolo_runtime() else " YOLO11n optional (index-only mode).")
                ),
            },
        }

    # ── Scenarios & Missions (legacy + rich API) ─────────────────────────────
    @app.get("/api/scenarios")
    def list_scenarios():
        return [
            {
                "name": meta.name,
                "title": meta.title,
                "description": meta.description,
                "source_type": meta.source_type,
                "capture_anchor_utc": meta.capture_anchor_utc,
                "site_timezone": meta.site_timezone,
                "duration_s": meta.duration_s,
                "highlights": list(meta.highlights),
                "zones": [z.model_dump() for z in meta.zones],
                "model_version": meta.model_version,
                "video_url": meta.video_url,
            }
            for meta in SCENARIO_META.values()
        ]

    @app.get("/api/missions")
    def list_missions(request: Request):
        owner_hash = _owner(request) if (
            request.cookies.get(SESSION_COOKIE) or request.headers.get("authorization")
        ) else None
        if owner_hash is None:
            return []
        with _tx() as con:
            rows = con.execute(
                """SELECT mc.id, mc.title, mc.scenario, mc.source_type, mc.status,
                          mc.active_run_id, mc.site_timezone, mc.capture_anchor_utc,
                          mc.created_at_utc, mc.updated_at_utc, m.cursor, m.threshold_ms,
                          (SELECT COUNT(*) FROM run_incidents ri
                           WHERE ri.run_id = mc.active_run_id AND ri.status != 'closed') AS open_incidents
                   FROM mission_control mc
                   JOIN missions m USING(id)
                   WHERE mc.owner_hash=?
                   ORDER BY mc.created_at_utc DESC, mc.id DESC""",
                (owner_hash,),
            ).fetchall()
            return [dict(r) for r in rows]

    @app.post("/missions", status_code=201)
    @app.post("/api/missions", status_code=201)
    def create_mission_endpoint(settings: MissionCreate, request: Request, response: Response):
        key = _owner(request, response)
        with _tx(write=True) as con:
            snap = service.create_mission(con, key, settings)
            row = service.get_mission_row(con, snap["id"], key)
            if request.url.path.startswith("/api/"):
                run_row = service.get_run_row(con, row["active_run_id"], key)
                return service.rich_run_snapshot(con, run_row)
            return snap

    @app.get("/missions/{mid}")
    def read_mission(mid: str, request: Request):
        with _tx() as con:
            return service.legacy_snapshot(con, service.get_mission_row(con, mid, _owner(request)))

    def _control(mid: str, request: Request, action: str, rich: bool = False):
        key = _owner(request)
        with _tx(write=True) as con:
            row = service.get_mission_row(con, mid, key)
            status = row["status"]
            target = "paused" if action == "pause" else "running"
            if status == target:
                if rich:
                    return service.rich_run_snapshot(con, service.get_run_row(con, row["active_run_id"], key))
                return service.legacy_snapshot(con, row)
            allowed = {"start": ("ready",), "pause": ("running",), "resume": ("paused", "interrupted")}
            if status not in allowed[action]:
                raise HTTPException(409, f"Cannot {action} a {status} mission")
            if action == "start":
                service.store_frames(con, row, list(SCENARIOS[row["scenario"]][:1]))
            due = _clock_ms_fn() + STEP_MS if target == "running" else None
            con.execute(
                "UPDATE mission_control SET status=?, due_ms=?, updated_at_utc=? WHERE id=?",
                (target, due, service.utc_now_iso(), mid),
            )
            con.execute(
                "UPDATE runs SET status=? WHERE id=?",
                (target, row["active_run_id"]),
            )
            updated = service.get_mission_row(con, mid, key)
            if rich:
                return service.rich_run_snapshot(con, service.get_run_row(con, updated["active_run_id"], key))
            return service.legacy_snapshot(con, updated)

    @app.post("/missions/{mid}/start")
    def start_mission(mid: str, request: Request):
        return _control(mid, request, "start")

    @app.post("/missions/{mid}/pause")
    def pause_mission(mid: str, request: Request):
        return _control(mid, request, "pause")

    @app.post("/missions/{mid}/resume")
    def resume_mission(mid: str, request: Request):
        return _control(mid, request, "resume")

    @app.post("/api/missions/{mid}/start")
    def api_start_mission(mid: str, request: Request):
        return _control(mid, request, "start", rich=True)

    @app.post("/api/missions/{mid}/pause")
    def api_pause_mission(mid: str, request: Request):
        return _control(mid, request, "pause", rich=True)

    @app.post("/api/missions/{mid}/resume")
    def api_resume_mission(mid: str, request: Request):
        return _control(mid, request, "resume", rich=True)

    @app.post("/missions/{mid}/frames")
    def ingest_frame(mid: str, f: Frame, request: Request):
        key = _owner(request)
        with _tx(write=True) as con:
            row = service.get_mission_row(con, mid, key)
            if row["scenario"]:
                raise HTTPException(409, "This mission uses server-owned observations")
            if f.seq <= row["cursor"]:
                old = con.execute(
                    "SELECT data FROM frames WHERE mission=? AND seq=?", (mid, f.seq)
                ).fetchone()
                if not old or old[0] != f.model_dump_json():
                    raise HTTPException(409, "Conflicting replay")
                return service.legacy_snapshot(con, row)
            service.store_frames(con, row, [f])
            return service.legacy_snapshot(con, service.get_mission_row(con, mid, key))

    @app.get("/missions/{mid}/frames")
    def search_mission_frames(
        mid: str,
        request: Request,
        object: str | None = None,
        start_ms: int = Query(0, ge=0),
        end_ms: int = Query(3_601_000, ge=0),
        limit: int = Query(100, ge=1, le=500),
    ):
        if end_ms <= start_ms:
            raise HTTPException(422, "Use a nonempty half-open time interval")
        with _tx() as con:
            service.get_mission_row(con, mid, _owner(request))
            return service.read_frames(con, mid, object, start_ms, end_ms, limit)

    @app.get("/api/missions/{mid}/runs")
    def list_mission_runs(mid: str, request: Request):
        key = _owner(request)
        with _tx() as con:
            service.get_mission_row(con, mid, key)
            rows = con.execute(
                """SELECT id, mission_id, label, parent_run_id, config_hash, engine_version,
                          model_version, source_type, status, cursor, total_frames, change_seq,
                          created_at_utc, completed_at_utc,
                          (SELECT COUNT(*) FROM run_incidents ri WHERE ri.run_id = runs.id) AS incident_count,
                          (SELECT COUNT(*) FROM events e WHERE e.run_id = runs.id) AS event_count
                   FROM runs WHERE mission_id=? ORDER BY created_at_utc DESC, rowid DESC""",
                (mid,),
            ).fetchall()
            return [dict(r) for r in rows]

    @app.get("/api/missions/{mid}/telemetry")
    def mission_telemetry(mid: str, request: Request, run_id: str | None = None):
        key = _owner(request)
        with _tx() as con:
            m_row = service.get_mission_row(con, mid, key)
            target_run = run_id or m_row["active_run_id"]
            service.get_run_row(con, target_run, key)
            rows = con.execute(
                "SELECT * FROM telemetry WHERE run_id=? ORDER BY sample_seq",
                (target_run,),
            ).fetchall()
            return [dict(r) for r in rows]

    # ── Scoped Run APIs (Snapshot, Change Log, Search, Evidence, Lifecycle) ─
    @app.get("/api/runs/{run_id}/snapshot")
    def get_run_snapshot(run_id: str, request: Request):
        key = _owner(request)
        with _tx() as con:
            return service.rich_run_snapshot(con, service.get_run_row(con, run_id, key))

    @app.get("/api/runs/{run_id}/changes")
    def get_run_changes(
        run_id: str,
        request: Request,
        after: int = Query(0, ge=0),
        limit: int = Query(100, ge=1, le=500),
    ):
        key = _owner(request)
        with _tx() as con:
            run_row = service.get_run_row(con, run_id, key)
            rows = con.execute(
                """SELECT change_seq, kind, entity_id, payload_json, created_at_utc
                   FROM change_log WHERE run_id=? AND change_seq>?
                   ORDER BY change_seq LIMIT ?""",
                (run_id, after, limit),
            ).fetchall()
            return {
                "run_id": run_id,
                "high_water": run_row["change_seq"],
                "changes": [
                    {
                        "change_seq": r["change_seq"],
                        "kind": r["kind"],
                        "entity_id": r["entity_id"],
                        "payload": json.loads(r["payload_json"]),
                        "created_at_utc": r["created_at_utc"],
                    }
                    for r in rows
                ],
            }

    @app.get("/api/runs/{run_id}/frames")
    def search_run_frames(
        run_id: str,
        request: Request,
        object: str | None = None,
        zone: str | None = None,
        start_ms: int = Query(0, ge=0),
        end_ms: int = Query(3_601_000, ge=0),
        limit: int = Query(200, ge=1, le=1000),
    ):
        if end_ms <= start_ms:
            raise HTTPException(422, "Use a nonempty half-open time interval")
        key = _owner(request)
        with _tx() as con:
            service.get_run_row(con, run_id, key)
            return service.read_run_frames(con, run_id, object, zone, start_ms, end_ms, limit)

    @app.get("/api/runs/{run_id}/events")
    def list_run_events(
        run_id: str,
        request: Request,
        rule_id: str | None = None,
        zone: str | None = None,
        kind: str | None = None,
        start_ms: int = Query(0, ge=0),
        end_ms: int = Query(3_601_000, ge=0),
    ):
        if end_ms <= start_ms:
            raise HTTPException(422, "Use a nonempty half-open time interval")
        key = _owner(request)
        with _tx() as con:
            service.get_run_row(con, run_id, key)
            sql = "SELECT * FROM events WHERE run_id=? AND start_pts_us>=? AND start_pts_us<?"
            args: list = [run_id, start_ms * 1000, end_ms * 1000]
            if rule_id:
                sql += " AND rule_id=?"
                args.append(rule_id)
            if zone:
                sql += " AND zone=?"
                args.append(zone)
            if kind:
                sql += " AND kind=?"
                args.append(kind)
            rows = con.execute(sql + " ORDER BY start_pts_us, start_seq", args).fetchall()
            return [
                {
                    "id": r["id"],
                    "run_id": r["run_id"],
                    "rule_id": r["rule_id"],
                    "kind": r["kind"],
                    "severity": r["severity"],
                    "zone": r["zone"],
                    "track_id": r["track_id"],
                    "start_seq": r["start_seq"],
                    "end_seq": r["end_seq"],
                    "start_pts_us": r["start_pts_us"],
                    "end_pts_us": r["end_pts_us"],
                    "observed_ms": r["observed_ms"],
                    "gap_count": r["gap_count"],
                    "uncertainty": r["uncertainty"],
                    "summary": r["summary"],
                    "details": json.loads(r["details_json"]),
                    "citation": r["citation"],
                    "created_at_utc": r["created_at_utc"],
                }
                for r in rows
            ]

    @app.get("/api/runs/{run_id}/incidents")
    def list_run_incidents(
        run_id: str,
        request: Request,
        status: str | None = None,
        severity: str | None = None,
        zone: str | None = None,
    ):
        key = _owner(request)
        with _tx() as con:
            service.get_run_row(con, run_id, key)
            sql = "SELECT id FROM run_incidents WHERE run_id=?"
            args: list = [run_id]
            if status:
                sql += " AND status=?"
                args.append(status)
            if severity:
                sql += " AND severity=?"
                args.append(severity)
            if zone:
                sql += " AND zone=?"
                args.append(zone)
            rows = con.execute(sql + " ORDER BY risk_score DESC, alert_pts_us ASC", args).fetchall()
            return [serialize_incident(con, r["id"], run_id, include_details=False) for r in rows]

    @app.get("/api/runs/{run_id}/incidents/{inc_id}")
    def get_run_incident(run_id: str, inc_id: str, request: Request, response: Response):
        key = _owner(request)
        with _tx() as con:
            service.get_run_row(con, run_id, key)
            inc = serialize_incident(con, inc_id, run_id, include_details=True)
            response.headers["ETag"] = f'"{inc["version"]}"'
            return inc

    @app.get("/api/runs/{run_id}/evidence/{event_id}")
    def get_event_evidence(
        run_id: str,
        event_id: str,
        request: Request,
        pad_frames: int = Query(2, ge=0, le=10),
    ):
        key = _owner(request)
        with _tx() as con:
            service.get_run_row(con, run_id, key)
            ev = con.execute(
                "SELECT * FROM events WHERE run_id=? AND id=?", (run_id, event_id)
            ).fetchone()
            if ev is None:
                raise HTTPException(404, "Evidence event not found")
            lo = max(0, int(ev["start_seq"]) - pad_frames)
            hi = int(ev["end_seq"]) + pad_frames
            frames = con.execute(
                "SELECT seq, pts_ms, pts_us, data_json FROM run_frames WHERE run_id=? AND seq>=? AND seq<=? ORDER BY seq",
                (run_id, lo, hi),
            ).fetchall()
            telemetry = con.execute(
                "SELECT * FROM telemetry WHERE run_id=? AND sample_seq>=? AND sample_seq<=? ORDER BY sample_seq",
                (run_id, lo, hi),
            ).fetchall()
            return {
                "event": {
                    "id": ev["id"],
                    "rule_id": ev["rule_id"],
                    "kind": ev["kind"],
                    "severity": ev["severity"],
                    "zone": ev["zone"],
                    "start_seq": ev["start_seq"],
                    "end_seq": ev["end_seq"],
                    "summary": ev["summary"],
                    "uncertainty": ev["uncertainty"],
                    "citation": ev["citation"],
                },
                "frames": [
                    dict(json.loads(f["data_json"]), pts_ms=f["pts_ms"], pts_us=f["pts_us"], in_event=ev["start_seq"] <= f["seq"] <= ev["end_seq"])
                    for f in frames
                ],
                "telemetry": [dict(t) for t in telemetry],
            }

    def _incident_mutation(
        run_id: str,
        inc_id: str,
        action: str,
        body: IncidentActionRequest,
        request: Request,
        response: Response,
        if_match: str | None,
        idempotency_key: str | None,
    ):
        key = _owner(request)
        with _tx(write=True) as con:
            service.get_run_row(con, run_id, key)
            result, _status = apply_incident_action(
                con=con,
                owner_hash=key,
                run_id=run_id,
                incident_id=inc_id,
                action=action,
                reason=body.reason,
                actor=body.actor,
                if_match_header=if_match,
                idempotency_key=idempotency_key,
            )
            response.headers["ETag"] = f'"{result["version"]}"'
            return result

    for _action in ("acknowledge", "escalate", "dismiss", "close"):
        def _make_handler(act: str):
            def _handler(
                run_id: str,
                inc_id: str,
                body: IncidentActionRequest,
                request: Request,
                response: Response,
                if_match: str | None = Header(default=None, alias="If-Match"),
                idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
            ):
                return _incident_mutation(
                    run_id, inc_id, act, body, request, response, if_match, idempotency_key
                )
            _handler.__name__ = f"incident_{act}"
            return _handler

        app.post(f"/api/runs/{{run_id}}/incidents/{{inc_id}}/{_action}")(_make_handler(_action))

    # ── Simulation Lab: Re-run & Run Comparison ──────────────────────────────
    @app.post("/api/runs/{run_id}/rerun", status_code=201)
    def rerun_run(run_id: str, req: RerunRequest, request: Request):
        key = _owner(request)
        with _tx(write=True) as con:
            return service.rerun_analysis(con, key, run_id, req)

    @app.get("/api/runs/{run_id}/compare/{other_run_id}")
    def compare_two_runs(run_id: str, other_run_id: str, request: Request):
        key = _owner(request)
        with _tx() as con:
            return service.compare_runs(con, key, run_id, other_run_id)

    # ── M3: Agentic AI, Grounded Investigation & Reports ─────────────────────
    class QuestionRequest(BaseModel):
        model_config = ConfigDict(extra="forbid")
        question: str = Field(min_length=2, max_length=500)

    @app.get("/api/runs/{run_id}/tools")
    def list_ai_tools(run_id: str, request: Request):
        key = _owner(request)
        with _tx() as con:
            service.get_run_row(con, run_id, key)
        return {
            "tools": [
                "search_events",
                "search_frames",
                "get_object_history",
                "get_incident_details",
                "get_frame_evidence",
                "get_zone_activity",
                "get_telemetry",
                "count_events",
                "get_mission_summary",
                "compare_analysis_runs",
            ]
        }

    @app.get("/api/runs/{run_id}/summary")
    def get_run_summary(run_id: str, request: Request):
        key = _owner(request)
        with _tx() as con:
            return ai_tools.get_mission_summary(con, key, run_id)

    @app.get("/api/runs/{run_id}/zone-activity")
    def get_zone_activity_endpoint(
        run_id: str,
        request: Request,
        zone: str = Query(..., min_length=1, max_length=64),
        start_ms: int = Query(0, ge=0),
        end_ms: int = Query(3_601_000, ge=0),
    ):
        if end_ms <= start_ms:
            raise HTTPException(422, "Use a nonempty half-open time interval")
        key = _owner(request)
        with _tx() as con:
            return ai_tools.get_zone_activity(con, key, run_id, zone, start_ms, end_ms)

    @app.get("/api/runs/{run_id}/object-history")
    def get_object_history_endpoint(
        run_id: str,
        request: Request,
        object: str = Query(..., min_length=1, max_length=32),
        zone: str | None = Query(None, max_length=64),
    ):
        key = _owner(request)
        with _tx() as con:
            return ai_tools.get_object_history(con, key, run_id, object, zone)

    @app.post("/api/runs/{run_id}/questions")
    def ask_analyst(run_id: str, body: QuestionRequest, request: Request):
        key = _owner(request)
        _check_rate_limit(f"q:{key}", max_requests=15, window_s=60.0)
        with _tx(write=True) as con:
            return gemini_client.answer_question(con, key, run_id, body.question)

    @app.post("/api/runs/{run_id}/incidents/{inc_id}/annotate")
    def annotate_run_incident(run_id: str, inc_id: str, request: Request):
        key = _owner(request)
        with _tx(write=True) as con:
            return gemini_client.annotate_incident(con, key, run_id, inc_id)

    # ── M4: Reproducible Benchmarks & Bounded Video Pipeline ─────────────────
    @app.get("/api/benchmarks/latest")
    def get_latest_benchmarks():
        path = run_benchmarks.RESULTS_PATH
        if not path.exists():
            raise HTTPException(404, "No benchmark artifact generated yet. Run POST /api/benchmarks/run.")
        return json.loads(path.read_text(encoding="utf-8"))

    @app.post("/api/benchmarks/run")
    def execute_benchmarks(request: Request):
        client_id = request.client.host if request.client else "unknown"
        _check_rate_limit(f"bench:{client_id}", max_requests=3, window_s=60.0)
        if not _BENCH_LOCK.acquire(blocking=False):
            raise HTTPException(409, "A benchmark run is already in progress.")
        try:
            return run_benchmarks.run_all(save=True)
        finally:
            _BENCH_LOCK.release()

    @app.post("/api/videos/upload", status_code=202)
    async def upload_video(
        request: Request,
        response: Response,
        filename: str = Query(..., min_length=1, max_length=180),
        fps: int = Query(1, ge=1, le=5),
    ):
        key = _owner(request, response)
        _check_rate_limit(f"upload:{key}", max_requests=6, window_s=60.0)
        content_len = request.headers.get("content-length")
        if content_len and content_len.isdigit() and int(content_len) > video_pipeline.MAX_UPLOAD_BYTES:
            raise HTTPException(413, f"File exceeds maximum size limit ({video_pipeline.MAX_UPLOAD_BYTES // (1024 * 1024)} MB).")
        # Stream chunks to prevent unbounded memory growth on chunked requests without Content-Length
        buf = bytearray()
        async for chunk in request.stream():
            if len(buf) + len(chunk) > video_pipeline.MAX_UPLOAD_BYTES:
                raise HTTPException(413, f"File exceeds maximum size limit ({video_pipeline.MAX_UPLOAD_BYTES // (1024 * 1024)} MB).")
            buf.extend(chunk)
        return video_pipeline.enqueue_video_job(key, filename, bytes(buf), fps=fps)

    @app.get("/api/jobs/{job_id}")
    def get_video_job(job_id: str, request: Request):
        return video_pipeline.get_job(_owner(request), job_id)

    @app.get("/api/jobs/{job_id}/video")
    def stream_job_video(job_id: str, request: Request):
        video_path = video_pipeline.get_job_video_path(_owner(request), job_id)
        return FileResponse(
            str(video_path),
            media_type="video/mp4",
            headers={
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "private, no-store",
            },
        )

    @app.post("/api/jobs/{job_id}/cancel")
    def cancel_video_job(job_id: str, request: Request):
        return video_pipeline.cancel_job(_owner(request), job_id)

    return app
