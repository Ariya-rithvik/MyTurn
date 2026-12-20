"""Deployable Cloud GPU worker for USR 2.0 (MIT VSR/AVSR) and MuseTalk 1.5 (MIT lower-face lip-sync).

Designed for 1x L4 or A10G GPU (not T4). Supports MYTURN_CLOUD_MOCK=1 for local contract testing.
"""
from __future__ import annotations

import base64
from contextlib import asynccontextmanager
import hmac
import os
import tempfile
import time
from pathlib import Path
from typing import Optional

import cv2
import numpy as np
from fastapi import FastAPI, HTTPException, Request

MOCK_MODE = os.environ.get("MYTURN_CLOUD_MOCK", "0") == "1"
AUTH_TOKEN = os.environ.get("MYTURN_CLOUD_TOKEN", "")
USR2_BEAM_SIZE = int(os.environ.get("USR2_BEAM_SIZE", "10"))
USR2_CHECKPOINT = os.environ.get("USR2_CHECKPOINT", "")
MUSETALK_DIR = os.environ.get("MUSETALK_DIR", "/opt/MuseTalk")
PLATE_TTL_S = float(os.environ.get("MYTURN_PLATE_TTL_S", "1800"))

_usr2_model = None
_musetalk_installed = False
_musetalk_runner_wired = False
_prepared_plates: dict[str, dict] = {}


def _unlink_plate_entry(entry: Optional[dict]) -> None:
    if not entry:
        return
    p = entry.get("path")
    if isinstance(p, str) and p:
        try:
            Path(p).unlink(missing_ok=True)
        except OSError:
            pass


def _expire_plates() -> None:
    now = time.time()
    for pid in list(_prepared_plates):
        entry = _prepared_plates[pid]
        if now - float(entry.get("createdAt", now)) > PLATE_TTL_S:
            _unlink_plate_entry(_prepared_plates.pop(pid, None))


def _clear_all_plates() -> int:
    count = len(_prepared_plates)
    for pid in list(_prepared_plates):
        _unlink_plate_entry(_prepared_plates.pop(pid, None))
    return count


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    try:
        yield
    finally:
        _clear_all_plates()


app = FastAPI(title="MyTurn Cloud GPU Worker", lifespan=_lifespan)


def _require_auth(request: Request) -> None:
    if not AUTH_TOKEN:
        return
    header = request.headers.get("authorization", "")
    expected = f"Bearer {AUTH_TOKEN}"
    if not hmac.compare_digest(header, expected):
        raise HTTPException(status_code=401, detail="Unauthorized")


def _try_load_usr2():
    global _usr2_model
    if _usr2_model is not None or MOCK_MODE:
        return _usr2_model
    if not USR2_CHECKPOINT or not Path(USR2_CHECKPOINT).exists():
        return None
    # Upstream repo: https://github.com/ahaliassos/usr2 (MIT License)
    from usr2.inference import load_vsr_pipeline  # type: ignore

    _usr2_model = load_vsr_pipeline(USR2_CHECKPOINT, beam_size=USR2_BEAM_SIZE)
    return _usr2_model


def _try_load_musetalk() -> bool:
    global _musetalk_installed
    if _musetalk_installed or MOCK_MODE:
        return _musetalk_installed
    if not Path(MUSETALK_DIR).exists():
        return False
    # Directory exists, though realtime runner wiring is reported separately via musetalkReady.
    _musetalk_installed = True
    return True


@app.get("/health")
def health(request: Request) -> dict:
    _require_auth(request)
    _expire_plates()
    return {
        "ok": True,
        "mock": MOCK_MODE,
        "usr2Loaded": _usr2_model is not None,
        "musetalkInstalled": _musetalk_installed,
        "musetalkReady": _musetalk_runner_wired,
        "beamSize": USR2_BEAM_SIZE,
    }


@app.post("/wipe_plates")
def wipe_plates(request: Request) -> dict:
    _require_auth(request)
    return {"removed": _clear_all_plates()}


