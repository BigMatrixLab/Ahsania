import type { Role, Status } from "../api/types";
import { isEmptyValue } from "./fieldPaths";

/** Mirrors capture.workflow.rules.can_edit on the server. */
export function canEdit(role: Role, status: Status): boolean {
  return role === "doctor" && status === "draft";
}

export type UiAction = "submit" | "approve" | "return" | "reopen" | "fill_by_hand" | "read_again";

export function availableActions(role: Role, status: Status): UiAction[] {
  if (role === "doctor" && status === "draft") return ["submit"];
  if (role === "doctor" && status === "processing") return ["fill_by_hand"];
  if (role === "admin" && status === "pending_admin") return ["approve", "return"];
  if (role === "admin" && status === "approved") return ["reopen"];
  return [];
}

function isBlankDeep(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(isBlankDeep);
  if (value && typeof value === "object") return Object.values(value).every(isBlankDeep);
  return isEmptyValue(value);
}

/** Mirrors the server: a photo that was not read, or could not be read, can be read while the form is still empty. */
export function canReadAgain(role: Role, r: { status: Status; extraction_status: string }, values: Record<string, unknown>): boolean {
  const unread = r.extraction_status === "failed" || r.extraction_status === "skipped";
  return role === "doctor" && r.status === "draft" && unread && isBlankDeep(values);
}

/** Mirrors capture.workflow.rules.can_delete: a doctor's own capture, until it has gone to the admin once. */
export function canDelete(
  me: { id: number; role: Role },
  r: { created_by_id: number; status: Status; sent_to_admin: boolean },
): boolean {
  return me.role === "doctor" && r.created_by_id === me.id && (r.status === "processing" || r.status === "draft") && !r.sent_to_admin;
}
