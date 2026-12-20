"""Pure unit & API contract tests for the MyTurn Local Media Hub (no webcam/OBS required)."""
from __future__ import annotations

import io
import math
import struct
import wave
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient

from scripts.media_hub.audio_router import AudioSinkError, decode_wav_bytes
from scripts.media_hub.camera_hub import (
    CameraHub,
    SeatedPlateBuffer,
    blend_frames,
    composite_mouth_patch,
    compute_headshot_crop,
    draw_status_pill,
    make_neutral_slate_frame,
    make_synthetic_frame,
    should_pause_lipsync_for_head_yaw,
)
from scripts.media_hub.config import HubConfig
from scripts.media_hub.llm_bridge import LlmBridge, changed_numbers, offline_expand
from scripts.media_hub.server import create_app
from scripts.media_hub.sign_model import (
    FEATURE_DIM,
    SEQ_LEN,
    GlossBuffer,
    normalize_hand_landmarks,
    pack_two_hands,
)
from scripts.media_hub.vsr_capture import MouthRoiBuffer, crop_mouth_roi, encode_mouth_clip_mp4


def _make_wav_bytes(rate: int = 22050, duration_s: float = 0.2) -> bytes:
    buf = io.BytesIO()
    n = int(rate * duration_s)
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        frames = [int(12000 * math.sin(2 * math.pi * 440 * i / rate)) for i in range(n)]
        wf.writeframes(struct.pack("<" + "h" * n, *frames))
    return buf.getvalue()


def test_headshot_crop_and_compositing():
    raw = make_synthetic_frame(640, 480, 0.5)
    cropped = compute_headshot_crop(raw, zoom=1.6, y_offset=-0.1, output_size=(640, 480))
    assert cropped.shape == (480, 640, 3)

    alt = np.full_like(cropped, 200)
    mid = blend_frames(cropped, alt, 0.5)
    assert mid.shape == cropped.shape and not np.array_equal(mid, cropped)

    patch = np.full((64, 64, 3), (30, 200, 120), dtype=np.uint8)
    comp = composite_mouth_patch(cropped, patch, (240, 240, 360, 340))
    assert comp.shape == cropped.shape
    assert float(np.abs(comp.astype(float) - cropped.astype(float)).mean()) > 0.5

    pilled = draw_status_pill(cropped, "One moment, I am responding")
    assert pilled.shape == cropped.shape and not np.array_equal(pilled, cropped)


def test_seated_plate_ping_pong_buffer():
    buf = SeatedPlateBuffer(max_frames=20)
    for i in range(12):
        buf.start_recording(5.0) if i == 0 else None
        buf.push_if_recording(np.full((16, 16, 3), i, dtype=np.uint8))
    assert buf.ready()
    first = buf.next_frame()
    assert first is not None and int(first[0, 0, 0]) == 0


def test_landmark_normalization_is_translation_and_scale_invariant():
    pts = np.linspace(0.0, 1.0, 63, dtype=np.float32).reshape(21, 3)
    norm_a = normalize_hand_landmarks(pts)
    norm_b = normalize_hand_landmarks(pts * 3.5 + np.array([10.0, -4.0, 2.0], dtype=np.float32))
    assert np.allclose(norm_a, norm_b, atol=1e-4)
    packed = pack_two_hands(pts, None)
    assert packed.shape == (FEATURE_DIM,)
    assert np.allclose(packed[63:], 0.0)


def test_gloss_buffer_debounce_and_cooldown():
    g = GlossBuffer(min_confidence=0.7, min_consecutive=3, cooldown_s=1.0)
    assert g.push("AGREE", 0.9, now=0.0) is None
    assert g.push("AGREE", 0.9, now=0.1) is None
    assert g.push("AGREE", 0.9, now=0.2) == "AGREE"
    # Cooldown suppresses immediate repeat
    assert g.push("AGREE", 0.9, now=0.4) is None
    assert g.push("AGREE", 0.9, now=0.5) is None
    assert g.push("AGREE", 0.9, now=0.6) is None
    # After cooldown expires, repeat is accepted
    assert g.push("AGREE", 0.9, now=1.5) is None
    assert g.push("AGREE", 0.9, now=1.6) is None
    assert g.push("AGREE", 0.9, now=1.7) == "AGREE"
    assert g.glosses == ["AGREE", "AGREE"]


