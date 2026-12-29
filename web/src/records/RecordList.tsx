import { AlertTriangle, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Link, useLocation } from "react-router";
import type { Status } from "../api/types";
import { conflictLabel, patientLink, plural, type PatientGroup } from "../review/group";
import { EmptyState } from "../ui/EmptyState";
import { StatusBadge } from "../ui/StatusBadge";
import { listHead, listSurface } from "../ui/styles";
import { ageLabel } from "../ui/time";

const RAIL: Record<Status, string> = { processing: "bg-ink-300", draft: "bg-blue-500", pending_admin: "bg-violet-500", approved: "bg-emerald-500" };
const AMBER = "rounded border border-amber-300 bg-amber-100 px-1.5 py-px text-[0.6875rem] font-semibold text-amber-900";

/** One shared column layout, so the header strip and every row line up. */
const GRID = "lg:grid-cols-[7.5rem_6.5rem_minmax(0,1fr)_9rem_6.5rem_3.5rem_1rem]";

/** A worklist with one row per patient. Rows stack on a phone. */
export function RecordList({ patients, empty }: { patients: PatientGroup[]; empty: ReactNode }) {
  const { pathname, search } = useLocation();
  if (patients.length === 0) return <EmptyState>{empty}</EmptyState>;
  const back = { to: pathname + search, label: pathname === "/" ? "Dashboard" : "Back to the list" };
  return (
    <div className={listSurface}>
      <div aria-hidden="true" className={`${listHead} ${GRID}`}>
        <span className="pl-4">Patient</span>
        <span>Documents</span>
        <span>Forms</span>
        <span>Status</span>
        <span>Conflicts</span>
        <span className="text-right">Updated</span>
        <span />
      </div>
      <ul className="divide-y divide-ink-100">
        {patients.map((p) => (
          <li key={p.regNo}>
            <Link to={patientLink(p.regNo)} state={{ back }} className="group relative flex items-stretch gap-3 px-3.5 py-2.5 transition-colors hover:bg-brand-50/50 active:bg-brand-50">
              <span aria-hidden="true" className={`absolute inset-y-2.5 left-3.5 w-1 rounded-full ${p.conflicts > 0 || p.sentBack ? "bg-amber-400" : RAIL[p.status]}`} />
              <span className={`flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5 pl-4 lg:grid lg:pl-0 ${GRID}`}>
                <span className="flex w-full items-center justify-between gap-2 lg:block lg:pl-4">
                  <span className="text-sm font-semibold tabular-nums text-brand-800 group-hover:underline">{p.regNo}</span>
                  <span className="shrink-0 text-xs text-ink-500 lg:hidden">{ageLabel(p.updatedAt)}</span>
                </span>
                <span className="text-sm text-ink-800">{plural(p.documents.length, "document")}</span>
                <span className={`min-w-0 truncate text-sm ${p.forms.length ? "text-ink-900" : "text-ink-500"}`}>{p.forms.join(", ") || "No forms yet"}</span>
                <span className="flex flex-wrap items-center gap-1.5">
                  <StatusBadge status={p.status} />
                  {p.sentBack && <span className={AMBER}>Sent back</span>}
                </span>
                <span className={p.conflicts ? "" : "hidden lg:block"}>
                  {p.conflicts > 0 ? (
                    <span className={`${AMBER} inline-flex items-center gap-1`}>
                      <AlertTriangle aria-hidden="true" className="size-3" />
                      {conflictLabel(p.conflicts)}
                    </span>
                  ) : (
                    <span className="text-xs text-ink-500">None</span>
                  )}
                </span>
                <span className="hidden text-right text-xs tabular-nums text-ink-500 lg:block">{ageLabel(p.updatedAt)}</span>
                <ChevronRight aria-hidden="true" className="hidden size-4 text-ink-400 transition-transform group-hover:translate-x-0.5 lg:block" />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
