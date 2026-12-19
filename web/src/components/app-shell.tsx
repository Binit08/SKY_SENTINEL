"use client";

import { useQuery } from "@tanstack/react-query";
import {
  Activity,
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
  const { activeMissionId, activeRunId, setActive } = useOpsStore();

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
      setActive(missions[0].id, missions[0].active_run_id);
    }
  }, [activeMissionId, missions, setActive]);

  const dbConnected = !healthErr && health?.database === "connected";
  const activeMission = missions?.find((m) => m.active_run_id === activeRunId) ?? missions?.[0];
  const isPrerecorded = activeMission?.source_type === "prerecorded";
  const aiStatusLabel = health?.ai_provider?.configured
    ? health.ai_provider.circuit_breaker === "open"
      ? "CIRCUIT OPEN"
      : (health.ai_provider.model ?? "GEMINI").toUpperCase().replace("GEMINI-", "GEM ")
    : "LOCAL RULES";

  return (
    <div className="min-h-screen flex bg-[#080d14] text-[#f1f5f9]">
      {/* Fixed Left Ops Rail */}
      <aside className="hidden md:flex w-60 shrink-0 flex-col border-r border-[#223042] bg-[#0b121b]">
        <div className="flex items-center gap-2.5 px-5 h-16 border-b border-[#223042]">
          <div className="h-7 w-7 rounded-md bg-cyan-500/15 border border-cyan-400/40 flex items-center justify-center">
            <Activity className="h-4 w-4 text-[#22d3ee]" />
          </div>
          <div>
            <div className="text-sm font-semibold tracking-tight leading-none">
              SkySentinel <span className="text-[#22d3ee]">AI</span>
            </div>
            <div className="mono text-[10px] text-[#94a3b8] mt-1 tracking-wider uppercase">
              Ops Platform v2
            </div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
            const active = pathname === href || pathname.startsWith(`${href}/`);
            return (
              <Link
                key={href}
                href={href}
                className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm transition-colors border ${
                  active
                    ? "bg-[#172330] text-[#f1f5f9] border-cyan-500/35"
                    : "text-[#94a3b8] border-transparent hover:bg-[#101923] hover:text-[#f1f5f9]"
                }`}
              >
                <Icon className={`h-4 w-4 ${active ? "text-[#22d3ee]" : "text-[#64748b]"}`} />
                <span>{label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[#223042] space-y-2 text-[11px] mono">
          <div className="flex items-center justify-between px-2.5 py-2 rounded-md bg-[#101923] border border-[#223042]">
            <span className="text-[#94a3b8]">API / DB</span>
            <span className={`flex items-center gap-1.5 ${dbConnected ? "text-[#10b981]" : "text-[#ef4444]"}`}>
              {dbConnected ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
              {dbConnected ? "ONLINE" : "STALE"}
            </span>
          </div>
          <div className="flex items-center justify-between px-2.5 py-2 rounded-md bg-[#101923] border border-[#223042]">
            <span className="text-[#94a3b8]">AI ENGINE</span>
            <span
              className={
                health?.ai_provider?.configured && health.ai_provider.circuit_breaker !== "open"
                  ? "text-[#22d3ee]"
                  : "text-[#f59e0b]"
              }
            >
              {aiStatusLabel}
            </span>
          </div>
          {activeRunId && (
            <div className="px-2.5 py-1.5 text-[10px] text-[#64748b] truncate">
              RUN: <span className="text-[#94a3b8]">{activeRunId}</span>
            </div>
          )}
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Mobile/Context Header */}
        <header className="h-14 shrink-0 border-b border-[#223042] bg-[#0b121b]/80 backdrop-blur px-4 md:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 overflow-x-auto">
            <span className="md:hidden text-sm font-semibold text-[#22d3ee]">SkySentinel</span>
            <span
              className={`mono text-[10px] uppercase tracking-wider px-2 py-1 rounded border whitespace-nowrap ${
                isPrerecorded
                  ? "border-cyan-500/40 bg-cyan-500/10 text-cyan-200"
                  : "border-amber-500/35 bg-amber-500/10 text-amber-300"
              }`}
            >
              {isPrerecorded
                ? "Prerecorded · YOLO11n+ByteTrack"
                : "Simulated · 1 Hz Server Clock"}
            </span>
            <span className="hidden sm:inline mono text-[10px] uppercase tracking-wider px-2 py-1 rounded border border-[#223042] bg-[#101923] text-[#94a3b8]">
              Engine: {health?.engine_version ?? "rules-v2"}
            </span>
          </div>
          <div className="flex items-center gap-2 md:hidden">
            {NAV_ITEMS.map(({ href, icon: Icon, label }) => (
              <Link
                key={href}
                href={href}
                aria-label={label}
                className={`p-2 rounded-md ${
                  pathname === href ? "bg-[#172330] text-[#22d3ee]" : "text-[#94a3b8]"
                }`}
              >
                <Icon className="h-4 w-4" />
              </Link>
            ))}
          </div>
          <div className="hidden md:flex items-center gap-2 text-xs text-[#94a3b8]">
            <span>Active Missions:</span>
            <span className="mono text-[#f1f5f9]">{missions?.length ?? 0}</span>
          </div>
        </header>

        <main className="flex-1 p-4 md:p-6 overflow-x-hidden">{children}</main>
      </div>
    </div>
  );
}
