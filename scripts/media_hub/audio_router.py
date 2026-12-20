"""Dual-output audio router with strict private/public sink isolation.

In dry-run mode, never enumerates or opens real sound devices.
In real mode, never simulates success when a requested sink is missing or collides.
"""
from __future__ import annotations

import io
import threading
import wave
from typing import Callable, Optional

import numpy as np

try:
    import sounddevice as sd  # type: ignore
except ImportError:  # pragma: no cover - optional hardware bridge
    sd = None


def decode_wav_bytes(wav_bytes: bytes) -> tuple[np.ndarray, int]:
    """Decode mono/stereo 16-bit PCM WAV bytes into float32 mono samples + sample rate."""
    with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
        channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        rate = wf.getframerate()
        frames = wf.readframes(wf.getnframes())
    if sampwidth != 2:
        raise ValueError("Only 16-bit PCM WAV is supported")
    data = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0
    if channels > 1:
        data = data.reshape(-1, channels).mean(axis=1)
    return data, rate


class AudioSinkError(RuntimeError):
    """Raised when a requested audio sink is unavailable or violates private/public isolation."""


class AudioRouter:
    """Routes finalized speech to VB-Cable Input and keeps previews isolated on headphones."""

    def __init__(
        self,
        virtual_mic_hint: str = "CABLE Input",
        monitor_hint: str = "",
        dry_run: bool = True,
        fake_sink: Optional[Callable[[str, np.ndarray, int], None]] = None,
    ) -> None:
        self._lock = threading.Lock()
        self._stop_flag = threading.Event()
        self.dry_run = dry_run
        self.fake_sink = fake_sink
        self.virtual_mic_hint = virtual_mic_hint
        self.monitor_hint = monitor_hint
        self.virtual_mic_device: Optional[str] = None
        self.monitor_device: Optional[str] = None
        self.sink_conflict = False
        self._virtual_mic_index: Optional[int] = None
        self._monitor_index: Optional[int] = None
        self._active_turn_id: Optional[str] = None
        self.speaking = False
        if not dry_run:
            self.refresh_devices()

    def refresh_devices(self) -> list[dict]:
        devices_out: list[dict] = []
        self.virtual_mic_device = None
        self.monitor_device = None
        self._virtual_mic_index = None
        self._monitor_index = None
        self.sink_conflict = False
        if self.dry_run or sd is None:
            return devices_out
        try:
            default_out = sd.default.device[1]
            default_name = None
            for idx, dev in enumerate(sd.query_devices()):
                if dev.get("max_output_channels", 0) <= 0:
                    continue
                name = str(dev.get("name", ""))
                devices_out.append({"index": idx, "name": name})
                if idx == default_out:
                    default_name = name
                if self._virtual_mic_index is None and self.virtual_mic_hint.lower() in name.lower():
                    self._virtual_mic_index = idx
                    self.virtual_mic_device = name
                if self.monitor_hint and self._monitor_index is None and self.monitor_hint.lower() in name.lower():
                    self._monitor_index = idx
                    self.monitor_device = name
            if self._monitor_index is None and isinstance(default_out, int) and default_out >= 0 and default_name:
                self._monitor_index = default_out
                self.monitor_device = default_name
            # Detect private/public collision (including OS default pointing at VB-Cable).
            if (
                self._virtual_mic_index is not None
                and self._monitor_index is not None
                and (
                    self._virtual_mic_index == self._monitor_index
                    or (self.monitor_device and self.virtual_mic_hint.lower() in self.monitor_device.lower())
                )
            ):
                self.sink_conflict = True
        except Exception:
            pass
        return devices_out

    def play_wav(
        self,
        wav_bytes: bytes,
        destination: str,
        turn_id: Optional[str] = None,
        on_done=None,
    ) -> float:
        if destination not in ("private", "virtualMic"):
            raise ValueError("Explicit destination 'private' or 'virtualMic' is required")
        if destination == "private" and self.sink_conflict:
            raise AudioSinkError("Private monitor matches virtual cable; private audio preview is blocked.")

        samples, sample_rate = decode_wav_bytes(wav_bytes)
        duration = len(samples) / max(1, sample_rate)

        if self.dry_run:
            # Explicit simulated mode — never opens physical sound devices.
            self.stop()
            self._stop_flag.clear()
            self._active_turn_id = turn_id if destination == "virtualMic" else None
            if self.fake_sink is not None:
                self.fake_sink(destination, samples, sample_rate)

            def _sim():
                self.speaking = destination == "virtualMic"
                self._stop_flag.wait(min(duration, 10.0))
                if self._active_turn_id == turn_id:
                    self._active_turn_id = None
                self.speaking = False
                if on_done:
                    on_done()

            threading.Thread(target=_sim, daemon=True).start()
            return duration

        target_index = self._monitor_index if destination == "private" else self._virtual_mic_index
        if sd is None or target_index is None:
            raise AudioSinkError(
                f"Requested audio destination '{destination}' is unavailable. Install VB-Cable / select a device."
            )

        self.stop()
        self._stop_flag.clear()
        self._active_turn_id = turn_id if destination == "virtualMic" else None

        def _play():
            try:
                self.speaking = destination == "virtualMic"
                sd.play(samples, samplerate=sample_rate, device=target_index, blocking=False)
                elapsed = 0.0
                while elapsed < duration and not self._stop_flag.is_set():
                    self._stop_flag.wait(0.03)
                    elapsed += 0.03
                if self._stop_flag.is_set():
                    sd.stop()
            finally:
                if self._active_turn_id == turn_id:
                    self._active_turn_id = None
                self.speaking = False
                if on_done:
                    on_done()

        threading.Thread(target=_play, daemon=True).start()
        return duration

    def stop(self, turn_id: Optional[str] = None) -> bool:
        # Ignore stale turn cancellation so an old turn cannot cut off a newer turn.
        if turn_id is not None and self._active_turn_id is not None and turn_id != self._active_turn_id:
            return False
        self._stop_flag.set()
        self._active_turn_id = None
        self.speaking = False
        if not self.dry_run and sd is not None:
            try:
                sd.stop()
            except Exception:
                pass
        return True
