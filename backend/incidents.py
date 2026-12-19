"""Incident lifecycle state machine, optimistic concurrency, and append-only audit log."""
import hashlib
import json
import sqlite3
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

from fastapi import HTTPException

# Allowed operator transitions per ARCHITECTURE.md:
# open -> acknowledged -> escalated -> closed
# acknowledged -> closed (dismissal requires reason)
# escalated -> closed (resolution required)
# closed is terminal.
TRANSITIONS: dict[str, tuple[set[str], str, bool]] = {
    "acknowledge": ({"open"}, "acknowledged", False),
    "escalate": ({"acknowledged"}, "escalated", False),
    "dismiss": ({"acknowledged"}, "closed", True),
    "close": ({"acknowledged", "escalated"}, "closed", True),
}


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _request_hash(payload: dict[str, Any]) -> str:
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


def parse_if_match(header: str | None) -> int | None:
    if not header:
        return None
    cleaned = header.strip().strip('"').strip("'")
    if cleaned.startswith("W/"):
        cleaned = cleaned[2:].strip('"')
    try:
        return int(cleaned)
    except ValueError as exc:
        raise HTTPException(400, "Invalid If-Match version header") from exc


def apply_incident_action(
    con: sqlite3.Connection,
    owner_hash: str,
    run_id: str,
    incident_id: str,
    action: str,
    reason: str,
    actor: str,
    if_match_header: str | None,
    idempotency_key: str | None,
) -> tuple[dict[str, Any], int]:
    if action not in TRANSITIONS:
        raise HTTPException(400, f"Unknown incident action '{action}'")

    req_hash = _request_hash({
        "run_id": run_id,
        "incident_id": incident_id,
        "action": action,
        "reason": reason.strip(),
        "actor": actor.strip(),
    })

    if idempotency_key:
        existing = con.execute(
            "SELECT request_hash, status_code, response_json FROM idempotency_keys "
            "WHERE owner_hash=? AND scope=? AND key=?",
            (owner_hash, f"incident:{incident_id}:{action}", idempotency_key),
        ).fetchone()
        if existing:
            if existing["request_hash"] != req_hash:
                raise HTTPException(409, "Idempotency-Key already used with different request payload")
            return json.loads(existing["response_json"]), int(existing["status_code"])

    row = con.execute(
        "SELECT * FROM run_incidents WHERE id=? AND run_id=?",
        (incident_id, run_id),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "Incident not found")

    expected_version = parse_if_match(if_match_header)
    if expected_version is not None and int(row["version"]) != expected_version:
        raise HTTPException(
            412,
            f"Stale incident version: expected {expected_version}, current is {row['version']}",
        )

    allowed_from, target_status, requires_reason = TRANSITIONS[action]
    current_status = row["status"]
    if current_status not in allowed_from:
        raise HTTPException(
            409,
            f"Cannot {action} an incident in status '{current_status}'",
        )
    cleaned_reason = reason.strip()
    if requires_reason and not cleaned_reason:
        raise HTTPException(422, f"A non-empty reason is required to {action} this incident")

    old_version = int(row["version"])
    new_version = old_version + 1
    now = utc_now_iso()
    resolution = cleaned_reason if target_status == "closed" else row["resolution_reason"]

    con.execute(
        """UPDATE run_incidents
           SET status=?, version=?, resolution_reason=?, updated_at_utc=?
           WHERE id=? AND run_id=? AND version=?""",
        (target_status, new_version, resolution, now, incident_id, run_id, old_version),
    )

    con.execute(
        """INSERT INTO incident_audit
           (id, incident_id, run_id, actor, action, from_status, to_status,
            from_version, to_version, reason, idempotency_key, created_at_utc)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            str(uuid4()),
            incident_id,
            run_id,
            actor.strip() or "operator",
            action,
            current_status,
            target_status,
            old_version,
            new_version,
            cleaned_reason,
            idempotency_key,
            now,
        ),
    )

    # Append durable change row inside the same transaction
    run_row = con.execute("SELECT mission_id, change_seq FROM runs WHERE id=?", (run_id,)).fetchone()
    next_change = int(run_row["change_seq"]) + 1
    con.execute("UPDATE runs SET change_seq=? WHERE id=?", (next_change, run_id))
    con.execute(
        """INSERT INTO change_log (run_id, change_seq, mission_id, kind, entity_id, payload_json, created_at_utc)
           VALUES (?,?,?,?,?,?,?)""",
        (
            run_id,
            next_change,
            run_row["mission_id"],
            f"incident_{action}",
            incident_id,
            json.dumps({
                "incident_id": incident_id,
                "status": target_status,
                "version": new_version,
                "actor": actor.strip() or "operator",
            }),
            now,
        ),
    )

    result = serialize_incident(con, incident_id, run_id, include_details=True)
    if idempotency_key:
        con.execute(
            """INSERT INTO idempotency_keys
               (owner_hash, scope, key, request_hash, status_code, response_json, created_at_utc)
               VALUES (?,?,?,?,?,?,?)""",
            (
                owner_hash,
                f"incident:{incident_id}:{action}",
                idempotency_key,
                req_hash,
                200,
                json.dumps(result),
                now,
            ),
        )
    return result, 200


def serialize_incident(
    con: sqlite3.Connection,
    incident_id: str,
    run_id: str,
    include_details: bool = False,
) -> dict[str, Any]:
    row = con.execute(
        "SELECT * FROM run_incidents WHERE id=? AND run_id=?",
        (incident_id, run_id),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "Incident not found")
    from backend.ai_tools import recommend_for_rule

    data: dict[str, Any] = {
        "id": row["id"],
        "run_id": row["run_id"],
        "mission_id": row["mission_id"],
        "rule_id": row["rule_id"],
        "episode_key": row["episode_key"],
        "title": row["title"],
        "severity": row["severity"],
        "status": row["status"],
        "version": row["version"],
        "risk_score": row["risk_score"],
        "risk_breakdown": json.loads(row["risk_breakdown_json"]),
        "uncertainty_notes": row["uncertainty_notes"],
        "recommendation": recommend_for_rule(row["rule_id"], row["zone"], row["uncertainty_notes"]),
        "zone": row["zone"],
        "track_id": row["track_id"],
        "start_seq": row["start_seq"],
        "alert_seq": row["alert_seq"],
        "end_seq": row["end_seq"],
        "start_pts_us": row["start_pts_us"],
        "alert_pts_us": row["alert_pts_us"],
        "end_pts_us": row["end_pts_us"],
        "observed_ms": row["observed_ms"],
        "resolution_reason": row["resolution_reason"],
        "citation": row["citation"],
        "created_at_utc": row["created_at_utc"],
        "updated_at_utc": row["updated_at_utc"],
    }
    if include_details:
        ev_rows = con.execute(
            """SELECT e.* FROM events e
               JOIN incident_evidence ie ON ie.event_id = e.id AND ie.run_id = e.run_id
               WHERE ie.run_id=? AND ie.incident_id=?
               ORDER BY e.start_pts_us, e.start_seq""",
            (run_id, incident_id),
        ).fetchall()
        data["evidence"] = [
            {
                "id": e["id"],
                "rule_id": e["rule_id"],
                "kind": e["kind"],
                "severity": e["severity"],
                "zone": e["zone"],
                "track_id": e["track_id"],
                "start_seq": e["start_seq"],
                "end_seq": e["end_seq"],
                "start_pts_us": e["start_pts_us"],
                "end_pts_us": e["end_pts_us"],
                "observed_ms": e["observed_ms"],
                "gap_count": e["gap_count"],
                "uncertainty": e["uncertainty"],
                "summary": e["summary"],
                "details": json.loads(e["details_json"]),
                "citation": e["citation"],
            }
            for e in ev_rows
        ]
        audit_rows = con.execute(
            """SELECT * FROM incident_audit
               WHERE run_id=? AND incident_id=?
               ORDER BY created_at_utc, from_version""",
            (run_id, incident_id),
        ).fetchall()
        data["audit"] = [dict(a) for a in audit_rows]
    return data
