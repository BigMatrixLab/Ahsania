from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime configuration from CAPTURE_* environment variables (or server/.env)."""

    model_config = SettingsConfigDict(env_prefix="CAPTURE_", env_file=".env", extra="ignore")

    database_url: str = "postgresql+psycopg://capture@localhost:5432/capture"
    storage_dir: Path = Path("storage")
    session_hours: int = 12
    cookie_secure: bool = True
    # "strict" for same-origin; "none" when the web app is on another host (needs cookie_secure).
    cookie_samesite: str = "strict"
    # Extra browser origins when the frontend is not served through the same-origin /api proxy.
    cors_origins: list[str] = []
    cors_origin_regex: str | None = (
        r"https://([a-z0-9-]+\.)*big-matrix\.com|https://.*\.(pages|workers)\.dev|http://(127\.0\.0\.1|localhost)(:\d+)?"
    )
    extraction_enabled: bool = False
    max_pages: int = 20
    max_page_bytes: int = 15 * 1024 * 1024
    vlm_url: str = "http://127.0.0.1:8001/v1"  # vLLM's OpenAI-compatible API (self-hosted; spec §3)
    vlm_model: str = "Qwen/Qwen3-VL-8B-Instruct"  # an AWQ 4-bit variant on GPUs under 24 GB
    vlm_timeout_s: float = 120
    vlm_max_image_side: int = 1600  # pages are shrunk to this long side before they go to the model
    confidence_threshold: float = 0.85  # spec §5.2: below this a field is amber
    reader: str = "rules"  # how forms are filled: "rules" (OCR and plain rules, CPU only) or "vlm" (the model at vlm_url)
    worker_poll_s: float = 1.0  # how long an idle worker waits before looking for jobs again
    ocr_det_limit_side_len: int = 1280  # measured: 10 s a page down to 6 s, same text; more threads gave nothing
    ocr_det_model: str = "PP-OCRv5_mobile_det"  # PaddleOCR text detection (CPU-friendly)
    ocr_rec_model: str = "en_PP-OCRv5_mobile_rec"  # PaddleOCR English recognition
    ocr_enable_mkldnn: bool = False  # PaddlePaddle 3.3's oneDNN path crashes on Windows CPUs
    hospital: str = "stub"  # where patients come from: "stub" (made-up patients in a JSON file) or "http" (the real system)
    hospital_url: str = ""  # the hospital API's base address, for "http"
    hospital_token: str = ""  # bearer token the hospital gave us, for "http"
    hospital_timeout_s: float = 10
    hospital_stub_file: Path | None = None  # None: <storage_dir>/hospital-stub.json
