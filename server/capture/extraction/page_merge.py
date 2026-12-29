"""Joins what the model read on each page into one form, the way RxCloud's document reader does.

Nothing is silently replaced: the first page that answers a question wins, and a page that disagrees makes the field
unclear and adds a warning. List rows (medicines, lesions, results) are all kept, except a row that is exactly the same
as one from an earlier page. Warnings name pages and fields only, never what a page says, because they are stored.

Pure functions on plain dicts: no network, no database.
"""

import json
from dataclasses import dataclass, field
from typing import Any

from capture.formschema.model import GroupField

CLEAR, UNCLEAR = 0.9, 0.5  # "the model had no doubt" / "please check"; the amber line is 0.85 by default

FILLED_NOTE = "filled from an uploaded document"  # history comment on chart answers the AI filled
PAGE_NOT_READ = "page_not_read"
PAGE_CUT_OFF = "page_cut_off"
PAGES_DIFFER = "pages_differ"


@dataclass(frozen=True)
class PageForm:
    """One page's answers, as the model gave them. `unclear` holds paths within this page's own form."""

    page: int
    form: dict[str, Any]
    unclear: frozenset[str] = frozenset()
    kind: Any = None  # as the model said it
    continues: Any = None  # whether this page goes on from the one before


@dataclass
class Merged:
    values: dict[str, Any] = field(default_factory=dict)
    confidences: dict[str, float] = field(default_factory=dict)
    warnings: list[dict[str, Any]] = field(default_factory=list)


@dataclass(frozen=True)
class _Part:
    page: int
    values: dict[str, Any]
    prefix: str  # where `values` sits in the page's own form, to look up its unclear paths
    unclear: frozenset[str]


def warning(kind: str, pages: list[int], path: str | None = None) -> dict[str, Any]:
    return {"type": kind, "pages": pages, "field": path}


def is_blank(value: Any) -> bool:
    return value is None or value == [] or value == {} or (isinstance(value, str) and not value.strip())


def _normal(value: Any) -> Any:
    return " ".join(value.casefold().split()) if isinstance(value, str) else value


def _agree(a: Any, b: Any) -> bool:
    return isinstance(a, bool) == isinstance(b, bool) and _normal(a) == _normal(b)


def _row_key(row: dict[str, Any]) -> str:
    return json.dumps({k: _normal(v) for k, v in row.items()}, sort_keys=True, ensure_ascii=False)


def _join(prefix: str, key: str) -> str:
    return f"{prefix}.{key}" if prefix else key


def _merge_scalar(key: str, path: str, parts: list[_Part], out: Merged) -> None:
    answers = [(p, p.values.get(key)) for p in parts]
    answers = [(p, v) for p, v in answers if not is_blank(v) and not isinstance(v, (dict, list))]
    if not answers:
        return
    first, value = answers[0]
    differing = [p.page for p, v in answers[1:] if not _agree(value, v)]
    if differing:
        out.warnings.append(warning(PAGES_DIFFER, [first.page, *differing], path))
    unsure = _join(first.prefix, key) in first.unclear or (isinstance(value, str) and "[?]" in value)
    out.values[key] = value
    out.confidences[path] = UNCLEAR if differing or unsure else CLEAR


def _merge_rows(f: GroupField, path: str, parts: list[_Part], out: Merged) -> None:
    rows: list[dict[str, Any]] = []
    seen: set[str] = set()
    for part in parts:
        raw = part.values.get(f.key)
        on_this_page: set[str] = set()
        for i, item in enumerate(raw if isinstance(raw, list) else []):
            if not isinstance(item, dict):
                continue
            source = _Part(part.page, item, f"{_join(part.prefix, f.key)}[{i}]", part.unclear)
            row = _merge_fields(f.fields, [source], f"{path}[{len(rows)}]")
            if not row.values:
                continue
            key = _row_key(row.values)
            on_this_page.add(key)
            if key in seen:
                continue  # an earlier page has exactly this row; twice on one page means it is written twice
            rows.append(row.values)
            out.confidences.update(row.confidences)
            out.warnings.extend(row.warnings)
        seen |= on_this_page
    if rows:
        out.values[f.key] = rows


def _merge_fields(fields: list, parts: list[_Part], prefix: str) -> Merged:
    out = Merged()
    for f in fields:
        if f.source is not None:
            continue
        path = _join(prefix, f.key)
        if not isinstance(f, GroupField):
            _merge_scalar(f.key, path, parts, out)
        elif f.repeat:
            _merge_rows(f, path, parts, out)
        else:
            inner = [
                _Part(p.page, p.values[f.key], _join(p.prefix, f.key), p.unclear) for p in parts if isinstance(p.values.get(f.key), dict)
            ]
            group = _merge_fields(f.fields, inner, path)
            if group.values:
                out.values[f.key] = group.values
                out.confidences.update(group.confidences)
                out.warnings.extend(group.warnings)
    return out


def merge_pages(fields: list, pages: list[PageForm]) -> Merged:
    """One form from the pages' forms, in page order. Keys the form does not have are dropped."""
    return _merge_fields(fields, [_Part(p.page, p.form, "", p.unclear) for p in pages], "")


def blank_fields(fields: list, values: dict[str, Any]) -> list:
    """The top-level questions no page answered."""
    return [f for f in fields if f.source is None and is_blank(values.get(f.key))]


def fill_gaps(fields: list, merged: Merged, found: dict[str, Any]) -> None:
    """Add answers from the second look at the text. Only blanks are filled, and all of it is marked to be checked."""
    extra = merge_pages(blank_fields(fields, merged.values), [PageForm(0, found)])
    merged.values.update(extra.values)
    merged.confidences.update({path: UNCLEAR for path in extra.confidences})
