"""Local FastAPI + WebSocket control server for the MyTurn Real-You Media Hub."""
from __future__ import annotations

import argparse
import asyncio
from contextlib import asynccontextmanager
import io
import json
import math
from pathlib import Path
import secrets
import struct
import threading
import time
import urllib.request
import wave
from typing import Optional

from fastapi import FastAPI, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from .audio_router import AudioRouter, AudioSinkError
from .camera_hub import CameraHub
from .config import HubConfig
from .context_memory import ContextMemory
from .disfluency import clean_disfluencies
from .llm_bridge import LlmBridge, changed_numbers
from .personal_data import PersonalVsrDataset
from .sign_model import SignClassifier, pack_two_hands
from .vsr_capture import encode_mouth_clip_mp4

try:
    import mediapipe as mp  # type: ignore
except ImportError:  # pragma: no cover - optional runtime
    mp = None


class StatePatch(BaseModel):
    mode: Optional[str] = None
    plateMode: Optional[str] = None
    assistiveBadge: Optional[bool] = None
    transparentSigning: Optional[bool] = None
    handNearFace: Optional[bool] = None
    landmarksOk: Optional[bool] = None
    headYawDeg: Optional[float] = None
    personalVsrEnabled: Optional[bool] = None


class ChimeReq(BaseModel):
    destination: Optional[str] = None
    confirmed: bool = False


class StopReq(BaseModel):
    turnId: Optional[str] = None


class TranscriptReq(BaseModel):
    text: str
    speaker: str = "client"


class GlossaryReq(BaseModel):
    glossary: str


class DisfluencyReq(BaseModel):
    text: str
    removeFillers: bool = True


class PersonalConfirmReq(BaseModel):
    text: str
    rawVsr: str = ""


def _build_test_chime_wav(rate: int = 22050) -> bytes:
    buf = io.BytesIO()
    n = int(rate * 0.35)
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        frames = []
        for i in range(n):
            t = i / rate
            freq = 523.25 if t < 0.16 else 659.25
            env = math.sin(math.pi * min(1.0, (i % int(rate * 0.16 + 1)) / (rate * 0.16 + 1)))
            frames.append(int(9000 * env * math.sin(2 * math.pi * freq * t)))
        wf.writeframes(struct.pack("<" + "h" * n, *frames))
    return buf.getvalue()


class FloorHoldReq(BaseModel):
    active: bool
    phrase: str = ""


class ShorthandReq(BaseModel):
    text: str
    glossary: str = ""


class GlossReq(BaseModel):
    glosses: list[str] = []
    glossary: str = ""


class VsrStopReq(BaseModel):
    lastQuestion: str = ""
    glossary: str = ""


class PlateRecordReq(BaseModel):
    seconds: float = 5.0


