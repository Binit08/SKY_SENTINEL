"""Short-term temporal memory & deterministic multi-rule evaluation engine.

Design invariants:
- Track IDs are scoped per run and treated as provisional (never persistent identity).
- Brief unknown gaps pause occupancy time credit without resetting continuity;
  exceeding max_gap_frames closes continuity at the last confirmed sighting.
- After-hours checks are explicitly disabled when UTC anchor or timezone is missing.
- All outputs are deterministic and pure: no network or DB side effects.
"""
from dataclasses import dataclass, field
from typing import Any

from backend.models import Frame, RuleConfig, ZoneConfig
from backend.rules import (
    frame_people_count,
    frame_vehicles,
    is_after_hours,
    score_incident,
    zone_lookup,
)

STEP_MS = 1000
STEP_US = STEP_MS * 1000


@dataclass
class EpisodeAction:
    action: str  # "open_incident" | "end_incident" | "update_incident" | "event_only"
    rule_id: str
    episode_key: str
    zone: str
    start_seq: int
    alert_seq: int
    end_seq: int | None
    observed_ms: int
    gap_count: int
    track_id: int | None
    title: str
    summary: str
    uncertainty: str
    risk: dict[str, Any]
    details: dict[str, Any] = field(default_factory=dict)


def _legacy_gate_advance(state: dict[str, Any], f: Frame, threshold_ms: int) -> tuple[dict[str, Any], str | None]:
    """Exact original starter gate-occupancy semantics (preserved for legacy compatibility)."""
    if f.object == "unknown":
        if state and f.seq - state["last"] > 2:
            return {}, "end"
        return state, None
    if f.object != "person" or f.zone != "gate":
        return {}, "end" if state else None
    if not state:
        state = {"start": f.seq, "last": f.seq, "observed_ms": 0, "alerted": False}
    if f.seq == state["last"] + 1:
        state["observed_ms"] += STEP_MS
    state["last"] = f.seq
    if not state["alerted"] and state["observed_ms"] >= threshold_ms:
        state["alerted"] = True
        return state, "alert"
    return state, None


def _uncertainty_note(raw_ids: list[int], gaps: int, after_hours_flag: bool | None, note: str) -> str:
    parts: list[str] = []
    if len(set(raw_ids)) > 1:
        joined = " -> ".join(str(i) for i in dict.fromkeys(raw_ids))
        parts.append(f"Raw track ID changed ({joined}); continuity is zone occupancy, not confirmed identity.")
    if gaps > 0:
        parts.append(f"{gaps} unknown/missing frame(s) during episode received zero time credit.")
    if after_hours_flag is None:
        parts.append(note)
    return " ".join(parts)


