import { useQueries, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, FileUp, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { api } from "../api/client";
import { needsPolling, usePacsPull, usePatient, useRecord } from "../api/hooks";
import type { EventOut, PatientDetail, RecordDetail, RecordSummary, SourceBox } from "../api/types";
import { useCurrentUser } from "../auth/RequireAuth";
import { UPLOAD_TEMPLATE } from "../capture/bulk";
import { PatientRecordTable } from "../patients/PatientRecordTable";
import { NEW_PATIENT_FORM, profileLine } from "../patients/summary";
import { DeleteButton } from "../records/DeleteButton";
import { historyLines } from "../records/history";
import { HospitalSync } from "../records/HospitalSync";
import { PageViewer } from "../records/PageViewer";
import { canDelete } from "../records/permissions";
import { EmbeddedRecord } from "../records/RecordPage";
import { Notice } from "../ui/Notice";
import { PageHeader } from "../ui/PageHeader";
import { ListSkeleton } from "../ui/Skeleton";
import { StatusBadge } from "../ui/StatusBadge";
import { panel, panelHeader, panelTitle, primaryButton } from "../ui/styles";
import { dateTimeLabel } from "../ui/time";
import { ApprovalBar } from "./ApprovalBar";
import { DeskContext, Savers, type Desk, type Target } from "./desk";
import { CHART_FORMS, documentLabel, patientStatus, plural } from "./group";

type View = "chart" | "document";

function useDetails(ids: string[]): RecordDetail[] {
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: ["record", id],
      queryFn: () => api<RecordDetail>(`/records/${id}`),
      refetchInterval: (query: { state: { data?: RecordDetail } }) => (needsPolling(query.state.data) ? 1500 : false),
    })),
    combine: (results) => results.flatMap((result) => (result.data ? [result.data] : [])),
  });
}

/** The one screen for a patient: uploaded pages on the left, the forms on the right, one approval for all. */
export default function ReviewDeskPage() {
  const { regNo = "" } = useParams();
  return <PatientDesk key={regNo} regNo={regNo} />;
}

