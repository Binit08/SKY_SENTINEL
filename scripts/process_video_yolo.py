"""Offline YOLO11n + ByteTrack processor that feeds SkySentinel's temporal engine.

Usage:
    .venv/bin/python -m scripts.process_video_yolo \
        --input samples/person-bicycle-car-detection.mp4 \
        --name outdoor-real-v1 \
        --fps 1 \
        --max-seconds 40

Outputs:
    1. scenarios/prerecorded/<name>.json   (versioned, real detections + PTS metadata)
    2. web/public/demo/<name>.mp4          (H.264 annotated preview video with boxes, track IDs, zones)
"""
import argparse
import json
import shutil
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import cv2
from ultralytics import YOLO

from backend.rules import ground_contact_point, point_in_polygon
from backend.scenarios import DEFAULT_ZONES

# COCO class ID -> SkySentinel 6 supported security classes
COCO_TO_CLASS: dict[int, str] = {
    0: "person",
    1: "bicycle",
    2: "car",
    3: "motorcycle",
    5: "bus",
    7: "truck",
}

ROOT_DIR = Path(__file__).resolve().parent.parent


def _assign_zone(bbox_norm: tuple[float, float, float, float], zones: list[dict[str, Any]]) -> str:
    gx, gy = ground_contact_point(bbox_norm)
    # Check restricted / gate zones first, then perimeter/fallback
    ordered = sorted(zones, key=lambda z: 0 if z["kind"] == "restricted" else (1 if z["kind"] == "gate" else 2))
    for z in ordered:
        poly = [(float(p[0]), float(p[1])) for p in z["polygon"]]
        if point_in_polygon(gx, gy, poly):
            return z["id"]
    return zones[0]["id"] if zones else "gate"


def _draw_zones(img, zones: list[dict[str, Any]]) -> None:
    h, w = img.shape[:2]
    for z in zones:
        if z["kind"] == "perimeter":
            continue
        pts = [(int(p[0] * w), int(p[1] * h)) for p in z["polygon"]]
        color = (68, 68, 239) if z["kind"] == "restricted" else (238, 211, 34)  # BGR
        for i in range(len(pts)):
            cv2.line(img, pts[i], pts[(i + 1) % len(pts)], color, 2)
        cv2.putText(
            img,
            f"{z['name']} ({z['kind']})",
            (pts[0][0] + 6, max(18, pts[0][1] + 18)),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.48,
            color,
            1,
            cv2.LINE_AA,
        )


