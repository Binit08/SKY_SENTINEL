"""Local simulation. Run one Uvicorn process bound to 127.0.0.1."""
import hashlib
import json
import logging
import os
import secrets
import sqlite3
import time
from contextlib import asynccontextmanager, contextmanager
from pathlib import Path
from threading import Event, Thread
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field

from scenario import SCENARIOS, Frame, Scenario

DB = os.getenv("SKY_DB", "sky.sqlite")
SESSION = "sky_session"
STEP_MS = 1000
MAX_BATCH = 25
SCHEMA = """
CREATE TABLE IF NOT EXISTS missions (
 id TEXT PRIMARY KEY, threshold_ms INTEGER NOT NULL CHECK(threshold_ms>0),
 cursor INTEGER NOT NULL DEFAULT -1, state TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS mission_control (
 id TEXT PRIMARY KEY REFERENCES missions(id), owner_hash TEXT NOT NULL,
 scenario TEXT, status TEXT NOT NULL
 CHECK(status IN ('manual','ready','running','paused','interrupted','complete')),
 due_ms INTEGER,
 CHECK((status='running') = (due_ms IS NOT NULL)),
 CHECK((status='manual') = (scenario IS NULL))
);
CREATE INDEX IF NOT EXISTS next_tick ON mission_control(status,due_ms);
CREATE TABLE IF NOT EXISTS frames (
 mission TEXT REFERENCES missions(id) NOT NULL, seq INTEGER NOT NULL,
 pts_ms INTEGER NOT NULL, object TEXT NOT NULL, data TEXT NOT NULL,
 PRIMARY KEY(mission,seq), UNIQUE(mission,pts_ms)
);
CREATE INDEX IF NOT EXISTS object_search ON frames(mission,object,pts_ms);
CREATE TABLE IF NOT EXISTS incidents (
 mission TEXT NOT NULL, start_seq INTEGER NOT NULL, alert_seq INTEGER NOT NULL,
 end_seq INTEGER, PRIMARY KEY(mission,start_seq),
 FOREIGN KEY(mission,start_seq) REFERENCES frames(mission,seq),
 FOREIGN KEY(mission,alert_seq) REFERENCES frames(mission,seq),
 FOREIGN KEY(mission,end_seq) REFERENCES frames(mission,seq),
 CHECK(start_seq<=alert_seq AND (end_seq IS NULL OR end_seq>=alert_seq))
);
CREATE UNIQUE INDEX IF NOT EXISTS active_gate_episode ON incidents(mission) WHERE end_seq IS NULL;
PRAGMA user_version=1;
"""


@contextmanager
def transaction(write=False):
    con = sqlite3.connect(DB, timeout=5)
    con.row_factory = sqlite3.Row
    try:
        con.execute("PRAGMA foreign_keys=ON")
        if con.execute("PRAGMA user_version").fetchone()[0] == 0:
            con.executescript(SCHEMA)
        con.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        yield con
        con.commit()
    finally:
        con.close()


class Settings(BaseModel):
    threshold_s: int = Field(10, ge=2, le=120)
    scenario: Scenario | None = None


def advance(state, f, threshold):
    # This rule measures gate occupancy, never continuous identity.
    if f.object == "unknown":
        if state and f.seq - state["last"] > 2:
            return {}, "end"
        return state, None
    if f.object != "person" or f.zone != "gate":
        return {}, "end" if state else None
    if not state:
        state = dict(start=f.seq, last=f.seq, observed_ms=0, alerted=False)
    if f.seq == state["last"] + 1:
        state["observed_ms"] += STEP_MS
    state["last"] = f.seq
    if not state["alerted"] and state["observed_ms"] >= threshold:
        state["alerted"] = True
        return state, "alert"
    return state, None


def owner(request: Request, response: Response | None = None):
    token = request.cookies.get(SESSION)
    if not token:
        if response is None:
            raise HTTPException(404, "Unknown mission")
        token = secrets.token_urlsafe(32)
        response.set_cookie(SESSION, token, httponly=True, samesite="strict")
    return hashlib.sha256(token.encode()).hexdigest()


