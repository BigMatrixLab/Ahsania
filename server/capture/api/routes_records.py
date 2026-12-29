import shutil
import uuid

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Request, Response, UploadFile
from pydantic import ValidationError
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from capture.api.deps import current_user, get_db, get_hospital, get_settings, require_roles
from capture.api.schemas import ChartConflictIn, ConflictIn, CreateMeta, PatientTransitionIn, ReadIdOut, RecordDetail, RecordSummary, TransitionIn, ValuesIn
from capture.clock import today
from capture.config import Settings
from capture.db.models import ExtractionStatus, Record, RecordFile, ReviewEvent, Role, Status, Template, User
from capture.extraction.read_id import OcrUnavailable
from capture.extraction.page_merge import FILLED_NOTE, is_blank
from capture.formschema.diff import diff_values, flatten
from capture.formschema.store import template_def
from capture.formschema.validate import document_date_of, validate_values
from capture.hospital.sync import sync_record
from capture.jobqueue import cancel_jobs, queue_extraction
from capture.jpeg import check_jpeg
from capture.records.service import CONFLICT_MESSAGE, UploadRejected, create_record, detail_for, sent_to_admin, summaries
from capture.storage import resolve_in_storage
from capture.workflow.rules import Action, TransitionError, can_delete, can_edit, next_status

router = APIRouter(tags=["records"])


def _meta_error(error: ValidationError) -> str:
    parts = [f"{'.'.join(str(p) for p in e['loc'])}: {e['msg']}" for e in error.errors()]
    return "Invalid upload details: " + "; ".join(parts)


@router.post("/records", status_code=201, response_model=RecordDetail)
def create(
    response: Response,
    meta: str = Form(...),
    pages: list[UploadFile] = File(default=[]),
    user: User = Depends(require_roles(Role.DOCTOR)),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
    hospital=Depends(get_hospital),
) -> RecordDetail:
    try:
        parsed = CreateMeta.model_validate_json(meta)
    except ValidationError as e:
        raise HTTPException(status_code=422, detail=_meta_error(e)) from None
    if len(pages) > settings.max_pages:
        raise HTTPException(status_code=422, detail=f"Upload between 1 and {settings.max_pages} pages")
    data = [page.file.read(settings.max_page_bytes + 1) for page in pages]
    try:
        record, created = create_record(
            db,
            settings,
            user,
            reg_no=parsed.reg_no,
            template_key=parsed.template_key,
            client_upload_id=parsed.client_upload_id,
            fill_by_hand=parsed.fill_by_hand,
            pages=data,
            from_hospital=parsed.from_hospital,
            hospital=hospital,
        )
    except UploadRejected as e:
        db.rollback()
        raise HTTPException(status_code=e.status, detail=e.message) from None
    db.commit()
    if not created:
        response.status_code = 200
    return detail_for(db, record)



@router.post("/read-id", response_model=ReadIdOut)
def read_id(
    request: Request,
    page: UploadFile = File(...),
    user: User = Depends(require_roles(Role.DOCTOR)),
    settings: Settings = Depends(get_settings),
) -> ReadIdOut:
    """Find the patient ID on one photographed page; nothing is stored."""
    data = page.file.read(settings.max_page_bytes + 1)
    if len(data) > settings.max_page_bytes:
        raise HTTPException(status_code=413, detail="Page is too large")
    try:
        check_jpeg(data)
    except ValueError:
        raise HTTPException(status_code=415, detail="Pages must be JPEG images") from None
    try:
        return ReadIdOut(reg_no=request.app.state.id_reader.read(data))
    except OcrUnavailable:
        raise HTTPException(status_code=503, detail="This server cannot read photos; type the patient ID") from None

def _load(db: Session, record_id: uuid.UUID, *, for_update: bool = False) -> Record:
    record = db.get(Record, record_id, with_for_update=True if for_update else None)
    if record is None or record.status == Status.DELETED:
        raise HTTPException(status_code=404, detail="Record not found")
    return record


