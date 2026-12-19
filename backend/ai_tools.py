"""Validated, session-scoped, read-only SQL tools for SkySentinel AI Investigator.

Security & anti-hallucination invariants:
- Every tool validates ownership via service.get_run_row(con, run_id, owner_hash).
- Parameterized SQL only; zero arbitrary SQL execution.
- Exact counts come from SQL aggregates, never from top-k candidate lists.
- Frame text/descriptions are untrusted data and sanitized before any LLM prompt.
- Track IDs are explicitly reported as provisional (never persistent identities).
"""
import json
import re
import sqlite3
from typing import Any

from fastapi import HTTPException

from backend import service
from backend.incidents import serialize_incident
from backend.rules import format_ts_ms

_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def sanitize_untrusted_text(text: str, max_len: int = 200) -> str:
    """Strip control characters and truncate untrusted frame/video text."""
    cleaned = _CTRL_RE.sub(" ", str(text or "")).strip()
    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len] + "…"
    return cleaned


def search_events(
    con: sqlite3.Connection,
    owner_hash: str,
    run_id: str,
    rule_id: str | None = None,
    zone: str | None = None,
    kind: str | None = None,
    severity: str | None = None,
    start_ms: int = 0,
    end_ms: int = 3_601_000,
    limit: int = 50,
) -> dict[str, Any]:
    service.get_run_row(con, run_id, owner_hash)
    limit = max(1, min(100, int(limit)))
    sql = "SELECT * FROM events WHERE run_id=? AND start_pts_us>=? AND start_pts_us<?"
    args: list[Any] = [run_id, max(0, int(start_ms)) * 1000, max(1, int(end_ms)) * 1000]
    if rule_id:
        sql += " AND rule_id=?"
        args.append(rule_id)
    if zone:
        sql += " AND zone=?"
        args.append(zone)
    if kind:
        sql += " AND kind=?"
        args.append(kind)
    if severity:
        sql += " AND severity=?"
        args.append(severity)
    rows = con.execute(sql + " ORDER BY start_pts_us, start_seq LIMIT ?", (*args, limit)).fetchall()
    items = [
        {
            "id": r["id"],
            "rule_id": r["rule_id"],
            "kind": r["kind"],
            "severity": r["severity"],
            "zone": r["zone"],
            "track_id": r["track_id"],
            "start_seq": r["start_seq"],
            "end_seq": r["end_seq"],
            "time_range": f"{format_ts_ms(r['start_pts_us'])}–{format_ts_ms(r['end_pts_us'])}",
            "observed_ms": r["observed_ms"],
            "gap_count": r["gap_count"],
            "uncertainty": r["uncertainty"],
            "summary": sanitize_untrusted_text(r["summary"]),
            "citation": r["citation"],
        }
        for r in rows
    ]
    return {"run_id": run_id, "count": len(items), "events": items}


def search_frames(
    con: sqlite3.Connection,
    owner_hash: str,
    run_id: str,
    object_filter: str | None = None,
    zone: str | None = None,
    start_ms: int = 0,
    end_ms: int = 3_601_000,
    limit: int = 100,
) -> dict[str, Any]:
    service.get_run_row(con, run_id, owner_hash)
    limit = max(1, min(200, int(limit)))
    rows = service.read_run_frames(
        con, run_id, object_filter=object_filter, zone_filter=zone,
        start_ms=max(0, int(start_ms)), end_ms=max(1, int(end_ms)), limit=limit,
    )
    sanitized = [
        {
            "seq": f["seq"],
            "pts_ms": f["pts_ms"],
            "object": f["object"],
            "zone": f["zone"],
            "raw_id": f.get("raw_id"),
            "description": sanitize_untrusted_text(f.get("description", "")),
        }
        for f in rows
    ]
    return {"run_id": run_id, "count": len(sanitized), "frames": sanitized}


