import { Check } from "lucide-react";
import type { PatientSummary } from "../api/types";
import { pairStatus } from "./summary";

export function PairBadge({ patient }: { patient: PatientSummary }) {
  const { label, done } = pairStatus(patient);
  if (!done) return <span className="text-xs font-medium text-ink-700">{label}</span>;
  return (
    <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-px text-[0.6875rem] font-semibold text-emerald-800">
      <Check aria-hidden="true" className="size-3" />
      {label}
    </span>
  );
}