class HubRuntime:
    def __init__(self, config: HubConfig, fake_sink=None) -> None:
        self.config = config
        self.camera = CameraHub(config)
        self.audio = AudioRouter(
            config.virtual_mic_hint,
            config.monitor_device_hint,
            dry_run=config.dry_run,
            fake_sink=fake_sink,
        )
        self.llm = LlmBridge(config)
        self.sign = SignClassifier(config.sign_model_path, config.sign_labels_path)
        self.context = ContextMemory()
        vsr_root = Path(config.personal_vsr_root) if config.personal_vsr_root else Path("build/personal_vsr")
        self.personal_vsr = PersonalVsrDataset(root=vsr_root)
        self.mode = "live"
        self.cloud_healthy = False
        self.cloud_rtt_ms: Optional[float] = None
        self.session_id: Optional[str] = None
        self.session_token: Optional[str] = None
        self.session_armed: bool = False
        self.session_expires_at: float = 0.0
        self._seen_clauses: set[tuple[str, str, int]] = set()
        self._stop_watch = threading.Event()
        self._watch_thread: Optional[threading.Thread] = None
        self._ws_clients: set[WebSocket] = set()
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._hands = None
        if mp is not None and not config.dry_run:
            try:
                self._hands = mp.solutions.hands.Hands(
                    max_num_hands=2,
                    min_detection_confidence=0.6,
                    min_tracking_confidence=0.5,
                )
                self.camera.add_frame_callback(self._on_video_frame)
            except Exception:
                self._hands = None

    def start_session(self, ttl_s: float = 14400.0) -> dict:
        self.audio.stop()
        self.camera.speaking = False
        self.camera.floor_hold_text = ""
        self.session_id = f"sess-{secrets.token_hex(6)}"
        self.session_token = secrets.token_urlsafe(24)
        self.session_armed = False
        self.session_expires_at = time.time() + ttl_s
        self._seen_clauses.clear()
        return {
            "sessionId": self.session_id,
            "token": self.session_token,
            "armed": self.session_armed,
            "expiresAt": self.session_expires_at,
        }

    def end_session(self) -> None:
        self.audio.stop()
        self.camera.speaking = False
        self.camera.floor_hold_text = ""
        self.session_id = None
        self.session_token = None
        self.session_armed = False
        self.session_expires_at = 0.0
        self._seen_clauses.clear()

    def session_valid(self, token: Optional[str]) -> bool:
        if not self.session_token or time.time() > self.session_expires_at:
            return False
        if not token:
            return False
        return secrets.compare_digest(token, self.session_token)

    def _on_video_frame(self, frame_bgr, ts: float) -> None:
        if self._hands is None or not self.sign.loaded:
            return
        import cv2
        import numpy as np

        res = self._hands.process(cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB))
        left = right = None
        if res.multi_hand_landmarks and res.multi_handedness:
            for lms, info in zip(res.multi_hand_landmarks, res.multi_handedness):
                pts = np.array([[p.x, p.y, p.z] for p in lms.landmark], dtype=np.float32)
                if info.classification[0].label == "Left":
                    left = pts
                else:
                    right = pts
        emitted, conf = self.sign.push_features(pack_two_hands(left, right), now=ts)
        if emitted:
            self._broadcast(
                {
                    "type": "sign_gloss",
                    "gloss": emitted,
                    "glosses": list(self.sign.buffer.glosses),
                    "confidence": round(conf, 3),
                }
            )

    def _broadcast(self, payload: dict) -> None:
        if not self._loop or not self._ws_clients:
            return
        message = json.dumps(payload)

        async def _send():
            stale = []
            for ws in list(self._ws_clients):
                try:
                    await ws.send_text(message)
                except Exception:
                    stale.append(ws)
            for ws in stale:
                self._ws_clients.discard(ws)

        asyncio.run_coroutine_threadsafe(_send(), self._loop)

    def _probe_cloud(self) -> None:
        if not self.config.cloud_url:
            self.cloud_healthy = False
            self.cloud_rtt_ms = None
            return
        t0 = time.monotonic()
        try:
            headers = {}
            if self.config.cloud_token:
                headers["Authorization"] = f"Bearer {self.config.cloud_token}"
            req = urllib.request.Request(f"{self.config.cloud_url}/health", headers=headers)
            with urllib.request.urlopen(req, timeout=self.config.cloud_timeout_s) as resp:
                ok = resp.status == 200
            rtt = (time.monotonic() - t0) * 1000.0
            self.cloud_healthy = ok and rtt <= self.config.cloud_timeout_s * 1000.0
            self.cloud_rtt_ms = round(rtt, 1)
            if not self.cloud_healthy and self.mode == "cloud-musetalk":
                self.mode = "lite"
        except Exception:
            self.cloud_healthy = False
            self.cloud_rtt_ms = None
            if self.mode == "cloud-musetalk":
                self.mode = "lite"

    def _watcher(self) -> None:
        while not self._stop_watch.is_set():
            self._probe_cloud()
            self._stop_watch.wait(5.0)

    def start(self, loop: Optional[asyncio.AbstractEventLoop] = None) -> None:
        self._loop = loop
        self.camera.start()
        if self.config.cloud_url:
            self._stop_watch.clear()
            self._watch_thread = threading.Thread(target=self._watcher, daemon=True)
            self._watch_thread.start()

    def stop(self) -> None:
        self._stop_watch.set()
        self.audio.stop()
        self.camera.stop()
        if self._hands is not None:
            try:
                self._hands.close()
            except Exception:
                pass
            self._hands = None

    def status_dict(self) -> dict:
        self.camera.speaking = self.audio.speaking
        return {
            "ok": True,
            "dryRun": self.config.dry_run or not self.camera.camera_open,
            "dormant": not self.camera.camera_open and not self.camera.virtual_cam_active,
            "cameraOpen": self.camera.camera_open,
            "virtualCamActive": self.camera.virtual_cam_active,
            "virtualMicDevice": self.audio.virtual_mic_device,
            "monitorDevice": self.audio.monitor_device,
            "sinkConflict": self.audio.sink_conflict,
            "mode": self.mode,
            "plateMode": self.camera.plate_mode,
            "plateReady": self.camera.plate.ready(),
            "transparentSigning": self.camera.transparent_signing,
            "handNearFace": self.camera.hand_near_face,
            "landmarksOk": self.camera.landmarks_ok,
            "unapprovedFrames": self.camera.unapproved_frames,
            "yawPaused": self.camera._yaw_paused,
            "lighting": self.camera.lighting,
            "assistiveBadge": self.camera.assistive_badge,
            "signModelLoaded": self.sign.loaded,
            "signLabels": self.sign.labels,
            "cloudConfigured": bool(self.config.cloud_url),
            "cloudHealthy": self.cloud_healthy,
            "cloudRttMs": self.cloud_rtt_ms,
            "llmProvider": self.llm.provider_name,
            "externalLlmEnabled": self.config.allow_external_llm,
            "floorHoldActive": bool(self.camera.floor_hold_text),
            "sessionArmed": self.session_armed,
            "lastClientQuestion": self.context.last_client_question(),
            "personalVsrEnabled": self.personal_vsr.enabled,
            "personalVsrCount": self.personal_vsr.count(),
        }

    def call_cloud_vsr(self, mp4_bytes: bytes) -> dict:
        if not self.config.cloud_url:
            raise RuntimeError("No cloud GPU URL configured")
        headers = {"Content-Type": "video/mp4"}
        if self.config.cloud_token:
            headers["Authorization"] = f"Bearer {self.config.cloud_token}"
        req = urllib.request.Request(f"{self.config.cloud_url}/vsr", data=mp4_bytes, headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=18.0) as resp:
            return json.loads(resp.read().decode("utf-8"))


