export type SourceType = "simulated" | "prerecorded" | "runtime";
export type Severity = "low" | "medium" | "high" | "critical";
export type IncidentStatus = "open" | "acknowledged" | "escalated" | "closed";
export type MissionStatus = "manual" | "ready" | "running" | "paused" | "interrupted" | "complete";

export interface Detection {
  object: "person" | "car" | "truck" | "motorcycle" | "bicycle" | "bus";
  raw_id: number | null;
  confidence: number;
  zone: string;
  bbox: [number, number, number, number] | null;
}

export interface Frame {
  seq: number;
  pts_ms: number;
  pts_us?: number;
  object: string;
  raw_id: number | null;
  zone: string;
  altitude_m: number;
  description: string;
  battery_pct?: number | null;
  signal_ok?: boolean | null;
  lat?: number | null;
  lon?: number | null;
  heading_deg?: number | null;
  speed_mps?: number | null;
  people_count?: number | null;
  detections?: Detection[] | null;
  analyzed?: boolean;
  in_event?: boolean;
}

export interface ZoneConfig {
  id: string;
  name: string;
  kind: "gate" | "restricted" | "yard" | "perimeter";
  sensitivity: number;
  polygon: [number, number][];
}

export interface RuleConfig {
  gate_occupancy_s: number;
  loitering_s: number;
  crowd_threshold: number;
  low_battery_pct: number;
  signal_loss_frames: number;
  persistence_frames: number;
  max_gap_frames: number;
  after_hours_start_hour: number;
  after_hours_end_hour: number;
  site_timezone: string;
  enable_gate_occupancy: boolean;
  enable_loitering: boolean;
  enable_restricted_zone: boolean;
  enable_after_hours: boolean;
  enable_vehicle_intrusion: boolean;
  enable_crowd_formation: boolean;
  enable_low_battery: boolean;
  enable_signal_loss: boolean;
  deduplicate_episodes: boolean;
}

export interface RiskBreakdown {
  zone_sensitivity: number;
  time_of_occurrence: number;
  activity_duration: number;
  behavior_pattern: number;
  prior_incidents: number;
  total: number;
  severity: Severity;
}

export interface EventRecord {
  id: string;
  run_id?: string;
  rule_id: string;
  kind: string;
  severity: Severity;
  zone: string;
  track_id: number | null;
  start_seq: number;
  end_seq: number;
  start_pts_us: number;
  end_pts_us: number;
  observed_ms: number;
  gap_count: number;
  uncertainty: string;
  summary: string;
  details: Record<string, unknown>;
  citation: string;
}

export interface IncidentAudit {
  id: string;
  incident_id: string;
  run_id: string;
  actor: string;
  action: string;
  from_status: string;
  to_status: string;
  from_version: number;
  to_version: number;
  reason: string;
  created_at_utc: string;
}

export interface Incident {
  id: string;
  run_id: string;
  mission_id: string;
  rule_id: string;
  episode_key: string;
  title: string;
  severity: Severity;
  status: IncidentStatus;
  version: number;
  risk_score: number;
  risk_breakdown: RiskBreakdown;
  uncertainty_notes: string;
  recommendation?: string;
  zone: string;
  track_id: number | null;
  start_seq: number;
  alert_seq: number;
  end_seq: number | null;
  start_pts_us: number;
  alert_pts_us: number;
  end_pts_us: number | null;
  observed_ms: number;
  resolution_reason: string | null;
  citation: string;
  created_at_utc: string;
  updated_at_utc: string;
  evidence?: EventRecord[];
  audit?: IncidentAudit[];
}

export interface TelemetrySample {
  mission_id: string;
  run_id: string;
  sample_seq: number;
  pts_us: number;
  battery_pct: number | null;
  signal_ok: number;
  altitude_m: number;
  lat: number | null;
  lon: number | null;
  heading_deg: number | null;
  speed_mps: number | null;
  mode: string;
  source_type: SourceType;
}

export interface ScenarioMeta {
  name: "north-gate-v1" | "night-yard-v1" | "outdoor-real-v1";
  title: string;
  description: string;
  source_type: SourceType;
  capture_anchor_utc: string;
  site_timezone: string;
  duration_s: number;
  highlights: string[];
  zones: ZoneConfig[];
  model_version?: string;
  video_url?: string | null;
}

export interface MissionListItem {
  id: string;
  title: string;
  scenario: string | null;
  source_type: SourceType;
  status: MissionStatus;
  active_run_id: string;
  site_timezone: string;
  capture_anchor_utc: string | null;
  created_at_utc: string;
  updated_at_utc: string;
  cursor: number;
  threshold_ms: number;
  open_incidents: number;
}

