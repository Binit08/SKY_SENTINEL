"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pause, PenTool, Play, RotateCcw, UploadCloud } from "lucide-react";
import Link from "next/link";
import { useRef, useState, useEffect } from "react";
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
  const [inspectedSeq, setInspectedSeq] = useState<number | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastSyncedCursorRef = useRef<number>(-1);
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
        mission_id: string | null;
        run_id: string | null;
        video_url: string | null;
        class_totals?: Record<string, number>;
      };
    },
    enabled: !!uploadJobId,
    refetchInterval: (q) =>
      q.state.data && (q.state.data.status === "queued" || q.state.data.status === "running")
        ? 800
        : false,
  });

  // Automatically load completed uploaded mission into the active workspace
  useEffect(() => {
    if (uploadJob?.status === "complete" && uploadJob.mission_id && uploadJob.run_id) {
      setActive(uploadJob.mission_id, uploadJob.run_id);
      setInspectedSeq(null);
      qc.invalidateQueries({ queryKey: ["missions"] });
      qc.invalidateQueries({ queryKey: ["snapshot", uploadJob.run_id] });
    }
  }, [uploadJob?.status, uploadJob?.mission_id, uploadJob?.run_id, qc, setActive]);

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

  const { data: frames = [], isLoading: framesLoading } = useQuery({
    queryKey: ["frames", activeRunId, objectFilter],
    queryFn: () => skyApi.runFrames(activeRunId!, { object: objectFilter || undefined, limit: 200 }),
    enabled: !!activeRunId,
    refetchInterval: snap?.status === "running" ? 1000 : 5000,
  });

  // Always fetch unfiltered frames for the timeline strip so all states remain visible
  const { data: allFrames = [] } = useQuery({
    queryKey: ["frames-all", activeRunId],
    queryFn: () => skyApi.runFrames(activeRunId!, { limit: 200 }),
    enabled: !!activeRunId,
    refetchInterval: snap?.status === "running" ? 1000 : 5000,
  });

  const selectFrame = (seq: number) => {
    setInspectedSeq(seq);
    const vid = videoRef.current;
    if (vid) {
      const f = allFrames.find((x) => x.seq === seq);
      const tSec = f ? (f.pts_ms ?? f.seq * 1000) / 1000 : seq;
      if (Math.abs(vid.currentTime - tSec) > 0.25) {
        try {
          vid.currentTime = tSec;
        } catch {
          // ignore if metadata not ready
        }
      }
    }
  };

  const syncFromVideo = () => {
    const vid = videoRef.current;
    if (!vid || allFrames.length === 0) return;
    const tMs = vid.currentTime * 1000;
    let best = allFrames[0].seq;
    for (const f of allFrames) {
      if ((f.pts_ms ?? f.seq * 1000) <= tMs + 250) best = f.seq;
      else break;
    }
    setInspectedSeq(best);
  };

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
      setInspectedSeq(null);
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
      if (actionIsResume(data.status)) setInspectedSeq(null);
      qc.setQueryData(["snapshot", data.run_id], data);
      qc.invalidateQueries({ queryKey: ["frames", data.run_id] });
      qc.invalidateQueries({ queryKey: ["frames-all", data.run_id] });
    },
  });

  // Keep the committed frame index aligned with the snapshot cursor across pause/complete boundaries (once per cursor step)
  useEffect(() => {
    if (!activeRunId || snap?.cursor == null || snap.cursor < 0) return;
    if (lastSyncedCursorRef.current === snap.cursor) return;
    lastSyncedCursorRef.current = snap.cursor;
    const latestIndexed = allFrames.reduce((m, f) => (f.seq > m ? f.seq : m), -1);
    if (latestIndexed < snap.cursor) {
      qc.invalidateQueries({ queryKey: ["frames", activeRunId] });
      qc.invalidateQueries({ queryKey: ["frames-all", activeRunId] });
    }
  }, [activeRunId, snap?.cursor, snap?.status, allFrames, qc]);

  const actionIsResume = (st: string) => st === "running";

  const handleAddZone = (z: ZoneConfig) => {
    setCustomZones([...(customZones ?? defaultZones), z]);
    setDrawingMode(false);
  };

  const totalSlots = snap?.total_frames ?? (selectedScenario === "outdoor-real-v1" ? 54 : selectedScenario === "night-yard-v1" ? 40 : 25);
  const frameMap = new Map(allFrames.map((f) => [f.seq, f]));
  const activeFrame =
    inspectedSeq !== null
      ? frameMap.get(inspectedSeq) ?? snap?.latest_frame ?? null
      : snap?.latest_frame ?? null;
  const playheadSeq = activeFrame?.seq ?? null;
  const dropdownMismatch = !!snap?.scenario && snap.scenario !== selectedScenario;
  const isClearEndFrame =
    activeFrame?.object === "empty" && snap?.status === "complete" && inspectedSeq === null;
  const tel = snap?.latest_telemetry;
  const batteryText =
    activeFrame?.battery_pct != null
      ? `${activeFrame.battery_pct.toFixed(1)}%`
      : tel?.battery_pct != null
      ? `${tel.battery_pct.toFixed(1)}%`
      : snap?.source_type === "prerecorded"
      ? "N/A (fixed cam)"
      : "N/A (not simulated)";
  const headingText =
    activeFrame?.heading_deg != null
      ? `${activeFrame.heading_deg.toFixed(0)}°`
      : tel?.heading_deg != null
      ? `${tel.heading_deg.toFixed(0)}°`
      : "N/A";
  const speedText =
    activeFrame?.speed_mps != null
      ? `${activeFrame.speed_mps.toFixed(1)} m/s`
      : tel?.speed_mps != null
      ? `${tel.speed_mps.toFixed(1)} m/s`
      : "N/A";
  const trackText =
    activeFrame?.raw_id != null
      ? `#${activeFrame.raw_id}`
      : activeFrame?.object === "empty"
      ? "None (clear)"
      : "—";

  return (
    <div className="space-y-4 max-w-[1440px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Monitoring</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Scenario to launch"
            value={selectedScenario}
            onChange={(e) => setScenario(e.target.value as "north-gate-v1" | "night-yard-v1" | "outdoor-real-v1")}
            className="h-9 bg-[#161616] border border-[#282828] px-3 text-xs text-[#f5f5f4] focus:outline-none focus:border-[#f05a1f]"
          >
            <option value="outdoor-real-v1">outdoor-real-v1 (54s · Real YOLO11n)</option>
            <option value="night-yard-v1">night-yard-v1 (40s · Simulated)</option>
            <option value="north-gate-v1">north-gate-v1 (25s · Simulated)</option>
          </select>
          <button
            type="button"
            onClick={() => startNew.mutate()}
            disabled={startNew.isPending}
            className="h-9 px-4 bg-[#f05a1f] hover:bg-[#ff6a2e] text-[#111111] mono text-[11px] uppercase tracking-[0.12em] font-medium flex items-center gap-1.5"
          >
            <Play className="h-3.5 w-3.5" />
            {dropdownMismatch ? "Switch & Launch" : "New Patrol"}
          </button>
          {snap?.status === "running" && (
            <button
              type="button"
              onClick={() => ctrl.mutate("pause")}
              className="h-9 px-3 bg-[#1f1f1f] border border-[#282828] text-xs flex items-center gap-1.5"
            >
              <Pause className="h-3.5 w-3.5" /> Pause
            </button>
          )}
          {(snap?.status === "paused" || snap?.status === "interrupted") && (
            <button
              type="button"
              onClick={() => ctrl.mutate("resume")}
              className="h-9 px-3 bg-[#1f1f1f] border border-emerald-500/40 text-emerald-300 text-xs flex items-center gap-1.5"
            >
              <Play className="h-3.5 w-3.5" /> Resume
            </button>
          )}
          <button
            type="button"
            onClick={() => setDrawingMode((v) => !v)}
            className={`h-9 px-3 border text-xs flex items-center gap-1.5 ${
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
              className="h-9 px-2.5 border border-[#282828] text-[#a1a1aa] hover:text-white text-xs flex items-center gap-1"
              title="Reset custom zones"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Reset Zones
            </button>
          )}
        </div>
      </div>

      {dropdownMismatch && (
        <div className="border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
          Feed currently shows <strong className="mono">{snap?.scenario}</strong>. Click{" "}
          <strong>Switch &amp; Launch</strong> to start <strong className="mono">{selectedScenario}</strong>.
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        {/* Left: Spatial Viewport + Interactive Playhead Timeline + Upload */}
        <div className="xl:col-span-2 space-y-3">
          <div className="bg-[#161616] border border-[#282828] p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="mono text-lg font-semibold tabular-nums">{fmtSeq(playheadSeq ?? 0)}</span>
                <span className={`mono text-[10px] uppercase px-2 py-0.5 border ${statusClass(inspectedSeq !== null ? "paused" : snap?.status ?? "ready")}`}>
                  {inspectedSeq !== null ? "INSPECTING" : (snap?.status ?? "READY")}
                </span>
                {inspectedSeq !== null && (
                  <button
                    type="button"
                    onClick={() => setInspectedSeq(null)}
                    className="mono text-[10px] text-[#f05a1f] hover:underline"
                  >
                    Return to live end
                  </button>
                )}
              </div>
              <span className="mono text-[10px] text-[#a1a1aa]">
                {zones.length} zones configured · {activeFrame?.detections?.length ?? (activeFrame && activeFrame.object !== "empty" && activeFrame.object !== "unknown" ? 1 : 0)} active object(s)
              </span>
            </div>

            {isClearEndFrame && (
              <div className="text-[11px] text-[#a1a1aa] bg-[#121212] border border-[#282828] px-3 py-1.5">
                End of run (<span className="mono text-[#f5f5f4]">{fmtSeq(activeFrame?.seq)}</span>): scene is clear.{" "}
                <strong className="text-[#f05a1f]">Click any colored bar below</strong> to inspect bounding boxes &amp; track IDs on earlier frames.
              </div>
            )}

            <div className={`grid gap-3 ${snap?.video_url ? "grid-cols-1 lg:grid-cols-2" : "grid-cols-1"}`}>
              <SiteCanvas
                frame={activeFrame}
                zones={zones}
                height={280}
                drawingMode={drawingMode}
                onAddZone={handleAddZone}
                sourceLabel={
                  snap?.source_type === "prerecorded"
                    ? `prerecorded · ${snap.model_version}`
                    : snap?.source_type ?? "simulated"
                }
              />
              {snap?.video_url && (
                <div className="overflow-hidden border border-orange-500/35 bg-black flex flex-col">
                  <div className="px-2.5 py-1 bg-[#121212] border-b border-[#282828] flex items-center justify-between text-[11px] mono">
                    <span className="text-[#f05a1f]">REAL VIDEO · {snap.model_version}</span>
                    <span className="text-[#b4b4bc]">Synced · 1 frame per second</span>
                  </div>
                  <video
                    ref={videoRef}
                    src={snap.video_url}
                    controls
                    muted
                    loop
                    playsInline
                    onSeeked={syncFromVideo}
                    onTimeUpdate={syncFromVideo}
                    onLoadedMetadata={() => {
                      if (videoRef.current && inspectedSeq !== null) {
                        const f = allFrames.find((x) => x.seq === inspectedSeq);
                        videoRef.current.currentTime = f ? (f.pts_ms ?? f.seq * 1000) / 1000 : inspectedSeq;
                      }
                    }}
                    className="w-full h-[254px] object-contain bg-black"
                  />
                </div>
              )}
            </div>

            {/* Interactive Timeline Strip with Active Playhead */}
            <div className="pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] mono text-[#b4b4bc] mb-1.5">
                <span>00:00</span>
                <span className="flex flex-wrap items-center gap-2.5">
                  <span className="inline-flex items-center gap-1"><i className="w-2 h-2 bg-[#f05a1f] inline-block" /> Vehicle</span>
                  <span className="inline-flex items-center gap-1"><i className="w-2 h-2 bg-[#e5e5e5] inline-block" /> Person</span>
                  <span className="inline-flex items-center gap-1"><i className="w-2 h-2 bg-amber-500/80 inline-block" /> Unknown gap</span>
                  <span className="inline-flex items-center gap-1"><i className="w-2 h-2 bg-[#383838] inline-block" /> Clear / empty</span>
                  <span className="inline-flex items-center gap-1"><i className="w-2 h-2 bg-[#1f1f1f] border border-[#333] inline-block" /> Pending</span>
                </span>
                <span>{fmtSeq(totalSlots - 1)}</span>
              </div>
              <div className="flex gap-0.5 items-center py-1">
                {Array.from({ length: totalSlots }, (_, seq) => {
                  const f = frameMap.get(seq);
                  const isPlayhead = playheadSeq === seq;
                  const cls = !f
                    ? "bg-[#1f1f1f]"
                    : f.object === "person"
                    ? "bg-[#e5e5e5]"
                    : f.object === "unknown"
                    ? "bg-amber-500/85"
                    : f.object === "empty"
                    ? "bg-[#383838]"
                    : "bg-[#f05a1f]";
                  return (
                    <button
                      key={seq}
                      type="button"
                      disabled={!f}
                      onClick={() => f && selectFrame(seq)}
                      title={`${fmtSeq(seq)} · ${f?.object ?? "pending"}${f?.raw_id != null ? ` (#${f.raw_id})` : ""}`}
                      className={`h-6 flex-1 min-w-[4px] transition-transform cursor-pointer disabled:cursor-default ${cls} ${
                        isPlayhead
                          ? "ring-2 ring-[#f05a1f] ring-offset-1 ring-offset-[#161616] scale-y-125 z-10"
                          : "hover:opacity-85"
                      }`}
                    />
                  );
                })}
              </div>
            </div>
          </div>

          {/* Operator-Friendly Video Upload Panel */}
          <div className="bg-[#161616] border border-[#282828] p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <UploadCloud className="h-5 w-5 text-[#f05a1f] shrink-0" />
                <div>
                  <div className="text-sm font-medium">Upload Security Clip</div>
                  <div className="text-xs text-[#a1a1aa]">
                    Upload <span className="mono">.mp4, .mov, .webm, or .mkv</span> footage (up to 50 MB) to extract frames for review.
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <select
                  aria-label="Sampling FPS"
                  value={uploadFps}
                  onChange={(e) => setUploadFps(Number(e.target.value) as 1 | 3 | 5)}
                  className="h-8 bg-[#121212] border border-[#282828] px-2 text-xs mono"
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
                  className="h-8 px-3 bg-[#1f1f1f] border border-orange-500/45 text-[#ffb08f] text-xs font-medium hover:bg-orange-500/15"
                >
                  Upload Clip
                </button>
              </div>
            </div>
            {uploadErr && (
              <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/35 px-3 py-2">
                {uploadErr}
              </div>
            )}
            {uploadJob && (
              <div className="bg-[#121212] border border-[#282828] p-3 text-xs space-y-2">
                <div className="mono flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {uploadJob.original_name} ·{" "}
                    <strong className="text-[#f05a1f]">{uploadJob.status.toUpperCase()}</strong> ({uploadJob.phase})
                  </span>
                  <div className="flex items-center gap-3">
                    <span className="text-[#a1a1aa] tabular-nums">
                      {uploadJob.processed}/{uploadJob.total || "?"}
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
                        className="px-2 py-0.5 border border-red-500/40 text-red-300 hover:bg-red-500/15"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
                {(uploadJob.status === "queued" || uploadJob.status === "running") && uploadJob.total > 0 && (
                  <div className="h-1.5 bg-[#1f1f1f] overflow-hidden">
                    <div
                      className="h-full bg-[#f05a1f] transition-all"
                      style={{ width: `${Math.min(100, Math.round((uploadJob.processed / uploadJob.total) * 100))}%` }}
                    />
                  </div>
                )}
                {uploadJob.error && (
                  <div className="text-red-300">{uploadJob.error}</div>
                )}
                {uploadJob.status === "complete" && uploadJob.run_id && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#282828]">
                    <span className="mono text-[11px] text-[#a1a1aa]">
                      {uploadJob.class_totals && Object.keys(uploadJob.class_totals).length > 0
                        ? `Detected: ${Object.entries(uploadJob.class_totals).map(([k, v]) => `${v} ${k}`).join(", ")}`
                        : "Processed — no supported objects detected"}
                    </span>
                    <div className="flex items-center gap-2">
                      <Link
                        href="/dashboard"
                        className="mono text-[10px] uppercase tracking-[0.12em] px-2.5 py-1 bg-[#f05a1f] text-[#111111] font-medium"
                      >
                        Open Dashboard →
                      </Link>
                      <Link
                        href="/analyst"
                        className="mono text-[10px] uppercase tracking-[0.12em] px-2.5 py-1 border border-[#333333] text-[#f5f5f4] hover:border-[#f05a1f]"
                      >
                        Ask AI
                      </Link>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Right: Compact Telemetry + Committed Frame Index */}
        <div className="space-y-3">
          <div className="bg-[#161616] border border-[#282828] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">Telemetry Readout</h2>
              <span className="mono text-[10px] text-[#a1a1aa]">
                t={fmtSeq(playheadSeq ?? 0)}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs mono">
              {[
                ["ALTITUDE", activeFrame ? `${activeFrame.altitude_m} m` : "—"],
                ["BATTERY", batteryText],
                ["HEADING", headingText],
                ["SPEED", speedText],
                ["ZONE", activeFrame?.zone ?? "—"],
                ["TRACK ID", trackText],
              ].map(([label, val]) => (
                <div key={label} className="bg-[#121212] border border-[#282828] px-2.5 py-2">
                  <div className="text-[10px] text-[#a1a1aa]">{label}</div>
                  <div className={`mt-0.5 truncate ${val.startsWith("N/A") || val.startsWith("None") ? "text-[#71717a]" : "text-[#f5f5f4]"}`}>
                    {val}
                  </div>
                </div>
              ))}
            </div>
            {tel?.battery_pct == null && snap?.scenario === "north-gate-v1" && (
              <p className="text-[11px] text-[#71717a]">
                north-gate-v1 tracks altitude and zone only. Switch to{" "}
                <span className="mono text-[#a1a1aa]">night-yard-v1</span> for full battery, heading, and speed telemetry.
              </p>
            )}
          </div>

          <div className="bg-[#161616] border border-[#282828] p-3.5">
            <div className="flex items-center justify-between mb-2.5">
              <h2 className="text-sm font-semibold">Frame Index</h2>
              <select
                aria-label="Filter frames by object"
                value={objectFilter}
                onChange={(e) => setObjectFilter(e.target.value)}
                className="h-7 bg-[#121212] border border-[#282828] px-2 text-[11px]"
              >
                <option value="">All</option>
                <option value="person">person</option>
                <option value="car">car</option>
                <option value="truck">truck</option>
                <option value="bicycle">bicycle</option>
                <option value="motorcycle">motorcycle</option>
                <option value="empty">empty</option>
                <option value="unknown">unknown</option>
              </select>
            </div>
            <div className="max-h-[280px] overflow-y-auto divide-y divide-[#282828]">
              {framesLoading && !!activeRunId ? (
                <div className="py-8 text-center text-xs text-[#b4b4bc]">Loading frames…</div>
              ) : frames.length === 0 ? (
                <div className="py-8 text-center text-xs text-[#b4b4bc]">No matching frames committed yet.</div>
              ) : (
                frames
                  .slice()
                  .reverse()
                  .map((f) => (
                    <button
                      key={f.seq}
                      type="button"
                      onClick={() => selectFrame(f.seq)}
                      className={`w-full text-left py-2 px-1.5 text-xs flex items-start justify-between gap-2 transition-colors ${
                        playheadSeq === f.seq ? "bg-orange-500/10" : "hover:bg-[#1f1f1f]"
                      }`}
                    >
                      <span className="mono text-[#f05a1f] shrink-0">{fmtSeq(f.seq)}</span>
                      <span className="text-[#d4d4d8] flex-1 leading-snug">{f.description}</span>
                      <span className="mono text-[11px] text-[#b4b4bc] shrink-0">{f.zone}</span>
                    </button>
                  ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
