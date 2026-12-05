"""python -m capture.worker — the extraction worker process (spec §3).

Needs the OCR extra (uv sync --extra ocr) unless CAPTURE_READER=vlm with CAPTURE_VLM_PROVIDER=anthropic.
"""

import logging
import os
import signal
import socket
import threading

from capture.config import Settings
from capture.db.base import make_sessionmaker
from capture.worker.engines import build_engines
from capture.worker.loop import run_worker


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    settings = Settings()
    engines = build_engines(settings)
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    run_worker(make_sessionmaker(settings.database_url), settings, engines, stop, f"{socket.gethostname()}-{os.getpid()}")


if __name__ == "__main__":
    main()
