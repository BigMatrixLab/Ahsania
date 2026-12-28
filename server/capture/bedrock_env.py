"""Borrows the Bedrock key, region and model from another project's env file, for testing (`--bedrock-env PATH`).

Only the three names below are taken; whatever else the file holds (database, mail, other keys) is ignored. The values
stay in memory: they are never copied into this project, printed or logged.
"""

from pathlib import Path
from typing import Any

from dotenv import dotenv_values

from capture.config import Settings

NAMES = {"BEDROCK_API_KEY": "vlm_api_key", "BEDROCK_REGION": "bedrock_region", "BEDROCK_OCR_MODEL": "vlm_model"}


def with_bedrock_env(settings: Settings, path: Path) -> Settings:
    """The settings, reading photos with Bedrock as that file sets it up. Raises ValueError when it has no key."""
    if not path.is_file():
        raise ValueError(f"{path} is not a file")
    found = dotenv_values(path, interpolate=False)
    update: dict[str, Any] = {ours: value.strip() for theirs, ours in NAMES.items() if (value := found.get(theirs)) and value.strip()}
    if "vlm_api_key" not in update:
        raise ValueError(f"{path} has no BEDROCK_API_KEY")
    return settings.model_copy(update={"reader": "vlm", "vlm_provider": "bedrock", **update})
