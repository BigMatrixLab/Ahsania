import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { api, ApiError } from "../api/client";
import type { PatientDetail } from "../api/types";
import { CHART_FORMS, plural } from "../review/group";
import { Notice } from "../ui/Notice";
import { inputClass } from "../ui/styles";

/** Mirrors capture.api.schemas.normalize_reg_no on the server. */
export function normalizeRegNo(raw: string): string | null {
  const value = raw.replace(/\s+/g, "").toUpperCase();
  return /^RC[0-9]{1,30}$/.test(value) ? value : null;
}

const LOOKUP_DELAY_MS = 350;

async function findPatient(regNo: string): Promise<PatientDetail | null> {
  try {
    return await api<PatientDetail>(`/patients/${encodeURIComponent(regNo)}`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

function describe(patient: PatientDetail): string {
  const profile = patient.profile ?? {};
  return [
    profile.age_years != null ? `${String(profile.age_years)} years` : null,
    profile.sex ? String(profile.sex) : null,
    plural(patient.records.filter((r) => !CHART_FORMS.has(r.template_key)).length, "document"),
  ]
    .filter(Boolean)
    .join(" · ");
}

interface Props {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}

/** The doctor types the patient ID, and sees at once whether that patient is already here. */
export function PatientStep({ value, onChange, disabled }: Props) {
  const regNo = normalizeRegNo(value);
  const [settled, setSettled] = useState(regNo);
  const [left, setLeft] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setSettled(regNo), LOOKUP_DELAY_MS);
    return () => clearTimeout(timer);
  }, [regNo]);

  const lookup = useQuery({
    queryKey: ["patient-lookup", settled],
    queryFn: () => findPatient(settled!),
    enabled: settled !== null,
    retry: false,
    gcTime: 0,
  });
  const typing = value.replace(/\s+/g, "").toUpperCase();
  const invalid = !regNo && typing !== "" && (left || !["R", "RC"].includes(typing));

  return (
    <div className="max-w-lg">
      <label className="block">
        <span className="text-sm font-medium text-ink-800">Patient ID (RC…)</span>
        <input
          value={value}
          onChange={(e) => {
            setLeft(false);
            onChange(e.target.value);
          }}
          onBlur={() => setLeft(true)}
          disabled={disabled}
          autoFocus={!value}
          placeholder="RC12345"
          autoComplete="off"
          autoCapitalize="characters"
          aria-invalid={invalid}
          className={`${inputClass} text-lg font-semibold tabular-nums`}
        />
      </label>
      <div className="mt-2 text-sm" aria-live="polite">
        {invalid && <p className="font-medium text-red-700">Patient ID must be RC followed by numbers</p>}
        {regNo && (settled !== regNo || lookup.isPending) && (
          <p className="flex items-center gap-1.5 text-ink-700">
            <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
            Checking {regNo}…
          </p>
        )}
        {regNo && settled === regNo && lookup.isError && (
          <Notice tone="warn">Could not check whether {regNo} is already here. You can still upload.</Notice>
        )}
        {regNo && settled === regNo && lookup.isSuccess && lookup.data === null && (
          <Notice>
            <p className="font-semibold">New patient</p>
            <p>A new chart will be started for {regNo}.</p>
          </Notice>
        )}
        {regNo && settled === regNo && lookup.isSuccess && lookup.data && (
          <Notice tone="ok">
            <p className="font-semibold">Existing patient</p>
            <p className="tabular-nums">{describe(lookup.data)}</p>
            <p>The new documents will be added to {regNo}'s chart.</p>
          </Notice>
        )}
      </div>
    </div>
  );
}
