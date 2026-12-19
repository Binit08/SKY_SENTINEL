"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Play } from "lucide-react";
import { Bar, BarChart, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { skyApi } from "@/lib/api";

export default function AnalyticsPage() {
  const qc = useQueryClient();

  const { data: report, isLoading, isError, error } = useQuery({
    queryKey: ["benchmarks-latest"],
    queryFn: skyApi.latestBenchmarks,
    retry: false,
  });

  const runMutation = useMutation({
    mutationFn: skyApi.runBenchmarks,
    onSuccess: (fresh) => {
      qc.setQueryData(["benchmarks-latest"], fresh);
    },
  });

  const dedupExp = report?.experiments.find((e) => e.id === "per_frame_vs_episode_dedup");
  const fpsExp = report?.experiments.find((e) => e.id === "sampling_rates");
  const geminiExp = report?.experiments.find((e) => e.id === "frequent_vs_event_triggered_gemini");

  return (
    <div className="space-y-5 max-w-[1300px] mx-auto">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Analytics</h1>
        </div>
        <button
          type="button"
          disabled={runMutation.isPending}
          onClick={() => runMutation.mutate()}
          className="h-9 px-4 rounded-lg bg-[#f05a1f] text-[#111111] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
        >
          <Play className="h-3.5 w-3.5" />
          {runMutation.isPending ? "Running Benchmarks…" : "Re-run Benchmarks"}
        </button>
      </div>

      {isLoading ? (
        <div className="p-8 text-sm text-[#a1a1aa]">Loading benchmark artifacts…</div>
      ) : isError || !report ? (
        <div className="rounded-xl bg-[#161616] border border-dashed border-[#282828] p-10 text-center space-y-3">
          <div className="text-sm text-[#d4d4d8]">
            {error?.message ?? "No benchmark artifact found yet."}
          </div>
          <button
            type="button"
            onClick={() => runMutation.mutate()}
            className="h-9 px-4 rounded-lg bg-[#f05a1f] text-[#111111] text-xs font-semibold"
          >
            Generate Benchmarks Now
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-xl bg-[#161616] border border-[#282828] p-4 space-y-1.5 text-xs">
            <h2 className="text-sm font-semibold text-[#f5f5f4]">Test Results Summary</h2>
            <p className="leading-relaxed text-[#b4b4bc]">
              Measured on the built-in test recordings (2 simulated patrols and 1 labeled test sequence — not general field accuracy).
              Grouping repeated detections into one incident reduced alert counts, requiring consecutive samples reduced single-frame false alarms in the tested cases,
              and triggering AI analysis only on meaningful events lowered AI usage.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {dedupExp && (
              <div className="rounded-xl bg-[#161616] border border-[#282828] p-4 space-y-3">
                <h2 className="text-sm font-semibold">Alerts Without vs. With Grouping</h2>
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={dedupExp.rows}>
                      <XAxis dataKey="scenario" stroke="#71717a" fontSize={11} />
                      <YAxis stroke="#71717a" fontSize={11} />
                      <Tooltip contentStyle={{ background: "#121212", border: "1px solid #282828", borderRadius: "8px", fontSize: "12px" }} />
                      <Legend wrapperStyle={{ fontSize: "11px" }} />
                      <Bar dataKey="per_frame_alerts" name="Per-frame" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="episode_alerts" name="Episode dedup" fill="#f05a1f" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}

            {fpsExp && (
              <div className="rounded-xl bg-[#161616] border border-[#282828] p-4 space-y-3">
                <h2 className="text-sm font-semibold">Processing Time by Sampling Rate</h2>
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={fpsExp.rows}>
                      <XAxis dataKey="fps" stroke="#71717a" fontSize={11} tickFormatter={(v) => `${v} FPS`} />
                      <YAxis stroke="#71717a" fontSize={11} />
                      <Tooltip contentStyle={{ background: "#121212", border: "1px solid #282828", borderRadius: "8px", fontSize: "12px" }} />
                      <Legend wrapperStyle={{ fontSize: "11px" }} />
                      <Bar dataKey="latency_ms" name="Latency (ms)" fill="#e5e5e5" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}
          </div>

          {geminiExp && (
            <div className="rounded-xl bg-[#161616] border border-[#282828] p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">AI Usage: Every Second vs. Key Events Only</h2>
                <span className="mono text-[10px] text-[#a1a1aa]">{geminiExp.pricing_note}</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs mono">
                {geminiExp.rows.map((r, i) => {
                  const strat = String(r.strategy).replace(/\s*\(\d+\s*calls?\)/i, "");
                  const savings = Number(r.savings_pct ?? 0);
                  return (
                    <div key={i} className="rounded-lg bg-[#121212] border border-[#282828] p-3">
                      <div className="text-[#b4b4bc]">{strat}</div>
                      <div className="text-lg font-semibold text-[#f5f5f4] mt-1">
                        {String(r.llm_calls)} calls · ${String(r.estimated_cost_usd)}
                      </div>
                      {savings > 0 && (
                        <div className="text-emerald-300 text-[11px]">
                          Savings: {savings}%
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Expandable Technical Details */}
          <details className="rounded-xl bg-[#161616] border border-[#282828] p-4 group">
            <summary className="cursor-pointer text-xs font-semibold text-[#f05a1f] select-none list-none flex items-center justify-between">
              <span>Technical Details ({report.experiments.length} experiments · engine &amp; raw results)</span>
              <span className="mono text-[11px] text-[#b4b4bc] group-open:hidden">Expand</span>
              <span className="mono text-[11px] text-[#b4b4bc] hidden group-open:inline">Hide</span>
            </summary>
            <div className="mono text-[11px] text-[#b4b4bc] pt-3 flex flex-wrap gap-3">
              <span>Generated: {report.generated_at_utc}</span>
              <span>·</span>
              <span>Engine: {report.engine_version}</span>
              <span>·</span>
              <span>Source: {report.source}</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3">
              {report.experiments.map((exp) => (
                <div key={exp.id} className="rounded-lg bg-[#121212] border border-[#282828] p-3 space-y-2">
                  <h3 className="text-xs font-semibold text-[#f5f5f4]">{exp.title}</h3>
                  <div className="overflow-x-auto">
                    <pre className="mono text-[11px] text-[#d4d4d8] bg-[#0c0c0c] border border-[#282828] rounded-md p-2.5 overflow-x-auto">
                      {JSON.stringify(exp.rows, null, 2)}
                    </pre>
                  </div>
                </div>
              ))}
            </div>
          </details>
        </div>
      )}
    </div>
  );
}
