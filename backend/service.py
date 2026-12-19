"""Core transactional mission/run runner, queries, rerun simulation, and run comparison."""
import hashlib
import json
import sqlite3
import time
from typing import Any
from uuid import uuid4

from fastapi import HTTPException

from backend.db import transaction
from backend.incidents import serialize_incident, utc_now_iso
from backend.models import Frame, MissionCreate, RerunRequest, RuleConfig, ZoneConfig
from backend.rules import ENGINE_VERSION, format_citation
from backend.scenarios import DEFAULT_ZONES, SCENARIO_META, SCENARIOS
from backend.temporal import STEP_MS, STEP_US, EpisodeAction, step_temporal_engine

MAX_BATCH = 25

MISSION_SQL = (
    "SELECT m.id, m.threshold_ms, m.cursor, m.state, "
    "mc.owner_hash, mc.title, mc.scenario, mc.source_type, mc.status, mc.due_ms, "
    "mc.active_run_id, mc.site_timezone, mc.capture_anchor_utc, "
    "mc.created_at_utc, mc.updated_at_utc "
    "FROM missions m JOIN mission_control mc USING(id) WHERE m.id=?"
)


def clock_ms() -> int:
    return time.monotonic_ns() // 1_000_000


def _config_hash(cfg: RuleConfig, zones: list[ZoneConfig]) -> str:
    payload = {
        "engine_version": ENGINE_VERSION,
        "rules": cfg.model_dump(),
        "zones": [z.model_dump() for z in zones],
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()[:16]


def _content_hash(f: Frame) -> str:
    return hashlib.sha256(f.model_dump_json().encode()).hexdigest()[:16]


def _short_id(prefix: str) -> str:
    return f"{prefix}_{uuid4().hex[:10]}"


def _append_change(
    con: sqlite3.Connection,
    run_id: str,
    mission_id: str,
    kind: str,
    entity_id: str | None = None,
    payload: dict[str, Any] | None = None,
) -> int:
    row = con.execute("SELECT change_seq FROM runs WHERE id=?", (run_id,)).fetchone()
    next_seq = int(row["change_seq"]) + 1
    con.execute("UPDATE runs SET change_seq=? WHERE id=?", (next_seq, run_id))
    con.execute(
        """INSERT INTO change_log (run_id, change_seq, mission_id, kind, entity_id, payload_json, created_at_utc)
           VALUES (?,?,?,?,?,?,?)""",
        (run_id, next_seq, mission_id, kind, entity_id, json.dumps(payload or {}), utc_now_iso()),
    )
    return next_seq


def get_mission_row(con: sqlite3.Connection, mid: str, owner_hash: str) -> sqlite3.Row:
    row = con.execute(MISSION_SQL + " AND mc.owner_hash=?", (mid, owner_hash)).fetchone()
    if row is None:
        raise HTTPException(404, "Unknown mission")
    return row


def get_run_row(con: sqlite3.Connection, run_id: str, owner_hash: str) -> sqlite3.Row:
    row = con.execute(
        """SELECT r.*, mc.owner_hash, mc.title AS mission_title, mc.scenario,
                  mc.site_timezone, mc.capture_anchor_utc, mc.status AS mission_status
           FROM runs r
           JOIN mission_control mc ON mc.id = r.mission_id
           WHERE r.id=? AND mc.owner_hash=?""",
        (run_id, owner_hash),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "Unknown run")
    return row


def _apply_episode_actions(
    con: sqlite3.Connection,
    run_id: str,
    mission_id: str,
    actions: list[EpisodeAction],
) -> None:
    now = utc_now_iso()
    for act in actions:
        start_pts_us = act.start_seq * STEP_US
        end_seq_val = act.end_seq if act.end_seq is not None else act.alert_seq
        end_pts_us = end_seq_val * STEP_US

        if act.action == "open_incident":
            event_id = _short_id("E")
            event_key = f"open:{act.episode_key}"
            citation = format_citation(
                run_id, event_id, act.start_seq, act.alert_seq, start_pts_us, act.alert_seq * STEP_US
            )
            con.execute(
                """INSERT OR IGNORE INTO events
                   (id, run_id, mission_id, event_key, rule_id, kind, severity, zone, track_id,
                    start_seq, end_seq, start_pts_us, end_pts_us, observed_ms, gap_count,
                    uncertainty, summary, details_json, citation, created_at_utc)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    event_id, run_id, mission_id, event_key, act.rule_id, "alert_triggered",
                    act.risk["severity"], act.zone, act.track_id,
                    act.start_seq, act.alert_seq, start_pts_us, act.alert_seq * STEP_US,
                    act.observed_ms, act.gap_count, act.uncertainty, act.summary,
                    json.dumps(act.details), citation, now,
                ),
            )
            ev_row = con.execute(
                "SELECT id, citation FROM events WHERE run_id=? AND event_key=?",
                (run_id, event_key),
            ).fetchone()
            ev_id, ev_citation = ev_row["id"], ev_row["citation"]

            inc_id = _short_id("INC")
            con.execute(
                """INSERT OR IGNORE INTO run_incidents
                   (id, run_id, mission_id, rule_id, episode_key, title, severity, status,
                    version, risk_score, risk_breakdown_json, uncertainty_notes, zone, track_id,
                    start_seq, alert_seq, end_seq, start_pts_us, alert_pts_us, end_pts_us,
                    observed_ms, citation, created_at_utc, updated_at_utc)
                   VALUES (?,?,?,?,?,?,?,'open',1,?,?,?,?,?,?,?,NULL,?,?,NULL,?,?,?,?)""",
                (
                    inc_id, run_id, mission_id, act.rule_id, act.episode_key, act.title,
                    act.risk["severity"], act.risk["total"], json.dumps(act.risk),
                    act.uncertainty, act.zone, act.track_id,
                    act.start_seq, act.alert_seq, start_pts_us, act.alert_seq * STEP_US,
                    act.observed_ms, ev_citation, now, now,
                ),
            )
            inc_row = con.execute(
                "SELECT id FROM run_incidents WHERE run_id=? AND rule_id=? AND zone=? AND episode_key=?",
                (run_id, act.rule_id, act.zone, act.episode_key),
            ).fetchone()
            con.execute(
                "INSERT OR IGNORE INTO incident_evidence (run_id, incident_id, event_id) VALUES (?,?,?)",
                (run_id, inc_row["id"], ev_id),
            )
            _append_change(
                con, run_id, mission_id, "incident_opened", inc_row["id"],
                {"rule_id": act.rule_id, "severity": act.risk["severity"], "zone": act.zone},
            )

        elif act.action == "end_incident":
            event_id = _short_id("E")
            event_key = f"end:{act.episode_key}:{end_seq_val}"
            citation = format_citation(
                run_id, event_id, act.start_seq, end_seq_val, start_pts_us, end_pts_us
            )
            con.execute(
                """INSERT OR IGNORE INTO events
                   (id, run_id, mission_id, event_key, rule_id, kind, severity, zone, track_id,
                    start_seq, end_seq, start_pts_us, end_pts_us, observed_ms, gap_count,
                    uncertainty, summary, details_json, citation, created_at_utc)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    event_id, run_id, mission_id, event_key, act.rule_id, "episode_ended",
                    act.risk["severity"], act.zone, act.track_id,
                    act.start_seq, end_seq_val, start_pts_us, end_pts_us,
                    act.observed_ms, act.gap_count, act.uncertainty, act.summary,
                    json.dumps(act.details), citation, now,
                ),
            )
            inc_row = con.execute(
                """SELECT id, status FROM run_incidents
                   WHERE run_id=? AND rule_id=? AND zone=? AND episode_key=?""",
                (run_id, act.rule_id, act.zone, act.episode_key),
            ).fetchone()
            if inc_row:
                # Never reopen or overwrite operator resolution status; update episode end,
                # accumulated uncertainty notes, and finalized risk breakdown from the full episode.
                con.execute(
                    """UPDATE run_incidents
                       SET end_seq=?, end_pts_us=?, observed_ms=?,
                           uncertainty_notes=?, risk_score=?, risk_breakdown_json=?,
                           severity=?, updated_at_utc=?
                       WHERE id=? AND run_id=?""",
                    (
                        act.end_seq,
                        end_pts_us,
                        act.observed_ms,
                        act.uncertainty,
                        act.risk["total"],
                        json.dumps(act.risk),
                        act.risk["severity"],
                        now,
                        inc_row["id"],
                        run_id,
                    ),
                )
                ev_row = con.execute(
                    "SELECT id FROM events WHERE run_id=? AND event_key=?",
                    (run_id, event_key),
                ).fetchone()
                if ev_row:
                    con.execute(
                        "INSERT OR IGNORE INTO incident_evidence (run_id, incident_id, event_id) VALUES (?,?,?)",
                        (run_id, inc_row["id"], ev_row["id"]),
                    )
                _append_change(
                    con, run_id, mission_id, "incident_episode_ended", inc_row["id"],
                    {"end_seq": act.end_seq, "observed_ms": act.observed_ms},
                )


