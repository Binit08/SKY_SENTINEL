import type {
  AnalystAnswer,
  BenchmarkReport,
  EvidenceBundle,
  Frame,
  HealthStatus,
  Incident,
  IncidentAnnotation,
  MissionListItem,
  MissionSummaryReport,
  RuleConfig,
  RunComparison,
  RunSnapshot,
  RunSummaryItem,
  ScenarioMeta,
  TelemetrySample,
  ZoneConfig,
} from "./types";

const FRIENDLY_FIELDS: Record<string, string> = {
  gate_occupancy_s: "Gate occupancy wait",
  loitering_s: "Loitering wait",
  crowd_threshold: "Crowd alert threshold",
  low_battery_pct: "Low battery alert",
  persistence_frames: "Confirm frames",
  max_gap_frames: "Gap tolerance",
  after_hours_start_hour: "After-hours start",
  after_hours_end_hour: "After-hours end",
  site_timezone: "Site timezone",
  threshold_s: "Threshold",
};

function formatFieldLabel(loc: (string | number)[] | undefined): string {
  if (!Array.isArray(loc)) return "";
  const key = [...loc].reverse().find((p) => typeof p === "string" && p !== "body" && p !== "query" && p !== "rule_config");
  if (typeof key !== "string") return "";
  return FRIENDLY_FIELDS[key] ?? key.replace(/_/g, " ");
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers || {}),
    },
    cache: "no-store",
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const data = (await res.json()) as {
        detail?: string | { loc?: (string | number)[]; msg?: string }[];
      };
      if (typeof data.detail === "string" && data.detail.trim()) {
        detail = data.detail;
      } else if (Array.isArray(data.detail) && data.detail.length > 0) {
        detail = data.detail
          .map((item) => {
            const label = formatFieldLabel(item.loc);
            const msg = (item.msg ?? "invalid value").replace(/^Input should be /, "Must be ");
            return label ? `${label}: ${msg}` : msg;
          })
          .join(" · ");
      }
    } catch {
      // ignore non-JSON error bodies
    }
    throw new Error(detail);
  }
  return (await res.json()) as T;
}