def process_clip(
    input_path: Path,
    name: str,
    target_fps: int = 1,
    max_seconds: int = 40,
    conf_thresh: float = 0.25,
    weights: str = "yolo11n.pt",
) -> tuple[Path, Path]:
    if not input_path.exists():
        raise FileNotFoundError(f"Video not found: {input_path}")

    zones = [z.model_dump() for z in DEFAULT_ZONES]
    cap = cv2.VideoCapture(str(input_path))
    if not cap.isOpened():
        raise RuntimeError(f"OpenCV failed to open {input_path}")

    src_fps = float(cap.get(cv2.CAP_PROP_FPS) or 12.0)
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    stride = max(1, int(round(src_fps / max(1, target_fps))))

    out_json = ROOT_DIR / "scenarios" / "prerecorded" / f"{name}.json"
    out_json.parent.mkdir(parents=True, exist_ok=True)
    out_mp4 = ROOT_DIR / "web" / "public" / "demo" / f"{name}.mp4"
    out_mp4.parent.mkdir(parents=True, exist_ok=True)
    raw_mp4 = out_mp4.with_suffix(".raw.mp4")

    model = YOLO(weights)
    fourcc = cv2.VideoWriter_fourcc(*"mp4v")
    # Write annotated video at native source FPS for smooth playback & accurate ByteTrack demo
    writer = cv2.VideoWriter(str(raw_mp4), fourcc, float(src_fps), (width, height))

    frames_out: list[dict[str, Any]] = []
    source_idx = 0
    seq = 0
    max_frames = max_seconds * target_fps
    max_source_frames = int(max_seconds * src_fps) + 1
    class_totals: dict[str, int] = {}

    try:
        while source_idx < max_source_frames and seq < max_frames:
            ok, frame_bgr = cap.read()
            if not ok:
                break

            pts_ms_real = int(round(cap.get(cv2.CAP_PROP_POS_MSEC)))
            if pts_ms_real <= 0 and source_idx > 0:
                pts_ms_real = int(round((source_idx / src_fps) * 1000.0))

            # Run ByteTrack on EVERY native frame so Kalman association & track confirmation work.
            # Subsampling input before ByteTrack breaks track confirmation on short clips!
            results = model.track(
                frame_bgr,
                persist=True,
                tracker="bytetrack.yaml",
                classes=list(COCO_TO_CLASS.keys()),
                conf=conf_thresh,
                verbose=False,
            )

            annotated = frame_bgr.copy()
            _draw_zones(annotated, zones)

            detections: list[dict[str, Any]] = []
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
                    nx1 = max(0.0, min(1.0, x1 / width))
                    ny1 = max(0.0, min(1.0, y1 / height))
                    nx2 = max(0.0, min(1.0, x2 / width))
                    ny2 = max(0.0, min(1.0, y2 / height))
                    bbox_norm = (round(nx1, 4), round(ny1, 4), round(nx2, 4), round(ny2, 4))
                    z_id = _assign_zone(bbox_norm, zones)
                    if obj_name == "person":
                        people_count += 1
                    detections.append({
                        "object": obj_name,
                        "raw_id": tid,
                        "confidence": round(conf, 3),
                        "zone": z_id,
                        "bbox": list(bbox_norm),
                    })

                    # Draw crisp box & track label on every video frame
                    box_color = (191, 212, 45) if obj_name == "person" else (238, 211, 34)  # BGR
                    cv2.rectangle(annotated, (int(x1), int(y1)), (int(x2), int(y2)), box_color, 2)
                    label = f"{obj_name} #{tid if tid is not None else '?'} {conf:.0%}"
                    cv2.putText(
                        annotated,
                        label,
                        (int(x1), max(16, int(y1) - 6)),
                        cv2.FONT_HERSHEY_SIMPLEX,
                        0.48,
                        box_color,
                        2,
                        cv2.LINE_AA,
                    )

            cv2.putText(
                annotated,
                f"SkySentinel REAL (YOLO11n+ByteTrack) | idx={seq} | t={pts_ms_real/1000:.1f}s",
                (10, height - 12),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.48,
                (240, 240, 240),
                1,
                cv2.LINE_AA,
            )
            writer.write(annotated)

            # Emit indexed SkySentinel frame at target sampling rate (default 1 Hz)
            if source_idx % stride == 0:
                for d in detections:
                    class_totals[d["object"]] = class_totals.get(d["object"], 0) + 1

                if detections:
                    primary = sorted(
                        detections,
                        key=lambda d: (0 if d["zone"] == "yard" else 1, -d["confidence"]),
                    )[0]
                    primary_obj = primary["object"]
                    primary_tid = primary["raw_id"]
                    primary_zone = primary["zone"]
                    counts_here: dict[str, int] = {}
                    for d in detections:
                        counts_here[d["object"]] = counts_here.get(d["object"], 0) + 1
                    summary_parts = [f"{v} {k}" for k, v in counts_here.items()]
                    desc = f"YOLO11n+ByteTrack detected {', '.join(summary_parts)} (primary in {primary_zone})"
                else:
                    primary_obj = "empty"
                    primary_tid = None
                    primary_zone = "gate"
                    desc = "No supported objects detected in frame"

                frames_out.append({
                    "seq": seq,
                    "pts_ms_source": pts_ms_real,
                    "object": primary_obj,
                    "raw_id": primary_tid,
                    "zone": primary_zone,
                    "altitude_m": 12.0,  # fixed outdoor camera approx (unknown drone GPS)
                    "description": desc[:200],
                    "people_count": people_count,
                    "detections": detections,
                })
                seq += 1

            source_idx += 1
    finally:
        cap.release()
        writer.release()

    # Re-encode to browser-friendly H.264 + faststart if ffmpeg is present
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg and raw_mp4.exists():
        proc = subprocess.run(
            [
                ffmpeg, "-y", "-v", "error", "-i", str(raw_mp4),
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
                str(out_mp4),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        raw_mp4.unlink(missing_ok=True)
        if proc.returncode != 0:
            raise RuntimeError(f"ffmpeg H.264 transcode failed: {proc.stderr}")
    elif raw_mp4.exists():
        raw_mp4.replace(out_mp4)

    payload = {
        "name": name,
        "title": "Outdoor Traffic & Pedestrian (Real YOLO11n)",
        "description": (
            f"Prerecorded real clip processed offline with {weights} + ByteTrack "
            f"at {target_fps} FPS ({len(frames_out)} indexed frames)."
        ),
        "source_type": "prerecorded",
        "model_version": f"{Path(weights).stem}+bytetrack",
        "capture_anchor_utc": "2026-12-19T08:30:00Z",  # explicit daytime anchor
        "site_timezone": "Asia/Kolkata",
        "video_url": f"/demo/{name}.mp4",
        "input_filename": input_path.name,
        "src_fps": round(src_fps, 2),
        "target_fps": target_fps,
        "width": width,
        "height": height,
        "class_detection_totals": class_totals,
        "generated_at_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "zones": zones,
        "frames": frames_out,
    }
    out_json.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return out_json, out_mp4


def main() -> None:
    parser = argparse.ArgumentParser(description="Process video with YOLO11n + ByteTrack")
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--name", default="outdoor-real-v1")
    parser.add_argument("--fps", type=int, default=1, choices=[1, 2, 3, 5])
    parser.add_argument("--max-seconds", type=int, default=40)
    parser.add_argument("--conf", type=float, default=0.25)
    parser.add_argument("--weights", default="yolo11n.pt")
    args = parser.parse_args()

    out_json, out_mp4 = process_clip(
        args.input, args.name, args.fps, args.max_seconds, args.conf, args.weights
    )
    print(f"Wrote detections: {out_json}")
    print(f"Wrote annotated clip: {out_mp4}")


if __name__ == "__main__":
    main()