def test_offline_expand_and_changed_numbers():
    assert offline_expand("q3 budget 45k, live fri") == "Q3 budget 45k, live Friday."
    assert changed_numbers("price 45k fri", "The price is 45k Friday.") == []
    assert changed_numbers("price 15k", "The price is 50k.") == ["15k", "50k"]


def test_mouth_roi_and_wav_decode():
    frame = make_synthetic_frame(320, 240, 1.0)
    roi = crop_mouth_roi(frame, size=96)
    assert roi.shape == (96, 96)
    mp4 = encode_mouth_clip_mp4([frame, frame, frame, frame], fps=25, size=96)
    assert len(mp4) > 200
    samples, rate = decode_wav_bytes(_make_wav_bytes())
    assert rate == 22050 and len(samples) > 1000


def test_hub_server_auth_and_endpoints(tmp_path: Path):
    pvsr_root = tmp_path / "personal_vsr"
    sentinel = tmp_path / "keep_me.txt"
    sentinel.write_text("do-not-delete", encoding="utf-8")

    sink_calls: list[tuple[str, int]] = []

    def fake_sink(destination: str, samples: np.ndarray, _rate: int) -> None:
        sink_calls.append((destination, len(samples)))

    cfg = HubConfig(dry_run=True, cloud_url="", personal_vsr_root=str(pvsr_root))
    app = create_app(cfg, auto_start=False, fake_sink=fake_sink)
    client = TestClient(app)

    assert client.get("/health").status_code == 200
    assert client.get("/status").status_code == 403  # missing X-MyTurn header
    assert client.get("/frame.jpg").status_code == 403  # protected frame endpoint

    headers = {"X-MyTurn": "1", "Origin": "http://127.0.0.1:5173"}
    st = client.get("/status", headers=headers)
    assert st.status_code == 200
    body = st.json()
    assert body["ok"] is True
    assert body["sessionArmed"] is False
    assert body["externalLlmEnabled"] is False
    assert body["dormant"] is True

    # External origin rejected
    bad = client.get("/status", headers={"X-MyTurn": "1", "Origin": "https://evil.example"})
    assert bad.status_code == 403

    # Legacy preview param and omitted destination must be rejected
    assert client.post("/audio/play?preview=0", content=_make_wav_bytes(), headers=headers).status_code == 400
    assert client.post("/audio/play?preview=1", content=_make_wav_bytes(), headers=headers).status_code == 400
    assert client.post("/audio/play", content=_make_wav_bytes(), headers=headers).status_code == 400
    assert client.post("/audio/chime?preview=1", headers=headers).status_code == 400
    assert client.post("/audio/chime", headers=headers).status_code == 400
    assert sink_calls == []

    # Private playback works without arming and never hits virtualMic
    priv = client.post("/audio/play?destination=private&turnId=t-priv", content=_make_wav_bytes(), headers=headers)
    assert priv.status_code == 200 and priv.json()["destination"] == "private"
    assert [c[0] for c in sink_calls] == ["private"]

    # Public virtualMic playback rejected before session start / arming / confirmation
    assert client.post("/audio/play?destination=virtualMic&confirmed=1&turnId=t1", content=_make_wav_bytes(), headers=headers).status_code == 403
    assert client.post("/floor-hold", json={"active": True, "phrase": "One moment"}, headers=headers).status_code == 403

    # Start session (starts disarmed)
    sess = client.post("/session/start", headers=headers).json()
    sess_headers = {**headers, "X-MyTurn-Session": sess["token"]}
    assert sess["armed"] is False
    assert client.post("/audio/play?destination=virtualMic&confirmed=1&turnId=t1", content=_make_wav_bytes(), headers=sess_headers).status_code == 403

    # Arm session, then confirm unconfirmed public send still fails
    assert client.post("/session/arm", headers=sess_headers).json()["armed"] is True
    assert client.post("/audio/play?destination=virtualMic&confirmed=0&turnId=t1", content=_make_wav_bytes(), headers=sess_headers).status_code == 403
    assert client.post("/audio/play?destination=virtualMic&confirmed=1", content=_make_wav_bytes(), headers=sess_headers).status_code == 400

    # Valid confirmed public send hits virtualMic exactly once; duplicate clause is deduplicated
    pub1 = client.post(
        "/audio/play?destination=virtualMic&confirmed=1&turnId=t1&clauseIndex=0",
        content=_make_wav_bytes(duration_s=0.8),
        headers=sess_headers,
    )
    assert pub1.status_code == 200 and pub1.json()["playing"] is True and pub1.json()["duplicate"] is False
    pub_dup = client.post(
        "/audio/play?destination=virtualMic&confirmed=1&turnId=t1&clauseIndex=0",
        content=_make_wav_bytes(duration_s=0.8),
        headers=sess_headers,
    )
    assert pub_dup.status_code == 200 and pub_dup.json()["duplicate"] is True
    assert [c[0] for c in sink_calls] == ["private", "virtualMic"]

    # Stale turnId stop must NOT cancel active turn t1
    stale = client.post("/stop", json={"turnId": "t-old"}, headers=sess_headers)
    assert stale.status_code == 200 and stale.json()["stopped"] is False and stale.json()["stale"] is True
    # Matching turnId stops active turn
    stopped = client.post("/stop", json={"turnId": "t1"}, headers=sess_headers)
    assert stopped.status_code == 200 and stopped.json()["stopped"] is True

    # Sink conflict blocks private preview and arming
    app.state.runtime.audio.sink_conflict = True
    assert client.post("/audio/play?destination=private&turnId=t-c", content=_make_wav_bytes(), headers=sess_headers).status_code == 409
    assert client.post("/session/arm", headers=sess_headers).status_code == 409
    app.state.runtime.audio.sink_conflict = False

    # Shorthand offline expansion
    sh = client.post("/shorthand", json={"text": "45k budget tmrw", "glossary": "Acme"}, headers=sess_headers)
    assert sh.status_code == 200
    assert "45k" in sh.json()["proposed"]
    assert sh.json()["changedNumbers"] == []

    # Floor-hold works when armed & clears via /stop
    fh = client.post("/floor-hold", json={"active": True, "phrase": "One moment"}, headers=sess_headers)
    assert fh.status_code == 200 and fh.json()["floorHoldActive"] is True
    assert client.post("/stop", headers=sess_headers).status_code == 200

    # Sign gloss formatting
    gl = client.post("/gloss", json={"glosses": ["AGREE", "TIMELINE", "FRIDAY"]}, headers=sess_headers)
    assert gl.status_code == 200 and "friday" in gl.json()["proposed"].lower()

    # Context memory + glossary
    assert client.post("/context/glossary", json={"glossary": "Acme Corp, $45,000, Oct 15"}, headers=sess_headers).status_code == 200
    assert client.post("/context/transcript", json={"text": "When is the app ready?", "speaker": "client"}, headers=sess_headers).status_code == 200
    ctx = client.get("/context/state", headers=sess_headers).json()
    assert ctx["lastClientQuestion"] == "When is the app ready?"
    assert "Acme Corp" in ctx["terms"]

    # Beta disfluency cleaner preserves numbers/dates
    ds = client.post("/disfluency/clean", json={"text": "b-b-budget is uh $45,000 on the the sss-server"}, headers=sess_headers)
    assert ds.status_code == 200
    assert ds.json()["changedNumbers"] == []
    assert "$45,000" in ds.json()["cleaned"]
    assert "budget" in ds.json()["cleaned"].lower()
    assert "the the" not in ds.json()["cleaned"].lower()

    # Explicit private chime, transparent signing toggle & head-yaw guard
    assert client.post("/audio/chime?destination=private", headers=sess_headers).json()["played"] is True
    assert client.post("/audio/chime?destination=private", json={"destination": "virtualMic"}, headers=sess_headers).status_code == 400
    ts = client.post("/state", json={"transparentSigning": True, "headYawDeg": 32.0}, headers=sess_headers).json()
    assert ts["transparentSigning"] is True

    # VSR returns 400 clearly when too few frames were captured
    assert client.post("/vsr/start", headers=sess_headers).status_code == 200
    assert client.post("/vsr/stop", json={"lastQuestion": "", "glossary": ""}, headers=sess_headers).status_code == 400

    # Wipe clears context, plate, and personal VSR data inside tmp_path without touching sentinel
    wipe = client.post("/wipe", headers=sess_headers)
    assert wipe.status_code == 200 and wipe.json()["wiped"] is True and wipe.json()["errors"] == []
    assert sentinel.is_file()
    assert client.get("/context/state", headers=headers).json()["lastClientQuestion"] == ""


