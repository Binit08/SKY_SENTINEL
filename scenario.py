"""Compatibility shim re-exporting versioned scenarios from backend.scenarios."""
from backend.models import Frame, ScenarioName as Scenario
from backend.scenarios import SCENARIOS

__all__ = ["Frame", "Scenario", "SCENARIOS"]