export const skyApi = {
  health: () => req<HealthStatus>("/api/health"),
  scenarios: () => req<ScenarioMeta[]>("/api/scenarios"),
  listMissions: () => req<MissionListItem[]>("/api/missions"),
  createMission: (payload: {
    scenario: "north-gate-v1" | "night-yard-v1" | "outdoor-real-v1";
    threshold_s: number;
    title?: string;
    rule_config?: RuleConfig;
    zones?: ZoneConfig[];
  }) =>
    req<RunSnapshot>("/api/missions", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  startMission: (mid: string) =>
    req<RunSnapshot>(`/api/missions/${encodeURIComponent(mid)}/start`, { method: "POST" }),
  pauseMission: (mid: string) =>
    req<RunSnapshot>(`/api/missions/${encodeURIComponent(mid)}/pause`, { method: "POST" }),
  resumeMission: (mid: string) =>
    req<RunSnapshot>(`/api/missions/${encodeURIComponent(mid)}/resume`, { method: "POST" }),
  listRuns: (mid: string) =>
    req<RunSummaryItem[]>(`/api/missions/${encodeURIComponent(mid)}/runs`),
  telemetry: (mid: string, runId?: string) =>
    req<TelemetrySample[]>(
      `/api/missions/${encodeURIComponent(mid)}/telemetry${runId ? `?run_id=${encodeURIComponent(runId)}` : ""}`
    ),
  runSnapshot: (runId: string) =>
    req<RunSnapshot>(`/api/runs/${encodeURIComponent(runId)}/snapshot`),
  runFrames: (runId: string, params?: { object?: string; zone?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.object) qs.set("object", params.object);
    if (params?.zone) qs.set("zone", params.zone);
    qs.set("limit", String(params?.limit ?? 500));
    return req<Frame[]>(`/api/runs/${encodeURIComponent(runId)}/frames?${qs.toString()}`);
  },
  runIncidents: (
    runId: string,
    params?: { status?: string; severity?: string; zone?: string }
  ) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.severity) qs.set("severity", params.severity);
    if (params?.zone) qs.set("zone", params.zone);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return req<Incident[]>(`/api/runs/${encodeURIComponent(runId)}/incidents${suffix}`);
  },
  incidentDetail: (runId: string, incId: string) =>
    req<Incident>(
      `/api/runs/${encodeURIComponent(runId)}/incidents/${encodeURIComponent(incId)}`
    ),
  evidenceBundle: (runId: string, eventId: string, padFrames = 2) =>
    req<EvidenceBundle>(
      `/api/runs/${encodeURIComponent(runId)}/evidence/${encodeURIComponent(eventId)}?pad_frames=${padFrames}`
    ),
  incidentAction: (
    runId: string,
    incId: string,
    action: "acknowledge" | "escalate" | "dismiss" | "close",
    version: number,
    reason: string,
    actor = "operator"
  ) =>
    req<Incident>(
      `/api/runs/${encodeURIComponent(runId)}/incidents/${encodeURIComponent(incId)}/${action}`,
      {
        method: "POST",
        headers: {
          "If-Match": `"${version}"`,
          "Idempotency-Key": `${incId}-${action}-v${version}-${Date.now()}`,
        },
        body: JSON.stringify({ reason, actor }),
      }
    ),
  rerun: (runId: string, label: string, ruleConfig: RuleConfig, zones?: ZoneConfig[]) =>
    req<RunSnapshot>(`/api/runs/${encodeURIComponent(runId)}/rerun`, {
      method: "POST",
      body: JSON.stringify({ label, rule_config: ruleConfig, zones }),
    }),
  askQuestion: (runId: string, question: string) =>
    req<AnalystAnswer>(`/api/runs/${encodeURIComponent(runId)}/questions`, {
      method: "POST",
      body: JSON.stringify({ question }),
    }),
  annotateIncident: (runId: string, incId: string) =>
    req<IncidentAnnotation>(
      `/api/runs/${encodeURIComponent(runId)}/incidents/${encodeURIComponent(incId)}/annotate`,
      { method: "POST" }
    ),
  runSummary: (runId: string) =>
    req<MissionSummaryReport>(`/api/runs/${encodeURIComponent(runId)}/summary`),
  compareRuns: (runA: string, runB: string) =>
    req<RunComparison>(
      `/api/runs/${encodeURIComponent(runA)}/compare/${encodeURIComponent(runB)}`
    ),
  latestBenchmarks: () => req<BenchmarkReport>("/api/benchmarks/latest"),
  runBenchmarks: () => req<BenchmarkReport>("/api/benchmarks/run", { method: "POST" }),
};

export function fmtSeq(seq: number | null | undefined): string {
  const s = Math.max(0, Number(seq ?? 0));
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

export function extractCitationSeq(citation: string): number | null {
  const m = citation.match(/frames=(\d+)/);
  return m ? Number(m[1]) : null;
}

export function severityClass(severity: string): string {
  switch (severity) {
    case "critical":
      return "bg-red-500/15 text-red-400 border-red-500/40";
    case "high":
      return "bg-amber-500/15 text-amber-300 border-amber-500/40";
    case "medium":
      return "bg-orange-500/15 text-[#ff8b5e] border-orange-500/40";
    default:
      return "bg-zinc-500/15 text-zinc-300 border-zinc-500/40";
  }
}

export function statusClass(status: string): string {
  switch (status) {
    case "open":
    case "running":
      return "bg-emerald-500/15 text-emerald-300 border-emerald-500/40";
    case "acknowledged":
    case "paused":
      return "bg-orange-500/15 text-[#ff8b5e] border-orange-500/40";
    case "escalated":
    case "interrupted":
      return "bg-red-500/15 text-red-400 border-red-500/40";
    case "closed":
    case "complete":
      return "bg-zinc-700/20 text-zinc-300 border-zinc-500/35";
    default:
      return "bg-zinc-700/25 text-zinc-300 border-slate-600/40";
  }
}
