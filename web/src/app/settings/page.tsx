"use client";

import { useQuery } from "@tanstack/react-query";
import { RotateCcw, ShieldCheck } from "lucide-react";
import { skyApi } from "@/lib/api";
import { useOpsStore } from "@/lib/store";
import type { RuleConfig } from "@/lib/types";

const RULE_TOGGLES: { key: keyof RuleConfig; label: string; hint?: string }[] = [
  { key: "enable_gate_occupancy", label: "Gate Occupancy", hint: "Alert when a person stays at a gate past the threshold" },
  { key: "enable_loitering", label: "Loitering", hint: "Alert on extended presence in the same zone" },
  { key: "enable_restricted_zone", label: "Restricted Zone Entry" },
  { key: "enable_after_hours", label: "After-Hours Activity" },
  { key: "enable_vehicle_intrusion", label: "Vehicle Intrusion" },
  { key: "enable_crowd_formation", label: "Crowd Formation" },
  { key: "enable_low_battery", label: "Low Drone Battery" },
  { key: "enable_signal_loss", label: "Signal / Feed Loss" },
  { key: "deduplicate_episodes", label: "Episode Deduplication (recommended)", hint: "Group repeat detections into one incident" },
];

export default function SettingsPage() {
  const { ruleConfig, setRuleConfig, resetRuleConfig, customZones } = useOpsStore();

  const { data: health } = useQuery({
    queryKey: ["health"],
    queryFn: skyApi.health,
  });

  return (
    <div className="space-y-5 max-w-[1100px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
        </div>
        <button
          type="button"
          onClick={resetRuleConfig}
          className="h-9 px-3 rounded-lg bg-[#1f1f1f] border border-[#282828] text-xs flex items-center gap-1.5 hover:border-orange-500/50"
        >
          <RotateCcw className="h-3.5 w-3.5" /> Reset Defaults
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl bg-[#161616] border border-[#282828] p-5 space-y-4">
          <h2 className="text-sm font-semibold">Thresholds &amp; Schedule</h2>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <label className="space-y-1">
              <span className="text-[#b4b4bc]">Gate occupancy wait (seconds)</span>
              <input
                type="number"
                min={2}
                max={300}
                value={ruleConfig.gate_occupancy_s}
                onChange={(e) => setRuleConfig({ gate_occupancy_s: Number(e.target.value) })}
                className="w-full h-9 rounded-lg bg-[#121212] border border-[#282828] px-3 mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#b4b4bc]">Loitering wait (seconds)</span>
              <input
                type="number"
                min={5}
                max={1800}
                value={ruleConfig.loitering_s}
                onChange={(e) => setRuleConfig({ loitering_s: Number(e.target.value) })}
                className="w-full h-9 rounded-lg bg-[#121212] border border-[#282828] px-3 mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#b4b4bc]">Alert when crowd exceeds (people)</span>
              <input
                type="number"
                min={2}
                max={200}
                value={ruleConfig.crowd_threshold}
                onChange={(e) => setRuleConfig({ crowd_threshold: Number(e.target.value) })}
                className="w-full h-9 rounded-lg bg-[#121212] border border-[#282828] px-3 mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#b4b4bc]">Low battery alert (%)</span>
              <input
                type="number"
                min={5}
                max={50}
                value={ruleConfig.low_battery_pct}
                onChange={(e) => setRuleConfig({ low_battery_pct: Number(e.target.value) })}
                className="w-full h-9 rounded-lg bg-[#121212] border border-[#282828] px-3 mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#a1a1aa]">After-hours start (hr)</span>
              <input
                type="number"
                min={0}
                max={23}
                value={ruleConfig.after_hours_start_hour}
                onChange={(e) => setRuleConfig({ after_hours_start_hour: Number(e.target.value) })}
                className="w-full h-9 rounded-lg bg-[#121212] border border-[#282828] px-3 mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#a1a1aa]">After-hours end (hr)</span>
              <input
                type="number"
                min={0}
                max={23}
                value={ruleConfig.after_hours_end_hour}
                onChange={(e) => setRuleConfig({ after_hours_end_hour: Number(e.target.value) })}
                className="w-full h-9 rounded-lg bg-[#121212] border border-[#282828] px-3 mono"
              />
            </label>
          </div>
          <label className="block space-y-1 text-xs">
            <span className="text-[#a1a1aa]">Site IANA Timezone</span>
            <input
              type="text"
              value={ruleConfig.site_timezone}
              onChange={(e) => setRuleConfig({ site_timezone: e.target.value })}
              className="w-full h-9 rounded-lg bg-[#121212] border border-[#282828] px-3 mono"
            />
          </label>
        </div>

        <div className="rounded-xl bg-[#161616] border border-[#282828] p-5 space-y-3">
          <h2 className="text-sm font-semibold">Alert Rules</h2>
          <div className="space-y-2">
            {RULE_TOGGLES.map(({ key, label, hint }) => {
              const checked = Boolean(ruleConfig[key]);
              return (
                <label
                  key={key}
                  className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-[#121212] border border-[#282828] text-xs cursor-pointer"
                >
                  <div>
                    <div className="text-[#f5f5f4]">{label}</div>
                    {hint && <div className="text-[11px] text-[#b4b4bc]">{hint}</div>}
                  </div>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => setRuleConfig({ [key]: e.target.checked })}
                    className="accent-[#f05a1f] h-4 w-4 shrink-0"
                  />
                </label>
              );
            })}
          </div>
        </div>
      </div>

      {/* System Health & Zones */}
      <div className="rounded-xl bg-[#161616] border border-[#282828] p-5 space-y-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-[#10b981]" />
          <h2 className="text-sm font-semibold">System Health &amp; Provider Status</h2>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs mono">
          <div className="rounded-lg bg-[#121212] border border-[#282828] p-3">
            <div className="text-[#71717a] text-[10px]">DATABASE</div>
            <div className="text-emerald-300 mt-1">{health?.database ?? "checking…"}</div>
          </div>
          <div className="rounded-lg bg-[#121212] border border-[#282828] p-3">
            <div className="text-[#71717a] text-[10px]">AI PROVIDER (GEMINI)</div>
            <div className="text-amber-300 mt-1">{health?.ai_provider?.status ?? "checking…"}</div>
          </div>
          <div className="rounded-lg bg-[#121212] border border-[#282828] p-3">
            <div className="text-[#71717a] text-[10px]">CUSTOM ZONES</div>
            <div className="text-[#f5f5f4] mt-1">
              {customZones ? `${customZones.length} customized` : "Default (3 zones)"}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