@app.post("/vsr")
async def vsr_decode(request: Request) -> dict:
    """Decode a 96x96 grayscale MP4 mouth ROI clip (and optional AVSR audio) via USR 2.0."""
    _require_auth(request)
    started = time.monotonic()
    body = await request.body()
    if not body or len(body) > 8_000_000:
        raise HTTPException(status_code=400, detail="Expected MP4 clip under 8 MB")

    if MOCK_MODE:
        return {
            "text": "we can ship the mat friday",
            "hypotheses": [
                "we can ship the mat friday",
                "we can ship the app friday",
                "we can sit at that friday",
            ],
            "provider": "usr2-mock",
            "latencyMs": round((time.monotonic() - started) * 1000, 1),
        }

    model = _try_load_usr2()
    if model is None:
        raise HTTPException(
            status_code=503,
            detail="USR 2.0 checkpoint not loaded. Set USR2_CHECKPOINT or deploy with the GPU Dockerfile.",
        )

    with tempfile.NamedTemporaryFile(suffix=".mp4", delete=False) as tmp:
        tmp.write(body)
        tmp_path = Path(tmp.name)
    try:
        result = model.transcribe(str(tmp_path), beam_size=USR2_BEAM_SIZE)
        if isinstance(result, dict):
            text = str(result.get("text", "")).strip()
            hyps = [str(h) for h in result.get("hypotheses", [text]) if h]
        else:
            text = str(result).strip()
            hyps = [text] if text else []
        return {
            "text": text,
            "hypotheses": hyps[:3],
            "provider": "usr2",
            "latencyMs": round((time.monotonic() - started) * 1000, 1),
        }
    finally:
        tmp_path.unlink(missing_ok=True)


@app.post("/prepare_plate")
async def prepare_plate(request: Request) -> dict:
    """Pre-encode a 5-second seated reference loop once per call for fast MuseTalk 1.5 inference."""
    _require_auth(request)
    body = await request.body()
    if not body or len(body) > 25_000_000:
        raise HTTPException(status_code=400, detail="Expected seated plate MP4 under 25 MB")

    _expire_plates()
    plate_id = request.headers.get("x-plate-id", "default")[:64]
    if MOCK_MODE:
        _unlink_plate_entry(_prepared_plates.get(plate_id))
        _prepared_plates[plate_id] = {"frames": 1, "mock": True, "createdAt": time.time()}
        return {"plateId": plate_id, "prepared": True, "mock": True}

    if not _try_load_musetalk():
        raise HTTPException(
            status_code=503,
            detail="MuseTalk 1.5 is not installed in this image. Deploy with services/cloud_gpu/Dockerfile.",
        )
    if not _musetalk_runner_wired:
        raise HTTPException(
            status_code=501,
            detail="MuseTalk 1.5 realtime inference runner is not wired in this build.",
        )
    # Persist plate temporarily in RAM-backed /tmp for session-only MuseTalk preparation.
    plate_path: Optional[Path] = None
    try:
        with tempfile.NamedTemporaryFile(suffix=".mp4", delete=False) as tmp:
            tmp.write(body)
            plate_path = Path(tmp.name)
        _unlink_plate_entry(_prepared_plates.get(plate_id))
        _prepared_plates[plate_id] = {"path": str(plate_path), "createdAt": time.time()}
        return {"plateId": plate_id, "prepared": True, "mock": False}
    except Exception:
        if plate_path is not None:
            plate_path.unlink(missing_ok=True)
        raise


@app.post("/lipsync")
async def lipsync_patch(request: Request) -> dict:
    """Return compressed 256x256 lower-face JPEG patches (never raw full-frame JPEGs) synced to WAV."""
    _require_auth(request)
    _expire_plates()
    wav_bytes = await request.body()
    if not wav_bytes or len(wav_bytes) > 12_000_000:
        raise HTTPException(status_code=400, detail="Expected WAV clip under 12 MB")
    plate_id = request.headers.get("x-plate-id", "default")[:64]
    if plate_id not in _prepared_plates:
        raise HTTPException(status_code=404, detail="Call /prepare_plate first")

    if MOCK_MODE:
        patch = np.full((256, 256, 3), (120, 150, 180), dtype=np.uint8)
        cv2.ellipse(patch, (128, 150), (46, 22), 0, 0, 360, (60, 50, 90), -1)
        ok, jpg = cv2.imencode(".jpg", patch, [cv2.IMWRITE_JPEG_QUALITY, 82])
        if not ok:
            raise HTTPException(status_code=500, detail="Patch encode failed")
        return {
            "fps": 25,
            "patchSize": 256,
            "patchesBase64": [base64.b64encode(jpg.tobytes()).decode("ascii")],
            "mock": True,
        }

    raise HTTPException(
        status_code=501,
        detail="Wire your MuseTalk 1.5 realtime inference runner inside services/cloud_gpu/app.py for live GPU weights.",
    )
