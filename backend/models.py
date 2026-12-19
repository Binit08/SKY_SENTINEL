"""Strict Pydantic domain models for SkySentinel."""
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

ObjectClass = Literal[
    "person", "car", "truck", "motorcycle", "bicycle", "bus", "empty", "unknown"
]
SourceType = Literal["simulated", "prerecorded", "runtime"]
ZoneKind = Literal["gate", "restricted", "yard", "perimeter"]
Severity = Literal["low", "medium", "high", "critical"]
IncidentStatus = Literal["open", "acknowledged", "escalated", "closed"]
MissionStatus = Literal["manual", "ready", "running", "paused", "interrupted", "complete"]
ScenarioName = Literal["north-gate-v1", "night-yard-v1", "outdoor-real-v1"]


class Detection(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    object: Literal["person", "car", "truck", "motorcycle", "bicycle", "bus"]
    raw_id: int | None = Field(None, ge=0)
    confidence: float = Field(1.0, ge=0.0, le=1.0)
    zone: str = Field(..., min_length=1, max_length=64)
    # Normalized unpadded coordinates [x1, y1, x2, y2] in [0, 1]
    bbox: tuple[float, float, float, float] | None = None

    @model_validator(mode="after")
    def validate_bbox(self) -> "Detection":
        if self.bbox is not None:
            x1, y1, x2, y2 = self.bbox
            if not (0.0 <= x1 <= x2 <= 1.0 and 0.0 <= y1 <= y2 <= 1.0):
                raise ValueError("bbox coordinates must be normalized [0,1] with x1<=x2, y1<=y2")
        return self


class Frame(BaseModel):
    """Observation record. Backward-compatible with starter north-gate-v1 frames."""

    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)
    seq: int = Field(ge=0, le=36000)
    object: ObjectClass
    raw_id: int | None = Field(None, ge=0)
    zone: str = Field(min_length=1, max_length=64)
    altitude_m: float = Field(ge=0, le=500)
    description: str = Field(min_length=1, max_length=200)
    # Optional rich telemetry & multi-object detections for v2 scenarios / real footage
    battery_pct: float | None = Field(None, ge=0.0, le=100.0)
    signal_ok: bool | None = None
    lat: float | None = Field(None, ge=-90.0, le=90.0)
    lon: float | None = Field(None, ge=-180.0, le=180.0)
    heading_deg: float | None = Field(None, ge=0.0, le=360.0)
    speed_mps: float | None = Field(None, ge=0.0, le=60.0)
    detections: list[Detection] | None = None
    people_count: int | None = Field(None, ge=0, le=500)


class ZoneConfig(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    id: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=120)
    kind: ZoneKind
    sensitivity: int = Field(20, ge=0, le=30)
    # Normalized polygon vertices [(x, y), ...] in unpadded frame coordinates
    polygon: list[tuple[float, float]] = Field(default_factory=list)


class RuleConfig(BaseModel):
    """Deterministic security rule configuration frozen per run."""

    model_config = ConfigDict(extra="forbid")
    gate_occupancy_s: int = Field(10, ge=2, le=300)
    loitering_s: int = Field(120, ge=5, le=1800)
    crowd_threshold: int = Field(5, ge=2, le=200)
    low_battery_pct: float = Field(20.0, ge=5.0, le=50.0)
    signal_loss_frames: int = Field(3, ge=2, le=30)
    persistence_frames: int = Field(2, ge=1, le=10)
    max_gap_frames: int = Field(2, ge=0, le=10)
    # Site-local hours for after-hours rule (inclusive start, exclusive end; supports wrap past midnight)
    after_hours_start_hour: int = Field(22, ge=0, le=23)
    after_hours_end_hour: int = Field(6, ge=0, le=23)
    site_timezone: str = Field("Asia/Kolkata", min_length=1, max_length=64)
    # Optional override: enable/disable individual rules
    enable_gate_occupancy: bool = True
    enable_loitering: bool = True
    enable_restricted_zone: bool = True
    enable_after_hours: bool = True
    enable_vehicle_intrusion: bool = True
    enable_crowd_formation: bool = True
    enable_low_battery: bool = True
    enable_signal_loss: bool = True
    # Mode: episode-based deduplication (recommended) vs per-frame baseline (for evals)
    deduplicate_episodes: bool = True


class MissionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    threshold_s: int = Field(10, ge=2, le=120)
    scenario: ScenarioName | None = None
    title: str | None = Field(None, min_length=1, max_length=120)
    site_timezone: str = Field("Asia/Kolkata", min_length=1, max_length=64)
    capture_anchor_utc: str | None = Field(None, max_length=64)
    rule_config: RuleConfig | None = None
    zones: list[ZoneConfig] | None = None


class RerunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: str = Field("Simulation rerun", min_length=1, max_length=120)
    rule_config: RuleConfig
    zones: list[ZoneConfig] | None = None


class IncidentActionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: str = Field("", max_length=500)
    actor: str = Field("operator", min_length=1, max_length=80)


class RiskBreakdown(BaseModel):
    zone_sensitivity: int = Field(ge=0, le=30)
    time_of_occurrence: int = Field(ge=0, le=20)
    activity_duration: int = Field(ge=0, le=20)
    behavior_pattern: int = Field(ge=0, le=20)
    prior_incidents: int = Field(ge=0, le=10)
    total: int = Field(ge=0, le=100)
    severity: Severity


def compute_risk_model(
    zone_sensitivity: int,
    time_of_occurrence: int,
    activity_duration: int,
    behavior_pattern: int,
    prior_incidents: int,
) -> dict[str, Any]:
    zs = max(0, min(30, int(zone_sensitivity)))
    to = max(0, min(20, int(time_of_occurrence)))
    ad = max(0, min(20, int(activity_duration)))
    bp = max(0, min(20, int(behavior_pattern)))
    pi = max(0, min(10, int(prior_incidents)))
    total = zs + to + ad + bp + pi
    if total >= 75:
        severity: Severity = "critical"
    elif total >= 50:
        severity = "high"
    elif total >= 25:
        severity = "medium"
    else:
        severity = "low"
    return RiskBreakdown(
        zone_sensitivity=zs,
        time_of_occurrence=to,
        activity_duration=ad,
        behavior_pattern=bp,
        prior_incidents=pi,
        total=total,
        severity=severity,
    ).model_dump()
