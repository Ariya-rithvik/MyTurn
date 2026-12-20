"""Isolated inference check using only the two existing project speech fixtures.

Run with the local avatar runtime interpreter and no active model server.
No files written and no audio playback. This check only verifies signal output.
"""
from pathlib import Path
import sys
import time

sys.dont_write_bytecode = True
root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root))
import numpy as np
import soundfile as sf
from scripts.avatar_runtime import Voice, DEVICE


def main():
    fixtures = root / "docs" / "previews"
    src, sr = sf.read(fixtures / "MyTurn-English.wav", dtype="float32")
    ref, rr = sf.read(fixtures / "MyTurn-Tamil.wav", dtype="float32")
    assert sr == rr == 22050
    assert src.ndim == ref.ndim == 1
    start = time.monotonic()
    model = Voice()
    ready = time.monotonic()
    result = model.convert(src, ref)
    end = time.monotonic()
    assert abs(len(result)-len(src)) < 1024
    assert np.isfinite(result).all() and np.std(result) > .002
    assert not np.allclose(result[:10000], src[:10000])
    print("Voice-only fixture passed", DEVICE, "load ms", round(1000*(ready-start)),
          "convert ms", round(1000*(end-ready)), "audio ms", round(1000*len(result)/sr))
    print("Numeric signal checks only. Voice similarity and pronunciation were not scored.")


if __name__ == "__main__":
    main()
