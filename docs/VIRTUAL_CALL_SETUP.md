# Virtual Call Setup (Zoom / Google Meet / Teams)

Use MyTurn's **Real-You Call Bridge** so call participants see your real live head-and-shoulders video (never an uncanny AI avatar when listening), hear your real Voice Bank clips or clause-streamed speech, and never steal your turn during a block.

## 1. One-Time Virtual Hardware Install (Windows)
1. **OBS Studio** (for Virtual Camera): install OBS, open it once, click **Start Virtual Camera**, click **Stop Virtual Camera**, then **close OBS**. This registers the virtual camera device so `pyvirtualcam` can write directly into it.
2. **VB-Cable** (for Virtual Mic): install VB-CABLE Virtual Audio Device and reboot once.
3. **Wear headphones** so local preview audio never feeds back through room speakers.

## 2. Start the Local Media Hub
Install optional hardware packages (zero GPU VRAM needed):
```powershell
pip install -r scripts/media_hub/requirements.txt
```
Run in real-hardware mode:
```powershell
python -m scripts.media_hub.server
```
Or dry-run mode without OBS/webcam:
```powershell
python -m scripts.media_hub.server --dry-run
```
Optional LLM shorthand/homophene repair (preserves numbers/dates verbatim, always requires `Enter` confirm):
```powershell
$env:GROQ_API_KEY = '<your-key>'     # or $env:GEMINI_API_KEY = '<your-key>'
```
Optional Cloud GPU offload (**L4 / A10G** for `USR 2.0` lip reading + `MuseTalk 1.5` lower-face patch — see [services/cloud_gpu/README.md](../services/cloud_gpu/README.md)):
```powershell
$env:MYTURN_CLOUD_GPU_URL = 'https://<your-modal-or-runpod-endpoint>'
$env:MYTURN_CLOUD_TOKEN = '<your-token>'
```

## 3. Start the Web Control Deck
```powershell
npm run dev
```
Open `http://127.0.0.1:5173/?mirror=1` (or `npm run dev:avatar` for `http://127.0.0.1:5176/?mirror=1` when using the local LivePortrait/OpenVoice runtime). Select the **Bridge** tab.

Switching tabs or maximizing Zoom/Meet **no longer clears your session**. Use **End & Clear** when you are finished with the call.

## 4. Select Devices in Zoom / Google Meet / Teams
- **Camera:** `OBS Virtual Camera` (receives Tier A tight headshot crop; chest-level signing hands stay below frame).
- **Microphone:** `CABLE Output (VB-Audio Virtual Cable)` (receives finalized speech from Voice Bank / Bridge; previews stay on headphones).
- **Speakers:** Your headphones.

## 5. Train Personal Hidden-Hand Meeting Signs (~15 min)
```powershell
python -m scripts.media_hub.sign_capture --reps 20
python -m scripts.media_hub.sign_train --epochs 45
```
This exports `build/signs/sign_model.onnx` and `build/signs/labels.json`, loaded automatically by the Media Hub (`<5 ms/frame` on CPU).

## 6. Lighting, Framing & Disclosure Checklist
- Place one soft light in front of your face (crucial for both MediaPipe Hands and USR 2.0 mouth crops).
- Sit far enough back so both hands fit comfortably at chest level in the private webcam view while the **Tier A** headshot crop hides them remotely.
- Record a fresh **5-second seated plate** at the start of any call where you plan to use **Tier B** (for signs crossing chin/cheek/forehead).
- Tell call participants when using assisted voice/lip-sync, and keep the **Show "Assisted voice" badge** toggle enabled.
- Safe hotkeys: **`Alt+1`–`Alt+9`** (instant Voice Bank clips), **`Right Ctrl` / `F9`** (Push-to-Mouth VSR hold).
