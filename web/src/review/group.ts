import type { RecordSummary, Status } from "../api/types";
import { dateLabel } from "../ui/time";

/** The forms shown as tabs on the patient screen. Anything else is listed with the documents. */
export const FORM_NAMES: Record<string, string> = { import_patient: "Baseline", treatment: "Treatment", toxicity_outcome: "Follow-up" };
export const CHART_FORMS = new Set(Object.keys(FORM_NAMES));

const ORDER: Status[] = ["processing", "draft", "pending_admin", "approved"];

export interface PatientGroup {
  regNo: string;
  records: RecordSummary[];
  documents: RecordSummary[];
  forms: string[];
  status: Status;
  sentBack: boolean;
  processing: number;
  conflicts: number;
  updatedAt: string;
}

export const conflictCount = (rows: RecordSummary[]) => rows.reduce((sum, row) => sum + (row.conflict_count ?? 0), 0);
export const conflictLabel = (n: number) => `${n} ${n === 1 ? "conflict" : "conflicts"}`;
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** One status for the whole patient: the least finished of its records. */
export const patientStatus = (rows: RecordSummary[]): Status => ORDER.find((s) => rows.some((r) => r.status === s)) ?? "draft";

export function documentName(r: RecordSummary): string {
  if (FORM_NAMES[r.template_key]) return FORM_NAMES[r.template_key];
  if (r.template_key !== "patient_documents") return r.template_title;
  const kind = r.document_kind && r.document_kind !== "other" ? r.document_kind : "document";
  return kind[0].toUpperCase() + kind.slice(1);
}

export const documentLabel = (r: RecordSummary) => [documentName(r), r.document_date ? dateLabel(r.document_date) : null].filter(Boolean).join(" · ");

/** Where a record opens on the patient screen. */
export function patientLink(regNo: string, record?: Pick<RecordSummary, "id" | "template_key">): string {
  const base = `/patients/${encodeURIComponent(regNo)}`;
  if (!record) return base;
  if (CHART_FORMS.has(record.template_key)) return `${base}?form=${record.id}`;
  return `${base}?doc=${record.id}${record.template_key === "patient_documents" ? "" : "&view=document"}`;
}

/** Patients for the review list: those still being read first, then the most recently updated. */
export function groupPatients(records: RecordSummary[]): PatientGroup[] {
  const byPatient = new Map<string, RecordSummary[]>();
  for (const record of records) {
    const list = byPatient.get(record.reg_no) ?? [];
    list.push(record);
    byPatient.set(record.reg_no, list);
  }
  return [...byPatient.entries()]
    .map(([regNo, rows]) => {
      const sorted = [...rows].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      return {
        regNo,
        records: sorted,
        documents: sorted.filter((row) => !CHART_FORMS.has(row.template_key)),
        forms: Object.keys(FORM_NAMES).filter((key) => sorted.some((row) => row.template_key === key)).map((key) => FORM_NAMES[key]),
        status: patientStatus(sorted),
        sentBack: sorted.some((row) => row.status === "draft" && row.sent_to_admin),
        processing: sorted.filter((row) => row.status === "processing").length,
        conflicts: conflictCount(sorted),
        updatedAt: sorted[0]?.updated_at ?? "",
      };
    })
    .sort((a, b) => Number(b.processing > 0) - Number(a.processing > 0) || b.updatedAt.localeCompare(a.updatedAt));
}
