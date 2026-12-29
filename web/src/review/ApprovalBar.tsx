import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, api, json } from "../api/client";
import type { PatientAction, PatientDetail, RecordDetail, RecordSummary, Status } from "../api/types";
import { useCurrentUser } from "../auth/RequireAuth";
import { labelOfPath } from "../records/fieldPaths";
import { hospitalChanges } from "../records/hospital";
import { ApproveChanges } from "../records/HospitalSync";
import { inputClass, primaryButton, quietButton, secondaryButton } from "../ui/styles";
import type { Savers } from "./desk";
import { CHART_FORMS, documentLabel, plural } from "./group";

/** Mirrors the server: the records each action moves. */
const ACTS_ON: Record<PatientAction, Status> = { submit: "draft", approve: "pending_admin", return: "pending_admin", reopen: "approved" };
const DONE: Record<PatientAction, string> = { submit: "Sent to the admin", approve: "Approved", return: "Sent back to the doctor", reopen: "Reopened" };
const CHANGED = "This patient's records changed since you opened them. Nothing was applied. Check them and try again.";

interface Problem {
  record: RecordDetail;
  path: string;
  label: string;
}

interface Confirming {
  action: "submit" | "approve";
  versions: Record<string, number>;
  corrections: ReturnType<typeof hospitalChanges>["corrections"];
  newCount: number;
}

function problemsOf(records: RecordDetail[]): Problem[] {
  return records.flatMap((record) => {
    const fields = record.template.definition.fields;
    return [
      ...(record.extraction?.conflicts ?? []).map((c) => ({ record, path: c.field, label: `${labelOfPath(fields, c.field)} (conflict)` })),
      ...record.errors.map((e) => ({ record, path: e.path, label: `${labelOfPath(fields, e.path)}${e.message === "required" ? "" : ` (${e.message})`}` })),
    ];
  });
}

function scope(records: RecordSummary[]): string {
  const forms = records.filter((r) => CHART_FORMS.has(r.template_key)).length;
  const documents = records.length - forms;
  return [forms ? plural(forms, "form") : null, documents ? plural(documents, "document") : null].filter(Boolean).join(" and ");
}

