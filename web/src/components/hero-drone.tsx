"use client";

import { useEffect, useRef, useState } from "react";

interface TelemetryReadout {
  pitch: number;
  roll: number;
  hdg: number;
  x: number;
  y: number;
}

export function HeroDrone() {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const droneRef = useRef<HTMLDivElement | null>(null);
  const glowRef = useRef<HTMLDivElement | null>(null);
  const targetRef = useRef({ nx: 0, ny: 0 });
  const currentRef = useRef({ nx: 0, ny: 0 });
  const [readout, setReadout] = useState<TelemetryReadout>({
    pitch: 0.0,
    roll: 0.0,
    hdg: 118,
    x: 0,
    y: 0,
  });

  useEffect(() => {
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const onPointerMove = (e: PointerEvent) => {
      if (prefersReduced) return;
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      // Normalized [-1, 1] around viewport center
      const nx = Math.max(-1, Math.min(1, (e.clientX / w - 0.5) * 2));
      const ny = Math.max(-1, Math.min(1, (e.clientY / h - 0.5) * 2));
      targetRef.current = { nx, ny };
    };

    const onPointerLeave = () => {
      targetRef.current = { nx: 0, ny: 0 };
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerleave", onPointerLeave);

    let rafId = 0;
    let lastHud = 0;
    const start = performance.now();

    const animate = (now: number) => {
      const t = (now - start) / 1000;
      const cur = currentRef.current;
      const tgt = targetRef.current;

      // Smooth spring-damped follow
      cur.nx += (tgt.nx - cur.nx) * 0.065;
      cur.ny += (tgt.ny - cur.ny) * 0.065;

      // Gentle autonomous hovering flight motion
      const hoverY = prefersReduced ? 0 : Math.sin(t * 1.45) * 11 + Math.sin(t * 0.7) * 4;
      const hoverX = prefersReduced ? 0 : Math.cos(t * 0.85) * 7;
      const hoverRoll = prefersReduced ? 0 : Math.sin(t * 0.95) * 1.8;
      const hoverPitch = prefersReduced ? 0 : Math.cos(t * 1.2) * 1.4;

      const tx = hoverX + cur.nx * 54;
      const ty = hoverY + cur.ny * 36;
      const roll = hoverRoll + cur.nx * 9.5;
      const pitch = hoverPitch - cur.ny * 8.0;
      const yaw = cur.nx * 7.0;

      if (droneRef.current) {
        droneRef.current.style.transform =
          `perspective(1100px) translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) ` +
          `rotateX(${pitch.toFixed(2)}deg) rotateY(${yaw.toFixed(2)}deg) rotateZ(${roll.toFixed(2)}deg)`;
      }

      if (glowRef.current) {
        glowRef.current.style.transform = `translate3d(${(cur.nx * 36).toFixed(1)}px, ${(cur.ny * 26).toFixed(1)}px, 0)`;
      }

      // Throttle React text HUD updates to ~10 Hz
      if (now - lastHud > 100) {
        lastHud = now;
        setReadout({
          pitch: Number(pitch.toFixed(1)),
          roll: Number(roll.toFixed(1)),
          hdg: Math.round((118 + cur.nx * 28 + 360) % 360),
          x: Math.round(tx),
          y: Math.round(-ty),
        });
      }

      rafId = requestAnimationFrame(animate);
    };

    rafId = requestAnimationFrame(animate);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerleave", onPointerLeave);
    };
  }, []);

  return (
    <div
      ref={stageRef}
      className="relative w-full h-[360px] sm:h-[440px] lg:h-[520px] flex items-center justify-center select-none pointer-events-none"
      aria-hidden="true"
    >
      {/* Subtle burnt-orange atmospheric rim light tracking the drone */}
      <div
        ref={glowRef}
        className="absolute w-[340px] h-[220px] sm:w-[460px] sm:h-[300px] rounded-full opacity-25 blur-[90px] transition-opacity"
        style={{
          background:
            "radial-gradient(circle, rgba(240,90,31,0.55) 0%, rgba(240,90,31,0.08) 55%, transparent 75%)",
        }}
      />

      {/* Thin CAD crosshair frame */}
      <div className="absolute inset-x-4 inset-y-8 border border-white/[0.06] pointer-events-none">
        <span className="absolute -top-px -left-px w-3 h-3 border-t border-l border-[#f05a1f]/70" />
        <span className="absolute -top-px -right-px w-3 h-3 border-t border-r border-[#f05a1f]/70" />
        <span className="absolute -bottom-px -left-px w-3 h-3 border-b border-l border-[#f05a1f]/70" />
        <span className="absolute -bottom-px -right-px w-3 h-3 border-b border-r border-[#f05a1f]/70" />
      </div>

      {/* Live cursor-coupled CAD Quadcopter */}
      <div
        ref={droneRef}
        className="relative will-change-transform w-[96%] max-w-[660px]"
      >
        <img
          src="/images/drone-cad.jpg"
          alt="SkySentinel autonomous quadcopter CAD wireframe"
          className="w-full h-auto drone-blend brightness-110 contrast-115 drop-shadow-[0_24px_50px_rgba(0,0,0,0.65)]"
          draggable={false}
        />
        {/* Subtle burnt-orange optical gimbal lock dot */}
        <span className="absolute left-[38.8%] top-[53.5%] flex h-2.5 w-2.5">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#f05a1f] opacity-75" />
          <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[#f05a1f]" />
        </span>
      </div>

      {/* Technical Aerospace Monospace Readout */}
      <div className="absolute top-11 left-7 mono text-[10px] tracking-[0.18em] uppercase text-[#a1a1aa] flex items-center gap-2">
        <span className="inline-block w-1.5 h-1.5 bg-[#f05a1f]" />
        <span>CAD · ACTIVE TRACK</span>
      </div>
      <div className="absolute bottom-11 right-7 mono text-[10px] tracking-[0.16em] uppercase text-[#a1a1aa] tabular-nums flex items-center gap-4">
        <span>
          PIT <strong className="text-[#f5f5f4]">{readout.pitch >= 0 ? "+" : ""}{readout.pitch.toFixed(1)}°</strong>
        </span>
        <span>
          ROL <strong className="text-[#f5f5f4]">{readout.roll >= 0 ? "+" : ""}{readout.roll.toFixed(1)}°</strong>
        </span>
        <span>
          HDG <strong className="text-[#f05a1f]">{String(readout.hdg).padStart(3, "0")}°</strong>
        </span>
      </div>
    </div>
  );
}
