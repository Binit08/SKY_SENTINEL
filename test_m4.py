"""Milestone 4 tests: reproducible benchmarks, video upload validation, and job isolation."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

import app
from backend import video_pipeline
from evals import run_benchmarks


class M4Tests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        old_db = app.DB
        self.addCleanup(setattr, app, "DB", old_db)
        app.DB = tmp.name + "/m4.sqlite"
        self.client = TestClient(app.app)
        self.addCleanup(self.client.close)

    def test_benchmarks_run_and_serve_real_measurements(self):
        report = run_benchmarks.run_all(save=False)
        self.assertEqual(len(report["experiments"]), 7)
        dedup = next(e for e in report["experiments"] if e["id"] == "per_frame_vs_episode_dedup")
        for row in dedup["rows"]:
            self.assertGreater(row["noise_reduction_pct"], 50.0)
            self.assertLess(row["episode_alerts"], row["per_frame_alerts"])

        res = self.client.get("/api/benchmarks/latest")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["source"], "measured_local_sqlite")

    def test_video_upload_rejects_bad_extensions_magic_bytes_and_empty_files(self):
        # Unsupported extension
        r_ext = self.client.post("/api/videos/upload?filename=evil.exe&fps=1", content=b"MZ" + b"\x00" * 30)
        self.assertEqual(r_ext.status_code, 415)

        # Empty body
        r_empty = self.client.post("/api/videos/upload?filename=clip.mp4&fps=1", content=b"")
        self.assertEqual(r_empty.status_code, 422)

        # Wrong magic bytes pretending to be mp4
        r_magic = self.client.post("/api/videos/upload?filename=fake.mp4&fps=1", content=b"NOT_AN_MP4_CONTAINER_HEADER")
        self.assertEqual(r_magic.status_code, 415)

        # Invalid FPS
        r_fps = self.client.post("/api/videos/upload?filename=clip.mp4&fps=9", content=b"\x00\x00\x00\x18ftypisom\x00\x00\x00\x00")
        self.assertEqual(r_fps.status_code, 422)

    def test_video_job_session_isolation_and_cancel(self):
        with tempfile.TemporaryDirectory() as tmp:
            old_dir = video_pipeline.UPLOAD_DIR
            self.addCleanup(setattr, video_pipeline, "UPLOAD_DIR", old_dir)
            video_pipeline.UPLOAD_DIR = Path(tmp).resolve()
            # Path traversal filename must be stripped safely
            fake_mp4 = b"\x00\x00\x00\x18ftypisom\x00\x00\x00\x00" + b"\x00" * 64
            with patch.object(video_pipeline, "_run_job", return_value=None):
                r = self.client.post("/api/videos/upload?filename=../../etc/clip.mp4&fps=1", content=fake_mp4)
                self.assertEqual(r.status_code, 202)
                job = r.json()
                self.assertEqual(job["original_name"], "clip.mp4")

                other = TestClient(app.app)
                self.addCleanup(other.close)
                self.assertEqual(other.get(f"/api/jobs/{job['id']}").status_code, 404)
                self.assertEqual(other.post(f"/api/jobs/{job['id']}/cancel").status_code, 404)

                r_cancel = self.client.post(f"/api/jobs/{job['id']}/cancel")
                self.assertEqual(r_cancel.status_code, 200)
                self.assertEqual(r_cancel.json()["status"], "cancelled")
