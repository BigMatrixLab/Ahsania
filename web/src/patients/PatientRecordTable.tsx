import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CloudOff, Loader2, Lock, Pencil, Plus, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { ApiError, api, json } from "../api/client";
import { useRecord, useTemplates } from "../api/hooks";
import type { ChartConflict, FieldDef, PatientDetail, RecordDetail, RecordSummary, TemplateOut } from "../api/types";
import { useCurrentUser } from "../auth/RequireAuth";
import { DeleteButton } from "../records/DeleteButton";
import { humanize, isEmptyValue, sameValues, setIn } from "../records/fieldPaths";
import { NumberInput } from "../records/FormRenderer";
import { hospitalNote, withDerived } from "../records/hospital";
import { canDelete, canEdit } from "../records/permissions";
import { useAutosave } from "../records/useAutosave";
import { aiChartFields, rebase } from "../review/aiFields";
import { revealField, useDesk, useSaver } from "../review/desk";
import { conflictCount, conflictLabel, patientLink } from "../review/group";
import { newId } from "../storage/id";
import { Notice } from "../ui/Notice";
import { ListSkeleton } from "../ui/Skeleton";
import { StatusBadge } from "../ui/StatusBadge";
import { quietButton } from "../ui/styles";
import { dateLabel } from "../ui/time";
import { NEW_PATIENT_FORM } from "./summary";

/** The server's 409 for a stale row_version. */
const CONFLICT = "Someone else changed this record — reload";

/** The study's variables (data dictionary A.1) live in three forms; together they make the patient's record. */
const FORMS: { key: string; title: string; note: string }[] = [
  { key: NEW_PATIENT_FORM, title: "Baseline · first visit", note: "Sociodemographic, tobacco, exposure, history, presentation, tumour, histopathology, nodes & metastasis, TNM & stage, molecular testing" },
  { key: "treatment", title: "Treatment", note: "One column of values per treatment update" },
  { key: "toxicity_outcome", title: "Toxicity, follow-up & outcome", note: "One column of values per follow-up" },
];

const cellInput =
  "block min-h-10 w-full rounded border border-transparent bg-transparent px-2 py-1 text-sm text-ink-900 placeholder:text-ink-400 transition-colors hover:border-ink-300 focus:border-brand-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-brand-600/20 md:min-h-8";

/** On the review desk every answer looks like the input it is. */
const reviewInput =
  "block min-h-10 w-full rounded border border-ink-300 bg-white px-2 py-1 text-sm text-ink-900 placeholder:text-ink-500 transition-colors hover:border-ink-400 focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-600/20 md:min-h-8";

function applies(field: FieldDef, values: Record<string, unknown>): boolean {
  if (!field.show_if) return true;
  return field.show_if.values.includes(values[field.show_if.key] as string | boolean) || !isEmptyValue(values[field.key]);
}

const labelOf = (field: FieldDef) => field.label ?? humanize(field.key);

/** The "Categories / measurement" column of the data dictionary, for one variable. */
function describe(field: FieldDef, fields: FieldDef[]): string {
  const parts: string[] = [];
  if (field.type === "enum") parts.push(field.options.map((o) => o.value).join(" / "));
  else if (field.type === "boolean") parts.push("Yes / No");
  else if (field.type === "date") parts.push("DD/MM/YYYY");
  else if (field.type === "number") {
    const range = field.min !== undefined && field.max !== undefined ? `${field.min}–${field.max}` : "";
    parts.push([field.unit, range].filter(Boolean).join(", ") || "Number");
  } else if (field.type === "text") parts.push("Free text");
  if (field.hint) parts.push(field.hint);
  if (field.show_if) {
    const parent = fields.find((f) => f.key === field.show_if?.key);
    parts.push(`Only if ${parent ? labelOf(parent) : field.show_if.key} = ${field.show_if.values.map((v) => (v === true ? "Yes" : v === false ? "No" : String(v))).join(" / ")}`);
  }
  return parts.join(" · ");
}

function plainValue(field: FieldDef, value: unknown): string {
  if (isEmptyValue(value)) return "—";
  if (field.type === "boolean" && typeof value === "boolean") return value ? "Yes" : "No";
  if (field.type === "date" && typeof value === "string") return dateLabel(value);
  if (field.type === "number" && field.unit) return `${String(value)} ${field.unit}`;
  return String(value);
}

