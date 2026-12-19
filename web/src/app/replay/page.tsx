"use client";

import { useQuery } from "@tanstack/react-query";
import { Pause, Play, SkipBack, SkipForward } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { SiteCanvas } from "@/components/site-canvas";
import { cleanObservation, fmtSeq, ruleLabel, severityClass, skyApi, zoneLabel } from "@/lib/api";
import { useOpsStore } from "@/lib/store";

function ReplayInner() {
  const search = useSearchParams();
  const { activeRunId } = useOpsStore();
  const runId = search.get("run") || activeRunId;
  const targetSeqParam = search.get("seq");
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const syncingFromVideoRef = useRef(false);
  const [cursor, setCursor] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [videoSeeking, setVideoSeeking] = useState(false);
  const [appliedDeepLink, setAppliedDeepLink] = useState<string | null>(null);

  const { data: snap } = useQuery({
    queryKey: ["snapshot", runId],
    queryFn: () => skyApi.runSnapshot(runId!),
    enabled: !!runId,
  });

  const { data: frames = [] } = useQuery({
    queryKey: ["replay-frames", runId],
    queryFn: () => skyApi.runFrames(runId!, { limit: 500 }),
    enabled: !!runId,
  });

  const maxIdx = Math.max(0, frames.length - 1);
  const hasVideo = Boolean(snap?.video_url);

  const seekBoth = useCallback(
    (nextIdx: number) => {
      const clamped = Math.max(0, Math.min(maxIdx, nextIdx));
      setCursor(clamped);
      const vid = videoRef.current;
      const targetFrame = frames[clamped];
      if (vid && targetFrame && !syncingFromVideoRef.current) {
        const targetTime = (targetFrame.pts_ms ?? targetFrame.seq * 1000) / 1000;
        if (Math.abs(vid.currentTime - targetTime) > 0.25) {
          try {
            vid.currentTime = targetTime;
          } catch {
            // Video metadata not ready yet; will sync on loadedmetadata
          }
        }
      }
    },
    [frames, maxIdx]
  );

  // Reset cursor when switching runs
  useEffect(() => {
    setPlaying(false);
    setCursor(0);
    setAppliedDeepLink(null);
    if (videoRef.current) {
      videoRef.current.pause();
      try {
        videoRef.current.currentTime = 0;
      } catch {
        // ignore if unloaded
      }
    }
  }, [runId]);

  // Honor ?seq=N citation deep-links once frames are loaded
  useEffect(() => {
    if (!targetSeqParam || frames.length === 0) return;
    const linkKey = `${activeRunId}:${targetSeqParam}`;
    if (appliedDeepLink === linkKey) return;
    const wantedSeq = Number(targetSeqParam);
    if (!Number.isFinite(wantedSeq)) return;
    const idx = frames.findIndex((f) => f.seq === wantedSeq);
    if (idx >= 0) {
      setPlaying(false);
      seekBoth(idx);
      setAppliedDeepLink(linkKey);
    }
  }, [targetSeqParam, frames, activeRunId, appliedDeepLink, seekBoth]);

  // Timer playback only when there is no real <video> element driving the clock
  useEffect(() => {
    if (hasVideo || !playing || frames.length === 0) return;
    const t = setInterval(() => {
      setCursor((c) => {
        if (c >= maxIdx) {
          setPlaying(false);
          return maxIdx;
        }
        return c + 1;
      });
    }, 650);
    return () => clearInterval(t);
  }, [hasVideo, playing, frames.length, maxIdx]);

  const handleVideoTimeSync = useCallback(() => {
    const vid = videoRef.current;
    if (!vid || frames.length === 0) return;
    const tMs = vid.currentTime * 1000;
    // Find nearest 1 Hz indexed sample at or just before current video time
    let bestIdx = 0;
    for (let i = 0; i < frames.length; i++) {
      const fMs = frames[i].pts_ms ?? frames[i].seq * 1000;
      if (fMs <= tMs + 250) bestIdx = i;
      else break;
    }
    syncingFromVideoRef.current = true;
    setCursor(bestIdx);
    syncingFromVideoRef.current = false;
  }, [frames]);

  const togglePlay = () => {
    const vid = videoRef.current;
    if (hasVideo && vid) {
      if (vid.paused) {
        vid.play().catch(() => undefined);
        setPlaying(true);
      } else {
        vid.pause();
        setPlaying(false);
      }
      return;
    }
    setPlaying((p) => !p);
  };

  const currentFrame = frames[cursor] ?? null;
  const incidentsAtCursor = (snap?.incidents ?? []).filter(
    (i) => currentFrame && currentFrame.seq >= i.start_seq && (i.end_seq === null || currentFrame.seq <= i.end_seq)
  );

  if (!runId) {
    return (
      <div className="max-w-[1200px] mx-auto bg-[#161616] border border-dashed border-[#282828] p-12 text-center text-sm text-[#a1a1aa]">
        No mission run recorded yet. Launch a patrol from{" "}
        <Link href="/dashboard" className="text-[#f05a1f] hover:underline">
          Dashboard
        </Link>{" "}
        to scrub historical evidence.
      </div>
    );
  }

  return (
    <div className="space-y-4 max-w-[1360px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold tracking-tight">Replay</h1>
        <span className="mono text-[11px] text-[#b4b4bc]">
          {hasVideo ? "Video & overlay synced" : "One-second samples"}
        </span>
      </div>

      <div className="bg-[#161616] border border-[#282828] p-4 space-y-4">
        <div className={`grid gap-4 ${hasVideo ? "grid-cols-1 lg:grid-cols-2" : "grid-cols-1"}`}>
          <SiteCanvas
            frame={currentFrame}
            zones={snap?.zones ?? []}
            height={340}
            sourceLabel={
              snap?.source_type === "prerecorded"
                ? "Recorded footage"
                : snap?.source_type === "runtime"
                ? "Uploaded video"
                : "Simulated patrol"
            }
          />
          {hasVideo && (
            <div className="overflow-hidden border border-orange-500/35 bg-black flex flex-col">
              <div className="px-3 py-1.5 bg-[#121212] border-b border-[#282828] flex items-center justify-between text-[11px] mono">
                <span className="text-[#f05a1f]">Recording</span>
                <span className={videoSeeking ? "text-amber-300" : "text-[#b4b4bc]"}>
                  {videoSeeking ? `Seeking to ${fmtSeq(currentFrame?.seq ?? 0)}…` : "Overlay sampled 1 frame/s"}
                </span>
              </div>
              <video
                ref={videoRef}
                src={snap?.video_url ?? undefined}
                controls
                muted
                playsInline
                onSeeking={() => setVideoSeeking(true)}
                onTimeUpdate={handleVideoTimeSync}
                onSeeked={() => {
                  setVideoSeeking(false);
                  handleVideoTimeSync();
                }}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onEnded={() => setPlaying(false)}
                onLoadedMetadata={() => {
                  const targetFrame = frames[cursor];
                  if (videoRef.current && targetFrame) {
                    videoRef.current.currentTime = (targetFrame.pts_ms ?? targetFrame.seq * 1000) / 1000;
                  }
                }}
                className="w-full h-[306px] object-contain bg-black"
              />
            </div>
          )}
        </div>

        {/* Transport & Scrubber */}
        <div className="space-y-3">
          <input
            type="range"
            min={0}
            max={maxIdx}
            value={Math.min(cursor, maxIdx)}
            onChange={(e) => {
              if (videoRef.current && !videoRef.current.paused) {
                videoRef.current.pause();
              }
              setPlaying(false);
              seekBoth(Number(e.target.value));
            }}
            aria-label="Replay frame scrubber"
            className="w-full accent-[#f05a1f]"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (videoRef.current) videoRef.current.pause();
                  setPlaying(false);
                  seekBoth(cursor - 1);
                }}
                className="h-9 w-9 bg-[#1f1f1f] border border-[#282828] flex items-center justify-center"
                aria-label="Previous sample"
              >
                <SkipBack className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={togglePlay}
                disabled={frames.length === 0}
                className="h-9 px-4 bg-[#f05a1f] text-[#111111] text-xs font-semibold flex items-center gap-1.5"
              >
                {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                {playing ? "Pause" : "Play"}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (videoRef.current) videoRef.current.pause();
                  setPlaying(false);
                  seekBoth(cursor + 1);
                }}
                className="h-9 w-9 bg-[#1f1f1f] border border-[#282828] flex items-center justify-center"
                aria-label="Next sample"
              >
                <SkipForward className="h-4 w-4" />
              </button>
            </div>
            <div className="mono text-xs text-[#b4b4bc] tabular-nums">
              One-second sample <span className="text-[#f5f5f4]">{cursor + 1}</span> of {frames.length || 0} ·{" "}
              <span className="text-[#f05a1f]">{fmtSeq(currentFrame?.seq ?? 0)}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-[#161616] border border-[#282828] p-4 space-y-2">
          <h2 className="text-sm font-semibold">Sample Details</h2>
          {currentFrame ? (
            <div className="text-xs space-y-2">
              <div className="text-[#f5f5f4]">
                {currentFrame.object === "empty"
                  ? "No monitored objects detected in this sample."
                  : currentFrame.object === "unknown"
                  ? "Footage unavailable for this sample."
                  : `${cleanObservation(currentFrame.description, currentFrame.zone)}`}
              </div>
              {currentFrame.object !== "empty" && currentFrame.object !== "unknown" && (
                <div className="text-[#b4b4bc]">Primary zone: {zoneLabel(currentFrame.zone)}</div>
              )}
              <details className="text-[11px] text-[#b4b4bc] pt-1">
                <summary className="cursor-pointer text-[#8e8e98] hover:text-[#f5f5f4] select-none">
                  Technical details
                </summary>
                <div className="mono mt-1.5 space-y-1 bg-[#121212] border border-[#282828] p-2">
                  <div>
                    Sample #{currentFrame.seq} · zone={currentFrame.zone} · track=
                    {currentFrame.raw_id !== null ? `#${currentFrame.raw_id}` : "none"} · alt=
                    {snap?.source_type === "prerecorded" ? "N/A (fixed camera)" : `${currentFrame.altitude_m}m`}
                  </div>
                  {snap?.model_version && <div>Detector: {snap.model_version}</div>}
                  {currentFrame.detections && currentFrame.detections.length > 0 && (
                    <div>
                      Detections: {currentFrame.detections.map((d) => `${d.object}${d.raw_id !== null ? `#${d.raw_id}` : ""}@${d.zone}`).join(", ")}
                    </div>
                  )}
                  {currentFrame.battery_pct != null && (
                    <div>
                      Battery: {currentFrame.battery_pct.toFixed(1)}% · Signal:{" "}
                      {currentFrame.signal_ok === false ? "lost" : "OK"}
                    </div>
                  )}
                </div>
              </details>
            </div>
          ) : (
            <div className="text-xs text-[#b4b4bc]">No samples stored yet.</div>
          )}
        </div>

        <div className="bg-[#161616] border border-[#282828] p-4 space-y-2">
          <h2 className="text-sm font-semibold">Jump to Incident</h2>
          {(snap?.incidents ?? []).length === 0 ? (
            <div className="text-xs text-[#b4b4bc]">No incidents in this recording.</div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {(snap?.incidents ?? []).map((inc) => {
                const idx = frames.findIndex((f) => f.seq === inc.alert_seq);
                const active = incidentsAtCursor.some((x) => x.id === inc.id);
                return (
                  <button
                    key={inc.id}
                    type="button"
                    onClick={() => {
                      if (idx >= 0) {
                        if (videoRef.current) videoRef.current.pause();
                        setPlaying(false);
                        seekBoth(idx);
                      }
                    }}
                    className={`mono text-[11px] px-2.5 py-1.5 border transition-colors ${
                      active
                        ? "border-[#f05a1f] bg-orange-500/20 text-[#ffb08f]"
                        : `${severityClass(inc.severity)}`
                    }`}
                  >
                    {fmtSeq(inc.alert_seq)} · {ruleLabel(inc.rule_id)}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function ReplayPage() {
  return (
    <Suspense fallback={<div className="p-8 text-sm text-[#a1a1aa]">Loading replay…</div>}>
      <ReplayInner />
    </Suspense>
  );
}
