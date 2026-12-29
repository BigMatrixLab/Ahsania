"""Which pages of one upload belong to the same visit or report. Pure functions: no network, no database."""

from dataclasses import dataclass
from typing import Any

from capture.extraction.page_merge import is_blank
from capture.formschema.validate import parse_date

KINDS = ("prescription", "clinic note", "imaging report", "lab report", "pathology report", "discharge summary", "other")
_VISITS = {"prescription", "clinic note"}


@dataclass(frozen=True)
class PageInfo:
    page: int
    kind: str | None = None
    date: str | None = None
    continues: bool | None = None
    read: bool = True


def kind_of(value: Any) -> str | None:
    text = " ".join(value.lower().replace("_", " ").split()) if isinstance(value, str) else ""
    return text if text in KINDS else None


def guess_kind(values: dict[str, Any]) -> str | None:
    if any(not is_blank(values.get(k)) for k in ("modality", "study_date", "impression", "lesions")):
        return "imaging report"
    if not is_blank(values.get("medicines")):
        return "prescription"
    if any(not is_blank(values.get(k)) for k in ("prescription_date", "diagnosis_text")):
        return "clinic note"
    return None


def page_info(page: int, form: dict[str, Any], kind: Any = None, continues: Any = None) -> PageInfo:
    dates = (parse_date(form.get(k)) for k in ("document_date", "study_date", "prescription_date"))
    when = next((d.isoformat() for d in dates if d is not None), None)
    return PageInfo(page, kind_of(kind) or guess_kind(form), when, continues if isinstance(continues, bool) else None)


def _same_kind(a: str | None, b: str | None) -> bool:
    return a is None or b is None or a == b or {a, b} <= _VISITS or "other" in (a, b)


def group_by_rules(pages: list[PageInfo]) -> list[list[int]]:
    """A new document starts where the date or the kind changes, or where the reader saw a new one begin."""
    groups: list[list[int]] = []
    kind = when = None
    for info in pages:
        if groups:
            clash = (when and info.date and when != info.date) or not _same_kind(kind, info.kind)
            starts = info.continues is False and (info.date or info.kind not in (None, "other"))
            if not info.read or not (clash or starts):
                groups[-1].append(info.page)
                kind, when = kind or info.kind, when or info.date
                continue
        groups.append([info.page])
        kind, when = info.kind, info.date
    return groups


def checked_groups(answer: Any, total: int) -> list[list[int]] | None:
    """The model's groups, only if every page is in exactly one."""
    raw = answer.get("documents") if isinstance(answer, dict) else None
    if not isinstance(raw, list) or not raw:
        return None
    groups: list[list[int]] = []
    for item in raw:
        pages = item.get("pages") if isinstance(item, dict) else item
        if not isinstance(pages, list) or not pages or not all(type(p) is int for p in pages):
            return None
        groups.append(sorted(pages))
    if sorted(p for g in groups for p in g) != list(range(1, total + 1)):
        return None
    return sorted(groups)


def without_clashes(group: list[PageInfo]) -> list[list[int]]:
    """Undo a grouping that joined two plainly different documents: another kind, another date, a fresh start."""
    parts: list[list[int]] = [[]]
    kind = when = None
    for info in group:
        known = info.kind not in (None, "other")
        if known and kind and when and info.date and info.date != when and info.continues is not True and not _same_kind(kind, info.kind):
            parts.append([])
            kind = when = None
        parts[-1].append(info.page)
        kind, when = kind or (info.kind if known else None), when or info.date
    return parts


def group_kind(pages: list[PageInfo]) -> str | None:
    kinds = [p.kind for p in pages if p.kind]
    return next((k for k in kinds if k != "other"), kinds[0] if kinds else None)