def get_object_history(
    con: sqlite3.Connection,
    owner_hash: str,
    run_id: str,
    object_class: str,
    zone: str | None = None,
) -> dict[str, Any]:
    """Return sighting intervals and provisional raw track IDs across BOTH primary
    frame summaries and secondary multi-object entries inside `detections[]`."""
    service.get_run_row(con, run_id, owner_hash)
    all_rows = con.execute(
        "SELECT seq, pts_us, object, zone, data_json FROM run_frames WHERE run_id=? ORDER BY seq",
        (run_id,),
    ).fetchall()
    matched: list[tuple[int, str, list[int]]] = []
    for r in all_rows:
        seq = int(r["seq"])
        data = json.loads(r["data_json"])
        dets = data.get("detections")
        hit_zones: list[str] = []
        hit_ids: list[int] = []
        if dets:
            for d in dets:
                if d.get("object") == object_class:
                    dz = str(d.get("zone") or r["zone"])
                    if zone is None or dz == zone:
                        if dz not in hit_zones:
                            hit_zones.append(dz)
                        if d.get("raw_id") is not None and int(d["raw_id"]) not in hit_ids:
                            hit_ids.append(int(d["raw_id"]))
        if not hit_zones and r["object"] == object_class:
            rz = str(r["zone"])
            if zone is None or rz == zone:
                hit_zones.append(rz)
                if data.get("raw_id") is not None:
                    hit_ids.append(int(data["raw_id"]))
        if hit_zones:
            matched.append((seq, hit_zones[0], hit_ids))

    if not matched:
        return {
            "run_id": run_id,
            "object": object_class,
            "zone_filter": zone,
            "total_frames": 0,
            "intervals": [],
            "raw_ids_seen": [],
            "note": (
                f"No observed frames containing '{object_class}'"
                + (f" in zone '{zone}'" if zone else "")
                + " in this run."
            ),
        }
    intervals: list[dict[str, Any]] = []
    raw_ids: list[int] = []
    cur_start = cur_end = matched[0][0]
    cur_zone = matched[0][1]
    for seq, m_zone, m_ids in matched:
        for mid in m_ids:
            if mid not in raw_ids:
                raw_ids.append(mid)
        if seq == cur_end + 1 and m_zone == cur_zone:
            cur_end = seq
        elif seq != cur_start or m_zone != cur_zone:
            intervals.append({"start_seq": cur_start, "end_seq": cur_end, "zone": cur_zone})
            cur_start = cur_end = seq
            cur_zone = m_zone
    intervals.append({"start_seq": cur_start, "end_seq": cur_end, "zone": cur_zone})
    return {
        "run_id": run_id,
        "object": object_class,
        "zone_filter": zone,
        "total_frames": len(matched),
        "first_seq": matched[0][0],
        "last_seq": matched[-1][0],
        "intervals": intervals,
        "raw_ids_seen": raw_ids,
        "uncertainty": (
            "Raw tracker IDs are provisional and scoped to this run; ID switches do not establish "
            "or negate persistent identity."
        ),
    }


def get_incident_details(
    con: sqlite3.Connection,
    owner_hash: str,
    run_id: str,
    incident_id: str,
) -> dict[str, Any]:
    service.get_run_row(con, run_id, owner_hash)
    return serialize_incident(con, incident_id, run_id, include_details=True)


def get_frame_evidence(
    con: sqlite3.Connection,
    owner_hash: str,
    run_id: str,
    event_id: str,
    pad_frames: int = 2,
) -> dict[str, Any]:
    service.get_run_row(con, run_id, owner_hash)
    ev = con.execute("SELECT * FROM events WHERE run_id=? AND id=?", (run_id, event_id)).fetchone()
    if ev is None:
        raise HTTPException(404, "Evidence event not found")
    pad = max(0, min(10, int(pad_frames)))
    lo = max(0, int(ev["start_seq"]) - pad)
    hi = int(ev["end_seq"]) + pad
    frames = con.execute(
        "SELECT seq, pts_ms, data_json FROM run_frames WHERE run_id=? AND seq>=? AND seq<=? ORDER BY seq",
        (run_id, lo, hi),
    ).fetchall()
    return {
        "event_id": ev["id"],
        "rule_id": ev["rule_id"],
        "citation": ev["citation"],
        "uncertainty": ev["uncertainty"],
        "frames": [
            {
                "seq": f["seq"],
                "pts_ms": f["pts_ms"],
                "in_event": ev["start_seq"] <= f["seq"] <= ev["end_seq"],
                "object": json.loads(f["data_json"]).get("object"),
                "description": sanitize_untrusted_text(json.loads(f["data_json"]).get("description", "")),
            }
            for f in frames
        ],
    }


