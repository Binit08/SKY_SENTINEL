# PostgreSQL parity schema for Supabase / production deployments
# Mirrors backend/schema.sql (SQLite local dev adapter) with Postgres types and constraints.

CREATE TABLE IF NOT EXISTS missions (
    id TEXT PRIMARY KEY,
    threshold_ms INTEGER NOT NULL CHECK (threshold_ms > 0),
    cursor INTEGER NOT NULL DEFAULT -1,
    state JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS mission_control (
    id TEXT PRIMARY KEY REFERENCES missions(id) ON DELETE CASCADE,
    owner_hash TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT 'Untitled patrol',
    scenario TEXT,
    source_type TEXT NOT NULL DEFAULT 'simulated'
        CHECK (source_type IN ('simulated', 'prerecorded', 'runtime')),
    status TEXT NOT NULL
        CHECK (status IN ('manual', 'ready', 'running', 'paused', 'interrupted', 'complete')),
    due_ms BIGINT,
    active_run_id TEXT,
    site_timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    capture_anchor_utc TIMESTAMPTZ,
    created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((status = 'running') = (due_ms IS NOT NULL)),
    CHECK ((status = 'manual') = (scenario IS NULL))
);
CREATE INDEX IF NOT EXISTS next_tick ON mission_control(status, due_ms);
CREATE INDEX IF NOT EXISTS mission_owner ON mission_control(owner_hash, created_at_utc DESC);

CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    parent_run_id TEXT REFERENCES runs(id),
    config_hash TEXT NOT NULL,
    rule_config_json JSONB NOT NULL,
    zones_json JSONB NOT NULL,
    engine_version TEXT NOT NULL DEFAULT 'rules-v2',
    model_version TEXT NOT NULL DEFAULT 'none',
    source_type TEXT NOT NULL DEFAULT 'simulated'
        CHECK (source_type IN ('simulated', 'prerecorded', 'runtime')),
    status TEXT NOT NULL DEFAULT 'ready'
        CHECK (status IN ('manual', 'ready', 'running', 'paused', 'interrupted', 'complete')),
    cursor INTEGER NOT NULL DEFAULT -1,
    total_frames INTEGER,
    change_seq BIGINT NOT NULL DEFAULT 0,
    state_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at_utc TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS run_frames (
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
    pts_us BIGINT NOT NULL CHECK (pts_us >= 0),
    pts_ms BIGINT NOT NULL CHECK (pts_ms >= 0),
    object TEXT NOT NULL,
    zone TEXT NOT NULL,
    analyzed BOOLEAN NOT NULL DEFAULT TRUE,
    content_hash TEXT NOT NULL,
    data_json JSONB NOT NULL,
    PRIMARY KEY (run_id, seq),
    UNIQUE (run_id, pts_us)
);
CREATE INDEX IF NOT EXISTS run_frames_object ON run_frames(run_id, object, pts_us);

CREATE TABLE IF NOT EXISTS telemetry (
    mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    sample_seq INTEGER NOT NULL CHECK (sample_seq >= 0),
    pts_us BIGINT NOT NULL CHECK (pts_us >= 0),
    battery_pct REAL CHECK (battery_pct IS NULL OR (battery_pct >= 0 AND battery_pct <= 100)),
    signal_ok BOOLEAN NOT NULL DEFAULT TRUE,
    altitude_m REAL NOT NULL CHECK (altitude_m >= 0),
    lat DOUBLE PRECISION,
    lon DOUBLE PRECISION,
    heading_deg REAL,
    speed_mps REAL,
    mode TEXT NOT NULL DEFAULT 'patrol',
    source_type TEXT NOT NULL DEFAULT 'simulated',
    PRIMARY KEY (run_id, sample_seq)
);

CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
    event_key TEXT NOT NULL,
    rule_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
    zone TEXT NOT NULL,
    track_id INTEGER,
    start_seq INTEGER NOT NULL CHECK (start_seq >= 0),
    end_seq INTEGER NOT NULL CHECK (end_seq >= start_seq),
    start_pts_us BIGINT NOT NULL CHECK (start_pts_us >= 0),
    end_pts_us BIGINT NOT NULL CHECK (end_pts_us >= start_pts_us),
    observed_ms BIGINT NOT NULL DEFAULT 0 CHECK (observed_ms >= 0),
    gap_count INTEGER NOT NULL DEFAULT 0 CHECK (gap_count >= 0),
    uncertainty TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL,
    details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    citation TEXT NOT NULL,
    created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (run_id, event_key)
);

CREATE TABLE IF NOT EXISTS run_incidents (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
    rule_id TEXT NOT NULL,
    episode_key TEXT NOT NULL,
    title TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
    status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'acknowledged', 'escalated', 'closed')),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    risk_score INTEGER NOT NULL CHECK (risk_score >= 0 AND risk_score <= 100),
    risk_breakdown_json JSONB NOT NULL,
    uncertainty_notes TEXT NOT NULL DEFAULT '',
    zone TEXT NOT NULL,
    track_id INTEGER,
    start_seq INTEGER NOT NULL CHECK (start_seq >= 0),
    alert_seq INTEGER NOT NULL CHECK (alert_seq >= start_seq),
    end_seq INTEGER CHECK (end_seq IS NULL OR end_seq >= start_seq),
    start_pts_us BIGINT NOT NULL CHECK (start_pts_us >= 0),
    alert_pts_us BIGINT NOT NULL CHECK (alert_pts_us >= start_pts_us),
    end_pts_us BIGINT CHECK (end_pts_us IS NULL OR end_pts_us >= start_pts_us),
    observed_ms BIGINT NOT NULL DEFAULT 0 CHECK (observed_ms >= 0),
    resolution_reason TEXT,
    citation TEXT NOT NULL,
    created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (run_id, rule_id, zone, episode_key)
);

CREATE TABLE IF NOT EXISTS incident_evidence (
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    incident_id TEXT NOT NULL REFERENCES run_incidents(id) ON DELETE CASCADE,
    event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    PRIMARY KEY (run_id, incident_id, event_id)
);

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
    created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS change_log (
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    change_seq BIGINT NOT NULL CHECK (change_seq >= 1),
    mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    entity_id TEXT,
    payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at_utc TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (run_id, change_seq)
);