export interface RunSnapshot {
  run_id: string;
  mission_id: string;
  mission_title: string;
  label: string;
  parent_run_id: string | null;
  scenario: string | null;
  source_type: SourceType;
  status: MissionStatus;
  engine_version: string;
  model_version: string;
  video_url?: string | null;
  config_hash: string;
  rule_config: RuleConfig;
  zones: ZoneConfig[];
  site_timezone: string;
  capture_anchor_utc: string | null;
  cursor: number;
  total_frames: number | null;
  change_seq: number;
  event_count: number;
  open_incidents_count: number;
  latest_frame: Frame | null;
  latest_telemetry: TelemetrySample | null;
  state: {
    observed_ms: number;
    after_hours: boolean | null;
    local_time: string | null;
    last_zone: string | null;
    last_object: string | null;
    active_raw_ids: Record<string, number>;
  };
  incidents: Incident[];
}

export interface HealthStatus {
  status: string;
  database: string;
  engine_version: string;
  ai_provider: {
    name: string;
    configured: boolean;
    model?: string;
    circuit_breaker?: string;
    status: string;
  };
  video_pipeline: {
    status: string;
    note: string;
  };
}

export interface RunSummaryItem {
  id: string;
  mission_id: string;
  label: string;
  parent_run_id: string | null;
  config_hash: string;
  engine_version: string;
  model_version: string;
  source_type: SourceType;
  status: MissionStatus;
  cursor: number;
  total_frames: number | null;
  change_seq: number;
  created_at_utc: string;
  completed_at_utc: string | null;
  incident_count: number;
  event_count: number;
}

export interface EvidenceBundle {
  event: EventRecord;
  frames: Frame[];
  telemetry: TelemetrySample[];
}

export interface AnalystAnswer {
  run_id: string;
  question: string;
  mode: "deterministic_sql" | "gemini_grounded" | "gemini_agent";
  model?: string;
  status: "supported" | "insufficient_evidence";
  answer: string;
  citations: string[];
  follow_ups: string[];
  tools_used: string[];
  agent_steps?: {
    tool: string;
    args: Record<string, unknown>;
    summary: string;
  }[];
  coverage_pct: number;
  cost_usd?: number;
  tokens?: { input: number; output: number };
}

export interface IncidentAnnotation {
  id: string;
  run_id: string;
  incident_id: string;
  mode: "deterministic_fallback" | "gemini_grounded" | "cached";
  fallback_reason?: string | null;
  status: "supported" | "insufficient_evidence";
  finding: "gate_occupied" | "restricted_entry" | "unknown";
  recommendation: "review_footage" | "verify_access" | "none";
  evidence_ids: string[];
  cost_usd: number;
  citation: string;
}

export interface MissionSummaryReport {
  run_id: string;
  mission_id: string;
  mission_title: string;
  scenario: string | null;
  source_type: SourceType;
  status: MissionStatus;
  engine_version: string;
  config_hash: string;
  one_sentence_summary: string;
  total_frames: number;
  analyzed_frames: number;
  unknown_frames: number;
  coverage_pct: number;
  incident_count: number;
  incidents_by_rule: Record<string, number>;
  incidents_by_status: Record<string, number>;
  top_incidents: {
    id: string;
    rule_id: string;
    title: string;
    severity: Severity;
    status: IncidentStatus;
    risk_score: number;
    zone: string;
    citation: string;
    uncertainty_notes: string;
    recommendation?: string;
  }[];
  telemetry: {
    samples: number;
    min_battery_pct: number | null;
    max_battery_pct: number | null;
    min_altitude_m: number | null;
    max_altitude_m: number | null;
    signal_lost_samples: number;
  };
  citations: string[];
  uncertainty_flags: string[];
}

export interface RunComparison {
  mission_id: string;
  label_a: string;
  label_b: string;
  config_hash_a: string;
  config_hash_b: string;
  run_a: {
    run_id: string;
    incident_count: number;
    event_count: number;
    by_rule: Record<string, number>;
    by_severity: Record<string, number>;
    avg_risk_score: number;
    max_risk_score: number;
  };
  run_b: {
    run_id: string;
    incident_count: number;
    event_count: number;
    by_rule: Record<string, number>;
    by_severity: Record<string, number>;
    avg_risk_score: number;
    max_risk_score: number;
  };
  delta: {
    incident_count: number;
    event_count: number;
    avg_risk_score: number;
    dedup_ratio: number;
  };
}

export interface BenchmarkReport {
  generated_at_utc: string;
  engine_version: string;
  source: string;
  experiments: {
    id: string;
    title: string;
    metric_note?: string;
    pricing_note?: string;
    rows: Record<string, unknown>[];
  }[];
}

export const DEFAULT_RULE_CONFIG: RuleConfig = {
  gate_occupancy_s: 10,
  loitering_s: 120,
  crowd_threshold: 5,
  low_battery_pct: 20,
  signal_loss_frames: 3,
  persistence_frames: 2,
  max_gap_frames: 2,
  after_hours_start_hour: 22,
  after_hours_end_hour: 6,
  site_timezone: "Asia/Kolkata",
  enable_gate_occupancy: true,
  enable_loitering: true,
  enable_restricted_zone: true,
  enable_after_hours: true,
  enable_vehicle_intrusion: true,
  enable_crowd_formation: true,
  enable_low_battery: true,
  enable_signal_loss: true,
  deduplicate_episodes: true,
};
