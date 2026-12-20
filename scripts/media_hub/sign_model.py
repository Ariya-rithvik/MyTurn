"""Normalized MediaPipe Hands sign/gesture classifier, ONNX runtime wrapper, and gloss debounce."""
from __future__ import annotations

import json
import time
from collections import deque
from pathlib import Path
from typing import Optional

import numpy as np

try:
    import onnxruntime as ort  # type: ignore
except ImportError:  # pragma: no cover - optional runtime
    ort = None

DEFAULT_SIGN_LABELS: list[str] = [
    "HELLO",
    "AGREE",
    "DISAGREE",
    "WAIT",
    "QUESTION",
    "BUDGET",
    "PRICE",
    "TIMELINE",
    "NEXT_WEEK",
    "FRIDAY",
    "CONFIRM",
    "DEMO",
    "SEND_EMAIL",
    "THANK_YOU",
    "YES",
    "NO",
    "REPEAT",
    "STOP",
]

SEQ_LEN = 30
FEATURE_DIM = 126  # 2 hands * 21 landmarks * 3 coords


def normalize_hand_landmarks(points: np.ndarray, mirror_x: bool = False) -> np.ndarray:
    """Translate relative to wrist (0) and scale by palm span (0 -> 9). Returns 63 float32 values."""
    arr = np.asarray(points, dtype=np.float32).reshape(21, 3)
    if mirror_x:
        arr = arr.copy()
        arr[:, 0] = -arr[:, 0]
    wrist = arr[0]
    rel = arr - wrist
    palm_len = float(np.linalg.norm(rel[9]))
    scale = max(1e-4, palm_len)
    return (rel / scale).reshape(63).astype(np.float32)


def pack_two_hands(
    left: Optional[np.ndarray],
    right: Optional[np.ndarray],
    mirror_x: bool = False,
) -> np.ndarray:
    """Pack left + right normalized landmarks into a fixed 126-float vector."""
    feat = np.zeros(FEATURE_DIM, dtype=np.float32)
    if left is not None:
        feat[:63] = normalize_hand_landmarks(left, mirror_x=mirror_x)
    if right is not None:
        feat[63:] = normalize_hand_landmarks(right, mirror_x=mirror_x)
    return feat


class GlossBuffer:
    """Debounces frame-level sign predictions into clean non-repeating meeting glosses."""

    def __init__(
        self,
        min_confidence: float = 0.72,
        min_consecutive: int = 4,
        cooldown_s: float = 1.2,
        max_glosses: int = 12,
    ) -> None:
        self.min_confidence = min_confidence
        self.min_consecutive = min_consecutive
        self.cooldown_s = cooldown_s
        self.max_glosses = max_glosses
        self._candidate: Optional[str] = None
        self._streak = 0
        self._last_emitted_label: Optional[str] = None
        self._last_emitted_at = -1e9
        self.glosses: list[str] = []

    def push(self, label: Optional[str], confidence: float, now: Optional[float] = None) -> Optional[str]:
        ts = time.monotonic() if now is None else now
        if not label or confidence < self.min_confidence:
            self._candidate = None
            self._streak = 0
            return None
        if label == self._candidate:
            self._streak += 1
        else:
            self._candidate = label
            self._streak = 1
        if self._streak < self.min_consecutive:
            return None
        if label == self._last_emitted_label and (ts - self._last_emitted_at) < self.cooldown_s:
            self._streak = 0
            return None
        self._last_emitted_label = label
        self._last_emitted_at = ts
        self._streak = 0
        self.glosses.append(label)
        if len(self.glosses) > self.max_glosses:
            self.glosses = self.glosses[-self.max_glosses :]
        return label

    def clear(self) -> None:
        self._candidate = None
        self._streak = 0
        self.glosses.clear()


class SignClassifier:
    """Lightweight CPU ONNX sequence classifier (<5 ms/frame, zero GPU VRAM)."""

    def __init__(self, model_path: str, labels_path: str, seq_len: int = SEQ_LEN) -> None:
        self.seq_len = seq_len
        self.window: deque[np.ndarray] = deque(maxlen=seq_len)
        self.buffer = GlossBuffer()
        self.session = None
        self.input_name = "input"
        self.labels: list[str] = list(DEFAULT_SIGN_LABELS)
        self.loaded = False
        self._try_load(model_path, labels_path)

    def _try_load(self, model_path: str, labels_path: str) -> None:
        mp = Path(model_path)
        lp = Path(labels_path)
        if lp.is_file():
            try:
                loaded_labels = json.loads(lp.read_text(encoding="utf-8"))
                if isinstance(loaded_labels, list) and loaded_labels:
                    self.labels = [str(x) for x in loaded_labels]
            except Exception:
                pass
        if ort is None or not mp.is_file():
            return
        try:
            sess = ort.InferenceSession(str(mp), providers=["CPUExecutionProvider"])
            self.input_name = sess.get_inputs()[0].name
            self.session = sess
            self.loaded = True
        except Exception:
            self.session = None
            self.loaded = False

    def push_features(self, features: np.ndarray, now: Optional[float] = None) -> tuple[Optional[str], float]:
        self.window.append(features.astype(np.float32))
        if not self.loaded or self.session is None or len(self.window) < self.seq_len:
            return None, 0.0
        seq = np.stack(list(self.window), axis=0)[None, :, :]  # [1, T, 126]
        logits = self.session.run(None, {self.input_name: seq})[0][0]
        logits = logits - np.max(logits)
        probs = np.exp(logits) / np.sum(np.exp(logits))
        idx = int(np.argmax(probs))
        conf = float(probs[idx])
        label = self.labels[idx] if idx < len(self.labels) else None
        emitted = self.buffer.push(label, conf, now=now)
        return emitted, conf
