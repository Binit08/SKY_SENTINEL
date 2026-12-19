"use client";

import { useQuery } from "@tanstack/react-query";
import { Pause, Play, SkipBack, SkipForward } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { SiteCanvas } from "@/components/site-canvas";
import { fmtSeq, severityClass, skyApi } from "@/lib/api";
import { useOpsStore } from "@/lib/store";

function ReplayInner() {
  const search = useSearchParams();
  const { activeRunId } = useOpsStore();
  const targetSeqParam = search.get("seq");
  const [cursor, setCursor] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [appliedDeepLink, setAppliedDeepLink] = useState<string | null>(null);

  const { data: snap } = useQuery({
    queryKey: ["snapshot", activeRunId],
    queryFn: () => skyApi.runSnapshot(activeRunId!),
    enabled: !!activeRunId,
  });

  const { data: frames = [] } = useQuery({
    queryKey: ["replay-frames", activeRunId],
    queryFn: () => skyApi.runFrames(activeRunId!, { limit: 500 }),
    enabled: !!activeRunId,
  });

  // Reset cursor when switching runs
  useEffect(() => {
    setPlaying(false);
    setCursor(0);
    setAppliedDeepLink(null);
  }, [activeRunId]);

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
      setCursor(idx);
      setAppliedDeepLink(linkKey);
    }
  }, [targetSeqParam, frames, activeRunId, appliedDeepLink]);

  const maxIdx = Math.max(0, frames.length - 1);

  useEffect(() => {
    if (!playing || frames.length === 0) return;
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
  }, [playing, frames.length, maxIdx]);

  const currentFrame = frames[cursor] ?? null;
  const incidentsAtCursor = (snap?.incidents ?? []).filter(
    (i) => currentFrame && currentFrame.seq >= i.start_seq && (i.end_seq === null || currentFrame.seq <= i.end_seq)
  );

  if (!activeRunId) {
    return (
      <div className="max-w-[1200px] mx-auto rounded-xl bg-[#101923] border border-dashed border-[#223042] p-12 text-center text-sm text-[#94a3b8]">
        No mission run recorded yet. Launch a patrol from{" "}
        <Link href="/dashboard" className="text-[#22d3ee] hover:underline">
          Command Center
        </Link>{" "}
        to scrub historical evidence.
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-[1300px] mx-auto">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Mission Replay</h1>
        <p className="text-sm text-[#94a3b8] mt-1">
          Frame-by-frame evidence scrubbing locked to original frozen zone and rule revisions (
          <span className="mono">{snap?.config_hash}</span>).
        </p>
      </div>

      <div className="rounded-xl bg-[#101923] border border-[#223042] p-4 space-y-4">
        <div className={`grid gap-4 ${snap?.video_url ? "grid-cols-1 lg:grid-cols-2" : "grid-cols-1"}`}>
          <SiteCanvas
            frame={currentFrame}
            zones={snap?.zones ?? []}
            height={360}
            sourceLabel={
              snap?.source_type === "prerecorded"
                ? `prerecorded · ${snap.model_version}`
                : snap?.source_type ?? "simulated"
            }
          />
          {snap?.video_url && (
            <div className="rounded-lg overflow-hidden border border-cyan-500/35 bg-black flex flex-col">
              <div className="px-3 py-1.5 bg-[#0b121b] border-b border-[#223042] text-[10px] mono text-[#22d3ee]">
                ANNOTATED SOURCE VIDEO · {snap.model_version}
              </div>
              <video
                src={snap.video_url}
                controls
                muted
                playsInline
                className="w-full h-[330px] object-contain bg-black"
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
              setPlaying(false);
              setCursor(Number(e.target.value));
            }}
            aria-label="Replay frame scrubber"
            className="w-full accent-[#22d3ee]"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setPlaying(false);
                  setCursor((c) => Math.max(0, c - 1));
                }}
                className="h-9 w-9 rounded-lg bg-[#172330] border border-[#223042] flex items-center justify-center"
                aria-label="Previous frame"
              >
                <SkipBack className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setPlaying((p) => !p)}
                disabled={frames.length === 0}
                className="h-9 px-4 rounded-lg bg-[#22d3ee] text-[#06131a] text-xs font-semibold flex items-center gap-1.5"
              >
                {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                {playing ? "Pause" : "Play"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setPlaying(false);
                  setCursor((c) => Math.min(maxIdx, c + 1));
                }}
                className="h-9 w-9 rounded-lg bg-[#172330] border border-[#223042] flex items-center justify-center"
                aria-label="Next frame"
              >
                <SkipForward className="h-4 w-4" />
              </button>
            </div>
            <div className="mono text-xs text-[#94a3b8]">
              Frame <span className="text-[#f1f5f9]">{currentFrame?.seq ?? 0}</span> /{" "}
              {frames.length > 0 ? frames[maxIdx].seq : 0} ·{" "}
              <span className="text-[#22d3ee]">{fmtSeq(currentFrame?.seq ?? 0)}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl bg-[#101923] border border-[#223042] p-4 space-y-2">
          <h2 className="text-sm font-semibold">Frame Metadata</h2>
          {currentFrame ? (
            <div className="text-xs space-y-1.5">
              <div className="text-[#f1f5f9]">{currentFrame.description}</div>
              <div className="mono text-[#94a3b8]">
                object={currentFrame.object} · zone={currentFrame.zone} · track=
                {currentFrame.raw_id !== null ? `#${currentFrame.raw_id}` : "—"} · alt=
                {currentFrame.altitude_m}m
              </div>
              {currentFrame.detections && currentFrame.detections.length > 0 && (
                <div className="mono text-[11px] text-[#2dd4bf]">
                  detections: {currentFrame.detections.map((d) => `${d.object}${d.raw_id !== null ? `#${d.raw_id}` : ""}@${d.zone}`).join(", ")}
                </div>
              )}
              {currentFrame.battery_pct != null && (
                <div className="mono text-[#94a3b8]">
                  battery={currentFrame.battery_pct.toFixed(1)}% · link=
                  {currentFrame.signal_ok === false ? "LOST" : "OK"}
                </div>
              )}
            </div>
          ) : (
            <div className="text-xs text-[#94a3b8]">No frames stored yet.</div>
          )}
        </div>

        <div className="rounded-xl bg-[#101923] border border-[#223042] p-4 space-y-2">
          <h2 className="text-sm font-semibold">Jump to Incident Marker</h2>
          {(snap?.incidents ?? []).length === 0 ? (
            <div className="text-xs text-[#94a3b8]">No incidents in this run.</div>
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
                        setPlaying(false);
                        setCursor(idx);
                      }
                    }}
                    className={`mono text-[11px] px-2.5 py-1.5 rounded-lg border transition-colors ${
                      active
                        ? "border-cyan-400 bg-cyan-500/20 text-cyan-200"
                        : `${severityClass(inc.severity)}`
                    }`}
                  >
                    {fmtSeq(inc.alert_seq)} · {inc.rule_id}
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
    <Suspense fallback={<div className="p-8 text-sm text-[#94a3b8]">Loading replay…</div>}>
      <ReplayInner />
    </Suspense>
  );
}
