"""Single-owner webcam hub, Tier A headshot crop, Tier B seated plate, and Virtual Camera output."""
from __future__ import annotations

import math
import threading
import time
from collections import deque
from typing import Optional

import cv2
import numpy as np

from .config import HubConfig
from .vsr_capture import MouthRoiBuffer

try:
    import pyvirtualcam  # type: ignore
except ImportError:  # pragma: no cover - optional hardware bridge
    pyvirtualcam = None


def compute_headshot_crop(
    frame: np.ndarray,
    zoom: float = 1.65,
    y_offset: float = -0.10,
    face_center: Optional[tuple[float, float]] = None,
    output_size: Optional[tuple[int, int]] = None,
) -> np.ndarray:
    """Compute a tight head-and-shoulders crop (Tier A) so chest-level hands stay below frame."""
    h, w = frame.shape[:2]
    zoom = max(1.0, min(3.0, float(zoom)))
    out_w, out_h = output_size if output_size else (w, h)
    target_aspect = out_w / max(1, out_h)

    crop_h = max(16, int(round(h / zoom)))
    crop_w = max(16, int(round(crop_h * target_aspect)))
    if crop_w > w:
        crop_w = w
        crop_h = max(16, int(round(crop_w / target_aspect)))

    cx = float(face_center[0]) * w if face_center else w * 0.5
    cy = (float(face_center[1]) if face_center else 0.5) * h + y_offset * h

    x0 = int(round(cx - crop_w / 2))
    y0 = int(round(cy - crop_h / 2))
    x0 = max(0, min(w - crop_w, x0))
    y0 = max(0, min(h - crop_h, y0))
    cropped = frame[y0 : y0 + crop_h, x0 : x0 + crop_w]
    if cropped.shape[1] != out_w or cropped.shape[0] != out_h:
        return cv2.resize(cropped, (out_w, out_h), interpolation=cv2.INTER_LINEAR)
    return cropped


def blend_frames(src: np.ndarray, dst: np.ndarray, alpha: float) -> np.ndarray:
    """Smoothly cross-fade two equal-sized BGR frames."""
    a = max(0.0, min(1.0, float(alpha)))
    if a <= 0.001:
        return src
    if a >= 0.999:
        return dst
    return cv2.addWeighted(src, 1.0 - a, dst, a, 0.0)


