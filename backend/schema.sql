-- SkySentinel SQLite schema (user_version=2)
-- Designed for parity with PostgreSQL target described in ARCHITECTURE.md.

CREATE TABLE IF NOT EXISTS missions (
    id TEXT PRIMARY KEY,
    threshold_ms INTEGER NOT NULL CHECK(threshold_ms > 0),
    cursor INTEGER NOT NULL DEFAULT -1,
    state TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS mission_control (
    id TEXT PRIMARY KEY REFERENCES missions(id) ON DELETE CASCADE,
    owner_hash TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT 'Untitled patrol',
    scenario TEXT,
    source_type TEXT NOT NULL DEFAULT 'simulated'
        CHECK(source_type IN ('simulated', 'prerecorded', 'runtime')),
    status TEXT NOT NULL
        CHECK(status IN ('manual', 'ready', 'running', 'paused', 'interrupted', 'complete')),
    due_ms INTEGER,
    active_run_id TEXT,
    site_timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    capture_anchor_utc TEXT,
    created_at_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    CHECK((status = 'running') = (due_ms IS NOT NULL)),
    CHECK((status = 'manual') = (scenario IS NULL))
);
CREATE INDEX IF NOT EXISTS next_tick ON mission_control(status, due_ms);
CREATE INDEX IF NOT EXISTS mission_owner ON mission_control(owner_hash, created_at_utc);

CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    parent_run_id TEXT REFERENCES runs(id),
    config_hash TEXT NOT NULL,
    rule_config_json TEXT NOT NULL,
    zones_json TEXT NOT NULL,
    engine_version TEXT NOT NULL DEFAULT 'rules-v2',
    model_version TEXT NOT NULL DEFAULT 'none',
    source_type TEXT NOT NULL DEFAULT 'simulated'
        CHECK(source_type IN ('simulated', 'prerecorded', 'runtime')),
    status TEXT NOT NULL DEFAULT 'ready'
        CHECK(status IN ('manual', 'ready', 'running', 'paused', 'interrupted', 'complete')),
    cursor INTEGER NOT NULL DEFAULT -1,
    total_frames INTEGER,
    change_seq INTEGER NOT NULL DEFAULT 0,
    state_json TEXT NOT NULL DEFAULT '{}',
    created_at_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    completed_at_utc TEXT
);
CREATE INDEX IF NOT EXISTS runs_by_mission ON runs(mission_id, created_at_utc);

-- Keep legacy `frames` table for backward compatibility with starter SQL & rollback tests.
CREATE TABLE IF NOT EXISTS frames (
    mission TEXT REFERENCES missions(id) ON DELETE CASCADE NOT NULL,
    seq INTEGER NOT NULL,
    pts_ms INTEGER NOT NULL,
    object TEXT NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY(mission, seq),
    UNIQUE(mission, pts_ms)
);
CREATE INDEX IF NOT EXISTS object_search ON frames(mission, object, pts_ms);

-- Scoped run frames supporting multiple analysis runs over the same mission observations.
CREATE TABLE IF NOT EXISTS run_frames (
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
    pts_us INTEGER NOT NULL CHECK(pts_us >= 0),
    pts_ms INTEGER NOT NULL CHECK(pts_ms >= 0),
    object TEXT NOT NULL,
    zone TEXT NOT NULL,
    analyzed INTEGER NOT NULL DEFAULT 1 CHECK(analyzed IN (0, 1)),
    content_hash TEXT NOT NULL,
    data_json TEXT NOT NULL,
    PRIMARY KEY(run_id, seq),
    UNIQUE(run_id, pts_us)
);
CREATE INDEX IF NOT EXISTS run_frames_object ON run_frames(run_id, object, pts_us);
CREATE INDEX IF NOT EXISTS run_frames_zone ON run_frames(run_id, zone, pts_us);

CREATE TABLE IF NOT EXISTS telemetry (
    mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    sample_seq INTEGER NOT NULL CHECK(sample_seq >= 0),
    pts_us INTEGER NOT NULL CHECK(pts_us >= 0),
    battery_pct REAL CHECK(battery_pct IS NULL OR (battery_pct >= 0 AND battery_pct <= 100)),
    signal_ok INTEGER NOT NULL DEFAULT 1 CHECK(signal_ok IN (0, 1)),
    altitude_m REAL NOT NULL CHECK(altitude_m >= 0),
    lat REAL,
    lon REAL,
    heading_deg REAL,
    speed_mps REAL,
    mode TEXT NOT NULL DEFAULT 'patrol',
    source_type TEXT NOT NULL DEFAULT 'simulated',
    PRIMARY KEY(run_id, sample_seq)
);
CREATE INDEX IF NOT EXISTS telemetry_pts ON telemetry(run_id, pts_us);

CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
    event_key TEXT NOT NULL,
    rule_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    severity TEXT NOT NULL CHECK(severity IN ('low', 'medium', 'high', 'critical')),
    zone TEXT NOT NULL,
    track_id INTEGER,
    start_seq INTEGER NOT NULL CHECK(start_seq >= 0),
    end_seq INTEGER NOT NULL CHECK(end_seq >= start_seq),
    start_pts_us INTEGER NOT NULL CHECK(start_pts_us >= 0),
    end_pts_us INTEGER NOT NULL CHECK(end_pts_us >= start_pts_us),
    observed_ms INTEGER NOT NULL DEFAULT 0 CHECK(observed_ms >= 0),
    gap_count INTEGER NOT NULL DEFAULT 0 CHECK(gap_count >= 0),
    uncertainty TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL,
    details_json TEXT NOT NULL DEFAULT '{}',
    citation TEXT NOT NULL,
    created_at_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE(run_id, event_key)
);
CREATE INDEX IF NOT EXISTS events_by_run_time ON events(run_id, start_pts_us);
CREATE INDEX IF NOT EXISTS events_by_run_rule ON events(run_id, rule_id, start_pts_us);
CREATE INDEX IF NOT EXISTS events_by_run_zone ON events(run_id, zone, start_pts_us);

