"use client";

import { useQuery } from "@tanstack/react-query";
import { Printer, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { severityClass, skyApi, statusClass } from "@/lib/api";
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
          <h1 className="text-2xl font-semibold tracking-tight">Mission Report</h1>
          <p className="text-sm text-[#a1a1aa] mt-1">
            Structured SQL-backed summary with verified frame citations, telemetry health, and uncertainty disclosure.
          </p>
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
                  SkySentinel AI · Security Operations Report
                </div>
                <h2 className="text-xl font-semibold mt-1">{report.mission_title}</h2>
                <div className="mono text-xs text-[#a1a1aa] mt-1">
                  Run {report.run_id} · Scenario {report.scenario ?? "manual"} · Source: {report.source_type} · Config {report.config_hash}
                </div>
              </div>
              <span className={`mono text-[10px] uppercase px-2.5 py-1 rounded border ${statusClass(report.status)}`}>
                {report.status}
              </span>
            </div>

            <div className="rounded-lg bg-[#121212] border border-orange-500/30 px-4 py-3">
              <div className="mono text-[10px] uppercase text-[#f05a1f] mb-1">
                One-Sentence Summary
              </div>
              <p className="text-sm text-[#f5f5f4]">{report.one_sentence_summary}</p>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="rounded-lg bg-[#121212] border border-[#282828] p-3">
                <div className="text-[#71717a] mono text-[10px]">COVERAGE</div>
                <div className="text-lg font-semibold mono mt-1">{report.coverage_pct}%</div>
                <div className="text-[11px] text-[#a1a1aa]">
                  {report.unknown_frames} unknown / {report.total_frames} total
                </div>
              </div>
              <div className="rounded-lg bg-[#121212] border border-[#282828] p-3">
                <div className="text-[#71717a] mono text-[10px]">INCIDENTS</div>
                <div className="text-lg font-semibold mono mt-1">{report.incident_count}</div>
                <div className="text-[11px] text-[#a1a1aa]">
                  {Object.keys(report.incidents_by_rule).length} rule types
                </div>
              </div>
              <div className="rounded-lg bg-[#121212] border border-[#282828] p-3">
                <div className="text-[#71717a] mono text-[10px]">BATTERY RANGE</div>
                <div className="text-lg font-semibold mono mt-1">
                  {report.telemetry.min_battery_pct != null
                    ? `${report.telemetry.min_battery_pct}–${report.telemetry.max_battery_pct}%`
                    : "—"}
                </div>
                <div className="text-[11px] text-[#a1a1aa]">{report.telemetry.samples} samples</div>
              </div>
              <div className="rounded-lg bg-[#121212] border border-[#282828] p-3">
                <div className="text-[#71717a] mono text-[10px]">SIGNAL LOSS</div>
                <div className="text-lg font-semibold mono mt-1">{report.telemetry.signal_lost_samples}</div>
                <div className="text-[11px] text-[#a1a1aa]">
                  {report.telemetry.signal_lost_samples === 1 ? "dropped sample" : "dropped samples"}
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-xl bg-[#161616] border border-[#282828] p-5 space-y-3">
            <h3 className="text-sm font-semibold">Key Incidents &amp; Citations</h3>
            {report.top_incidents.length === 0 ? (
              <div className="text-xs text-[#a1a1aa]">No incidents triggered in this run.</div>
            ) : (
              <div className="divide-y divide-[#282828]">
                {report.top_incidents.map((inc) => (
                  <div key={inc.id} className="py-3 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-medium">{inc.title}</span>
                      <span className={`mono text-[10px] px-2 py-0.5 rounded border ${severityClass(inc.severity)}`}>
                        {inc.severity} · {inc.risk_score}/100
                      </span>
                    </div>
                    <div className="mono text-[11px] text-[#f05a1f]">{inc.citation}</div>
                    {inc.recommendation && (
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
            )}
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
