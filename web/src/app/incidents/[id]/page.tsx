"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CheckCircle2, History, ShieldAlert, Sparkles } from "lucide-react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { cleanObservation, eventKindLabel, fmtSeq, severityClass, skyApi, statusClass, zoneLabel } from "@/lib/api";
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

  const { data: bundle, isLoading: bundleLoading } = useQuery({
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
      <div className="rounded-xl bg-[#161616] border border-[#282828] p-5 space-y-3">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`mono text-[11px] uppercase px-2 py-0.5 rounded border ${severityClass(inc.severity)}`}>
              {inc.severity} · priority {inc.risk_score}/100
            </span>
            <span className={`mono text-[11px] uppercase px-2 py-0.5 rounded border ${statusClass(inc.status)}`}>
              Incident {inc.status}
            </span>
          </div>
          <h1 className="text-xl font-semibold tracking-tight">{inc.title}</h1>
          <div className="text-xs text-[#b4b4bc] flex flex-wrap items-center gap-3">
            <span>Duration: <span className="text-[#f5f5f4]">{(inc.observed_ms / 1000).toFixed(0)} s</span></span>
            <span>
              Time in recording:{" "}
              <span className="mono text-[#f5f5f4]">
                {fmtSeq(inc.start_seq)}–{inc.end_seq !== null ? fmtSeq(inc.end_seq) : "ongoing"}
              </span>
            </span>
            <Link
              href={`/replay?run=${encodeURIComponent(inc.run_id)}&seq=${inc.start_seq}`}
              className="text-[#f05a1f] hover:underline"
            >
              Open in Replay →
            </Link>
          </div>
          {inc.recommendation && (
            <div className="mt-2 rounded-lg bg-[#121212] border border-orange-500/30 px-3 py-2 text-xs text-[#ffd4c2]">
              <span className="mono text-[11px] uppercase text-[#f05a1f] mr-2">Recommended Action:</span>
              {inc.recommendation}
            </div>
          )}
        </div>
        <details className="text-[11px] text-[#b4b4bc]">
          <summary className="cursor-pointer text-[#8e8e98] hover:text-[#f5f5f4] select-none">
            Technical details &amp; audit reference
          </summary>
          <div className="mono mt-1.5 bg-[#121212] border border-[#282828] rounded p-2 space-y-1">
            <div>Citation: {inc.citation}</div>
            <div>Incident ID: {inc.id} · Run ID: {inc.run_id} · Revision: {inc.version} · Rule: {inc.rule_id}</div>
          </div>
        </details>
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
          <p className="text-[11px] text-[#b4b4bc]">
            Weighted priority score (not a probability) combining zone sensitivity, time, duration, behavior, and prior incidents.
          </p>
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
            <h2 className="text-sm font-semibold">Incident Status</h2>
            <span className="mono text-[11px] text-[#8e8e98]">Revision {inc.version}</span>
          </div>
          <p className="text-xs text-[#b4b4bc]">
            Move this incident through review (<span className="mono">open → acknowledged → escalated → closed</span>).
            A short reason is required when dismissing or closing so the decision history stays clear.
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
              {annotateMutation.isPending ? "Generating…" : "Generate AI Note"}
            </button>
          </div>
          {annotateMutation.isError && (
            <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/35 rounded-md px-3 py-2">
              {annotateMutation.error.message}
            </div>
          )}
          {annotateMutation.data && (() => {
            const note = annotateMutation.data;
            const findingText: Record<string, string> = {
              restricted_entry: "activity inside a restricted area",
              gate_occupancy: "extended presence at the gate",
              loitering: "extended stay in one zone",
              vehicle_intrusion: "vehicle inside a monitored or restricted area",
              after_hours_activity: "activity outside scheduled hours",
              crowd_formation: "multiple people gathered above the threshold",
              low_battery: "low drone battery",
              signal_loss: "unavailable footage or signal loss",
              unknown: "alert activity requiring manual review",
            };
            const recText: Record<string, string> = {
              verify_access: "check whether entry was authorized and send an on-site team if unscheduled.",
              monitor_closely: "continue monitoring the area for further activity.",
              dispatch_patrol: "dispatch an on-site security check.",
              rtb_battery: "plan a return-to-base or battery swap.",
              check_link: "inspect the camera or drone link and treat missing footage as unverified.",
              review_footage: "review the recorded clip manually.",
              none: "review the incident details manually.",
            };
            const readableFinding = findingText[note.finding] ?? note.finding.replace(/_/g, " ");
            const readableRec = recText[note.recommendation] ?? note.recommendation.replace(/_/g, " ");
            return (
              <div className="rounded-lg bg-[#121212] border border-orange-500/30 p-3 text-xs space-y-2">
                <div className="text-[#f5f5f4] leading-relaxed">
                  <strong>AI note:</strong>{" "}
                  {note.status === "supported"
                    ? `Consistent with the retrieved records for ${readableFinding}.`
                    : `Insufficient evidence to verify ${readableFinding} from the retrieved records.`}{" "}
                  Suggested action: {readableRec}
                </div>
                <div className="text-[11px] text-[#b4b4bc]">
                  Model-assisted summary based on {note.evidence_ids.length} linked{" "}
                  {note.evidence_ids.length === 1 ? "event record" : "event records"} — not independent confirmation.
                </div>
                <details className="text-[11px] text-[#8e8e98]">
                  <summary className="cursor-pointer hover:text-[#f5f5f4] select-none">
                    Technical details
                  </summary>
                  <div className="mono mt-1 space-y-0.5">
                    <div>mode={note.mode} · status={note.status} · finding={note.finding} · rec={note.recommendation}</div>
                    <div>evidence_ids: [{note.evidence_ids.join(", ") || "none"}] · est. cost: ${note.cost_usd.toFixed(6)}</div>
                  </div>
                </details>
              </div>
            );
          })()}
        </div>
      </div>

      {/* Before/During/After Evidence Bundle */}
      <div className="rounded-xl bg-[#161616] border border-[#282828] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Footage Around the Incident</h2>
          <div className="flex flex-wrap gap-1.5">
            {(() => {
              const evs = inc.evidence ?? [];
              const grouped: { id: string; label: string }[] = [];
              for (const ev of evs) {
                const span = `${fmtSeq(ev.start_seq)}–${fmtSeq(ev.end_seq)}`;
                const existing = grouped.find((g) => g.label.endsWith(`(${span})`));
                if (existing) {
                  existing.label = existing.label.replace(` (${span})`, ` & ${eventKindLabel(ev.kind)} (${span})`);
                } else {
                  grouped.push({ id: ev.id, label: `${eventKindLabel(ev.kind)} (${span})` });
                }
              }
              return grouped.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setSelectedEventId(g.id)}
                  className={`text-[11px] px-2.5 py-1 rounded border ${
                    activeEvId === g.id
                      ? "border-[#f05a1f] bg-orange-500/15 text-[#ffb08f]"
                      : "border-[#282828] text-[#b4b4bc]"
                  }`}
                >
                  {g.label}
                </button>
              ));
            })()}
          </div>
        </div>
        {bundleLoading && !!activeEvId ? (
          <div className="text-xs text-[#b4b4bc] py-4">Loading footage around the incident…</div>
        ) : bundle ? (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-[11px] mono uppercase text-[#b4b4bc] border-b border-[#282828]">
                  <th className="py-2 pr-3">Time</th>
                  <th className="py-2 pr-3">Object</th>
                  <th className="py-2 pr-3">Location</th>
                  <th className="py-2 pr-3">Observation</th>
                  <th className="py-2">Timing</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#282828]">
                {bundle.frames.map((f) => (
                  <tr
                    key={f.seq}
                    className={f.in_event ? "bg-orange-500/5" : ""}
                  >
                    <td className="py-2 pr-3 mono text-[#f05a1f]">{fmtSeq(f.seq)}</td>
                    <td className="py-2 pr-3 capitalize">{f.object === "empty" ? "None" : f.object === "unknown" ? "Unavailable" : f.object}</td>
                    <td className="py-2 pr-3 text-[#b4b4bc]">{zoneLabel(f.zone)}</td>
                    <td className="py-2 pr-3 text-[#d4d4d8]">{cleanObservation(f.description, f.zone)}</td>
                    <td className="py-2 text-[11px]">
                      {f.in_event ? (
                        <span className="text-[#ff8b5e]">During</span>
                      ) : (
                        <span className="text-[#b4b4bc]">Before or after</span>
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
          <h2 className="text-sm font-semibold">Status History</h2>
        </div>
        {(inc.audit ?? []).length === 0 ? (
          <div className="text-xs text-[#b4b4bc]">No status changes recorded yet.</div>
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
