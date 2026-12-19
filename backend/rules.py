"""Deterministic, explainable security rules, timezone checks, risk scoring, and citations."""
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from backend.models import Frame, RuleConfig, ZoneConfig, compute_risk_model

VEHICLE_CLASSES = frozenset({"car", "truck", "motorcycle", "bicycle", "bus"})
ENGINE_VERSION = "rules-v2"


def format_ts_ms(pts_us: int) -> str:
    total_ms = max(0, pts_us // 1000)
    hours, rem = divmod(total_ms, 3_600_000)
    minutes, rem = divmod(rem, 60_000)
    seconds, millis = divmod(rem, 1_000)
    return f"{hours:02d}:{minutes:02d}:{seconds:02d}.{millis:03d}"


def format_citation(
    run_id: str,
    event_id: str,
    start_seq: int,
    end_seq: int,
    start_pts_us: int,
    end_pts_us: int,
) -> str:
    """Exact server-built citation format required by ARCHITECTURE.md."""
    return (
        f"[run={run_id} | event={event_id} | frames={start_seq}–{end_seq} "
        f"| t={format_ts_ms(start_pts_us)}–{format_ts_ms(end_pts_us)}]"
    )


def parse_iso_utc(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def is_after_hours(
    capture_anchor_utc: str | None,
    pts_ms: int,
    cfg: RuleConfig,
) -> tuple[bool | None, str]:
    """Return (is_after_hours_or_None_if_unknown, local_time_note).

    Per ARCHITECTURE.md: if the UTC capture anchor or timezone is unknown,
    disable after-hours decisions rather than guessing.
    """
    anchor = parse_iso_utc(capture_anchor_utc)
    if anchor is None:
        return None, "After-hours check disabled: capture UTC anchor unknown."
    try:
        tz = ZoneInfo(cfg.site_timezone)
    except ZoneInfoNotFoundError:
        return None, f"After-hours check disabled: unknown timezone '{cfg.site_timezone}'."
    local_dt = (anchor + timedelta(milliseconds=pts_ms)).astimezone(tz)
    hour = local_dt.hour
    start, end = cfg.after_hours_start_hour, cfg.after_hours_end_hour
    if start == end:
        active = False
    elif start < end:
        active = start <= hour < end
    else:
        # Wraps past midnight (e.g. 22 -> 6)
        active = hour >= start or hour < end
    return active, local_dt.strftime("%Y-%m-%d %H:%M:%S %Z")


def zone_lookup(zones: list[ZoneConfig], zone_id: str) -> ZoneConfig | None:
    for z in zones:
        if z.id == zone_id:
            return z
    return None


def frame_people_count(f: Frame) -> int:
    if f.people_count is not None:
        return f.people_count
    if f.detections:
        return sum(1 for d in f.detections if d.object == "person")
    return 1 if f.object == "person" else 0


def frame_vehicles(f: Frame) -> list[str]:
    if f.detections:
        return [d.object for d in f.detections if d.object in VEHICLE_CLASSES]
    if f.object in VEHICLE_CLASSES:
        return [f.object]
    return []


def score_incident(
    rule_id: str,
    zone: ZoneConfig | None,
    after_hours_flag: bool | None,
    observed_ms: int,
    prior_incidents_count: int,
    id_switched: bool = False,
) -> dict[str, Any]:
    """Explainable 100-point risk rubric from PROJECT_SPEC.md:
    Zone sensitivity (30), Time of occurrence (20), Activity duration (20),
    Behavior pattern (20), Related prior incidents (10).
    """
    zs = zone.sensitivity if zone else 15
    if rule_id in ("low_battery", "signal_loss"):
        zs = 20

    if after_hours_flag is True:
        to = 20
    elif after_hours_flag is None:
        to = 5  # conservative unknown baseline
    else:
        to = 6

    seconds = observed_ms / 1000.0
    if rule_id in ("signal_loss", "low_battery"):
        ad = 14 if seconds >= 3 else 10
    elif seconds >= 120:
        ad = 20
    elif seconds >= 30:
        ad = 15
    elif seconds >= 10:
        ad = 11
    elif seconds >= 2:
        ad = 7
    else:
        ad = 4

    behavior_map = {
        "restricted_zone": 18,
        "vehicle_intrusion": 18,
        "crowd_formation": 16,
        "loitering": 17,
        "after_hours": 15,
        "gate_occupancy": 12,
        "signal_loss": 16,
        "low_battery": 13,
    }
    bp = behavior_map.get(rule_id, 10)
    if id_switched and bp < 20:
        bp = min(20, bp + 2)

    pi = min(10, prior_incidents_count * 5)
    return compute_risk_model(zs, to, ad, bp, pi)


def point_in_polygon(x: float, y: float, polygon: list[tuple[float, float]]) -> bool:
    """Standard ray-casting point-in-polygon check in normalized [0,1] coordinates."""
    if len(polygon) < 3:
        return False
    inside = False
    n = len(polygon)
    j = n - 1
    for i in range(n):
        xi, yi = polygon[i]
        xj, yj = polygon[j]
        intersects = ((yi > y) != (yj > y)) and (
            x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-12) + xi
        )
        if intersects:
            inside = not inside
        j = i
    return inside


def ground_contact_point(bbox: tuple[float, float, float, float]) -> tuple[float, float]:
    """Bottom-center ground contact approximation per ARCHITECTURE.md."""
    x1, _y1, x2, y2 = bbox
    return ((x1 + x2) / 2.0, y2)
