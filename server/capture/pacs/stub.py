"""A made-up PACS: synthetic CT, MRI and chest X-ray studies for any RC number, drawn on the fly.

Every picture says SYNTHETIC on it and is a cartoon, never a real scan. Studies depend only on the RC number, so the
same patient always has the same scans. About one patient in five has none, so the "nothing at PACS" case can be seen.
"""

import io
import random
from datetime import date, timedelta

from PIL import Image, ImageDraw

from capture.clock import today as hospital_today

from capture.pacs.client import PacsImage, PacsStudy, PacsUnavailable

SIZE = 512


def _digits(rc: str) -> int:
    value = "".join(c for c in rc if c.isdigit())
    return int(value) if value else 0


def studies_for(rc: str, today: date | None = None) -> list[PacsStudy]:
    n = _digits(rc)
    if n % 5 == 0:
        return []
    rng = random.Random(n)
    last = (today or hospital_today()) - timedelta(days=1)
    baseline = min(date(2026, 1, 15) + timedelta(days=n % 90), last)
    studies = [
        PacsStudy(
            study_id=f"{rc}.1",
            modality="MR" if n % 7 == 0 else "CT",
            study_date=baseline.isoformat(),
            description="MRI chest" if n % 7 == 0 else "CT chest with contrast",
            images=[PacsImage(f"1-{k}", f"series {k}, image {rng.randint(20, 160)}") for k in (1, 2, 3)],
        )
    ]
    follow_up = min(baseline + timedelta(days=rng.randint(30, 120)), last)
    if follow_up > baseline:
        studies.append(
            PacsStudy(f"{rc}.2", "CR", follow_up.isoformat(), "Chest X-ray PA", view="PA", images=[PacsImage("1-1", "PA view")])
        )
    return sorted(studies, key=lambda s: s.study_date, reverse=True)


def draw_image(rc: str, study_id: str, image_id: str) -> bytes:
    """A deterministic cartoon of the study: lungs, a nodule, and the word SYNTHETIC."""
    study = next((s for s in studies_for(rc) if s.study_id == study_id), None)
    if study is None or image_id not in {i.id for i in study.images}:
        raise KeyError((study_id, image_id))
    rng = random.Random(f"{study_id}/{image_id}")
    xray = study.modality in ("CR", "DX", "RG")
    image = Image.new("L", (SIZE, SIZE), 18 if not xray else 40)
    d = ImageDraw.Draw(image)
    d.ellipse((60, 40, SIZE - 60, SIZE - 40), fill=95 if xray else 120)  # the body
    for left in (True, False):  # the two lungs
        x0 = 100 if left else 270
        d.ellipse((x0, 110, x0 + 140, 400), fill=25 if not xray else 70)
    nx, ny, r = rng.randint(130, 380), rng.randint(180, 330), rng.randint(12, 34)
    d.ellipse((nx - r, ny - r, nx + r, ny + r), fill=210)  # the "nodule"
    d.text((16, 12), "SYNTHETIC - NOT A REAL SCAN", fill=255)
    d.text((16, SIZE - 24), f"{study.modality} {study.study_date}", fill=255)
    out = io.BytesIO()
    image.convert("RGB").save(out, format="JPEG", quality=85)
    return out.getvalue()


class StubPacs:
    def list_studies(self, rc: str) -> list[PacsStudy]:
        return studies_for(rc)

    def get_image(self, study_id: str, image_id: str) -> bytes:
        rc = study_id.rsplit(".", 1)[0]
        try:
            return draw_image(rc, study_id, image_id)
        except KeyError:
            raise PacsUnavailable("no such image at the stand-in PACS") from None
