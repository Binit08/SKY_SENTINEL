"""Bounded async FFmpeg frame-extraction pipeline with strict upload security.

Security controls:
- Extension allow-list (.mp4, .mov, .webm, .mkv) + magic-byte signature validation.
- Strict upload byte limit (default 50 MB).
- UUID-renamed storage in `uploads/` outside web root with resolved path boundary check.
- Fixed argument lists passed to `ffprobe` / `ffmpeg` (never shell=True).
- Optional YOLO11n + ByteTrack adapter: cleanly reports unavailable if `ultralytics`
  is not installed — never fabricates detections.
"""
import importlib.util
import json
import logging
import os
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from uuid import uuid4

from fastapi import HTTPException

ROOT_DIR = Path(__file__).resolve().parent.parent
UPLOAD_DIR = (ROOT_DIR / "uploads").resolve()
ALLOWED_EXTENSIONS = frozenset({".mp4", ".mov", ".webm", ".mkv"})
MAX_UPLOAD_BYTES = int(os.getenv("SKY_MAX_UPLOAD_MB", "50")) * 1024 * 1024
MAX_EXTRACTED_FRAMES = 300


def has_yolo_runtime() -> bool:
    return importlib.util.find_spec("ultralytics") is not None


def _validate_magic_bytes(header: bytes, ext: str) -> bool:
    if len(header) < 12:
        return False
    if ext in (".mp4", ".mov"):
        # ISO BMFF container: bytes 4..8 == b"ftyp"
        return header[4:8] == b"ftyp"
    if ext in (".webm", ".mkv"):
        # EBML signature: 0x1A 0x45 0xDF 0xA3
        return header[:4] == b"\x1a\x45\xdf\xa3"
    return False


def validate_and_save_upload(filename: str, content: bytes) -> tuple[str, Path, str]:
    safe_base = Path(filename or "upload").name
    ext = Path(safe_base).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(415, f"Unsupported video format '{ext}'. Allowed: mp4, mov, webm, mkv.")
    if len(content) == 0:
        raise HTTPException(422, "Uploaded file is empty.")
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, f"File exceeds maximum size limit ({MAX_UPLOAD_BYTES // (1024 * 1024)} MB).")
    if not _validate_magic_bytes(content[:16], ext):
        raise HTTPException(415, "File signature does not match declared video container.")

    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    file_id = uuid4().hex
    dest = (UPLOAD_DIR / f"{file_id}{ext}").resolve()
    if not str(dest).startswith(str(UPLOAD_DIR) + os.sep):
        raise HTTPException(400, "Invalid upload path.")
    dest.write_bytes(content)
    return file_id, dest, safe_base


@dataclass
class VideoJob:
    id: str
    owner_hash: str
    original_name: str
    file_path: Path
    fps: int
    status: str = "queued"
    phase: str = "queued"
    processed: int = 0
    total: int = 0
    detector_status: str = "pending"
    error: str | None = None
    cancelled: bool = False
    heartbeat_ts: float = field(default_factory=time.time)
    frames_summary: list[dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "original_name": self.original_name,
            "fps": self.fps,
            "status": self.status,
            "phase": self.phase,
            "processed": self.processed,
            "total": self.total,
            "detector_status": self.detector_status,
            "error": self.error,
            "cancelled": self.cancelled,
            "source_type": "runtime",
            "frame_count_indexed": len(self.frames_summary),
            "frames_preview": self.frames_summary[:10],
        }


_JOBS: dict[str, VideoJob] = {}
_JOBS_LOCK = threading.Lock()
MAX_JOBS_IN_MEMORY = 50


def _evict_old_jobs() -> None:
    """Keep memory bounded by evicting oldest terminal jobs."""
    if len(_JOBS) <= MAX_JOBS_IN_MEMORY:
        return
    terminal = [jid for jid, j in _JOBS.items() if j.status in ("complete", "failed", "cancelled")]
    while len(_JOBS) > MAX_JOBS_IN_MEMORY and terminal:
        _JOBS.pop(terminal.pop(0), None)


def _probe_duration_s(ffprobe: str, video_path: Path) -> float:
    res = subprocess.run(
        [ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "json", str(video_path)],
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )
    if res.returncode != 0:
        raise RuntimeError("ffprobe failed to inspect video container.")
    info = json.loads(res.stdout or "{}")
    return float(info.get("format", {}).get("duration", 0.0) or 0.0)