def create_mission(con: sqlite3.Connection, owner_hash: str, req: MissionCreate) -> dict[str, Any]:
    if req.scenario is not None and req.scenario not in SCENARIO_META:
        raise HTTPException(422, f"Unknown scenario '{req.scenario}'.")
    mid = str(uuid4())
    run_id = _short_id("R")
    meta = SCENARIO_META.get(req.scenario) if req.scenario else None
    source_type = meta.source_type if meta else "simulated"
    status = "ready" if req.scenario else "manual"
    title = req.title or (meta.title if meta else "Manual Patrol")
    site_tz = req.site_timezone if req.rule_config is None else req.rule_config.site_timezone
    capture_anchor = req.capture_anchor_utc or (meta.capture_anchor_utc if meta else None)
    total_frames = len(meta.frames) if meta else None

    if req.rule_config is not None:
        cfg = req.rule_config
    else:
        cfg = RuleConfig(gate_occupancy_s=req.threshold_s, site_timezone=site_tz)

    zones = list(req.zones) if req.zones else list(meta.zones if meta else DEFAULT_ZONES)
    cfg_hash = _config_hash(cfg, zones)
    now = utc_now_iso()

    con.execute(
        "INSERT INTO missions(id, threshold_ms) VALUES (?,?)",
        (mid, cfg.gate_occupancy_s * 1000),
    )
    con.execute(
        """INSERT INTO mission_control
           (id, owner_hash, title, scenario, source_type, status, active_run_id,
            site_timezone, capture_anchor_utc, created_at_utc, updated_at_utc)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
        (mid, owner_hash, title, req.scenario, source_type, status, run_id,
         site_tz, capture_anchor, now, now),
    )
    con.execute(
        """INSERT INTO runs
           (id, mission_id, label, config_hash, rule_config_json, zones_json,
            engine_version, model_version, source_type, status, cursor, total_frames,
            change_seq, state_json, created_at_utc)
           VALUES (?,?,?,?,?,?,?,?,?,?,-1,?,0,'{}',?)""",
        (
            run_id, mid, "Baseline run", cfg_hash,
            cfg.model_dump_json(),
            json.dumps([z.model_dump() for z in zones]),
            ENGINE_VERSION, meta.model_version if meta else "none",
            source_type, status, total_frames, now,
        ),
    )
    _append_change(con, run_id, mid, "mission_created", mid, {"scenario": req.scenario, "status": status})
    return legacy_snapshot(con, get_mission_row(con, mid, owner_hash))


def store_frames(
    con: sqlite3.Connection,
    row: sqlite3.Row,
    frames: list[Frame],
    write_legacy: bool = True,
    target_run_id: str | None = None,
) -> None:
    """Caller holds the write lock and supplies contiguous next observations."""
    mid = row["id"]
    run_id = target_run_id or row["active_run_id"]
    run_row = con.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
    if run_row is None:
        raise HTTPException(500, "Active run missing for mission")

    cfg = RuleConfig.model_validate_json(run_row["rule_config_json"])
    zones = [ZoneConfig.model_validate(z) for z in json.loads(run_row["zones_json"])]
    mem = json.loads(run_row["state_json"])
    seq = int(run_row["cursor"])
    capture_anchor = row["capture_anchor_utc"]
    prior_count = con.execute(
        "SELECT COUNT(*) FROM run_incidents WHERE run_id=?", (run_id,)
    ).fetchone()[0]

    for f in frames:
        if f.seq != seq + 1:
            raise HTTPException(409, f"Expected frame {seq + 1}")
        seq = f.seq
        pts_ms = seq * STEP_MS
        pts_us = seq * STEP_US
        raw_json = f.model_dump_json()

        con.execute(
            """INSERT INTO run_frames
               (run_id, seq, mission_id, pts_us, pts_ms, object, zone, analyzed, content_hash, data_json)
               VALUES (?,?,?,?,?,?,?,1,?,?)""",
            (run_id, seq, mid, pts_us, pts_ms, f.object, f.zone, _content_hash(f), raw_json),
        )
        con.execute(
            """INSERT OR IGNORE INTO telemetry
               (mission_id, run_id, sample_seq, pts_us, battery_pct, signal_ok, altitude_m,
                lat, lon, heading_deg, speed_mps, mode, source_type)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,'patrol',?)""",
            (
                mid, run_id, seq, pts_us, f.battery_pct,
                0 if f.signal_ok is False else 1,
                f.altitude_m, f.lat, f.lon, f.heading_deg, f.speed_mps,
                run_row["source_type"],
            ),
        )

        if write_legacy:
            con.execute(
                "INSERT INTO frames VALUES(?,?,?,?,?)",
                (mid, seq, pts_ms, f.object, raw_json),
            )

        before_legacy = dict(mem.get("gate_legacy") or {})
        mem, legacy_action, actions = step_temporal_engine(
            mem, f, cfg, zones, capture_anchor, prior_incidents_count=prior_count
        )
        if write_legacy:
            if legacy_action == "alert":
                legacy_state = mem["gate_legacy"]
                con.execute(
                    "INSERT INTO incidents VALUES(?,?,?,NULL)",
                    (mid, legacy_state["start"], seq),
                )
            elif legacy_action == "end" and before_legacy.get("alerted"):
                con.execute(
                    "UPDATE incidents SET end_seq=? WHERE mission=? AND start_seq=?",
                    (before_legacy["last"], mid, before_legacy["start"]),
                )

        if actions:
            _apply_episode_actions(con, run_id, mid, actions)
            prior_count += sum(1 for a in actions if a.action == "open_incident")

    now = utc_now_iso()
    con.execute(
        "UPDATE runs SET cursor=?, state_json=? WHERE id=?",
        (seq, json.dumps(mem), run_id),
    )
    _append_change(con, run_id, mid, "frames_committed", None, {"cursor": seq, "count": len(frames)})
    if write_legacy:
        con.execute(
            "UPDATE missions SET cursor=?, state=? WHERE id=?",
            (seq, json.dumps(mem), mid),
        )
        con.execute("UPDATE mission_control SET updated_at_utc=? WHERE id=?", (now, mid))


def read_frames(
    con: sqlite3.Connection,
    mid: str,
    object_filter: str | None = None,
    start_ms: int = 0,
    end_ms: int = 3_601_000,
    limit: int = 100,
) -> list[dict[str, Any]]:
    sql = "SELECT data, pts_ms FROM frames WHERE mission=? AND pts_ms>=? AND pts_ms<?"
    args: list[Any] = [mid, start_ms, end_ms]
    if object_filter is not None:
        sql += " AND object=?"
        args.append(object_filter)
    rows = con.execute(sql + " ORDER BY pts_ms LIMIT ?", (*args, limit))
    return [dict(json.loads(r["data"]), pts_ms=r["pts_ms"]) for r in rows]


def read_run_frames(
    con: sqlite3.Connection,
    run_id: str,
    object_filter: str | None = None,
    zone_filter: str | None = None,
    start_ms: int = 0,
    end_ms: int = 3_601_000,
    limit: int = 200,
) -> list[dict[str, Any]]:
    """Query run frames by time, object, and zone — matching secondary `detections[]` too."""
    sql = (
        "SELECT data_json, pts_ms, pts_us, analyzed, content_hash, object, zone "
        "FROM run_frames WHERE run_id=? AND pts_ms>=? AND pts_ms<? ORDER BY pts_us"
    )
    rows = con.execute(sql, (run_id, start_ms, end_ms)).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        data = json.loads(r["data_json"])
        if object_filter or zone_filter:
            dets = data.get("detections") or []
            det_match = any(
                (not object_filter or d.get("object") == object_filter)
                and (not zone_filter or str(d.get("zone") or r["zone"]) == zone_filter)
                for d in dets
            )
            primary_match = (
                (not object_filter or r["object"] == object_filter)
                and (not zone_filter or r["zone"] == zone_filter)
            )
            if not (det_match or primary_match):
                continue
        out.append(
            dict(
                data,
                pts_ms=r["pts_ms"],
                pts_us=r["pts_us"],
                analyzed=bool(r["analyzed"]),
                content_hash=r["content_hash"],
            )
        )
        if len(out) >= limit:
            break
    return out


def legacy_snapshot(con: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any]:
    """Exact starter `/missions/{id}` response shape preserved for existing tests."""
    mid = row["id"]
    incidents = con.execute(
        "SELECT mission, start_seq, alert_seq, end_seq FROM incidents WHERE mission=? ORDER BY start_seq",
        (mid,),
    )
    last = con.execute(
        "SELECT data FROM frames WHERE mission=? AND seq=?", (mid, row["cursor"])
    ).fetchone()
    raw_state = json.loads(row["state"]) if row["state"] else {}
    # Keep starter state shape clean for legacy snapshot equality assertions
    legacy_state = {
        k: raw_state[k] for k in ("start", "last", "observed_ms", "alerted") if k in raw_state
    }
    result: dict[str, Any] = {
        "id": mid,
        "cursor": row["cursor"],
        "threshold_s": row["threshold_ms"] // 1000,
        "state": legacy_state,
        "frame": json.loads(last[0]) if last else None,
        "incidents": [dict(i) for i in incidents],
        "status": row["status"],
        "scenario": row["scenario"],
    }
    if row["scenario"]:
        count = len(SCENARIOS[row["scenario"]])
        result.update(total_frames=count, frames=read_frames(con, mid, limit=count))
    return result


def rich_run_snapshot(con: sqlite3.Connection, run_row: sqlite3.Row) -> dict[str, Any]:
    run_id = run_row["id"]
    inc_rows = con.execute(
        "SELECT id FROM run_incidents WHERE run_id=? ORDER BY alert_pts_us, start_seq",
        (run_id,),
    ).fetchall()
    ev_count = con.execute("SELECT COUNT(*) FROM events WHERE run_id=?", (run_id,)).fetchone()[0]
    last_frame = con.execute(
        "SELECT data_json, pts_ms, pts_us FROM run_frames WHERE run_id=? AND seq=?",
        (run_id, run_row["cursor"]),
    ).fetchone()
    telemetry = con.execute(
        "SELECT * FROM telemetry WHERE run_id=? ORDER BY sample_seq DESC LIMIT 1",
        (run_id,),
    ).fetchone()
    zones = json.loads(run_row["zones_json"])
    cfg = json.loads(run_row["rule_config_json"])
    state = json.loads(run_row["state_json"])
    open_count = con.execute(
        "SELECT COUNT(*) FROM run_incidents WHERE run_id=? AND status='open'", (run_id,)
    ).fetchone()[0]
    scenario_meta = SCENARIO_META.get(run_row["scenario"]) if run_row["scenario"] else None
    return {
        "run_id": run_id,
        "mission_id": run_row["mission_id"],
        "mission_title": run_row["mission_title"],
        "label": run_row["label"],
        "parent_run_id": run_row["parent_run_id"],
        "scenario": run_row["scenario"],
        "source_type": run_row["source_type"],
        "status": run_row["status"],
        "engine_version": run_row["engine_version"],
        "model_version": run_row["model_version"],
        "video_url": state.get("video_url") or (scenario_meta.video_url if scenario_meta else None),
        "config_hash": run_row["config_hash"],
        "rule_config": cfg,
        "zones": zones,
        "site_timezone": run_row["site_timezone"],
        "capture_anchor_utc": run_row["capture_anchor_utc"],
        "cursor": run_row["cursor"],
        "total_frames": run_row["total_frames"],
        "change_seq": run_row["change_seq"],
        "event_count": ev_count,
        "open_incidents_count": open_count,
        "latest_frame": (
            dict(json.loads(last_frame["data_json"]), pts_ms=last_frame["pts_ms"], pts_us=last_frame["pts_us"])
            if last_frame
            else None
        ),
        "latest_telemetry": dict(telemetry) if telemetry else None,
        "state": {
            "observed_ms": state.get("observed_ms", 0),
            "after_hours": state.get("after_hours"),
            "local_time": state.get("local_time"),
            "last_zone": state.get("last_zone"),
            "last_object": state.get("last_object"),
            "active_raw_ids": state.get("active_raw_ids", {}),
        },
        "incidents": [serialize_incident(con, r["id"], run_id) for r in inc_rows],
    }


def rerun_analysis(
    con: sqlite3.Connection,
    owner_hash: str,
    source_run_id: str,
    req: RerunRequest,
) -> dict[str, Any]:
    """Simulation Lab: re-run deterministic rules over stored frames without mutating source run."""
    src_run = get_run_row(con, source_run_id, owner_hash)
    mid = src_run["mission_id"]
    m_row = get_mission_row(con, mid, owner_hash)
    raw_rows = con.execute(
        "SELECT data_json FROM run_frames WHERE run_id=? ORDER BY seq", (source_run_id,)
    ).fetchall()
    if not raw_rows:
        raise HTTPException(409, "No recorded frames to re-analyze in this run")

    zones = req.zones if req.zones else [ZoneConfig.model_validate(z) for z in json.loads(src_run["zones_json"])]
    new_run_id = _short_id("R")
    cfg_hash = _config_hash(req.rule_config, zones)
    now = utc_now_iso()

    con.execute(
        """INSERT INTO runs
           (id, mission_id, label, parent_run_id, config_hash, rule_config_json, zones_json,
            engine_version, model_version, source_type, status, cursor, total_frames,
            change_seq, state_json, created_at_utc, completed_at_utc)
           VALUES (?,?,?,?,?,?,?,?,?,?,'complete',-1,?,0,'{}',?,?)""",
        (
            new_run_id, mid, req.label, source_run_id, cfg_hash,
            req.rule_config.model_dump_json(),
            json.dumps([z.model_dump() for z in zones]),
            ENGINE_VERSION, src_run["model_version"], src_run["source_type"], len(raw_rows), now, now,
        ),
    )
    frames = [Frame.model_validate_json(r["data_json"]) for r in raw_rows]
    store_frames(con, m_row, frames, write_legacy=False, target_run_id=new_run_id)
    new_run = get_run_row(con, new_run_id, owner_hash)
    return rich_run_snapshot(con, new_run)


def compare_runs(
    con: sqlite3.Connection,
    owner_hash: str,
    run_a_id: str,
    run_b_id: str,
) -> dict[str, Any]:
    run_a = get_run_row(con, run_a_id, owner_hash)
    run_b = get_run_row(con, run_b_id, owner_hash)
    if run_a["mission_id"] != run_b["mission_id"]:
        raise HTTPException(409, "Cannot compare runs from different missions")

    def _summarize(rid: str) -> dict[str, Any]:
        rows = con.execute(
            "SELECT rule_id, severity, risk_score, start_seq, alert_seq, end_seq, zone FROM run_incidents WHERE run_id=?",
            (rid,),
        ).fetchall()
        by_rule: dict[str, int] = {}
        by_severity: dict[str, int] = {}
        scores = []
        for r in rows:
            by_rule[r["rule_id"]] = by_rule.get(r["rule_id"], 0) + 1
            by_severity[r["severity"]] = by_severity.get(r["severity"], 0) + 1
            scores.append(int(r["risk_score"]))
        events_count = con.execute("SELECT COUNT(*) FROM events WHERE run_id=?", (rid,)).fetchone()[0]
        return {
            "run_id": rid,
            "incident_count": len(rows),
            "event_count": events_count,
            "by_rule": by_rule,
            "by_severity": by_severity,
            "avg_risk_score": round(sum(scores) / len(scores), 1) if scores else 0.0,
            "max_risk_score": max(scores) if scores else 0,
        }

    sum_a = _summarize(run_a_id)
    sum_b = _summarize(run_b_id)
    return {
        "mission_id": run_a["mission_id"],
        "run_a": sum_a,
        "run_b": sum_b,
        "delta": {
            "incident_count": sum_b["incident_count"] - sum_a["incident_count"],
            "event_count": sum_b["event_count"] - sum_a["event_count"],
            "avg_risk_score": round(sum_b["avg_risk_score"] - sum_a["avg_risk_score"], 1),
            "dedup_ratio": (
                round(1.0 - (sum_b["incident_count"] / sum_a["incident_count"]), 3)
                if sum_a["incident_count"] > 0 and sum_b["incident_count"] < sum_a["incident_count"]
                else 0.0
            ),
        },
        "label_a": run_a["label"],
        "label_b": run_b["label"],
        "config_hash_a": run_a["config_hash"],
        "config_hash_b": run_b["config_hash"],
    }


def run_due(clock_fn=clock_ms) -> None:
    now = clock_fn()
    with transaction() as con:
        due = con.execute(
            "SELECT id FROM mission_control WHERE status='running' AND due_ms<=?",
            (now,),
        ).fetchall()
    for item in due:
        with transaction(write=True) as con:
            row = con.execute(MISSION_SQL, (item["id"],)).fetchone()
            if row is None or row["status"] != "running" or row["due_ms"] > now:
                continue
            source = SCENARIOS[row["scenario"]]
            first = int(row["cursor"]) + 1
            count = min(MAX_BATCH, 1 + (now - int(row["due_ms"])) // STEP_MS)
            batch = list(source[first:first + count])
            store_frames(con, row, batch)
            done = first + len(batch) == len(source)
            next_due = None if done else int(row["due_ms"]) + len(batch) * STEP_MS
            new_status = "complete" if done else "running"
            con.execute(
                "UPDATE mission_control SET status=?, due_ms=?, updated_at_utc=? WHERE id=?",
                (new_status, next_due, utc_now_iso(), row["id"]),
            )
            con.execute(
                "UPDATE runs SET status=?, completed_at_utc=? WHERE id=?",
                (new_status, utc_now_iso() if done else None, row["active_run_id"]),
            )


def interrupt_running() -> None:
    with transaction(write=True) as con:
        rows = con.execute(
            "SELECT id, active_run_id FROM mission_control WHERE status='running'"
        ).fetchall()
        con.execute(
            "UPDATE mission_control SET status='interrupted', due_ms=NULL WHERE status='running'"
        )
        for r in rows:
            if r["active_run_id"]:
                con.execute(
                    "UPDATE runs SET status='interrupted' WHERE id=?", (r["active_run_id"],)
                )
