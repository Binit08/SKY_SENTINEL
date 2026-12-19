"""SQLite transaction helper and schema initialization/migration."""
import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path

SCHEMA_PATH = Path(__file__).with_name("schema.sql")


def get_db_path() -> str:
    return os.getenv("SKY_DB", "sky.sqlite")


def _migrate_v1_to_v2(con: sqlite3.Connection) -> None:
    """Safely upgrade an existing v1 SQLite database in place."""
    cols = {r[1] for r in con.execute("PRAGMA table_info(mission_control)").fetchall()}
    additions = [
        ("title", "TEXT NOT NULL DEFAULT 'Untitled patrol'"),
        ("source_type", "TEXT NOT NULL DEFAULT 'simulated'"),
        ("active_run_id", "TEXT"),
        ("site_timezone", "TEXT NOT NULL DEFAULT 'Asia/Kolkata'"),
        ("capture_anchor_utc", "TEXT"),
        ("created_at_utc", "TEXT NOT NULL DEFAULT ''"),
        ("updated_at_utc", "TEXT NOT NULL DEFAULT ''"),
    ]
    for col, ddl in additions:
        if col not in cols:
            con.execute(f"ALTER TABLE mission_control ADD COLUMN {col} {ddl}")
    con.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))


def ensure_schema(con: sqlite3.Connection) -> None:
    version = con.execute("PRAGMA user_version").fetchone()[0]
    if version == 0:
        con.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))
    elif version == 1:
        _migrate_v1_to_v2(con)


@contextmanager
def transaction(db_path: str | None = None, write: bool = False):
    path = db_path if db_path is not None else get_db_path()
    con = sqlite3.connect(path, timeout=5)
    con.row_factory = sqlite3.Row
    try:
        con.execute("PRAGMA foreign_keys=ON")
        ensure_schema(con)
        con.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        yield con
        con.commit()
    except Exception:
        if con.in_transaction:
            con.rollback()
        raise
    finally:
        con.close()