def test_external_llm_disabled_by_default():
    cfg = HubConfig(
        dry_run=True,
        allow_external_llm=False,
        gemini_api_key="fake-key",
        groq_api_key="fake-key",
    )
    bridge = LlmBridge(cfg)
    assert bridge.provider_name is None
    text, provider = bridge.expand_shorthand("45k live fri", "Acme")
    assert provider == "offline-template"
    assert "45k" in text


def test_hidden_hand_gate_and_yaw_hysteresis():
    cfg = HubConfig(dry_run=True, output_width=320, output_height=240)
    hub = CameraHub(cfg)
    # Bright distinct raw frame that must NEVER leak in hidden-hand mode when unsafe
    raw_danger = np.full((240, 320, 3), (10, 20, 240), dtype=np.uint8)
    slate = make_neutral_slate_frame(320, 240)

    out_near = hub.compose_output_frame(raw_danger, hand_near_face=True, landmarks_ok=True)
    assert np.array_equal(out_near, slate)

    out_missing = hub.compose_output_frame(raw_danger, hand_near_face=False, landmarks_ok=False)
    assert np.array_equal(out_missing, slate)

    # With a ready seated plate, hands near face switch cleanly to plate instead of raw frame
    plate_color = np.full((240, 320, 3), (40, 140, 60), dtype=np.uint8)
    hub.plate.start_recording(5.0)
    for _ in range(12):
        hub.plate.push_if_recording(plate_color)
    out_plate = hub.compose_output_frame(raw_danger, hand_near_face=True, landmarks_ok=True)
    assert np.array_equal(out_plate, plate_color)

    # Transparent signing mode explicitly allows full raw frame
    hub.transparent_signing = True
    out_transparent = hub.compose_output_frame(raw_danger, hand_near_face=True, landmarks_ok=True)
    assert np.array_equal(out_transparent, raw_danger)

    # Hysteresis: enter >25, remain paused at 22, resume <20
    paused = should_pause_lipsync_for_head_yaw(26.0, currently_paused=False)
    assert paused is True
    assert should_pause_lipsync_for_head_yaw(22.0, currently_paused=True) is True
    assert should_pause_lipsync_for_head_yaw(19.0, currently_paused=True) is False