def composite_mouth_patch(
    base_frame: np.ndarray,
    patch_bgr: np.ndarray,
    box: tuple[int, int, int, int],
    feather: int = 24,
) -> np.ndarray:
    """Blend a lower-face MuseTalk patch (x1, y1, x2, y2) onto base_frame with soft elliptical feathering."""
    h, w = base_frame.shape[:2]
    x1, y1, x2, y2 = box
    x1, y1 = max(0, int(x1)), max(0, int(y1))
    x2, y2 = min(w, int(x2)), min(h, int(y2))
    pw, ph = x2 - x1, y2 - y1
    if pw < 8 or ph < 8:
        return base_frame

    resized = cv2.resize(patch_bgr, (pw, ph), interpolation=cv2.INTER_LINEAR)
    mask = np.zeros((ph, pw), dtype=np.float32)
    cv2.ellipse(
        mask,
        (pw // 2, int(ph * 0.54)),
        (max(1, int(pw * 0.43)), max(1, int(ph * 0.40))),
        0,
        0,
        360,
        1.0,
        -1,
    )
    k = max(3, int(feather) | 1)
    mask = cv2.GaussianBlur(mask, (k, k), sigmaX=k / 3.0)
    mask_3 = mask[:, :, None]

    out = base_frame.copy()
    roi = out[y1:y2, x1:x2].astype(np.float32)
    blended = roi * (1.0 - mask_3) + resized.astype(np.float32) * mask_3
    out[y1:y2, x1:x2] = np.clip(blended, 0, 255).astype(np.uint8)
    return out


def draw_status_pill(frame: np.ndarray, text: str, accent_bgr: tuple[int, int, int] = (198, 228, 133)) -> np.ndarray:
    """Render a subtle corner status pill (e.g. 'One moment...' or 'Assisted voice')."""
    if not text:
        return frame
    out = frame.copy()
    font = cv2.FONT_HERSHEY_SIMPLEX
    scale = max(0.5, min(0.85, out.shape[0] / 1080.0))
    thickness = 1 if scale < 0.7 else 2
    (tw, th), _ = cv2.getTextSize(text, font, scale, thickness)
    pad_x, pad_y = 16, 10
    x1, y1 = 22, out.shape[0] - th - pad_y * 2 - 22
    x2, y2 = x1 + tw + pad_x * 2 + 16, y1 + th + pad_y * 2
    x2 = min(out.shape[1] - 16, x2)
    y1 = max(12, y1)

    overlay = out.copy()
    cv2.rectangle(overlay, (x1, y1), (x2, y2), (24, 38, 48), -1)
    cv2.addWeighted(overlay, 0.80, out, 0.20, 0.0, out)
    cv2.rectangle(out, (x1, y1), (x2, y2), accent_bgr, 1)
    cv2.circle(out, (x1 + 16, (y1 + y2) // 2), 5, accent_bgr, -1)
    cv2.putText(out, text, (x1 + 30, y2 - pad_y - 1), font, scale, (240, 248, 252), thickness, cv2.LINE_AA)
    return out


def make_synthetic_frame(width: int, height: int, t: float) -> np.ndarray:
    """Clean animated placeholder frame used in --dry-run mode or before a camera opens."""
    frame = np.zeros((height, width, 3), dtype=np.uint8)
    frame[:, :] = (46, 36, 22)
    cx, cy = width // 2, int(height * 0.45 + 6 * math.sin(t * 1.4))
    cv2.ellipse(frame, (cx, cy + int(height * 0.34)), (int(width * 0.20), int(height * 0.22)), 0, 0, 360, (78, 86, 62), -1)
    cv2.circle(frame, (cx, cy), int(min(width, height) * 0.14), (156, 178, 205), -1)
    cv2.circle(frame, (cx - int(width * 0.035), cy - 12), 7, (38, 28, 24), -1)
    cv2.circle(frame, (cx + int(width * 0.035), cy - 12), 7, (38, 28, 24), -1)
    mouth_h = int(6 + 5 * max(0.0, math.sin(t * 2.2)))
    cv2.ellipse(frame, (cx, cy + 32), (24, mouth_h), 0, 0, 180, (92, 68, 72), 3)
    cv2.putText(
        frame,
        "MyTurn Media Hub (Dry Run)",
        (28, 44),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.75,
        (210, 232, 240),
        2,
        cv2.LINE_AA,
    )
    return frame


class SeatedPlateBuffer:
    """Stores a fresh 5-second seated loop in memory for Tier B (hands near face)."""

    def __init__(self, max_frames: int = 150) -> None:
        self._lock = threading.Lock()
        self._frames: list[np.ndarray] = []
        self._max_frames = max_frames
        self._recording = False
        self._deadline = 0.0
        self._cursor = 0
        self._direction = 1

    def start_recording(self, seconds: float = 5.0) -> None:
        with self._lock:
            self._frames = []
            self._recording = True
            self._deadline = time.monotonic() + max(1.0, min(10.0, seconds))
            self._cursor = 0
            self._direction = 1

    def push_if_recording(self, frame: np.ndarray) -> bool:
        with self._lock:
            if not self._recording:
                return False
            if len(self._frames) < self._max_frames:
                self._frames.append(frame.copy())
            if time.monotonic() >= self._deadline or len(self._frames) >= self._max_frames:
                self._recording = False
                return False
            return True

    def is_recording(self) -> bool:
        with self._lock:
            return self._recording

    def ready(self) -> bool:
        with self._lock:
            return len(self._frames) >= 10

    def next_frame(self) -> Optional[np.ndarray]:
        with self._lock:
            if not self._frames:
                return None
            frame = self._frames[self._cursor]
            if len(self._frames) > 1:
                self._cursor += self._direction
                if self._cursor >= len(self._frames) - 1:
                    self._cursor = len(self._frames) - 1
                    self._direction = -1
                elif self._cursor <= 0:
                    self._cursor = 0
                    self._direction = 1
            return frame

    def clear(self) -> None:
        with self._lock:
            self._frames = []
            self._recording = False


def estimate_lighting_quality(frame_bgr: np.ndarray) -> dict:
    """Quick brightness check for the Pre-Call Calibration Wizard (no biometric retention)."""
    gray = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2GRAY) if frame_bgr.ndim == 3 else frame_bgr
    mean_luma = float(np.mean(gray))
    contrast = float(np.std(gray))
    if mean_luma < 55:
        rating = "dark"
    elif mean_luma > 215:
        rating = "bright"
    else:
        rating = "good"
    return {"meanLuma": round(mean_luma, 1), "contrast": round(contrast, 1), "rating": rating}


def make_neutral_slate_frame(
    width: int,
    height: int,
    message: str = "Safe view paused (hands near face)",
) -> np.ndarray:
    """Neutral non-biometric slate used in hidden-hand mode when no clean seated plate is ready."""
    frame = np.full((height, width, 3), (30, 34, 40), dtype=np.uint8)
    font = cv2.FONT_HERSHEY_SIMPLEX
    scale = max(0.55, min(0.95, width / 1280.0))
    (tw, th), _ = cv2.getTextSize(message, font, scale, 2)
    x = max(24, (width - tw) // 2)
    y = max(th + 24, height // 2)
    cv2.putText(frame, message, (x, y), font, scale, (220, 232, 240), 2, cv2.LINE_AA)
    return frame


def should_pause_lipsync_for_head_yaw(
    head_yaw_deg: float,
    max_yaw_deg: float = 25.0,
    currently_paused: bool = False,
    resume_yaw_deg: float = 20.0,
) -> bool:
    """Pause lower-face synthesis with hysteresis (>25 deg enter, <20 deg resume)."""
    yaw = abs(float(head_yaw_deg))
    if currently_paused:
        return yaw >= resume_yaw_deg
    return yaw > max_yaw_deg


class CameraHub:
    """Owns the physical webcam, runs Tier A/B mixing, feeds Virtual Cam, and buffers mouth ROI clips."""

    def __init__(self, config: HubConfig) -> None:
        self.config = config
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._cap: Optional[cv2.VideoCapture] = None
        self._vcam = None
        self.camera_open = False
        self.virtual_cam_active = False
        self.plate = SeatedPlateBuffer(max_frames=config.fps * 6)
        self.plate_mode = "tier-a"
        self.transparent_signing = False
        self.hand_near_face = False
        self.landmarks_ok = True
        self.unapproved_frames = 0
        self.head_yaw_deg = 0.0
        self._yaw_paused = False
        self.lighting: dict = {"meanLuma": 0.0, "contrast": 0.0, "rating": "unknown"}
        self.assistive_badge = True
        self.speaking = False
        self.floor_hold_text = ""
        self._blend_alpha = 0.0
        self._latest_raw: Optional[np.ndarray] = None
        self._latest_output: Optional[np.ndarray] = None
        self._mouth_buffer = MouthRoiBuffer(max_frames=config.fps * 5, size=96)
        self._last_mouth_mp4: bytes = b""
        self._recording_mouth = False
        self._patch_queue: deque[tuple[np.ndarray, tuple[int, int, int, int]]] = deque(maxlen=60)
        self._on_frame_callbacks: list = []

    def add_frame_callback(self, callback) -> None:
        self._on_frame_callbacks.append(callback)

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._loop, daemon=True, name="myturn-camera-hub")
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread:
            self._thread.join(timeout=2.0)
        if self._cap is not None:
            self._cap.release()
            self._cap = None
        if self._vcam is not None:
            try:
                self._vcam.close()
            except Exception:
                pass
            self._vcam = None
        self.camera_open = False
        self.virtual_cam_active = False

    def push_patch(self, patch_bgr: np.ndarray, box: tuple[int, int, int, int]) -> None:
        with self._lock:
            self._patch_queue.append((patch_bgr, box))

    def start_mouth_capture(self) -> None:
        with self._lock:
            self._mouth_buffer.clear()
            self._recording_mouth = True

    def stop_mouth_capture(self) -> list[np.ndarray]:
        with self._lock:
            self._recording_mouth = False
            frames = self._mouth_buffer.resample(target_fps=self.config.fps)
            self._mouth_buffer.clear()
            return frames

    def set_last_mouth_mp4(self, data: bytes) -> None:
        with self._lock:
            self._last_mouth_mp4 = data

    def consume_last_mouth_mp4(self) -> bytes:
        with self._lock:
            data = self._last_mouth_mp4
            self._last_mouth_mp4 = b""
            return data

    def wipe_biometrics(self) -> None:
        """Clear all in-RAM camera frames, seated plates, mouth buffers, and queued patches."""
        self.plate.clear()
        with self._lock:
            self._mouth_buffer.clear()
            self._last_mouth_mp4 = b""
            self._patch_queue.clear()
            self._latest_raw = None
            self._latest_output = None
            self._recording_mouth = False
            self.hand_near_face = False
            self.landmarks_ok = True
            self._yaw_paused = False
            self.floor_hold_text = ""
            self.speaking = False

    def compose_output_frame(
        self,
        raw: np.ndarray,
        *,
        interval: float = 0.04,
        patch: Optional[tuple[np.ndarray, tuple[int, int, int, int]]] = None,
        hand_near_face: Optional[bool] = None,
        landmarks_ok: Optional[bool] = None,
        record_plate: bool = False,
    ) -> np.ndarray:
        """Compose a single output frame while enforcing hidden-hand safety gates.

        In hidden-hand mode (transparent_signing=False), if hands are near the face or
        landmarks are missing/uncertain, NEVER fall back to the raw webcam feed: use
        the seated plate if ready, otherwise a neutral non-biometric slate.
        """
        near_face = self.hand_near_face if hand_near_face is None else bool(hand_near_face)
        lm_ok = self.landmarks_ok if landmarks_ok is None else bool(landmarks_ok)

        if self.transparent_signing:
            output = cv2.resize(raw, (self.config.output_width, self.config.output_height), interpolation=cv2.INTER_LINEAR)
            if record_plate:
                self.lighting = estimate_lighting_quality(output)
        else:
            if near_face or not lm_ok:
                # Strict hidden-hand gate: never pass raw frame while hand/face state is unsafe.
                plate_frame = self.plate.next_frame() if self.plate.ready() else None
                if plate_frame is not None:
                    output = plate_frame
                else:
                    output = make_neutral_slate_frame(self.config.output_width, self.config.output_height)
                self._blend_alpha = 1.0 if plate_frame is not None else 0.0
            else:
                headshot = compute_headshot_crop(
                    raw,
                    zoom=self.config.crop_zoom,
                    y_offset=self.config.crop_y_offset,
                    output_size=(self.config.output_width, self.config.output_height),
                )
                if record_plate:
                    self.lighting = estimate_lighting_quality(headshot)
                    self.plate.push_if_recording(headshot)
                target_tier_b = self.plate_mode == "tier-b" and self.plate.ready()
                fade_step = interval / 0.15  # 150 ms cross-fade
                self._blend_alpha = min(1.0, self._blend_alpha + fade_step) if target_tier_b else max(0.0, self._blend_alpha - fade_step)
                plate_frame = self.plate.next_frame() if target_tier_b or self._blend_alpha > 0.001 else None
                output = blend_frames(headshot, plate_frame, self._blend_alpha) if plate_frame is not None else headshot

        self._yaw_paused = should_pause_lipsync_for_head_yaw(
            self.head_yaw_deg,
            currently_paused=self._yaw_paused,
        )
        if patch is not None and not self.transparent_signing and not self._yaw_paused:
            patch_bgr, box = patch
            output = composite_mouth_patch(output, patch_bgr, box)

        if self.floor_hold_text:
            output = draw_status_pill(output, self.floor_hold_text, (117, 210, 255))
        elif self.speaking and self.assistive_badge:
            output = draw_status_pill(output, "Speaking · Assisted voice", (198, 228, 133))
        return output

    def get_latest_raw(self) -> Optional[np.ndarray]:
        with self._lock:
            return None if self._latest_raw is None else self._latest_raw.copy()

    def get_latest_jpeg(self, quality: int = 80) -> Optional[bytes]:
        with self._lock:
            frame = self._latest_output
            if frame is None:
                return None
        ok, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, quality])
        return buf.tobytes() if ok else None

    def _open_hardware(self) -> None:
        if not self.config.dry_run:
            cap = cv2.VideoCapture(self.config.camera_index, cv2.CAP_DSHOW if hasattr(cv2, "CAP_DSHOW") else 0)
            if cap.isOpened():
                cap.set(cv2.CAP_PROP_FRAME_WIDTH, self.config.capture_width)
                cap.set(cv2.CAP_PROP_FRAME_HEIGHT, self.config.capture_height)
                cap.set(cv2.CAP_PROP_FPS, self.config.fps)
                self._cap = cap
                self.camera_open = True
        if pyvirtualcam is not None and not self.config.dry_run:
            try:
                self._vcam = pyvirtualcam.Camera(
                    width=self.config.output_width,
                    height=self.config.output_height,
                    fps=self.config.fps,
                )
                self.virtual_cam_active = True
            except Exception:
                self._vcam = None
                self.virtual_cam_active = False

    def _loop(self) -> None:
        self._open_hardware()
        interval = 1.0 / max(1, self.config.fps)
        t0 = time.monotonic()

        while not self._stop_event.is_set():
            tick = time.monotonic()
            raw: Optional[np.ndarray] = None
            if self._cap is not None and self._cap.isOpened():
                ok, frame = self._cap.read()
                if ok:
                    raw = cv2.flip(frame, 1)
            if raw is None:
                raw = make_synthetic_frame(self.config.output_width, self.config.output_height, tick - t0)

            with self._lock:
                self._latest_raw = raw
                if self._recording_mouth:
                    self._mouth_buffer.push(raw, tick)
                patch = self._patch_queue.popleft() if self._patch_queue else None

            output = self.compose_output_frame(raw, interval=interval, patch=patch, record_plate=True)

            with self._lock:
                self._latest_output = output

            if self._vcam is not None:
                try:
                    self._vcam.send(cv2.cvtColor(output, cv2.COLOR_BGR2RGB))
                except Exception:
                    self.virtual_cam_active = False

            for cb in self._on_frame_callbacks:
                try:
                    cb(raw, tick)
                except Exception:
                    pass

            spent = time.monotonic() - tick
            if spent < interval:
                self._stop_event.wait(interval - spent)
