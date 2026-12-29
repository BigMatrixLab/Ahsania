from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from capture.api.deps import get_db, get_pacs, get_settings, require_roles
from capture.api.schemas import PacsPullOut, normalize_reg_no
from capture.config import Settings
from capture.db.models import Role, User
from capture.pacs.client import DOWN_MESSAGE, PacsUnavailable
from capture.records.pacs_import import PullResult, pull_from_pacs

router = APIRouter(tags=["pacs"])


@router.post("/patients/{reg_no}/pacs-pull", response_model=PacsPullOut)
def pacs_pull(
    reg_no: str,
    user: User = Depends(require_roles(Role.DOCTOR)),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
    pacs=Depends(get_pacs),
) -> PacsPullOut:
    """Bring this patient's new CT / MRI / chest X-ray studies from the PACS in as draft records. Safe to repeat."""
    try:
        rc = normalize_reg_no(reg_no)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e)) from None
    try:
        result = pull_from_pacs(db, settings, user, pacs, rc) if pacs is not None else PullResult()
    except PacsUnavailable:
        db.rollback()
        raise HTTPException(status_code=503, detail=DOWN_MESSAGE) from None
    db.commit()
    return PacsPullOut(
        enabled=pacs is not None,
        studies_at_pacs=result.studies_at_pacs,
        added=len(result.added),
        already_here=result.already_here,
        unsupported=result.unsupported,
        failed=result.failed,
        record_ids=[r.id for r in result.added],
    )
