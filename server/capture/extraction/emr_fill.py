"""Fill what a photo left blank from the hospital system's record of the same patient (EMR).

The photo is read first. A field the AI left blank takes the hospital's value, marked "from hospital". A field both
have, with different values, keeps what the photo says and is marked "please check", with the hospital's value beside
it, so the doctor decides. Nothing here changes a value the AI found. Only the form's own questions are taken (a name or
any other key the hospital sends is dropped), and a hospital value of the wrong type is ignored, never bent to fit.

Pure functions on plain dicts, so they run anywhere: no database, no network.
"""

from typing import Any

# Which hospital form holds the answers for a photographed form. Shared questions have the same keys on both.
EMR_FORM_FOR = {"prescription": "import_patient"}


def _empty(value: Any) -> bool:
    return value is None or value == [] or (isinstance(value, str) and not value.strip())


def _same(a: Any, b: Any) -> bool:
    return isinstance(a, bool) == isinstance(b, bool) and a == b


def fits(field: Any, value: Any) -> bool:
    """Is `value` an acceptable answer to this scalar field? (Range and date-in-future checks stay with validation.)"""
    kind = field.type
    if kind == "boolean":
        return isinstance(value, bool)
    if kind == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool) and value == value and abs(value) != float("inf")
    if kind == "text":
        return isinstance(value, str) and bool(value.strip())
    if kind == "date":
        return isinstance(value, str) and len(value) == 10 and value[4] == "-" and value[7] == "-" and value.replace("-", "").isdigit()
    if kind == "enum":
        return value in [o.value for o in field.options]
    return False  # groups are never filled from the hospital


def _shown(field: Any, values: dict[str, Any]) -> bool:
    """Is the question visible given the answers so far (its show_if)?"""
    condition = getattr(field, "show_if", None)
    return condition is None or values.get(condition.key) in condition.values


def merge_emr(fields: list, values: dict[str, Any], emr_values: dict[str, Any]) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    """Return (new values, notes). notes[key] is {"origin": "hospital"} for a filled blank, or {"hospital_value": v} for a difference."""
    merged = dict(values)
    notes: dict[str, dict[str, Any]] = {}
    scalars = [f for f in fields if f.type != "group" and getattr(f, "source", None) is None]
    # Two passes, so an answer that depends on another (tobacco type on smoking status) sees that one filled first.
    for _ in range(2):
        for f in scalars:
            hospital = emr_values.get(f.key)
            if _empty(hospital) or not fits(f, hospital) or f.key in notes or not _shown(f, merged):
                continue
            current = merged.get(f.key)
            if _empty(current):
                merged[f.key] = hospital
                notes[f.key] = {"origin": "hospital"}
            elif not _same(current, hospital):
                notes[f.key] = {"hospital_value": hospital}
    return merged, notes
