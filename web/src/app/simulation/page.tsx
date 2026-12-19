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
  const [label, setLabel] = useState("Alternate ruleset");
  const [cfg, setCfg] = useState<RuleConfig>({ ...DEFAULT_RULE_CONFIG });
  const [selectedCompareId, setSelectedCompareId] = useState<string | null>(null);

  const { data: runs = [] } = useQuery({
    queryKey: ["mission-runs", activeMissionId],
    queryFn: () => skyApi.listRuns(activeMissionId!),
    enabled: !!activeMissionId,
  });

  const { data: activeSnap } = useQuery({
    queryKey: ["snapshot", activeRunId],
    queryFn: () => skyApi.runSnapshot(activeRunId!),
    enabled: !!activeRunId,
  });
  const isFixedCam = activeSnap?.source_type === "prerecorded";

  const updateCfg = (patch: Partial<RuleConfig>) => {
    if (rerunMutation.isError) rerunMutation.reset();
    setCfg((prev) => ({ ...prev, ...patch }));
  };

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
      <div className="max-w-[1100px] mx-auto rounded-xl bg-[#161616] border border-dashed border-[#282828] p-12 text-center text-sm text-[#a1a1aa]">
        Launch a patrol from{" "}
        <Link href="/dashboard" className="text-[#f05a1f] hover:underline">
          Command Center
        </Link>{" "}
        first so you have recorded observations to re-analyze.
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-[1300px] mx-auto">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Simulation</h1>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Controls */}
        <div className="rounded-xl bg-[#161616] border border-[#282828] p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <FlaskConical className="h-4 w-4 text-[#f05a1f]" /> Test Different Alert Settings
          </div>
          <label className="block space-y-1 text-xs">
            <span className="text-[#b4b4bc]">Comparison name</span>
            <input
              type="text"
              value={label}
              onChange={(e) => {
                if (rerunMutation.isError) rerunMutation.reset();
                setLabel(e.target.value);
              }}
              className="w-full h-9 rounded-lg bg-[#121212] border border-[#282828] px-3"
            />
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            <label className="space-y-1">
              <span className="text-[#b4b4bc]">Alert if a person stays at gate (2–300 s)</span>
              <input
                type="number"
                min={2}
                max={300}
                value={cfg.gate_occupancy_s}
                onChange={(e) => updateCfg({ gate_occupancy_s: Number(e.target.value) })}
                className="w-full h-9 rounded-lg bg-[#121212] border border-[#282828] px-2.5 mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#b4b4bc]">Alert when more than N people (2–200)</span>
              <input
                type="number"
                min={2}
                max={200}
                value={cfg.crowd_threshold}
                onChange={(e) => updateCfg({ crowd_threshold: Number(e.target.value) })}
                className="w-full h-9 rounded-lg bg-[#121212] border border-[#282828] px-2.5 mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#b4b4bc]">
                Low battery alert (5–50%){isFixedCam ? " · patrol only" : ""}
              </span>
              <input
                type="number"
                min={5}
                max={50}
                disabled={isFixedCam}
                value={cfg.low_battery_pct}
                onChange={(e) => updateCfg({ low_battery_pct: Number(e.target.value) })}
                className="w-full h-9 rounded-lg bg-[#121212] border border-[#282828] px-2.5 mono disabled:opacity-45"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#b4b4bc]">Consecutive samples before alert (1–10)</span>
              <input
                type="number"
                min={1}
                max={10}
                value={cfg.persistence_frames}
                onChange={(e) => updateCfg({ persistence_frames: Number(e.target.value) })}
                className="w-full h-9 rounded-lg bg-[#121212] border border-[#282828] px-2.5 mono"
              />
            </label>
          </div>
          <label className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg bg-[#121212] border border-[#282828] text-xs cursor-pointer">
            <div>
              <div className="text-[#f5f5f4]">Group repeat detections into one incident</div>
              <div className="text-[11px] text-[#b4b4bc]">
                Prevents multiple alerts for the same ongoing activity. When off, activity-end records are omitted.
              </div>
            </div>
            <input
              type="checkbox"
              checked={cfg.deduplicate_episodes}
              onChange={(e) => updateCfg({ deduplicate_episodes: e.target.checked })}
              className="accent-[#f05a1f] h-4 w-4 shrink-0"
            />
          </label>
          <button
            type="button"
            disabled={rerunMutation.isPending}
            onClick={() => rerunMutation.mutate()}
            className="w-full h-10 rounded-lg bg-[#f05a1f] text-[#111111] text-xs font-semibold flex items-center justify-center gap-2 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {rerunMutation.isPending ? "Analyzing…" : "Compare New Settings"}
          </button>
          {rerunMutation.isError && (
            <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/35 rounded-md p-2.5">
              {rerunMutation.error.message}
            </div>
          )}
        </div>

        {/* Diff Panel */}
        <div className="lg:col-span-2 rounded-xl bg-[#161616] border border-[#282828] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Original vs. New Settings</h2>
            {runs.length > 1 && (
              <select
                aria-label="Select rerun to compare"
                value={compareTargetId ?? ""}
                onChange={(e) => setSelectedCompareId(e.target.value)}
                className="h-8 rounded-md bg-[#121212] border border-[#282828] px-2.5 text-xs"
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
            <div className="h-64 flex items-center justify-center text-xs text-[#a1a1aa] border border-dashed border-[#282828] rounded-lg px-6 text-center">
              Click <strong className="mx-1 text-[#f5f5f4]">Compare New Settings</strong> to test alternate alert settings against the original recording without changing it.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-3 gap-3 text-xs mono">
                <div className="rounded-lg bg-[#121212] border border-[#282828] p-3">
                  <div className="text-[#b4b4bc] text-[11px]">ORIGINAL</div>
                  <div className="text-xl font-semibold mt-1">{diff.run_a.incident_count}</div>
                  <div className="text-[#b4b4bc] text-[11px]">
                    {diff.run_a.incident_count > 0 ? `avg score ${diff.run_a.avg_risk_score}` : "avg score N/A (no alerts)"}
                  </div>
                </div>
                <div className="rounded-lg bg-[#121212] border border-[#282828] p-3">
                  <div className="text-[#b4b4bc] text-[11px]">NEW SETTINGS</div>
                  <div className="text-xl font-semibold mt-1 text-[#f05a1f]">{diff.run_b.incident_count}</div>
                  <div className="text-[#b4b4bc] text-[11px]">
                    {diff.run_b.incident_count > 0 ? `avg score ${diff.run_b.avg_risk_score}` : "avg score N/A (no alerts)"}
                  </div>
                </div>
                <div className="rounded-lg bg-[#121212] border border-[#282828] p-3">
                  <div className="text-[#b4b4bc] text-[11px]">CHANGE</div>
                  <div className="text-xl font-semibold mt-1 text-emerald-300">
                    {diff.delta.incident_count > 0 ? `+${diff.delta.incident_count}` : diff.delta.incident_count}
                  </div>
                  <div className="text-[#b4b4bc] text-[11px]">
                    {diff.run_a.incident_count > 0 && diff.run_b.incident_count > 0
                      ? `avg Δ ${diff.delta.avg_risk_score}`
                      : "avg Δ N/A"}
                  </div>
                </div>
              </div>

              {chartData.length <= 1 ? (
                <div className="rounded-lg bg-[#121212] border border-[#282828] px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-2">
                  <span className="capitalize text-[#f5f5f4]">
                    {chartData[0]?.rule ?? "No alert categories triggered"}
                  </span>
                  <span className="mono text-[#b4b4bc]">
                    Original: {chartData[0]?.baseline ?? 0} · New: <strong className="text-[#f05a1f]">{chartData[0]?.rerun ?? 0}</strong>
                  </span>
                </div>
              ) : (
                <div className="h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={chartData}>
                      <XAxis dataKey="rule" stroke="#71717a" fontSize={10} />
                      <YAxis stroke="#71717a" fontSize={11} allowDecimals={false} />
                      <Tooltip
                        contentStyle={{
                          background: "#121212",
                          border: "1px solid #282828",
                          borderRadius: "8px",
                          fontSize: "12px",
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: "11px" }} />
                      <Bar dataKey="baseline" name={diff.label_a} fill="#e5e5e5" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="rerun" name={diff.label_b} fill="#f05a1f" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Saved Analyses */}
      <div className="rounded-xl bg-[#161616] border border-[#282828] p-5 space-y-3">
        <div>
          <h2 className="text-sm font-semibold">Saved Analyses</h2>
          <p className="text-xs text-[#b4b4bc] mt-0.5">Saved results cannot be changed.</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-[11px] mono uppercase text-[#b4b4bc] border-b border-[#282828]">
                <th className="py-2 pr-3">Name</th>
                <th className="py-2 pr-3">Incidents</th>
                <th className="py-2 pr-3">Event records</th>
                <th className="py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#282828]">
              {runs.map((r) => (
                <tr key={r.id}>
                  <td className="py-2 pr-3 text-[#f5f5f4]">
                    <div>{r.label}</div>
                    <details className="text-[11px] text-[#8e8e98]">
                      <summary className="cursor-pointer hover:text-[#f5f5f4] select-none">Details</summary>
                      <span className="mono">ID: {r.id} · Config: {r.config_hash}</span>
                    </details>
                  </td>
                  <td className="py-2 pr-3 mono">{r.incident_count}</td>
                  <td className="py-2 pr-3 mono">{r.event_count}</td>
                  <td className="py-2 uppercase text-[#b4b4bc]">{r.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
