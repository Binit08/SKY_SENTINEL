"""Immutable, preclassified 1 Hz observations. Publish changes under a new version."""
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class Frame(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)
    seq: int = Field(ge=0, le=3600)
    object: Literal["person", "truck", "empty", "unknown"]
    raw_id: int | None = Field(None, ge=0)
    zone: Literal["gate", "yard"]
    altitude_m: float = Field(ge=0, le=500)
    description: str = Field(min_length=1, max_length=200)


def _north_gate_v1(seq: int) -> Frame:
    if seq < 3:
        obj, track, text = "truck", 3, "Truck passing through the gate"
    elif seq == 12:
        obj, track, text = "unknown", None, "Feed interrupted · visibility unknown"
    elif 4 <= seq <= 21:
        obj, track, text = "person", 7 if seq < 9 else 24, "Person observed at the gate"
    else:
        obj, track, text = "empty", None, "Gate clear"
    return Frame(seq=seq, object=obj, raw_id=track, zone="gate",
                 altitude_m=32, description=text)


Scenario = Literal["north-gate-v1"]
SCENARIOS = {"north-gate-v1": tuple(_north_gate_v1(seq) for seq in range(25))}
