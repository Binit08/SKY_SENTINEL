"use client";

import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  BarChart3,
  Bot,
  FileText,
  Film,
  FlaskConical,
  LayoutDashboard,
  Radar,
  Settings,
  Wifi,
  WifiOff,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { skyApi } from "@/lib/api";
import { useOpsStore } from "@/lib/store";

const NAV_ITEMS = [
  { href: "/dashboard", label: "Command Center", icon: LayoutDashboard },
  { href: "/monitoring", label: "Live Monitoring", icon: Radar },
  { href: "/incidents", label: "Incidents", icon: AlertTriangle },
  { href: "/analyst", label: "AI Investigator", icon: Bot },
  { href: "/replay", label: "Mission Replay", icon: Film },
  { href: "/simulation", label: "Simulation Lab", icon: FlaskConical },
  { href: "/analytics", label: "Analytics Lab", icon: BarChart3 },
  { href: "/reports", label: "Reports", icon: FileText },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { activeMissionId, activeRunId, setActive, setScenario } = useOpsStore();

  const { data: health, isError: healthErr } = useQuery({
    queryKey: ["health"],
    queryFn: skyApi.health,
    refetchInterval: 5000,
  });

  // Restore latest mission for current session automatically on load
  const { data: missions } = useQuery({
    queryKey: ["missions"],
    queryFn: skyApi.listMissions,
    refetchInterval: 4000,
  });

  useEffect(() => {
    if (!activeMissionId && missions && missions.length > 0) {
      const latest = missions[0];
      setActive(latest.id, latest.active_run_id);
      if (
        latest.scenario === "north-gate-v1" ||
        latest.scenario === "night-yard-v1" ||
        latest.scenario === "outdoor-real-v1"
      ) {
        setScenario(latest.scenario);
      }
    }
  }, [activeMissionId, missions, setActive, setScenario]);

  // Render full-bleed editorial landing hero without the ops sidebar
  if (pathname === "/") {
    return <>{children}</>;
  }

  const dbConnected = !healthErr && health?.database === "connected";
  const activeMission = missions?.find((m) => m.active_run_id === activeRunId) ?? missions?.[0];
  const isPrerecorded = activeMission?.source_type === "prerecorded";
  const aiStatusLabel = health?.ai_provider?.configured
    ? health.ai_provider.circuit_breaker === "open"
      ? "CIRCUIT OPEN"
      : (health.ai_provider.model ?? "GEMINI").toUpperCase().replace("GEMINI-", "GEM ")
    : "LOCAL RULES";

  return (
    <div className="min-h-screen flex bg-[#111111] text-[#f5f5f4]">
      {/* Fixed Left Ops Rail (Matte Charcoal + 1px Hairline + Signal Orange) */}
      <aside className="hidden md:flex w-60 shrink-0 flex-col border-r border-[#262626] bg-[#141414]">
        <Link
          href="/"
          className="flex items-center gap-2.5 px-5 h-16 border-b border-[#262626] hover:bg-[#1a1a1a] transition-colors"
        >
          <span className="inline-block w-2.5 h-2.5 bg-[#f05a1f] shrink-0" />
          <div>
            <div className="text-sm font-semibold tracking-tight leading-none">
              SkySentinel <span className="text-[#a1a1aa] font-normal">AI</span>
            </div>
            <div className="mono text-[10px] text-[#a1a1aa] mt-1 tracking-[0.14em] uppercase">
              Ops Platform v2
            </div>
          </div>
        </Link>

        <nav className="flex-1 p-3 space-y-0.5">
          {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
            const active = pathname === href || pathname.startsWith(`${href}/`);
            return (
              <Link
                key={href}
                href={href}
                className={`relative flex items-center gap-3 px-3 py-2.5 text-[13px] transition-colors border ${
                  active
                    ? "bg-[#1f1f1f] text-[#f5f5f4] border-[#333333]"
                    : "text-[#a1a1aa] border-transparent hover:bg-[#1a1a1a] hover:text-[#f5f5f4]"
                }`}
              >
                {active && (
                  <span className="absolute left-0 top-1.5 bottom-1.5 w-[2px] bg-[#f05a1f]" />
                )}
                <Icon className={`h-4 w-4 ${active ? "text-[#f05a1f]" : "text-[#71717a]"}`} />
                <span>{label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[#262626] space-y-2 text-[10px] mono tracking-[0.12em] uppercase">
          <div className="flex items-center justify-between px-2.5 py-2 bg-[#1a1a1a] border border-[#262626]">
            <span className="text-[#a1a1aa]">API / DB</span>
            <span className={`flex items-center gap-1.5 ${dbConnected ? "text-[#22c55e]" : "text-[#ef4444]"}`}>
              {dbConnected ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
              {dbConnected ? "ONLINE" : "STALE"}
            </span>
          </div>
          <div className="flex items-center justify-between px-2.5 py-2 bg-[#1a1a1a] border border-[#262626]">
            <span className="text-[#a1a1aa]">AI ENGINE</span>
            <span
              className={
                health?.ai_provider?.configured && health.ai_provider.circuit_breaker !== "open"
                  ? "text-[#f05a1f]"
                  : "text-[#a1a1aa]"
              }
            >
              {aiStatusLabel}
            </span>
          </div>
          {activeRunId && (
            <div className="px-2.5 py-1 text-[10px] text-[#71717a] truncate normal-case tracking-normal">
              RUN: <span className="text-[#a1a1aa]">{activeRunId}</span>
            </div>
          )}
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0 dot-mesh-subtle">
        {/* Top Mobile/Context Header (Consolidated Live Health + Source Badges) */}
        <header className="sticky top-0 z-20 h-12 shrink-0 border-b border-[#262626] bg-[#111111]/95 backdrop-blur px-4 md:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 overflow-x-auto">
            <Link href="/" className="md:hidden text-sm font-semibold text-[#f5f5f4] flex items-center gap-2 shrink-0">
              <span className="w-2 h-2 bg-[#f05a1f] inline-block" />
              SkySentinel
            </Link>
            <span
              className={`mono text-[10px] uppercase tracking-[0.14em] px-2 py-0.5 border whitespace-nowrap ${
                isPrerecorded
                  ? "border-[#f05a1f]/50 bg-[#f05a1f]/10 text-[#ff8b5e]"
                  : "border-[#333333] bg-[#1a1a1a] text-[#a1a1aa]"
              }`}
            >
              {isPrerecorded
                ? "Prerecorded · YOLO11n+ByteTrack"
                : "Simulated · 1 Hz"}
            </span>
            <span
              className={`hidden sm:inline-flex items-center gap-1.5 mono text-[10px] uppercase tracking-[0.14em] px-2 py-0.5 border border-[#262626] bg-[#161616] whitespace-nowrap ${
                dbConnected ? "text-[#22c55e]" : "text-[#ef4444]"
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${dbConnected ? "bg-[#22c55e]" : "bg-[#ef4444]"}`} />
              DB {dbConnected ? "Online" : "Stale"}
            </span>
            <span
              className={`hidden lg:inline mono text-[10px] uppercase tracking-[0.14em] px-2 py-0.5 border border-[#262626] bg-[#161616] whitespace-nowrap ${
                health?.ai_provider?.configured && health.ai_provider.circuit_breaker !== "open"
                  ? "text-[#f05a1f]"
                  : "text-[#a1a1aa]"
              }`}
            >
              AI: {aiStatusLabel}
            </span>
          </div>
          <div className="flex items-center gap-1 md:hidden">
            {NAV_ITEMS.map(({ href, icon: Icon, label }) => (
              <Link
                key={href}
                href={href}
                aria-label={label}
                className={`p-2 ${
                  pathname === href ? "text-[#f05a1f]" : "text-[#a1a1aa]"
                }`}
              >
                <Icon className="h-4 w-4" />
              </Link>
            ))}
          </div>
          <div className="hidden md:flex items-center gap-3 mono text-[10px] uppercase tracking-[0.14em] text-[#a1a1aa]">
            <span className="hidden xl:inline text-[#71717a]">{health?.engine_version ?? "rules-v2"}</span>
            <span>
              Missions: <span className="text-[#f05a1f] tabular-nums">{missions?.length ?? 0}</span>
            </span>
          </div>
        </header>

        <main className="flex-1 p-4 md:p-5 overflow-x-hidden">{children}</main>
      </div>
    </div>
  );
}
