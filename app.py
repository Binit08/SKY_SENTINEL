"""SkySentinel FastAPI entrypoint. Preserves starter imports and local CLI behavior.

Run: python -m uvicorn app:app --host 127.0.0.1 --port 8100
"""
import os
import sqlite3
import time

from backend import api as _api
from backend import db as _db
from backend import service as _service
from backend.scenarios import SCENARIOS, Frame

DB = os.getenv("SKY_DB", "sky.sqlite")
STEP_MS = 1000
MAX_BATCH = _service.MAX_BATCH


def clock_ms() -> int:
    return time.monotonic_ns() // 1_000_000


def transaction(write: bool = False):
    return _db.transaction(db_path=DB, write=write)


def run_due() -> None:
    _service.run_due(clock_fn=clock_ms)


def interrupt_running() -> None:
    _service.interrupt_running()


_api.configure_runtime(db_path_fn=lambda: DB, clock_ms_fn=lambda: clock_ms())
app = _api.create_app()

__all__ = [
    "app",
    "DB",
    "STEP_MS",
    "MAX_BATCH",
    "SCENARIOS",
    "Frame",
    "clock_ms",
    "transaction",
    "run_due",
    "interrupt_running",
    "sqlite3",
]