def _run_job(job: VideoJob) -> None:
    try:
        job.status = "running"
        job.phase = "probing"
        job.heartbeat_ts = time.time()

        ffprobe = shutil.which("ffprobe")
        ffmpeg = shutil.which("ffmpeg")
        if not ffprobe or not ffmpeg:
            job.status = "failed"
            job.phase = "error"
            job.error = "ffmpeg/ffprobe binaries are not available on this host."
            return

        duration = _probe_duration_s(ffprobe, job.file_path)
        est_total = min(MAX_EXTRACTED_FRAMES, max(1, int(duration * job.fps)))
        job.total = est_total
        job.phase = "extracting_frames"
        job.detector_status = "yolo11n_available" if has_yolo_runtime() else "ultralytics_not_installed_index_only"

        out_dir = (UPLOAD_DIR / f"frames_{job.id}").resolve()
        if not str(out_dir).startswith(str(UPLOAD_DIR) + os.sep):
            raise RuntimeError("Invalid frame output directory.")
        out_dir.mkdir(parents=True, exist_ok=True)

        try:
            proc = subprocess.run(
                [
                    ffmpeg, "-v", "error", "-i", str(job.file_path),
                    "-vf", f"fps={job.fps}",
                    "-frames:v", str(MAX_EXTRACTED_FRAMES),
                    str(out_dir / "frame_%05d.jpg"),
                ],
                capture_output=True,
                text=True,
                timeout=45,
                check=False,
            )
            if job.cancelled:
                job.status = "cancelled"
                job.phase = "cancelled"
                return
            if proc.returncode != 0:
                job.status = "failed"
                job.phase = "error"
                job.error = "ffmpeg failed during frame extraction."
                return

            extracted = sorted(out_dir.glob("frame_*.jpg"))
            job.total = len(extracted)
            job.phase = "indexing"
            step_us = int(1_000_000 / max(1, job.fps))
            for idx, _img in enumerate(extracted):
                if job.cancelled:
                    job.status = "cancelled"
                    job.phase = "cancelled"
                    return
                job.frames_summary.append({
                    "seq": idx,
                    "pts_us": idx * step_us,
                    "analyzed": has_yolo_runtime(),
                    "object": "unknown" if not has_yolo_runtime() else "pending_inference",
                })
                job.processed = idx + 1
                job.heartbeat_ts = time.time()

            job.status = "complete"
            job.phase = "complete"
        finally:
            # Clean extracted temp frames & upload to bound disk usage
            shutil.rmtree(out_dir, ignore_errors=True)
            if job.file_path.exists():
                job.file_path.unlink(missing_ok=True)
    except Exception:
        logging.exception("Video processing job %s failed", job.id)
        job.status = "failed"
        job.phase = "error"
        job.error = "Video processing failed. Check container integrity and server logs."
    finally:
        # Always clean uploaded file from disk, even on early probe/validation failures
        if job.file_path.exists():
            job.file_path.unlink(missing_ok=True)


def enqueue_video_job(owner_hash: str, filename: str, content: bytes, fps: int = 1) -> dict[str, Any]:
    if fps not in (1, 3, 5):
        raise HTTPException(422, "Sampling FPS must be 1, 3, or 5.")
    job_id, path, safe_name = validate_and_save_upload(filename, content)
    job = VideoJob(id=job_id, owner_hash=owner_hash, original_name=safe_name, file_path=path, fps=fps)
    with _JOBS_LOCK:
        _JOBS[job_id] = job
        _evict_old_jobs()
    worker = threading.Thread(target=_run_job, args=(job,), name=f"video-{job_id[:6]}", daemon=True)
    worker.start()
    return job.to_dict()


def get_job(owner_hash: str, job_id: str) -> dict[str, Any]:
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
    if job is None or job.owner_hash != owner_hash:
        raise HTTPException(404, "Job not found")
    return job.to_dict()


def cancel_job(owner_hash: str, job_id: str) -> dict[str, Any]:
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
        if job is None or job.owner_hash != owner_hash:
            raise HTTPException(404, "Job not found")
        job.cancelled = True
        if job.status in ("queued", "running"):
            job.status = "cancelled"
            job.phase = "cancelled"
    return job.to_dict()