def create_app(config: Optional[HubConfig] = None, auto_start: bool = True, fake_sink=None) -> FastAPI:
    cfg = config or HubConfig.from_env()
    runtime = HubRuntime(cfg, fake_sink=fake_sink)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        if auto_start:
            runtime.start(asyncio.get_running_loop())
        try:
            yield
        finally:
            runtime.stop()

    app = FastAPI(title="MyTurn Media Hub", lifespan=lifespan)
    app.state.runtime = runtime

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.allowed_origins,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type", "X-MyTurn", "X-MyTurn-Session", "Authorization"],
    )

    def _is_loopback(host: Optional[str]) -> bool:
        return host in (None, "127.0.0.1", "::1", "localhost", "testclient")

    def check_header(request: Request) -> None:
        if request.client and not _is_loopback(request.client.host):
            raise HTTPException(status_code=403, detail="Loopback access only")
        origin = request.headers.get("origin")
        if origin and origin not in cfg.allowed_origins:
            raise HTTPException(status_code=403, detail="Origin not allowed")
        if request.headers.get("x-myturn") != "1":
            raise HTTPException(status_code=403, detail="Missing X-MyTurn header")

    def require_session_token(request: Request) -> None:
        if not runtime.session_valid(request.headers.get("x-myturn-session")):
            raise HTTPException(status_code=403, detail="Valid active session token required")

    def require_public_authorization(request: Request, confirmed: bool) -> None:
        require_session_token(request)
        if not runtime.session_armed:
            raise HTTPException(status_code=403, detail="Call output is disarmed")
        if not confirmed:
            raise HTTPException(status_code=403, detail="Explicit confirmation required for virtualMic output")

    @app.get("/health")
    def health() -> dict:
        return {"ok": True}

    @app.post("/session/start")
    def session_start(request: Request) -> dict:
        check_header(request)
        return runtime.start_session()

    @app.post("/session/arm")
    def session_arm(request: Request) -> dict:
        check_header(request)
        require_session_token(request)
        if runtime.audio.sink_conflict:
            raise HTTPException(status_code=409, detail="Private monitor conflicts with virtual cable; cannot arm call output.")
        runtime.session_armed = True
        return {"armed": True, "sessionId": runtime.session_id}

    @app.post("/session/disarm")
    def session_disarm(request: Request) -> dict:
        check_header(request)
        if runtime.session_token:
            require_session_token(request)
        runtime.session_armed = False
        runtime.audio.stop()
        runtime.camera.speaking = False
        runtime.camera.floor_hold_text = ""
        return {"armed": False}

    @app.post("/session/end")
    def session_end(request: Request) -> dict:
        check_header(request)
        if runtime.session_token:
            require_session_token(request)
        runtime.end_session()
        return {"ended": True, "armed": False}

    @app.get("/status")
    def status(request: Request) -> dict:
        check_header(request)
        return runtime.status_dict()

    @app.get("/devices")
    def devices(request: Request) -> dict:
        check_header(request)
        return {"outputs": runtime.audio.refresh_devices()}

    @app.get("/frame.jpg")
    def preview_frame(request: Request) -> Response:
        check_header(request)
        if runtime.session_token:
            require_session_token(request)
        data = runtime.camera.get_latest_jpeg(quality=78)
        if not data:
            raise HTTPException(status_code=503, detail="Frame unavailable")
        return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "no-store"})

    @app.post("/state")
    def update_state(patch: StatePatch, request: Request) -> dict:
        check_header(request)
        if patch.mode in ("live", "cloud-musetalk", "lite"):
            runtime.mode = patch.mode if (patch.mode != "cloud-musetalk" or runtime.cloud_healthy) else "lite"
        if patch.plateMode in ("tier-a", "tier-b"):
            runtime.camera.plate_mode = patch.plateMode
        if patch.assistiveBadge is not None:
            runtime.camera.assistive_badge = patch.assistiveBadge
        if patch.transparentSigning is not None:
            runtime.camera.transparent_signing = patch.transparentSigning
        if patch.handNearFace is not None:
            runtime.camera.hand_near_face = patch.handNearFace
        if patch.landmarksOk is not None:
            runtime.camera.landmarks_ok = patch.landmarksOk
        if patch.headYawDeg is not None:
            runtime.camera.head_yaw_deg = float(patch.headYawDeg)
        if patch.personalVsrEnabled is not None:
            runtime.personal_vsr.set_enabled(patch.personalVsrEnabled)
        return runtime.status_dict()

    @app.get("/context/state")
    def context_state(request: Request) -> dict:
        check_header(request)
        return runtime.context.snapshot()

    @app.post("/context/transcript")
    def context_transcript(req: TranscriptReq, request: Request) -> dict:
        check_header(request)
        runtime.context.add_turn(req.text, speaker=req.speaker)
        return runtime.context.snapshot()

    @app.post("/context/glossary")
    def context_glossary(req: GlossaryReq, request: Request) -> dict:
        check_header(request)
        terms = runtime.context.set_glossary(req.glossary)
        return {"terms": terms, "glossary": runtime.context.get_glossary()}

    @app.post("/disfluency/clean")
    def disfluency_clean(req: DisfluencyReq, request: Request) -> dict:
        check_header(request)
        res = clean_disfluencies(req.text, remove_fillers=req.removeFillers)
        return {
            "original": res.original,
            "cleaned": res.cleaned,
            "changes": res.changes,
            "removedCount": res.removed_count,
            "changedNumbers": changed_numbers(res.original, res.cleaned),
        }

    @app.post("/audio/chime")
    async def audio_chime(
        request: Request,
        destination: Optional[str] = None,
        preview: Optional[int] = None,
    ) -> dict:
        check_header(request)
        if preview is not None:
            raise HTTPException(status_code=400, detail="Legacy 'preview' parameter is not accepted; pass explicit destination=private|virtualMic.")
        body_dest: Optional[str] = None
        body_confirmed = False
        raw_body = await request.body()
        if raw_body:
            try:
                parsed = json.loads(raw_body.decode("utf-8"))
                body_dest = parsed.get("destination")
                body_confirmed = bool(parsed.get("confirmed", False))
            except Exception as exc:
                raise HTTPException(status_code=400, detail="Invalid JSON body") from exc
        if destination and body_dest and destination != body_dest:
            raise HTTPException(status_code=400, detail="Contradictory destination parameters")
        resolved = destination or body_dest
        if resolved not in ("private", "virtualMic"):
            raise HTTPException(status_code=400, detail="Explicit destination 'private' or 'virtualMic' is required")
        if resolved == "virtualMic":
            require_public_authorization(request, body_confirmed)
        wav = _build_test_chime_wav()
        try:
            duration = runtime.audio.play_wav(wav, destination=resolved)
        except AudioSinkError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return {
            "played": True,
            "destination": resolved,
            "targetDevice": runtime.audio.monitor_device if resolved == "private" else runtime.audio.virtual_mic_device,
            "durationSec": round(duration, 2),
        }

    @app.post("/personal-vsr/confirm")
    def personal_vsr_confirm(req: PersonalConfirmReq, request: Request) -> dict:
        check_header(request)
        mp4 = runtime.camera.consume_last_mouth_mp4()
        saved = runtime.personal_vsr.record_sample(mp4, req.text, req.rawVsr)
        return {"saved": saved, "count": runtime.personal_vsr.count()}

    @app.post("/wipe")
    def wipe_all(request: Request) -> Response:
        check_header(request)
        runtime.end_session()
        runtime.camera.wipe_biometrics()
        runtime.sign.buffer.clear()
        runtime.context.clear()
        removed_clips, errors = runtime.personal_vsr.wipe_verified()
        payload = {"wiped": len(errors) == 0, "removedVsrClips": removed_clips, "errors": errors}
        return JSONResponse(status_code=500 if errors else 200, content=payload)

    @app.post("/floor-hold")
    def floor_hold(req: FloorHoldReq, request: Request) -> dict:
        check_header(request)
        if req.active:
            require_public_authorization(request, confirmed=True)
        runtime.camera.floor_hold_text = req.phrase[:64] if req.active else ""
        runtime._broadcast({"type": "floor_hold", "active": req.active, "phrase": runtime.camera.floor_hold_text})
        return runtime.status_dict()

    @app.post("/plate/record")
    def record_plate(req: PlateRecordReq, request: Request) -> dict:
        check_header(request)
        seconds = max(1.0, min(10.0, req.seconds))
        runtime.camera.plate.start_recording(seconds)
        return {"recording": True, "seconds": seconds}

    @app.post("/audio/play")
    async def play_audio(
        request: Request,
        destination: Optional[str] = None,
        preview: Optional[int] = None,
        confirmed: str = "0",
        turnId: str = "",
        clauseIndex: int = 0,
    ) -> dict:
        check_header(request)
        if preview is not None:
            raise HTTPException(status_code=400, detail="Legacy 'preview' parameter is not accepted; pass explicit destination=private|virtualMic.")
        if destination not in ("private", "virtualMic"):
            raise HTTPException(status_code=400, detail="Explicit destination 'private' or 'virtualMic' is required")
        if destination == "virtualMic":
            require_public_authorization(request, confirmed == "1")
            if not turnId.strip():
                raise HTTPException(status_code=400, detail="Non-empty turnId is required for virtualMic playback")
            dedup_key = (runtime.session_id or "", turnId.strip(), int(clauseIndex))
            if dedup_key in runtime._seen_clauses:
                return {"playing": False, "duplicate": True, "destination": destination, "turnId": turnId.strip()}
        wav_bytes = await request.body()
        if not wav_bytes or len(wav_bytes) > 12_000_000:
            raise HTTPException(status_code=400, detail="Invalid WAV size")
        try:
            is_public = destination == "virtualMic"
            runtime.camera.speaking = is_public
            duration = runtime.audio.play_wav(
                wav_bytes,
                destination=destination,
                turn_id=turnId.strip() or None,
                on_done=lambda: setattr(runtime.camera, "speaking", False),
            )
            if is_public:
                runtime._seen_clauses.add((runtime.session_id or "", turnId.strip(), int(clauseIndex)))
            return {
                "playing": True,
                "duplicate": False,
                "destination": destination,
                "turnId": turnId.strip() or None,
                "durationSec": round(duration, 2),
            }
        except AudioSinkError as exc:
            runtime.camera.speaking = False
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except ValueError as exc:
            runtime.camera.speaking = False
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/stop")
    async def stop_audio(request: Request) -> dict:
        check_header(request)
        turn_id: Optional[str] = None
        raw_body = await request.body()
        if raw_body:
            try:
                parsed = json.loads(raw_body.decode("utf-8"))
                val = parsed.get("turnId")
                if isinstance(val, str) and val.strip():
                    turn_id = val.strip()
            except Exception as exc:
                raise HTTPException(status_code=400, detail="Invalid JSON body") from exc
        stopped = runtime.audio.stop(turn_id=turn_id)
        if stopped:
            runtime.camera.speaking = False
            runtime.camera.floor_hold_text = ""
        return {"stopped": stopped, "stale": not stopped}

    @app.post("/shorthand")
    def shorthand(req: ShorthandReq, request: Request) -> dict:
        check_header(request)
        glossary = req.glossary or runtime.context.get_glossary()
        proposed, provider = runtime.llm.expand_shorthand(req.text, glossary)
        return {
            "original": req.text,
            "proposed": proposed,
            "provider": provider,
            "changedNumbers": changed_numbers(req.text, proposed),
        }

    @app.post("/gloss")
    def gloss(req: GlossReq, request: Request) -> dict:
        check_header(request)
        active = req.glosses or runtime.sign.buffer.glosses
        glossary = req.glossary or runtime.context.get_glossary()
        proposed, provider = runtime.llm.gloss_to_sentence(active, glossary)
        return {
            "glosses": active,
            "proposed": proposed,
            "provider": provider,
        }

    @app.post("/sign/clear")
    def clear_sign(request: Request) -> dict:
        check_header(request)
        runtime.sign.buffer.clear()
        return {"cleared": True}

    @app.post("/vsr/start")
    def vsr_start(request: Request) -> dict:
        check_header(request)
        runtime.camera.start_mouth_capture()
        return {"capturing": True}

    @app.post("/vsr/stop")
    def vsr_stop(req: VsrStopReq, request: Request) -> dict:
        check_header(request)
        frames = runtime.camera.stop_mouth_capture()
        if len(frames) < 4:
            raise HTTPException(status_code=400, detail="Capture too short — hold Push-to-Mouth for 2–4 seconds.")
        if not cfg.cloud_url:
            raise HTTPException(
                status_code=503,
                detail="Cloud GPU endpoint not configured. Set MYTURN_CLOUD_GPU_URL to enable USR 2.0 lip reading.",
            )
        mp4 = encode_mouth_clip_mp4(frames, fps=cfg.fps, size=96)
        if runtime.personal_vsr.enabled:
            runtime.camera.set_last_mouth_mp4(mp4)
        try:
            vsr = runtime.call_cloud_vsr(mp4)
        except Exception as exc:
            runtime.cloud_healthy = False
            runtime.mode = "lite"
            raise HTTPException(status_code=502, detail=f"Cloud VSR unavailable: {exc}") from exc
        raw_text = str(vsr.get("text", "")).strip()
        hypotheses = [str(h) for h in vsr.get("hypotheses", []) if h]
        question = req.lastQuestion or runtime.context.last_client_question()
        glossary = req.glossary or runtime.context.get_glossary()
        proposed, provider = runtime.llm.repair_vsr(raw_text, question, glossary)
        return {
            "rawText": raw_text,
            "proposed": proposed,
            "hypotheses": hypotheses,
            "provider": f"{vsr.get('provider', 'usr2')}+{provider}",
        }

    @app.websocket("/ws")
    async def ws_endpoint(ws: WebSocket) -> None:
        if ws.client and not _is_loopback(ws.client.host):
            await ws.close(code=1008)
            return
        origin = ws.headers.get("origin")
        if origin and origin not in cfg.allowed_origins:
            await ws.close(code=1008)
            return
        if runtime.session_token and not runtime.session_valid(ws.query_params.get("token")):
            await ws.close(code=1008)
            return
        await ws.accept()
        runtime._ws_clients.add(ws)
        try:
            await ws.send_text(json.dumps({"type": "status", "status": runtime.status_dict()}))
            while True:
                await ws.receive_text()
        except WebSocketDisconnect:
            pass
        finally:
            runtime._ws_clients.discard(ws)

    return app