def step_temporal_engine(
    mem: dict[str, Any],
    f: Frame,
    cfg: RuleConfig,
    zones: list[ZoneConfig],
    capture_anchor_utc: str | None,
    prior_incidents_count: int = 0,
    step_ms: int = STEP_MS,
) -> tuple[dict[str, Any], str | None, list[EpisodeAction]]:
    """Advance short-term memory by one frame.

    Returns:
      - updated memory dict (persisted in runs.state_json & missions.state)
      - legacy_gate_action ("alert" | "end" | None) for starter `incidents` table
      - list of EpisodeAction records for `events` and `run_incidents`
    """
    mem = dict(mem)
    legacy_before = dict(mem.get("gate_legacy") or {})
    # Keep top-level keys mirrored from legacy gate state for backward compat
    if not legacy_before and "start" in mem:
        legacy_before = {k: mem[k] for k in ("start", "last", "observed_ms", "alerted") if k in mem}

    gate_threshold_ms = cfg.gate_occupancy_s * 1000
    legacy_after, legacy_action = _legacy_gate_advance(legacy_before, f, gate_threshold_ms)

    mem["gate_legacy"] = legacy_after
    # Mirror top-level legacy state keys so GET /missions/{id} returns exact expected fields
    for k in ("start", "last", "observed_ms", "alerted"):
        if k in legacy_after:
            mem[k] = legacy_after[k]
        else:
            mem.pop(k, None)

    actions: list[EpisodeAction] = []
    pts_ms = f.seq * step_ms
    after_hours_flag, time_note = is_after_hours(capture_anchor_utc, pts_ms, cfg)
    zone_obj = zone_lookup(zones, f.zone)
    dedup = cfg.deduplicate_episodes
    ep_key_base = lambda r, start: f"{r}:{f.zone}:{start}" if dedup else f"{r}:{f.zone}:f{f.seq}"

    # 1. Track raw ID history per zone (provisional only)
    active_raw_ids: dict[str, int] = dict(mem.get("active_raw_ids") or {})
    if f.raw_id is not None and f.object != "unknown":
        active_raw_ids[f.zone] = f.raw_id
    mem["active_raw_ids"] = active_raw_ids

    # 2. Gate occupancy (rich episode matching legacy semantics, plus optional per-frame mode)
    if cfg.enable_gate_occupancy:
        g_ep: dict[str, Any] = dict(mem.get("gate_ep") or {})
        if f.object == "unknown":
            if g_ep:
                if f.seq - g_ep["last"] > cfg.max_gap_frames:
                    if g_ep["alerted"]:
                        risk = score_incident(
                            "gate_occupancy", zone_obj, after_hours_flag,
                            g_ep["observed_ms"], max(0, prior_incidents_count - 1),
                            len(set(g_ep["raw_ids"])) > 1,
                        )
                        actions.append(EpisodeAction(
                            action="end_incident",
                            rule_id="gate_occupancy",
                            episode_key=g_ep["episode_key"],
                            zone="gate",
                            start_seq=g_ep["start"],
                            alert_seq=g_ep["alert_seq"],
                            end_seq=g_ep["last"],
                            observed_ms=g_ep["observed_ms"],
                            gap_count=g_ep["gaps"],
                            track_id=g_ep["raw_ids"][-1] if g_ep["raw_ids"] else None,
                            title="Gate occupancy episode ended (gap timeout)",
                            summary=f"Gate occupied for {g_ep['observed_ms'] // 1000} s before feed loss.",
                            uncertainty=_uncertainty_note(g_ep["raw_ids"], g_ep["gaps"], after_hours_flag, time_note),
                            risk=risk,
                        ))
                    g_ep = {}
                else:
                    g_ep["gaps"] += 1
        elif f.object == "person" and f.zone == "gate":
            if not g_ep:
                g_ep = {
                    "start": f.seq,
                    "last": f.seq,
                    "observed_ms": 0,
                    "alerted": False,
                    "alert_seq": None,
                    "gaps": 0,
                    "raw_ids": [f.raw_id] if f.raw_id is not None else [],
                    "episode_key": ep_key_base("gate_occupancy", f.seq),
                }
            else:
                if f.seq == g_ep["last"] + 1:
                    g_ep["observed_ms"] += step_ms
                g_ep["last"] = f.seq
                if f.raw_id is not None and f.raw_id not in g_ep["raw_ids"]:
                    g_ep["raw_ids"].append(f.raw_id)

            should_alert = (
                (not g_ep["alerted"] and g_ep["observed_ms"] >= gate_threshold_ms)
                if dedup
                else (g_ep["observed_ms"] >= gate_threshold_ms)
            )
            if should_alert:
                g_ep["alerted"] = True
                g_ep["alert_seq"] = f.seq
                key = g_ep["episode_key"] if dedup else f"gate_occupancy:gate:f{f.seq}"
                risk = score_incident(
                    "gate_occupancy", zone_obj, after_hours_flag,
                    g_ep["observed_ms"], prior_incidents_count,
                    len(set(g_ep["raw_ids"])) > 1,
                )
                actions.append(EpisodeAction(
                    action="open_incident",
                    rule_id="gate_occupancy",
                    episode_key=key,
                    zone="gate",
                    start_seq=g_ep["start"],
                    alert_seq=f.seq,
                    end_seq=None,
                    observed_ms=g_ep["observed_ms"],
                    gap_count=g_ep["gaps"],
                    track_id=g_ep["raw_ids"][-1] if g_ep["raw_ids"] else None,
                    title=f"Gate occupied for {g_ep['observed_ms'] // 1000} s",
                    summary=(
                        f"Any-person gate occupancy reached {g_ep['observed_ms'] // 1000} s "
                        f"(threshold {cfg.gate_occupancy_s} s)."
                    ),
                    uncertainty=_uncertainty_note(g_ep["raw_ids"], g_ep["gaps"], after_hours_flag, time_note),
                    risk=risk,
                    details={"raw_ids_seen": list(g_ep["raw_ids"]), "local_time": time_note},
                ))
        else:
            if g_ep and g_ep["alerted"]:
                risk = score_incident(
                    "gate_occupancy", zone_obj, after_hours_flag,
                    g_ep["observed_ms"], max(0, prior_incidents_count - 1),
                    len(set(g_ep["raw_ids"])) > 1,
                )
                actions.append(EpisodeAction(
                    action="end_incident",
                    rule_id="gate_occupancy",
                    episode_key=g_ep["episode_key"],
                    zone="gate",
                    start_seq=g_ep["start"],
                    alert_seq=g_ep["alert_seq"],
                    end_seq=g_ep["last"],
                    observed_ms=g_ep["observed_ms"],
                    gap_count=g_ep["gaps"],
                    track_id=g_ep["raw_ids"][-1] if g_ep["raw_ids"] else None,
                    title="Gate occupancy episode ended",
                    summary=f"Gate cleared after {g_ep['observed_ms'] // 1000} s observed occupancy.",
                    uncertainty=_uncertainty_note(g_ep["raw_ids"], g_ep["gaps"], after_hours_flag, time_note),
                    risk=risk,
                ))
            g_ep = {}
        mem["gate_ep"] = g_ep

    # 3. Loitering (> loitering_s in same zone; distinct from short gate occupancy)
    if cfg.enable_loitering:
        loit: dict[str, Any] = dict(mem.get("loitering_ep") or {})
        if f.object == "unknown":
            if loit:
                if f.seq - loit["last"] > cfg.max_gap_frames:
                    if loit["alerted"]:
                        risk = score_incident(
                            "loitering", zone_obj, after_hours_flag,
                            loit["observed_ms"], max(0, prior_incidents_count - 1),
                            len(set(loit["raw_ids"])) > 1,
                        )
                        actions.append(EpisodeAction(
                            action="end_incident",
                            rule_id="loitering",
                            episode_key=loit["episode_key"],
                            zone=loit["zone"],
                            start_seq=loit["start"],
                            alert_seq=loit["alert_seq"],
                            end_seq=loit["last"],
                            observed_ms=loit["observed_ms"],
                            gap_count=loit["gaps"],
                            track_id=loit["raw_ids"][-1] if loit["raw_ids"] else None,
                            title="Loitering episode ended",
                            summary=f"Presence ended after {loit['observed_ms'] // 1000} s.",
                            uncertainty=_uncertainty_note(loit["raw_ids"], loit["gaps"], after_hours_flag, time_note),
                            risk=risk,
                        ))
                    loit = {}
                else:
                    loit["gaps"] += 1
        elif f.object == "person":
            if loit and loit["zone"] == f.zone:
                if f.seq == loit["last"] + 1:
                    loit["observed_ms"] += step_ms
                loit["last"] = f.seq
                if f.raw_id is not None and f.raw_id not in loit["raw_ids"]:
                    loit["raw_ids"].append(f.raw_id)
            else:
                if loit and loit["alerted"]:
                    risk = score_incident(
                        "loitering", zone_lookup(zones, loit["zone"]), after_hours_flag,
                        loit["observed_ms"], max(0, prior_incidents_count - 1),
                        len(set(loit["raw_ids"])) > 1,
                    )
                    actions.append(EpisodeAction(
                        action="end_incident",
                        rule_id="loitering",
                        episode_key=loit["episode_key"],
                        zone=loit["zone"],
                        start_seq=loit["start"],
                        alert_seq=loit["alert_seq"],
                        end_seq=loit["last"],
                        observed_ms=loit["observed_ms"],
                        gap_count=loit["gaps"],
                        track_id=loit["raw_ids"][-1] if loit["raw_ids"] else None,
                        title="Loitering episode ended",
                        summary=f"Presence in {loit['zone']} ended after {loit['observed_ms'] // 1000} s.",
                        uncertainty=_uncertainty_note(loit["raw_ids"], loit["gaps"], after_hours_flag, time_note),
                        risk=risk,
                    ))
                loit = {
                    "zone": f.zone,
                    "start": f.seq,
                    "last": f.seq,
                    "observed_ms": 0,
                    "alerted": False,
                    "alert_seq": None,
                    "gaps": 0,
                    "raw_ids": [f.raw_id] if f.raw_id is not None else [],
                    "episode_key": f"loitering:{f.zone}:{f.seq}",
                }
            if loit["observed_ms"] >= cfg.loitering_s * 1000 and (not loit["alerted"] or not dedup):
                loit["alerted"] = True
                loit["alert_seq"] = f.seq
                key = loit["episode_key"] if dedup else f"loitering:{f.zone}:f{f.seq}"
                risk = score_incident(
                    "loitering", zone_obj, after_hours_flag,
                    loit["observed_ms"], prior_incidents_count,
                    len(set(loit["raw_ids"])) > 1,
                )
                actions.append(EpisodeAction(
                    action="open_incident",
                    rule_id="loitering",
                    episode_key=key,
                    zone=f.zone,
                    start_seq=loit["start"],
                    alert_seq=f.seq,
                    end_seq=None,
                    observed_ms=loit["observed_ms"],
                    gap_count=loit["gaps"],
                    track_id=loit["raw_ids"][-1] if loit["raw_ids"] else None,
                    title=f"Loitering detected in {zone_obj.name if zone_obj else f.zone}",
                    summary=f"Continuous zone occupancy reached {loit['observed_ms'] // 1000} s (>{cfg.loitering_s} s).",
                    uncertainty=_uncertainty_note(loit["raw_ids"], loit["gaps"], after_hours_flag, time_note),
                    risk=risk,
                    details={"raw_ids_seen": list(loit["raw_ids"]), "local_time": time_note},
                ))
        else:
            if loit and loit["alerted"]:
                risk = score_incident(
                    "loitering", zone_lookup(zones, loit["zone"]), after_hours_flag,
                    loit["observed_ms"], max(0, prior_incidents_count - 1),
                    len(set(loit["raw_ids"])) > 1,
                )
                actions.append(EpisodeAction(
                    action="end_incident",
                    rule_id="loitering",
                    episode_key=loit["episode_key"],
                    zone=loit["zone"],
                    start_seq=loit["start"],
                    alert_seq=loit["alert_seq"],
                    end_seq=loit["last"],
                    observed_ms=loit["observed_ms"],
                    gap_count=loit["gaps"],
                    track_id=loit["raw_ids"][-1] if loit["raw_ids"] else None,
                    title="Loitering episode ended",
                    summary=f"Zone cleared after {loit['observed_ms'] // 1000} s.",
                    uncertainty=_uncertainty_note(loit["raw_ids"], loit["gaps"], after_hours_flag, time_note),
                    risk=risk,
                ))
            loit = {}
        mem["loitering_ep"] = loit

    # 4. Restricted zone entry (requires persistence_frames consecutive valid inside frames)
    is_restricted = bool(zone_obj and zone_obj.kind == "restricted")
    restricted_zone_ids = {z.id for z in zones if z.kind == "restricted"}
    person_det_in_restricted = [
        d for d in (f.detections or [])
        if d.object == "person" and d.zone in restricted_zone_ids
    ]
    if cfg.enable_restricted_zone:
        r_ep: dict[str, Any] = dict(mem.get("restricted_ep") or {})
        inside_person = (
            bool(person_det_in_restricted)
            if f.detections
            else (is_restricted and f.object == "person")
        )
        active_rz_id = person_det_in_restricted[0].zone if person_det_in_restricted else f.zone
        active_rz_obj = zone_lookup(zones, active_rz_id) or zone_obj
        active_rz_tid = (
            person_det_in_restricted[0].raw_id
            if person_det_in_restricted and person_det_in_restricted[0].raw_id is not None
            else f.raw_id
        )
        if inside_person:
            if not r_ep:
                r_ep = {
                    "zone": active_rz_id,
                    "start": f.seq,
                    "last": f.seq,
                    "streak": 1,
                    "outside_streak": 0,
                    "observed_ms": 0,
                    "alerted": False,
                    "alert_seq": None,
                    "gaps": 0,
                    "raw_ids": [active_rz_tid] if active_rz_tid is not None else [],
                    "episode_key": f"restricted_zone:{active_rz_id}:{f.seq}",
                }
            else:
                if f.seq == r_ep["last"] + 1:
                    r_ep["observed_ms"] += step_ms
                r_ep["last"] = f.seq
                r_ep["streak"] += 1
                r_ep["outside_streak"] = 0
                if active_rz_tid is not None and active_rz_tid not in r_ep["raw_ids"]:
                    r_ep["raw_ids"].append(active_rz_tid)

            if r_ep["streak"] >= cfg.persistence_frames and (not r_ep["alerted"] or not dedup):
                r_ep["alerted"] = True
                r_ep["alert_seq"] = f.seq
                key = r_ep["episode_key"] if dedup else f"restricted_zone:{active_rz_id}:f{f.seq}"
                risk = score_incident(
                    "restricted_zone", active_rz_obj, after_hours_flag,
                    r_ep["observed_ms"], prior_incidents_count,
                    len(set(r_ep["raw_ids"])) > 1,
                )
                actions.append(EpisodeAction(
                    action="open_incident",
                    rule_id="restricted_zone",
                    episode_key=key,
                    zone=active_rz_id,
                    start_seq=r_ep["start"],
                    alert_seq=f.seq,
                    end_seq=None,
                    observed_ms=r_ep["observed_ms"],
                    gap_count=r_ep["gaps"],
                    track_id=r_ep["raw_ids"][-1] if r_ep["raw_ids"] else None,
                    title=f"Restricted zone entry: {active_rz_obj.name if active_rz_obj else active_rz_id}",
                    summary=f"Confirmed person inside restricted zone ({r_ep['streak']} consecutive samples).",
                    uncertainty=_uncertainty_note(r_ep["raw_ids"], r_ep["gaps"], after_hours_flag, time_note),
                    risk=risk,
                    details={"raw_ids_seen": list(r_ep["raw_ids"]), "local_time": time_note},
                ))
        elif f.object == "unknown" and r_ep:
            if f.seq - r_ep["last"] > cfg.max_gap_frames:
                if r_ep["alerted"]:
                    risk = score_incident(
                        "restricted_zone", zone_lookup(zones, r_ep["zone"]), after_hours_flag,
                        r_ep["observed_ms"], max(0, prior_incidents_count - 1),
                        len(set(r_ep["raw_ids"])) > 1,
                    )
                    actions.append(EpisodeAction(
                        action="end_incident",
                        rule_id="restricted_zone",
                        episode_key=r_ep["episode_key"],
                        zone=r_ep["zone"],
                        start_seq=r_ep["start"],
                        alert_seq=r_ep["alert_seq"],
                        end_seq=r_ep["last"],
                        observed_ms=r_ep["observed_ms"],
                        gap_count=r_ep["gaps"],
                        track_id=r_ep["raw_ids"][-1] if r_ep["raw_ids"] else None,
                        title="Restricted zone episode ended (gap)",
                        summary="Visibility lost past gap tolerance.",
                        uncertainty=_uncertainty_note(r_ep["raw_ids"], r_ep["gaps"], after_hours_flag, time_note),
                        risk=risk,
                    ))
                r_ep = {}
            else:
                r_ep["gaps"] += 1
        elif r_ep:
            r_ep["outside_streak"] += 1
            if r_ep["outside_streak"] >= cfg.persistence_frames:
                if r_ep["alerted"]:
                    risk = score_incident(
                        "restricted_zone", zone_lookup(zones, r_ep["zone"]), after_hours_flag,
                        r_ep["observed_ms"], max(0, prior_incidents_count - 1),
                        len(set(r_ep["raw_ids"])) > 1,
                    )
                    actions.append(EpisodeAction(
                        action="end_incident",
                        rule_id="restricted_zone",
                        episode_key=r_ep["episode_key"],
                        zone=r_ep["zone"],
                        start_seq=r_ep["start"],
                        alert_seq=r_ep["alert_seq"],
                        end_seq=r_ep["last"],
                        observed_ms=r_ep["observed_ms"],
                        gap_count=r_ep["gaps"],
                        track_id=r_ep["raw_ids"][-1] if r_ep["raw_ids"] else None,
                        title="Restricted zone episode cleared",
                        summary=f"Zone exited after {r_ep['observed_ms'] // 1000} s confirmed presence.",
                        uncertainty=_uncertainty_note(r_ep["raw_ids"], r_ep["gaps"], after_hours_flag, time_note),
                        risk=risk,
                    ))
                r_ep = {}
        mem["restricted_ep"] = r_ep

    # 5. Vehicle intrusion (vehicle in restricted zone, or after-hours anywhere non-empty)
    # Scope zone per detection when `detections[]` is present to prevent cross-object zone bleed!
    vehicle_dets = [d for d in (f.detections or []) if d.object in {"car", "truck", "motorcycle", "bus"}]
    restricted_veh_dets = [d for d in vehicle_dets if d.zone in restricted_zone_ids]
    vehicles = frame_vehicles(f)
    if cfg.enable_vehicle_intrusion:
        v_ep: dict[str, Any] = dict(mem.get("vehicle_ep") or {})
        if f.detections:
            intrusion = bool(restricted_veh_dets) or (bool(vehicle_dets) and after_hours_flag is True)
            chosen = restricted_veh_dets[0] if restricted_veh_dets else (vehicle_dets[0] if vehicle_dets else None)
            v_zone = chosen.zone if chosen else f.zone
            v_name = chosen.object if chosen else "vehicle"
            v_tid = chosen.raw_id if chosen else f.raw_id
        else:
            intrusion = bool(vehicles) and (is_restricted or after_hours_flag is True)
            v_zone = f.zone
            v_name = vehicles[0] if vehicles else "vehicle"
            v_tid = f.raw_id
        v_zone_obj = zone_lookup(zones, v_zone) or zone_obj
        if intrusion:
            if not v_ep:
                v_ep = {
                    "zone": v_zone,
                    "start": f.seq,
                    "last": f.seq,
                    "streak": 1,
                    "observed_ms": 0,
                    "alerted": False,
                    "alert_seq": None,
                    "vehicle": v_name,
                    "track_id": v_tid,
                    "episode_key": f"vehicle_intrusion:{v_zone}:{f.seq}",
                }
            else:
                if f.seq == v_ep["last"] + 1:
                    v_ep["observed_ms"] += step_ms
                v_ep["last"] = f.seq
                v_ep["streak"] += 1
            if v_ep["streak"] >= cfg.persistence_frames and (not v_ep["alerted"] or not dedup):
                v_ep["alerted"] = True
                v_ep["alert_seq"] = f.seq
                key = v_ep["episode_key"] if dedup else f"vehicle_intrusion:{v_zone}:f{f.seq}"
                risk = score_incident(
                    "vehicle_intrusion", v_zone_obj, after_hours_flag,
                    v_ep["observed_ms"], prior_incidents_count,
                )
                actions.append(EpisodeAction(
                    action="open_incident",
                    rule_id="vehicle_intrusion",
                    episode_key=key,
                    zone=v_zone,
                    start_seq=v_ep["start"],
                    alert_seq=f.seq,
                    end_seq=None,
                    observed_ms=v_ep["observed_ms"],
                    gap_count=0,
                    track_id=v_tid,
                    title=f"Vehicle intrusion ({v_name}) in {v_zone_obj.name if v_zone_obj else v_zone}",
                    summary=(
                        f"Unauthorized {v_name} detected "
                        f"({'after-hours' if after_hours_flag else 'restricted zone'})."
                    ),
                    uncertainty=_uncertainty_note([v_tid] if v_tid is not None else [], 0, after_hours_flag, time_note),
                    risk=risk,
                    details={"vehicles": vehicles, "local_time": time_note},
                ))
        elif v_ep:
            if v_ep["alerted"]:
                risk = score_incident(
                    "vehicle_intrusion", zone_lookup(zones, v_ep["zone"]), after_hours_flag,
                    v_ep["observed_ms"], max(0, prior_incidents_count - 1),
                )
                actions.append(EpisodeAction(
                    action="end_incident",
                    rule_id="vehicle_intrusion",
                    episode_key=v_ep["episode_key"],
                    zone=v_ep["zone"],
                    start_seq=v_ep["start"],
                    alert_seq=v_ep["alert_seq"],
                    end_seq=v_ep["last"],
                    observed_ms=v_ep["observed_ms"],
                    gap_count=0,
                    track_id=v_ep["track_id"],
                    title="Vehicle intrusion episode ended",
                    summary=f"Vehicle departed after {v_ep['observed_ms'] // 1000} s.",
                    uncertainty="",
                    risk=risk,
                ))
            v_ep = {}
        mem["vehicle_ep"] = v_ep

    # 6. After-hours activity (only fires if capture UTC anchor & timezone are known)
    if cfg.enable_after_hours and after_hours_flag is True:
        ah_ep: dict[str, Any] = dict(mem.get("after_hours_ep") or {})
        has_activity = f.object not in ("empty", "unknown")
        if has_activity:
            if not ah_ep:
                ah_ep = {
                    "zone": f.zone,
                    "start": f.seq,
                    "last": f.seq,
                    "observed_ms": 0,
                    "alerted": False,
                    "alert_seq": None,
                    "episode_key": f"after_hours:{f.zone}:{f.seq}",
                }
            else:
                if f.seq == ah_ep["last"] + 1:
                    ah_ep["observed_ms"] += step_ms
                ah_ep["last"] = f.seq
            if not ah_ep["alerted"] or not dedup:
                ah_ep["alerted"] = True
                ah_ep["alert_seq"] = f.seq
                key = ah_ep["episode_key"] if dedup else f"after_hours:{f.zone}:f{f.seq}"
                risk = score_incident(
                    "after_hours", zone_obj, True,
                    ah_ep["observed_ms"], prior_incidents_count,
                )
                actions.append(EpisodeAction(
                    action="open_incident",
                    rule_id="after_hours",
                    episode_key=key,
                    zone=f.zone,
                    start_seq=ah_ep["start"],
                    alert_seq=f.seq,
                    end_seq=None,
                    observed_ms=ah_ep["observed_ms"],
                    gap_count=0,
                    track_id=f.raw_id,
                    title=f"After-hours {f.object} activity at {zone_obj.name if zone_obj else f.zone}",
                    summary=f"Activity detected outside active hours ({time_note}).",
                    uncertainty="",
                    risk=risk,
                    details={"local_time": time_note, "object": f.object},
                ))
        elif ah_ep:
            if ah_ep["alerted"]:
                risk = score_incident(
                    "after_hours", zone_lookup(zones, ah_ep["zone"]), True,
                    ah_ep["observed_ms"], max(0, prior_incidents_count - 1),
                )
                actions.append(EpisodeAction(
                    action="end_incident",
                    rule_id="after_hours",
                    episode_key=ah_ep["episode_key"],
                    zone=ah_ep["zone"],
                    start_seq=ah_ep["start"],
                    alert_seq=ah_ep["alert_seq"],
                    end_seq=ah_ep["last"],
                    observed_ms=ah_ep["observed_ms"],
                    gap_count=0,
                    track_id=None,
                    title="After-hours activity ended",
                    summary=f"Activity cleared after {ah_ep['observed_ms'] // 1000} s.",
                    uncertainty="",
                    risk=risk,
                ))
            ah_ep = {}
        mem["after_hours_ep"] = ah_ep

    # 7. Crowd formation (> crowd_threshold people in a frame)
    people = frame_people_count(f)
    if cfg.enable_crowd_formation:
        c_ep: dict[str, Any] = dict(mem.get("crowd_ep") or {})
        if people > cfg.crowd_threshold:
            if not c_ep:
                c_ep = {
                    "zone": f.zone,
                    "start": f.seq,
                    "last": f.seq,
                    "observed_ms": 0,
                    "alerted": False,
                    "alert_seq": None,
                    "peak": people,
                    "episode_key": f"crowd_formation:{f.zone}:{f.seq}",
                }
            else:
                if f.seq == c_ep["last"] + 1:
                    c_ep["observed_ms"] += step_ms
                c_ep["last"] = f.seq
                c_ep["peak"] = max(c_ep["peak"], people)
            if not c_ep["alerted"] or not dedup:
                c_ep["alerted"] = True
                c_ep["alert_seq"] = f.seq
                key = c_ep["episode_key"] if dedup else f"crowd_formation:{f.zone}:f{f.seq}"
                risk = score_incident(
                    "crowd_formation", zone_obj, after_hours_flag,
                    c_ep["observed_ms"], prior_incidents_count,
                )
                actions.append(EpisodeAction(
                    action="open_incident",
                    rule_id="crowd_formation",
                    episode_key=key,
                    zone=f.zone,
                    start_seq=c_ep["start"],
                    alert_seq=f.seq,
                    end_seq=None,
                    observed_ms=c_ep["observed_ms"],
                    gap_count=0,
                    track_id=None,
                    title=f"Crowd formation ({people} people) at {zone_obj.name if zone_obj else f.zone}",
                    summary=f"Detected {people} people (threshold >{cfg.crowd_threshold}).",
                    uncertainty="Crowd counts are frame-level detections, not deduplicated identities.",
                    risk=risk,
                    details={"people_count": people, "peak_count": c_ep["peak"]},
                ))
        elif c_ep:
            if c_ep["alerted"]:
                risk = score_incident(
                    "crowd_formation", zone_lookup(zones, c_ep["zone"]), after_hours_flag,
                    c_ep["observed_ms"], max(0, prior_incidents_count - 1),
                )
                actions.append(EpisodeAction(
                    action="end_incident",
                    rule_id="crowd_formation",
                    episode_key=c_ep["episode_key"],
                    zone=c_ep["zone"],
                    start_seq=c_ep["start"],
                    alert_seq=c_ep["alert_seq"],
                    end_seq=c_ep["last"],
                    observed_ms=c_ep["observed_ms"],
                    gap_count=0,
                    track_id=None,
                    title="Crowd formation dispersed",
                    summary=f"Peak {c_ep['peak']} people dispersed.",
                    uncertainty="",
                    risk=risk,
                ))
            c_ep = {}
        mem["crowd_ep"] = c_ep

    # 8. Low battery (< low_battery_pct)
    if cfg.enable_low_battery and f.battery_pct is not None:
        b_ep: dict[str, Any] = dict(mem.get("battery_ep") or {})
        if f.battery_pct < cfg.low_battery_pct:
            if not b_ep:
                b_ep = {
                    "start": f.seq,
                    "last": f.seq,
                    "observed_ms": 0,
                    "alerted": False,
                    "alert_seq": None,
                    "min_pct": f.battery_pct,
                    "episode_key": f"low_battery:{f.zone}:{f.seq}",
                }
            else:
                if f.seq == b_ep["last"] + 1:
                    b_ep["observed_ms"] += step_ms
                b_ep["last"] = f.seq
                b_ep["min_pct"] = min(b_ep["min_pct"], f.battery_pct)
            if not b_ep["alerted"] or not dedup:
                b_ep["alerted"] = True
                b_ep["alert_seq"] = f.seq
                key = b_ep["episode_key"] if dedup else f"low_battery:{f.zone}:f{f.seq}"
                risk = score_incident(
                    "low_battery", zone_obj, after_hours_flag,
                    b_ep["observed_ms"], prior_incidents_count,
                )
                actions.append(EpisodeAction(
                    action="open_incident",
                    rule_id="low_battery",
                    episode_key=key,
                    zone=f.zone,
                    start_seq=b_ep["start"],
                    alert_seq=f.seq,
                    end_seq=None,
                    observed_ms=b_ep["observed_ms"],
                    gap_count=0,
                    track_id=None,
                    title=f"Low drone battery ({f.battery_pct:.1f}%)",
                    summary=f"Battery dropped below {cfg.low_battery_pct:.0f}% threshold. Initiate RTB review.",
                    uncertainty="",
                    risk=risk,
                    details={"battery_pct": f.battery_pct, "min_battery_pct": b_ep["min_pct"]},
                ))
        elif b_ep:
            if b_ep.get("alerted"):
                risk = score_incident(
                    "low_battery", zone_obj, after_hours_flag,
                    b_ep["observed_ms"], max(0, prior_incidents_count - 1),
                )
                actions.append(EpisodeAction(
                    action="end_incident",
                    rule_id="low_battery",
                    episode_key=b_ep["episode_key"],
                    zone=f.zone,
                    start_seq=b_ep["start"],
                    alert_seq=b_ep["alert_seq"],
                    end_seq=b_ep["last"],
                    observed_ms=b_ep["observed_ms"],
                    gap_count=0,
                    track_id=None,
                    title=f"Drone battery recovered ({f.battery_pct:.1f}%)",
                    summary=f"Battery recovered above {cfg.low_battery_pct:.0f}% (minimum observed: {b_ep['min_pct']:.1f}%).",
                    uncertainty="",
                    risk=risk,
                ))
            b_ep = {}
        mem["battery_ep"] = b_ep

    # 9. Signal loss (signal_ok is False OR >= signal_loss_frames consecutive unknown frames)
    if cfg.enable_signal_loss:
        s_ep: dict[str, Any] = dict(mem.get("signal_ep") or {})
        dropped = (f.signal_ok is False) or (f.object == "unknown")
        if dropped:
            if not s_ep:
                s_ep = {
                    "start": f.seq,
                    "last": f.seq,
                    "streak": 1,
                    "observed_ms": 0,
                    "alerted": False,
                    "alert_seq": None,
                    "explicit_drop": f.signal_ok is False,
                    "episode_key": f"signal_loss:{f.zone}:{f.seq}",
                }
            else:
                if f.seq == s_ep["last"] + 1:
                    s_ep["observed_ms"] += step_ms
                s_ep["last"] = f.seq
                s_ep["streak"] += 1
                s_ep["explicit_drop"] = s_ep["explicit_drop"] or (f.signal_ok is False)
            if s_ep["streak"] >= cfg.signal_loss_frames and (not s_ep["alerted"] or not dedup):
                s_ep["alerted"] = True
                s_ep["alert_seq"] = f.seq
                key = s_ep["episode_key"] if dedup else f"signal_loss:{f.zone}:f{f.seq}"
                risk = score_incident(
                    "signal_loss", zone_obj, after_hours_flag,
                    s_ep["observed_ms"], prior_incidents_count,
                )
                actions.append(EpisodeAction(
                    action="open_incident",
                    rule_id="signal_loss",
                    episode_key=key,
                    zone=f.zone,
                    start_seq=s_ep["start"],
                    alert_seq=f.seq,
                    end_seq=None,
                    observed_ms=s_ep["observed_ms"],
                    gap_count=s_ep["streak"],
                    track_id=None,
                    title=f"Signal loss ({s_ep['streak']} consecutive frames)",
                    summary=(
                        f"Telemetry/video stream interrupted for {s_ep['streak']} s. "
                        f"Coverage blind spot — missing frames are NOT assumed safe."
                    ),
                    uncertainty="No observations recorded during outage; scene state is unknown.",
                    risk=risk,
                    details={"lost_frames": s_ep["streak"], "explicit_link_drop": s_ep["explicit_drop"]},
                ))
        elif s_ep:
            if s_ep["alerted"]:
                risk = score_incident(
                    "signal_loss", zone_lookup(zones, f.zone), after_hours_flag,
                    s_ep["observed_ms"], max(0, prior_incidents_count - 1),
                )
                actions.append(EpisodeAction(
                    action="end_incident",
                    rule_id="signal_loss",
                    episode_key=s_ep["episode_key"],
                    zone=f.zone,
                    start_seq=s_ep["start"],
                    alert_seq=s_ep["alert_seq"],
                    end_seq=s_ep["last"],
                    observed_ms=s_ep["observed_ms"],
                    gap_count=s_ep["streak"],
                    track_id=None,
                    title="Signal link restored",
                    summary=f"Link restored after {s_ep['streak']} missing frame(s).",
                    uncertainty="Frames during outage remain unverified.",
                    risk=risk,
                ))
            s_ep = {}
        mem["signal_ep"] = s_ep

    # Avoid closing mismatched episode keys when running in non-deduplicated per-frame mode
    if not dedup:
        actions = [a for a in actions if a.action != "end_incident"]

    # Keep short-term memory summary metadata handy for UI / AI Investigator
    mem["last_seq"] = f.seq
    mem["last_zone"] = f.zone
    mem["last_object"] = f.object
    mem["after_hours"] = after_hours_flag
    mem["local_time"] = time_note
    return mem, legacy_action, actions
