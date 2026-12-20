"""Rolling client-side meeting transcript & glossary memory for grounding VSR and sign gloss repair."""
from __future__ import annotations

import threading
import time
from collections import deque
from dataclasses import dataclass


@dataclass
class TranscriptTurn:
    text: str
    speaker: str
    timestamp: float


class ContextMemory:
    """Thread-safe sliding 60-second / 5-turn conversation context + session glossary."""

    def __init__(self, max_turns: int = 5, window_seconds: float = 60.0) -> None:
        self._lock = threading.Lock()
        self._turns: deque[TranscriptTurn] = deque(maxlen=max_turns)
        self._window_seconds = window_seconds
        self._glossary_raw = ""
        self._glossary_terms: list[str] = []

    def set_glossary(self, raw: str) -> list[str]:
        clean = raw.strip()
        terms = [t.strip() for t in clean.replace("\n", ",").replace(";", ",").split(",") if t.strip()]
        with self._lock:
            self._glossary_raw = clean
            self._glossary_terms = terms[:60]
            return list(self._glossary_terms)

    def get_glossary(self) -> str:
        with self._lock:
            return self._glossary_raw

    def get_glossary_terms(self) -> list[str]:
        with self._lock:
            return list(self._glossary_terms)

    def add_turn(self, text: str, speaker: str = "client", now: float | None = None) -> None:
        clean = " ".join(text.split()).strip()
        if not clean:
            return
        ts = time.monotonic() if now is None else now
        with self._lock:
            self._turns.append(TranscriptTurn(text=clean[:400], speaker=speaker, timestamp=ts))
            self._prune_locked(ts)

    def _prune_locked(self, now: float) -> None:
        cutoff = now - self._window_seconds
        while self._turns and self._turns[0].timestamp < cutoff:
            self._turns.popleft()

    def recent_context(self, now: float | None = None) -> str:
        ts = time.monotonic() if now is None else now
        with self._lock:
            self._prune_locked(ts)
            return " | ".join(f"{t.speaker}: {t.text}" for t in self._turns)

    def last_client_question(self, now: float | None = None) -> str:
        ts = time.monotonic() if now is None else now
        with self._lock:
            self._prune_locked(ts)
            for turn in reversed(self._turns):
                if turn.speaker == "client":
                    return turn.text
            return ""

    def snapshot(self, now: float | None = None) -> dict:
        ts = time.monotonic() if now is None else now
        with self._lock:
            self._prune_locked(ts)
            return {
                "glossary": self._glossary_raw,
                "terms": list(self._glossary_terms),
                "turns": [
                    {"speaker": t.speaker, "text": t.text, "ageSec": round(max(0.0, ts - t.timestamp), 1)}
                    for t in self._turns
                ],
                "lastClientQuestion": next((t.text for t in reversed(self._turns) if t.speaker == "client"), ""),
            }

    def clear(self) -> None:
        with self._lock:
            self._turns.clear()
            self._glossary_raw = ""
            self._glossary_terms = []
