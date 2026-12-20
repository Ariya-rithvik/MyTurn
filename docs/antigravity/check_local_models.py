"""Windows only. Test the existing local models with synthetic browser fixtures.
No downloads. Launch only the fixture origin on loopback. Never launch Media Hub.
"""
from pathlib import Path
import os
import socket
import subprocess
import sys
import time
from urllib.request import Request, ProxyHandler, build_opener
import json


def verify_model(root):
    import cv2
    client = build_opener(ProxyHandler({}))
    def post(route, data=b"", **headers):
        req = Request("http://127.0.0.1:8798/" + route, data, {
            "Origin": "http://127.0.0.1:5217", "X-MyTurn": "1", **headers})
        with client.open(req, timeout=110) as response:
            return response.read()
    print("Inference device", post("ready").decode(), flush=True)
    img = cv2.imread(str(root / "tests/e2e/fixtures/guest.png"))
    h, w = img.shape[:2]
    d = min(w, h)
    img = cv2.resize(img[(h-d)//2:(h-d)//2+d, (w-d)//2:(w-d)//2+d], (512, 512))
    started = time.perf_counter()
    token = post("portrait", cv2.imencode(".jpg", img)[1].tobytes(), **{"X-Lip": "0.10"}).decode()
    print("Portrait preparation ms", round(1000*(time.perf_counter()-started)), flush=True)
    try:
        jpeg = post("frame", json.dumps({"token":token,"jaw":.15,"talk":True}).encode())
        if not jpeg.startswith(b"\xff\xd8"):
            raise RuntimeError("Invalid frame")
        print("First synthetic frame received", flush=True)
    finally:
        post("release", json.dumps({"token":token}).encode())


def main():
    root = Path(__file__).resolve().parents[2]
    runtime = Path(os.environ.get("MYTURN_RUNTIME", "D:/MyTurnRuntime"))
    python = runtime / "env" / "Scripts" / "python.exe"
    playwright = root / "node_modules" / "@playwright" / "test" / "cli.js"
    if not python.is_file() or not playwright.is_file():
        raise SystemExit("Local runtime or existing Playwright CLI unavailable.")
    env = {**os.environ, "MYTURN_NEURAL": "1", "TEST_VOICE": "browser",
           "PREVIEW": "", "NO_PROXY": "127.0.0.1,localhost", "AWS_POLLY_ENABLED": "false",
           "VITE_TRANSPORT_MODE": "local", "MYTURN_RUNTIME": str(runtime)}
    for port in [8798, 5217, 8827]:
        with socket.socket() as probe:
            probe.settimeout(.4)
            if probe.connect_ex(("127.0.0.1", port)) == 0:
                raise SystemExit(f"Port {port} busy. Leaving existing services alone.")
    server = subprocess.Popen([str(python), "-B", "-u", "scripts/avatar_runtime.py",
                               "--host", "127.0.0.1", "--port", "8798", "--ports", "5217"],
                              env=env, cwd=root, stdout=sys.stdout, stderr=sys.stderr,
                              creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        for _ in range(180):
            if server.poll() is not None:
                raise SystemExit("Model service failed to start.")
            with socket.socket() as probe:
                probe.settimeout(.4)
                if probe.connect_ex(("127.0.0.1", 8798)) == 0:
                    break
            time.sleep(.5)
        else:
            raise SystemExit("Local service timed out.")
        if "--warm" in sys.argv:
            verify_model(root)
        args = ["node", str(playwright), "test", "--project=chrome", "--workers=1",
                "--output=../../build/antigravity-checks/local-models", "liveTrial.spec.ts", "-g", "guided trial"]
        if "--motion" in sys.argv:
            args[-3:] = ["expressionTrial.spec.ts"]
        if "--hybrid" in sys.argv:
            args[-3:] = ["tavus.spec.ts"]
        return subprocess.run(args, env=env, cwd=root / "tests" / "e2e", check=False).returncode
    finally:
        if server.poll() is None:
            server.terminate()
        server.wait(timeout=15)


if __name__ == "__main__":
    raise SystemExit(main())