def test_mouth_roi_buffer_roll_and_resample():
    buf = MouthRoiBuffer(max_frames=30, size=96)
    frame = make_synthetic_frame(320, 240, 0.5)
    for i in range(6):
        roi = buf.push(
            frame,
            timestamp_s=i * 0.08,
            mouth_center=(160.0, 150.0),
            mouth_width_px=48.0,
            left_eye=(130.0, 100.0),
            right_eye=(190.0, 112.0),
        )
        assert roi.shape == (96, 96) and roi.ndim == 2
    resampled = buf.resample(target_fps=25)
    assert len(resampled) >= 10
    mp4 = encode_mouth_clip_mp4(resampled, fps=25, size=96)
    assert len(mp4) > 200


def test_wipe_reports_partial_failure_on_unsafe_path():
    from scripts.media_hub.personal_data import PersonalVsrDataset

    ds = PersonalVsrDataset(root=Path.cwd())
    removed, errors = ds.wipe_verified()
    assert removed == 0 and errors

    # Endpoint reports HTTP 500 with wiped=False on failure
    cfg = HubConfig(dry_run=True, cloud_url="", personal_vsr_root=str(Path.cwd()))
    app = create_app(cfg, auto_start=False)
    # Create sentinel check skipped since Path.cwd() is refused before rmtree
    client = TestClient(app)
    res = client.post("/wipe", headers={"X-MyTurn": "1", "Origin": "http://127.0.0.1:5173"})
    assert res.status_code == 500
    assert res.json()["wiped"] is False and res.json()["errors"]


