import { ClipboardCheck, ClipboardList, FileText, FileUp, Stethoscope } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { usePacsPull, usePatient } from "../api/hooks";
import type { PatientDetail } from "../api/types";
import { useCurrentUser } from "../auth/RequireAuth";
import { RecordList } from "../records/RecordList";
import { CHART_FORMS } from "../review/group";
import { Notice } from "../ui/Notice";
import { PageHeader } from "../ui/PageHeader";
import { Datum, Panel } from "../ui/Panel";
import { ListSkeleton } from "../ui/Skeleton";
import { primaryButton, secondaryButton } from "../ui/styles";
import { PatientRecordTable } from "./PatientRecordTable";
import { profileLine, smoking } from "./summary";

type Tab = "record" | "documents";

/** The sticky identity strip of a chart: who the patient is, at a glance, on every tab. */
function PatientBanner({ p, actions }: { p: PatientDetail; actions: ReactNode }) {
  const profile = p.profile;
  const histology = profile && profile.histology && profile.histology !== "not yet known" ? String(profile.histology) : null;
  const stage = profile?.stage_group ? `Stage ${String(profile.stage_group)}` : null;
  const ageSex = profile ? [profile.age_years != null ? `${profile.age_years} y` : null, profile.sex ? String(profile.sex) : null].filter(Boolean).join(" · ") : "";
  return (
    <div className="sticky top-12 z-20 -mx-3 mb-4 border-y border-ink-200 bg-white px-3 py-2.5 shadow-panel md:mx-0 md:rounded-md md:border">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="grid size-10 place-items-center rounded bg-brand-700 text-white">
            <Stethoscope className="size-5" />
          </span>
          <div>
            <p className="text-[0.6875rem] font-semibold uppercase tracking-wider text-ink-500">Patient ID</p>
            <p className="text-lg font-semibold leading-tight tabular-nums text-ink-900">{p.reg_no}</p>
          </div>
        </div>
        <dl className="grid min-w-0 flex-1 grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-3 lg:grid-cols-5">
          <Datum label="Age / sex">{ageSex || "—"}</Datum>
          <Datum label="Smoking">{(profile && smoking(profile)) ?? "—"}</Datum>
          <Datum label="Histology">{histology ?? "—"}</Datum>
          <Datum label="Stage">{stage ?? "—"}</Datum>
          <Datum label="Records">
            {p.record_count} ({p.approved_count} approved)
          </Datum>
        </dl>
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      </div>
    </div>
  );
}

/** Opening a chart asks the PACS for this patient's scans (doctors only). Safe to repeat: a scan is brought in once. */
function PacsStatus({ regNo }: { regNo: string }) {
  const pull = usePacsPull(regNo);
  const asked = useRef<string | null>(null);
  const { mutate } = pull;
  useEffect(() => {
    if (asked.current === regNo) return;
    asked.current = regNo;
    mutate();
  }, [regNo, mutate]);
  if (pull.isPending) return <Notice tone="info" role="status">Checking the scan archive (PACS) for new CT, MRI and X-ray studies…</Notice>;
  if (pull.isError) return <Notice tone="warn">The scan archive (PACS) could not be reached. Scans can be added by photo instead. <button type="button" onClick={() => pull.mutate()} className="font-semibold underline underline-offset-2">Try again</button></Notice>;
  if (!pull.data) return null;
  const { added, studies_at_pacs: total, failed } = pull.data;
  if (added > 0) return <Notice tone="ok" role="status">{added} new {added === 1 ? "scan" : "scans"} brought in from the PACS. Open the Documents tab to check {added === 1 ? "it" : "them"}.</Notice>;
  if (failed > 0) return <Notice tone="warn">{failed} {failed === 1 ? "study" : "studies"} at the PACS could not be fetched. <button type="button" onClick={() => pull.mutate()} className="font-semibold underline underline-offset-2">Try again</button></Notice>;
  if (total === 0) return <p className="mb-3 text-xs text-ink-600">No scans for this patient at the PACS.</p>;
  return null;
}

export default function PatientPage() {
  const { regNo = "" } = useParams();
  const me = useCurrentUser();
  const patient = usePatient(regNo);
  const [params, setParams] = useSearchParams();
  if (patient.isPending) return <ListSkeleton />;
  if (patient.isError) return <Notice tone="error">{patient.error.message}</Notice>;
  const p = patient.data;
  const tab: Tab = params.get("tab") === "documents" ? "documents" : "record";
  const hasDocuments = p.records.some((r) => !CHART_FORMS.has(r.template_key));

  const tabs: { id: Tab; label: string; icon: typeof FileText; count?: number }[] = [
    { id: "record", label: "Patient record", icon: ClipboardList },
    { id: "documents", label: "Documents", icon: FileText, count: p.records.length },
  ];

  const actions =
    me.role === "doctor" ? (
      <>
        {hasDocuments && (
          <Link to={`/review/${encodeURIComponent(p.reg_no)}`} className={secondaryButton}>
            <ClipboardCheck aria-hidden="true" className="size-4" />
            Review uploads
          </Link>
        )}
        <Link to={`/capture?patient=${encodeURIComponent(p.reg_no)}`} className={primaryButton}>
          <FileUp aria-hidden="true" className="size-4" />
          Upload documents
        </Link>
      </>
    ) : undefined;

  return (
    <div>
      <PageHeader back={{ to: "/patients", label: "All patients" }} title="Patient chart" subtitle={p.profile ? profileLine(p.profile) : "Patient registry"} />
      <PatientBanner p={p} actions={actions} />
      {me.role === "doctor" && (
        <div className="mb-3">
          <PacsStatus regNo={p.reg_no} />
        </div>
      )}

      <div role="tablist" aria-label="Chart sections" className="mb-4 flex gap-0.5 overflow-x-auto border-b border-ink-200">
        {tabs.map(({ id, label, icon: Icon, count }) => {
          const selected = tab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              id={`tab-${id}`}
              aria-selected={selected}
              aria-controls={`panel-${id}`}
              onClick={() => setParams(id === "record" ? {} : { tab: id })}
              className={`-mb-px inline-flex min-h-10 shrink-0 items-center gap-2 border-b-2 px-4 text-sm font-semibold transition-colors ${selected ? "border-brand-600 text-brand-800" : "border-transparent text-ink-600 hover:bg-ink-100 hover:text-ink-900"}`}
            >
              <Icon aria-hidden="true" className="size-4" />
              {label}
              {count !== undefined && <span className="rounded bg-ink-200/70 px-1.5 py-px text-[0.6875rem] tabular-nums text-ink-700">{count}</span>}
            </button>
          );
        })}
      </div>

      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === "record" ? (
          <PatientRecordTable patient={p} />
        ) : (
          <Panel title="Photos, reports and forms, earliest first" icon={FileText} count={p.records.length} flush>
            <RecordList records={p.records} empty="No records." />
          </Panel>
        )}
      </div>
    </div>
  );
}