def main() -> None:
    import uvicorn

    parser = argparse.ArgumentParser(description="Run the MyTurn Local Media Hub.")
    parser.add_argument("--dry-run", action="store_true", help="Use synthetic video/audio without hardware (default).")
    parser.add_argument("--live", action="store_true", help="Explicitly allow hardware capture and virtual devices.")
    parser.add_argument("--host", default=None)
    parser.add_argument("--port", type=int, default=None)
    parser.add_argument("--camera-index", type=int, default=None)
    parser.add_argument("--cloud-url", default=None)
    args = parser.parse_args()

    cfg = HubConfig.from_env()
    if args.live and not args.dry_run:
        cfg.dry_run = False
    elif args.dry_run:
        cfg.dry_run = True
    if args.host:
        cfg.host = args.host
    if args.port:
        cfg.port = args.port
    if args.camera_index is not None:
        cfg.camera_index = args.camera_index
    if args.cloud_url is not None:
        cfg.cloud_url = args.cloud_url.rstrip("/")

    print(f"MyTurn Media Hub on http://{cfg.host}:{cfg.port} (dry_run={cfg.dry_run})", flush=True)
    uvicorn.run(create_app(cfg), host=cfg.host, port=cfg.port, log_level="warning")


if __name__ == "__main__":
    main()
