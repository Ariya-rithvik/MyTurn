"""Strictly opt-in local dataset recorder for future per-user VSR LoRA fine-tuning."""
from __future__ import annotations

import json
import shutil
import threading
import time
import uuid
from pathlib import Path


class PersonalVsrDataset:
    """Off by default. Stores confirmed mouth MP4 + text pairs strictly on local disk when opted in."""

    def __init__(self, root: Path = Path("build/personal_vsr")) -> None:
        self._lock = threading.Lock()
        self.root = root
        self.enabled = False

    def _is_safe_wipe_target(self) -> bool:
        resolved = self.root.resolve()
        # Refuse filesystem roots, home directory, or shallow system paths.
        if len(resolved.parts) <= 2:
            return False
        if resolved == Path.home().resolve():
            return False
        if resolved == Path.cwd().resolve():
            return False
        return True

    def set_enabled(self, enabled: bool) -> None:
        with self._lock:
            self.enabled = bool(enabled)

    def count(self) -> int:
        with self._lock:
            manifest = self.root / "manifest.jsonl"
            if not manifest.is_file():
                return 0
            return sum(1 for line in manifest.read_text(encoding="utf-8").splitlines() if line.strip())

    def record_sample(self, mp4_bytes: bytes, confirmed_text: str, raw_vsr: str = "") -> bool:
        clean = confirmed_text.strip()
        if not clean or not mp4_bytes:
            return False
        with self._lock:
            if not self.enabled:
                return False
            clips_dir = self.root / "clips"
            clips_dir.mkdir(parents=True, exist_ok=True)
            sample_id = f"{int(time.time())}-{uuid.uuid4().hex[:8]}"
            clip_path = clips_dir / f"{sample_id}.mp4"
            clip_path.write_bytes(mp4_bytes)
            entry = {
                "id": sample_id,
                "clip": f"clips/{sample_id}.mp4",
                "text": clean,
                "rawVsr": raw_vsr.strip(),
                "ts": time.time(),
            }
            with (self.root / "manifest.jsonl").open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(entry) + "\n")
            return True

    def wipe_verified(self) -> tuple[int, list[str]]:
        """Delete local dataset and verify removal, returning (removed_clips, errors)."""
        errors: list[str] = []
        with self._lock:
            self.enabled = False
            removed = 0
            if not self.root.exists():
                return 0, []
            if not self._is_safe_wipe_target():
                return 0, [f"Refusing to wipe unsafe path: {self.root}"]
            clips = self.root / "clips"
            if clips.exists():
                removed = sum(1 for _ in clips.glob("*.mp4"))

            def _on_error(_func, path, exc_info):
                errors.append(f"{path}: {exc_info[1]}")

            try:
                shutil.rmtree(self.root, onerror=_on_error)
            except OSError as exc:
                errors.append(str(exc))
            if self.root.exists():
                errors.append(f"Directory still exists after wipe: {self.root}")
            return removed, errors

    def wipe(self) -> int:
        removed, errors = self.wipe_verified()
        if errors:
            raise RuntimeError("; ".join(errors))
        return removed