function ValueCell({ field, value, onChange, editable, review = false }: { field: FieldDef; value: unknown; onChange: (v: unknown) => void; editable: boolean; review?: boolean }) {
  const label = labelOf(field);
  const input = review ? reviewInput : cellInput;
  const choose = review ? "Choose…" : "—";
  const type = review ? "Type here…" : "—";
  if (!editable) {
    return <span className={`block px-2 py-1.5 text-sm ${isEmptyValue(value) ? "text-ink-400" : "text-ink-900"}`}>{plainValue(field, value)}</span>;
  }
  switch (field.type) {
    case "boolean":
      return (
        <select aria-label={label} value={value === true ? "yes" : value === false ? "no" : ""} onChange={(e) => onChange(e.target.value === "yes" ? true : e.target.value === "no" ? false : null)} className={input}>
          <option value="">{choose}</option>
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </select>
      );
    case "enum":
      return (
        <select aria-label={label} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value || null)} className={input}>
          <option value="">{choose}</option>
          {field.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.value}
            </option>
          ))}
        </select>
      );
    case "date":
      return <input aria-label={label} type="date" value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value || null)} className={input} />;
    case "number":
      return <NumberInput id={`cell-${field.key}`} label={label} placeholder={review ? type : undefined} value={value} unit={field.unit} onChange={onChange} className={input} />;
    case "text":
      return <input aria-label={label} type="text" value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)} placeholder={type} className={input} />;
    default:
      return null;
  }
}

function ConflictBadge({ count }: { count: number }) {
  if (count === 0) return null;
  return <span className="rounded border border-amber-300 bg-amber-100 px-1.5 py-px text-[0.6875rem] font-semibold normal-case tracking-normal text-amber-900">{conflictLabel(count)}</span>;
}

const choice = "inline-flex min-h-9 items-center rounded border px-2.5 text-xs font-semibold transition-colors disabled:opacity-50 md:min-h-7";

/** Where the source document of a conflict can be seen. */
interface Sources {
  regNo: string;
  ids: Set<string>;
  show?: (id: string) => void;
}

interface Conflicts {
  byField: Map<string, ChartConflict>;
  busy: boolean;
  settle: (field: string, keep: "current" | "new") => void;
  sources?: Sources;
}

function ConflictChoice({ field, conflict, conflicts }: { field: FieldDef; conflict: ChartConflict; conflicts: Conflicts }) {
  const { sources } = conflicts;
  const link = "text-xs font-medium text-brand-800 underline underline-offset-2";
  return (
    <div role="group" aria-label={`Conflict on ${labelOf(field)}`} className="px-1 pb-1 pt-1.5">
      <p className="break-words text-xs text-amber-950">
        New document says <strong className="font-semibold">{plainValue(field, conflict.value)}</strong>
      </p>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <button type="button" disabled={conflicts.busy} onClick={() => conflicts.settle(conflict.field, "current")} className={`${choice} border-ink-300 bg-white text-ink-800 hover:bg-ink-50`}>
          Keep current
        </button>
        <button type="button" disabled={conflicts.busy} onClick={() => conflicts.settle(conflict.field, "new")} className={`${choice} border-amber-700 bg-amber-700 text-white hover:bg-amber-800`}>
          Use new
        </button>
        {sources?.ids.has(conflict.record_id) &&
          (sources.show ? (
            <button type="button" onClick={() => sources.show?.(conflict.record_id)} className={`${link} ml-1`}>
              Show document
            </button>
          ) : (
            <Link to={`${patientLink(sources.regNo)}?doc=${conflict.record_id}`} className={`${link} ml-1`}>
              Show document
            </Link>
          ))}
      </div>
    </div>
  );
}