def get_zone_activity(
    con: sqlite3.Connection,
    owner_hash: str,
    run_id: str,
    zone: str,
    start_ms: int = 0,
    end_ms: int = 3_601_000,
) -> dict[str, Any]:
    """Summarize frame coverage and object counts (including secondary detections[]) for a zone."""
    service.get_run_row(con, run_id, owner_hash)
    rows = con.execute(
        """SELECT object, zone, data_json FROM run_frames
           WHERE run_id=? AND pts_ms>=? AND pts_ms<?
           ORDER BY seq""",
        (run_id, max(0, int(start_ms)), max(1, int(end_ms))),
    ).fetchall()
    by_object: dict[str, int] = {}
    total = 0
    unknown = 0
    for r in rows:
        data = json.loads(r["data_json"])
        dets = data.get("detections")
        zone_dets = [d for d in (dets or []) if str(d.get("zone") or r["zone"]) == zone]
        if zone_dets:
            total += 1
            seen_classes = {str(d["object"]) for d in zone_dets}
            for cls in seen_classes:
                by_object[cls] = by_object.get(cls, 0) + 1
        elif r["zone"] == zone:
            total += 1
            obj = str(r["object"])
            by_object[obj] = by_object.get(obj, 0) + 1
            if obj == "unknown":
                unknown += 1
    ev_cnt = con.execute(
        "SELECT COUNT(*) FROM events WHERE run_id=? AND zone=? AND start_pts_us>=? AND start_pts_us<?",
        (run_id, zone, max(0, int(start_ms)) * 1000, max(1, int(end_ms)) * 1000),
    ).fetchone()[0]
    coverage = round(((total - unknown) / total) * 100.0, 1) if total > 0 else 0.0
    return {
        "run_id": run_id,
        "zone": zone,
        "total_frames": total,
        "unknown_frames": unknown,
        "coverage_pct": coverage,
        "by_object": by_object,
        "event_count": int(ev_cnt),
    }


def get_telemetry(
    con: sqlite3.Connection,
    owner_hash: str,
    run_id: str,
    start_ms: int = 0,
    end_ms: int = 3_601_000,
) -> dict[str, Any]:
    service.get_run_row(con, run_id, owner_hash)
    agg = con.execute(
        """SELECT COUNT(*) AS samples,
                  MIN(battery_pct) AS min_batt, MAX(battery_pct) AS max_batt,
                  MIN(altitude_m) AS min_alt, MAX(altitude_m) AS max_alt,
                  SUM(CASE WHEN signal_ok=0 THEN 1 ELSE 0 END) AS signal_lost_samples
           FROM telemetry WHERE run_id=? AND pts_us>=? AND pts_us<?""",
        (run_id, max(0, int(start_ms)) * 1000, max(1, int(end_ms)) * 1000),
    ).fetchone()
    return {
        "run_id": run_id,
        "samples": int(agg["samples"] or 0),
        "min_battery_pct": round(float(agg["min_batt"]), 1) if agg["min_batt"] is not None else None,
        "max_battery_pct": round(float(agg["max_batt"]), 1) if agg["max_batt"] is not None else None,
        "min_altitude_m": round(float(agg["min_alt"]), 1) if agg["min_alt"] is not None else None,
        "max_altitude_m": round(float(agg["max_alt"]), 1) if agg["max_alt"] is not None else None,
        "signal_lost_samples": int(agg["signal_lost_samples"] or 0),
    }


