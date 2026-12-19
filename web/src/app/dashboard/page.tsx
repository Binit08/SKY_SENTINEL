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
      const started = await skyApi.startMission(created.mission_id);
      return started;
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

  return (
    <div className="space-y-5 max-w-[1400px] mx-auto">
      {/* Header Row */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Command Center</h1>
          <p className="text-sm text-[#a1a1aa] mt-1">
            Real-time mission telemetry, deterministic rule detections, and grounded evidence citations.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label="Select scenario"
            value={selectedScenario}
            onChange={(e) => setScenario(e.target.value as "north-gate-v1" | "night-yard-v1" | "outdoor-real-v1")}
            className="h-9 rounded-lg bg-[#161616] border border-[#282828] px-3 text-xs text-[#f5f5f4] focus:outline-none focus:border-[#f05a1f]"
          >
            <option value="outdoor-real-v1">outdoor-real-v1 (54s · Real YOLO11n+ByteTrack)</option>
            <option value="night-yard-v1">night-yard-v1 (40s · After-hours Simulated)</option>
            <option value="north-gate-v1">north-gate-v1 (25s · Day Gate Simulated)</option>
          </select>
          <button
            type="button"
            disabled={launchMutation.isPending}
            onClick={() => launchMutation.mutate()}
            className="h-9 px-4 rounded-lg bg-[#f05a1f] hover:bg-[#ff6a2e] text-[#111111] text-xs font-semibold flex items-center gap-2 transition-colors disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {launchMutation.isPending ? "Starting…" : "Launch Patrol"}
          </button>
          {snap?.status === "running" && (
            <button
              type="button"
              onClick={() => controlMutation.mutate("pause")}
              className="h-9 px-3 rounded-lg bg-[#1f1f1f] border border-[#282828] hover:border-orange-500/50 text-xs flex items-center gap-1.5"
            >
              <Pause className="h-3.5 w-3.5" /> Pause
            </button>
          )}
          {(snap?.status === "paused" || snap?.status === "interrupted") && (
            <button
              type="button"
              onClick={() => controlMutation.mutate("resume")}
              className="h-9 px-3 rounded-lg bg-[#1f1f1f] border border-emerald-500/40 text-emerald-300 text-xs flex items-center gap-1.5"
            >
              <Play className="h-3.5 w-3.5" /> Resume
            </button>
          )}
        </div>
      </div>

      {(launchMutation.isError || controlMutation.isError || snapErr) && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-2.5 text-xs text-red-300">
          {(launchMutation.error || controlMutation.error)?.message ??
            "Failed to refresh run snapshot from API."}
        </div>
      )}

      {summary?.one_sentence_summary && (
        <div className="rounded-xl bg-[#161616] border border-orange-500/35 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5 flex-1 min-w-[260px]">
            <div className="mono text-[10px] uppercase tracking-wider text-[#f05a1f]">
              One-Sentence Run Summary
            </div>
            <p className="text-sm text-[#f5f5f4] leading-snug">{summary.one_sentence_summary}</p>
          </div>
          <Link
            href="/analyst"
            className="mono text-[11px] px-3 py-1.5 rounded-lg bg-[#1f1f1f] border border-[#282828] hover:border-orange-500/60 text-[#ffb08f] whitespace-nowrap"
          >
            Ask Follow-up →
          </Link>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-xl bg-[#161616] border border-[#282828] p-4">
          <div className="flex items-center justify-between text-xs text-[#a1a1aa]">
            <span>Mission Status</span>
            <Radar className="h-4 w-4 text-[#f05a1f]" />
          </div>
          <div className="mt-2 flex items-center gap-2">
            <span className="text-lg font-semibold uppercase tracking-wide">
              {snap?.status ?? "Idle"}
            </span>
            {snap && (
              <span className={`mono text-[10px] px-1.5 py-0.5 rounded border ${statusClass(snap.status)}`}>
                {fmtSeq(snap.cursor)} / {fmtSeq((snap.total_frames ?? 1) - 1)}
              </span>
            )}
          </div>
        </div>

        <div className="rounded-xl bg-[#161616] border border-[#282828] p-4">
          <div className="flex items-center justify-between text-xs text-[#a1a1aa]">
            <span>Open Incidents</span>
            <AlertTriangle className="h-4 w-4 text-[#f59e0b]" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold mono">{openCount}</span>
            <span className="text-xs text-[#a1a1aa]">of {incidents.length} total</span>
          </div>
        </div>

        <div className="rounded-xl bg-[#161616] border border-[#282828] p-4">
          <div className="flex items-center justify-between text-xs text-[#a1a1aa]">
            <span>Peak Risk Score</span>
            <ShieldAlert className="h-4 w-4 text-[#ef4444]" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold mono">{maxRisk}</span>
            <span className="text-xs text-[#a1a1aa]">/ 100</span>
          </div>
        </div>

        <div className="rounded-xl bg-[#161616] border border-[#282828] p-4">
          <div className="flex items-center justify-between text-xs text-[#a1a1aa]">
            <span>Drone Telemetry</span>
            <Battery className="h-4 w-4 text-[#e5e5e5]" />
          </div>
          <div className="mt-2 flex items-center gap-3 text-sm mono">
            <span>{tel?.battery_pct != null ? `${tel.battery_pct.toFixed(1)}%` : "—"}</span>
            <span className="text-[#71717a]">·</span>
            <span className="flex items-center gap-1 text-xs">
              <Signal className={`h-3.5 w-3.5 ${tel?.signal_ok === 0 ? "text-red-400" : "text-emerald-400"}`} />
              {tel ? (tel.signal_ok ? "OK" : "LOST") : "—"}
            </span>
          </div>
        </div>
      </div>

      {/* Main Split: Live Site Map + Active Incidents */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 rounded-xl bg-[#161616] border border-[#282828] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold">Spatial Feed Overlay</h2>
              <p className="text-xs text-[#a1a1aa]">
                {snap?.latest_frame?.description ?? "Launch a patrol scenario to stream committed 1 Hz observations."}
              </p>
            </div>
            <Link
              href="/monitoring"
              className="text-xs text-[#f05a1f] hover:underline whitespace-nowrap"
            >
              Open Live Monitoring →
            </Link>
          </div>
          <SiteCanvas
            frame={snap?.latest_frame ?? null}
            zones={activeScenarioZones}
            height={330}
            sourceLabel={
              snap?.source_type === "prerecorded"
                ? `prerecorded · ${snap.model_version}`
                : snap?.source_type ?? "simulated"
            }
          />
          {(snap?.video_url || (!snap && selectedScenario === "outdoor-real-v1")) && (
            <div className="rounded-lg overflow-hidden border border-orange-500/35 bg-[#111111]">
              <div className="px-3 py-1.5 bg-[#121212] border-b border-[#282828] flex items-center justify-between text-[10px] mono">
                <span className="text-[#f05a1f]">ANNOTATED REAL FOOTAGE · {snap?.model_version ?? "YOLO11n + ByteTrack"}</span>
                <span className="text-[#a1a1aa]">person · car · bicycle · motorcycle</span>
              </div>
              <video
                src={snap?.video_url ?? "/demo/outdoor-real-v1.mp4"}
                controls
                muted
                loop
                playsInline
                className="w-full max-h-[300px] bg-black"
              />
            </div>
          )}
          <div className="flex flex-wrap items-center gap-4 text-[11px] mono text-[#a1a1aa]">
            <span className="flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5 text-[#f05a1f]" />
              Local Time: {snap?.state?.local_time ?? "Unknown anchor"}
            </span>
            <span>
              After-Hours:{" "}
              <strong className={snap?.state?.after_hours ? "text-amber-300" : "text-zinc-300"}>
                {snap?.state?.after_hours === true
                  ? "YES"
                  : snap?.state?.after_hours === false
                  ? "NO"
                  : "DISABLED"}
              </strong>
            </span>
            <span>
              Change Cursor: <strong className="text-[#f5f5f4]">{snap?.change_seq ?? 0}</strong>
            </span>
          </div>
        </div>

        {/* Active Incidents */}
        <div className="rounded-xl bg-[#161616] border border-[#282828] p-4 flex flex-col">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold">Active &amp; Recent Alerts</h2>
            <Link href="/incidents" className="text-xs text-[#f05a1f] hover:underline">
              View all →
            </Link>
          </div>
          <div className="flex-1 space-y-2.5 overflow-y-auto max-h-[370px] pr-1">
            {incidents.length === 0 ? (
              <div className="h-48 flex flex-col items-center justify-center text-center text-xs text-[#a1a1aa] border border-dashed border-[#282828] rounded-lg px-4">
                No security alerts triggered for the active run yet. Launch{" "}
                <span className="mono text-[#ff8b5e] mt-1">night-yard-v1</span> to observe multi-rule detections.
              </div>
            ) : (
              incidents.map((inc) => (
                <Link
                  key={inc.id}
                  href={`/incidents/${inc.id}?run=${encodeURIComponent(inc.run_id)}`}
                  className="block rounded-lg border border-[#282828] bg-[#121212] hover:border-orange-500/40 p-3 transition-colors"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-medium leading-snug">{inc.title}</span>
                    <span className={`mono text-[10px] px-1.5 py-0.5 rounded border shrink-0 ${severityClass(inc.severity)}`}>
                      {inc.risk_score}pt
                    </span>
                  </div>
                  <div className="mt-1.5 mono text-[10px] text-[#f05a1f] truncate">
                    {inc.citation}
                  </div>
                  {inc.uncertainty_notes && (
                    <div className="mt-1.5 text-[11px] text-amber-300/90 line-clamp-2">
                      {inc.uncertainty_notes}
                    </div>
                  )}
                </Link>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Bottom Row: Telemetry Chart + Honest AI Status */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 rounded-xl bg-[#161616] border border-[#282828] p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold">Telemetry History (Battery &amp; Altitude)</h2>
            <span className="mono text-[10px] text-[#a1a1aa]">
              {telemetry.length} committed sample(s)
            </span>
          </div>
          {chartData.length < 2 ? (
            <div className="h-44 flex items-center justify-center text-xs text-[#a1a1aa] border border-dashed border-[#282828] rounded-lg">
              Waiting for telemetry samples…
            </div>
          ) : (
            <div className="h-44">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData}>
                  <XAxis dataKey="sec" stroke="#71717a" fontSize={11} tickFormatter={(v) => `${v}s`} />
                  <YAxis stroke="#71717a" fontSize={11} domain={[0, 100]} />
                  <Tooltip
                    contentStyle={{
                      background: "#121212",
                      border: "1px solid #282828",
                      borderRadius: "8px",
                      fontSize: "12px",
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="battery"
                    name="Battery %"
                    stroke="#e5e5e5"
                    fill="#e5e5e5"
                    fillOpacity={0.14}
                    connectNulls
                  />
                  <Area
                    type="monotone"
                    dataKey="altitude"
                    name="Altitude m"
                    stroke="#f05a1f"
                    fill="#f05a1f"
                    fillOpacity={0.1}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="rounded-xl bg-[#161616] border border-[#282828] p-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">AI Reasoning Status</h2>
              <span className="mono text-[10px] px-2 py-0.5 rounded border border-amber-500/35 bg-amber-500/10 text-amber-300">
                DETERMINISTIC
              </span>
            </div>
            <p className="text-xs text-[#a1a1aa] mt-3 leading-relaxed">
              All 8 critical security rules, episode deduplication, and 100-point risk scoring run locally
              without external AI calls. Event-triggered Gemini investigation (<span className="mono text-[#f5f5f4]">/analyst</span>) and real video YOLO11n+ByteTrack analysis arrive in Milestones 3–4.
            </p>
          </div>
          <div className="mt-4 pt-3 border-t border-[#282828] grid grid-cols-2 gap-2 text-[11px] mono text-[#a1a1aa]">
            <div>
              Events Indexed: <span className="text-[#f5f5f4]">{snap?.event_count ?? 0}</span>
            </div>
            <div>
              Frames: <span className="text-[#f5f5f4]">{snap ? snap.cursor + 1 : 0}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
