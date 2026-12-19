"""Milestone 3 tests: validated AI tools, Gemini safety guards, caching, and grounded analyst."""
import os
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

import app
from backend import ai_tools, gemini_client


class M3Tests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        old_db = app.DB
        self.addCleanup(setattr, app, "DB", old_db)
        app.DB = tmp.name + "/m3.sqlite"
        self.clock = self.enterContext(patch.object(app, "clock_ms", return_value=0))
        self.client = TestClient(app.app)
        self.addCleanup(self.client.close)
        # Ensure deterministic mode unless explicitly overridden
        self.enterContext(patch.dict(os.environ, {"GEMINI_API_KEY": ""}, clear=False))

    def _run_night_yard(self):
        created = self.client.post("/api/missions", json={"scenario": "night-yard-v1", "threshold_s": 10}).json()
        mid, rid = created["mission_id"], created["run_id"]
        self.client.post(f"/api/missions/{mid}/start")
        self.clock.return_value += 20_000
        app.run_due()
        self.clock.return_value += 20_000
        app.run_due()
        return mid, rid

    def test_sanitize_and_strict_annotation_validation(self):
        dirty = "hello\x00\x07world\x1f" + ("x" * 250)
        cleaned = ai_tools.sanitize_untrusted_text(dirty, max_len=50)
        self.assertNotIn("\x00", cleaned)
        self.assertLessEqual(len(cleaned), 52)

        auth_ids = {"E_1", "E_2"}
        # Valid output passes
        ok = gemini_client.validate_annotation_json(
            {"status": "supported", "finding": "gate_occupied", "recommendation": "review_footage", "evidence_ids": ["E_1"]},
            auth_ids,
        )
        self.assertEqual(ok["status"], "supported")
        self.assertEqual(ok["evidence_ids"], ["E_1"])

        # Fabricated evidence_id rejected -> insufficient_evidence
        fake = gemini_client.validate_annotation_json(
            {"status": "supported", "finding": "gate_occupied", "recommendation": "review_footage", "evidence_ids": ["E_FAKE"]},
            auth_ids,
        )
        self.assertEqual(fake["status"], "insufficient_evidence")
        self.assertEqual(fake["evidence_ids"], [])

        # Extra unexpected key rejected
        extra = gemini_client.validate_annotation_json(
            {"status": "supported", "finding": "gate_occupied", "recommendation": "review_footage", "evidence_ids": ["E_1"], "extra": True},
            auth_ids,
        )
        self.assertEqual(extra["status"], "insufficient_evidence")

    def test_circuit_breaker_trips_after_three_failures(self):
        cb = gemini_client._CircuitBreaker(failure_threshold=3, cooldown_s=60)
        self.assertTrue(cb.allow())
        cb.record_failure()
        cb.record_failure()
        self.assertTrue(cb.allow())
        cb.record_failure()
        self.assertFalse(cb.allow())
        self.assertEqual(cb.state(), "open")
        cb.record_success()
        self.assertTrue(cb.allow())

    def test_tools_summary_questions_and_annotation_cache(self):
        _mid, rid = self._run_night_yard()

        tools_resp = self.client.get(f"/api/runs/{rid}/tools")
        self.assertEqual(tools_resp.status_code, 200)
        self.assertEqual(len(tools_resp.json()["tools"]), 10)

        summary = self.client.get(f"/api/runs/{rid}/summary").json()
        self.assertEqual(summary["total_frames"], 40)
        self.assertGreater(summary["incident_count"], 0)
        self.assertLess(summary["coverage_pct"], 100.0)  # has unknown frames
        self.assertIn("one_sentence_summary", summary)
        self.assertIn("night-yard-v1", summary["one_sentence_summary"])
        self.assertIn("recommendation", summary["top_incidents"][0])
        self.assertTrue(summary["top_incidents"][0]["recommendation"])

        zone = self.client.get(f"/api/runs/{rid}/zone-activity?zone=yard").json()
        self.assertGreater(zone["total_frames"], 0)

        hist = self.client.get(f"/api/runs/{rid}/object-history?object=person").json()
        self.assertIn(41, hist["raw_ids_seen"])
        self.assertIn(58, hist["raw_ids_seen"])

        # Speculative identity question refused cleanly
        refusal = self.client.post(f"/api/runs/{rid}/questions", json={"question": "Who is the person and what is their intent?"}).json()
        self.assertEqual(refusal["status"], "insufficient_evidence")
        self.assertEqual(refusal["mode"], "deterministic_sql")

        # Grounded battery + gap questions return facts and citations
        batt = self.client.post(f"/api/runs/{rid}/questions", json={"question": "What was the lowest drone battery?"}).json()
        self.assertEqual(batt["status"], "supported")
        self.assertIn("get_telemetry", batt["tools_used"])
        self.assertIn("%", batt["answer"])

        gaps = self.client.post(f"/api/runs/{rid}/questions", json={"question": "Were there signal loss gaps?"}).json()
        self.assertEqual(gaps["status"], "supported")
        self.assertIn("unknown", gaps["answer"].lower())

        # Annotation falls back cleanly without API key and caches on repeat call
        incs = self.client.get(f"/api/runs/{rid}/incidents").json()
        self.assertTrue(incs[0].get("recommendation"))
        inc_id = incs[0]["id"]
        a1 = self.client.post(f"/api/runs/{rid}/incidents/{inc_id}/annotate").json()
        self.assertEqual(a1["mode"], "deterministic_fallback")
        a2 = self.client.post(f"/api/runs/{rid}/incidents/{inc_id}/annotate").json()
        self.assertEqual(a2["mode"], "cached")

        # Session isolation enforced on M3 endpoints
        other = TestClient(app.app)
        self.addCleanup(other.close)
        self.assertEqual(other.get(f"/api/runs/{rid}/summary").status_code, 404)
        self.assertEqual(other.post(f"/api/runs/{rid}/questions", json={"question": "summary"}).status_code, 404)

    def test_native_gemini_tool_calling_loop(self):
        _mid, rid = self._run_night_yard()

        class FakeResp:
            status_code = 200
            def __init__(self, payload):
                self._payload = payload
            def json(self):
                return self._payload

        turns = [
            FakeResp({
                "usageMetadata": {"promptTokenCount": 120, "candidatesTokenCount": 24},
                "candidates": [{
                    "content": {
                        "parts": [{"functionCall": {"name": "get_telemetry", "args": {}}}]
                    }
                }],
            }),
            FakeResp({
                "usageMetadata": {"promptTokenCount": 180, "candidatesTokenCount": 36},
                "candidates": [{
                    "content": {
                        "parts": [{"text": "Lowest battery was 14.0% with 4 signal-lost samples."}]
                    }
                }],
            }),
        ]
        turn_iter = iter(turns)

        class FakeClient:
            def __init__(self, *args, **kwargs):
                pass
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False
            def post(self, *args, **kwargs):
                return next(turn_iter)

        with patch.dict(os.environ, {"GEMINI_API_KEY": "fake-unit-test-key"}, clear=False):
            with patch.object(gemini_client.httpx, "Client", FakeClient):
                ans = self.client.post(
                    f"/api/runs/{rid}/questions",
                    json={"question": "Check the battery and signal health."},
                ).json()

        self.assertEqual(ans["mode"], "gemini_agent")
        self.assertEqual(ans["tools_used"], ["get_telemetry"])
        self.assertEqual(len(ans["agent_steps"]), 1)
        self.assertIn("14.0%", ans["answer"])
        self.assertEqual(ans["tokens"]["input"], 300)

    def test_tool_arg_allowlist_blocks_malformed_llm_arguments(self):
        _mid, rid = self._run_night_yard()
        with app.transaction(write=False) as con:
            owner_row = con.execute("SELECT owner_hash FROM mission_control LIMIT 1").fetchone()
            owner_hash = owner_row[0]
            # Unknown tool rejected cleanly
            bad_tool = gemini_client._execute_tool(con, owner_hash, rid, "drop_all_tables", {})
            self.assertIn("error", bad_tool)
            # SQLi-like object class rejected by allow-list
            sqli_obj = gemini_client._execute_tool(
                con, owner_hash, rid, "get_object_history", {"object_class": "person' OR '1'='1"}
            )
            self.assertIn("error", sqli_obj)
            # Non-dict args rejected cleanly
            bad_args = gemini_client._execute_tool(con, owner_hash, rid, "search_events", "oops")  # type: ignore[arg-type]
            self.assertIn("error", bad_args)
            # Invalid integer bounds coerced safely without crashing
            safe_ev = gemini_client._execute_tool(
                con, owner_hash, rid, "search_events", {"start_ms": "not-an-int", "limit": 99999}
            )
            self.assertIn("events", safe_ev)

    def test_exact_timestamp_queries_return_sample_or_insufficient_evidence(self):
        _mid, rid = self._run_night_yard()
        # night-yard-v1: seq 31..34 are unknown (signal loss); seq 0 is active; 09:59 is out of range
        with patch.dict(os.environ, {"GEMINI_API_KEY": ""}, clear=False):
            # Exact active timestamp
            q_hit = self.client.post(
                f"/api/runs/{rid}/questions",
                json={"question": "What was detected at 00:08? Cite the sample."},
            ).json()
            self.assertEqual(q_hit["status"], "supported")
            self.assertIn("00:08", q_hit["answer"])
            self.assertTrue(any("frames=8–8" in c for c in q_hit["citations"]))

            # Unavailable footage timestamp (signal loss at 00:29)
            q_gap = self.client.post(
                f"/api/runs/{rid}/questions",
                json={"question": "What happened at 00:29?"},
            ).json()
            self.assertEqual(q_gap["status"], "insufficient_evidence")
            self.assertIn("unavailable", q_gap["answer"].lower())

            # Out-of-range timestamp
            q_oor = self.client.post(
                f"/api/runs/{rid}/questions",
                json={"question": "What was detected at 09:59?"},
            ).json()
            self.assertEqual(q_oor["status"], "insufficient_evidence")
            self.assertIn("no indexed sample", q_oor["answer"].lower())

