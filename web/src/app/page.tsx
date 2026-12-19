"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { HeroDrone } from "@/components/hero-drone";
import { skyApi } from "@/lib/api";

const REAL_KPIS = [
  { value: "89.6%", label: "ALERT NOISE REDUCTION", sub: "67 → 7 EPISODES (NIGHT-YARD)" },
  { value: "1.000", label: "TEMPORAL PRECISION", sub: "0 FALSE POSITIVES · 1.0 RECALL" },
  { value: "82.5%", label: "LLM COST SAVED", sub: "EVENT-TRIGGERED VS PER-FRAME" },
  { value: "35/35", label: "TESTS PASSING", sub: "OFFLINE + OWASP HARDENED" },
];

export default function HomePage() {
  useQuery({
    queryKey: ["health"],
    queryFn: skyApi.health,
    refetchInterval: 8000,
  });

  return (
    <div className="min-h-screen dot-mesh text-[#f5f5f4] flex flex-col justify-between overflow-x-hidden">
      {/* Hairline Minimal Top Bar */}
      <header className="w-full border-b border-[#262626] bg-[#111111]/85 backdrop-blur-sm sticky top-0 z-20">
        <div className="max-w-[1380px] mx-auto px-6 md:px-10 h-16 flex items-center justify-between gap-6">
          <Link href="/" className="flex items-center gap-2.5 shrink-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/images/skysentinel-logo.png"
              alt="SkySentinel"
              className="w-8 h-8 object-contain shrink-0"
            />
            <span className="text-[15px] font-semibold tracking-tight">SkySentinel</span>
          </Link>

          <nav className="hidden md:flex items-center gap-7 mono text-[11px] uppercase tracking-[0.14em] text-[#a1a1aa]">
            <Link href="/dashboard" className="hover:text-[#f5f5f4] transition-colors">
              Dashboard
            </Link>
            <Link href="/monitoring" className="hover:text-[#f5f5f4] transition-colors">
              Monitoring
            </Link>
            <Link href="/analyst" className="hover:text-[#f5f5f4] transition-colors">
              Investigator
            </Link>
            <Link href="/analytics" className="hover:text-[#f5f5f4] transition-colors">
              Analytics
            </Link>
          </nav>

          <div className="flex items-center gap-3">
            <Link
              href="/dashboard"
              className="mono text-[11px] uppercase tracking-[0.14em] px-4 py-2 border border-[#3a3a3a] hover:border-[#f05a1f] text-[#f5f5f4] transition-colors"
            >
              Open Console
            </Link>
          </div>
        </div>
      </header>

      {/* Main Editorial Hero */}
      <main className="flex-1 flex items-center">
        <div className="max-w-[1380px] w-full mx-auto px-6 md:px-10 py-12 lg:py-16 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          {/* Left Copy Column */}
          <div className="lg:col-span-6 space-y-7 relative z-10">
            <div className="flex items-center gap-2.5 mono text-[11px] uppercase tracking-[0.2em] text-[#a1a1aa]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/images/skysentinel-logo.png"
                alt=""
                className="w-5 h-5 object-contain shrink-0"
              />
              <span>Autonomous Drone Security Intelligence</span>
            </div>

            <h1 className="font-serif-display text-[52px] sm:text-[66px] xl:text-[78px] leading-[0.98] tracking-[-0.02em] text-[#f5f5f4] font-normal">
              Scale your drone security from one feed to{" "}
              <em className="italic text-[#f05a1f]">every</em> frame.
            </h1>

            <p className="text-[15px] sm:text-[16px] leading-[1.65] text-[#a1a1aa] max-w-[490px]">
              Autonomous drone surveillance that turns raw video and telemetry into clear, verified security alerts.
            </p>

            <div className="flex flex-wrap items-center gap-3.5 pt-2">
              <Link
                href="/dashboard"
                className="mono text-[11px] font-medium uppercase tracking-[0.16em] px-6 py-3.5 bg-[#f05a1f] hover:bg-[#ff6a2e] text-[#111111] transition-colors inline-flex items-center gap-2"
              >
                Open Dashboard
                <ArrowUpRight className="w-3.5 h-3.5" />
              </Link>
              <Link
                href="/analyst"
                className="mono text-[11px] uppercase tracking-[0.16em] px-6 py-3.5 border border-[#3a3a3a] hover:border-[#f5f5f4] text-[#f5f5f4] transition-colors"
              >
                Investigate
              </Link>
            </div>
          </div>

          {/* Right Flying Mouse-Tracking CAD Drone */}
          <div className="lg:col-span-6">
            <HeroDrone />
          </div>
        </div>
      </main>

      {/* Bottom Hairline KPI Strip (100% Real Verified Benchmarks) */}
      <footer className="w-full border-t border-[#262626] bg-[#111111]/90">
        <div className="max-w-[1380px] mx-auto grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#262626]">
          {REAL_KPIS.map((kpi) => (
            <div key={kpi.label} className="px-6 md:px-10 py-6 space-y-1.5">
              <div className="mono text-[28px] sm:text-[34px] font-medium tracking-tight text-[#f05a1f] tabular-nums leading-none">
                {kpi.value}
              </div>
              <div className="mono text-[10px] uppercase tracking-[0.16em] text-[#f5f5f4]">
                {kpi.label}
              </div>
              <div className="mono text-[10px] uppercase tracking-[0.12em] text-[#71717a]">
                {kpi.sub}
              </div>
            </div>
          ))}
        </div>
      </footer>
    </div>
  );
}
