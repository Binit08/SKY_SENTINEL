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
import { fmtSeq, severityClass, skyApi, statusClass } from "@/lib/api";
import { useOpsStore } from "@/lib/store";

export default function DashboardPage() {
  const qc = useQueryClient();
  const { activeMissionId, activeRunId, selectedScenario, ruleConfig, customZones, setActive, setScenario } =
    useOpsStore();

  const { data: health } = useQuery({
    queryKey: ["health"],
    queryFn: skyApi.health,
    refetchInterval: 5000,
  });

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
  const dropdownMismatch = !!snap?.scenario && snap.scenario !== selectedScenario;
  const frameContextPrefix = snap?.latest_frame
    ? snap.status === "complete"
      ? `End of run (t=${fmtSeq(snap.latest_frame.seq)}): `
      : `Live frame (t=${fmtSeq(snap.latest_frame.seq)}): `
    : "";
  const aiLive = Boolean(
    health?.ai_provider?.configured && health.ai_provider.circuit_breaker !== "open"
  );

  return (
    <div className="space-y-4 max-w-[1440px] mx-auto">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Command Center</h1>
          <p className="text-xs text-[#a1a1aa] mt-0.5">
            {snap?.scenario
              ? `Viewing ${snap.scenario} (${snap.source_type}) · deterministic rules & grounded citations`
              : "Real-time mission telemetry, deterministic alerts, and grounded evidence citations."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Select scenario to launch"
            value={selectedScenario}
            onChange={(e) => setScenario(e.target.value as "north-gate-v1" | "night-yard-v1" | "outdoor-real-v1")}
            className="h-9 bg-[#161616] border border-[#282828] px-3 text-xs text-[#f5f5f4] focus:outline-none focus:border-[#f05a1f]"
          >
            <option value="outdoor-real-v1">outdoor-real-v1 (54s · Real YOLO11n+ByteTrack)</option>
            <option value="night-yard-v1">night-yard-v1 (40s · After-hours Simulated)</option>
            <option value="north-gate-v1">north-gate-v1 (25s · Day Gate Simulated)</option>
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
              ? "Switch & Launch"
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
            Currently viewing <strong className="mono">{snap?.scenario}</strong>. Click{" "}
            <strong>Switch &amp; Launch</strong> to start <strong className="mono">{selectedScenario}</strong>.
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
            <div className="mono text-[10px] uppercase tracking-[0.14em] text-[#f05a1f]">
              Run Summary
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
          <div className="flex items-center justify-between text-[11px] text-[#a1a1aa]">
            <span>Mission Status</span>
            <Radar className="h-3.5 w-3.5 text-[#f05a1f]" />
          </div>
          <div className="mt-1.5 flex items-center gap-2 flex-wrap">
            <span className="text-base font-semibold uppercase tracking-wide">
              {snap?.status ?? "Idle"}
            </span>
            {snap && (
              <span className={`mono text-[10px] px-1.5 py-0.5 border tabular-nums ${statusClass(snap.status)}`}>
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
          <div className="flex items-center justify-between text-[11px] text-[#a1a1aa]">
            <span>Drone Telemetry</span>
            <Battery className="h-3.5 w-3.5 text-[#e5e5e5]" />
          </div>
          <div className="mt-1.5 flex items-center gap-2.5 text-xs mono">
            <span className={tel?.battery_pct != null ? "text-[#f5f5f4]" : "text-[#a1a1aa]"}>
              {tel?.battery_pct != null
                ? `Batt ${tel.battery_pct.toFixed(1)}%`
                : snap?.source_type === "prerecorded"
                ? "Batt N/A (fixed cam)"
                : "Batt N/A"}
            </span>
            <span className="text-[#52525b]">·</span>
            <span className="flex items-center gap-1">
              <Signal className={`h-3 w-3 ${tel?.signal_ok === 0 ? "text-red-400" : "text-emerald-400"}`} />
              {tel ? (tel.signal_ok ? "Link OK" : "Link LOST") : "No link"}
            </span>
          </div>
        </div>
      </div>

      {/* Main Split (Fits Above the Fold): Spatial Feed + Active Alerts */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 bg-[#161616] border border-[#282828] p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold">Spatial Feed Overlay</h2>
              <p className="text-xs text-[#a1a1aa] truncate">
                {snap?.latest_frame
                  ? `${frameContextPrefix}${snap.latest_frame.description}`
                  : "Launch a patrol scenario to stream committed 1 Hz observations."}
              </p>
            </div>
            <Link
              href="/monitoring"
              className="text-xs text-[#f05a1f] hover:underline whitespace-nowrap shrink-0"
            >
              Live Monitoring →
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
                <div className="px-2.5 py-1 bg-[#121212] border-b border-[#282828] flex items-center justify-between text-[10px] mono">
                  <span className="text-[#f05a1f]">REAL FOOTAGE · {snap.model_version}</span>
                  <span className="text-[#a1a1aa]">12 FPS TRACKING</span>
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
            <span title={`Internal change log cursor: ${snap?.change_seq ?? 0} | Run ID: ${snap?.run_id ?? "none"}`}>
              Synced · {snap?.change_seq ?? 0} {snap?.change_seq === 1 ? "update" : "updates"}
            </span>
          </div>
        </div>

        {/* Active Alerts */}
        <div className="bg-[#161616] border border-[#282828] p-3.5 flex flex-col">
          <div className="flex items-center justify-between mb-2.5">
            <h2 className="text-sm font-semibold">Alerts &amp; Episodes</h2>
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
                    <div className="mt-1.5 flex items-center justify-between gap-2 mono text-[10px]">
                      <span className="text-[#a1a1aa]">
                        {fmtSeq(inc.start_seq)}–{ended ? fmtSeq(inc.end_seq) : "now"} · {inc.zone}
                      </span>
                      <span className={ended ? "text-[#a1a1aa]" : "text-[#f05a1f]"}>
                        {ended ? "Ended" : "Active"} · {inc.status}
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

      {/* Bottom Row: Telemetry Chart + Live AI Engine Status */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 bg-[#161616] border border-[#282828] p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold">Telemetry History (Battery &amp; Altitude)</h2>
            <span className="mono text-[10px] text-[#a1a1aa]">
              {telemetry.length} committed {telemetry.length === 1 ? "sample" : "samples"}
            </span>
          </div>
          {chartData.length < 2 ? (
            <div className="h-40 flex items-center justify-center text-xs text-[#a1a1aa] border border-dashed border-[#282828]">
              Waiting for telemetry samples…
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

        <div className="bg-[#161616] border border-[#282828] p-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">AI &amp; Vision Stack</h2>
              <span
                className={`mono text-[10px] uppercase px-2 py-0.5 border ${
                  aiLive
                    ? "border-[#f05a1f]/50 bg-[#f05a1f]/10 text-[#ff8b5e]"
                    : "border-[#333333] bg-[#1f1f1f] text-[#a1a1aa]"
                }`}
              >
                {aiLive ? "Live Agent" : "Local Rules"}
              </span>
            </div>
            <p className="text-xs text-[#a1a1aa] mt-3 leading-relaxed">
              8 deterministic security rules and 100-pt risk scoring run locally in atomic SQLite transactions.{" "}
              {aiLive ? (
                <>
                  <strong className="text-[#f5f5f4]">{health?.ai_provider?.model ?? "gemini-2.5-flash"}</strong>{" "}
                  is active for native tool-calling investigation on{" "}
                  <Link href="/analyst" className="text-[#f05a1f] hover:underline">
                    AI Investigator
                  </Link>
                  , alongside real <strong className="text-[#f5f5f4]">YOLO11n + ByteTrack</strong> footage.
                </>
              ) : (
                <>
                  No external API key detected;{" "}
                  <Link href="/analyst" className="text-[#f05a1f] hover:underline">
                    AI Investigator
                  </Link>{" "}
                  runs deterministic SQL routing cleanly offline.
                </>
              )}
            </p>
          </div>
          <div className="mt-4 pt-3 border-t border-[#282828] grid grid-cols-2 gap-2 text-[11px] mono text-[#a1a1aa]">
            <div>
              Events: <span className="text-[#f5f5f4] tabular-nums">{snap?.event_count ?? 0}</span>
            </div>
            <div>
              Frames: <span className="text-[#f5f5f4] tabular-nums">{indexedCount}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
