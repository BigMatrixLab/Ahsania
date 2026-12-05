"""A dummy PACS gateway: the contract of docs/pacs-api.md as a tiny web app, serving synthetic scans.

Run it beside the app to try the real HTTP path without a hospital:

    uv run python -m capture.pacs.dummy_app --port 9100 --token dummy-token
    CAPTURE_PACS=http CAPTURE_PACS_URL=http://127.0.0.1:9100 CAPTURE_PACS_TOKEN=dummy-token uv run python -m capture.devserver

When the real gateway exists, only the address and token change.
"""

import argparse
import hmac
from dataclasses import asdict

from fastapi import Depends, FastAPI, Header, HTTPException, Response

from capture.pacs.stub import draw_image, studies_for


def create_dummy_pacs_app(token: str | None = None) -> FastAPI:
    app = FastAPI(title="Dummy PACS gateway")

    def check(authorization: str | None = Header(default=None)) -> None:
        if token is not None and not hmac.compare_digest(authorization or "", f"Bearer {token}"):
            raise HTTPException(status_code=401, detail="Bad token")

    @app.get("/studies", dependencies=[Depends(check)])
    def studies(patient: str) -> list[dict]:
        return [asdict(s) for s in studies_for(patient.strip().upper())]

    @app.get("/studies/{study_id}/images/{image_id}", dependencies=[Depends(check)])
    def image(study_id: str, image_id: str) -> Response:
        try:
            data = draw_image(study_id.rsplit(".", 1)[0], study_id, image_id)
        except KeyError:
            raise HTTPException(status_code=404, detail="No such image") from None
        return Response(content=data, media_type="image/jpeg")

    return app


def main() -> None:
    import uvicorn

    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", type=int, default=9100)
    parser.add_argument("--token", default=None, help="require this bearer token (default: open)")
    args = parser.parse_args()
    uvicorn.run(create_dummy_pacs_app(args.token), host="127.0.0.1", port=args.port)


if __name__ == "__main__":
    main()
