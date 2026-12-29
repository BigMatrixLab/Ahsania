import type { RecordSummary } from "../api/types";

export const CHART_FORMS = new Set(["import_patient", "treatment", "toxicity_outcome", "new_patient_lung"]);

export interface PatientGroup {
  regNo: string;
  records: RecordSummary[];
  documents: RecordSummary[];
  processing: number;
  conflicts: number;
  updatedAt: string;
}

export const conflictCount = (rows: RecordSummary[]) => rows.reduce((sum, row) => sum + (row.conflict_count ?? 0), 0);
export const conflictLabel = (n: number) => `${n} ${n === 1 ? "conflict" : "conflicts"}`;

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
        processing: sorted.filter((row) => row.status === "processing").length,
        conflicts: conflictCount(sorted),
        updatedAt: sorted[0]?.updated_at ?? "",
      };
    })
    .sort((a, b) => Number(b.processing > 0) - Number(a.processing > 0) || b.updatedAt.localeCompare(a.updatedAt));
}
