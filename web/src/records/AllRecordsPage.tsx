import { useSearchParams } from "react-router";
import { useRecords } from "../api/hooks";
import type { Status } from "../api/types";
import { groupPatients, plural } from "../review/group";
import { Notice } from "../ui/Notice";
import { PageHeader } from "../ui/PageHeader";
import { ListSkeleton } from "../ui/Skeleton";
import { STATUS_LABEL } from "../ui/StatusBadge";
import { RecordList } from "./RecordList";

export default function AllRecordsPage() {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const mine = params.get("mine") === "1";
  const records = useRecords({ mine }, true, true);
  const patients = groupPatients(records.data ?? []).filter((p) => !status || p.status === status);
  const pick = (value: string) => setParams({ ...(value ? { status: value } : {}), ...(mine ? { mine: "1" } : {}) });
  const options: { value: string; label: string }[] = [{ value: "", label: "All" }, ...(Object.keys(STATUS_LABEL) as Status[]).map((s) => ({ value: s, label: STATUS_LABEL[s] }))];

  return (
    <section>
      <PageHeader title={mine ? "My records" : "All records"} subtitle={records.data ? `${plural(patients.length, "patient")}${status ? ` · ${STATUS_LABEL[status as Status]?.toLowerCase() ?? status}` : ""}` : undefined} />
      <div role="group" aria-label="Show patients that are" className="-mx-3 mb-3 flex gap-px overflow-x-auto px-3 md:mx-0 md:px-0">
        <div className="inline-flex overflow-hidden rounded border border-ink-300 bg-white">
          {options.map((o) => {
            const selected = o.value === status;
            return (
              <button
                key={o.value || "all"}
                type="button"
                aria-pressed={selected}
                onClick={() => pick(o.value)}
                className={`inline-flex min-h-10 shrink-0 items-center border-r border-ink-200 px-3.5 text-sm font-medium transition-colors last:border-r-0 md:min-h-8 ${selected ? "bg-brand-700 text-white" : "text-ink-800 hover:bg-ink-50"}`}
              >
                {o.label}
              </button>
            );
          })}
        </div>
      </div>
      {records.isPending ? (
        <ListSkeleton />
      ) : records.isError ? (
        <Notice tone="error">{records.error.message}</Notice>
      ) : (
        <RecordList patients={patients} empty={status ? "No patients with this status." : "No patients yet."} />
      )}
    </section>
  );
}
