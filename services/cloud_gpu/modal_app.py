"""Modal deployment wrapper for MyTurn Cloud GPU Worker (1x L4 GPU).

Deploy:
  pip install modal
  modal secret create myturn-cloud MYTURN_CLOUD_TOKEN=<random-secret>
  modal deploy services/cloud_gpu/modal_app.py
"""
from __future__ import annotations

import modal

app = modal.App("myturn-cloud-gpu")

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "libgl1", "libglib2.0-0", "git")
    .pip_install(
        "fastapi>=0.115",
        "uvicorn>=0.30",
        "numpy>=1.26",
        "opencv-python-headless>=4.10",
        "torch>=2.4",
        "torchaudio>=2.4",
    )
    .add_local_file("services/cloud_gpu/app.py", remote_path="/root/app.py")
)


@app.function(
    image=image,
    gpu="L4",
    timeout=120,
    min_containers=0,
    scaledown_window=180,
    secrets=[modal.Secret.from_name("myturn-cloud")],
)
@modal.asgi_app()
def web():
    import sys

    sys.path.insert(0, "/root")
    from app import app as fastapi_app

    return fastapi_app
