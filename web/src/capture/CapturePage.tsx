import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useCurrentUser } from "../auth/RequireAuth";
import { useOutbox } from "../outbox/OutboxContext";
import { enqueue, flushOutbox } from "../outbox/outbox";
import { Notice } from "../ui/Notice";
import { PageHeader } from "../ui/PageHeader";
import { primaryButton, secondaryButton, sectionTitle } from "../ui/styles";
import { release, UPLOAD_TEMPLATE, type UploadDoc } from "./bulk";
import { normalizeRegNo, PatientStep } from "./PatientStep";
import { PhotosStep } from "./PhotosStep";

/** The one way in for uploads: one patient, then all of their documents. */
export default function CapturePage() {
  const me = useCurrentUser();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [params] = useSearchParams();
  const outbox = useOutbox();
  const [typed, setTyped] = useState(params.get("patient") ?? "");
  const [docs, setDocs] = useState<UploadDoc[]>([]);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const docsRef = useRef(docs);
  const sending = useRef(false);
  const regNo = normalizeRegNo(typed);

  useEffect(() => {
    docsRef.current = docs;
  }, [docs]);
  useEffect(() => () => docsRef.current.forEach(release), []);

  if (me.role !== "doctor") return <p>Only doctors can capture documents.</p>;

  async function upload() {
    if (!regNo || docs.length === 0 || sending.current) return;
    sending.current = true;
    setUploading(true);
    setError(null);
    const queued: { doc: UploadDoc; id: string }[] = [];
    try {
      for (const doc of docs) {
        const item = await enqueue({ reg_no: regNo, template_key: UPLOAD_TEMPLATE, fill_by_hand: false }, doc.pages.map((p) => p.blob), me.id);
        queued.push({ doc, id: item.id });
      }
    } catch {
      // What was queued will still go up, so only the rest stays here.
      queued.forEach(({ doc }) => release(doc));
      setDocs(docs.slice(queued.length));
      setError("These documents could not be saved on this device. Try again.");
      sending.current = false;
      setUploading(false);
      await outbox.refresh();
      return;
    }
    let results = await flushOutbox(me.id);
    if (queued.some(({ id }) => !results.has(id))) results = await flushOutbox(me.id); // a flush that started earlier did not include them
    await outbox.refresh();
    void client.invalidateQueries();

    const outcomes = queued.map(({ doc, id }) => ({ doc, result: results.get(id) }));
    const first = outcomes.find(({ result }) => result?.outcome === "done" && result.recordId)?.result?.recordId;
    const refused = outcomes.filter(({ result }) => result?.outcome === "fail");
    const review = first ? `/review?focus=${encodeURIComponent(first)}` : null;
    if (refused.length > 0) {
      docs.forEach(release);
      setDocs([]);
      setSent(review);
      setError(`Upload refused for ${refused.map(({ doc, result }) => `${doc.name} (${result?.error})`).join(", ")}. See the home screen.`);
      sending.current = false;
      setUploading(false);
    } else if (outcomes.some(({ result }) => result?.outcome !== "done")) {
      navigate("/", { state: { notice: "Saved on this device — it will upload when the connection is back." } });
    } else {
      navigate(review ?? "/review");
    }
  }

  const count = docs.length;
  return (
    <div className="max-w-3xl">
      <PageHeader title="Upload documents" subtitle="Enter the patient, then add their prescriptions and reports. The chart is filled in for you to check and edit." />
      <div className="space-y-6">
        <section aria-labelledby="step-patient">
          <h2 id="step-patient" className={`${sectionTitle} mb-2`}>
            1. Patient
          </h2>
          <PatientStep value={typed} onChange={setTyped} disabled={uploading} />
        </section>
        <section aria-labelledby="step-docs">
          <h2 id="step-docs" className={`${sectionTitle} mb-2`}>
            2. Documents
          </h2>
          {regNo || count > 0 || busy ? (
            <PhotosStep docs={docs} onChange={setDocs} disabled={uploading} onBusy={setBusy} />
          ) : (
            <p className="rounded-md border border-dashed border-ink-300 px-4 py-5 text-center text-sm text-ink-600">Enter the patient ID first.</p>
          )}
        </section>
        {error && (
          <div className="space-y-2">
            <Notice tone="error">{error}</Notice>
            {sent && (
              <Link to={sent} className={secondaryButton}>
                Go to Review uploads
              </Link>
            )}
          </div>
        )}
        {(regNo || count > 0) && (
          <div className="flex flex-wrap items-center gap-3 border-t border-ink-200 pt-4">
            <button type="button" disabled={!regNo || count === 0 || busy || uploading} onClick={() => void upload()} className={`${primaryButton} w-full sm:w-auto`}>
              {uploading && <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />}
              {uploading ? "Uploading…" : count > 0 ? `Upload ${count} ${count === 1 ? "document" : "documents"}${regNo ? ` for ${regNo}` : ""}` : "Upload"}
            </button>
            <p className="text-xs text-ink-600">You can edit any answer and fill in the blanks on Review uploads.</p>
          </div>
        )}
      </div>
    </div>
  );
}
