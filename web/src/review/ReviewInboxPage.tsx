import { FileUp, Loader2 } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { useRecords } from "../api/hooks";
import { useCurrentUser } from "../auth/RequireAuth";
import { EmptyState } from "../ui/EmptyState";
import { Notice } from "../ui/Notice";
import { PageHeader } from "../ui/PageHeader";
import { ListSkeleton } from "../ui/Skeleton";
import { StatusBadge } from "../ui/StatusBadge";
import { listSurface, primaryButton } from "../ui/styles";
import { ageLabel, dateLabel } from "../ui/time";
import { conflictLabel, documentName, groupPatients, patientLink } from "./group";

/** After an upload, and whenever a doctor comes back: every patient, what the AI is still reading, and what was uploaded before. */
export default function ReviewInboxPage() {
  const me = useCurrentUser();
  const records = useRecords(me.role === "doctor" ? { mine: true } : {}, true, true);
  const [params] = useSearchParams();
  const focus = params.get("focus");
  const groups = groupPatients(records.data ?? []).filter((group) => group.documents.length > 0);
  const reading = groups.reduce((sum, group) => sum + group.processing, 0);

  return (
    <div>
      <PageHeader
        title="Review uploads"
        subtitle="New uploads appear first while the AI reads them. Earlier uploads stay on this list. Open a patient to check, edit or fill in the forms."
        actions={
          me.role === "doctor" ? (
            <Link to="/capture" className={primaryButton}>
              <FileUp aria-hidden="true" className="size-4" />
              Upload documents
            </Link>
          ) : undefined
        }
      />
      {reading > 0 && (
        <Notice tone="info" role="status">
          <span className="inline-flex items-center gap-2">
            <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
            The AI is reading {reading} {reading === 1 ? "document" : "documents"}. This list updates by itself.
          </span>
        </Notice>
      )}
      {records.isPending ? (
        <ListSkeleton />
      ) : records.isError ? (
        <Notice tone="error">{records.error.message}</Notice>
      ) : groups.length === 0 ? (
        <EmptyState>No uploads yet. Capture a photo or PDF and it will appear here.</EmptyState>
      ) : (
        <ul className={`${listSurface} mt-3 divide-y divide-ink-100`}>
          {groups.map((group) => {
            const focused = Boolean(focus && group.records.some((record) => record.id === focus));
            return (
              <li key={group.regNo} className={focused ? "bg-brand-50/70" : undefined}>
                <Link to={`${patientLink(group.regNo)}${focus && focused ? `?doc=${focus}` : ""}`} state={{ back: { to: "/review", label: "All uploads" } }} className="block px-3.5 py-3 hover:bg-brand-50/50">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold tabular-nums text-brand-800">{group.regNo}</span>
                    {group.processing > 0 && (
                      <span className="inline-flex items-center gap-1 rounded border border-ink-300 bg-ink-100 px-1.5 py-px text-[0.6875rem] font-semibold text-ink-700">
                        <Loader2 aria-hidden="true" className="size-3 animate-spin motion-reduce:animate-none" />
                        AI reading {group.processing}
                      </span>
                    )}
                    {group.conflicts > 0 && (
                      <span className="rounded border border-amber-300 bg-amber-100 px-1.5 py-px text-[0.6875rem] font-semibold text-amber-900">{conflictLabel(group.conflicts)}</span>
                    )}
                    <span className="ml-auto text-xs text-ink-500">{ageLabel(group.updatedAt)}</span>
                    <span className="text-xs font-semibold text-brand-700">
                      {me.role === "doctor" && group.records.some((record) => record.status === "draft") ? "Review & edit" : "Open"}
                    </span>
                  </div>
                  <ul className="mt-2 space-y-1">
                    {group.documents.map((record) => (
                      <li key={record.id} className="flex flex-wrap items-center gap-2 text-sm text-ink-800">
                        <span className="min-w-0 truncate">{documentName(record)}</span>
                        <StatusBadge status={record.status} />
                        {record.document_date && <span className="text-xs tabular-nums text-ink-600">{dateLabel(record.document_date)}</span>}
                        {record.status === "processing" && <span className="text-xs text-ink-600">Reading the pages…</span>}
                      </li>
                    ))}
                    {group.documents.length === 0 && <li className="text-sm text-ink-500">Chart forms only. No uploaded pages yet.</li>}
                  </ul>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
