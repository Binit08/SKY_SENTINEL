# SkySentinel · architecture review and build contract

| Issue | Severity | Root cause | Fix |
|---|---|---|---|
| Lost or repeated alert | Critical | Separate queue, DB and socket writes | Commit evidence, state, incident, cursor and change rows together |
| Incorrect evidence | Critical | Wall clock, frame number and media time mixed | One integer media timebase and stable frame keys |
| Cross-reviewer data leak | Critical | Public demo with global mutable missions | Per-session access checks on every operation and media URL |
| False intrusion | Critical | Image polygons move over the ground during flight | Fixed view only, suspend rules on camera change |
| Stale tracking | High | IDs treated as identities | Separate occupancy, raw track and possible identity |
| Broken replay | High | Applying today's rules or late model output to old frames | Freeze input, configuration and analysis versions |
| Memory exhaustion | High | Unbounded frame queues and model per web process | Isolated optional worker, bounded buffers, memory test |
| Dead demo | High | Sleeping services or AI quota | Static sample, active compute, deterministic local rules |
| Inconsistent operator actions | High | Last write wins, stale client state | Expected versions, explicit transitions, audit history |
| Missed deadline | High | Too many services before one working flow | One API, one database and one reviewer journey |

## Decision

Ship a modular monolith. A single writer advances one mission in ordered batches. PostgreSQL holds the authoritative operational state. Keep the local SQLite development adapter until Postgres passes the same tests. Use a single plain dashboard for the first release. A Next.js static export can replace the shell later without changing the API. Defer Redis, distributed agents, pgvector, WebSocket delivery and separate dashboards. The assessment accepts simulated text frames. Label every source as simulated, prerecorded with precomputed detections, or analyzed at runtime.

### Changed flows

    Versioned scenario + clock → frame adapter → normalized observations
                                                ↓
    Optional recording → isolated YOLO/ByteTrack adapter → same format
                                                ↓
    FastAPI mission runner → rules → one PostgreSQL transaction
                                      ├ frame index + telemetry + cursor
                                      ├ episodes + incidents + changes
                                      └ optional enrichment request
    Browser ← snapshot + updates after cursor ← API ← committed data
    Gemini ← bounded enrichment task → validated annotation → later change

    Replay → stored frames + original rule/zone revisions → original evidence
    New threshold → new run over same inputs → separate results, original intact

Current starter stops at SQLite, browser-driven text frames, ordered ingestion, one occupancy rule, search and reload. Everything below is a target unless demonstrated by tests.

## Execution and recovery

* Move the scenario and clock to the API before public release. Serve the next due batch from immutable fixtures, never trust an anonymous client to submit detections. In one short transaction lock the mission row, read its next frame, compute deterministic changes, write state and advance its cursor. No network calls under the lock. After restart continue from the last commit. A paused clock does not accrue dwell. Cap catch-up batches at 25 frames. After downtime resume from stored media time with a visible interruption.
* Enforce unique (session_id, request_key) on mission creation. Store a request hash and result. Same key plus different input returns 409. Use (run_id,frame_seq) and content hash for ingestion. Identical retries return current state. Reject unknown holes. Write explicit unknown observations for unavailable samples.
* For optional expensive jobs use a PostgreSQL jobs table. Claim queued or expired jobs with FOR UPDATE SKIP LOCKED, increment lease generation, heartbeat every 10 s, lease 30 s. Publish only if the lease owner, generation, expiry and cancellation status still match under lock. Stage each attempt separately. Restart a short video from zero after a crash, never restore ByteTrack from a frame number. Atomically select the completed attempt. Two attempts maximum.
* A mission-local counter increments inside the same transaction as its change rows under the mission lock. An ordinary database sequence can commit out of order. Snapshot and high-water mark come from one consistent read. Poll every second while active, every 5 s while idle. One request in flight. Skip duplicate revisions, discard obsolete mission responses, refresh snapshot on a gap or expired cursor. Advance only to the last applied revision. Keep video playback position independent of applied revision. Mark disconnected after 3 s without active updates and display last committed time.
* FastAPI and PostgreSQL remain single points of availability in this topology. On database failure stop ingestion and writes, return 503 and show stale status. A separate static sample can still demonstrate read-only replay if deployed. A cache cannot acknowledge an incident. Treat database recovery, backups and region failover as separate production work.

## Time, zones and tracking

