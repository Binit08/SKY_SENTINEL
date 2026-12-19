"use client";

import { useQuery } from "@tanstack/react-query";
import { Printer, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { extractCitationSeq, formatCitationLink, scenarioDisplayName, severityClass, skyApi, statusClass } from "@/lib/api";
import { useOpsStore } from "@/lib/store";

export default function ReportsPage() {
  const { activeRunId } = useOpsStore();

  const { data: report, isLoading, isError, error } = useQuery({
    queryKey: ["report-summary", activeRunId],
    queryFn: () => skyApi.runSummary(activeRunId!),
    enabled: !!activeRunId,
  });

  if (!activeRunId) {
    return (
      <div className="max-w-[1100px] mx-auto rounded-xl bg-[#161616] border border-dashed border-[#282828] p-12 text-center text-sm text-[#a1a1aa]">
        No run selected. Launch a patrol from{" "}
        <Link href="/dashboard" className="text-[#f05a1f] hover:underline">
          Command Center
        </Link>{" "}
        to generate an evidence-backed report.
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-[1100px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Reports</h1>
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          className="h-9 px-4 rounded-lg bg-[#f05a1f] text-[#111111] text-xs font-semibold flex items-center gap-1.5"
        >
          <Printer className="h-3.5 w-3.5" /> Print / Export PDF
        </button>
      </div>

      {isLoading ? (
        <div className="p-8 text-sm text-[#a1a1aa]">Generating mission report…</div>
      ) : isError || !report ? (
        <div className="rounded-xl bg-red-500/10 border border-red-500/40 p-4 text-sm text-red-300">
          {error?.message ?? "Report unavailable."}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-xl bg-[#161616] border border-[#282828] p-6 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#282828] pb-4">
              <div>
                <div className="mono text-[10px] uppercase tracking-wider text-[#f05a1f]">
                  SkySentinel · Security Operations Report
                </div>
                <h2 className="text-xl font-semibold mt-1">
                  {scenarioDisplayName(report.scenario ?? "", report.mission_title)}
                </h2>
                <div className="text-xs text-[#b4b4bc] mt-1">
                  {report.source_type === "prerecorded"
                    ? "Recorded footage"
                    : report.source_type === "runtime"
                    ? "Uploaded video"
                    : "Simulated patrol"}{" "}
                  · {report.total_frames} one-second samples
                </div>
                <details className="text-[11px] text-[#8e8e98] mt-1.5 print:text-[#333333]">
                  <summary className="cursor-pointer hover:text-[#f5f5f4] select-none">
                    Technical details
                  </summary>
                  <div className="mono mt-1">
                    Run {report.run_id} · Scenario {report.scenario ?? "manual"} · Source {report.source_type} · Config {report.config_hash}
                  </div>
                </details>
              </div>
              <span className={`mono text-[10px] uppercase px-2.5 py-1 rounded border ${statusClass(report.status)}`}>
                {report.status}
              </span>
            </div>

            <div className="rounded-lg bg-[#121212] border border-orange-500/30 px-4 py-3">
              <div className="mono text-[11px] uppercase text-[#f05a1f] mb-1">
                Summary
              </div>
              <p className="text-sm text-[#f5f5f4]">{report.one_sentence_summary}</p>
            </div>

            <div className={`grid gap-3 text-xs ${report.source_type === "prerecorded" ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-4"}`}>
              <div className="rounded-lg bg-[#121212] border border-[#282828] p-3">
                <div className="text-[#b4b4bc] mono text-[11px]">SAMPLED SECONDS AVAILABLE</div>
                <div className="text-lg font-semibold mono mt-1">
                  {report.total_frames - report.unknown_frames} / {report.total_frames}
                </div>
                <div className="text-[11px] text-[#b4b4bc]">
                  {report.unknown_frames === 0 ? "All one-second samples present" : `${report.unknown_frames} unavailable`}
                </div>
              </div>
              <div className="rounded-lg bg-[#121212] border border-[#282828] p-3">
                <div className="text-[#b4b4bc] mono text-[11px]">INCIDENTS</div>
                <div className="text-lg font-semibold mono mt-1">{report.incident_count}</div>
                <div className="text-[11px] text-[#b4b4bc]">
                  {Object.keys(report.incidents_by_rule).length}{" "}
                  {Object.keys(report.incidents_by_rule).length === 1 ? "alert category" : "alert categories"}
                </div>
              </div>
              {report.source_type !== "prerecorded" && (
                <>
                  <div className="rounded-lg bg-[#121212] border border-[#282828] p-3">
                    <div className="text-[#b4b4bc] mono text-[11px]">BATTERY RANGE</div>
                    <div className="text-lg font-semibold mono mt-1">
                      {report.telemetry.min_battery_pct != null
                        ? `${report.telemetry.min_battery_pct}–${report.telemetry.max_battery_pct}%`
                        : "Not applicable"}
                    </div>
                    <div className="text-[11px] text-[#b4b4bc]">
                      {report.telemetry.min_battery_pct != null
                        ? `${report.telemetry.samples} samples`
                        : "No battery data"}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#121212] border border-[#282828] p-3">
                    <div className="text-[#b4b4bc] mono text-[11px]">SIGNAL LOSS</div>
                    <div className="text-lg font-semibold mono mt-1">{report.telemetry.signal_lost_samples}</div>
                    <div className="text-[11px] text-[#b4b4bc]">
                      {report.telemetry.signal_lost_samples === 1
                        ? "sample unavailable due to signal loss"
                        : "samples unavailable due to signal loss"}
                    </div>
                  </div>
                </>
              )}
            </div>
            {report.source_type === "prerecorded" && (
              <div className="text-xs text-[#b4b4bc]">
                Fixed-camera recording — drone battery and signal telemetry do not apply.
              </div>
            )}
          </div>

          <div className="rounded-xl bg-[#161616] border border-[#282828] p-5 space-y-3">
            <h3 className="text-sm font-semibold">Key Incidents &amp; Citations</h3>
            {report.top_incidents.length === 0 ? (
              <div className="text-xs text-[#a1a1aa]">No incidents triggered in this run.</div>
            ) : (() => {
              const uniqueRecs = Array.from(
                new Set(report.top_incidents.map((i) => i.recommendation).filter(Boolean))
              );
              const sharedRec = uniqueRecs.length === 1 && report.top_incidents.length > 1 ? uniqueRecs[0] : null;
              return (
                <div className="space-y-3">
                  {sharedRec && (
                    <div className="rounded-lg bg-[#121212] border border-orange-500/30 px-3 py-2 text-xs text-[#ffd4c2]">
                      <span className="font-medium text-[#f05a1f] mr-1.5">Shared recommendation:</span>
                      {sharedRec}
                    </div>
                  )}
                  <div className="divide-y divide-[#282828]">
                    {report.top_incidents.map((inc) => (
                      <div key={inc.id} className="py-3 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-medium">{inc.title}</span>
                          <span className={`mono text-[10px] px-2 py-0.5 rounded border ${severityClass(inc.severity)}`}>
                            {inc.severity} · {inc.risk_score}/100
                          </span>
                        </div>
                        <div className="text-xs flex flex-wrap items-center gap-3">
                          <Link
                            href={`/replay?run=${encodeURIComponent(report.run_id)}&seq=${extractCitationSeq(inc.citation) ?? 0}`}
                            title={inc.citation}
                            className="text-[#f05a1f] hover:underline"
                          >
                            {formatCitationLink(inc.citation)} →
                          </Link>
                          <span className="hidden print:inline mono text-[10px] text-[#444444]">
                            {inc.citation}
                          </span>
                        </div>
                        {!sharedRec && inc.recommendation && (
                          <div className="text-xs text-[#d4d4d8]">
                            <span className="text-[#e5e5e5] font-medium">Recommendation:</span> {inc.recommendation}
                          </div>
                        )}
                        {inc.uncertainty_notes && (
                          <div className="text-xs text-amber-300/90">{inc.uncertainty_notes}</div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}
          </div>

          {report.uncertainty_flags.length > 0 && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-200 uppercase">
                <ShieldAlert className="h-4 w-4" /> Disclosed Uncertainty &amp; Limits
              </div>
              <ul className="list-disc list-inside text-xs text-amber-100/90 space-y-1">
                {report.uncertainty_flags.map((u) => (
                  <li key={u}>{u}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
