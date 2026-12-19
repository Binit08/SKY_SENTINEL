"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pause, PenTool, Play, RotateCcw, UploadCloud } from "lucide-react";
import { useRef, useState } from "react";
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
  const [uploadFps, setUploadFps] = useState<1 | 3 | 5>(1);
  const [uploadJobId, setUploadJobId] = useState<string | null>(null);
  const [uploadErr, setUploadErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const { data: uploadJob } = useQuery({
    queryKey: ["video-job", uploadJobId],
    queryFn: async () => {
      const res = await fetch(`/api/jobs/${encodeURIComponent(uploadJobId!)}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) throw new Error("Failed to read upload job status");
      return (await res.json()) as {
        id: string;
        original_name: string;
        status: string;
        phase: string;
        processed: number;
        total: number;
        detector_status: string;
        error: string | null;
      };
    },
    enabled: !!uploadJobId,
    refetchInterval: (q) =>
      q.state.data && (q.state.data.status === "queued" || q.state.data.status === "running")
        ? 800
        : false,
  });

  const handleVideoUpload = async (file: File) => {
    setUploadErr(null);
    try {
      const res = await fetch(
        `/api/videos/upload?filename=${encodeURIComponent(file.name)}&fps=${uploadFps}`,
        { method: "POST", body: file, credentials: "same-origin" }
      );
      if (!res.ok) {
        const d = (await res.json().catch(() => ({ detail: `HTTP ${res.status}` }))) as { detail?: string };
        throw new Error(d.detail || `Upload failed (${res.status})`);
      }
      const data = (await res.json()) as { id: string };
      setUploadJobId(data.id);
    } catch (err) {
      setUploadErr(err instanceof Error ? err.message : "Upload failed");
    }
  };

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

  const totalSlots =
    snap?.total_frames ??
    (selectedScenario === "outdoor-real-v1" ? 54 : selectedScenario === "night-yard-v1" ? 40 : 25);
  const frameMap = new Map(frames.map((f) => [f.seq, f]));

  return (
    <div className="space-y-5 max-w-[1400px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Live Monitoring</h1>
          <p className="text-sm text-[#a1a1aa] mt-1">
            Server-owned 1 Hz patrol stream with bounding boxes, track IDs, and interactive zone polygons.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Scenario"
            value={selectedScenario}
            onChange={(e) => setScenario(e.target.value as "north-gate-v1" | "night-yard-v1" | "outdoor-real-v1")}
            className="h-9 rounded-lg bg-[#161616] border border-[#282828] px-3 text-xs"
          >
            <option value="outdoor-real-v1">outdoor-real-v1 (54s · Real YOLO11n)</option>
            <option value="night-yard-v1">night-yard-v1 (40s · Simulated)</option>
            <option value="north-gate-v1">north-gate-v1 (25s · Simulated)</option>
          </select>
          <button
            type="button"
            onClick={() => startNew.mutate()}
            disabled={startNew.isPending}
            className="h-9 px-3.5 rounded-lg bg-[#f05a1f] text-[#111111] text-xs font-semibold flex items-center gap-1.5"
          >
            <Play className="h-3.5 w-3.5" /> Start New
          </button>
          {snap?.status === "running" && (
            <button
              type="button"
              onClick={() => ctrl.mutate("pause")}
              className="h-9 px-3 rounded-lg bg-[#1f1f1f] border border-[#282828] text-xs flex items-center gap-1.5"
            >
              <Pause className="h-3.5 w-3.5" /> Pause
            </button>
          )}
          {(snap?.status === "paused" || snap?.status === "interrupted") && (
            <button
              type="button"
              onClick={() => ctrl.mutate("resume")}
              className="h-9 px-3 rounded-lg bg-[#1f1f1f] border border-emerald-500/40 text-emerald-300 text-xs flex items-center gap-1.5"
            >
              <Play className="h-3.5 w-3.5" /> Resume
            </button>
          )}
          <button
            type="button"
            onClick={() => setDrawingMode((v) => !v)}
            className={`h-9 px-3 rounded-lg border text-xs flex items-center gap-1.5 ${
              drawingMode
                ? "bg-orange-500/20 border-[#f05a1f] text-[#ffb08f]"
                : "bg-[#1f1f1f] border-[#282828] text-[#f5f5f4]"
            }`}
          >
            <PenTool className="h-3.5 w-3.5" /> {drawingMode ? "Drawing…" : "Draw Zone"}
          </button>
          {customZones && (
            <button
              type="button"
              onClick={() => setCustomZones(null)}
              className="h-9 px-2.5 rounded-lg border border-[#282828] text-[#a1a1aa] hover:text-white text-xs flex items-center gap-1"
              title="Reset custom zones"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Reset Zones
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 space-y-4">
          <div className="rounded-xl bg-[#161616] border border-[#282828] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <span className="mono text-xl font-semibold">{fmtSeq(snap?.latest_frame?.seq ?? 0)}</span>
                <span className={`mono text-[10px] uppercase px-2 py-0.5 rounded border ${statusClass(snap?.status ?? "ready")}`}>
                  {snap?.status ?? "READY"}
                </span>
              </div>
              <span className="mono text-[11px] text-[#a1a1aa]">
                Active Zones: {zones.length}
              </span>
            </div>
            <SiteCanvas
              frame={snap?.latest_frame ?? null}
              zones={zones}
              height={390}
              drawingMode={drawingMode}
              onAddZone={handleAddZone}
              sourceLabel={
                snap?.source_type === "prerecorded"
                  ? `prerecorded · ${snap.model_version}`
                  : snap?.source_type ?? "simulated"
              }
            />
            {(snap?.video_url || (!snap && selectedScenario === "outdoor-real-v1")) && (
              <div className="rounded-lg overflow-hidden border border-orange-500/35 bg-[#111111]">
                <div className="px-3 py-1.5 bg-[#121212] border-b border-[#282828] flex items-center justify-between text-[10px] mono">
                  <span className="text-[#f05a1f]">REAL ANNOTATED VIDEO · {snap?.model_version ?? "YOLO11n + ByteTrack"}</span>
                  <span className="text-[#a1a1aa]">intel-iot-devkit/sample-videos</span>
                </div>
                <video
                  src={snap?.video_url ?? "/demo/outdoor-real-v1.mp4"}
                  controls
                  muted
                  loop
                  playsInline
                  className="w-full max-h-[340px] bg-black"
                />
              </div>
            )}
            <div>
              <div className="flex items-center justify-between text-[10px] mono text-[#a1a1aa] mb-1.5">
                <span>00:00</span>
                <span>Orange: vehicle · White: person · Amber: unknown gap</span>
                <span>{fmtSeq(totalSlots - 1)}</span>
              </div>
              <div className="flex gap-0.5">
                {Array.from({ length: totalSlots }, (_, seq) => {
                  const f = frameMap.get(seq);
                  const cls = !f
                    ? "bg-[#1f1f1f]"
                    : f.object === "person"
                    ? "bg-[#e5e5e5]"
                    : f.object === "unknown"
                    ? "bg-amber-500/80"
                    : f.object === "empty"
                    ? "bg-[#383838]"
                    : "bg-[#f05a1f]";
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

          {/* Bounded FFmpeg Video Upload */}
          <div className="rounded-xl bg-[#161616] border border-[#282828] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <UploadCloud className="h-5 w-5 text-[#f05a1f]" />
                <div>
                  <div className="text-sm font-medium">Real Video Upload (FFmpeg PTS Pipeline)</div>
                  <div className="text-xs text-[#a1a1aa]">
                    Validates container signature (.mp4/.mov/.webm/.mkv, max 50 MB) and indexes frames in a background thread.
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <select
                  aria-label="Sampling FPS"
                  value={uploadFps}
                  onChange={(e) => setUploadFps(Number(e.target.value) as 1 | 3 | 5)}
                  className="h-8 rounded-md bg-[#121212] border border-[#282828] px-2 text-xs mono"
                >
                  <option value={1}>1 FPS</option>
                  <option value={3}>3 FPS</option>
                  <option value={5}>5 FPS</option>
                </select>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".mp4,.mov,.webm,.mkv"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleVideoUpload(f);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="h-8 px-3 rounded-md bg-[#1f1f1f] border border-orange-500/40 text-[#ffb08f] text-xs font-medium hover:bg-orange-500/15"
                >
                  Upload Clip
                </button>
              </div>
            </div>
            {uploadErr && (
              <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/35 rounded-md px-3 py-2">
                {uploadErr}
              </div>
            )}
            {uploadJob && (
              <div className="rounded-lg bg-[#121212] border border-[#282828] p-3 text-xs mono flex flex-wrap items-center justify-between gap-2">
                <span>
                  {uploadJob.original_name} · <strong className="text-[#f05a1f]">{uploadJob.status.toUpperCase()}</strong> ({uploadJob.phase})
                </span>
                <div className="flex items-center gap-3">
                  <span className="text-[#a1a1aa]">
                    {uploadJob.processed}/{uploadJob.total || "?"} frames · {uploadJob.detector_status}
                  </span>
                  {(uploadJob.status === "queued" || uploadJob.status === "running") && (
                    <button
                      type="button"
                      onClick={async () => {
                        await fetch(`/api/jobs/${encodeURIComponent(uploadJob.id)}/cancel`, {
                          method: "POST",
                          credentials: "same-origin",
                        }).catch(() => undefined);
                        qc.invalidateQueries({ queryKey: ["video-job", uploadJob.id] });
                      }}
                      className="px-2 py-0.5 rounded border border-red-500/40 text-red-300 hover:bg-red-500/15"
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right: Telemetry + Committed Frame Index */}
        <div className="space-y-4">
          <div className="rounded-xl bg-[#161616] border border-[#282828] p-4">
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
                <div key={label} className="rounded-lg bg-[#121212] border border-[#282828] px-3 py-2">
                  <div className="text-[10px] text-[#71717a]">{label}</div>
                  <div className="text-[#f5f5f4] mt-0.5">{val}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl bg-[#161616] border border-[#282828] p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-semibold">Committed Frame Index</h2>
              <select
                aria-label="Filter frames by object"
                value={objectFilter}
                onChange={(e) => setObjectFilter(e.target.value)}
                className="h-7 rounded-md bg-[#121212] border border-[#282828] px-2 text-[11px]"
              >
                <option value="">All</option>
                <option value="person">person</option>
                <option value="car">car</option>
                <option value="truck">truck</option>
                <option value="empty">empty</option>
                <option value="unknown">unknown</option>
              </select>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-[#282828]">
              {frames.length === 0 ? (
                <div className="py-8 text-center text-xs text-[#a1a1aa]">No matching frames committed yet.</div>
              ) : (
                frames
                  .slice()
                  .reverse()
                  .map((f) => (
                    <div key={f.seq} className="py-2 text-xs flex items-start justify-between gap-2">
                      <span className="mono text-[#f05a1f] shrink-0">{fmtSeq(f.seq)}</span>
                      <span className="text-[#d4d4d8] flex-1 leading-snug">{f.description}</span>
                      <span className="mono text-[10px] text-[#a1a1aa] shrink-0">{f.zone}</span>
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