/** The variables of one form as table rows, with one section visible via horizontal sub-tabs. */
function VariableRows({
  fields,
  values,
  onChange,
  errors,
  editable,
  hospital,
  filter,
  onlyBlank,
  fromAi,
  edited,
  section,
  markAi,
  conflicts,
}: {
  fields: FieldDef[];
  values: Record<string, unknown>;
  onChange: (values: Record<string, unknown>) => void;
  errors: Record<string, string>;
  editable: boolean;
  hospital: Record<string, unknown> | null;
  filter: string;
  onlyBlank: boolean;
  fromAi: Set<string>;
  edited?: Set<string>;
  /** Held by the panel, so the open section survives the form being created. */
  section: [string | null, (name: string) => void];
  markAi: boolean;
  conflicts?: Conflicts;
}) {
  const span = markAi ? 2 : 3;
  const showRequired = Boolean(useDesk()?.showRequired);
  const flat = useMemo(() => fields.filter((f) => f.type !== "group"), [fields]);
  const sections = useMemo(() => {
    const list: { name: string; fields: FieldDef[] }[] = [];
    for (const f of flat) {
      const name = f.section ?? "General";
      const last = list.at(-1);
      if (last && last.name === name) last.fields.push(f);
      else list.push({ name, fields: [f] });
    }
    return list;
  }, [flat]);

  const wanted = filter.trim().toLowerCase();
  // A blank answered under the "only blank" filter stays in view while the doctor types.
  const [kept, setKept] = useState<Set<string>>(new Set());
  useEffect(() => setKept(new Set()), [onlyBlank]);
  const visible = useMemo(
    () =>
      sections
        .map((section) => ({
          ...section,
          rows: section.fields.filter((f) => {
            if (wanted && !`${labelOf(f)} ${f.key}`.toLowerCase().includes(wanted)) return false;
            if (onlyBlank && !isEmptyValue(values[f.key]) && !kept.has(f.key)) return false;
            return true;
          }),
          answered: section.fields.filter((f) => !isEmptyValue(values[f.key])).length,
        }))
        .filter((section) => section.rows.length > 0),
    [sections, wanted, onlyBlank, values, kept],
  );

  const [activeSection, setActiveSection] = section;
  const selectedName = activeSection && visible.some((s) => s.name === activeSection) ? activeSection : visible[0]?.name ?? null;
  const active = visible.find((s) => s.name === selectedName);

  if (visible.length === 0) {
    return (
      <tbody>
        <tr>
          <td colSpan={span} className="px-3 py-6 text-center text-sm text-ink-500">
            No variables match this filter.
          </td>
        </tr>
      </tbody>
    );
  }

  return (
    <>
      <tbody>
        <tr>
          <td colSpan={span} className="border-b border-ink-200 bg-white p-0">
            <div role="tablist" aria-label="Form sections" className={`flex gap-0.5 px-2 pt-1 ${markAi ? "flex-wrap" : "overflow-x-auto"}`}>
              {visible.map((section) => {
                const selected = section.name === selectedName;
                return (
                  <button
                    key={section.name}
                    type="button"
                    role="tab"
                    id={`section-tab-${section.name}`}
                    aria-selected={selected}
                    aria-controls={`section-panel-${section.name}`}
                    onClick={() => setActiveSection(section.name)}
                    className={`-mb-px inline-flex min-h-9 shrink-0 items-center gap-2 border-b-2 px-3 text-xs font-semibold uppercase tracking-wide transition-colors ${selected ? "border-brand-600 text-brand-800" : "border-transparent text-ink-600 hover:bg-ink-50 hover:text-ink-900"}`}
                  >
                    {section.name}
                    <span className={`rounded px-1.5 py-px text-[0.6875rem] font-medium normal-case tracking-normal tabular-nums ${selected ? "bg-brand-100 text-brand-800" : "bg-ink-100 text-ink-600"}`}>
                      {section.answered}/{section.fields.length}
                    </span>
                    <ConflictBadge count={conflicts ? section.fields.filter((f) => conflicts.byField.has(f.key)).length : 0} />
                  </button>
                );
              })}
            </div>
          </td>
        </tr>
      </tbody>
      <tbody id={selectedName ? `section-panel-${selectedName}` : undefined} role="tabpanel" aria-labelledby={selectedName ? `section-tab-${selectedName}` : undefined}>
        {active?.rows.map((field) => {
          const applicable = applies(field, values);
          const error = errors[field.key];
          const note = hospitalNote(hospital, field.key, values[field.key]);
          const aiFilled = markAi && fromAi.has(field.key) && !isEmptyValue(values[field.key]);
          const stillBlank = markAi && isEmptyValue(values[field.key]);
          const changed = markAi && !stillBlank && Boolean(edited?.has(field.key));
          const clash = conflicts?.byField.get(field.key);
          return (
            <tr key={field.key} data-field={field.key} className={`group/row border-b border-ink-100 ${clash ? "bg-amber-50" : `focus-within:bg-brand-50/60 hover:bg-brand-50/30 ${aiFilled ? "bg-emerald-50" : stillBlank || changed ? "bg-white" : applicable ? "" : "bg-ink-50/70"}`}`}>
              <th scope="row" className={`${markAi ? "w-[42%]" : "w-[32%]"} border-b border-ink-100 px-3 py-1 text-left align-middle text-[0.8125rem] font-medium text-ink-800`}>
                {labelOf(field)}
                {field.required && (
                  <span aria-hidden="true" className="text-red-700">
                    {" "}
                    *
                  </span>
                )}
                {aiFilled && <span className="mt-0.5 block w-fit rounded border border-emerald-300 bg-emerald-100 px-1.5 py-px text-[0.6875rem] font-semibold text-emerald-900">Filled by AI</span>}
                {changed && <span className="mt-0.5 block w-fit rounded border border-brand-200 bg-brand-50 px-1.5 py-px text-[0.6875rem] font-semibold text-brand-800">Edited</span>}
                {stillBlank && <span className="block text-[0.6875rem] font-medium text-ink-500">Still blank</span>}
              </th>
              <td className={`${markAi ? "w-[58%] p-1.5" : "w-[30%] p-0.5"} border-b border-l border-ink-100 align-middle`}>
                <ValueCell
                  field={field}
                  value={values[field.key]}
                  onChange={(v) => {
                    if (onlyBlank && !kept.has(field.key)) setKept(new Set(kept).add(field.key));
                    if (markAi && selectedName && activeSection !== selectedName) setActiveSection(selectedName);
                    onChange(setIn(values, [field.key], v));
                  }}
                  editable={editable}
                  review={markAi}
                />
                {clash && conflicts && <ConflictChoice field={field} conflict={clash} conflicts={conflicts} />}
                {note?.kind === "from" && <span className="mx-2 mb-1 inline-block rounded border border-cyan-200 bg-cyan-50 px-1.5 py-px text-[0.6875rem] font-semibold text-cyan-900">From hospital</span>}
                {note && note.kind !== "from" && <p className="mx-2 mb-1 text-xs text-amber-800">{note.text}</p>}
                {error && error !== "required" && <p className="mx-2 mb-1 text-xs font-medium text-red-700">{error}</p>}
                {error === "required" && showRequired && editable && isEmptyValue(values[field.key]) && <p className="mx-2 mb-1 text-xs font-medium text-red-700">Needed before sending</p>}
              </td>
              {!markAi && <td className="border-b border-l border-ink-100 px-3 py-1 align-middle text-xs leading-snug text-ink-500">{describe(field, flat)}</td>}
            </tr>
          );
        })}
      </tbody>
    </>
  );
}