MISSION_SQL = "SELECT * FROM missions JOIN mission_control USING(id) WHERE id=?"


def mission(con, mid, owner_hash):
    row = con.execute(MISSION_SQL + " AND owner_hash=?", (mid, owner_hash)).fetchone()
    if row is None:
        raise HTTPException(404, "Unknown mission")
    return row


def read_frames(con, mid, object=None, start_ms=0, end_ms=3601000, limit=100):
    sql = "SELECT data,pts_ms FROM frames WHERE mission=? AND pts_ms>=? AND pts_ms<?"
    args = [mid, start_ms, end_ms]
    if object is not None:
        sql += " AND object=?"
        args.append(object)
    rows = con.execute(sql + " ORDER BY pts_ms LIMIT ?", (*args, limit))
    return [dict(json.loads(r["data"]), pts_ms=r["pts_ms"]) for r in rows]


def snapshot(con, row):
    mid = row["id"]
    incidents = con.execute("SELECT * FROM incidents WHERE mission=? ORDER BY start_seq", (mid,))
    last = con.execute("SELECT data FROM frames WHERE mission=? AND seq=?", (mid, row["cursor"])).fetchone()
    result = dict(id=mid, cursor=row["cursor"], threshold_s=row["threshold_ms"] // 1000,
                  state=json.loads(row["state"]), frame=json.loads(last[0]) if last else None,
                  incidents=[dict(i) for i in incidents], status=row["status"], scenario=row["scenario"])
    # Only the short, bounded fixture embeds its entire committed history.
    if row["scenario"]:
        count = len(SCENARIOS[row["scenario"]])
        result.update(total_frames=count, frames=read_frames(con, mid, limit=count))
    return result


def store_frames(con, row, frames):
    """Caller holds the writer lock and supplies the next contiguous observations."""
    mid = row["id"]
    state = json.loads(row["state"])
    seq = row["cursor"]
    for f in frames:
        if f.seq != seq + 1:
            raise HTTPException(409, f"Expected frame {seq + 1}")
        seq = f.seq
        con.execute("INSERT INTO frames VALUES(?,?,?,?,?)",
                    (mid, seq, seq * STEP_MS, f.object, f.model_dump_json()))
        before = state
        state, action = advance(before, f, row["threshold_ms"])
        if action == "alert":
            con.execute("INSERT INTO incidents VALUES(?,?,?,NULL)", (mid, state["start"], seq))
        elif action == "end" and before["alerted"]:
            con.execute("UPDATE incidents SET end_seq=? WHERE mission=? AND start_seq=?",
                        (before["last"], mid, before["start"]))
    con.execute("UPDATE missions SET cursor=?,state=? WHERE id=?", (seq, json.dumps(state), mid))


def clock_ms():
    return time.monotonic_ns() // 1_000_000