/** One decision for the whole patient. */
export function ApprovalBar({
  patient,
  savers,
  onJump,
  onTried,
}: {
  patient: PatientDetail;
  savers: Savers;
  onJump: (record: RecordSummary, path: string) => void;
  onTried: () => void;
}) {
  const me = useCurrentUser();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [dialog, setDialog] = useState<"return" | "reopen" | null>(null);
  const [comment, setComment] = useState("");
  const [confirming, setConfirming] = useState<Confirming | null>(null);

  const of = (action: PatientAction) => patient.records.filter((r) => r.status === ACTS_ON[action]);
  const reading = patient.records.some((r) => r.status === "processing");
  const drafts = of("submit");
  const pending = of("approve");
  const approved = of("reopen");

  const refresh = () =>
    Promise.all(["patients", "records", "record"].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));

  async function attempt(work: () => Promise<void>) {
    setBusy(true);
    setMessage(null);
    setProblems([]);
    try {
      await work();
    } catch (e) {
      setConfirming(null);
      setMessage(e instanceof ApiError && e.status === 409 ? CHANGED : e instanceof Error ? e.message : "Action failed");
      if (e instanceof ApiError) await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function apply(action: PatientAction, versions: Record<string, number>, note?: string) {
    await api<RecordSummary[]>(`/patients/${encodeURIComponent(patient.reg_no)}/transition`, {
      method: "POST",
      body: json({ action, comment: note ?? null, versions }),
    });
    savers.own.clear();
    setDialog(null);
    setComment("");
    setConfirming(null);
    setMessage(DONE[action]);
    await refresh();
  }

  /** The versions on screen, moved on only by this screen's own saves. */
  function seen(action: PatientAction): Record<string, number> {
    return Object.fromEntries(of(action).map((r) => [r.id, Math.max(r.row_version ?? 0, savers.own.get(r.id) ?? 0)]));
  }

  function forward(action: "submit" | "approve") {
    const shown = seen(action);
    if (action === "submit") onTried();
    void attempt(async () => {
      if (!(await savers.flush())) {
        setMessage("Your answers could not be saved. Check the connection and try again.");
        return;
      }
      const now = await api<PatientDetail>(`/patients/${encodeURIComponent(patient.reg_no)}`);
      const eligible = now.records.filter((r) => r.status === ACTS_ON[action]);
      const versions: Record<string, number> = {};
      for (const r of eligible) {
        const expected = Math.max(shown[r.id] ?? 0, savers.own.get(r.id) ?? 0);
        if (expected !== r.row_version) throw new ApiError(409, CHANGED);
        versions[r.id] = expected;
      }
      if (Object.keys(shown).some((id) => !(id in versions)) || eligible.length === 0) throw new ApiError(409, CHANGED);
      const details = await Promise.all(eligible.map((r) => api<RecordDetail>(`/records/${r.id}`)));
      for (const d of details) {
        if (d.row_version !== versions[d.id]) throw new ApiError(409, CHANGED);
        queryClient.setQueryData(["record", d.id], d);
      }
      const found = action === "submit" ? problemsOf(details) : [];
      if (found.length > 0) {
        queryClient.setQueryData(["patients", patient.reg_no], now);
        setProblems(found);
        return;
      }
      const changes = details.filter((d) => d.template.definition.hospital).map((d) => hospitalChanges(d.hospital_snapshot, d.values, d.template.definition.fields));
      const corrections = changes.flatMap((c, i) => c.corrections.map((x) => ({ ...x, key: `${i}.${x.key}` })));
      if (corrections.length > 0) setConfirming({ action, versions, corrections, newCount: changes.reduce((sum, c) => sum + c.newCount, 0) });
      else await apply(action, versions);
    });
  }

  const doctor = me.role === "doctor";
  const acting = doctor ? drafts : pending.length > 0 ? pending : approved;
  if (patient.records.length === 0) return null;
  const grouped = [...new Set(problems.map((p) => p.record))];

  return (
    <section aria-label="Approval" className="sticky bottom-0 z-20 -mx-3 space-y-3 border-t border-ink-300 bg-white/95 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 shadow-bar backdrop-blur md:mx-0 md:rounded-md md:border md:px-4 md:py-3">
      {message && (
        <p role="status" className="text-sm font-medium text-ink-900">
          {message}
        </p>
      )}
      {grouped.length > 0 && (
        <div className="max-h-[30dvh] space-y-1.5 overflow-auto rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
          <p className="font-semibold">Still needed before sending:</p>
          {grouped.map((record) => (
            <p key={record.id}>
              <span className="font-medium">{documentLabel(record)}: </span>
              {problems
                .filter((p) => p.record === record)
                .map((p, i) => (
                  <span key={`${p.path}-${i}`}>
                    {i > 0 && ", "}
                    <button type="button" onClick={() => onJump(record, p.path)} className="font-semibold text-brand-800 underline underline-offset-2">
                      {p.label}
                    </button>
                  </span>
                ))}
            </p>
          ))}
        </div>
      )}
      {dialog && (
        <div className="space-y-2">
          <label className="block text-sm font-medium text-ink-800">
            {dialog === "return" ? "What needs fixing?" : "Reason for reopening"}
            <textarea autoFocus value={comment} onChange={(e) => setComment(e.target.value)} rows={3} className={inputClass} />
          </label>
          <div className="flex gap-2">
            <button type="button" disabled={busy || !comment.trim()} onClick={() => void attempt(() => apply(dialog, seen(dialog), comment))} className={primaryButton}>
              Confirm
            </button>
            <button type="button" onClick={() => setDialog(null)} className={quietButton}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {confirming && (
        <div className="max-h-[50dvh] overflow-auto">
          <ApproveChanges
            corrections={confirming.corrections}
            newCount={confirming.newCount}
            confirmLabel={confirming.action === "submit" ? "Yes, send to admin" : "Yes, approve"}
            busy={busy}
            onConfirm={() => void attempt(() => apply(confirming.action, confirming.versions))}
            onCancel={() => setConfirming(null)}
          />
        </div>
      )}
      {!dialog && !confirming && (
        <div className="flex flex-wrap items-center gap-2">
          {doctor && (drafts.length > 0 || reading) && (
            <button type="button" disabled={busy || reading} onClick={() => forward("submit")} className={primaryButton}>
              Approve and send to admin
            </button>
          )}
          {!doctor && pending.length > 0 && (
            <>
              <button type="button" disabled={busy} onClick={() => forward("approve")} className={primaryButton}>
                Approve
              </button>
              <button type="button" disabled={busy} onClick={() => setDialog("return")} className={secondaryButton}>
                Send back…
              </button>
            </>
          )}
          {!doctor && pending.length === 0 && approved.length > 0 && (
            <button type="button" disabled={busy} onClick={() => setDialog("reopen")} className={secondaryButton}>
              Reopen…
            </button>
          )}
          <span className="text-xs text-ink-600">
            {doctor && reading
              ? "Wait until the documents have been read."
              : acting.length > 0
                ? `Applies to this patient's ${scope(acting)}.`
                : doctor
                  ? pending.length > 0
                    ? "With the admin for review."
                    : "Everything for this patient is approved."
                  : "Nothing is waiting for you. This is with the doctor."}
          </span>
        </div>
      )}
    </section>
  );
}
