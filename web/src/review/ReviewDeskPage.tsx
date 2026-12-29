import { useQueryClient } from "@tanstack/react-query";
import { FileUp, Loader2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { usePatient, useRecord } from "../api/hooks";
import { useCurrentUser } from "../auth/RequireAuth";
import { UPLOAD_TEMPLATE } from "../capture/bulk";
import { PatientRecordTable } from "../patients/PatientRecordTable";
import { NEW_PATIENT_FORM } from "../patients/summary";
import { PageViewer } from "../records/PageViewer";
import { EmbeddedRecord } from "../records/RecordPage";
import { Notice } from "../ui/Notice";
import { PageHeader } from "../ui/PageHeader";
import { ListSkeleton } from "../ui/Skeleton";
import { StatusBadge } from "../ui/StatusBadge";
import { primaryButton } from "../ui/styles";
import { CHART_FORMS } from "./group";

/** One patient: uploaded pages on the left, the chart the AI filled on the right. */
export default function ReviewDeskPage() {
  const { regNo = "" } = useParams();
  const me = useCurrentUser();
  const [params, setParams] = useSearchParams();
  const patient = usePatient(regNo);
  const queryClient = useQueryClient();
  const pagesRef = useRef<HTMLElement>(null);
  const records = patient.data?.records ?? [];
  const documents = records.filter((record) => !CHART_FORMS.has(record.template_key));
  const wanted = params.get("doc");
  const selected = documents.find((record) => record.id === wanted) ?? documents.find((record) => record.status === "processing") ?? documents[0];
  const view = params.get("view") === "document" && selected ? "document" : "chart";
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
    if (selectedId && !wanted) setParams({ doc: selectedId }, { replace: true });
  }, [selectedId, wanted, setParams]);

  const show = (doc: string | undefined, next: "chart" | "document") =>
    setParams({ ...(doc ? { doc } : {}), ...(next === "document" ? { view: next } : {}) }, { replace: true });

  if (patient.isPending) return <ListSkeleton />;
  if (patient.isError) return <Notice tone="error">{patient.error.message}</Notice>;

  return (
    <div>
      <PageHeader
        back={{ to: "/review", label: "All uploads" }}
        title={patient.data.reg_no}
        subtitle={me.role === "doctor" ? "Compare the uploaded pages with the forms. Edit any answer or fill in what is blank." : "Compare the uploaded pages with the forms."}
        actions={
          me.role === "doctor" ? (
            <Link to={`/capture?patient=${encodeURIComponent(patient.data.reg_no)}`} className={primaryButton}>
              <FileUp aria-hidden="true" className="size-4" />
              Add more documents
            </Link>
          ) : undefined
        }
      />
      <div className="grid gap-4 md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <section ref={pagesRef} className="min-w-0 space-y-3 md:sticky md:top-16 md:max-h-[calc(100dvh-5.5rem)] md:self-start md:overflow-auto">
          {documents.length > 0 && (
            <label className="block text-sm font-medium text-ink-800">
              Uploaded document
              <select
                className="mt-1 block min-h-10 w-full rounded border border-ink-300 bg-white px-2 text-sm"
                value={selected?.id ?? ""}
                onChange={(event) => show(event.target.value, view)}
              >
                {documents.map((record, i) => (
                  <option key={record.id} value={record.id}>
                    {record.template_key === UPLOAD_TEMPLATE ? `Document ${i + 1}` : record.template_title}
                    {record.status === "processing" ? " · AI reading" : ""}
                    {record.document_date ? ` · ${record.document_date}` : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          {selected ? <DocumentPages key={selected.id} recordId={selected.id} /> : <Notice tone="info">This patient has no uploaded pages to compare.</Notice>}
        </section>
        <section className="min-w-0 space-y-3 md:max-h-[calc(100dvh-5.5rem)] md:overflow-auto">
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
            <div className="px-3">
              <EmbeddedRecord id={selected.id} />
            </div>
          ) : (
            <PatientRecordTable
              key={regNo}
              patient={patient.data}
              markAi
              onShowDocument={(id) => {
                show(id, "chart");
                pagesRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
              }}
            />
          )}
        </section>
      </div>
    </div>
  );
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

function DocumentPages({ recordId }: { recordId: string }) {
  const record = useRecord(recordId);
  if (record.isPending) return <ListSkeleton rows={4} />;
  if (record.isError) return <Notice tone="error">{record.error.message}</Notice>;
  const pages = record.data.files.filter((file) => file.kind === "page").length;
  const read = record.data.pages_read ?? 0;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge status={record.data.status} />
        <span className="text-ink-600">
          {record.data.status === "processing"
            ? pages > 0 && read >= pages
              ? "Filling the forms"
              : `Reading page ${read + 1} of ${pages || 1}`
            : `${pages} ${pages === 1 ? "page" : "pages"}`}
        </span>
      </div>
      {record.data.status === "draft" && record.data.extraction_status === "failed" && (
        <Notice tone="warn">This document could not be read. Fill in the forms yourself.</Notice>
      )}
      <PageViewer files={record.data.files} fit />
    </div>
  );
}
