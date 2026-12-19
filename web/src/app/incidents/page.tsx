"use client";

import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { fmtSeq, severityClass, skyApi, statusClass } from "@/lib/api";
import { useOpsStore } from "@/lib/store";

export default function IncidentsPage() {
  const { activeRunId } = useOpsStore();
  const [status, setStatus] = useState("");
  const [severity, setSeverity] = useState("");
  const [zone, setZone] = useState("");

  const { data: incidents = [], isLoading, isError, error } = useQuery({
    queryKey: ["incidents", activeRunId, status, severity, zone],
    queryFn: () =>
      skyApi.runIncidents(activeRunId!, {
        status: status || undefined,
        severity: severity || undefined,
        zone: zone || undefined,
      }),
    enabled: !!activeRunId,
    refetchInterval: 3000,
  });

  return (
    <div className="space-y-5 max-w-[1300px] mx-auto">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Incident Center</h1>
          <p className="text-sm text-[#94a3b8] mt-1">
            Evidence-backed security episodes with explainable risk scoring and optimistic-concurrency lifecycle controls.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter by status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="h-9 rounded-lg bg-[#101923] border border-[#223042] px-3 text-xs"
          >
            <option value="">All statuses</option>
            <option value="open">Open</option>
            <option value="acknowledged">Acknowledged</option>
            <option value="escalated">Escalated</option>
            <option value="closed">Closed</option>
          </select>
          <select
            aria-label="Filter by severity"
            value={severity}
            onChange={(e) => setSeverity(e.target.value)}
            className="h-9 rounded-lg bg-[#101923] border border-[#223042] px-3 text-xs"
          >
            <option value="">All severities</option>
            <option value="critical">Critical</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </select>
          <select
            aria-label="Filter by zone"
            value={zone}
            onChange={(e) => setZone(e.target.value)}
            className="h-9 rounded-lg bg-[#101923] border border-[#223042] px-3 text-xs"
          >
            <option value="">All zones</option>
            <option value="gate">North Gate</option>
            <option value="yard">Restricted Yard</option>
          </select>
        </div>
      </div>

      {!activeRunId ? (
        <div className="rounded-xl bg-[#101923] border border-dashed border-[#223042] p-12 text-center text-sm text-[#94a3b8]">
          No active run selected. Launch a patrol from{" "}
          <Link href="/dashboard" className="text-[#22d3ee] hover:underline">
            Command Center
          </Link>{" "}
          to generate incidents.
        </div>
      ) : isLoading ? (
        <div className="rounded-xl bg-[#101923] border border-[#223042] p-12 text-center text-sm text-[#94a3b8]">
          Loading incidents…
        </div>
      ) : isError ? (
        <div className="rounded-xl bg-red-500/10 border border-red-500/40 p-4 text-sm text-red-300">
          {error.message}
        </div>
      ) : incidents.length === 0 ? (
        <div className="rounded-xl bg-[#101923] border border-dashed border-[#223042] p-12 text-center text-sm text-[#94a3b8]">
          <AlertTriangle className="h-6 w-6 mx-auto mb-2 text-[#64748b]" />
          No incidents match the current filters.
        </div>
      ) : (
        <div className="space-y-2.5">
          {incidents.map((inc) => (
            <Link
              key={inc.id}
              href={`/incidents/${inc.id}?run=${encodeURIComponent(inc.run_id)}`}
              className="group block rounded-xl bg-[#101923] border border-[#223042] hover:border-cyan-500/45 p-4 transition-colors"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1.5 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold">{inc.title}</span>
                    <span className={`mono text-[10px] uppercase px-2 py-0.5 rounded border ${severityClass(inc.severity)}`}>
                      {inc.severity} · {inc.risk_score}/100
                    </span>
                    <span className={`mono text-[10px] uppercase px-2 py-0.5 rounded border ${statusClass(inc.status)}`}>
                      {inc.status} · v{inc.version}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-[#94a3b8]">
                    <span className="mono text-[#22d3ee]">{inc.citation}</span>
                    <span>Rule: {inc.rule_id}</span>
                    <span>Zone: {inc.zone}</span>
                    <span>
                      Window: {fmtSeq(inc.start_seq)} → {inc.end_seq !== null ? fmtSeq(inc.end_seq) : "active"}
                    </span>
                  </div>
                  {inc.uncertainty_notes && (
                    <div className="text-xs text-amber-300/90">
                      Uncertainty: {inc.uncertainty_notes}
                    </div>
                  )}
                </div>
                <ChevronRight className="h-5 w-5 text-[#64748b] group-hover:text-[#22d3ee] transition-colors shrink-0" />
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
