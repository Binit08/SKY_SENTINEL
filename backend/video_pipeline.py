"""Bounded async video pipeline with optional real YOLO11n + ByteTrack mission creation.

Security controls:
- Extension allow-list (.mp4, .mov, .webm, .mkv) + magic-byte signature validation.
- Strict upload byte limit (default 50 MB).
- UUID-renamed storage in `uploads/` outside web root with resolved path boundary check.
- Fixed argument lists passed to `ffprobe` / `ffmpeg` (never shell=True).
- Session-scoped annotated video streaming (`GET /api/jobs/{job_id}/video`).
- Bounded in-memory job table & temp artifact cleanup.
- Graceful fallback to index-only FFmpeg mode when `ultralytics`/`cv2` are absent
  (e.g., slim cloud Docker container without PyTorch).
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

from backend import db as db_mod
from backend import service
from backend.models import Detection, Frame, MissionCreate, RuleConfig
from backend.rules import ground_contact_point, point_in_polygon
from backend.scenarios import DEFAULT_ZONES

ROOT_DIR = Path(__file__).resolve().parent.parent
UPLOAD_DIR = (ROOT_DIR / "uploads").resolve()
ALLOWED_EXTENSIONS = frozenset({".mp4", ".mov", ".webm", ".mkv"})
MAX_UPLOAD_BYTES = int(os.getenv("SKY_MAX_UPLOAD_MB", "50")) * 1024 * 1024
MAX_EXTRACTED_FRAMES = 300
MAX_VIDEO_SECONDS = 60

COCO_TO_CLASS: dict[int, str] = {
    0: "person",
    1: "bicycle",
    2: "car",
    3: "motorcycle",
    5: "bus",
    7: "truck",
}


def has_yolo_runtime() -> bool:
    return (
        importlib.util.find_spec("ultralytics") is not None
        and importlib.util.find_spec("cv2") is not None
    )


def _validate_magic_bytes(header: bytes, ext: str) -> bool:
    if len(header) < 12:
        return False
    if ext in (".mp4", ".mov"):
        return header[4:8] == b"ftyp"
    if ext in (".webm", ".mkv"):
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


def _assign_zone(bbox_norm: tuple[float, float, float, float], zones: list[dict[str, Any]]) -> str:
    gx, gy = ground_contact_point(bbox_norm)
    ordered = sorted(
        zones,
        key=lambda z: 0 if z["kind"] == "restricted" else (1 if z["kind"] == "gate" else 2),
    )
    for z in ordered:
        poly = [(float(p[0]), float(p[1])) for p in z["polygon"]]
        if point_in_polygon(gx, gy, poly):
            return z["id"]
    return zones[0]["id"] if zones else "gate"


def _draw_zones(cv2_mod, img, zones: list[dict[str, Any]]) -> None:
    h, w = img.shape[:2]
    for z in zones:
        if z["kind"] == "perimeter":
            continue
        pts = [(int(p[0] * w), int(p[1] * h)) for p in z["polygon"]]
        color = (31, 90, 240) if z["kind"] == "restricted" else (210, 210, 210)  # BGR
        for i in range(len(pts)):
            cv2_mod.line(img, pts[i], pts[(i + 1) % len(pts)], color, 2)
        cv2_mod.putText(
            img,
            z["name"].upper(),
            (pts[0][0] + 6, max(18, pts[0][1] + 18)),
            cv2_mod.FONT_HERSHEY_SIMPLEX,
            0.46,
            color,
            1,
            cv2_mod.LINE_AA,
        )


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
    mission_id: str | None = None
    run_id: str | None = None
    video_url: str | None = None
    annotated_path: Path | None = None
    class_totals: dict[str, int] = field(default_factory=dict)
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
            "mission_id": self.mission_id,
            "run_id": self.run_id,
            "video_url": self.video_url,
            "class_totals": self.class_totals,
            "frame_count_indexed": len(self.frames_summary),
            "frames_preview": self.frames_summary[:10],
        }


_JOBS: dict[str, VideoJob] = {}
_JOBS_LOCK = threading.Lock()
MAX_JOBS_IN_MEMORY = 50


def _evict_old_jobs() -> None:
    if len(_JOBS) <= MAX_JOBS_IN_MEMORY:
        return
    terminal = [jid for jid, j in _JOBS.items() if j.status in ("complete", "failed", "cancelled")]
    while len(_JOBS) > MAX_JOBS_IN_MEMORY and terminal:
        old = _JOBS.pop(terminal.pop(0), None)
        if old and old.annotated_path and old.annotated_path.exists():
            old.annotated_path.unlink(missing_ok=True)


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


def _process_with_yolo_and_save_mission(job: VideoJob, ffmpeg: str) -> None:
    """Run native-FPS YOLO11n + ByteTrack, save annotated H.264 clip, and commit real SQL mission."""
    import cv2
    from ultralytics import YOLO

    zones_models = list(DEFAULT_ZONES)
    zones = [z.model_dump() for z in zones_models]

    cap = cv2.VideoCapture(str(job.file_path))
    if not cap.isOpened():
        raise RuntimeError("OpenCV failed to open uploaded video.")

    src_fps = float(cap.get(cv2.CAP_PROP_FPS) or 12.0)
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    total_src_est = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    max_src_frames = min(
        total_src_est if total_src_est > 0 else MAX_VIDEO_SECONDS * int(max(1, src_fps)),
        int(MAX_VIDEO_SECONDS * max(1.0, src_fps)) + 1,
    )
    stride = max(1, int(round(src_fps / max(1, job.fps))))
    job.total = max(1, max_src_frames)
    job.phase = "tracking_yolo11n"
    job.detector_status = "yolo11n+bytetrack"

    raw_mp4 = (UPLOAD_DIR / f"annotated_{job.id}.raw.mp4").resolve()
    out_mp4 = (UPLOAD_DIR / f"annotated_{job.id}.mp4").resolve()
    if not str(out_mp4).startswith(str(UPLOAD_DIR) + os.sep):
        raise RuntimeError("Invalid output path.")

    weights = str(ROOT_DIR / "yolo11n.pt") if (ROOT_DIR / "yolo11n.pt").exists() else "yolo11n.pt"
    model = YOLO(weights)
    fourcc = cv2.VideoWriter_fourcc(*"mp4v")
    writer = cv2.VideoWriter(str(raw_mp4), fourcc, float(src_fps), (width, height))

    frames_models: list[Frame] = []
    source_idx = 0
    seq = 0
    max_indexed = min(MAX_EXTRACTED_FRAMES, MAX_VIDEO_SECONDS * job.fps)

    try:
        while source_idx < max_src_frames and seq < max_indexed:
            if job.cancelled:
                job.status = "cancelled"
                job.phase = "cancelled"
                return
            ok, frame_bgr = cap.read()
            if not ok:
                break

            pts_ms_real = int(round(cap.get(cv2.CAP_PROP_POS_MSEC)))
            if pts_ms_real <= 0 and source_idx > 0:
                pts_ms_real = int(round((source_idx / max(1.0, src_fps)) * 1000.0))

            # Track EVERY native frame so ByteTrack Kalman association & confirmation work properly
            results = model.track(
                frame_bgr,
                persist=True,
                tracker="bytetrack.yaml",
                classes=list(COCO_TO_CLASS.keys()),
                conf=0.25,
                verbose=False,
            )

            annotated = frame_bgr.copy()
            _draw_zones(cv2, annotated, zones)

            detections: list[Detection] = []
            people_count = 0
            if results and results[0].boxes is not None and len(results[0].boxes) > 0:
                boxes = results[0].boxes
                for idx in range(len(boxes)):
                    cls_id = int(boxes.cls[idx].item())
                    obj_name = COCO_TO_CLASS.get(cls_id)
                    if not obj_name:
                        continue
                    conf = float(boxes.conf[idx].item())
                    tid = int(boxes.id[idx].item()) if boxes.id is not None else None
                    x1, y1, x2, y2 = boxes.xyxy[idx].tolist()
                    nx1 = max(0.0, min(1.0, x1 / max(1, width)))
                    ny1 = max(0.0, min(1.0, y1 / max(1, height)))
                    nx2 = max(0.0, min(1.0, x2 / max(1, width)))
                    ny2 = max(0.0, min(1.0, y2 / max(1, height)))
                    bbox_norm = (round(nx1, 4), round(ny1, 4), round(nx2, 4), round(ny2, 4))
                    z_id = _assign_zone(bbox_norm, zones)
                    if obj_name == "person":
                        people_count += 1
                    detections.append(
                        Detection(
                            object=obj_name,  # type: ignore[arg-type]
                            raw_id=tid,
                            confidence=round(conf, 3),
                            zone=z_id,
                            bbox=bbox_norm,
                        )
                    )
                    box_color = (230, 230, 230) if obj_name == "person" else (31, 90, 240)
                    cv2.rectangle(annotated, (int(x1), int(y1)), (int(x2), int(y2)), box_color, 2)
                    cv2.putText(
                        annotated,
                        f"{obj_name} #{tid if tid is not None else '?'} {conf:.0%}",
                        (int(x1), max(16, int(y1) - 6)),
                        cv2.FONT_HERSHEY_SIMPLEX,
                        0.46,
                        box_color,
                        2,
                        cv2.LINE_AA,
                    )

            writer.write(annotated)

            if source_idx % stride == 0:
                for d in detections:
                    job.class_totals[d.object] = job.class_totals.get(d.object, 0) + 1

                if detections:
                    primary = sorted(
                        detections,
                        key=lambda d: (0 if d.zone == "yard" else 1, -d.confidence),
                    )[0]
                    counts_here: dict[str, int] = {}
                    for d in detections:
                        counts_here[d.object] = counts_here.get(d.object, 0) + 1
                    summary_txt = ", ".join(f"{v} {k}" for k, v in counts_here.items())
                    desc = f"Detected {summary_txt} (primary in {primary.zone})"
                    p_obj, p_tid, p_zone = primary.object, primary.raw_id, primary.zone
                else:
                    p_obj, p_tid, p_zone = "empty", None, "gate"
                    desc = "No supported objects detected"

                frames_models.append(
                    Frame(
                        seq=seq,
                        object=p_obj,  # type: ignore[arg-type]
                        raw_id=p_tid,
                        zone=p_zone,
                        altitude_m=12.0,
                        description=desc[:200],
                        people_count=people_count,
                        detections=detections or None,
                    )
                )
                job.frames_summary.append({
                    "seq": seq,
                    "pts_us": pts_ms_real * 1000,
                    "analyzed": True,
                    "object": p_obj,
                })
                seq += 1

            source_idx += 1
            job.processed = source_idx
            job.heartbeat_ts = time.time()
    finally:
        cap.release()
        writer.release()

    if job.cancelled:
        raw_mp4.unlink(missing_ok=True)
        return

    job.phase = "transcoding"
    proc = subprocess.run(
        [
            ffmpeg, "-y", "-v", "error", "-i", str(raw_mp4),
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
            str(out_mp4),
        ],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    raw_mp4.unlink(missing_ok=True)
    if proc.returncode != 0:
        out_mp4.unlink(missing_ok=True)
        raise RuntimeError("H.264 transcode failed.")

    job.annotated_path = out_mp4
    job.video_url = f"/api/jobs/{job.id}/video"
    job.phase = "saving_mission"

    # Commit a real runtime mission + run atomically into SQLite
    with db_mod.transaction(write=True) as con:
        created = service.create_mission(
            con,
            job.owner_hash,
            MissionCreate(
                threshold_s=10,
                title=f"Upload: {job.original_name}",
                capture_anchor_utc="2026-12-19T08:30:00Z",  # explicit daytime anchor
                rule_config=RuleConfig(gate_occupancy_s=10),
                zones=zones_models,
            ),
        )
        mid = created["id"]
        m_row = service.get_mission_row(con, mid, job.owner_hash)
        rid = m_row["active_run_id"]
        # Mark source_type truthfully as runtime YOLO11n+ByteTrack; keep mission_control
        # status='manual' (scenario IS NULL) so the existing CHECK constraint holds and
        # the server-clock runner never touches uploaded missions. The run itself is 'complete'.
        con.execute("UPDATE mission_control SET source_type='runtime' WHERE id=?", (mid,))
        con.execute(
            "UPDATE runs SET source_type='runtime', model_version='yolo11n+bytetrack', status='complete', total_frames=? WHERE id=?",
            (len(frames_models), rid),
        )
        m_row = service.get_mission_row(con, mid, job.owner_hash)
        service.store_frames(con, m_row, frames_models, write_legacy=True, target_run_id=rid)
        # Store video_url inside run state_json so it persists across snapshot fetches
        st = json.loads(con.execute("SELECT state_json FROM runs WHERE id=?", (rid,)).fetchone()[0])
        st["video_url"] = job.video_url
        con.execute("UPDATE runs SET state_json=?, completed_at_utc=? WHERE id=?", (json.dumps(st), service.utc_now_iso(), rid))

    job.mission_id = mid
    job.run_id = rid
    job.status = "complete"
    job.phase = "complete"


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
        if duration <= 0:
            raise RuntimeError("Uploaded video has zero or unreadable duration.")

        # Full real YOLO11n + ByteTrack path when installed locally
        if has_yolo_runtime():
            _process_with_yolo_and_save_mission(job, ffmpeg)
            return

        # Graceful index-only fallback on slim cloud containers without PyTorch
        est_total = min(MAX_EXTRACTED_FRAMES, max(1, int(duration * job.fps)))
        job.total = est_total
        job.phase = "extracting_frames"
        job.detector_status = "ultralytics_not_installed_index_only"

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
                raise RuntimeError("ffmpeg failed during frame extraction.")
            extracted = sorted(out_dir.glob("frame_*.jpg"))
            job.total = len(extracted)
            step_us = int(1_000_000 / max(1, job.fps))
            for idx, _img in enumerate(extracted):
                if job.cancelled:
                    job.status = "cancelled"
                    job.phase = "cancelled"
                    return
                job.frames_summary.append({
                    "seq": idx,
                    "pts_us": idx * step_us,
                    "analyzed": False,
                    "object": "unknown",
                })
                job.processed = idx + 1
                job.heartbeat_ts = time.time()
            job.status = "complete"
            job.phase = "complete"
        finally:
            shutil.rmtree(out_dir, ignore_errors=True)
    except Exception:
        logging.exception("Video processing job %s failed", job.id)
        job.status = "failed"
        job.phase = "error"
        job.error = "Video processing failed. Check container integrity and server logs."
    finally:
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


def get_job_video_path(owner_hash: str, job_id: str) -> Path:
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
    if job is None or job.owner_hash != owner_hash:
        raise HTTPException(404, "Video not found")
    if not job.annotated_path or not job.annotated_path.exists():
        raise HTTPException(404, "Annotated video not available")
    resolved = job.annotated_path.resolve()
    if not str(resolved).startswith(str(UPLOAD_DIR) + os.sep):
        raise HTTPException(400, "Invalid video path")
    return resolved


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