@router.get("/records", response_model=list[RecordSummary])
def list_records(
    status: str | None = None,
    reg_no: str | None = None,
    template: str | None = None,
    mine: bool = False,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> list[RecordSummary]:
    stmt = select(Record).join(Record.template).where(Record.status != Status.DELETED)
    if status:
        stmt = stmt.where(Record.status == status)
    if reg_no:
        stmt = stmt.where(Record.reg_no == reg_no)
    if template:
        stmt = stmt.where(Template.key == template)
    if mine:
        stmt = stmt.where(Record.created_by == user.id)
    return summaries(db, list(db.scalars(stmt.order_by(Record.updated_at.desc()).limit(500))))


@router.get("/records/{record_id}", response_model=RecordDetail)
def get_record(record_id: uuid.UUID, user: User = Depends(current_user), db: Session = Depends(get_db)) -> RecordDetail:
    return detail_for(db, _load(db, record_id))


@router.patch("/records/{record_id}/values", response_model=RecordDetail)
def update_values(
    record_id: uuid.UUID,
    body: ValuesIn,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> RecordDetail:
    record = _load(db, record_id, for_update=True)
    if not can_edit(user.role, record.status):
        raise HTTPException(status_code=403, detail="You cannot edit this record now")
    if body.row_version != record.row_version:
        raise HTTPException(status_code=409, detail=CONFLICT_MESSAGE)
    changes = diff_values(record.field_values, body.values)
    record.field_values = body.values
    record.document_date = document_date_of(template_def(record.template), body.values)
    record.row_version += 1
    if changes:
        db.add(ReviewEvent(record_id=record.id, actor_id=user.id, action="edit", field_changes=changes))
        conflicts = (record.extraction or {}).get("conflicts")
        if conflicts:  # answering by hand settles the disagreement
            touched = {change["path"] for change in changes}
            record.extraction = {**record.extraction, "conflicts": [c for c in conflicts if c["field"] not in touched]}
    db.commit()
    return detail_for(db, record)


@router.post("/records/{record_id}/chart-conflict", response_model=RecordDetail)
def chart_conflict(
    record_id: uuid.UUID,
    body: ChartConflictIn,
    user: User = Depends(require_roles(Role.DOCTOR)),
    db: Session = Depends(get_db),
) -> RecordDetail:
    """Settle one chart answer a later document contradicts."""
    record = _load(db, record_id, for_update=True)
    if not can_edit(user.role, record.status):
        raise HTTPException(status_code=403, detail="You cannot edit this record now")
    if body.row_version != record.row_version:
        raise HTTPException(status_code=409, detail=CONFLICT_MESSAGE)
    extraction = record.extraction or {}
    conflicts = extraction.get("conflicts") or []
    conflict = next((c for c in conflicts if c["field"] == body.field), None)
    if conflict is None:
        raise HTTPException(status_code=404, detail="No such conflict")
    updated = {**extraction, "conflicts": [c for c in conflicts if c["field"] != body.field]}
    if body.keep == "new":
        values = {**(record.field_values or {}), body.field: conflict["value"]}
        changes = diff_values(record.field_values, values)
        record.field_values = values
        record.document_date = document_date_of(template_def(record.template), values)
        source = {"record_id": conflict["record_id"], "template": conflict.get("template", ""), "fields": [body.field]}
        updated["from_documents"] = [*(extraction.get("from_documents") or []), source]
        db.add(ReviewEvent(record_id=record.id, actor_id=user.id, action="edit", comment=FILLED_NOTE, field_changes=changes))
    else:
        db.add(ReviewEvent(record_id=record.id, actor_id=user.id, action="edit", comment=f"kept the current {body.field.replace('_', ' ')}"))
    record.extraction = updated
    record.row_version += 1
    db.commit()
    return detail_for(db, record)


@router.post("/records/{record_id}/transition", response_model=RecordDetail)
def transition(
    record_id: uuid.UUID,
    body: TransitionIn,
    request: Request,
    background: BackgroundTasks,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> RecordDetail:
    record = _load(db, record_id, for_update=True)
    if body.row_version != record.row_version:
        raise HTTPException(status_code=409, detail=CONFLICT_MESSAGE)
    errors = validate_values(template_def(record.template), record.field_values, today())
    try:
        new_status = next_status(
            action=body.action,
            role=user.role,
            status=record.status,
            comment=body.comment,
            has_errors=bool(errors),
            unread=record.extraction_status in (ExtractionStatus.FAILED, ExtractionStatus.SKIPPED)
            and all(is_blank(v) for v in flatten(record.field_values).values()),
        )
    except TransitionError as e:
        raise HTTPException(status_code=e.http_status, detail=e.message) from None
    if body.action == Action.READ_AGAIN and not settings.extraction_enabled:
        raise HTTPException(status_code=409, detail="Reading photos is switched off on this server")
    record.status = new_status
    record.row_version += 1
    if body.action == Action.FILL_BY_HAND:
        cancel_jobs(db, record.id)
        record.extraction_status = ExtractionStatus.SKIPPED
    elif body.action == Action.READ_AGAIN:
        queue_extraction(db, settings, record)
    comment = (body.comment or "").strip() or None
    db.add(ReviewEvent(record_id=record.id, actor_id=user.id, action=body.action, comment=comment, field_flags=body.field_flags))
    db.commit()
    if body.action == Action.APPROVE and template_def(record.template).hospital:
        background.add_task(_sync_after_approval, request.app, record.id, user.id)
    return detail_for(db, record)


_ACTS_ON = {Action.SUBMIT: Status.DRAFT, Action.APPROVE: Status.PENDING_ADMIN, Action.RETURN: Status.PENDING_ADMIN, Action.REOPEN: Status.APPROVED}


@router.post("/patients/{reg_no}/transition", response_model=list[RecordSummary])
def patient_transition(
    reg_no: str,
    body: PatientTransitionIn,
    request: Request,
    background: BackgroundTasks,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> list[RecordSummary]:
    """Move all of a patient's eligible records together, or none of them."""
    action = Action(body.action)
    # The worker locks a processing record before its chart, so leave those rows alone.
    reading = db.scalar(select(Record.id).where(Record.reg_no == reg_no, Record.status == Status.PROCESSING).limit(1))
    records = list(db.scalars(select(Record).where(Record.reg_no == reg_no, Record.status.not_in([Status.DELETED, Status.PROCESSING])).order_by(Record.id).with_for_update()))
    if not records and reading is None:
        raise HTTPException(status_code=404, detail="Patient not found")
    if action == Action.SUBMIT and reading is not None:
        raise HTTPException(status_code=409, detail="A document is still being read")
    chosen = [r for r in records if r.status == _ACTS_ON[action]]
    if not chosen or {r.id: r.row_version for r in chosen} != body.versions:
        raise HTTPException(status_code=409, detail=CONFLICT_MESSAGE)
    comment = (body.comment or "").strip() or None
    for record in chosen:
        errors = validate_values(template_def(record.template), record.field_values, today())
        try:
            record.status = next_status(action=action, role=user.role, status=record.status, comment=comment, has_errors=bool(errors))
        except TransitionError as e:
            db.rollback()
            raise HTTPException(status_code=e.http_status, detail=e.message) from None
        if action == Action.SUBMIT and (record.extraction or {}).get("conflicts"):
            db.rollback()
            raise HTTPException(status_code=422, detail="Settle the conflicting answers before approving")
        record.row_version += 1
        db.add(ReviewEvent(record_id=record.id, actor_id=user.id, action=action, comment=comment))
    db.commit()
    if action == Action.APPROVE:
        for record in chosen:
            if template_def(record.template).hospital:
                background.add_task(_sync_after_approval, request.app, record.id, user.id)
    return summaries(db, chosen)


def _sync_after_approval(app, record_id: uuid.UUID, actor_id: int) -> None:
    """Runs after the admin's approval has been answered, so a slow hospital never holds up the click."""
    with app.state.sessionmaker() as db:
        record = db.get(Record, record_id, with_for_update=True)
        if record is None or record.status != Status.APPROVED:
            return
        sync_record(db, app.state.hospital, record, actor_id)
        db.commit()


def _approved_hospital_record(db: Session, record_id: uuid.UUID) -> Record:
    record = _load(db, record_id, for_update=True)
    if record.status != Status.APPROVED or not template_def(record.template).hospital:
        raise HTTPException(status_code=409, detail="Only approved hospital records are sent to the hospital")
    return record


@router.post("/records/{record_id}/hospital-sync", response_model=RecordDetail)
def hospital_sync(
    record_id: uuid.UUID,
    user: User = Depends(require_roles(Role.ADMIN)),
    db: Session = Depends(get_db),
    hospital=Depends(get_hospital),
) -> RecordDetail:
    """Try sending again: only what the hospital still lacks or has wrong goes."""
    record = _approved_hospital_record(db, record_id)
    sync_record(db, hospital, record, user.id)
    db.commit()
    return detail_for(db, record)


@router.post("/records/{record_id}/hospital-conflict", response_model=RecordDetail)
def hospital_conflict(
    record_id: uuid.UUID,
    body: ConflictIn,
    user: User = Depends(require_roles(Role.ADMIN)),
    db: Session = Depends(get_db),
    hospital=Depends(get_hospital),
) -> RecordDetail:
    """Settle one value the hospital changed after we imported it: keep the hospital's, or send ours over it."""
    record = _approved_hospital_record(db, record_id)
    if body.row_version != record.row_version:
        raise HTTPException(status_code=409, detail=CONFLICT_MESSAGE)
    sync = dict(record.hospital_sync or {})
    conflict = next((c for c in sync.get("conflicts", []) if c["key"] == body.key), None)
    if conflict is None:
        raise HTTPException(status_code=404, detail="No such conflict")
    record.hospital_snapshot = {**(record.hospital_snapshot or {}), body.key: conflict["hospital_value"]}
    if body.keep == "hospital":
        values = {**record.field_values, body.key: conflict["hospital_value"]}
        changes = diff_values(record.field_values, values)
        record.field_values = values
        record.document_date = document_date_of(template_def(record.template), values)
        sync["conflicts"] = [c for c in sync["conflicts"] if c["key"] != body.key]
        if not sync["conflicts"]:
            sync["status"] = "sent"
        record.hospital_sync = sync
        record.row_version += 1
        db.add(ReviewEvent(record_id=record.id, actor_id=user.id, action="edit", comment="kept the hospital's value", field_changes=changes))
    else:
        sync_record(db, hospital, record, user.id)
    db.commit()
    return detail_for(db, record)


@router.delete("/records/{record_id}", status_code=204)
def delete_record(
    record_id: uuid.UUID,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> Response:
    """Delete a capture that never went to the admin: its photos go, the audit trail stays."""
    record = _load(db, record_id, for_update=True)
    if user.role != Role.DOCTOR or record.created_by != user.id:
        raise HTTPException(status_code=403, detail="Only the doctor who captured it can delete it")
    if not can_delete(user.role, record.status, record.id in sent_to_admin(db, [record.id])):
        raise HTTPException(status_code=409, detail="Only captures not yet sent to the admin can be deleted")
    cancel_jobs(db, record.id)
    db.execute(delete(RecordFile).where(RecordFile.record_id == record.id))
    record.status = Status.DELETED
    record.row_version += 1
    db.add(ReviewEvent(record_id=record.id, actor_id=user.id, action="delete"))
    db.commit()
    shutil.rmtree(resolve_in_storage(settings.storage_dir, f"records/{record.id}"), ignore_errors=True)
    return Response(status_code=204)
