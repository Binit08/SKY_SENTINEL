"""Milestone 1 test suite covering v2 rules, lifecycle, risk scoring, runs, and security."""
import re
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

import app
from backend.models import Frame, RuleConfig
from backend.rules import format_citation, is_after_hours, score_incident
from backend.scenarios import DEFAULT_ZONES


CITATION_RE = re.compile(
    r"^\[run=[^|\s]+ \| event=[^|\s]+ \| frames=\d+–\d+ \| t=\d{2}:\d{2}:\d{2}\.\d{3}–\d{2}:\d{2}:\d{2}\.\d{3}\]$"
)


class V2Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        old_db = app.DB
        self.addCleanup(setattr, app, "DB", old_db)
        app.DB = tmp.name + "/v2.sqlite"
        self.clock = self.enterContext(patch.object(app, "clock_ms", return_value=0))
        self.client = TestClient(app.app)
        self.addCleanup(self.client.close)

    def tick(self, ms: int):
        self.clock.return_value += ms
        app.run_due()


class RuleAndRiskUnitTests(unittest.TestCase):
    def test_after_hours_midnight_wrap_and_missing_anchor(self):
        cfg = RuleConfig(after_hours_start_hour=22, after_hours_end_hour=6, site_timezone="Asia/Kolkata")
        # 2026-12-18T20:45:00Z == 2026-12-19 02:15 IST (after-hours)
        flag, note = is_after_hours("2026-12-18T20:45:00Z", 0, cfg)
        self.assertIs(flag, True)
        self.assertIn("IST", note)

        # 2026-12-19T08:30:00Z == 2026-12-19 14:00 IST (daytime)
        flag_day, _ = is_after_hours("2026-12-19T08:30:00Z", 0, cfg)
        self.assertIs(flag_day, False)

        # 2026-12-18T18:29:59Z == 2026-12-18 23:59:59 IST -> +2000ms == 00:00:01 IST (both after-hours)
        flag_mid, _ = is_after_hours("2026-12-18T18:29:59Z", 2000, cfg)
        self.assertIs(flag_mid, True)

        # Unknown UTC anchor must disable after-hours decisions explicitly
        flag_none, msg = is_after_hours(None, 0, cfg)
        self.assertIsNone(flag_none)
        self.assertIn("disabled", msg.lower())

        # Invalid timezone must disable cleanly
        bad_cfg = RuleConfig(site_timezone="Mars/Olympus_Mons")
        flag_bad, msg_bad = is_after_hours("2026-12-18T20:45:00Z", 0, bad_cfg)
        self.assertIsNone(flag_bad)
        self.assertIn("unknown timezone", msg_bad.lower())

    def test_risk_score_weights_and_citation_format(self):
        yard = DEFAULT_ZONES[1]  # restricted, sensitivity 28
        risk = score_incident("vehicle_intrusion", yard, True, 125_000, prior_incidents_count=3, id_switched=True)
        self.assertEqual(risk["zone_sensitivity"], 28)
        self.assertEqual(risk["time_of_occurrence"], 20)
        self.assertEqual(risk["activity_duration"], 20)
        self.assertEqual(risk["behavior_pattern"], 20)
        self.assertEqual(risk["prior_incidents"], 10)
        self.assertEqual(risk["total"], 98)
        self.assertEqual(risk["severity"], "critical")

        cite = format_citation("R12", "E04", 4, 16, 4_000_000, 16_000_000)
        self.assertEqual(cite, "[run=R12 | event=E04 | frames=4–16 | t=00:00:04.000–00:00:16.000]")
        self.assertRegex(cite, CITATION_RE)