function PatientDesk({ regNo }: { regNo: string }) {
  const me = useCurrentUser();
  const location = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const patient = usePatient(regNo);
  const queryClient = useQueryClient();
  const pagesRef = useRef<HTMLElement>(null);
  const [savers] = useState(() => new Savers());
  const [target, setTarget] = useState<Target | null>(null);
  const [showRequired, setShowRequired] = useState(false);
  const [marks, setMarks] = useState<{ id: string; boxes: SourceBox[] } | null>(null);
  const [back] = useState(() => (location.state as { back?: { to: string; label: string } } | null)?.back ?? { to: "/patients", label: "All patients" });

  const records = patient.data?.records ?? [];
  const documents = records.filter((record) => !CHART_FORMS.has(record.template_key));
  const wanted = params.get("doc");
  const selected = documents.find((record) => record.id === wanted) ?? documents.find((record) => record.status === "processing") ?? documents[0];
  const view: View = params.get("view") === "document" && selected ? "document" : "chart";
  const reading = records.filter((record) => record.status === "processing").length;
  const baseline = records.find((record) => record.template_key === NEW_PATIENT_FORM);

  // The server saves a document and its chart answers together, so watching ends with the reading.
  const wasReading = useRef(0);
  useEffect(() => {
    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: ["records"] });
      void queryClient.invalidateQueries({ queryKey: ["record"] });
    };
    if (reading < wasReading.current) refresh();
    wasReading.current = reading;
    if (reading === 0) return;
    const timer = window.setInterval(() => {
      void queryClient.invalidateQueries({ queryKey: ["patients", regNo] });
      refresh();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [reading, queryClient, regNo]);

  // Keep the same document on screen when its reading ends.
  const selectedId = selected?.id;
  useEffect(() => {
    if (selectedId && !wanted) {
      setParams(
        (now) => {
          const next = new URLSearchParams(now);
          next.set("doc", selectedId);
          return next;
        },
        { replace: true },
      );
    }
  }, [selectedId, wanted, setParams]);

  const formParam = params.get("form");
  const linked = records.find((record) => record.id === formParam && CHART_FORMS.has(record.template_key));
  if (linked && !target) setTarget({ recordId: linked.id, formKey: linked.template_key, n: 0 });

  const show = (doc: string | undefined, next: View) =>
    setParams({ ...(doc ? { doc } : {}), ...(next === "document" ? { view: next } : {}) }, { replace: true });

  if (patient.isPending) return <ListSkeleton />;
  if (patient.isError) return <Notice tone="error">{patient.error.message}</Notice>;

  const desk: Desk = {
    savers,
    target,
    showRequired,
    onMarks: (boxes) => selected && setMarks({ id: selected.id, boxes }),
    onDeleted: (id) => {
      savers.deleted.add(id);
      const left = records.filter((record) => record.id !== id);
      if (left.length === 0) {
        navigate("/", { replace: true, state: { notice: "Deleted." } });
        return;
      }
      queryClient.setQueryData<PatientDetail>(["patients", regNo], (p) => p && { ...p, records: p.records.filter((record) => record.id !== id), record_count: left.length });
      if (id === selectedId) show(undefined, "chart");
    },
  };

  function jump(record: RecordSummary, path: string) {
    setTarget((t) => ({ recordId: record.id, formKey: record.template_key, path, n: (t?.n ?? 0) + 1 }));
    if (CHART_FORMS.has(record.template_key)) show(selectedId, "chart");
    else show(record.id, "document");
  }

  const profile = profileLine(patient.data.profile);

  return (
    <DeskContext.Provider value={desk}>
      <PageHeader
        back={back}
        title={patient.data.reg_no}
        titleAddon={records.length > 0 ? <StatusBadge status={patientStatus(records)} main /> : undefined}
        subtitle={profile || (selected ? "Compare the uploaded pages with the forms." : "No age, sex, histology or stage recorded yet.")}
        actions={
          me.role === "doctor" ? (
            <Link to={`/capture?patient=${encodeURIComponent(patient.data.reg_no)}`} className={primaryButton}>
              <FileUp aria-hidden="true" className="size-4" />
              {selected ? "Add more documents" : "Upload documents"}
            </Link>
          ) : undefined
        }
      />
      <div className="mb-3 space-y-2 empty:hidden">
        <AdminComment records={records} />
        {me.role === "doctor" && <PacsStatus regNo={patient.data.reg_no} />}
        <SyncNotices records={records} canAct={me.role === "admin"} />
      </div>
      <div className={selected ? "grid gap-4 md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]" : "mx-auto max-w-6xl"}>
        {selected && (
          <section ref={pagesRef} className="min-w-0 space-y-3 md:sticky md:top-16 md:max-h-[calc(100dvh-5.5rem)] md:self-start md:overflow-auto">
            <label className="block text-sm font-medium text-ink-800">
              Document ({documents.length})
              <select
                className="mt-1 block min-h-10 w-full rounded border border-ink-300 bg-white px-2 text-sm"
                value={selected.id}
                onChange={(event) => {
                  const next = documents.find((record) => record.id === event.target.value);
                  show(event.target.value, next && next.template_key !== UPLOAD_TEMPLATE ? "document" : view);
                }}
              >
                {documents.map((record, i) => (
                  <option key={record.id} value={record.id}>
                    {documents.length > 1 ? `${i + 1}. ` : ""}
                    {documentLabel(record)}
                    {record.status === "processing" ? " · AI reading" : ""}
                  </option>
                ))}
              </select>
            </label>
            <DocumentPages key={selected.id} recordId={selected.id} marks={view === "document" && marks?.id === selected.id ? marks.boxes : undefined} onDeleted={desk.onDeleted} />
          </section>
        )}
        <section className="flex min-w-0 flex-col gap-3 md:max-h-[calc(100dvh-5.5rem)]">
          <div className="min-h-0 flex-1 space-y-3 md:overflow-auto">
            <div className="flex flex-wrap items-center gap-3">
              {selected && (
                <div role="group" aria-label="Forms to show" className="inline-flex overflow-hidden rounded border border-ink-300 bg-white">
                  {([["chart", "Patient forms"], ["document", "This document's form"]] as const).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={view === id}
                      onClick={() => show(selected.id, id)}
                      className={`min-h-9 px-3 text-sm font-medium ${view === id ? "bg-brand-700 text-white" : "text-ink-700 hover:bg-ink-50"}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
              {view === "chart" && (
                <div className="flex flex-wrap gap-3 text-xs text-ink-700">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-3 rounded-sm bg-emerald-200 ring-1 ring-emerald-400" />
                    Filled by the AI
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-3 rounded-sm bg-brand-100 ring-1 ring-brand-300" />
                    Edited
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-3 rounded-sm bg-amber-200 ring-1 ring-amber-400" />
                    Documents differ
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-3 rounded-sm bg-white ring-1 ring-ink-300" />
                    Still blank
                  </span>
                </div>
              )}
            </div>
            {view === "chart" && reading > 0 && (
              <Notice tone="info" role="status">
                <span className="inline-flex items-center gap-2">
                  <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
                  The AI is still reading the pages. Filled answers appear here when it finishes.
                </span>
              </Notice>
            )}
            {view === "chart" && selected && baseline && baseline.status !== "draft" && <NotMerged recordId={selected.id} approved={baseline.status === "approved"} />}
            {view === "document" && selected ? (
              <EmbeddedRecord id={selected.id} />
            ) : (
              <PatientRecordTable
                patient={patient.data}
                markAi
                onShowDocument={(id) => {
                  show(id, "chart");
                  pagesRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
                }}
              />
            )}
            {records.length > 0 && <History records={records} />}
          </div>
          <ApprovalBar patient={patient.data} savers={savers} onJump={jump} onTried={() => setShowRequired(true)} />
        </section>
      </div>
    </DeskContext.Provider>
  );
}

const sentBack = (e: EventOut) => e.action === "return" || e.action === "reopen";

/** What the admin asked for, kept in view even after the doctor starts editing. */
function AdminComment({ records }: { records: RecordSummary[] }) {
  const returned = records.filter((r) => r.status === "draft" && r.sent_to_admin);
  // One decision writes the same comment on every record; look at one, plus any that says something else.
  const ids = returned.filter((r, i) => i === 0 || (r.last_event && ["return", "reopen"].includes(r.last_event.action) && r.last_event.comment !== returned[0].last_event?.comment)).map((r) => r.id);
  const details = useDetails(ids);
  const notes = new Map<string, EventOut>();
  for (const d of details) {
    const last = [...d.events].reverse().find(sentBack);
    if (last) notes.set(`${last.action}|${last.actor_name}|${last.comment}`, last);
  }
  return [...notes.entries()].map(([key, e]) => (
    <Notice key={key} tone="warn">
      {e.action === "reopen" ? "Reopened" : "Sent back"} by {e.actor_name}: {e.comment}
    </Notice>
  ));
}

function SyncNotices({ records, canAct }: { records: RecordSummary[]; canAct: boolean }) {
  const queryClient = useQueryClient();
  const details = useDetails(records.filter((r) => r.status === "approved" && CHART_FORMS.has(r.template_key)).map((r) => r.id));
  const sent = details.filter((d) => d.status === "approved" && d.template.definition.hospital);
  // "Not at hospital" is about the patient, so say it once.
  const absent = sent.find((d) => d.hospital_sync?.status === "not_at_hospital");
  return sent
    .filter((d) => d.hospital_sync?.status !== "not_at_hospital" || d === absent)
    .map((d) => (
      <div key={d.id} className="space-y-1">
        {d !== absent && <p className="text-xs font-semibold text-ink-700">{documentLabel(d)}</p>}
        <HospitalSync
          record={d}
          canAct={canAct}
          onDone={(updated) => {
            queryClient.setQueryData(["record", updated.id], updated);
            void queryClient.invalidateQueries({ queryKey: ["patients"] });
            void queryClient.invalidateQueries({ queryKey: ["records"] });
          }}
        />
      </div>
    ));
}

const TOGETHER = new Set(["submit", "approve", "return", "reopen"]);

function History({ records }: { records: RecordSummary[] }) {
  const [open, setOpen] = useState(false);
  return (
    <details className={`${panel} group`} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className={`${panelHeader} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}>
        <span className={`${panelTitle} flex-1`}>History</span>
        <ChevronDown aria-hidden="true" className="size-4 text-ink-600 transition-transform group-open:rotate-180" />
      </summary>
      {open && <HistoryList records={records} />}
    </details>
  );
}

function HistoryList({ records }: { records: RecordSummary[] }) {
  const details = useDetails(records.map((r) => r.id));
  const lines = details
    .flatMap((d) => {
      const actions = new Map(d.events.map((e) => [e.id, e.action]));
      return historyLines(d.events, d.template.kind === "form" ? "started" : "uploaded").map((line) => ({ ...line, action: actions.get(line.id) ?? "", about: [documentLabel(d)] }));
    })
    .sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id);
  // A decision on the whole patient reads as one line.
  const merged: typeof lines = [];
  for (const line of lines) {
    const last = merged.at(-1);
    if (last && TOGETHER.has(line.action) && last.action === line.action && last.actor === line.actor && last.comment === line.comment && Date.parse(line.at) - Date.parse(last.at) < 5000) last.about.push(...line.about);
    else merged.push(line);
  }
  if (details.length < records.length && details.length === 0) return <ListSkeleton rows={2} />;
  return (
    <ol className="space-y-1.5 p-3.5 text-sm text-ink-700">
      {merged.map((line) => (
        <li key={line.id} className="relative pl-4 before:absolute before:left-0 before:top-[0.5625rem] before:size-1.5 before:rounded-full before:bg-brand-400">
          <span className="tabular-nums text-ink-600">{dateTimeLabel(line.at)}</span> · {line.actor} {line.text}
          {line.comment ? `: ${line.comment}` : ""}
          <span className="text-ink-500"> ({line.about.length > 2 ? plural(line.about.length, "item") : line.about.join(", ")})</span>
        </li>
      ))}
    </ol>
  );
}

/** Opening a patient asks the PACS for scans (doctors only). Quiet unless a real archive has news. */
function PacsStatus({ regNo }: { regNo: string }) {
  const pull = usePacsPull(regNo);
  const asked = useRef<string | null>(null);
  const { mutate } = pull;
  useEffect(() => {
    if (asked.current === regNo) return;
    asked.current = regNo;
    mutate();
  }, [regNo, mutate]);
  const retry = (
    <button type="button" onClick={() => pull.mutate()} className="font-semibold underline underline-offset-2">
      Try again
    </button>
  );
  if (pull.isError)
    return (
      <Notice tone="warn">
        The scan archive (PACS) could not be reached. Scans can be added by photo instead. {retry}
      </Notice>
    );
  if (!pull.data || pull.data.enabled === false) return null;
  const { added, studies_at_pacs: total, failed } = pull.data;
  if (added > 0)
    return (
      <Notice tone="ok" role="status">
        {added} new {added === 1 ? "scan" : "scans"} brought in from the PACS.
      </Notice>
    );
  if (failed > 0)
    return (
      <Notice tone="warn">
        {failed} {failed === 1 ? "study" : "studies"} at the PACS could not be fetched. {retry}
      </Notice>
    );
  if (total === 0) return <p className="text-xs text-ink-600">No scans for this patient at the PACS.</p>;
  return null;
}

function NotMerged({ recordId, approved }: { recordId: string; approved: boolean }) {
  const record = useRecord(recordId);
  if (!record.data?.extraction?.chart_locked) return null;
  return (
    <Notice tone="warn">
      New answers from this document were not merged into the baseline form, because it is {approved ? "approved" : "with the admin"}. They are kept on this document's form.
    </Notice>
  );
}

function DocumentPages({ recordId, marks, onDeleted }: { recordId: string; marks?: SourceBox[]; onDeleted: (id: string) => void }) {
  const me = useCurrentUser();
  const record = useRecord(recordId);
  if (record.isPending) return <ListSkeleton rows={4} />;
  if (record.isError) return <Notice tone="error">{record.error.message}</Notice>;
  const pages = record.data.files.filter((file) => file.kind === "page").length;
  const read = record.data.pages_read ?? 0;
  const isForm = record.data.template.kind === "form";
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge status={record.data.status} />
        <span className="text-ink-600">
          {isForm
            ? "Older form, no pages"
            : record.data.status === "processing"
              ? pages > 0 && read >= pages
                ? "Filling the forms"
                : `Reading page ${read + 1} of ${pages || 1}`
              : plural(pages, "page")}
        </span>
        {canDelete(me, record.data) && (
          <span className="ml-auto">
            <DeleteButton recordId={recordId} what={isForm ? "form" : "document"} onDeleted={() => onDeleted(recordId)} />
          </span>
        )}
      </div>
      {record.data.status === "draft" && record.data.extraction_status === "failed" && (
        <Notice tone="warn">This document could not be read. Fill in the forms yourself.</Notice>
      )}
      {!isForm && <PageViewer files={record.data.files} marks={marks} fit />}
    </div>
  );
}
