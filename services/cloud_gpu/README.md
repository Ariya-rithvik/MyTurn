# MyTurn Cloud GPU Worker (`USR 2.0` + `MuseTalk 1.5`)

Targets **1× NVIDIA L4 or A10G GPU** (do **not** use a T4 if running both models at real-time speed).

## Endpoints
- `GET /health` — Latency probe (Media Hub automatically switches to offline **Lite Mode** if RTT > 1.5 s or unreachable).
- `POST /vsr` — Accepts a **96×96 grayscale mouth ROI MP4** (`25 FPS`, 2–4 s) and returns `{ text, hypotheses, provider, latencyMs }`.
- `POST /prepare_plate` — Pre-encodes the user's fresh 5-second seated reference loop once per call.
- `POST /lipsync` — Accepts short WAV audio and returns **256×256 lower-face patches** (4–8× smaller than full-frame JPEGs).

## Local Contract Test (No GPU Required)
```powershell
$env:MYTURN_CLOUD_MOCK = '1'
uvicorn app:app --app-dir services/cloud_gpu --host 127.0.0.1 --port 8001
```
Then point the local Media Hub at it:
```powershell
$env:MYTURN_CLOUD_GPU_URL = 'http://127.0.0.1:8001'
python -m scripts.media_hub.server --dry-run
```

## Upstream Model Setup (Cloud Image)
- **USR 2.0** (`ahaliassos/usr2`, MIT License): download the Base+ (faster) or Huge (17.6% LRS3 VSR WER / 0.8% AVSR WER) checkpoint and set `USR2_CHECKPOINT`. Use `USR2_BEAM_SIZE=10` for low latency.
- **MuseTalk 1.5** (`TMElyralab/MuseTalk`, MIT core; dependencies Whisper / `sd-vae-ft-mse` / DWPose / S3FD retain their own licenses): clone into `/opt/MuseTalk`, download weights, and wire your session runner into `/lipsync`.

## Modal Deployment
```powershell
pip install modal
modal secret create myturn-cloud MYTURN_CLOUD_TOKEN=<random-secret>
modal deploy services/cloud_gpu/modal_app.py
```
