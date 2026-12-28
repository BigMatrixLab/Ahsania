import { AlertTriangle, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { RecordSummary } from "../api/types";
import { useCurrentUser } from "../auth/RequireAuth";
import { EmptyState } from "../ui/EmptyState";
import { StatusBadge } from "../ui/StatusBadge";
import { listHead, listSurface } from "../ui/styles";
import { ageLabel, dateLabel } from "../ui/time";
import { DeleteButton } from "./DeleteButton";
import { canDelete } from "./permissions";

/** The row's left rail: red/amber when something needs a look, otherwise the status colour. */
function rail(r: RecordSummary): string {
  if (r.ai_red > 0) return "bg-red-500";
  if (r.ai_amber > 0 || (r.status === "draft" && r.sent_to_admin)) return "bg-amber-400";
  if (r.status === "approved") return "bg-emerald-500";
  if (r.status === "pending_admin") return "bg-violet-500";
  if (r.status === "processing") return "bg-ink-300";
  return "bg-blue-500";
}

/** One shared column layout, so the header strip and every row line up. */
const COLUMNS = "md:grid md:grid-cols-[8rem_minmax(0,1.4fr)_9.5rem_minmax(0,1fr)_6rem_1.25rem] md:items-center";

/** A worklist table: Patient ID, document, status, author and date, last change. Rows stack on a phone. */
export function RecordList({ records, empty }: { records: RecordSummary[]; empty: ReactNode }) {
  const me = useCurrentUser();
  if (records.length === 0) return <EmptyState>{empty}</EmptyState>;
  return (
    <div className={listSurface}>
      <div aria-hidden="true" className={`${listHead} md:grid-cols-[8rem_minmax(0,1.4fr)_9.5rem_minmax(0,1fr)_6rem_1.25rem]`}>
        <span>Patient ID</span>
        <span>Document</span>
        <span>Status</span>
        <span>Created by</span>
        <span className="text-right">Updated</span>
        <span />
      </div>
      <ul className="divide-y divide-ink-100">
        {records.map((r) => (
          <li key={r.id}>
            <Link to={`/records/${r.id}`} className="group flex items-stretch gap-3 px-3.5 py-2.5 transition-colors hover:bg-brand-50/50 active:bg-brand-50">
              <span aria-hidden="true" className={`w-1 shrink-0 rounded-full ${rail(r)}`} />
              <span className={`min-w-0 flex-1 gap-3 ${COLUMNS}`}>
                <span className="flex items-center justify-between gap-2 md:block">
                  <span className="text-sm font-semibold tabular-nums text-brand-800 group-hover:underline">{r.reg_no}</span>
                  <span className="shrink-0 text-xs text-ink-500 md:hidden">{ageLabel(r.updated_at)}</span>
                </span>
                <span className="mt-0.5 block min-w-0 truncate text-sm text-ink-900 md:mt-0">{r.template_title}</span>
                <span className="mt-1.5 flex flex-wrap items-center gap-1.5 md:mt-0">
                  <StatusBadge status={r.status} />
                  {r.status === "draft" && r.sent_to_admin && <span className="rounded border border-amber-300 bg-amber-100 px-1.5 py-px text-[0.6875rem] font-semibold text-amber-900">Sent back</span>}
                </span>
                <span className="mt-1 block min-w-0 truncate text-xs text-ink-600 md:mt-0 md:text-[0.8125rem]">
                  {r.created_by_name}
                  {r.document_date ? ` · ${dateLabel(r.document_date)}` : ""}
                </span>
                <span className="hidden text-right text-xs tabular-nums text-ink-500 md:block">{ageLabel(r.updated_at)}</span>
                <ChevronRight aria-hidden="true" className="hidden size-4 text-ink-400 transition-transform group-hover:translate-x-0.5 md:block" />
                {(r.ai_amber > 0 || r.ai_red > 0) && (
                  <span className="mt-1.5 flex flex-wrap items-center gap-1.5 md:col-start-2 md:col-end-5 md:mt-0">
                    {r.ai_amber > 0 && <Flag tone="border-amber-300 bg-amber-50 text-amber-900">{r.ai_amber} to check</Flag>}
                    {r.ai_red > 0 && <Flag tone="border-red-300 bg-red-50 text-red-800">{r.ai_red} to fix</Flag>}
                  </span>
                )}
              </span>
            </Link>
            {canDelete(me, r) && (
              <div className="-mt-1 flex justify-end px-3 pb-1">
                <DeleteButton recordId={r.id} />
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Flag({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-px text-[0.6875rem] font-semibold ${tone}`}>
      <AlertTriangle aria-hidden="true" className="size-3" />
      {children}
    </span>
  );
}