class NightYardScenarioTests(V2Base):
    def test_night_yard_triggers_all_expected_rules_and_telemetry(self):
        created = self.client.post("/api/missions", json={"scenario": "night-yard-v1", "threshold_s": 10})
        self.assertEqual(created.status_code, 201)
        data = created.json()
        mid, rid = data["mission_id"], data["run_id"]
        self.assertEqual(data["source_type"], "simulated")

        self.client.post(f"/api/missions/{mid}/start")
        # Advance through all 40 frames (39 remaining ticks; batch cap is 25 so advance in two chunks)
        self.tick(20_000)
        self.tick(20_000)

        snap = self.client.get(f"/api/runs/{rid}/snapshot").json()
        self.assertEqual(snap["status"], "complete")
        self.assertEqual(snap["cursor"], 39)

        rules_fired = {inc["rule_id"] for inc in snap["incidents"]}
        for expected_rule in ("vehicle_intrusion", "restricted_zone", "after_hours", "crowd_formation", "low_battery", "signal_loss"):
            self.assertIn(expected_rule, rules_fired, f"Missing expected rule: {expected_rule}")

        for inc in snap["incidents"]:
            self.assertRegex(inc["citation"], CITATION_RE)
            self.assertGreaterEqual(inc["risk_score"], 0)
            self.assertLessEqual(inc["risk_score"], 100)
            self.assertIn("zone_sensitivity", inc["risk_breakdown"])

        # Restricted zone person switched ID 41 -> 58 and had a 1-frame gap at seq 14
        rz_inc = [i for i in snap["incidents"] if i["rule_id"] == "restricted_zone"][0]
        self.assertIn("41 -> 58", rz_inc["uncertainty_notes"])
        self.assertIn("zero time credit", rz_inc["uncertainty_notes"])

        # Verify telemetry time series saved for all 40 samples
        telemetry = self.client.get(f"/api/missions/{mid}/telemetry").json()
        self.assertEqual(len(telemetry), 40)
        self.assertLess(telemetry[-1]["battery_pct"], 20.0)
        self.assertEqual(sum(1 for t in telemetry if t["signal_ok"] == 0), 4)

        # Verify evidence bundle around an event
        events = self.client.get(f"/api/runs/{rid}/events").json()
        self.assertGreater(len(events), 0)
        ev = self.client.get(f"/api/runs/{rid}/evidence/{events[0]['id']}?pad_frames=1").json()
        self.assertGreaterEqual(len(ev["frames"]), 1)
        self.assertTrue(any(f["in_event"] for f in ev["frames"]))


