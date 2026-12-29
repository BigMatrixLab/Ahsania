import { useQueryClient } from "@tanstack/react-query";
import { Check, CloudOff, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { ApiError, api, json } from "../api/client";
import { useRecord } from "../api/hooks";
import type { EmrFill, RecordDetail } from "../api/types";
import { useCurrentUser } from "../auth/RequireAuth";
import { revealField, useDesk, useSaver } from "../review/desk";
import { documentLabel } from "../review/group";
import { Notice } from "../ui/Notice";
import { ListSkeleton } from "../ui/Skeleton";
import { StatusBadge } from "../ui/StatusBadge";
import { secondaryButton } from "../ui/styles";
import { sameValues } from "./fieldPaths";
import { FormRenderer } from "./FormRenderer";
import { withDerived } from "./hospital";
import { HospitalSync } from "./HospitalSync";
import { availableActions, canEdit, canReadAgain, type UiAction } from "./permissions";
import { ReadingWarnings } from "./ReadingWarnings";
import { useAutosave, type SaveState } from "./useAutosave";

/** The server's 409 for a stale row_version. Any other 409 carries its own reason, which is shown as it is. */
const CONFLICT = "Someone else changed this record — reload";

/** Readers that go page by page say how far they are; the others only that they are busy. */
function readingText(pagesRead: number, pages: number): string {
  if (pagesRead === 0 || pages < 2) return "Reading this document…";
  return pagesRead < pages ? `Reading page ${pagesRead + 1} of ${pages}…` : "All pages read. Putting the form together…";
}

/** What happened when the photo's blanks were filled from the hospital system. */
function EmrNotice({ emr }: { emr: EmrFill }) {
  if (emr.status === "unavailable") return <Notice tone="warn">The hospital system could not be reached, so blanks were not filled from it. Type what is missing.</Notice>;
  if (emr.status === "not_at_hospital") return <Notice tone="warn">This patient ID is not in the hospital system, so no blanks were filled from it.</Notice>;
  if (emr.status === "nothing_to_fill") return <Notice tone="info">The hospital system had nothing to add to this prescription.</Notice>;
  return (
    <Notice tone={emr.differs > 0 ? "warn" : "ok"}>
      {emr.filled} blank {emr.filled === 1 ? "answer was" : "answers were"} filled from the hospital system and marked “From hospital record”.
      {emr.differs > 0 && ` ${emr.differs} ${emr.differs === 1 ? "answer differs" : "answers differ"} from the hospital's: the prescription's value is kept and marked, so you can decide.`}
    </Notice>
  );
}

/** One document's own form, on the patient screen. Approval happens for the whole patient. */
export function EmbeddedRecord({ id }: { id: string }) {
  const record = useRecord(id);
  if (record.isPending) return <ListSkeleton />;
  if (record.isError) return <Notice tone="error">{record.error.message}</Notice>;
  return <RecordView key={record.data.id} record={record.data} />;
}

function RecordView({ record: r }: { record: RecordDetail }) {
  const me = useCurrentUser();
  const desk = useDesk();
  const queryClient = useQueryClient();
  const [values, setValues] = useState(r.values);
  const [syncedVersion, setSyncedVersion] = useState(r.row_version);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);

  // Always the newest answers and the newest server copy, for saves that finish after a re-render.
  const latest = useRef(r);
  if (r.row_version >= latest.current.row_version) latest.current = r;
  const onScreen = useRef(values);
  onScreen.current = values;
  const ownVersion = useRef(r.row_version);

  // When someone else changed the server copy, show their values. Never after our own save.
  if (syncedVersion !== r.row_version) {
    setSyncedVersion(r.row_version);
    if (ownVersion.current !== r.row_version) setValues(r.values);
  }

  const editable = canEdit(me.role, r.status);
  const isDirty = () => !sameValues(onScreen.current, latest.current.values);
  const actions = availableActions(me.role, r.status);
  const errors = Object.fromEntries(r.errors.map((e) => [e.path, e.message]));
  const lastReturn = r.status === "draft" ? [...r.events].reverse().find((e) => e.action === "return" || e.action === "reopen") : undefined;
  const fields = r.template.definition.fields;
  const isHospital = Boolean(r.template.definition.hospital);

  function store(updated: RecordDetail) {
    latest.current = updated;
    desk?.savers.own.set(updated.id, updated.row_version);
    queryClient.setQueryData(["record", updated.id], updated);
    void queryClient.invalidateQueries({ queryKey: ["records"] });
    void queryClient.invalidateQueries({ queryKey: ["patients"] });
  }

  function failed(e: unknown, fallback: string) {
    if (e instanceof ApiError && e.status === 409 && e.message === CONFLICT) setConflict(true);
    else setMessage(e instanceof Error ? e.message : fallback);
  }

  async function saveNow(): Promise<boolean> {
    try {
      const updated = await api<RecordDetail>(`/records/${r.id}/values`, {
        method: "PATCH",
        body: json({ row_version: latest.current.row_version, values: onScreen.current }),
      });
      ownVersion.current = updated.row_version;
      store(updated);
      return true;
    } catch (e) {
      if (e instanceof ApiError) failed(e, "Save failed");
      return false;
    }
  }

  const { state: saveState, flush } = useAutosave({ isDirty, save: saveNow, enabled: editable && !conflict, watch: values });
  const saver = useSaver(async () => !editable || (!conflict && (await flush()) && (await flush())));

  const finalSave = useRef(() => {});
  finalSave.current = () => {
    if (editable && !conflict && isDirty() && !saver.gone(r.id)) saver.leave(flush());
  };
  useEffect(() => () => finalSave.current(), []);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (isDirty()) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const target = desk?.target;
  useEffect(() => {
    if (desk && target?.recordId === r.id && target.path && desk.savers.take(target)) revealField(target.path);
  }, [desk, target, r.id]);

  async function run(action: UiAction) {
    setBusy(true);
    setMessage(null);
    try {
      if (editable && !(await flush())) return;
      store(await api<RecordDetail>(`/records/${r.id}/transition`, { method: "POST", body: json({ action, comment: null, row_version: latest.current.row_version }) }));
    } catch (e) {
      failed(e, "Action failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold text-ink-900">
          {documentLabel(r)} <StatusBadge status={r.status} />
        </h2>
        <span className="text-xs text-ink-600">
          {r.template.kind === "form" ? "Started" : "Uploaded"} by {r.created_by_name}
        </span>
        {editable && <SaveStatus state={saveState} dirty={!sameValues(values, r.values)} />}
      </div>
      {message && <Notice tone="error">{message}</Notice>}
      {r.duplicate_of.length > 0 && (
        <Notice tone="warn">
          This looks already uploaded for this patient:
          {r.duplicate_of.map((d, i) => (
            <Link key={d} to={`?doc=${d}&view=document`} className="ml-2 font-medium underline">
              {r.duplicate_of.length > 1 ? `other copy ${i + 1}` : "show the other copy"}
            </Link>
          ))}
        </Notice>
      )}
      {r.status === "processing" && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-ink-200 bg-white p-3.5 text-sm text-ink-800">
          <Loader2 aria-hidden="true" className="size-5 animate-spin text-brand-700 motion-reduce:animate-none" />
          <span role="status" className="flex-1">
            {readingText(r.pages_read ?? 0, r.files.filter((f) => f.kind === "page").length)}
          </span>
          {actions.includes("fill_by_hand") && (
            <button type="button" disabled={busy} onClick={() => void run("fill_by_hand")} className={secondaryButton}>
              Fill by hand now
            </button>
          )}
        </div>
      )}
      {r.status === "draft" && r.extraction_status === "skipped" && (
        <Notice tone="warn">
          This photo was not read, so the form is empty.
          {canReadAgain(me.role, r, values) ? (
            <button type="button" disabled={busy} onClick={() => void run("read_again")} className={`${secondaryButton} ml-2`}>
              Read the photo
            </button>
          ) : (
            " Fill it in by hand."
          )}
        </Notice>
      )}
      {r.status === "draft" && r.extraction_status === "failed" && (
        <Notice tone="warn">
          This document could not be read. Fill the form in by hand
          {canReadAgain(me.role, r, values) ? (
            <>
              , or try once more.
              <button type="button" disabled={busy} onClick={() => void run("read_again")} className={`${secondaryButton} ml-2`}>
                Read again
              </button>
            </>
          ) : (
            "."
          )}
        </Notice>
      )}
      {(r.status === "draft" || r.status === "pending_admin") && <ReadingWarnings warnings={r.extraction?.warnings ?? []} fields={fields} onGoTo={revealField} />}
      {r.status === "draft" && r.extraction && <p className="text-sm text-ink-700">Filled in from the photo. Check the amber fields, and tap any field to see where it was read.</p>}
      {r.status === "draft" && r.extraction?.emr && <EmrNotice emr={r.extraction.emr} />}
      {isHospital && r.status === "approved" && <HospitalSync record={r} canAct={me.role === "admin"} onDone={store} />}
      {conflict && (
        <Notice tone="error">
          {CONFLICT}
          <button
            type="button"
            className={`${secondaryButton} ml-2`}
            onClick={() => {
              setConflict(false);
              ownVersion.current = -1;
              void queryClient.invalidateQueries({ queryKey: ["record", r.id] });
            }}
          >
            Reload
          </button>
        </Notice>
      )}
      <FormRenderer
        fields={fields}
        values={values}
        onChange={isHospital ? (v) => setValues(withDerived(v)) : setValues}
        errors={errors}
        readOnly={!editable}
        flags={lastReturn?.field_flags ?? {}}
        extraction={r.extraction}
        onFieldFocus={(_, ai) => desk?.onMarks(ai?.sources ?? [])}
        showRequired={Boolean(desk?.showRequired)}
        pages={r.files}
        hospital={r.hospital_snapshot}
      />
    </div>
  );
}

function SaveStatus({ state, dirty }: { state: SaveState; dirty: boolean }) {
  if (state === "error") {
    return (
      <span className="ml-auto inline-flex items-center gap-1.5 text-xs font-medium text-amber-800">
        <CloudOff aria-hidden="true" className="size-3.5" />
        Not saved yet, check the connection
      </span>
    );
  }
  if (dirty || state === "saving") return <span className="ml-auto text-xs text-ink-700">Saving…</span>;
  if (state !== "saved") return null;
  return (
    <span className="ml-auto inline-flex items-center gap-1.5 text-xs text-brand-800">
      <Check aria-hidden="true" className="size-3.5" />
      Saved
    </span>
  );
}
