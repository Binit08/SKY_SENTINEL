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
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { skyApi } from "@/lib/api";
import { useOpsStore } from "@/lib/store";

const NAV_ITEMS = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/monitoring", label: "Monitoring", icon: Radar },
  { href: "/incidents", label: "Incidents", icon: AlertTriangle },
  { href: "/analyst", label: "Investigator", icon: Bot },
  { href: "/replay", label: "Replay", icon: Film },
  { href: "/simulation", label: "Simulation", icon: FlaskConical },
  { href: "/analytics", label: "Analytics", icon: BarChart3 },
  { href: "/reports", label: "Reports", icon: FileText },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [navTarget, setNavTarget] = useState<string | null>(null);
  const { activeMissionId, activeRunId, setActive, setScenario } = useOpsStore();

  useEffect(() => {
    setNavTarget(null);
  }, [pathname]);

  const { data: health, isError: healthErr } = useQuery({
    queryKey: ["health"],
    queryFn: skyApi.health,
    refetchInterval: 5000,
  });

  const { data: missions, isFetching: missionsFetching } = useQuery({
    queryKey: ["missions"],
    queryFn: skyApi.listMissions,
    refetchInterval: 4000,
  });

  useEffect(() => {
    if (!missions || missionsFetching) return;
    if (!activeMissionId) {
      if (missions.length > 0) {
        const latest = missions[0];
        setActive(latest.id, latest.active_run_id);
        if (latest.scenario) setScenario(latest.scenario);
      }
      return;
    }
    // Recover cleanly if backend restarted (e.g. ephemeral /tmp SQLite cleared)
    if (!missions.some((m) => m.id === activeMissionId)) {
      if (missions.length > 0) {
        const latest = missions[0];
        setActive(latest.id, latest.active_run_id);
        if (latest.scenario) setScenario(latest.scenario);
      } else {
        setActive(null, null);
      }
    }
  }, [activeMissionId, missions, missionsFetching, setActive, setScenario]);

  const dbConnected = !healthErr && health?.database === "connected";
  const activeMission = missions?.find((m) => m.active_run_id === activeRunId) ?? missions?.[0];
  const isPrerecorded = activeMission?.source_type === "prerecorded";

  return (
    <div className="min-h-screen flex bg-[#111111] text-[#f5f5f4]">
      <aside className="hidden md:flex w-52 shrink-0 flex-col border-r border-[#262626] bg-[#141414]">
        <Link
          href="/dashboard"
          className="flex items-center gap-2.5 px-4 h-14 border-b border-[#262626] hover:bg-[#1a1a1a] transition-colors"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/images/skysentinel-logo.png"
            alt="SkySentinel"
            className="w-7 h-7 object-contain shrink-0"
          />
          <span className="text-sm font-semibold tracking-tight">SkySentinel</span>
        </Link>

        <nav className="flex-1 p-2.5 space-y-0.5">
          {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
            const active = pathname === href || pathname.startsWith(`${href}/`);
            return (
              <Link
                key={href}
                href={href}
                onClick={() => {
                  if (href !== pathname) setNavTarget(href);
                }}
                className={`relative flex items-center gap-2.5 px-3 py-2 text-[13px] transition-colors border ${
                  active || navTarget === href
                    ? "bg-[#1f1f1f] text-[#f5f5f4] border-[#333333]"
                    : "text-[#b4b4bc] border-transparent hover:bg-[#1a1a1a] hover:text-[#f5f5f4]"
                }`}
              >
                {(active || navTarget === href) && (
                  <span className="absolute left-0 top-1.5 bottom-1.5 w-[2px] bg-[#f05a1f]" />
                )}
                <Icon className={`h-4 w-4 ${active || navTarget === href ? "text-[#f05a1f]" : "text-[#8e8e98]"}`} />
                <span>{label}</span>
              </Link>
            );
          })}
        </nav>
      </aside>

      <div className="flex-1 flex flex-col min-w-0 dot-mesh-subtle">
        <header className="sticky top-0 z-20 h-12 shrink-0 border-b border-[#262626] bg-[#111111]/95 backdrop-blur px-4 md:px-6 flex items-center justify-between gap-4">
          {navTarget && navTarget !== pathname && (
            <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-[#262626] overflow-hidden">
              <div className="h-full w-1/2 bg-[#f05a1f] animate-pulse" />
            </div>
          )}
          <div className="flex items-center gap-3">
            <Link href="/dashboard" className="md:hidden text-sm font-semibold text-[#f5f5f4] flex items-center gap-2 shrink-0">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/images/skysentinel-logo.png"
                alt="SkySentinel"
                className="w-6 h-6 object-contain shrink-0"
              />
              SkySentinel
            </Link>
            <span className="inline-flex items-center gap-1.5 text-xs text-[#b4b4bc]">
              <span className={`w-1.5 h-1.5 rounded-full ${dbConnected ? "bg-[#22c55e]" : "bg-[#ef4444]"}`} />
              {dbConnected ? "Online" : "Offline"}
            </span>
            {activeMission && (
              <span className="mono text-[11px] uppercase tracking-[0.12em] text-[#b4b4bc]">
                {isPrerecorded ? "Recorded Footage" : "Simulated"}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 md:hidden">
            {NAV_ITEMS.map(({ href, icon: Icon, label }) => (
              <Link
                key={href}
                href={href}
                aria-label={label}
                className={`p-2 ${pathname === href ? "text-[#f05a1f]" : "text-[#a1a1aa]"}`}
              >
                <Icon className="h-4 w-4" />
              </Link>
            ))}
          </div>
        </header>

        <main className="flex-1 p-4 md:p-5 overflow-x-hidden">{children}</main>
      </div>
    </div>
  );
}
