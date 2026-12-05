"""The real PACS, through the gateway described in docs/pacs-api.md."""

import httpx

from capture.pacs.client import PacsImage, PacsStudy, PacsUnavailable


class HttpPacs:
    def __init__(self, url: str, token: str, timeout: float, client: httpx.Client | None = None) -> None:
        # `client` lets tests drive the gateway in-process (FastAPI's TestClient is an httpx.Client).
        self._http = client or httpx.Client(base_url=url.rstrip("/"), headers={"Authorization": f"Bearer {token}"}, timeout=timeout)

    def _get(self, path: str, **kwargs) -> httpx.Response:
        try:
            response = self._http.get(path, **kwargs)
        except httpx.HTTPError as e:
            raise PacsUnavailable(str(e)) from None
        if response.status_code == 404:
            return response
        if response.status_code >= 400:
            raise PacsUnavailable(f"PACS gateway answered {response.status_code}")
        return response

    def list_studies(self, rc: str) -> list[PacsStudy]:
        response = self._get("/studies", params={"patient": rc})
        if response.status_code == 404:
            return []
        try:
            return [
                PacsStudy(
                    study_id=str(row["study_id"]),
                    modality=str(row["modality"]).upper(),
                    study_date=str(row["study_date"]),
                    description=row.get("description"),
                    view=row.get("view"),
                    images=[PacsImage(str(i["id"]), i.get("label")) for i in row.get("images", [])],
                )
                for row in response.json()
            ]
        except (ValueError, KeyError, TypeError, AttributeError) as e:
            raise PacsUnavailable(f"PACS gateway's study list is not in the agreed shape: {e}") from None

    def get_image(self, study_id: str, image_id: str) -> bytes:
        response = self._get(f"/studies/{study_id}/images/{image_id}")
        if response.status_code == 404:
            raise PacsUnavailable("the PACS no longer has this image")
        return response.content
