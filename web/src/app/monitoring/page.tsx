"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pause, PenTool, Play, RotateCcw } from "lucide-react";
import { useRef, useState, useEffect } from "react";
import { SiteCanvas } from "@/components/site-canvas";
import { cleanObservation, fmtSeq, scenarioDisplayName, skyApi, statusClass, zoneLabel } from "@/lib/api";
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
  const [videoTimeS, setVideoTimeS] = useState<number>(0);
  const [videoPlaying, setVideoPlaying] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const programmaticSeekRef = useRef(false);
  const lastSyncedCursorRef = useRef<number>(-1);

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
    if (programmaticSeekRef.current) {
      programmaticSeekRef.current = false;
      return;
    }
    const vid = videoRef.current;
    if (!vid || allFrames.length === 0) return;
    setVideoTimeS(vid.currentTime);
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
  // Prefer user-drawn customZones immediately so saved zones are visibly displayed right away
  const zones = customZones ?? snap?.zones ?? defaultZones;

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

  const selectedMeta = scenarios?.find((s) => s.name === selectedScenario);
  const totalSlots = snap?.total_frames ?? selectedMeta?.duration_s ?? 25;
  const frameMap = new Map(allFrames.map((f) => [f.seq, f]));
  const activeFrame =
    inspectedSeq !== null
      ? frameMap.get(inspectedSeq) ?? snap?.latest_frame ?? null
      : snap?.latest_frame ?? null;
  const playheadSeq = activeFrame?.seq ?? null;

  // Automatically follow the analysis position when not manually inspecting and video isn't actively playing
  useEffect(() => {
    if (inspectedSeq !== null || videoPlaying || playheadSeq === null) return;
    const vid = videoRef.current;
    if (!vid || !vid.paused) return;
    const targetF = frameMap.get(playheadSeq);
    const targetSec = targetF ? (targetF.pts_ms ?? targetF.seq * 1000) / 1000 : playheadSeq;
    if (Math.abs(vid.currentTime - targetSec) > 0.35) {
      try {
        programmaticSeekRef.current = true;
        vid.currentTime = targetSec;
        setVideoTimeS(targetSec);
      } catch {
        programmaticSeekRef.current = false;
      }
    }
  }, [inspectedSeq, playheadSeq, videoPlaying]); // eslint-disable-line react-hooks/exhaustive-deps

  const videoAligned = playheadSeq !== null && Math.abs(videoTimeS - playheadSeq) <= 1.25;
  const videoStatusText =
    inspectedSeq !== null
      ? `Manual inspection · ${fmtSeq(playheadSeq ?? 0)}`
      : videoAligned
      ? "Following analysis · 1 frame/s"
      : `Video at ${fmtSeq(Math.floor(videoTimeS))} · Analysis at ${fmtSeq(playheadSeq ?? 0)}`;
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
            onChange={(e) => setScenario(e.target.value)}
            className="h-9 bg-[#161616] border border-[#282828] px-3 text-xs text-[#f5f5f4] focus:outline-none focus:border-[#f05a1f]"
          >
            {scenarios && scenarios.length > 0 ? (
              [...scenarios]
                .sort((a, b) => (a.source_type === b.source_type ? a.name.localeCompare(b.name) : a.source_type === "prerecorded" ? -1 : 1))
                .map((s) => (
                  <option key={s.name} value={s.name}>
                    {scenarioDisplayName(s.name, s.title)} ({s.duration_s}s · {s.source_type === "prerecorded" ? "Recorded footage" : "Simulated"})
                  </option>
                ))
            ) : (
              <option value={selectedScenario}>{scenarioDisplayName(selectedScenario)}</option>
            )}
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
          Feed currently shows <strong>{scenarioDisplayName(snap?.scenario ?? "")}</strong>. Click{" "}
          <strong>Switch &amp; Launch</strong> to open <strong>{scenarioDisplayName(selectedScenario, selectedMeta?.title)}</strong>.
        </div>
      )}

      {customZones && (
        <div className="border border-orange-500/35 bg-orange-500/10 px-3.5 py-2 text-xs text-[#ffd4c2] flex flex-wrap items-center justify-between gap-2">
          <span>
            Custom zone saved ({customZones.length} zones shown). Existing recorded alerts are unchanged — click{" "}
            <strong>New Patrol</strong> to analyze with the updated zones.
          </span>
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
              <div className="text-[11px] text-[#b4b4bc] bg-[#121212] border border-[#282828] px-3 py-1.5">
                <strong className="text-[#f05a1f]">Select a time below</strong> to review earlier detections.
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
                    ? "Recorded footage"
                    : snap?.source_type === "runtime"
                    ? "Uploaded video"
                    : "Simulated patrol"
                }
              />
              {snap?.video_url && (
                <div className="overflow-hidden border border-orange-500/35 bg-black flex flex-col">
                  <div className="px-2.5 py-1 bg-[#121212] border-b border-[#282828] flex items-center justify-between text-[11px] mono">
                    <span className="text-[#f05a1f]">Recorded Footage</span>
                    <span className={videoAligned || inspectedSeq !== null ? "text-[#b4b4bc]" : "text-amber-300"}>
                      {videoStatusText}
                    </span>
                  </div>
                  <video
                    ref={videoRef}
                    src={snap.video_url}
                    controls
                    muted
                    loop
                    playsInline
                    onPlay={() => setVideoPlaying(true)}
                    onPause={() => setVideoPlaying(false)}
                    onSeeked={syncFromVideo}
                    onTimeUpdate={() => {
                      const vid = videoRef.current;
                      if (!vid) return;
                      setVideoTimeS(vid.currentTime);
                      if (!vid.paused) syncFromVideo();
                    }}
                    onLoadedMetadata={() => {
                      if (videoRef.current && playheadSeq !== null) {
                        const f = allFrames.find((x) => x.seq === playheadSeq);
                        const sec = f ? (f.pts_ms ?? f.seq * 1000) / 1000 : playheadSeq;
                        programmaticSeekRef.current = true;
                        videoRef.current.currentTime = sec;
                        setVideoTimeS(sec);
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
                  <span className="inline-flex items-center gap-1" title="Sample unavailable due to missing footage or signal loss"><i className="w-2 h-2 bg-amber-500/80 inline-block" /> Unavailable sample</span>
                  <span className="inline-flex items-center gap-1" title="No monitored objects (person, car, truck, bus, motorcycle, bicycle) detected"><i className="w-2 h-2 bg-[#383838] inline-block" /> No monitored objects</span>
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
        </div>

        {/* Right: Compact Telemetry + Committed Frame Index */}
        <div className="space-y-3">
          <div className="bg-[#161616] border border-[#282828] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">{snap?.source_type === "prerecorded" ? "Sample Details" : "Telemetry Readout"}</h2>
              <span className="mono text-[11px] text-[#b4b4bc]">
                {fmtSeq(playheadSeq ?? 0)}
              </span>
            </div>
            <div className="text-xs text-[#f5f5f4]">
              {activeFrame ? cleanObservation(activeFrame.description, activeFrame.zone) : "Select a recording or patrol."}
            </div>
            <div className="text-[11px] text-[#b4b4bc]">
              Monitored objects: person, car, truck, bus, motorcycle, bicycle.
            </div>
            <details className="text-[11px] text-[#b4b4bc] pt-1">
              <summary className="cursor-pointer text-[#8e8e98] hover:text-[#f5f5f4] select-none">
                Technical details
              </summary>
              {snap?.source_type === "prerecorded" ? (
                <div className="text-[11px] text-[#b4b4bc] mt-2 space-y-1">
                  <div>Drone telemetry not applicable (fixed camera).</div>
                  <div className="mono text-[#8e8e98]">
                    Zone: {activeFrame?.zone ? zoneLabel(activeFrame.zone) : "—"} · Track: {trackText}
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2 text-xs mono mt-2">
                  {[
                    ["ALTITUDE", activeFrame ? `${activeFrame.altitude_m} m` : "—"],
                    ["BATTERY", batteryText],
                    ["HEADING", headingText],
                    ["SPEED", speedText],
                    ["ZONE", activeFrame?.zone ? zoneLabel(activeFrame.zone) : "—"],
                    ["TRACK ID", trackText],
                  ].map(([label, val]) => (
                    <div key={label} className="bg-[#121212] border border-[#282828] px-2.5 py-2">
                      <div className="text-[11px] text-[#b4b4bc]">{label}</div>
                      <div className={`mt-0.5 truncate ${val.startsWith("N/A") || val.startsWith("None") ? "text-[#8e8e98]" : "text-[#f5f5f4]"}`}>
                        {val}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {snap?.model_version && (
                <div className="mono text-[11px] text-[#8e8e98] mt-2">
                  Detector: {snap.model_version} · Source: {snap.source_type}
                </div>
              )}
            </details>
          </div>

          <div className="bg-[#161616] border border-[#282828] p-3.5">
            <div className="flex items-center justify-between mb-2.5">
              <h2 className="text-sm font-semibold">Timeline Samples</h2>
              <select
                aria-label="Filter samples by object"
                value={objectFilter}
                onChange={(e) => setObjectFilter(e.target.value)}
                className="h-7 bg-[#121212] border border-[#282828] px-2 text-[11px]"
              >
                <option value="">All</option>
                <option value="person">Person</option>
                <option value="car">Car</option>
                <option value="truck">Truck</option>
                <option value="bicycle">Bicycle</option>
                <option value="motorcycle">Motorcycle</option>
                <option value="empty">No monitored objects</option>
                <option value="unknown">Unavailable</option>
              </select>
            </div>
            <div className="max-h-[280px] overflow-y-auto divide-y divide-[#282828]">
              {framesLoading && !!activeRunId ? (
                <div className="py-8 text-center text-xs text-[#b4b4bc]">Loading samples…</div>
              ) : frames.length === 0 ? (
                <div className="py-8 text-center text-xs text-[#b4b4bc]">No matching samples found.</div>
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
                      <span className="text-[#d4d4d8] flex-1 leading-snug">{cleanObservation(f.description, f.zone)}</span>
                      <span className="text-[11px] text-[#b4b4bc] shrink-0">{zoneLabel(f.zone)}</span>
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