-- Legacy `incidents` table kept as a real table so atomic rollback triggers work identically.
CREATE TABLE IF NOT EXISTS incidents (
    mission TEXT NOT NULL,
    start_seq INTEGER NOT NULL,
    alert_seq INTEGER NOT NULL,
    end_seq INTEGER,
    PRIMARY KEY(mission, start_seq),
    FOREIGN KEY(mission, start_seq) REFERENCES frames(mission, seq),
    FOREIGN KEY(mission, alert_seq) REFERENCES frames(mission, seq),
    FOREIGN KEY(mission, end_seq) REFERENCES frames(mission, seq),
    CHECK(start_seq <= alert_seq AND (end_seq IS NULL OR end_seq >= alert_seq))
);
CREATE UNIQUE INDEX IF NOT EXISTS active_gate_episode ON incidents(mission) WHERE end_seq IS NULL;

-- Rich scoped incidents for all rules, lifecycle, risk breakdown, and multi-run simulation lab.
CREATE TABLE IF NOT EXISTS run_incidents (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
    rule_id TEXT NOT NULL,
    episode_key TEXT NOT NULL,
    title TEXT NOT NULL,
    severity TEXT NOT NULL CHECK(severity IN ('low', 'medium', 'high', 'critical')),
    status TEXT NOT NULL DEFAULT 'open'
        CHECK(status IN ('open', 'acknowledged', 'escalated', 'closed')),
    version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
    risk_score INTEGER NOT NULL CHECK(risk_score >= 0 AND risk_score <= 100),
    risk_breakdown_json TEXT NOT NULL,
    uncertainty_notes TEXT NOT NULL DEFAULT '',
    zone TEXT NOT NULL,
    track_id INTEGER,
    start_seq INTEGER NOT NULL CHECK(start_seq >= 0),
    alert_seq INTEGER NOT NULL CHECK(alert_seq >= start_seq),
    end_seq INTEGER CHECK(end_seq IS NULL OR end_seq >= start_seq),
    start_pts_us INTEGER NOT NULL CHECK(start_pts_us >= 0),
    alert_pts_us INTEGER NOT NULL CHECK(alert_pts_us >= start_pts_us),
    end_pts_us INTEGER CHECK(end_pts_us IS NULL OR end_pts_us >= start_pts_us),
    observed_ms INTEGER NOT NULL DEFAULT 0 CHECK(observed_ms >= 0),
    resolution_reason TEXT,
    citation TEXT NOT NULL,
    created_at_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE(run_id, rule_id, zone, episode_key)
);
CREATE INDEX IF NOT EXISTS run_incidents_active ON run_incidents(run_id, status, updated_at_utc);
CREATE INDEX IF NOT EXISTS run_incidents_severity ON run_incidents(run_id, severity, start_pts_us);

CREATE TABLE IF NOT EXISTS incident_evidence (
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    incident_id TEXT NOT NULL REFERENCES run_incidents(id) ON DELETE CASCADE,
    event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    PRIMARY KEY(run_id, incident_id, event_id)
);
CREATE INDEX IF NOT EXISTS evidence_by_event ON incident_evidence(run_id, event_id);

CREATE TABLE IF NOT EXISTS incident_audit (
    id TEXT PRIMARY KEY,
    incident_id TEXT NOT NULL REFERENCES run_incidents(id) ON DELETE CASCADE,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    from_status TEXT NOT NULL,
    to_status TEXT NOT NULL,
    from_version INTEGER NOT NULL,
    to_version INTEGER NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    idempotency_key TEXT,
    created_at_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX IF NOT EXISTS audit_by_incident ON incident_audit(incident_id, created_at_utc);

CREATE TABLE IF NOT EXISTS idempotency_keys (
    owner_hash TEXT NOT NULL,
    scope TEXT NOT NULL,
    key TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    status_code INTEGER NOT NULL,
    response_json TEXT NOT NULL,
    created_at_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY(owner_hash, scope, key)
);

CREATE TABLE IF NOT EXISTS change_log (
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    change_seq INTEGER NOT NULL CHECK(change_seq >= 1),
    mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    entity_id TEXT,
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_at_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY(run_id, change_seq)
);

CREATE TABLE IF NOT EXISTS ai_annotations (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    incident_id TEXT REFERENCES run_incidents(id) ON DELETE CASCADE,
    input_hash TEXT NOT NULL,
    model_version TEXT NOT NULL,
    prompt_version TEXT NOT NULL,
    status TEXT NOT NULL,
    finding TEXT NOT NULL,
    recommendation TEXT NOT NULL,
    evidence_ids_json TEXT NOT NULL DEFAULT '[]',
    cost_usd REAL NOT NULL DEFAULT 0.0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    created_at_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE(run_id, input_hash, model_version, prompt_version)
);

PRAGMA user_version = 2;