def run_due():
    now = clock_ms()
    with transaction() as con:
        due = con.execute("SELECT id FROM mission_control WHERE status='running' AND due_ms<=?",
                          (now,)).fetchall()
    for item in due:
        with transaction(True) as con:
            # A pause or another tick may have won the lock since the read.
            row = con.execute(MISSION_SQL, (item["id"],)).fetchone()
            if row["status"] != "running" or row["due_ms"] > now:
                continue
            source = SCENARIOS[row["scenario"]]
            first = row["cursor"] + 1
            count = min(MAX_BATCH, 1 + (now - row["due_ms"]) // STEP_MS)
            batch = source[first:first + count]
            store_frames(con, row, batch)
            done = first + len(batch) == len(source)
            next_due = None if done else row["due_ms"] + len(batch) * STEP_MS
            con.execute("UPDATE mission_control SET status=?,due_ms=? WHERE id=?",
                        ("complete" if done else "running", next_due, row["id"]))


def interrupt_running():
    # Monotonic deadlines only apply in this process. Never catch up across restarts.
    with transaction(True) as con:
        con.execute("UPDATE mission_control SET status='interrupted',due_ms=NULL WHERE status='running'")


def run_clock(stop):
    interrupted = False
    while not stop.wait(0.2):
        try:
            if interrupted:
                interrupt_running()
                interrupted = False
            run_due()
        except sqlite3.Error:
            logging.exception("Patrol clock lost database access")
            interrupted = True
            stop.wait(1)


@asynccontextmanager
async def lifespan(app):
    interrupt_running()
    stop = Event()
    worker = Thread(target=run_clock, args=(stop,), name="patrol-clock")
    worker.start()
    try:
        yield
    finally:
        stop.set()
        worker.join()


app = FastAPI(title="SkySentinel • Local simulation", lifespan=lifespan)


@app.exception_handler(sqlite3.OperationalError)
def unavailable(request, exc):
    return JSONResponse({"detail": "Patrol database unavailable"}, status_code=503)


@app.get("/")
def home():
    return FileResponse(Path(__file__).with_name("index.html"))


@app.get("/health/live")
def health():
    return {"status": "ok"}


@app.get("/health/ready")
def ready():
    with transaction() as con:
        con.execute("SELECT id FROM missions JOIN mission_control USING(id) LIMIT 1")
    return health()


@app.post("/missions", status_code=201)
def create(settings: Settings, request: Request, response: Response):
    mid = str(uuid4())
    key = owner(request, response)
    status = "ready" if settings.scenario else "manual"
    with transaction(True) as con:
        con.execute("INSERT INTO missions(id,threshold_ms) VALUES (?,?)", (mid, settings.threshold_s * 1000))
        con.execute("INSERT INTO mission_control(id,owner_hash,scenario,status) VALUES (?,?,?,?)",
                    (mid, key, settings.scenario, status))
        return snapshot(con, mission(con, mid, key))


@app.get("/missions/{mid}")
def read(mid: str, request: Request):
    with transaction() as con:
        return snapshot(con, mission(con, mid, owner(request)))


def control(mid, request, action):
    key = owner(request)
    with transaction(True) as con:
        row = mission(con, mid, key)
        status = row["status"]
        target = "paused" if action == "pause" else "running"
        if status == target:
            return snapshot(con, row)
        allowed = {"start": ("ready",), "pause": ("running",), "resume": ("paused", "interrupted")}
        if status not in allowed[action]:
            raise HTTPException(409, f"Cannot {action} a {status} mission")
        if action == "start":
            store_frames(con, row, SCENARIOS[row["scenario"]][:1])
        due = clock_ms() + STEP_MS if target == "running" else None
        con.execute("UPDATE mission_control SET status=?,due_ms=? WHERE id=?", (target, due, mid))
        return snapshot(con, mission(con, mid, key))


@app.post("/missions/{mid}/start")
def start(mid: str, request: Request):
    return control(mid, request, "start")


@app.post("/missions/{mid}/pause")
def pause(mid: str, request: Request):
    return control(mid, request, "pause")


@app.post("/missions/{mid}/resume")
def resume(mid: str, request: Request):
    return control(mid, request, "resume")


@app.post("/missions/{mid}/frames")
def ingest(mid: str, f: Frame, request: Request):
    key = owner(request)
    with transaction(True) as con:
        row = mission(con, mid, key)
        if row["scenario"]:
            raise HTTPException(409, "This mission uses server-owned observations")
        if f.seq <= row["cursor"]:
            old = con.execute("SELECT data FROM frames WHERE mission=? AND seq=?", (mid, f.seq)).fetchone()
            if not old or old[0] != f.model_dump_json():
                raise HTTPException(409, "Conflicting replay")
            return snapshot(con, row)
        store_frames(con, row, [f])
        return snapshot(con, mission(con, mid, key))


@app.get("/missions/{mid}/frames")
def search(mid: str, request: Request, object: str | None = None, start_ms: int = Query(0, ge=0),
           end_ms: int = Query(3601000, ge=0), limit: int = Query(100, ge=1, le=500)):
    if end_ms <= start_ms:
        raise HTTPException(422, "Use a nonempty half-open time interval")
    with transaction() as con:
        mission(con, mid, owner(request))
        return read_frames(con, mid, object, start_ms, end_ms, limit)