* Persist original frame sequence, decode source, PTS and rational time base. Sort by presentation order with sequence as tie breaker. Normalize pts_us = round((pts - origin_pts) × time_base × 1,000,000). Do not use frame index divided by nominal FPS for variable-rate video. Reject invalid timelines or split discontinuities into segments. Starter time is exactly one synthetic second per step.
* Map media time to UTC using a capture anchor, with site IANA timezone for nightly rules. If the anchor is unknown, disable after-hours decisions. Use telemetry from the latest sample at or before frame time, maximum age 1 s. Store that sample's ID and age, flag older data unknown. Never substitute future or zero coordinates. Late corrections require a new analysis run. Replay seeks to the nearest preceding keyframe and decodes forward to the requested frame. Overlay only matching stored evidence. Missing evidence stays missing.
* Store normalized polygons in unpadded, orientation-correct source coordinates. Undo letterboxing for detections and browser scaling for clicks. Version polygons with source dimensions and calibration. Use bottom center as a ground contact approximation. Require two consecutive valid inside samples to confirm entry and two outside to exit. Boundary points retain previous state. On camera motion, zoom or scene cut suspend fixed-view rules and require a new calibration. Drone GPS alone cannot locate a person.
* Raw IDs are scoped to run, segment and tracker instance. The P0 rule measures any person at the gate. A changed ID cannot restart the timer. Only adjacent confirmed samples contribute time. Two unknown 1 Hz samples are tolerated with no time credit, the third ends continuity at last sighting. Confirmed clear immediately ends the scripted episode. Two different people can maintain occupancy. Do not call it individual loitering.
* Optional individual rule uses one-to-one tracklet matching within 2 s, same class, predicted box IoU at least 0.5 and a unique candidate in both directions. Treat as provisional. When ambiguous freeze individual evidence, preserve zone episode and show uncertainty. Never infer reliable re-identification from color or raw ID. Tune matching and entry persistence on labeled clips.
* Recorded processing runs at its own speed. Index all frames, select first frame per 200 ms time bucket for inference, block decode at two queued samples. Live processing keeps one executing and one pending sample. Replace the oldest pending sample, mark it superseded. Skip pending samples older than 500 ms and never backdate a live alert from results over 1 s late. Use one ordered tracker per stream. Track missed slots in media time. Reinitialize after a discontinuity or gap over 2 s. Flag stale coverage and suspend dwell across missing samples. Index metadata independently in batches of 100 or 250 ms. At 2,000 buffered metadata rows stop intake and record a coverage gap on recovery. Never promise complete indexing for an interrupted live stream.

## AI contract

Rules create alerts without Gemini. Use SQL or templates for precise questions. After commit, request one optional annotation for the first confirmed restricted entry or occupancy threshold per episode, with at most three evidence rows. Suppress duplicates by run, episode, input hash, model and prompt version. One mission summary on completion. Allow semantic questions only after retrieval. Treat captions as untrusted data. No direct model writes, arbitrary SQL, external tools or automated actions.

Proposed per mission limit is 6 incident calls, 1 summary and 3 semantic questions. Reserve up to 2,000 input and 512 total billable output tokens per call including thinking. Text only. Preflight input length and constrain output, otherwise skip. At Gemini 3.1 Flash-Lite standard prices of $0.25 and $1.50 per million respectively, maximum estimated token spend is $0.01268 for ten such calls. Set a $0.02 mission and $1 project daily application budget. Reserve atomically before sending, retain the reservation on uncertain failures, record usage and check current pricing before enabling. Disable automatic retries. Use 4 s total deadline, stop for 60 s after three consecutive failures or longer Retry-After. On timeout, quota, safety block or invalid output retain deterministic recommendation and mark enrichment unavailable. Pricing reference https://ai.google.dev/gemini-api/docs/pricing

Strict proposed annotation schema, validated again by the API

```json
{
  "type":"object","additionalProperties":false,
  "required":["status","finding","recommendation","evidence_ids"],
  "properties":{
    "status":{"enum":["supported","insufficient_evidence"]},
    "finding":{"enum":["gate_occupied","restricted_entry","unknown"]},
    "recommendation":{"enum":["review_footage","verify_access","none"]},
    "evidence_ids":{"type":"array","maxItems":3,"items":{"type":"string"}}
  }
}
```

Supported requires at least one supplied, authorized ID, matching rule and compatible recommendation. Otherwise return unknown, none and an empty list. Render facts from stored fields. Discard stale annotations after config changes. Counts use parameterized SQL over distinct episodes, never raw detections. Report first/last observed timestamps, analysis coverage and whether a time range is incomplete. Return “Insufficient evidence” for missing coverage, unsupported identity, authorization or intent. Only claim zero observed matches for a fully searched interval. Use simple text filters first. Optional pgvector retrieves semantic candidates inside the authorized run only. Never derive counts from top-k. The server builds clickable citations from validated records in this exact format

    [run=R12 | event=E04 | frames=4–16 | t=00:00:04.000–00:00:16.000]

## PostgreSQL and API target

