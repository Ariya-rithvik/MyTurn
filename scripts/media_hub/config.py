"""Configuration for the local MyTurn Media Hub."""
from __future__ import annotations

import os
from dataclasses import dataclass, field


def _split_csv(value: str) -> list[str]:
    return [item.strip() for item in value.split(",") if item.strip()]


@dataclass
class HubConfig:
    host: str = "127.0.0.1"
    port: int = 8799
    camera_index: int = 0
    capture_width: int = 1280
    capture_height: int = 720
    output_width: int = 1280
    output_height: int = 720
    fps: int = 25
    crop_zoom: float = 1.65
    crop_y_offset: float = -0.10
    dry_run: bool = True  # Dormant/dry-run by default until user explicitly passes --live
    allow_external_llm: bool = False  # Never auto-probe external APIs just because env keys exist
    personal_vsr_root: str = ""
    cloud_url: str = ""
    cloud_token: str = ""
    cloud_timeout_s: float = 1.5
    sign_model_path: str = "build/signs/sign_model.onnx"
    sign_labels_path: str = "build/signs/labels.json"
    virtual_mic_hint: str = "CABLE Input"
    monitor_device_hint: str = ""
    allowed_origins: list[str] = field(
        default_factory=lambda: [
            "http://127.0.0.1:5173",
            "http://localhost:5173",
            "http://127.0.0.1:5176",
            "http://localhost:5176",
        ]
    )
    gemini_api_key: str = ""
    gemini_model: str = "gemini-2.5-flash"
    groq_api_key: str = ""
    groq_model: str = "llama-3.1-8b-instant"

    @classmethod
    def from_env(cls) -> "HubConfig":
        origins_env = os.environ.get("MYTURN_ALLOWED_ORIGINS", "")
        defaults = cls()
        return cls(
            host=os.environ.get("MYTURN_HUB_HOST", defaults.host),
            port=int(os.environ.get("MYTURN_HUB_PORT", str(defaults.port))),
            camera_index=int(os.environ.get("MYTURN_CAMERA_INDEX", str(defaults.camera_index))),
            capture_width=int(os.environ.get("MYTURN_CAPTURE_WIDTH", str(defaults.capture_width))),
            capture_height=int(os.environ.get("MYTURN_CAPTURE_HEIGHT", str(defaults.capture_height))),
            output_width=int(os.environ.get("MYTURN_OUTPUT_WIDTH", str(defaults.output_width))),
            output_height=int(os.environ.get("MYTURN_OUTPUT_HEIGHT", str(defaults.output_height))),
            fps=int(os.environ.get("MYTURN_FPS", str(defaults.fps))),
            crop_zoom=float(os.environ.get("MYTURN_CROP_ZOOM", str(defaults.crop_zoom))),
            crop_y_offset=float(os.environ.get("MYTURN_CROP_Y_OFFSET", str(defaults.crop_y_offset))),
            dry_run=os.environ.get("MYTURN_DRY_RUN", "1") != "0",
            allow_external_llm=os.environ.get("MYTURN_ALLOW_EXTERNAL_LLM", "0") == "1",
            personal_vsr_root=os.environ.get("MYTURN_PERSONAL_VSR_ROOT", ""),
            cloud_url=os.environ.get("MYTURN_CLOUD_GPU_URL", "").rstrip("/"),
            cloud_token=os.environ.get("MYTURN_CLOUD_TOKEN", ""),
            cloud_timeout_s=float(os.environ.get("MYTURN_CLOUD_TIMEOUT_S", "1.5")),
            sign_model_path=os.environ.get("MYTURN_SIGN_MODEL", defaults.sign_model_path),
            sign_labels_path=os.environ.get("MYTURN_SIGN_LABELS", defaults.sign_labels_path),
            virtual_mic_hint=os.environ.get("MYTURN_VIRTUAL_MIC", defaults.virtual_mic_hint),
            monitor_device_hint=os.environ.get("MYTURN_MONITOR_DEVICE", ""),
            allowed_origins=_split_csv(origins_env) if origins_env else defaults.allowed_origins,
            gemini_api_key=os.environ.get("GEMINI_API_KEY", ""),
            gemini_model=os.environ.get("MYTURN_GEMINI_MODEL", defaults.gemini_model),
            groq_api_key=os.environ.get("GROQ_API_KEY", ""),
            groq_model=os.environ.get("MYTURN_GROQ_MODEL", defaults.groq_model),
        )