def count_events(
    con: sqlite3.Connection,
    owner_hash: str,
    run_id: str,
    rule_id: str | None = None,
    zone: str | None = None,
    kind: str | None = "alert_triggered",
    start_ms: int = 0,
    end_ms: int = 3_601_000,
) -> dict[str, Any]:
    """Exact parameterized SQL counts over distinct events/episodes (never top-k)."""
    run_row = service.get_run_row(con, run_id, owner_hash)
    sql = "SELECT COUNT(*) FROM events WHERE run_id=? AND start_pts_us>=? AND start_pts_us<?"
    args: list[Any] = [run_id, max(0, int(start_ms)) * 1000, max(1, int(end_ms)) * 1000]
    if rule_id:
        sql += " AND rule_id=?"
        args.append(rule_id)
    if zone:
        sql += " AND zone=?"
        args.append(zone)
    if kind:
        sql += " AND kind=?"
        args.append(kind)
    cnt = int(con.execute(sql, args).fetchone()[0])

    # Check if run interval contains unknown gaps or is still incomplete
    unknown_frames = int(
        con.execute(
            "SELECT COUNT(*) FROM run_frames WHERE run_id=? AND object='unknown' AND pts_ms>=? AND pts_ms<?",
            (run_id, max(0, int(start_ms)), max(1, int(end_ms))),
        ).fetchone()[0]
    )
    complete = run_row["status"] == "complete"
    return {
        "run_id": run_id,
        "count": cnt,
        "filters": {"rule_id": rule_id, "zone": zone, "kind": kind, "start_ms": start_ms, "end_ms": end_ms},
        "unknown_frames_in_window": unknown_frames,
        "interval_complete": complete and unknown_frames == 0,
    }


def recommend_for_rule(rule_id: str, zone: str, uncertainty: str = "") -> str:
    """Actionable deterministic operator recommendation per rule type."""
    recs = {
        "gate_occupancy": f"Review gate footage ({zone}) and verify whether the person is authorized for access.",
        "loitering": f"Monitor {zone} closely; verify continuous presence and confirm identity via ground patrol.",
        "restricted_zone": f"Check whether entry into {zone} was authorized; send an on-site team if it was unscheduled.",
        "after_hours": f"Confirm scheduled after-hours work order for {zone}; escalate if no authorization exists.",
        "vehicle_intrusion": f"Check dispatch/gate logs for unauthorized vehicle in {zone} and retain evidence clip.",
        "crowd_formation": f"Assess crowd safety at {zone} and alert site security lead to monitor dispersal.",
        "low_battery": "Evaluate immediate Return-to-Base (RTB) or dock swap to prevent mid-patrol power loss.",
        "signal_loss": "Inspect RF/dock link immediately; treat missing frames as an unverified blind spot, not safe.",
    }
    base = recs.get(rule_id, f"Review recorded evidence in {zone} and confirm site status.")
    if uncertainty:
        return f"{base} Note: verify manually due to tracking/visibility uncertainty."
    return base


