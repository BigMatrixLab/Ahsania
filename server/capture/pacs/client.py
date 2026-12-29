"""The hospital's PACS (picture archive), seen through one small interface, like the hospital system (EMR) next door.

`off` (the default) brings in no scans. `http` talks to the real one through a small
gateway that hospital IT or NSU puts in front of the PACS (contract: docs/pacs-api.md). The gateway hands over each
image already rendered as a JPEG, so no DICOM header, and so no patient name, ever reaches this server.
"""

from dataclasses import dataclass, field
from typing import Protocol

from capture.config import Settings


class PacsUnavailable(Exception):
    """The PACS cannot be reached, timed out, refused our token, or answered with something unusable."""


@dataclass(frozen=True)
class PacsImage:
    id: str
    label: str | None = None  # e.g. "series 3, image 45"


@dataclass(frozen=True)
class PacsStudy:
    study_id: str  # the PACS's own ID for the study; opaque to us
    modality: str  # DICOM code: CT, MR, CR, DX, ...
    study_date: str  # YYYY-MM-DD
    description: str | None = None
    view: str | None = None  # chest X-ray view when the PACS knows it: PA, AP or lateral
    images: list[PacsImage] = field(default_factory=list)  # the key images, best first


class Pacs(Protocol):
    def list_studies(self, rc: str) -> list[PacsStudy]:
        """Every study the PACS holds for this RC number, newest first. An unknown RC number has none."""
        ...

    def get_image(self, study_id: str, image_id: str) -> bytes:
        """One image of a study as a JPEG."""
        ...


def make_pacs(settings: Settings) -> Pacs | None:
    """Only a real archive feeds patients' charts. Older servers still say `stub`, which now means off."""
    if settings.pacs in ("off", "stub"):
        return None
    if settings.pacs == "http":
        from capture.pacs.http import HttpPacs

        return HttpPacs(settings.pacs_url, settings.pacs_token, settings.pacs_timeout_s)
    raise ValueError(f"CAPTURE_PACS must be 'off' or 'http', not {settings.pacs!r}")


DOWN_MESSAGE = "The scan archive (PACS) is not reachable. Scans can be added by photo instead."