* sessions → missions → runs. Freeze source hash, clock, ruleset, zone revision, model and engine version per run. Composite foreign keys include run_id to prevent cross-run evidence. Frames PK (run_id,seq), index (run_id,pts_us,seq). Telemetry unique (mission_id,sample_seq), index (mission_id,pts_us). Check nonnegative times, confidence in [0,1], valid dimensions and ordered intervals.
* Detections FK to frames and tracks. Index (run_id,class,frame_seq) and (run_id,track_id,frame_seq). Events FK to zone version and start/end frames. Index (run_id,zone_version,start_us), (run_id,kind,start_us) and (run_id,track_id,start_us). Incident evidence join PK (run_id,incident_id,event_id) plus reverse lookup. Unique (run_id,rule_version,zone_version,episode_key) with all components non-null. Alert uniqueness by incident and reason. Index active incidents by run, status and updated_at.
* Episode end and operator resolution are separate. Enforce open → acknowledged → escalated → closed or acknowledged → closed. Dismissal closes an acknowledged case with reason. Escalated cases require a resolution. Closed is terminal. Lock row, check If-Match version, validate transition and write append-only actor, reason, old/new version and change record atomically. Return 412 on stale version and 409 on invalid transition. Avoid reopening a dismissed episode on its next frame.
* GET /health/live checks process only. GET /health/ready checks schema and DB with 1 s deadline. Report optional provider degradation separately. POST /missions, GET /missions/{id}, GET /missions/{id}/frames?object=truck&start_ms=0&end_ms=3000 exist locally. Add POST /missions/{id}/start, /pause, /resume and GET /runs/{id}/snapshot, /changes?after=42&limit=100, /incidents, /events, /evidence/{id}. Add POST /incidents/{id}/acknowledge, /escalate, /dismiss, /close with idempotency keys. Add POST /runs/{id}/questions, GET /jobs/{id} with processed, total, phase, heartbeat and error, POST /jobs/{id}/cancel. Optional WSS /runs/{id}/stream?after=42 reads the same durable change log. Heartbeat 15 s, reconnect after 1/2/4/8/15 s with jitter, resnapshot on 410 via HTTP. Avoid separate replay and live queues.

## Hosting decision and release tests

Local code is deliberately single-user. For public review use Vercel for static assets, direct HTTPS to one always-on paid Render 1 CPU / 2 GB FastAPI service with one Uvicorn process, and Supabase Pro PostgreSQL in the nearest common region via TLS session pooler, pool size 3 plus 1 overflow. Use versioned migrations before traffic. Keep all private credentials on Render. No PyTorch in the API image. If needed run YOLO11n offline and ship versioned output with the matching clip. Only enable hosted inference on a separate measured worker with concurrency one, a preloaded model and peak RSS below 70% of its RAM during repeated worst-case runs. Reject unbounded uploads. Do not promise free-tier uptime. Check https://render.com/docs/free and https://supabase.com/pricing before deciding.

Use short-lived opaque demo session tokens in Authorization headers, scope all reads and writes, enforce exact production origin CORS including OPTIONS, If-Match and Idempotency-Key. Expose ETag. Disable public DB table access, enforce private media paths, signed reads and duration limits. Allow one active run per session and rate-limit creation. Avoid tokens in query strings. Optional WSS goes directly to Render with origin validation and first-message authentication. Keep uploads disabled until validated. Smoke-test two incognito users, idle restart, stale client, quota failure, missing secrets, DB outage, replay, concurrent requests, reload and mobile width. Log run, seq, lag, gaps, failed retries and token usage without media or secrets.

## 48-hour checklist in elapsed time

P0 is the reviewable assignment. P1 is optional after P0 passes. P2 follows submission. Protect rest and report time.

- [ ] H00–03 P0. Freeze spec, three requirements, two scenarios, expected outputs, assumptions and prompt history. Run starter tests.
- [ ] H03–08 P0. Move fixture to server, persist clock, add time and safety rules, dynamic inputs and evidence view. Exercise refresh and replay.
- [ ] H08–13 P0. Add session isolation, Postgres migration and adapter, readiness, first hosted smoke test. If split hosting is unavailable serve same-origin assets on one persistent host with durable DB.
- [ ] H13–17 P0. Verify duplicate retries, intermittent feed, midnight boundary, two simultaneous users, DB recovery and object/time queries. Capture report evidence.
- [ ] H17–24 Rest. Keep the last tested build available.
- [ ] H24–28 P0. Recheck public link after idle. Compare per-frame baseline with episode alerts on held-out labeled scenarios. Record false alarms and missed episodes. Freeze fallback build.
- [ ] H28–33 P1 only if P0 passes. Add evidence-bound questions and one sentence summary. Attempt one precomputed real clip only with spare time. Revert any failing extension.
- [ ] H33–37 P0. Freeze code. Verify cold browser, disabled Gemini, permission boundaries, test metrics and links. Reject unreproducible performance claims.
- [ ] H37–41 P0. Finish short report with spec, flow diagram, assumptions, testing, measurements, AI use, limitations and scale.
- [ ] H41–45 P0. Record 5–8 minutes in your own voice, approximately 80% demo and 20% process.
- [ ] H45–48 P0. Test deployed app, Drive report and voiced recording in private browsing. Submit three links through the portal with buffer.
- [ ] P2 after review. Revisit arbitrary live streams, advanced re-identification, Redis, pgvector, distributed workers and high availability only against measured needs.
