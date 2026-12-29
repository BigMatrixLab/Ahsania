import { ChevronRight, Download, FileUp, Search, Users } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { apiUrl } from "../api/client";
import { usePatients } from "../api/hooks";
import { useCurrentUser } from "../auth/RequireAuth";
import { EmptyState } from "../ui/EmptyState";
import { Notice } from "../ui/Notice";
import { PageHeader } from "../ui/PageHeader";
import { ListSkeleton } from "../ui/Skeleton";
import { inputClass, listHead, listSurface, primaryButton, secondaryButton } from "../ui/styles";
import { profileLine } from "./summary";

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Header strip and rows share these columns, so the patient list reads like a table. */
const GRID = "md:grid-cols-[8rem_minmax(0,2fr)_minmax(0,1fr)_1.25rem]";

export default function PatientsPage() {
  const me = useCurrentUser();
  const patients = usePatients();
  const [params] = useSearchParams();
  const [query, setQuery] = useState(params.get("q") ?? "");
  const wanted = query.replace(/\s+/g, "").toUpperCase();
  const all = patients.data ?? [];
  const found = all.filter((p) => p.reg_no.includes(wanted));

  return (
    <section>
      <PageHeader
        title="Patients"
        subtitle="Patient registry. Open a patient to see and edit the full record."
        actions={
          <>
            {me.role === "admin" && all.length > 0 && (
              <a href={apiUrl("/api/export")} download className={secondaryButton}>
                <Download aria-hidden="true" className="size-4" />
                Download dataset
              </a>
            )}
            {me.role === "doctor" && all.length > 0 && (
              <Link to="/capture" className={primaryButton}>
                <FileUp aria-hidden="true" className="size-4" />
                Upload documents
              </Link>
            )}
          </>
        }
      />
      {patients.isPending ? (
        <ListSkeleton />
      ) : patients.isError ? (
        <Notice tone="error">{patients.error.message}</Notice>
      ) : all.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No patients yet"
          action={
            me.role === "doctor" ? (
              <Link to="/capture" className={primaryButton}>
                <FileUp aria-hidden="true" className="size-4" />
                Upload documents
              </Link>
            ) : undefined
          }
        >
          A patient appears here with their first uploaded document.
        </EmptyState>
      ) : (
        <div className="space-y-3">
          <ul aria-label="Totals" className="grid grid-cols-2 gap-3 text-xs max-w-xl font-semibold uppercase tracking-wider text-ink-600">
            <li className="rounded-md border border-t-[3px] border-ink-200 border-t-brand-500 bg-white px-4 py-2.5 shadow-panel">
              <strong className="block text-2xl font-semibold normal-case leading-tight tabular-nums text-ink-900">{all.length}</strong> {all.length === 1 ? "patient" : "patients"}
            </li>
            <li className="rounded-md border border-t-[3px] border-ink-200 border-t-ink-400 bg-white px-4 py-2.5 shadow-panel">
              <strong className="block text-2xl font-semibold normal-case leading-tight tabular-nums text-ink-900">{all.reduce((sum, p) => sum + p.approved_count, 0)}</strong> approved records
            </li>
          </ul>
          <label className="block max-w-sm">
            <span className="sr-only">Find a patient</span>
            <span className="relative block">
              <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-500" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find by patient ID" autoComplete="off" className={`${inputClass} mt-0 pl-8`} />
            </span>
          </label>
          {found.length === 0 ? (
            <EmptyState>No patient with that ID.</EmptyState>
          ) : (
            <div className={listSurface}>
              <div aria-hidden="true" className={`${listHead} ${GRID}`}>
                <span>Patient ID</span>
                <span>Profile</span>
                <span>Records</span>
                <span />
              </div>
              <ul className="divide-y divide-ink-100">
                {found.map((p) => (
                  <li key={p.reg_no}>
                    <Link to={`/patients/${encodeURIComponent(p.reg_no)}`} className={`group grid items-center gap-x-3 gap-y-1 px-3.5 py-2.5 transition-colors hover:bg-brand-50/50 active:bg-brand-50 ${GRID}`}>
                      <span className="text-sm font-semibold tabular-nums text-brand-800 group-hover:underline">{p.reg_no}</span>
                      <span className="min-w-0 text-sm text-ink-800">{p.profile ? <span>{profileLine(p.profile)}</span> : <span className="text-ink-500">No first-visit form yet</span>}</span>
                      <span className="text-xs text-ink-600 md:text-[0.8125rem]">
                        {plural(p.record_count, "record")}, {p.approved_count} approved
                      </span>
                      <ChevronRight aria-hidden="true" className="hidden size-4 text-ink-400 transition-transform group-hover:translate-x-0.5 md:block" />
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
