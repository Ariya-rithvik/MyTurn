# Local LivePortrait and OpenVoice

## Start on this computer

From the project root run `npm.cmd run dev:avatar`. Open [Studio](http://127.0.0.1:5176/?mirror=1). Leave the terminal running. If Studio and the neural service are already active, open the link directly. The launcher uses the existing environment and models in `D:\MyTurnRuntime`. No paid API or model login is needed.

## First practice call

1. Select **Speak → My photo avatar** and choose a front-facing photo of yourself with relaxed lips. Or start the camera, return to Speak and use **Use camera snapshot**. Select **Use LivePortrait on this computer**.
2. Leave **Meeting** selected. Wait for all 16 expressions. MyTurn uses the selected portrait to generate these locally and blends them at display time. The model learns no persistent profile. **Direct** generates individual frames with LivePortrait. It is slower and mainly useful to inspect expression quality.
3. For camera control, start the camera, choose **Adjust → Set resting face** and follow the prompts. Return to Speak. Try a small smile and a brow raise. Increase **Small movement boost** gradually from 1×, watch for unwanted jitter and choose a comfortable setting. Camera noise rejected by calibration cannot be restored with boost.
4. Under **Personal English voice** confirm permission, then provide a clear 3–20 second recording of one person. A recording from **My recorded voice** can also serve as the reference. Longer clips use only the first 20 seconds. Only use your own voice or one for which you have permission. OpenVoice converts the tone of local English speech and retains much of the source delivery. No guarantees of identity match, accent or naturalness.
5. Enter a sentence that you did not record and select **Preview**. A saved exact phrase plays the recording instead. Try the same sentence again using **Forget voice reference** to compare the standard local English voice.
6. Open the avatar window and share that window with computer audio. Tell the other participants you are using an animated portrait and synthesized speech. Verify audio and video with a partner before depending on it. See [human testing](HUMAN_TRIAL.md).

## Data and limitations

The web client sends a cropped portrait to the local Python process on 127.0.0.1:8798. Meeting mode requests prepared poses, releases the server portrait and retains the expression sheet in browser memory. Direct mode sends movement controls. The service expires inactive portrait handles after 45 seconds. It receives reference and generated audio samples in memory for each conversion. It has no media storage or external model requests. A tab reset clears the active selection. Avoid hiding Studio while using it. The service should only be used on a trusted local computer.

If the service is unavailable, portrait rendering falls back to standard browser animation. Forget the reference to resume ordinary voice playback if conversion fails. The neural renderer approximates expressions and uses the current phoneme and audio analysis for mouth timing. MuseTalk and automatic transcription of unrestricted silent speech are outside this implementation.

## Rebuild on Windows

Use an NVIDIA driver compatible with CUDA 12.8, sufficient disk space, Python 3.11, and the normal installed project dependencies. In PowerShell from the project root, configure a separate runtime folder. The model script retrieves the specified upstream code revisions, the LivePortrait human modules and the OpenVoice V2 converter. It verifies weight files against the upstream LFS SHA-256 values.

```powershell
$root = 'D:\MyTurnRuntime'
New-Item -ItemType Directory -Force -Path $root
$env:MYTURN_RUNTIME = $root
$env:TMP = $root
$env:TEMP = $root
$env:UV_CACHE_DIR = "$root\cache"
$env:UV_PYTHON_INSTALL_DIR = "$root\python"
python -m pip install --no-cache-dir --target "$root\bootstrap" uv
$uv = "$root\bootstrap\bin\uv.exe"
& $uv venv --python 3.11 "$root\env"
$python = "$root\env\Scripts\python.exe"
& $uv pip install --python $python torch==2.7.1 --index-url https://download.pytorch.org/whl/cu128
& $uv pip install --python $python numpy==1.26.4 opencv-python-headless==4.11.0.86 pyyaml scipy soundfile
& .\scripts\avatar-models.ps1 -Root $root
npm.cmd run dev:avatar
```

## Verification

Run `python scripts/test_avatar_runtime.py` with the runtime running and dependencies installed. This creates test images and a converted synthetic audio file under build/avatar-check. For the opt-in browser test, start the inference process separately with `--ports 5176 5217` in place of the normal launcher. Set `$env:MYTURN_NEURAL='1'` and run `npm.cmd run test:e2e --workspace=@myturn/e2e -- --workers=1 neural.spec.ts`. No user portrait, voice or real devices are required.

Upstream projects and weights are [LivePortrait](https://github.com/KlingAIResearch/LivePortrait), [human checkpoints](https://huggingface.co/KwaiVGI/LivePortrait), [OpenVoice](https://github.com/myshell-ai/OpenVoice) and [OpenVoice V2](https://huggingface.co/myshell-ai/OpenVoiceV2). Keep the upstream licenses and review model terms before distributing a bundle.
