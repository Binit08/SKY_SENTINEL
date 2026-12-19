"use client";

import { useEffect, useRef, useState } from "react";
import type { Frame, ZoneConfig } from "@/lib/types";

interface SiteCanvasProps {
  frame: Frame | null;
  zones: ZoneConfig[];
  height?: number;
  drawingMode?: boolean;
  onAddZone?: (zone: ZoneConfig) => void;
  showGrid?: boolean;
  sourceLabel?: string;
}

export function SiteCanvas({
  frame,
  zones,
  height = 340,
  drawingMode = false,
  onAddZone,
  showGrid = true,
  sourceLabel = "SIMULATED",
}: SiteCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [draftPoints, setDraftPoints] = useState<[number, number][]>([]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(200, Math.floor(height));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Background
    ctx.fillStyle = "#111111";
    ctx.fillRect(0, 0, w, h);

    if (showGrid) {
      ctx.strokeStyle = "rgba(240, 90, 31, 0.06)";
      ctx.lineWidth = 1;
      for (let x = 0; x < w; x += 32) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
      }
      for (let y = 0; y < h; y += 32) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
    }

    // Draw configured zones
    for (const z of zones) {
      if (z.polygon.length < 3) continue;
      const isActive = frame?.zone === z.id;
      const isRestricted = z.kind === "restricted";
      ctx.beginPath();
      z.polygon.forEach(([nx, ny], idx) => {
        const px = nx * w;
        const py = ny * h;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();

      if (isRestricted) {
        ctx.fillStyle = isActive ? "rgba(239, 68, 68, 0.16)" : "rgba(239, 68, 68, 0.06)";
        ctx.strokeStyle = isActive ? "rgba(239, 68, 68, 0.85)" : "rgba(239, 68, 68, 0.45)";
      } else if (z.kind === "gate") {
        ctx.fillStyle = isActive ? "rgba(240, 90, 31, 0.14)" : "rgba(240, 90, 31, 0.05)";
        ctx.strokeStyle = isActive ? "rgba(240, 90, 31, 0.9)" : "rgba(240, 90, 31, 0.45)";
      } else {
        ctx.fillStyle = "rgba(148, 163, 184, 0.02)";
        ctx.strokeStyle = "rgba(148, 163, 184, 0.25)";
      }
      ctx.lineWidth = isActive ? 2 : 1;
      ctx.setLineDash(z.kind === "perimeter" ? [6, 5] : []);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);

      // Clean operator-facing zone label (risk weights live inside Incident Intelligence)
      const [lx, ly] = z.polygon[0];
      ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillStyle = isRestricted ? "#fca5a5" : "#a1a1aa";
      const tag = z.kind === "restricted" ? `${z.name.toUpperCase()} · RESTRICTED` : z.name.toUpperCase();
      ctx.fillText(tag, lx * w + 8, ly * h + 16);
    }

    // Draw unknown / signal-loss overlay
    if (frame && (frame.object === "unknown" || frame.signal_ok === false)) {
      ctx.fillStyle = "rgba(245, 158, 11, 0.10)";
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = "rgba(245, 158, 11, 0.65)";
      ctx.lineWidth = 2;
      ctx.strokeRect(12, 12, w - 24, h - 24);
      ctx.font = "bold 14px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillStyle = "#fbbf24";
      ctx.fillText("VISIBILITY UNKNOWN — NO CONFIRMED OBSERVATION", 26, h / 2);
    }

    // Draw bounding boxes from structured detections
    if (frame?.detections && frame.detections.length > 0) {
      for (const det of frame.detections) {
        if (!det.bbox) continue;
        const [x1, y1, x2, y2] = det.bbox;
        const rx = x1 * w;
        const ry = y1 * h;
        const rw = (x2 - x1) * w;
        const rh = (y2 - y1) * h;
        const isVeh = det.object !== "person";
        ctx.strokeStyle = isVeh ? "#f05a1f" : "#e5e5e5";
        ctx.lineWidth = 2;
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.fillStyle = isVeh ? "rgba(240, 90, 31, 0.12)" : "rgba(229, 229, 229, 0.12)";
        ctx.fillRect(rx, ry, rw, rh);
        // Bottom-center ground contact dot
        ctx.fillStyle = "#f59e0b";
        ctx.beginPath();
        ctx.arc(rx + rw / 2, ry + rh, 3, 0, Math.PI * 2);
        ctx.fill();
        // Label tag
        const label = `${det.object}${det.raw_id !== null ? ` #${det.raw_id}` : ""} ${(det.confidence * 100).toFixed(0)}%`;
        ctx.fillStyle = "#111111";
        ctx.fillRect(rx, Math.max(0, ry - 16), Math.max(82, label.length * 6.5), 16);
        ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillStyle = isVeh ? "#f05a1f" : "#e5e5e5";
        ctx.fillText(label, rx + 4, Math.max(11, ry - 4));
      }
    } else if (frame && frame.object !== "empty" && frame.object !== "unknown") {
      // Synthesize a clearly labeled schematic marker for text-only starter frames
      const zone = zones.find((z) => z.id === frame.zone);
      const cx = zone
        ? ((zone.polygon[0][0] + zone.polygon[2][0]) / 2) * w
        : w * 0.3;
      const cy = zone
        ? ((zone.polygon[0][1] + zone.polygon[2][1]) / 2) * h
        : h * 0.5;
      const isVeh = frame.object !== "person";
      const bw = isVeh ? 74 : 36;
      const bh = isVeh ? 48 : 58;
      ctx.strokeStyle = isVeh ? "#f05a1f" : "#e5e5e5";
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(cx - bw / 2, cy - bh / 2, bw, bh);
      ctx.setLineDash([]);
      ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillStyle = isVeh ? "#f05a1f" : "#e5e5e5";
      ctx.fillText(
        `${frame.object}${frame.raw_id !== null ? ` #${frame.raw_id}` : ""} (schematic)`,
        cx - bw / 2,
        cy - bh / 2 - 6
      );
    }

    // Draw draft polygon vertices when drawing a new zone
    if (draftPoints.length > 0) {
      ctx.strokeStyle = "#f05a1f";
      ctx.lineWidth = 2;
      ctx.beginPath();
      draftPoints.forEach(([nx, ny], i) => {
        if (i === 0) ctx.moveTo(nx * w, ny * h);
        else ctx.lineTo(nx * w, ny * h);
      });
      ctx.stroke();
      for (const [nx, ny] of draftPoints) {
        ctx.fillStyle = "#f05a1f";
        ctx.beginPath();
        ctx.arc(nx * w, ny * h, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Clean corner source badge (technical diagnostics kept in expandable details)
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "rgba(180, 180, 188, 0.9)";
    ctx.fillText(sourceLabel.toUpperCase(), 14, h - 12);
  }, [frame, zones, height, draftPoints, showGrid, sourceLabel]);

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!drawingMode || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const nx = Number(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)).toFixed(3));
    const ny = Number(Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)).toFixed(3));
    setDraftPoints((prev) => [...prev, [nx, ny]]);
  };

  const commitDraft = () => {
    if (draftPoints.length >= 3 && onAddZone) {
      onAddZone({
        id: `custom-${Date.now().toString(36)}`,
        name: "Custom Restricted Zone",
        kind: "restricted",
        sensitivity: 25,
        polygon: draftPoints,
      });
    }
    setDraftPoints([]);
  };

  return (
    <div className="relative rounded-lg overflow-hidden border border-[#282828] bg-[#111111]">
      <canvas
        ref={canvasRef}
        onClick={handleClick}
        style={{ width: "100%", height }}
        className={drawingMode ? "cursor-crosshair block" : "block"}
      />
      {drawingMode && (
        <div className="absolute top-3 right-3 max-w-[320px] space-y-1.5 bg-[#161616]/95 border border-orange-500/40 rounded-md px-3 py-2 text-xs">
          <div className="text-[11px] text-[#d4d4d8]">
            Click the map to mark the zone&apos;s corners (at least 3 points). Saving adds a custom restricted zone for this session.
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[#ff8b5e] mono">Points: {draftPoints.length}</span>
            <button
              type="button"
              disabled={draftPoints.length < 3}
              onClick={commitDraft}
              className="px-2 py-0.5 rounded bg-[#f05a1f] text-[#111111] font-semibold disabled:opacity-40"
            >
              Save Zone
            </button>
            <button
              type="button"
              onClick={() => setDraftPoints([])}
              className="px-2 py-0.5 rounded border border-[#282828] text-[#b4b4bc] hover:text-white"
            >
              Clear
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
