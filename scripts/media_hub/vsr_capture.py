"""Anchor-stabilized 96x96 grayscale mouth ROI cropper & RAM-only buffer matching USR 2.0 / Auto-AVSR."""
from __future__ import annotations

import tempfile
from collections import deque
from pathlib import Path
from typing import Optional

import cv2
import numpy as np


def crop_mouth_roi(
    frame_bgr: np.ndarray,
    mouth_center: Optional[tuple[float, float]] = None,
    mouth_width_px: Optional[float] = None,
    left_eye: Optional[tuple[float, float]] = None,
    right_eye: Optional[tuple[float, float]] = None,
    size: int = 96,
) -> np.ndarray:
    """Return a stabilized 96x96 grayscale crop centered on the lips (privacy-minimal VSR input).

    When left_eye and right_eye anchors are supplied, corrects in-plane head roll before cropping.
    """
    h, w = frame_bgr.shape[:2]
    gray = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2GRAY) if frame_bgr.ndim == 3 else frame_bgr

    if left_eye is not None and right_eye is not None:
        dx = float(right_eye[0]) - float(left_eye[0])
        dy = float(right_eye[1]) - float(left_eye[1])
        angle_deg = float(np.degrees(np.arctan2(dy, dx)))
        if abs(angle_deg) > 1.0:
            center = mouth_center if mouth_center is not None else (w * 0.5, h * 0.62)
            mat = cv2.getRotationMatrix2D((float(center[0]), float(center[1])), angle_deg, 1.0)
            gray = cv2.warpAffine(gray, mat, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)

    if mouth_center is not None and mouth_width_px is not None:
        cx, cy = mouth_center
        edge = max(48.0, float(mouth_width_px) * 1.9)
    else:
        cx, cy = w * 0.5, h * 0.62
        edge = min(w, h) * 0.34

    half = edge * 0.5
    x0 = int(max(0, min(w - 16, round(cx - half))))
    y0 = int(max(0, min(h - 16, round(cy - half))))
    x1 = int(min(w, max(x0 + 16, round(cx + half))))
    y1 = int(min(h, max(y0 + 16, round(cy + half))))
    crop = gray[y0:y1, x0:x1]
    return cv2.resize(crop, (size, size), interpolation=cv2.INTER_AREA)


class MouthRoiBuffer:
    """Bounded RAM-only buffer storing 96x96 grayscale mouth crops + monotonic timestamps."""

    def __init__(self, max_frames: int = 125, size: int = 96) -> None:
        self._samples: deque[tuple[float, np.ndarray]] = deque(maxlen=max_frames)
        self.size = size

    def clear(self) -> None:
        self._samples.clear()

    def push(
        self,
        frame_bgr: np.ndarray,
        timestamp_s: float,
        mouth_center: Optional[tuple[float, float]] = None,
        mouth_width_px: Optional[float] = None,
        left_eye: Optional[tuple[float, float]] = None,
        right_eye: Optional[tuple[float, float]] = None,
    ) -> np.ndarray:
        roi = crop_mouth_roi(frame_bgr, mouth_center, mouth_width_px, left_eye, right_eye, size=self.size)
        self._samples.append((float(timestamp_s), roi))
        return roi

    def resample(self, target_fps: int = 25) -> list[np.ndarray]:
        """Interpolate timestamped mouth ROIs onto a uniform target FPS grid."""
        if not self._samples:
            return []
        if len(self._samples) == 1:
            return [self._samples[0][1]]
        times = [t for t, _ in self._samples]
        rois = [r for _, r in self._samples]
        t0, t1 = times[0], times[-1]
        if t1 <= t0:
            return rois
        step = 1.0 / max(1, target_fps)
        out: list[np.ndarray] = []
        cursor = 0
        t = t0
        while t <= t1 + 1e-6:
            while cursor < len(times) - 2 and times[cursor + 1] < t:
                cursor += 1
            out.append(rois[cursor])
            t += step
        return out

    def __len__(self) -> int:
        return len(self._samples)


def encode_mouth_clip_mp4(frames: list[np.ndarray], fps: int = 25, size: int = 96) -> bytes:
    """Encode pre-cropped 96x96 grayscale ROIs (or BGR frames) into an MP4 byte payload."""
    if not frames:
        raise ValueError("No mouth frames captured")
    with tempfile.NamedTemporaryFile(suffix=".mp4", delete=False) as tmp:
        tmp_path = Path(tmp.name)
    try:
        fourcc = cv2.VideoWriter_fourcc(*"mp4v")
        writer = cv2.VideoWriter(str(tmp_path), fourcc, float(fps), (size, size), isColor=True)
        for frame in frames:
            if frame.ndim == 2:
                roi = cv2.resize(frame, (size, size), interpolation=cv2.INTER_AREA)
            else:
                roi = crop_mouth_roi(frame, size=size)
            writer.write(cv2.cvtColor(roi, cv2.COLOR_GRAY2BGR))
        writer.release()
        return tmp_path.read_bytes()
    finally:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
