"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FlaskConical, Play } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Bar, BarChart, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { skyApi } from "@/lib/api";
import { useOpsStore } from "@/lib/store";
import { DEFAULT_RULE_CONFIG, type RuleConfig } from "@/lib/types";

export default function SimulationPage() {
  const qc = useQueryClient();
  const { activeMissionId, activeRunId, customZones } = useOpsStore();
  const [label, setLabel] = useState("What-if rerun");
  const [cfg, setCfg] = useState<RuleConfig>({ ...DEFAULT_RULE_CONFIG, deduplicate_episodes: false });
  const [selectedCompareId, setSelectedCompareId] = useState<string | null>(null);

  const { data: runs = [] } = useQuery({
    queryKey: ["mission-runs", activeMissionId],
    queryFn: () => skyApi.listRuns(activeMissionId!),
    enabled: !!activeMissionId,
  });

  const rerunMutation = useMutation({
    mutationFn: () => skyApi.rerun(activeRunId!, label.trim() || "What-if rerun", cfg, customZones ?? undefined),
    onSuccess: (newSnap) => {
      setSelectedCompareId(newSnap.run_id);
      qc.invalidateQueries({ queryKey: ["mission-runs", activeMissionId] });
    },
  });

  const compareTargetId = selectedCompareId ?? runs.find((r) => r.id !== activeRunId)?.id ?? null;

  const { data: diff } = useQuery({
    queryKey: ["compare", activeRunId, compareTargetId],
    queryFn: () => skyApi.compareRuns(activeRunId!, compareTargetId!),
    enabled: !!activeRunId && !!compareTargetId && activeRunId !== compareTargetId,
  });

  const allRules = diff
    ? Array.from(new Set([...Object.keys(diff.run_a.by_rule), ...Object.keys(diff.run_b.by_rule)]))
    : [];
  const chartData = allRules.map((rule) => ({
    rule: rule.replace("_", " "),
    baseline: diff?.run_a.by_rule[rule] ?? 0,
    rerun: diff?.run_b.by_rule[rule] ?? 0,
  }));

  if (!activeRunId) {
    return (
      <div className="max-w-[1100px] mx-auto rounded-xl bg-[#101923] border border-dashed border-[#223042] p-12 text-center text-sm text-[#94a3b8]">
        Launch a patrol from{" "}
        <Link href="/dashboard" className="text-[#22d3ee] hover:underline">
          Command Center
        </Link>{" "}
        first so you have recorded observations to re-analyze.
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-[1300px] mx-auto">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Simulation Lab</h1>
        <p className="text-sm text-[#94a3b8] mt-1">
          Clone recorded mission observations under alternate rule thresholds or deduplication policies without mutating the original run.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Controls */}
        <div className="rounded-xl bg-[#101923] border border-[#223042] p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <FlaskConical className="h-4 w-4 text-[#22d3ee]" /> Rerun Parameters
          </div>
          <label className="block space-y-1 text-xs">
            <span className="text-[#94a3b8]">Run Label</span>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="w-full h-9 rounded-lg bg-[#0b121b] border border-[#223042] px-3"
            />
          </label>
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <label className="space-y-1">
              <span className="text-[#94a3b8]">Gate (s)</span>
              <input
                type="number"
                min={2}
                max={300}
                value={cfg.gate_occupancy_s}
                onChange={(e) => setCfg({ ...cfg, gate_occupancy_s: Number(e.target.value) })}
                className="w-full h-9 rounded-lg bg-[#0b121b] border border-[#223042] px-2.5 mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94a3b8]">Crowd &gt;N</span>
              <input
                type="number"
                min={2}
                max={200}
                value={cfg.crowd_threshold}
                onChange={(e) => setCfg({ ...cfg, crowd_threshold: Number(e.target.value) })}
                className="w-full h-9 rounded-lg bg-[#0b121b] border border-[#223042] px-2.5 mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94a3b8]">Low Batt %</span>
              <input
                type="number"
                min={5}
                max={50}
                value={cfg.low_battery_pct}
                onChange={(e) => setCfg({ ...cfg, low_battery_pct: Number(e.target.value) })}
                className="w-full h-9 rounded-lg bg-[#0b121b] border border-[#223042] px-2.5 mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94a3b8]">Persistence</span>
              <input
                type="number"
                min={1}
                max={10}
                value={cfg.persistence_frames}
                onChange={(e) => setCfg({ ...cfg, persistence_frames: Number(e.target.value) })}
                className="w-full h-9 rounded-lg bg-[#0b121b] border border-[#223042] px-2.5 mono"
              />
            </label>
          </div>
          <label className="flex items-center justify-between px-3 py-2 rounded-lg bg-[#0b121b] border border-[#223042] text-xs cursor-pointer">
            <span>Episode Deduplication</span>
            <input
              type="checkbox"
              checked={cfg.deduplicate_episodes}
              onChange={(e) => setCfg({ ...cfg, deduplicate_episodes: e.target.checked })}
              className="accent-[#22d3ee] h-4 w-4"
            />
          </label>
          <button
            type="button"
            disabled={rerunMutation.isPending}
            onClick={() => rerunMutation.mutate()}
            className="w-full h-10 rounded-lg bg-[#22d3ee] text-[#06131a] text-xs font-semibold flex items-center justify-center gap-2 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {rerunMutation.isPending ? "Re-analyzing…" : "Run Alternate Analysis"}
          </button>
          {rerunMutation.isError && (
            <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/35 rounded-md p-2.5">
              {rerunMutation.error.message}
            </div>
          )}
        </div>

        {/* Diff Panel */}
        <div className="lg:col-span-2 rounded-xl bg-[#101923] border border-[#223042] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Baseline vs. Rerun Comparison</h2>
            {runs.length > 1 && (
              <select
                aria-label="Select rerun to compare"
                value={compareTargetId ?? ""}
                onChange={(e) => setSelectedCompareId(e.target.value)}
                className="h-8 rounded-md bg-[#0b121b] border border-[#223042] px-2.5 text-xs"
              >
                {runs
                  .filter((r) => r.id !== activeRunId)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label} ({r.incident_count} alerts)
                    </option>
                  ))}
              </select>
            )}
          </div>

          {!diff ? (
            <div className="h-64 flex items-center justify-center text-xs text-[#94a3b8] border border-dashed border-[#223042] rounded-lg px-6 text-center">
              Click <strong className="mx-1 text-[#f1f5f9]">Run Alternate Analysis</strong> to compare a new ruleset against baseline run{" "}
              <span className="mono mx-1 text-[#22d3ee]">{activeRunId}</span>.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-3 gap-3 text-xs mono">
                <div className="rounded-lg bg-[#0b121b] border border-[#223042] p-3">
                  <div className="text-[#64748b] text-[10px]">BASELINE</div>
                  <div className="text-xl font-semibold mt-1">{diff.run_a.incident_count}</div>
                  <div className="text-[#94a3b8] text-[10px]">avg risk {diff.run_a.avg_risk_score}</div>
                </div>
                <div className="rounded-lg bg-[#0b121b] border border-[#223042] p-3">
                  <div className="text-[#64748b] text-[10px]">RERUN</div>
                  <div className="text-xl font-semibold mt-1 text-[#22d3ee]">{diff.run_b.incident_count}</div>
                  <div className="text-[#94a3b8] text-[10px]">avg risk {diff.run_b.avg_risk_score}</div>
                </div>
                <div className="rounded-lg bg-[#0b121b] border border-[#223042] p-3">
                  <div className="text-[#64748b] text-[10px]">ALERT DELTA</div>
                  <div className="text-xl font-semibold mt-1 text-emerald-300">
                    {diff.delta.incident_count > 0 ? `+${diff.delta.incident_count}` : diff.delta.incident_count}
                  </div>
                  <div className="text-[#94a3b8] text-[10px]">avg Δ {diff.delta.avg_risk_score}</div>
                </div>
              </div>

              <div className="h-60">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData}>
                    <XAxis dataKey="rule" stroke="#64748b" fontSize={10} />
                    <YAxis stroke="#64748b" fontSize={11} allowDecimals={false} />
                    <Tooltip
                      contentStyle={{
                        background: "#0b121b",
                        border: "1px solid #223042",
                        borderRadius: "8px",
                        fontSize: "12px",
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: "11px" }} />
                    <Bar dataKey="baseline" name={diff.label_a} fill="#2dd4bf" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="rerun" name={diff.label_b} fill="#22d3ee" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Run History Table */}
      <div className="rounded-xl bg-[#101923] border border-[#223042] p-5">
        <h2 className="text-sm font-semibold mb-3">Mission Run Versions (Immutable)</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-[10px] mono uppercase text-[#64748b] border-b border-[#223042]">
                <th className="py-2 pr-3">Run ID</th>
                <th className="py-2 pr-3">Label</th>
                <th className="py-2 pr-3">Config Hash</th>
                <th className="py-2 pr-3">Incidents</th>
                <th className="py-2 pr-3">Events</th>
                <th className="py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#223042] mono">
              {runs.map((r) => (
                <tr key={r.id}>
                  <td className="py-2 pr-3 text-[#22d3ee]">{r.id}</td>
                  <td className="py-2 pr-3 font-sans text-[#f1f5f9]">{r.label}</td>
                  <td className="py-2 pr-3 text-[#94a3b8]">{r.config_hash}</td>
                  <td className="py-2 pr-3">{r.incident_count}</td>
                  <td className="py-2 pr-3">{r.event_count}</td>
                  <td className="py-2 uppercase text-[#94a3b8]">{r.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
