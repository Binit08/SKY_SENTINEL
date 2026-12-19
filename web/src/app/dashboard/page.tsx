"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Battery,
  Clock,
  Pause,
  Play,
  Radar,
  ShieldAlert,
  Signal,
} from "lucide-react";
import Link from "next/link";
import {
  Area,
  AreaChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { SiteCanvas } from "@/components/site-canvas";
import { cleanObservation, fmtSeq, scenarioDisplayName, severityClass, skyApi, statusClass, zoneLabel } from "@/lib/api";
import { useOpsStore } from "@/lib/store";

export default function DashboardPage() {
  const qc = useQueryClient();
  const { activeMissionId, activeRunId, selectedScenario, ruleConfig, customZones, setActive, setScenario } =
    useOpsStore();

  const { data: scenarios } = useQuery({
    queryKey: ["scenarios"],
    queryFn: skyApi.scenarios,
  });

  const { data: snap, isError: snapErr } = useQuery({
    queryKey: ["snapshot", activeRunId],
    queryFn: () => skyApi.runSnapshot(activeRunId!),
    enabled: !!activeRunId,
    refetchInterval: (q) => (q.state.data?.status === "running" ? 1000 : 4000),
  });

  const { data: telemetry = [] } = useQuery({
    queryKey: ["telemetry", activeMissionId, activeRunId],
    queryFn: () => skyApi.telemetry(activeMissionId!, activeRunId ?? undefined),
    enabled: !!activeMissionId,
    refetchInterval: snap?.status === "running" ? 1000 : 5000,
  });

  const { data: summary } = useQuery({
    queryKey: ["summary", activeRunId],
    queryFn: () => skyApi.runSummary(activeRunId!),
    enabled: !!activeRunId,
    refetchInterval: snap?.status === "running" ? 1500 : 5000,
  });

  const launchMutation = useMutation({
    mutationFn: async () => {
      const created = await skyApi.createMission({
        scenario: selectedScenario,
        threshold_s: ruleConfig.gate_occupancy_s,
        rule_config: ruleConfig,
        zones: customZones ?? undefined,
      });
      return skyApi.startMission(created.mission_id);
    },
    onSuccess: (data) => {
      setActive(data.mission_id, data.run_id);
      qc.invalidateQueries({ queryKey: ["missions"] });
      qc.setQueryData(["snapshot", data.run_id], data);
    },
  });

  const controlMutation = useMutation({
    mutationFn: async (action: "pause" | "resume") => {
      if (!activeMissionId) throw new Error("No active mission");
      return action === "pause"
        ? skyApi.pauseMission(activeMissionId)
        : skyApi.resumeMission(activeMissionId);
    },
    onSuccess: (data) => {
      qc.setQueryData(["snapshot", data.run_id], data);
      qc.invalidateQueries({ queryKey: ["missions"] });
    },
  });

  const chartData = telemetry.map((t) => ({
    sec: t.sample_seq,
    battery: t.battery_pct ?? null,
    altitude: t.altitude_m,
  }));

  const incidents = snap?.incidents ?? [];
  const openCount = incidents.filter((i) => i.status === "open").length;
  const maxRisk = incidents.reduce((m, i) => Math.max(m, i.risk_score), 0);
  const tel = snap?.latest_telemetry;
  const activeScenarioZones =
    snap?.zones ??
    customZones ??
    scenarios?.find((s) => s.name === selectedScenario)?.zones ??
    [];

  // Clear human-friendly 1-based frame progress (avoids 0-based "00:24 vs 25 seconds" confusion)
  const indexedCount = snap && snap.cursor >= 0 ? snap.cursor + 1 : 0;
  const totalCount = snap?.total_frames ?? indexedCount;
  const selectedMeta = scenarios?.find((s) => s.name === selectedScenario);
  const dropdownMismatch = !!snap?.scenario && snap.scenario !== selectedScenario;
  const isSelectedPrerecorded = selectedMeta?.source_type === "prerecorded";
  const frameContextPrefix = snap?.latest_frame
    ? snap.status === "complete"
      ? `End of run (t=${fmtSeq(snap.latest_frame.seq)}): `
      : snap.source_type === "prerecorded"
      ? `Frame (t=${fmtSeq(snap.latest_frame.seq)}): `
      : `Simulated frame (t=${fmtSeq(snap.latest_frame.seq)}): `
    : "";

  return (
    <div className="space-y-4 max-w-[1440px] mx-auto">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Dashboard</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Select scenario to launch"
            value={selectedScenario}
            onChange={(e) => setScenario(e.target.value)}
            className="h-9 bg-[#161616] border border-[#282828] px-3 text-xs text-[#f5f5f4] focus:outline-none focus:border-[#f05a1f]"
          >
            {scenarios && scenarios.length > 0 ? (
              [...scenarios]
                .sort((a, b) => (a.source_type === b.source_type ? a.name.localeCompare(b.name) : a.source_type === "prerecorded" ? -1 : 1))
                .map((s) => (
                  <option key={s.name} value={s.name}>
                    {scenarioDisplayName(s.name, s.title)} ({s.duration_s}s · {s.source_type === "prerecorded" ? "Recorded footage" : "Simulated patrol"})
                  </option>
                ))
            ) : (
              <option value={selectedScenario}>{scenarioDisplayName(selectedScenario)}</option>
            )}
          </select>
          <button
            type="button"
            disabled={launchMutation.isPending}
            onClick={() => launchMutation.mutate()}
            className="h-9 px-4 bg-[#f05a1f] hover:bg-[#ff6a2e] text-[#111111] mono text-[11px] uppercase tracking-[0.12em] font-medium flex items-center gap-2 transition-colors disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {launchMutation.isPending
              ? "Starting…"
              : dropdownMismatch
              ? isSelectedPrerecorded
                ? "Switch & Analyze"
                : "Switch & Launch"
              : isSelectedPrerecorded
              ? "Analyze Recording"
              : "Launch Patrol"}
          </button>
          {snap?.status === "running" && (
            <button
              type="button"
              onClick={() => controlMutation.mutate("pause")}
              className="h-9 px-3 bg-[#1f1f1f] border border-[#282828] hover:border-[#f05a1f]/50 text-xs flex items-center gap-1.5"
            >
              <Pause className="h-3.5 w-3.5" /> Pause
            </button>
          )}
          {(snap?.status === "paused" || snap?.status === "interrupted") && (
            <button
              type="button"
              onClick={() => controlMutation.mutate("resume")}
              className="h-9 px-3 bg-[#1f1f1f] border border-emerald-500/40 text-emerald-300 text-xs flex items-center gap-1.5"
            >
              <Play className="h-3.5 w-3.5" /> Resume
            </button>
          )}
        </div>
      </div>

      {dropdownMismatch && (
        <div className="border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-2">
          <span>
            Currently viewing <strong>{scenarioDisplayName(snap?.scenario ?? "")}</strong>. Click{" "}
            <strong>{isSelectedPrerecorded ? "Switch & Analyze" : "Switch & Launch"}</strong> to open{" "}
            <strong>{scenarioDisplayName(selectedScenario, selectedMeta?.title)}</strong>.
          </span>
        </div>
      )}

      {(launchMutation.isError || controlMutation.isError || snapErr) && (
        <div className="border border-red-500/40 bg-red-500/10 px-4 py-2 text-xs text-red-300">
          {(launchMutation.error || controlMutation.error)?.message ??
            "Failed to refresh run snapshot from API."}
        </div>
      )}

      {summary?.one_sentence_summary && (
        <div className="bg-[#161616] border border-[#282828] border-l-2 border-l-[#f05a1f] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5 flex-1 min-w-[260px]">
            <div className="mono text-[11px] uppercase tracking-[0.14em] text-[#f05a1f]">
              Summary
            </div>
            <p className="text-[13px] text-[#f5f5f4] leading-snug">{summary.one_sentence_summary}</p>
          </div>
          <Link
            href="/analyst"
            className="mono text-[10px] uppercase tracking-[0.12em] px-3 py-1.5 bg-[#1f1f1f] border border-[#333333] hover:border-[#f05a1f] text-[#f5f5f4] whitespace-nowrap"
          >
            Ask Follow-up →
          </Link>
        </div>
      )}

      {/* Compact KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-[#161616] border border-[#282828] px-4 py-3">
          <div className="flex items-center justify-between text-[11px] text-[#b4b4bc]">
            <span>{snap?.source_type === "prerecorded" ? "Recording Analysis" : "Patrol Status"}</span>
            <Radar className="h-3.5 w-3.5 text-[#f05a1f]" />
          </div>
          <div className="mt-1.5 flex items-center gap-2 flex-wrap">
            <span className="text-base font-semibold uppercase tracking-wide">
              {snap?.status ?? "Idle"}
            </span>
            {snap && (
              <span className={`mono text-[11px] px-1.5 py-0.5 border tabular-nums ${statusClass(snap.status)}`}>
                {indexedCount} / {totalCount} s
              </span>
            )}
          </div>
        </div>

        <div className="bg-[#161616] border border-[#282828] px-4 py-3">
          <div className="flex items-center justify-between text-[11px] text-[#a1a1aa]">
            <span>Open Incidents</span>
            <AlertTriangle className="h-3.5 w-3.5 text-[#f59e0b]" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-xl font-semibold mono tabular-nums">{openCount}</span>
            <span className="text-[11px] text-[#a1a1aa]">of {incidents.length} total</span>
          </div>
        </div>

        <div className="bg-[#161616] border border-[#282828] px-4 py-3">
          <div className="flex items-center justify-between text-[11px] text-[#a1a1aa]">
            <span>Peak Risk Score</span>
            <ShieldAlert className="h-3.5 w-3.5 text-[#ef4444]" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-xl font-semibold mono tabular-nums text-[#f05a1f]">{maxRisk}</span>
            <span className="text-[11px] text-[#a1a1aa]">/ 100</span>
          </div>
        </div>

        <div className="bg-[#161616] border border-[#282828] px-4 py-3">
          <div className="flex items-center justify-between text-[11px] text-[#b4b4bc]">
            <span>{snap?.source_type === "prerecorded" ? "Source Status" : "Drone Telemetry"}</span>
            <Battery className="h-3.5 w-3.5 text-[#e5e5e5]" />
          </div>
          {snap?.source_type === "prerecorded" ? (
            <div className="mt-1.5 text-xs text-[#f5f5f4]">
              Fixed camera · Recorded footage
            </div>
          ) : (
            <div className="mt-1.5 flex items-center gap-2.5 text-xs mono">
              <span className={tel?.battery_pct != null ? "text-[#f5f5f4]" : "text-[#b4b4bc]"}>
                {tel?.battery_pct != null ? `Battery ${tel.battery_pct.toFixed(1)}%` : "Battery N/A"}
              </span>
              <span className="text-[#52525b]">·</span>
              <span className="flex items-center gap-1">
                <Signal className={`h-3 w-3 ${tel?.signal_ok === 0 ? "text-red-400" : "text-emerald-400"}`} />
                {tel ? (tel.signal_ok ? "Signal OK" : "Signal lost") : "No signal"}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Main Split (Fits Above the Fold): Spatial Feed + Active Alerts */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 bg-[#161616] border border-[#282828] p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold">Site View and Video</h2>
              <p className="text-xs text-[#b4b4bc] truncate">
                {snap?.latest_frame
                  ? `${frameContextPrefix}${cleanObservation(snap.latest_frame.description, snap.latest_frame.zone)}`
                  : "Select a recording or simulated patrol to inspect one-second samples."}
              </p>
            </div>
            <Link
              href="/monitoring"
              className="text-xs text-[#f05a1f] hover:underline whitespace-nowrap shrink-0"
            >
              Monitoring →
            </Link>
          </div>
          <div className={`grid gap-3 ${snap?.video_url ? "grid-cols-1 lg:grid-cols-2" : "grid-cols-1"}`}>
            <SiteCanvas
              frame={snap?.latest_frame ?? null}
              zones={activeScenarioZones}
              height={260}
              sourceLabel={
                snap?.source_type === "prerecorded"
                  ? `prerecorded · ${snap.model_version}`
                  : snap?.source_type ?? "simulated"
              }
            />
            {snap?.video_url && (
              <div className="overflow-hidden border border-orange-500/35 bg-black flex flex-col">
                <div className="px-2.5 py-1 bg-[#121212] border-b border-[#282828] flex items-center justify-between text-[11px] mono">
                  <span className="text-[#f05a1f]">Recorded Footage</span>
                  <span className="text-[#b4b4bc]">1 frame per second overlay</span>
                </div>
                <video
                  src={snap.video_url}
                  controls
                  muted
                  loop
                  playsInline
                  className="w-full h-[234px] object-contain bg-black"
                />
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 text-[11px] mono text-[#a1a1aa]">
            <div className="flex flex-wrap items-center gap-4">
              <span className="flex items-center gap-1.5">
                <Clock className="h-3 w-3 text-[#f05a1f]" />
                {snap?.state?.local_time ?? "Unknown capture time"}
              </span>
              <span>
                After-Hours:{" "}
                <strong className={snap?.state?.after_hours ? "text-amber-300" : "text-zinc-300"}>
                  {snap?.state?.after_hours === true
                    ? "Yes"
                    : snap?.state?.after_hours === false
                    ? "No"
                    : "Disabled"}
                </strong>
              </span>
            </div>
            <span className="text-[11px] text-[#a1a1aa]">
              {snap?.event_count ?? 0} {snap?.event_count === 1 ? "event" : "events"}
            </span>
          </div>
        </div>

        {/* Active Alerts */}
        <div className="bg-[#161616] border border-[#282828] p-3.5 flex flex-col">
          <div className="flex items-center justify-between mb-2.5">
            <h2 className="text-sm font-semibold">Incidents</h2>
            <Link href="/incidents" className="text-xs text-[#f05a1f] hover:underline">
              View all →
            </Link>
          </div>
          <div className="flex-1 space-y-2 overflow-y-auto max-h-[296px] pr-1">
            {incidents.length === 0 ? (
              <div className="h-44 flex flex-col items-center justify-center text-center text-xs text-[#a1a1aa] border border-dashed border-[#282828] px-4">
                No security alerts triggered for this run yet. Try{" "}
                <span className="mono text-[#ff8b5e] mt-1">night-yard-v1</span> for multi-rule detections.
              </div>
            ) : (
              incidents.map((inc) => {
                const ended = inc.end_seq !== null;
                return (
                  <Link
                    key={inc.id}
                    href={`/incidents/${inc.id}?run=${encodeURIComponent(inc.run_id)}`}
                    title={inc.citation}
                    className="block border border-[#282828] bg-[#121212] hover:border-[#f05a1f]/50 p-2.5 transition-colors"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-medium leading-snug">{inc.title}</span>
                      <span className={`mono text-[10px] px-1.5 py-0.5 border shrink-0 tabular-nums ${severityClass(inc.severity)}`}>
                        {inc.risk_score}/100
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center justify-between gap-2 mono text-[11px]">
                      <span className="text-[#b4b4bc]">
                        {fmtSeq(inc.start_seq)}–{ended ? fmtSeq(inc.end_seq) : "now"} · {zoneLabel(inc.zone)}
                      </span>
                      <span className={ended ? "text-[#b4b4bc]" : "text-[#f05a1f]"}>
                        {ended ? "Activity ended" : "Activity ongoing"} · Incident {inc.status}
                      </span>
                    </div>
                    {inc.uncertainty_notes && (
                      <div className="mt-1 text-[11px] text-amber-300/90 line-clamp-1">
                        {inc.uncertainty_notes}
                      </div>
                    )}
                  </Link>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Bottom Row: Telemetry Chart (drone/simulated only) */}
      {snap?.source_type === "prerecorded" ? (
        <div className="bg-[#161616] border border-[#282828] px-4 py-3 text-xs text-[#b4b4bc]">
          Fixed-camera recording — drone battery, heading, speed, and altitude telemetry do not apply.
        </div>
      ) : (
        <div className="bg-[#161616] border border-[#282828] p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold">Telemetry History</h2>
            <span className="mono text-[11px] text-[#b4b4bc]">
              {telemetry.length} {telemetry.length === 1 ? "sample" : "samples"}
            </span>
          </div>
          {chartData.length < 2 ? (
            <div className="h-40 flex items-center justify-center text-xs text-[#b4b4bc] border border-dashed border-[#282828]">
              No telemetry samples yet.
            </div>
          ) : (
            <div className="h-40">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData}>
                  <XAxis dataKey="sec" stroke="#71717a" fontSize={11} tickFormatter={(v) => `${v}s`} />
                  <YAxis stroke="#71717a" fontSize={11} domain={[0, 100]} />
                  <Tooltip
                    contentStyle={{
                      background: "#121212",
                      border: "1px solid #282828",
                      borderRadius: "4px",
                      fontSize: "12px",
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="battery"
                    name="Battery %"
                    stroke="#e5e5e5"
                    fill="#e5e5e5"
                    fillOpacity={0.12}
                    connectNulls
                  />
                  <Area
                    type="monotone"
                    dataKey="altitude"
                    name="Altitude m"
                    stroke="#f05a1f"
                    fill="#f05a1f"
                    fillOpacity={0.14}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
