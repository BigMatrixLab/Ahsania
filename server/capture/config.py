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
    reader: str = "rules"  # how forms are filled: "rules" (OCR and plain rules, CPU only) or "vlm" (a vision model, see vlm_provider)
    # Which vision model "vlm" talks to. "openai": any OpenAI-compatible server (self-hosted vLLM, or a hosted API) at vlm_url.
    # "anthropic": Claude's Messages API at vlm_url (default https://api.anthropic.com), named by vlm_model.
    # "bedrock": Claude on Amazon Bedrock in bedrock_region, page by page like RxCloud. Unless they are set, vlm_model is
    # eu.anthropic.claude-sonnet-4-6, vlm_timeout_s 240 and vlm_max_image_side 2048 (extraction/bedrock_vlm.py).
    # A hosted provider receives the photographed page, so enable it only with the hospital's written agreement.
    vlm_provider: str = "openai"
    vlm_api_key: str = ""  # sent as a bearer token ("openai", "bedrock") or as x-api-key ("anthropic")
    bedrock_region: str = "eu-north-1"  # the AWS region of the Bedrock API key, for "bedrock"
    vlm_logprobs: bool = True  # False for hosted APIs that give no token probabilities: the model flags unclear fields itself
    vlm_reads_patient_id: bool = True  # with reader=vlm, the model also finds the RC number on a photo (no local OCR needed)
    emr_fill: bool = True  # after a photo is read, blank fields are filled from the hospital system's record of the same RC number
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
    pacs: str = "off"  # where scans come from: "off", or "http" (the real PACS gateway, docs/pacs-api.md). "stub" is treated as off
    pacs_url: str = ""  # the PACS gateway's base address, for "http"
    pacs_token: str = ""  # bearer token for the gateway, for "http"
    pacs_timeout_s: float = 30
    pacs_max_studies: int = 20  # at most this many new studies are brought in per patient and visit
    pacs_max_images: int = 4  # key images kept per study (the PACS lists them best first)
