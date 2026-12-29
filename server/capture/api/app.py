import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import sessionmaker

from capture.api import routes_admin, routes_auth, routes_dataset, routes_files, routes_hospital, routes_pacs, routes_records, routes_templates
from capture.config import Settings
from capture.db.base import make_sessionmaker
from capture.extraction.read_id import IdReader
from capture.extraction.vlm import client_from_settings
from capture.hospital.client import make_hospital
from capture.pacs.client import make_pacs
from capture.records.pacs_import import remove_made_up_scans

ROUTERS = (
    routes_auth.router,
    routes_templates.router,
    routes_admin.router,
    routes_records.router,
    routes_files.router,
    routes_dataset.router,
    routes_hospital.router,
    routes_pacs.router,
)


@asynccontextmanager
async def _lifespan(app: FastAPI):
    if app.state.pacs is None:
        try:
            removed = remove_made_up_scans(app.state.sessionmaker, app.state.settings)
            if removed:
                logging.getLogger("uvicorn.error").info("removed %d made-up PACS scans", removed)
        except Exception as e:  # never keep the API down over this
            logging.getLogger("uvicorn.error").error("made-up scan cleanup failed: %s", type(e).__name__)
    yield


def create_app(settings: Settings | None = None, session_factory: sessionmaker | None = None) -> FastAPI:
    settings = settings or Settings()
    app = FastAPI(title="AMCGH Data Capture", docs_url="/api/docs", openapi_url="/api/openapi.json", redoc_url=None, lifespan=_lifespan)
    app.state.settings = settings
    app.state.sessionmaker = session_factory or make_sessionmaker(settings.database_url)
    vision = client_from_settings(settings) if settings.reader == "vlm" else None  # a hosted model finds the RC number too
    app.state.id_reader = IdReader(settings, vision=vision)  # loads PaddleOCR on the first read, if the model cannot
    app.state.hospital = make_hospital(settings)
    app.state.pacs = make_pacs(settings)

    if settings.cors_origins or settings.cors_origin_regex:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=settings.cors_origins or [],
            allow_origin_regex=settings.cors_origin_regex,
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
        )

    @app.get("/api/health")
    def health() -> dict[str, bool]:
        return {"ok": True}

    for router in ROUTERS:
        app.include_router(router, prefix="/api")
    return app