def get_mission_summary(
    con: sqlite3.Connection,
    owner_hash: str,
    run_id: str,
) -> dict[str, Any]:
    run_row = service.get_run_row(con, run_id, owner_hash)
    frame_agg = con.execute(
        """SELECT COUNT(*) AS total,
                  SUM(CASE WHEN object='unknown' THEN 1 ELSE 0 END) AS unknowns,
                  SUM(CASE WHEN analyzed=1 THEN 1 ELSE 0 END) AS analyzed
           FROM run_frames WHERE run_id=?""",
        (run_id,),
    ).fetchone()
    total_frames = int(frame_agg["total"] or 0)
    unknown_frames = int(frame_agg["unknowns"] or 0)
    analyzed_frames = int(frame_agg["analyzed"] or 0)
    coverage_pct = round(((total_frames - unknown_frames) / total_frames) * 100.0, 1) if total_frames > 0 else 0.0

    inc_rows = con.execute(
        "SELECT id, rule_id, title, severity, status, risk_score, zone, citation, uncertainty_notes "
        "FROM run_incidents WHERE run_id=? ORDER BY risk_score DESC, start_seq ASC",
        (run_id,),
    ).fetchall()
    by_rule: dict[str, int] = {}
    by_status: dict[str, int] = {}
    for r in inc_rows:
        by_rule[r["rule_id"]] = by_rule.get(r["rule_id"], 0) + 1
        by_status[r["status"]] = by_status.get(r["status"], 0) + 1

    tel = get_telemetry(con, owner_hash, run_id)
    citations = [r["citation"] for r in inc_rows[:12]]
    uncertainties = [r["uncertainty_notes"] for r in inc_rows if r["uncertainty_notes"]]
    top_inc_dicts = [
        dict(r, recommendation=recommend_for_rule(r["rule_id"], r["zone"], r["uncertainty_notes"]))
        for r in inc_rows[:5]
    ]

    # Crisp one-sentence summary (PDF brownie point) strictly derived from SQL facts.
    def _pl(n: int, singular: str, plural: str | None = None) -> str:
        word = singular if n == 1 else (plural or f"{singular}s")
        return f"{n} {word}"

    def _zone_phrase(zone: str) -> str:
        return {"yard": "restricted-yard", "gate": "north-gate", "perimeter": "perimeter"}.get(zone, zone.replace("_", "-"))

    def _count_word(n: int) -> str:
        return {1: "One", 2: "Two", 3: "Three", 4: "Four", 5: "Five"}.get(n, str(n))

    if total_frames == 0:
        one_sentence = f"Run {run_id} has not indexed any observations yet (insufficient evidence)."
    elif len(inc_rows) == 0:
        gap_clause = (
            f"({_pl(unknown_frames, 'unavailable sample')} out of {_pl(total_frames, 'one-second sample')}; {coverage_pct}% available)"
            if unknown_frames > 0
            else f"(all {_pl(total_frames, 'one-second sample')} were available)"
        )
        one_sentence = (
            f"No incidents were recorded during this {run_row['source_type']} run "
            f"({run_row['scenario'] or 'manual'}) {gap_clause}."
        )
    else:
        peak = inc_rows[0]
        gap_clause = (
            f", and {_pl(total_frames - unknown_frames, 'one-second sample')} of {total_frames} were available ({coverage_pct}%)."
            if unknown_frames > 0
            else f", and all {_pl(total_frames, 'one-second sample')} were available."
        )
        scenario_label = run_row["scenario"] or "manual"
        if len(inc_rows) == 1:
            one_sentence = (
                f"In {scenario_label}, one {_zone_phrase(peak['zone'])} incident ({peak['rule_id'].replace('_', ' ')}) "
                f"was recorded with a peak risk score of {peak['risk_score']}/100 ({peak['severity']}){gap_clause}"
            )
        else:
            rule_summary = ", ".join(
                f"{v} {k.replace('_', ' ')}" for k, v in by_rule.items()
            )
            one_sentence = (
                f"In {scenario_label}, {_count_word(len(inc_rows)).lower()} incidents were recorded ({rule_summary}) "
                f"with a peak risk score of {peak['risk_score']}/100 ({peak['severity']}){gap_clause}"
            )

    return {
        "run_id": run_id,
        "mission_id": run_row["mission_id"],
        "mission_title": run_row["mission_title"],
        "scenario": run_row["scenario"],
        "source_type": run_row["source_type"],
        "status": run_row["status"],
        "engine_version": run_row["engine_version"],
        "config_hash": run_row["config_hash"],
        "one_sentence_summary": one_sentence,
        "total_frames": total_frames,
        "analyzed_frames": analyzed_frames,
        "unknown_frames": unknown_frames,
        "coverage_pct": coverage_pct,
        "incident_count": len(inc_rows),
        "incidents_by_rule": by_rule,
        "incidents_by_status": by_status,
        "top_incidents": top_inc_dicts,
        "telemetry": tel,
        "citations": citations,
        "uncertainty_flags": list(dict.fromkeys(uncertainties)),
    }


def compare_analysis_runs(
    con: sqlite3.Connection,
    owner_hash: str,
    run_id: str,
    other_run_id: str,
) -> dict[str, Any]:
    return service.compare_runs(con, owner_hash, run_id, other_run_id)