interface RowsProps {
  filter: string;
  onlyBlank: boolean;
  markAi: boolean;
  section: [string | null, (name: string) => void];
  sources?: Sources;
}

function createForm(regNo: string, templateKey: string, uploadId: string): Promise<RecordDetail> {
  const body = new FormData();
  body.append("meta", JSON.stringify({ reg_no: regNo, template_key: templateKey, client_upload_id: uploadId, from_hospital: false }));
  return api<RecordDetail>("/records", { method: "POST", body });
}

/** A form with no record yet, shown so the first answer can be typed straight in. Its id is empty until it is saved. */
function unsavedForm(regNo: string, template: TemplateOut): RecordDetail {
  return {
    id: "", reg_no: regNo, template_key: template.key, template_title: template.title, template_version: template.version,
    status: "draft", extraction_status: "not_applicable", document_date: null, created_by_id: 0, created_by_name: "",
    created_at: "", updated_at: "", last_event: null, ai_amber: 0, ai_red: 0, sent_to_admin: false,
    values: {}, extraction: null, extraction_queued_at: null, row_version: 0, files: [], events: [], template,
    errors: [], duplicate_of: [], hospital_snapshot: null, hospital_sync: null,
  };
}

/** One saved record, edited in place: the cells are its form fields and save by themselves, as on the record page. */
function LiveRows({ record: r, filter, onlyBlank, markAi, section, sources, onCreated }: RowsProps & { record: RecordDetail; onCreated?: (id: string) => void }) {
  const span = markAi ? 2 : 3;
  const me = useCurrentUser();
  const queryClient = useQueryClient();
  const [values, setValues] = useState(r.values);
  const [synced, setSynced] = useState(r);
  const [conflict, setConflict] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [uploadId] = useState(newId);
  const [settling, setSettling] = useState(false);
  const desk = useDesk();

  const latest = useRef(r);
  if (r.id && r.row_version >= latest.current.row_version) latest.current = r;
  const onScreen = useRef(values);
  onScreen.current = values;
  const ownVersion = useRef(r.row_version);
  if (r.id && (synced.row_version !== r.row_version || synced.id !== r.id)) {
    setSynced(r);
    // On the review desk the AI may fill blanks while the doctor types: keep what was typed.
    if (ownVersion.current !== r.row_version || synced.id !== r.id) setValues(markAi ? rebase(synced.values, values, r.values) : r.values);
  }

  const editable = canEdit(me.role, r.status);
  const changedSince = (now: Record<string, unknown>, saved: RecordDetail) =>
    saved.id ? !sameValues(now, saved.values) : Object.values(now).some((v) => !isEmptyValue(v));
  const isDirty = () => changedSince(onScreen.current, latest.current);
  const errors = Object.fromEntries(r.errors.map((e) => [e.path, e.message]));
  const isHospital = Boolean(r.template.definition.hospital);
  const ai = markAi ? aiChartFields(r, values) : null;

  function adopt(created: RecordDetail, base: Record<string, unknown>) {
    const merged = rebase(base, onScreen.current, created.values);
    onScreen.current = isHospital ? withDerived(merged) : merged;
    latest.current = created;
    ownVersion.current = created.row_version;
    setSynced(created);
    setValues(onScreen.current);
  }

  async function saveNow(): Promise<boolean> {
    try {
      let createdId: string | null = null;
      if (!latest.current.id) {
        let created: RecordDetail;
        try {
          created = await createForm(r.reg_no, r.template_key, uploadId);
        } catch (e) {
          // The AI started this form in the meantime.
          if (!(e instanceof ApiError && e.status === 409)) throw e;
          const patient = await api<PatientDetail>(`/patients/${encodeURIComponent(r.reg_no)}`);
          const existing = patient.records.find((row) => row.template_key === r.template_key);
          if (!existing) throw e;
          created = await api<RecordDetail>(`/records/${existing.id}`);
        }
        adopt(created, {});
        createdId = created.id;
        desk?.savers.own.set(created.id, created.row_version);
        queryClient.setQueryData(["record", created.id], created);
      }
      const patch = () => api<RecordDetail>(`/records/${latest.current.id}/values`, { method: "PATCH", body: json({ row_version: latest.current.row_version, values: onScreen.current }) });
      let updated: RecordDetail;
      try {
        updated = await patch();
      } catch (e) {
        if (!(markAi && e instanceof ApiError && e.status === 409 && e.message === CONFLICT)) throw e;
        const newer = await api<RecordDetail>(`/records/${latest.current.id}`);
        adopt(newer, latest.current.values);
        updated = await patch();
      }
      ownVersion.current = updated.row_version;
      latest.current = updated;
      desk?.savers.own.set(updated.id, updated.row_version);
      setProblem(null);
      queryClient.setQueryData(["record", updated.id], updated);
      void queryClient.invalidateQueries({ queryKey: ["records"] });
      if (createdId || markAi || r.conflict_count) void queryClient.invalidateQueries({ queryKey: ["patients"] });
      if (createdId) onCreated?.(createdId);
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.message === CONFLICT) setConflict(true);
      else if (e instanceof ApiError) setProblem(e.message);
      return false;
    }
  }

  const { state, flush } = useAutosave({ isDirty, save: saveNow, enabled: editable && !conflict, watch: values });
  const saver = useSaver(async () => !editable || (!conflict && !settling && (await flush()) && (await flush())));

  const finalSave = useRef(() => {});
  finalSave.current = () => {
    if (editable && !conflict && isDirty() && !saver.gone(latest.current.id)) saver.leave(desk ? flush() : saveNow());
  };
  useEffect(() => () => finalSave.current(), []);

  const target = desk?.target;
  const setSection = section[1];
  useEffect(() => {
    if (!desk || !target?.path || target.recordId !== r.id || !desk.savers.take(target)) return;
    const field = r.template.definition.fields.find((f) => f.key === target.path);
    if (field) setSection(field.section ?? "General");
    revealField(target.path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, r.id]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (isDirty()) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function settle(field: string, keep: "current" | "new") {
    setSettling(true);
    setProblem(null);
    try {
      const base = latest.current;
      const updated = await api<RecordDetail>(`/records/${base.id}/chart-conflict`, { method: "POST", body: json({ row_version: base.row_version, field, keep }) });
      const merged = rebase(base.values, onScreen.current, updated.values);
      onScreen.current = merged;
      latest.current = updated;
      ownVersion.current = updated.row_version;
      setSynced(updated);
      setValues(merged);
      saver.saved(updated);
      queryClient.setQueryData(["record", updated.id], updated);
      void queryClient.invalidateQueries({ queryKey: ["records"] });
      void queryClient.invalidateQueries({ queryKey: ["patients"] });
    } catch (e) {
      setProblem(e instanceof ApiError && e.status === 409 ? "This form just changed. Check the answer and choose again." : e instanceof Error ? e.message : "Could not save your choice");
      void queryClient.invalidateQueries({ queryKey: ["record", r.id] });
    } finally {
      setSettling(false);
    }
  }

  const dirty = changedSince(values, r.id ? r : latest.current);
  // An answer being typed settles its own conflict once saved.
  const open = editable && r.status === "draft" ? (r.extraction?.conflicts ?? []).filter((c) => sameValues(values[c.field], r.values[c.field])) : [];
  const conflicts: Conflicts | undefined =
    open.length > 0 ? { byField: new Map(open.map((c) => [c.field, c])), busy: settling || dirty || state === "saving", settle: (f, k) => void settle(f, k), sources } : undefined;
  return (
    <>
      <tbody>
        <tr>
          <td colSpan={span} className="border-b border-ink-200 bg-white px-3 py-1.5 text-xs">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {editable ? (
                state === "error" ? (
                  <span className="inline-flex items-center gap-1.5 font-medium text-amber-800">
                    <CloudOff aria-hidden="true" className="size-3.5" />
                    Not saved yet, check the connection
                  </span>
                ) : dirty || state === "saving" ? (
                  <span className="inline-flex items-center gap-1.5 text-ink-600">
                    <Loader2 aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" />
                    Saving…
                  </span>
                ) : markAi && state !== "saved" ? (
                  <span className="inline-flex items-center gap-1.5 font-medium text-brand-800">
                    <Pencil aria-hidden="true" className="size-3.5" />
                    {r.id ? "Edit any answer or fill in a blank. Changes save automatically." : "Nothing recorded yet. Type or choose an answer to start this form."}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-ink-600">
                    <Check aria-hidden="true" className="size-3.5 text-emerald-600" />
                    {state === "saved" ? "All changes saved" : "Edit any value in the table; it saves by itself"}
                  </span>
                )
              ) : (
                <span className="inline-flex items-center gap-1.5 text-ink-600">
                  <Lock aria-hidden="true" className="size-3.5" />
                  Read only while the record is {r.status === "pending_admin" ? "with the admin" : r.status === "approved" ? "approved" : r.status === "processing" ? "being read" : "locked"}.
                  {markAi && me.role === "doctor" && (r.status === "approved" ? " An admin can reopen it for editing." : r.status === "pending_admin" ? " An admin can send it back for editing." : "")}
                </span>
              )}
              {problem && <span className="font-medium text-red-700">{problem}</span>}
              {!markAi && (r.extraction?.from_documents?.length ?? 0) > 0 && (
                <span className="text-ink-600">Some answers were filled from uploaded documents. Check each tab before sending to the admin.</span>
              )}
              {conflict && (
                <span className="inline-flex items-center gap-2 font-medium text-red-700">
                  {CONFLICT}
                  <button
                    type="button"
                    className={quietButton}
                    onClick={() => {
                      setConflict(false);
                      ownVersion.current = -1;
                      void queryClient.invalidateQueries({ queryKey: ["record", r.id] });
                    }}
                  >
                    Reload
                  </button>
                </span>
              )}
            </div>
          </td>
        </tr>
      </tbody>
      <VariableRows
        fields={r.template.definition.fields}
        values={values}
        onChange={(v) => setValues(isHospital ? withDerived(v) : v)}
        errors={errors}
        editable={editable}
        hospital={r.hospital_snapshot}
        filter={filter}
        onlyBlank={onlyBlank}
        fromAi={ai?.filled ?? new Set()}
        edited={ai?.edited}
        section={section}
        markAi={markAi}
        conflicts={conflicts}
      />
    </>
  );
}

/** A form that began empty on the review desk. One editor stays mounted from the first keystroke on. */
function NewFormRows({ blank, recordId, ...rows }: RowsProps & { blank: RecordDetail; recordId: string | null }) {
  const [created, setCreated] = useState<string | null>(null);
  const id = created ?? recordId;
  const record = useQuery({ queryKey: ["record", id], queryFn: () => api<RecordDetail>(`/records/${id}`), enabled: Boolean(id) });
  return <LiveRows record={(id && record.data) || blank} onCreated={setCreated} {...rows} />;
}

function RecordRows({ recordId, ...rows }: RowsProps & { recordId: string }) {
  const record = useRecord(recordId);
  const span = rows.markAi ? 2 : 3;
  if (record.isPending)
    return (
      <tbody>
        <tr>
          <td colSpan={span} className="px-3 py-6 text-center text-sm text-ink-500">
            Loading…
          </td>
        </tr>
      </tbody>
    );
  if (record.isError)
    return (
      <tbody>
        <tr>
          <td colSpan={span} className="px-3 py-3 text-sm text-red-700">
            {record.error.message}
          </td>
        </tr>
      </tbody>
    );
  return <LiveRows key={record.data.id} record={record.data} {...rows} />;
}

const when = (r: RecordSummary) => r.document_date ?? r.created_at.slice(0, 10);

/** One form of the patient's record: toolbar + variables. A form with no record yet lists them blank. */
function FormPanel({ meta, template, records, regNo, canCreate, filter, onlyBlank, markAi, sources }: { sources: Sources; meta: (typeof FORMS)[number]; template: TemplateOut; records: RecordSummary[]; regNo: string; canCreate: boolean; filter: string; onlyBlank: boolean; markAi: boolean }) {
  const queryClient = useQueryClient();
  const me = useCurrentUser();
  const desk = useDesk();
  const target = desk?.target?.formKey === template.key ? desk.target : null;
  const sorted = useMemo(() => [...records].sort((a, b) => when(a).localeCompare(when(b)) || a.created_at.localeCompare(b.created_at)), [records]);
  // Open on the update that has conflicts to settle.
  const [picked, setPicked] = useState<string | null>(() => target?.recordId ?? (markAi ? (records.find((r) => r.conflict_count)?.id ?? null) : null));
  const [followed, setFollowed] = useState(target?.n);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const section = useState<string | null>(null);
  const [blank, setBlank] = useState(() => (markAi && canCreate && records.length === 0 ? unsavedForm(regNo, template) : null));
  const [round, setRound] = useState(0);
  if (target && target.n !== followed) {
    setFollowed(target.n);
    // The editor that started this form stays mounted; only another update needs picking.
    if (!(blank && records.length === 1)) setPicked(target.recordId);
  }
  const current = sorted.find((r) => r.id === picked) ?? sorted.at(-1);
  const repeats = Boolean(template.definition.repeats);
  const rows: RowsProps = { filter, onlyBlank, markAi, section, sources };
  const sticky = markAi ? "top-0" : "top-[7.5rem]";

  async function start() {
    setBusy(true);
    setProblem(null);
    try {
      const created = await createForm(regNo, template.key, newId());
      await queryClient.invalidateQueries({ queryKey: ["patients"] });
      void queryClient.invalidateQueries({ queryKey: ["records"] });
      setPicked(created.id);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "Could not start this form");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-md border border-ink-200 bg-white shadow-panel">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-navy-800 bg-navy-900 px-3 py-2 text-white">
        <span className="text-sm font-semibold">{meta.title}</span>
        {current && <StatusBadge status={current.status} />}
        {repeats && sorted.length > 0 && (
          <label className="flex items-center gap-1.5 text-xs text-white/70">
            Update
            <select value={current?.id ?? ""} onChange={(e) => setPicked(e.target.value)} className="h-7 rounded border border-white/20 bg-white/10 px-1.5 text-xs text-white focus:outline-none">
              {sorted.map((r, i) => (
                <option key={r.id} value={r.id} className="text-ink-900">
                  {i + 1} · {dateLabel(when(r))}
                </option>
              ))}
            </select>
          </label>
        )}
        {!markAi && <span className="hidden text-xs text-white/55 xl:inline">{meta.note}</span>}
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {desk && current && canDelete(me, current) && (
            <DeleteButton
              key={current.id}
              recordId={current.id}
              what="form"
              onDeleted={() => {
                desk.onDeleted(current.id);
                setPicked(null);
                setRound((n) => n + 1);
                setBlank(markAi && canCreate && sorted.length === 1 ? unsavedForm(regNo, template) : null);
              }}
            />
          )}
          {canCreate && (sorted.length === 0 ? !blank : repeats) && (
            <button type="button" disabled={busy} onClick={() => void start()} className="inline-flex min-h-8 items-center gap-1 rounded border border-white/30 bg-white/10 px-2.5 text-xs font-semibold text-white hover:bg-white/20 disabled:opacity-50">
              <Plus aria-hidden="true" className="size-3.5" />
              {sorted.length === 0 ? "Start record" : "New update"}
            </button>
          )}
        </span>
        {problem && <p className="basis-full text-xs font-medium text-red-200">{problem}</p>}
      </div>

      <table className="w-full table-fixed border-separate border-spacing-0 text-sm">
        <caption className="sr-only">
          {meta.title}: study variables with values and allowed categories
        </caption>
        <thead>
          <tr>
            <th scope="col" className={`sticky ${sticky} z-10 ${markAi ? "w-[42%]" : "w-[32%]"} border-b border-ink-300 bg-ink-100 px-3 py-2 text-left text-[0.6875rem] font-semibold uppercase tracking-wider text-ink-700`}>
              Variable
            </th>
            <th scope="col" className={`sticky ${sticky} z-10 ${markAi ? "w-[58%]" : "w-[30%]"} border-b border-l border-ink-300 bg-ink-100 px-3 py-2 text-left text-[0.6875rem] font-semibold uppercase tracking-wider text-ink-700`}>
              Value
            </th>
            {!markAi && (
              <th scope="col" className="sticky top-[7.5rem] z-10 border-b border-l border-ink-300 bg-ink-100 px-3 py-2 text-left text-[0.6875rem] font-semibold uppercase tracking-wider text-ink-700">
                Categories / measurement
              </th>
            )}
          </tr>
        </thead>
        {blank && !picked ? (
          <NewFormRows key={round} blank={blank} recordId={current?.id ?? null} {...rows} />
        ) : current ? (
          <RecordRows recordId={current.id} {...rows} />
        ) : (
          <>
            <tbody>
              <tr>
                <td colSpan={markAi ? 2 : 3} className="border-b border-ink-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900">
                  Nothing recorded yet. {canCreate ? "Use Start record to begin entering these variables." : "A doctor starts this record."}
                </td>
              </tr>
            </tbody>
            <VariableRows fields={template.definition.fields} values={{}} onChange={() => {}} errors={{}} editable={false} hospital={null} filter={filter} onlyBlank={onlyBlank} fromAi={new Set()} section={section} markAi={markAi} />
          </>
        )}
      </table>
    </div>
  );
}

/** The patient's whole record as form tabs: one study form visible at a time, values edited in place. */
export function PatientRecordTable({ patient, markAi = false, onShowDocument }: { patient: PatientDetail; markAi?: boolean; onShowDocument?: (id: string) => void }) {
  const me = useCurrentUser();
  const templates = useTemplates();
  const [filter, setFilter] = useState("");
  const [onlyBlank, setOnlyBlank] = useState(false);
  const available = useMemo(
    () => FORMS.filter((meta) => (templates.data ?? []).some((t) => t.key === meta.key)),
    [templates.data],
  );
  const target = useDesk()?.target ?? null;
  const [activeKey, setActiveKey] = useState<string | null>(target?.formKey ?? null);
  const [followed, setFollowed] = useState(target?.n);
  if (target && target.n !== followed) {
    setFollowed(target.n);
    setActiveKey(target.formKey);
    setFilter("");
    setOnlyBlank(false);
  }
  const selectedKey = activeKey && available.some((f) => f.key === activeKey) ? activeKey : available[0]?.key ?? null;

  if (templates.isPending) return <ListSkeleton rows={6} />;
  if (templates.isError) return <Notice tone="error">{templates.error.message}</Notice>;
  if (!selectedKey) return <Notice tone="info">No study forms are loaded yet.</Notice>;

  const activeMeta = available.find((f) => f.key === selectedKey)!;
  const activeTemplate = (templates.data ?? []).find((t) => t.key === selectedKey)!;
  const activeRecords = patient.records.filter((r) => r.template_key === selectedKey);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <label className="relative block w-full max-w-xs">
          <span className="sr-only">Filter variables</span>
          <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-500" />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter variables…" autoComplete="off" className="block min-h-10 w-full rounded border border-ink-300 bg-white pl-8 pr-2.5 text-sm placeholder:text-ink-500 focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-600/20 md:min-h-8" />
        </label>
        <label className="inline-flex min-h-8 cursor-pointer items-center gap-2 text-sm text-ink-700">
          <input type="checkbox" checked={onlyBlank} onChange={(e) => setOnlyBlank(e.target.checked)} className="size-4 rounded border-ink-300 accent-brand-700" />
          Show only blank variables
        </label>
        <span className="ml-auto text-xs text-ink-500">
          <span className="text-red-700">*</span> required before sending to the admin
        </span>
      </div>

      <div role="tablist" aria-label="Study forms" className={`flex gap-0.5 border-b border-ink-200 ${markAi ? "flex-wrap" : "overflow-x-auto"}`}>
        {available.map((meta) => {
          const selected = meta.key === selectedKey;
          const rows = patient.records.filter((r) => r.template_key === meta.key);
          const count = rows.length;
          return (
            <button
              key={meta.key}
              type="button"
              role="tab"
              id={`form-tab-${meta.key}`}
              aria-selected={selected}
              aria-controls={`form-panel-${meta.key}`}
              onClick={() => setActiveKey(meta.key)}
              className={`-mb-px inline-flex min-h-10 shrink-0 items-center gap-2 border-b-2 px-4 text-sm font-semibold transition-colors ${selected ? "border-brand-600 text-brand-800" : "border-transparent text-ink-600 hover:bg-ink-100 hover:text-ink-900"}`}
            >
              {meta.title}
              {count > 0 && <span className="rounded bg-ink-200/70 px-1.5 py-px text-[0.6875rem] tabular-nums text-ink-700">{count}</span>}
              <ConflictBadge count={conflictCount(rows)} />
            </button>
          );
        })}
      </div>

      <div role="tabpanel" id={`form-panel-${selectedKey}`} aria-labelledby={`form-tab-${selectedKey}`}>
        <FormPanel key={selectedKey} meta={activeMeta} template={activeTemplate} records={activeRecords} regNo={patient.reg_no} canCreate={me.role === "doctor"} filter={filter} onlyBlank={onlyBlank} markAi={markAi} sources={{ regNo: patient.reg_no, ids: new Set(patient.records.map((r) => r.id)), show: onShowDocument }} />
      </div>
    </div>
  );
}
