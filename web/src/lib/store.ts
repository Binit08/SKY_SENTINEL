"use client";

import { create } from "zustand";
import { DEFAULT_RULE_CONFIG, type RuleConfig, type ZoneConfig } from "./types";

interface OpsState {
  activeMissionId: string | null;
  activeRunId: string | null;
  selectedScenario: "north-gate-v1" | "night-yard-v1" | "outdoor-real-v1";
  ruleConfig: RuleConfig;
  customZones: ZoneConfig[] | null;
  lastSyncedAt: number | null;
  setActive: (missionId: string | null, runId: string | null) => void;
  setScenario: (scenario: "north-gate-v1" | "night-yard-v1" | "outdoor-real-v1") => void;
  setRuleConfig: (patch: Partial<RuleConfig>) => void;
  resetRuleConfig: () => void;
  setCustomZones: (zones: ZoneConfig[] | null) => void;
  markSynced: () => void;
}

export const useOpsStore = create<OpsState>((set) => ({
  activeMissionId: null,
  activeRunId: null,
  selectedScenario: "night-yard-v1",
  ruleConfig: DEFAULT_RULE_CONFIG,
  customZones: null,
  lastSyncedAt: null,
  setActive: (missionId, runId) => set({ activeMissionId: missionId, activeRunId: runId }),
  setScenario: (selectedScenario) => set({ selectedScenario }),
  setRuleConfig: (patch) => set((s) => ({ ruleConfig: { ...s.ruleConfig, ...patch } })),
  resetRuleConfig: () => set({ ruleConfig: DEFAULT_RULE_CONFIG }),
  setCustomZones: (customZones) => set({ customZones }),
  markSynced: () => set({ lastSyncedAt: Date.now() }),
}));