def test_disfluency_and_head_yaw_guards():
    from scripts.media_hub.camera_hub import estimate_lighting_quality, should_pause_lipsync_for_head_yaw
    from scripts.media_hub.disfluency import clean_disfluencies

    res = clean_disfluencies("w-w-we can ship we very very soon for $15,000 uh at 10:30 with our co-founder in real-time")
    assert "$15,000" in res.cleaned and "10:30" in res.cleaned
    assert "very very" in res.cleaned.lower()  # preserves legitimate emphasis
    assert "co-founder" in res.cleaned.lower() and "real-time" in res.cleaned.lower()
    assert "uh" not in res.cleaned.lower().split()

    assert should_pause_lipsync_for_head_yaw(10.0) is False
    assert should_pause_lipsync_for_head_yaw(28.0) is True
    assert should_pause_lipsync_for_head_yaw(-30.0) is True
    assert estimate_lighting_quality(np.full((48, 48, 3), 20, dtype=np.uint8))["rating"] == "dark"
    assert estimate_lighting_quality(np.full((48, 48, 3), 130, dtype=np.uint8))["rating"] == "good"
    assert estimate_lighting_quality(np.full((48, 48, 3), 240, dtype=np.uint8))["rating"] == "bright"


def test_personal_vsr_dataset_is_opt_in_and_wipeable(tmp_path: Path):
    from scripts.media_hub.personal_data import PersonalVsrDataset

    ds = PersonalVsrDataset(root=tmp_path / "pvsr")
    assert ds.enabled is False
    assert ds.record_sample(b"mp4-bytes", "hello", "helo") is False
    assert ds.count() == 0

    ds.set_enabled(True)
    assert ds.record_sample(b"mp4-bytes", "we can ship the app", "we can ship the mat") is True
    assert ds.count() == 1
    assert ds.wipe() == 1
    assert ds.enabled is False
    assert ds.count() == 0


def test_cloud_gpu_mock_contract():
    import os
    os.environ["MYTURN_CLOUD_MOCK"] = "1"
    from services.cloud_gpu.app import app as cloud_app

    cloud = TestClient(cloud_app)
    assert cloud.get("/health").json()["mock"] is True
    assert cloud.post("/vsr", content=b"fake-mp4-bytes").json()["provider"] == "usr2-mock"
    assert cloud.post("/prepare_plate", content=b"fake-plate", headers={"X-Plate-Id": "p1"}).json()["prepared"] is True
    lp = cloud.post("/lipsync", content=_make_wav_bytes(), headers={"X-Plate-Id": "p1"})
    assert lp.status_code == 200 and lp.json()["patchSize"] == 256
    assert len(lp.json()["patchesBase64"]) == 1


def test_sign_train_smoke(tmp_path: Path):
    from scripts.media_hub.sign_train import train_and_export

    for label in ("AGREE", "WAIT"):
        d = tmp_path / label
        d.mkdir()
        val = 1.0 if label == "AGREE" else -1.0
        for i in range(6):
            np.save(d / f"{i:03d}.npy", np.full((SEQ_LEN, FEATURE_DIM), val, dtype=np.float32))
    out_model = tmp_path / "sign_model.onnx"
    out_labels = tmp_path / "labels.json"
    acc = train_and_export(tmp_path, out_model, out_labels, epochs=8)
    assert (out_model.is_file() or out_model.with_suffix(".pt").is_file()) and out_labels.is_file()
    assert acc >= 0.5
