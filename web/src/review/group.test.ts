import { describe, expect, it } from "vitest";
import type { RecordSummary } from "../api/types";
import { documentLabel, groupPatients, patientLink, patientStatus } from "./group";

function row(id: string, reg: string, key: string, status: RecordSummary["status"], updated: string): RecordSummary {
  return {
    id,
    reg_no: reg,
    template_key: key,
    template_title: key,
    template_version: 1,
    status,
    extraction_status: status === "processing" ? "pending" : "done",
    document_date: null,
    created_by_id: 1,
    created_by_name: "Demo Doctor",
    created_at: updated,
    updated_at: updated,
    last_event: null,
    ai_amber: 0,
    ai_red: 0,
    sent_to_admin: false,
  };
}

describe("groupPatients", () => {
  it("puts a patient still being read above earlier uploads", () => {
    const groups = groupPatients([
      row("1", "RC1", "radiology_report", "draft", "2026-12-01T10:00:00Z"),
      row("2", "RC2", "prescription", "processing", "2026-12-02T10:00:00Z"),
      row("3", "RC2", "import_patient", "draft", "2026-12-02T10:01:00Z"),
    ]);
    expect(groups.map((group) => group.regNo)).toEqual(["RC2", "RC1"]);
    expect(groups[0].processing).toBe(1);
    expect(groups[0].documents.map((record) => record.id)).toEqual(["2"]);
  });

  it("adds up a patient's conflicts", () => {
    const at = "2026-12-01T10:00:00Z";
    const [group] = groupPatients([
      row("1", "RC1", "patient_documents", "draft", at),
      { ...row("2", "RC1", "import_patient", "draft", at), conflict_count: 2 },
      { ...row("3", "RC1", "treatment", "draft", at), conflict_count: 1 },
    ]);
    expect(group.conflicts).toBe(3);
  });
});

describe("one status per patient", () => {
  const at = "2026-12-01T10:00:00Z";
  const of = (...all: RecordSummary["status"][]) => patientStatus(all.map((s, i) => row(String(i), "RC1", "treatment", s, at)));
  it("takes the least finished", () => {
    expect(of("approved", "draft", "processing")).toBe("processing");
    expect(of("pending_admin", "draft")).toBe("draft");
    expect(of("approved", "pending_admin")).toBe("pending_admin");
    expect(of("approved")).toBe("approved");
  });
  it("names documents and keeps retired forms with them", () => {
    const doc = { ...row("1", "RC1", "patient_documents", "draft", at), document_kind: "prescription", document_date: "2026-10-12" };
    expect(documentLabel(doc)).toBe("Prescription \u00b7 12 Oct 2026");
    expect(patientLink("RC1", doc)).toBe("/patients/RC1?doc=1");
    const old = row("2", "RC1", "new_patient_lung", "draft", at);
    expect(groupPatients([old])[0].documents).toHaveLength(1);
    expect(patientLink("RC1", row("3", "RC1", "treatment", "draft", at))).toBe("/patients/RC1?form=3");
  });
});