class LifecycleAndConcurrencyTests(V2Base):
    def test_loitering_rule_triggers_when_threshold_exceeded(self):
        cfg = RuleConfig(gate_occupancy_s=10, loitering_s=5, deduplicate_episodes=True)
        created = self.client.post(
            "/api/missions",
            json={
                "threshold_s": 10,
                "capture_anchor_utc": "2026-12-19T08:30:00Z",
                "rule_config": cfg.model_dump(),
            },
        ).json()
        mid, rid = created["mission_id"], created["run_id"]
        for seq in range(7):
            f = Frame(seq=seq, object="person", raw_id=9, zone="gate", altitude_m=30.0, description="person waiting")
            self.assertEqual(self.client.post(f"/missions/{mid}/frames", json=f.model_dump()).status_code, 200)
        incs = self.client.get(f"/api/runs/{rid}/incidents").json()
        self.assertIn("loitering", {i["rule_id"] for i in incs})

    def test_incident_lifecycle_optimistic_locking_idempotency_and_audit(self):
        created = self.client.post("/api/missions", json={"scenario": "north-gate-v1", "threshold_s": 10}).json()
        mid, rid = created["mission_id"], created["run_id"]
        self.client.post(f"/api/missions/{mid}/start")
        self.tick(24_000)

        incs = self.client.get(f"/api/runs/{rid}/incidents").json()
        self.assertEqual(len(incs), 1)
        inc_id = incs[0]["id"]
        self.assertEqual(incs[0]["status"], "open")
        self.assertEqual(incs[0]["version"], 1)

        # Invalid transition: cannot close or escalate directly from open
        self.assertEqual(
            self.client.post(f"/api/runs/{rid}/incidents/{inc_id}/escalate", json={"reason": "urgent"}).status_code,
            409,
        )
        self.assertEqual(
            self.client.post(f"/api/runs/{rid}/incidents/{inc_id}/close", json={"reason": "done"}).status_code,
            409,
        )

        # Acknowledge with If-Match + Idempotency-Key
        r_ack = self.client.post(
            f"/api/runs/{rid}/incidents/{inc_id}/acknowledge",
            headers={"If-Match": '"1"', "Idempotency-Key": "ack-key-1"},
            json={"reason": "Reviewing camera clip", "actor": "ops-lead"},
        )
        self.assertEqual(r_ack.status_code, 200)
        self.assertEqual(r_ack.headers.get("etag"), '"2"')
        self.assertEqual(r_ack.json()["status"], "acknowledged")

        # Duplicate idempotent retry returns identical response without bumping version
        r_dup = self.client.post(
            f"/api/runs/{rid}/incidents/{inc_id}/acknowledge",
            headers={"If-Match": '"1"', "Idempotency-Key": "ack-key-1"},
            json={"reason": "Reviewing camera clip", "actor": "ops-lead"},
        )
        self.assertEqual(r_dup.status_code, 200)
        self.assertEqual(r_dup.json()["version"], 2)

        # Same Idempotency-Key with different payload -> 409
        r_conflict = self.client.post(
            f"/api/runs/{rid}/incidents/{inc_id}/acknowledge",
            headers={"Idempotency-Key": "ack-key-1"},
            json={"reason": "Different note", "actor": "ops-lead"},
        )
        self.assertEqual(r_conflict.status_code, 409)

        # Stale If-Match -> 412
        self.assertEqual(
            self.client.post(
                f"/api/runs/{rid}/incidents/{inc_id}/escalate",
                headers={"If-Match": '"1"'},
                json={"reason": "stale"},
            ).status_code,
            412,
        )

        # Escalate -> Close (reason required)
        self.assertEqual(
            self.client.post(
                f"/api/runs/{rid}/incidents/{inc_id}/escalate",
                headers={"If-Match": '"2"'},
                json={"reason": "Security dispatch"},
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.post(
                f"/api/runs/{rid}/incidents/{inc_id}/close",
                headers={"If-Match": '"3"'},
                json={"reason": "   "},
            ).status_code,
            422,
        )
        r_close = self.client.post(
            f"/api/runs/{rid}/incidents/{inc_id}/close",
            headers={"If-Match": '"3"'},
            json={"reason": "Cleared by guard patrol"},
        )
        self.assertEqual(r_close.status_code, 200)
        self.assertEqual(r_close.json()["status"], "closed")
        self.assertEqual(len(r_close.json()["audit"]), 3)

        # Closed is terminal
        self.assertEqual(
            self.client.post(
                f"/api/runs/{rid}/incidents/{inc_id}/acknowledge",
                json={"reason": "reopen"},
            ).status_code,
            409,
        )

        # Change log cursor contains monotonic sequence numbers
        chg = self.client.get(f"/api/runs/{rid}/changes?after=0&limit=100").json()
        seqs = [c["change_seq"] for c in chg["changes"]]
        self.assertEqual(seqs, sorted(seqs))
        self.assertEqual(seqs[-1], chg["high_water"])
        tail = self.client.get(f"/api/runs/{rid}/changes?after={chg['high_water']}").json()
        self.assertEqual(tail["changes"], [])

        # Regression: invalid half-open time ranges rejected with 422
        self.assertEqual(self.client.get(f"/api/runs/{rid}/events?start_ms=5000&end_ms=1000").status_code, 422)
        self.assertEqual(self.client.get(f"/api/runs/{rid}/zone-activity?zone=yard&start_ms=5000&end_ms=1000").status_code, 422)
        self.assertEqual(self.client.get(f"/api/runs/{rid}/frames?start_ms=5000&end_ms=5000").status_code, 422)

    def test_concurrent_incident_ack_only_one_wins_with_if_match(self):
        from concurrent.futures import ThreadPoolExecutor

        created = self.client.post("/api/missions", json={"scenario": "north-gate-v1", "threshold_s": 10}).json()
        mid, rid = created["mission_id"], created["run_id"]
        self.client.post(f"/api/missions/{mid}/start")
        self.tick(24_000)
        inc_id = self.client.get(f"/api/runs/{rid}/incidents").json()[0]["id"]

        def _try_ack(idx: int):
            return self.client.post(
                f"/api/runs/{rid}/incidents/{inc_id}/acknowledge",
                headers={"If-Match": '"1"'},
                json={"reason": f"race-{idx}", "actor": f"op-{idx}"},
            ).status_code

        with ThreadPoolExecutor(4) as pool:
            statuses = list(pool.map(_try_ack, range(4)))
        self.assertEqual(statuses.count(200), 1)
        self.assertEqual(statuses.count(412), 3)

    def test_low_battery_recovery_closes_episode(self):
        from backend.models import RuleConfig

        cfg = RuleConfig(low_battery_pct=20.0, enable_after_hours=False)
        created = self.client.post(
            "/api/missions", json={"threshold_s": 10, "rule_config": cfg.model_dump()}
        ).json()
        mid, rid = created["mission_id"], created["run_id"]
        for seq, pct in [(0, 20.0), (1, 18.5), (2, 17.0), (3, 24.0)]:
            f = Frame(seq=seq, object="empty", raw_id=None, zone="gate", altitude_m=30.0, description="batt", battery_pct=pct)
            self.assertEqual(self.client.post(f"/missions/{mid}/frames", json=f.model_dump()).status_code, 200)
        incs = self.client.get(f"/api/runs/{rid}/incidents").json()
        batt = [i for i in incs if i["rule_id"] == "low_battery"]
        self.assertEqual(len(batt), 1)
        self.assertEqual(batt[0]["start_seq"], 1)
        self.assertEqual(batt[0]["end_seq"], 2)


class SimulationLabAndSecurityTests(V2Base):
    def test_rerun_and_compare_dedup_vs_per_frame_without_mutating_original(self):
        created = self.client.post("/api/missions", json={"scenario": "north-gate-v1", "threshold_s": 10}).json()
        mid, rid = created["mission_id"], created["run_id"]
        self.client.post(f"/api/missions/{mid}/start")
        self.tick(24_000)

        before = self.client.get(f"/api/runs/{rid}/snapshot").json()
        self.assertEqual(len(before["incidents"]), 1)

        # Re-run in per-frame baseline mode (no episode dedup)
        pf_cfg = RuleConfig(gate_occupancy_s=10, deduplicate_episodes=False)
        rerun = self.client.post(
            f"/api/runs/{rid}/rerun",
            json={"label": "Per-frame baseline", "rule_config": pf_cfg.model_dump()},
        )
        self.assertEqual(rerun.status_code, 201)
        pf_run_id = rerun.json()["run_id"]
        self.assertNotEqual(pf_run_id, rid)
        self.assertGreater(len(rerun.json()["incidents"]), 1)

        # Original run completely untouched
        after = self.client.get(f"/api/runs/{rid}/snapshot").json()
        self.assertEqual(after, before)

        diff = self.client.get(f"/api/runs/{pf_run_id}/compare/{rid}").json()
        self.assertGreater(diff["delta"]["dedup_ratio"], 0.5)
        self.assertLess(diff["delta"]["incident_count"], 0)

    def test_cross_session_isolation_and_bearer_auth(self):
        token_a = "test-session-token-alpha-0123456789"
        token_b = "test-session-token-bravo-0123456789"
        hdr_a = {"Authorization": f"Bearer {token_a}"}
        hdr_b = {"Authorization": f"Bearer {token_b}"}

        c_a = self.client.post(
            "/api/missions",
            headers=hdr_a,
            json={"scenario": "north-gate-v1", "threshold_s": 10},
        ).json()
        rid_a = c_a["run_id"]

        # B cannot read A's run, incidents, frames, or rerun it
        self.assertEqual(self.client.get(f"/api/runs/{rid_a}/snapshot", headers=hdr_b).status_code, 404)
        self.assertEqual(self.client.get(f"/api/runs/{rid_a}/incidents", headers=hdr_b).status_code, 404)
        self.assertEqual(self.client.get(f"/api/runs/{rid_a}/frames", headers=hdr_b).status_code, 404)
        self.assertEqual(
            self.client.post(
                f"/api/runs/{rid_a}/rerun",
                headers=hdr_b,
                json={"label": "steal", "rule_config": RuleConfig().model_dump()},
            ).status_code,
            404,
        )
        self.assertEqual(self.client.get("/api/missions", headers=hdr_b).json(), [])
        self.assertEqual(len(self.client.get("/api/missions", headers=hdr_a).json()), 1)

    def test_security_headers_and_health(self):
        home = self.client.get("/")
        self.assertEqual(home.status_code, 200)
        self.assertEqual(home.headers.get("x-content-type-options"), "nosniff")
        self.assertEqual(home.headers.get("x-frame-options"), "DENY")
        self.assertIn("script-src 'self'", home.headers.get("content-security-policy", ""))
        self.assertNotIn("unsafe-inline", home.headers.get("content-security-policy", ""))

        health = self.client.get("/api/health")
        self.assertEqual(health.status_code, 200)
        self.assertEqual(health.headers.get("cache-control"), "no-store")
        self.assertEqual(health.json()["database"], "connected")

    def test_v1_sqlite_database_migrates_cleanly_to_v2(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = tmp + "/legacy.sqlite"
            con = sqlite3.connect(path)
            con.executescript(
                """
                CREATE TABLE missions (
                    id TEXT PRIMARY KEY, threshold_ms INTEGER NOT NULL,
                    cursor INTEGER NOT NULL DEFAULT -1, state TEXT NOT NULL DEFAULT '{}'
                );
                CREATE TABLE mission_control (
                    id TEXT PRIMARY KEY REFERENCES missions(id), owner_hash TEXT NOT NULL,
                    scenario TEXT, status TEXT NOT NULL, due_ms INTEGER
                );
                CREATE TABLE frames (
                    mission TEXT REFERENCES missions(id) NOT NULL, seq INTEGER NOT NULL,
                    pts_ms INTEGER NOT NULL, object TEXT NOT NULL, data TEXT NOT NULL,
                    PRIMARY KEY(mission,seq), UNIQUE(mission,pts_ms)
                );
                CREATE TABLE incidents (
                    mission TEXT NOT NULL, start_seq INTEGER NOT NULL, alert_seq INTEGER NOT NULL,
                    end_seq INTEGER, PRIMARY KEY(mission,start_seq)
                );
                PRAGMA user_version=1;
                """
            )
            con.commit()
            con.close()

            with app._db.transaction(db_path=path) as migrated:
                ver = migrated.execute("PRAGMA user_version").fetchone()[0]
                self.assertEqual(ver, 2)
                tables = {r[0] for r in migrated.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                self.assertTrue({"runs", "run_frames", "telemetry", "events", "run_incidents", "change_log"} <= tables)
