"""Immutable, versioned 1 Hz observation fixtures. Publish changes under a new version."""
from dataclasses import dataclass
import json
from pathlib import Path

from backend.models import Detection, Frame, ScenarioName, ZoneConfig

ROOT_DIR = Path(__file__).resolve().parent.parent

DEFAULT_ZONES: tuple[ZoneConfig, ...] = (
    ZoneConfig(
        id="gate",
        name="North Gate",
        kind="gate",
        sensitivity=22,
        polygon=[(0.12, 0.25), (0.48, 0.25), (0.48, 0.72), (0.12, 0.72)],
    ),
    ZoneConfig(
        id="yard",
        name="Restricted Yard",
        kind="restricted",
        sensitivity=28,
        polygon=[(0.52, 0.18), (0.90, 0.18), (0.90, 0.78), (0.52, 0.78)],
    ),
    ZoneConfig(
        id="perimeter",
        name="Outer Perimeter",
        kind="perimeter",
        sensitivity=14,
        polygon=[(0.04, 0.06), (0.96, 0.06), (0.96, 0.94), (0.04, 0.94)],
    ),
)


@dataclass(frozen=True)
class ScenarioMeta:
    name: ScenarioName
    title: str
    description: str
    source_type: str
    capture_anchor_utc: str
    site_timezone: str
    duration_s: int
    highlights: tuple[str, ...]
    frames: tuple[Frame, ...]
    zones: tuple[ZoneConfig, ...]
    model_version: str = "none"
    video_url: str | None = None


def _north_gate_v1(seq: int) -> Frame:
    if seq < 3:
        obj, track, text = "truck", 3, "Truck passing through the gate"
    elif seq == 12:
        obj, track, text = "unknown", None, "Feed interrupted · visibility unknown"
    elif 4 <= seq <= 21:
        obj, track, text = "person", 7 if seq < 9 else 24, "Person observed at the gate"
    else:
        obj, track, text = "empty", None, "Gate clear"
    return Frame(
        seq=seq,
        object=obj,
        raw_id=track,
        zone="gate",
        altitude_m=32,
        description=text,
    )


def _night_yard_v1(seq: int) -> Frame:
    # 40-second after-hours patrol at 2026-12-18T20:45:00Z (02:15 IST next day).
    # Covers: vehicle intrusion, restricted zone entry, track ID switch, brief gap,
    # crowd formation (>5 people), low battery (<20%), and prolonged signal loss (>=3 frames).
    base_lat = 28.5355 + (seq * 0.000018)
    base_lon = 77.3910 + (0.000012 * (seq % 12))
    battery = max(14.0, round(24.0 - seq * 0.27, 1))
    heading = float((85 + seq * 4) % 360)
    speed = 3.2 if seq < 10 else (1.4 if seq < 26 else 2.6)

    if 0 <= seq <= 3:
        return Frame(
            seq=seq,
            object="empty",
            raw_id=None,
            zone="yard",
            altitude_m=38.0,
            description="After-hours patrol sweeping restricted yard",
            battery_pct=battery,
            signal_ok=True,
            lat=base_lat,
            lon=base_lon,
            heading_deg=heading,
            speed_mps=speed,
        )
    if 4 <= seq <= 7:
        # Vehicle intrusion inside restricted yard
        return Frame(
            seq=seq,
            object="car",
            raw_id=101,
            zone="yard",
            altitude_m=36.0,
            description="Unscheduled sedan detected inside restricted yard",
            battery_pct=battery,
            signal_ok=True,
            lat=base_lat,
            lon=base_lon,
            heading_deg=heading,
            speed_mps=speed,
            detections=[
                Detection(
                    object="car",
                    raw_id=101,
                    confidence=0.91,
                    zone="yard",
                    bbox=(0.56, 0.42, 0.72, 0.60),
                )
            ],
        )
    if seq == 14:
        # Single brief gap inside yard observation
        return Frame(
            seq=seq,
            object="unknown",
            raw_id=None,
            zone="yard",
            altitude_m=35.0,
            description="Brief camera occlusion · visibility unknown",
            battery_pct=battery,
            signal_ok=True,
            lat=base_lat,
            lon=base_lon,
            heading_deg=heading,
            speed_mps=speed,
        )
    if 8 <= seq <= 19:
        # Person in restricted yard with tracker ID switch at seq 13
        tid = 41 if seq < 13 else 58
        return Frame(
            seq=seq,
            object="person",
            raw_id=tid,
            zone="yard",
            altitude_m=35.0,
            description="Person observed near restricted storage bay",
            battery_pct=battery,
            signal_ok=True,
            lat=base_lat,
            lon=base_lon,
            heading_deg=heading,
            speed_mps=speed,
            detections=[
                Detection(
                    object="person",
                    raw_id=tid,
                    confidence=0.88,
                    zone="yard",
                    bbox=(0.64, 0.34, 0.69, 0.56),
                )
            ],
        )
    if 20 <= seq <= 25:
        # Crowd formation (7 people at gate)
        dets = [
            Detection(
                object="person",
                raw_id=200 + idx,
                confidence=0.84,
                zone="gate",
                bbox=(0.16 + idx * 0.04, 0.38, 0.19 + idx * 0.04, 0.62),
            )
            for idx in range(7)
        ]
        return Frame(
            seq=seq,
            object="person",
            raw_id=200,
            zone="gate",
            altitude_m=34.0,
            description="Group of 7 people gathered at North Gate",
            battery_pct=battery,
            signal_ok=True,
            lat=base_lat,
            lon=base_lon,
            heading_deg=heading,
            speed_mps=speed,
            people_count=7,
            detections=dets,
        )
    if 28 <= seq <= 31:
        # Prolonged signal loss (4 consecutive frames)
        return Frame(
            seq=seq,
            object="unknown",
            raw_id=None,
            zone="gate",
            altitude_m=34.0,
            description="Telemetry & video link lost · visibility unknown",
            battery_pct=battery,
            signal_ok=False,
            lat=base_lat,
            lon=base_lon,
            heading_deg=heading,
            speed_mps=0.0,
        )
    return Frame(
        seq=seq,
        object="empty",
        raw_id=None,
        zone="gate",
        altitude_m=32.0,
        description="Link restored · gate & yard clear" if seq >= 32 else "Patrol transitioning to gate",
        battery_pct=battery,
        signal_ok=True,
        lat=base_lat,
        lon=base_lon,
        heading_deg=heading,
        speed_mps=speed,
    )


