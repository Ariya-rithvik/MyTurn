"""Run the baseline hub tests off-device in a throwaway working directory.

Usage from the repo root: python docs/antigravity/check_hub_isolated.py
For the audited suite only. Keep isolation inside the tests as they evolve.
"""
from pathlib import Path
import os
import sys
import tempfile


def main():
    root = Path(__file__).resolve().parents[2]
    tests = root / "scripts" / "media_hub" / "test_media_hub.py"
    if not tests.is_file():
        raise SystemExit("Place this file in docs/antigravity inside MyTurn.")
    sys.path.insert(0, str(root))
    sys.dont_write_bytecode = True
    for key in list(os.environ):
        if key.startswith("MYTURN_") or key in {"GROQ_API_KEY", "GEMINI_API_KEY", "PYTEST_ADDOPTS", "PYTEST_PLUGINS"}:
            os.environ.pop(key)
    os.environ.update(PYTEST_DISABLE_PLUGIN_AUTOLOAD="1", MYTURN_CLOUD_MOCK="1",
                      MYTURN_DRY_RUN="1", CUDA_VISIBLE_DEVICES="-1")
    # These optional imports all have a no-device fallback in the audited code.
    for name in ("sounddevice", "pyvirtualcam", "mediapipe"):
        sys.modules[name] = None

    def forbid(*args, **kwargs):
        raise AssertionError("Unexpected camera or network access in an isolated test")

    def audit(event, args):
        # asyncio on Windows creates a local TCP socket pair for its own
        # wakeup channel. Only allow loopback traffic for the test client.
        if event == "socket.connect" and args[1][0] not in {"127.0.0.1", "::1"}:
            forbid()

    sys.addaudithook(audit)
    current = Path.cwd()
    with tempfile.TemporaryDirectory(prefix="myturn-check-") as scratch:
        os.chdir(scratch)
        try:
            import cv2
            import pytest
            cv2.VideoCapture = forbid
            # The baseline endpoint test calls /wipe. Its relative dataset path
            # must stay inside the new, empty temporary working directory.
            from scripts.media_hub.personal_data import PersonalVsrDataset
            data_root = PersonalVsrDataset().root.resolve()
            if not data_root.is_relative_to(Path(scratch).resolve()) or data_root.exists():
                raise SystemExit("Unsafe test storage. Refusing to run the wipe fixture.")
            return pytest.main(["-q", "-p", "no:cacheprovider", "--noconftest",
                                "--basetemp", str(Path(scratch) / "pytest"), str(tests)])
        finally:
            os.chdir(current)


if __name__ == "__main__":
    raise SystemExit(main())
