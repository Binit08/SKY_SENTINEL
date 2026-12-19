"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pause, PenTool, Play, RotateCcw, UploadCloud } from "lucide-react";
import { useState } from "react";
import { SiteCanvas } from "@/components/site-canvas";
import { fmtSeq, skyApi, statusClass } from "@/lib/api";
import { useOpsStore } from "@/lib/store";
import type { ZoneConfig } from "@/lib/types";

export default function MonitoringPage() {
  const qc = useQueryClient();
  const {
    activeMissionId,
    activeRunId,
    selectedScenario,
    ruleConfig,
    customZones,
    setActive,
    setScenario,
    setCustomZones,
  } = useOpsStore();
  const [drawingMode, setDrawingMode] = useState(false);
  const [objectFilter, setObjectFilter] = useState("");

  const { data: scenarios } = useQuery({
    queryKey: ["scenarios"],
    queryFn: skyApi.scenarios,
  });

  const { data: snap } = useQuery({
    queryKey: ["snapshot", activeRunId],
    queryFn: () => skyApi.runSnapshot(activeRunId!),
    enabled: !!activeRunId,
    refetchInterval: (q) => (q.state.data?.status === "running" ? 800 : 4000),
  });

  const { data: frames = [] } = useQuery({
    queryKey: ["frames", activeRunId, objectFilter],
    queryFn: () => skyApi.runFrames(activeRunId!, { object: objectFilter || undefined, limit: 200 }),
    enabled: !!activeRunId,
    refetchInterval: snap?.status === "running" ? 1000 : 5000,
  });

  const defaultZones =
    scenarios?.find((s) => s.name === selectedScenario)?.zones ?? [];
  const zones = snap?.zones ?? customZones ?? defaultZones;

  const startNew = useMutation({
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
      qc.setQueryData(["snapshot", data.run_id], data);
      qc.invalidateQueries({ queryKey: ["missions"] });
    },
  });

  const ctrl = useMutation({
    mutationFn: async (action: "pause" | "resume") => {
      if (!activeMissionId) throw new Error("No active mission");
      return action === "pause"
        ? skyApi.pauseMission(activeMissionId)
        : skyApi.resumeMission(activeMissionId);
    },
    onSuccess: (data) => {
      qc.setQueryData(["snapshot", data.run_id], data);
    },
  });

  const handleAddZone = (z: ZoneConfig) => {
    setCustomZones([...(customZones ?? defaultZones), z]);
    setDrawingMode(false);
  };

  const totalSlots = snap?.total_frames ?? (selectedScenario === "night-yard-v1" ? 40 : 25);
  const frameMap = new Map(frames.map((f) => [f.seq, f]));

  return (
    <div className="space-y-5 max-w-[1400px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Live Monitoring</h1>
          <p className="text-sm text-[#94a3b8] mt-1">
            Server-owned 1 Hz patrol stream with bounding boxes, track IDs, and interactive zone polygons.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Scenario"
            value={selectedScenario}
            onChange={(e) => setScenario(e.target.value as "north-gate-v1" | "night-yard-v1")}
            className="h-9 rounded-lg bg-[#101923] border border-[#223042] px-3 text-xs"
          >
            <option value="night-yard-v1">night-yard-v1 (40s)</option>
            <option value="north-gate-v1">north-gate-v1 (25s)</option>
          </select>
          <button
            type="button"
            onClick={() => startNew.mutate()}
            disabled={startNew.isPending}
            className="h-9 px-3.5 rounded-lg bg-[#22d3ee] text-[#06131a] text-xs font-semibold flex items-center gap-1.5"
          >
            <Play className="h-3.5 w-3.5" /> Start New
          </button>
          {snap?.status === "running" && (
            <button
              type="button"
              onClick={() => ctrl.mutate("pause")}
              className="h-9 px-3 rounded-lg bg-[#172330] border border-[#223042] text-xs flex items-center gap-1.5"
            >
              <Pause className="h-3.5 w-3.5" /> Pause
            </button>
          )}
          {(snap?.status === "paused" || snap?.status === "interrupted") && (
            <button
              type="button"
              onClick={() => ctrl.mutate("resume")}
              className="h-9 px-3 rounded-lg bg-[#172330] border border-emerald-500/40 text-emerald-300 text-xs flex items-center gap-1.5"
            >
              <Play className="h-3.5 w-3.5" /> Resume
            </button>
          )}
          <button
            type="button"
            onClick={() => setDrawingMode((v) => !v)}
            className={`h-9 px-3 rounded-lg border text-xs flex items-center gap-1.5 ${
              drawingMode
                ? "bg-cyan-500/20 border-cyan-400 text-cyan-200"
                : "bg-[#172330] border-[#223042] text-[#f1f5f9]"
            }`}
          >
            <PenTool className="h-3.5 w-3.5" /> {drawingMode ? "Drawing…" : "Draw Zone"}
          </button>
          {customZones && (
            <button
              type="button"
              onClick={() => setCustomZones(null)}
              className="h-9 px-2.5 rounded-lg border border-[#223042] text-[#94a3b8] hover:text-white text-xs flex items-center gap-1"
              title="Reset custom zones"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Reset Zones
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 space-y-4">
          <div className="rounded-xl bg-[#101923] border border-[#223042] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <span className="mono text-xl font-semibold">{fmtSeq(snap?.latest_frame?.seq ?? 0)}</span>
                <span className={`mono text-[10px] uppercase px-2 py-0.5 rounded border ${statusClass(snap?.status ?? "ready")}`}>
                  {snap?.status ?? "READY"}
                </span>
              </div>
              <span className="mono text-[11px] text-[#94a3b8]">
                Active Zones: {zones.length}
              </span>
            </div>
            <SiteCanvas
              frame={snap?.latest_frame ?? null}
              zones={zones}
              height={390}
              drawingMode={drawingMode}
              onAddZone={handleAddZone}
              sourceLabel={snap?.source_type ?? "simulated"}
            />
            <div>
              <div className="flex items-center justify-between text-[10px] mono text-[#94a3b8] mb-1.5">
                <span>00:00</span>
                <span>Cyan: vehicle · Teal: person · Stripes: unknown gap</span>
                <span>{fmtSeq(totalSlots - 1)}</span>
              </div>
              <div className="flex gap-0.5">
                {Array.from({ length: totalSlots }, (_, seq) => {
                  const f = frameMap.get(seq);
                  const cls = !f
                    ? "bg-[#1a2634]"
                    : f.object === "person"
                    ? "bg-[#2dd4bf]"
                    : f.object === "unknown"
                    ? "bg-amber-500/80"
                    : f.object === "empty"
                    ? "bg-[#334659]"
                    : "bg-[#22d3ee]";
                  return (
                    <div
                      key={seq}
                      title={`${fmtSeq(seq)} · ${f?.object ?? "pending"}`}
                      className={`h-6 flex-1 rounded-sm ${cls}`}
                    />
                  );
                })}
              </div>
            </div>
          </div>

          {/* Honest placeholder for M4 real video upload */}
          <div className="rounded-xl bg-[#101923] border border-dashed border-[#2c3f55] p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <UploadCloud className="h-5 w-5 text-[#64748b]" />
              <div>
                <div className="text-sm font-medium">Real Video Upload (YOLO11n + ByteTrack)</div>
                <div className="text-xs text-[#94a3b8]">
                  Scheduled for Milestone 4 — isolated async worker with FFmpeg PTS normalization and 6-class tracking.
                </div>
              </div>
            </div>
            <span className="mono text-[10px] px-2.5 py-1 rounded border border-[#223042] text-[#94a3b8]">
              COMING IN M4
            </span>
          </div>
        </div>

        {/* Right: Telemetry + Committed Frame Index */}
        <div className="space-y-4">
          <div className="rounded-xl bg-[#101923] border border-[#223042] p-4">
            <h2 className="text-sm font-semibold mb-3">Live Telemetry Readout</h2>
            <div className="grid grid-cols-2 gap-2.5 text-xs mono">
              {[
                ["ALTITUDE", snap?.latest_frame ? `${snap.latest_frame.altitude_m} m` : "—"],
                ["BATTERY", snap?.latest_telemetry?.battery_pct != null ? `${snap.latest_telemetry.battery_pct.toFixed(1)}%` : "—"],
                ["HEADING", snap?.latest_telemetry?.heading_deg != null ? `${snap.latest_telemetry.heading_deg.toFixed(0)}°` : "—"],
                ["SPEED", snap?.latest_telemetry?.speed_mps != null ? `${snap.latest_telemetry.speed_mps.toFixed(1)} m/s` : "—"],
                ["ZONE", snap?.latest_frame?.zone ?? "—"],
                ["TRACK ID", snap?.latest_frame?.raw_id != null ? `#${snap.latest_frame.raw_id}` : "—"],
              ].map(([label, val]) => (
                <div key={label} className="rounded-lg bg-[#0b121b] border border-[#223042] px-3 py-2">
                  <div className="text-[10px] text-[#64748b]">{label}</div>
                  <div className="text-[#f1f5f9] mt-0.5">{val}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl bg-[#101923] border border-[#223042] p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-semibold">Committed Frame Index</h2>
              <select
                aria-label="Filter frames by object"
                value={objectFilter}
                onChange={(e) => setObjectFilter(e.target.value)}
                className="h-7 rounded-md bg-[#0b121b] border border-[#223042] px-2 text-[11px]"
              >
                <option value="">All</option>
                <option value="person">person</option>
                <option value="car">car</option>
                <option value="truck">truck</option>
                <option value="empty">empty</option>
                <option value="unknown">unknown</option>
              </select>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-[#223042]">
              {frames.length === 0 ? (
                <div className="py-8 text-center text-xs text-[#94a3b8]">No matching frames committed yet.</div>
              ) : (
                frames
                  .slice()
                  .reverse()
                  .map((f) => (
                    <div key={f.seq} className="py-2 text-xs flex items-start justify-between gap-2">
                      <span className="mono text-[#22d3ee] shrink-0">{fmtSeq(f.seq)}</span>
                      <span className="text-[#cbd5e1] flex-1 leading-snug">{f.description}</span>
                      <span className="mono text-[10px] text-[#94a3b8] shrink-0">{f.zone}</span>
                    </div>
                  ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
