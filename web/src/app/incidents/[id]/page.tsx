"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CheckCircle2, History, ShieldAlert, Sparkles } from "lucide-react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { fmtSeq, severityClass, skyApi, statusClass } from "@/lib/api";
import { useOpsStore } from "@/lib/store";

function IncidentDetailInner() {
  const params = useParams<{ id: string }>();
  const search = useSearchParams();
  const qc = useQueryClient();
  const { activeRunId } = useOpsStore();
  const runId = search.get("run") || activeRunId || "";
  const incId = params.id;
  const [reason, setReason] = useState("");
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);

  const { data: inc, isLoading, isError, error } = useQuery({
    queryKey: ["incident", runId, incId],
    queryFn: () => skyApi.incidentDetail(runId, incId),
    enabled: !!runId && !!incId,
  });

  const activeEvId = selectedEventId ?? inc?.evidence?.[0]?.id ?? null;

  const { data: bundle } = useQuery({
    queryKey: ["evidence", runId, activeEvId],
    queryFn: () => skyApi.evidenceBundle(runId, activeEvId!, 2),
    enabled: !!runId && !!activeEvId,
  });

  const actionMutation = useMutation({
    mutationFn: async (action: "acknowledge" | "escalate" | "dismiss" | "close") => {
      if (!inc) throw new Error("Incident not loaded");
      return skyApi.incidentAction(runId, inc.id, action, inc.version, reason);
    },
    onSuccess: (updated) => {
      setReason("");
      qc.setQueryData(["incident", runId, incId], updated);
      qc.invalidateQueries({ queryKey: ["incidents", runId] });
      qc.invalidateQueries({ queryKey: ["snapshot", runId] });
    },
  });

  const annotateMutation = useMutation({
    mutationFn: () => skyApi.annotateIncident(runId, incId),
  });

  if (!runId) {
    return (
      <div className="rounded-xl bg-[#161616] border border-[#282828] p-8 text-sm text-[#a1a1aa]">
        Missing run context. Open an incident from{" "}
        <Link href="/incidents" className="text-[#f05a1f] hover:underline">
          Incident Center
        </Link>
        .
      </div>
    );
  }
  if (isLoading) {
    return <div className="p-8 text-sm text-[#a1a1aa]">Loading incident intelligence…</div>;
  }
  if (isError || !inc) {
    return (
      <div className="rounded-xl bg-red-500/10 border border-red-500/40 p-4 text-sm text-red-300">
        {error?.message ?? "Incident not found."}
      </div>
    );
  }

  const breakdownRows = [
    { label: "Zone sensitivity", val: inc.risk_breakdown.zone_sensitivity, max: 30 },
    { label: "Time of occurrence", val: inc.risk_breakdown.time_of_occurrence, max: 20 },
    { label: "Activity duration", val: inc.risk_breakdown.activity_duration, max: 20 },
    { label: "Behavior pattern", val: inc.risk_breakdown.behavior_pattern, max: 20 },
    { label: "Prior incidents", val: inc.risk_breakdown.prior_incidents, max: 10 },
  ];

  return (
    <div className="space-y-5 max-w-[1300px] mx-auto">
      <Link href="/incidents" className="inline-flex items-center gap-1.5 text-xs text-[#b4b4bc] hover:text-[#f05a1f]">
        <ArrowLeft className="h-3.5 w-3.5" /> Back to Incident Center
      </Link>

      {/* Header */}
      <div className="rounded-xl bg-[#161616] border border-[#282828] p-5 flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`mono text-[11px] uppercase px-2 py-0.5 rounded border ${severityClass(inc.severity)}`}>
              {inc.severity} · risk {inc.risk_score}/100
            </span>
            <span className={`mono text-[11px] uppercase px-2 py-0.5 rounded border ${statusClass(inc.status)}`}>
              {inc.status} · v{inc.version}
            </span>
            <span className="mono text-[11px] px-2 py-0.5 rounded border border-[#282828] text-[#b4b4bc]">
              {inc.rule_id}
            </span>
          </div>
          <h1 className="text-xl font-semibold tracking-tight">{inc.title}</h1>
          <div className="mono text-xs text-[#f05a1f]">{inc.citation}</div>
          <div className="text-xs text-[#b4b4bc]">
            Zone: <span className="text-[#f5f5f4]">{inc.zone}</span> · Observed:{" "}
            <span className="text-[#f5f5f4]">{(inc.observed_ms / 1000).toFixed(0)} s</span> · Window:{" "}
            <span className="mono text-[#f5f5f4]">
              {fmtSeq(inc.start_seq)} → {inc.end_seq !== null ? fmtSeq(inc.end_seq) : "active"}
            </span>
          </div>
          {inc.recommendation && (
            <div className="mt-2 rounded-lg bg-[#121212] border border-orange-500/30 px-3 py-2 text-xs text-[#ffd4c2]">
              <span className="mono text-[11px] uppercase text-[#f05a1f] mr-2">Recommended Action:</span>
              {inc.recommendation}
            </div>
          )}
        </div>
        <div className="text-right mono text-[11px] text-[#8e8e98]">
          <div>ID: {inc.id}</div>
          <div className="mt-1">RUN: {inc.run_id}</div>
        </div>
      </div>

      {/* Uncertainty Notice */}
      {inc.uncertainty_notes && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 flex items-start gap-3">
          <ShieldAlert className="h-5 w-5 text-amber-300 shrink-0 mt-0.5" />
          <div>
            <div className="text-xs font-semibold text-amber-200 uppercase tracking-wider">
              Evidence Uncertainty &amp; Limits
            </div>
            <p className="text-xs text-amber-100/90 mt-1">{inc.uncertainty_notes}</p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Risk Score Breakdown */}
        <div className="rounded-xl bg-[#161616] border border-[#282828] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Risk Score Breakdown</h2>
            <span className="mono text-sm font-semibold text-[#f5f5f4]">
              {inc.risk_breakdown.total} / 100
            </span>
          </div>
          <div className="space-y-3 pt-1">
            {breakdownRows.map((row) => {
              const pct = Math.round((row.val / row.max) * 100);
              return (
                <div key={row.label} className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-[#a1a1aa]">{row.label}</span>
                    <span className="mono text-[#f5f5f4]">
                      {row.val}/{row.max}
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-[#242424] overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-[#e5e5e5] to-[#f05a1f]"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Lifecycle Controls */}
        <div className="lg:col-span-2 rounded-xl bg-[#161616] border border-[#282828] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Operator Lifecycle Actions</h2>
            <span className="mono text-[11px] text-[#b4b4bc]">If-Match: &quot;{inc.version}&quot;</span>
          </div>
          <p className="text-xs text-[#a1a1aa]">
            Enforces strict transitions (<span className="mono">open → acknowledged → escalated → closed</span>).
            Dismissal and closure require an operator reason and are recorded in the append-only audit trail.
          </p>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Operator note / reason (required for dismiss & close)…"
            rows={2}
            className="w-full rounded-lg bg-[#121212] border border-[#282828] px-3 py-2 text-xs text-[#f5f5f4] focus:outline-none focus:border-[#f05a1f]"
          />
          {actionMutation.isError && (
            <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/35 rounded-md px-3 py-2">
              {actionMutation.error.message}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {inc.status === "open" && (
              <button
                type="button"
                disabled={actionMutation.isPending}
                onClick={() => actionMutation.mutate("acknowledge")}
                className="h-9 px-4 rounded-lg bg-[#f05a1f] text-[#111111] text-xs font-semibold"
              >
                Acknowledge
              </button>
            )}
            {inc.status === "acknowledged" && (
              <>
                <button
                  type="button"
                  disabled={actionMutation.isPending}
                  onClick={() => actionMutation.mutate("escalate")}
                  className="h-9 px-4 rounded-lg bg-amber-500/20 border border-amber-500/45 text-amber-200 text-xs font-semibold"
                >
                  Escalate
                </button>
                <button
                  type="button"
                  disabled={actionMutation.isPending}
                  onClick={() => actionMutation.mutate("dismiss")}
                  className="h-9 px-4 rounded-lg bg-[#1f1f1f] border border-[#282828] text-xs"
                >
                  Dismiss (with reason)
                </button>
              </>
            )}
            {(inc.status === "acknowledged" || inc.status === "escalated") && (
              <button
                type="button"
                disabled={actionMutation.isPending}
                onClick={() => actionMutation.mutate("close")}
                className="h-9 px-4 rounded-lg bg-emerald-500/20 border border-emerald-500/45 text-emerald-200 text-xs font-semibold"
              >
                Resolve &amp; Close
              </button>
            )}
            {inc.status === "closed" && (
              <div className="inline-flex items-center gap-1.5 text-xs text-emerald-300">
                <CheckCircle2 className="h-4 w-4" /> Closed (terminal): {inc.resolution_reason}
              </div>
            )}
            <button
              type="button"
              disabled={annotateMutation.isPending}
              onClick={() => annotateMutation.mutate()}
              className="h-9 px-3.5 rounded-lg bg-[#1f1f1f] border border-orange-500/40 text-[#ffb08f] text-xs font-medium flex items-center gap-1.5 hover:bg-orange-500/15 disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {annotateMutation.isPending ? "Annotating…" : "Run AI Annotation"}
            </button>
          </div>
          {annotateMutation.isError && (
            <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/35 rounded-md px-3 py-2">
              {annotateMutation.error.message}
            </div>
          )}
          {annotateMutation.data && (
            <div className="rounded-lg bg-[#121212] border border-orange-500/30 p-3 text-xs space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2 mono text-[11px]">
                <span className="text-[#f05a1f] uppercase">
                  AI Annotation · {annotateMutation.data.mode}
                </span>
                <span className="text-[#b4b4bc]">
                  status={annotateMutation.data.status} · finding={annotateMutation.data.finding} · rec={annotateMutation.data.recommendation}
                </span>
              </div>
              <div className="mono text-[11px] text-[#b4b4bc]">
                evidence_ids: [{annotateMutation.data.evidence_ids.join(", ") || "none"}] · cost: $
                {annotateMutation.data.cost_usd.toFixed(6)}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Before/During/After Evidence Bundle */}
      <div className="rounded-xl bg-[#161616] border border-[#282828] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Before / During / After Frame Evidence</h2>
          <div className="flex flex-wrap gap-1.5">
            {(inc.evidence ?? []).map((ev) => (
              <button
                key={ev.id}
                type="button"
                onClick={() => setSelectedEventId(ev.id)}
                className={`mono text-[11px] px-2.5 py-1 rounded border ${
                  activeEvId === ev.id
                    ? "border-[#f05a1f] bg-orange-500/15 text-[#ffb08f]"
                    : "border-[#282828] text-[#b4b4bc]"
                }`}
              >
                {ev.kind} ({ev.start_seq}–{ev.end_seq})
              </button>
            ))}
          </div>
        </div>
        {bundle ? (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-[11px] mono uppercase text-[#b4b4bc] border-b border-[#282828]">
                  <th className="py-2 pr-3">Time</th>
                  <th className="py-2 pr-3">Object</th>
                  <th className="py-2 pr-3">Track</th>
                  <th className="py-2 pr-3">Zone</th>
                  <th className="py-2 pr-3">Observation</th>
                  <th className="py-2">Window</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#282828]">
                {bundle.frames.map((f) => (
                  <tr
                    key={f.seq}
                    className={f.in_event ? "bg-orange-500/5" : ""}
                  >
                    <td className="py-2 pr-3 mono text-[#f05a1f]">{fmtSeq(f.seq)}</td>
                    <td className="py-2 pr-3 mono">{f.object}</td>
                    <td className="py-2 pr-3 mono text-[#a1a1aa]">
                      {f.raw_id !== null ? `#${f.raw_id}` : "—"}
                    </td>
                    <td className="py-2 pr-3 mono text-[#a1a1aa]">{f.zone}</td>
                    <td className="py-2 pr-3 text-[#d4d4d8]">{f.description}</td>
                    <td className="py-2 mono text-[11px]">
                      {f.in_event ? (
                        <span className="text-[#ff8b5e]">IN EVENT</span>
                      ) : (
                        <span className="text-[#b4b4bc]">context</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="text-xs text-[#a1a1aa] py-4">No frame evidence attached.</div>
        )}
      </div>

      {/* Audit History */}
      <div className="rounded-xl bg-[#161616] border border-[#282828] p-4 space-y-3">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-[#f05a1f]" />
          <h2 className="text-sm font-semibold">Append-Only Audit Trail</h2>
        </div>
        {(inc.audit ?? []).length === 0 ? (
          <div className="text-xs text-[#a1a1aa]">No operator transitions recorded yet.</div>
        ) : (
          <div className="divide-y divide-[#282828] text-xs">
            {(inc.audit ?? []).map((a) => (
              <div key={a.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="mono text-[#f05a1f]">{a.action.toUpperCase()}</span>{" "}
                  <span className="text-[#a1a1aa]">
                    {a.from_status} (v{a.from_version}) → {a.to_status} (v{a.to_version})
                  </span>
                  {a.reason && <div className="text-[#d4d4d8] mt-0.5">&ldquo;{a.reason}&rdquo;</div>}
                </div>
                <div className="mono text-[11px] text-[#b4b4bc]">
                  {a.actor} · {a.created_at_utc}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default function IncidentDetailPage() {
  return (
    <Suspense fallback={<div className="p-8 text-sm text-[#a1a1aa]">Loading…</div>}>
      <IncidentDetailInner />
    </Suspense>
  );
}