SCENARIO_META: dict[ScenarioName, ScenarioMeta] = {
    "north-gate-v1": ScenarioMeta(
        name="north-gate-v1",
        title="North Gate Occupancy",
        description="Daytime 25 s patrol: truck pass, person occupancy with raw track ID switch (7 -> 24), and a 1 s feed gap.",
        source_type="simulated",
        capture_anchor_utc="2026-12-19T08:30:00Z",  # 14:00 IST
        site_timezone="Asia/Kolkata",
        duration_s=25,
        highlights=("truck pass (0–2 s)", "ID switch at 9 s", "1 s gap at 12 s", "gate clear at 22 s"),
        frames=tuple(_north_gate_v1(seq) for seq in range(25)),
        zones=DEFAULT_ZONES,
    ),
    "night-yard-v1": ScenarioMeta(
        name="night-yard-v1",
        title="Night Yard Intrusion & Telemetry",
        description="After-hours 40 s patrol (02:15 IST): vehicle intrusion, restricted zone entry, ID switch, crowd formation (7 people), low battery (<20%), and 4 s signal loss.",
        source_type="simulated",
        capture_anchor_utc="2026-12-18T20:45:00Z",  # 02:15 IST
        site_timezone="Asia/Kolkata",
        duration_s=40,
        highlights=(
            "after-hours vehicle intrusion (4–7 s)",
            "restricted zone person + ID switch (8–19 s)",
            "crowd of 7 at gate (20–25 s)",
            "low battery <20% & 4 s signal loss (28–31 s)",
        ),
        frames=tuple(_night_yard_v1(seq) for seq in range(40)),
        zones=DEFAULT_ZONES,
    ),
}


def _load_prerecorded_scenario(slug: ScenarioName) -> None:
    path = ROOT_DIR / "scenarios" / "prerecorded" / f"{slug}.json"
    if not path.exists():
        return
    raw = json.loads(path.read_text(encoding="utf-8"))
    zones = tuple(ZoneConfig.model_validate(z) for z in raw.get("zones", [])) or DEFAULT_ZONES
    frames: list[Frame] = []
    for item in raw.get("frames", []):
        dets = [Detection.model_validate(d) for d in item.get("detections", [])] if item.get("detections") else None
        frames.append(
            Frame(
                seq=int(item["seq"]),
                object=item["object"],
                raw_id=item.get("raw_id"),
                zone=item["zone"],
                altitude_m=float(item.get("altitude_m", 12.0)),
                description=str(item["description"])[:200],
                people_count=item.get("people_count"),
                detections=dets,
            )
        )
    totals = raw.get("class_detection_totals") or {}
    summary_hl = ", ".join(f"{v} {k}" for k, v in totals.items()) or "real video clip"
    src_fps = raw.get("src_fps", 12)
    SCENARIO_META[slug] = ScenarioMeta(
        name=slug,
        title=raw.get("title", slug),
        description=raw.get("description", "Prerecorded real clip processed offline with YOLO11n + ByteTrack."),
        source_type="prerecorded",
        capture_anchor_utc=raw.get("capture_anchor_utc", "2026-12-19T08:30:00Z"),
        site_timezone=raw.get("site_timezone", "Asia/Kolkata"),
        duration_s=len(frames),
        highlights=(
            f"YOLO11n+ByteTrack detections: {summary_hl}",
            f"Native {src_fps} FPS tracking → 1 frame/s index",
            f"Source clip: {raw.get('input_filename', slug)}",
        ),
        frames=tuple(frames),
        zones=zones,
        model_version=str(raw.get("model_version", "yolo11n+bytetrack")),
        video_url=raw.get("video_url"),
    )


_PRE_DIR = Path(__file__).resolve().parent.parent / "scenarios" / "prerecorded"
if _PRE_DIR.exists():
    for _pre_path in sorted(_PRE_DIR.glob("*.json")):
        _load_prerecorded_scenario(_pre_path.stem)

SCENARIOS: dict[str, tuple[Frame, ...]] = {
    name: meta.frames for name, meta in SCENARIO_META.items()
}
