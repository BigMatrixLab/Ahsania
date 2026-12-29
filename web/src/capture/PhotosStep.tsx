import { Camera, FileUp, FolderOpen, Image as ImageIcon, X } from "lucide-react";
import { useRef, useState, type ChangeEvent } from "react";
import { isBlurry } from "../imaging/blur";
import type { PreparedPage } from "../imaging/render";
import { newId } from "../storage/id";
import { Notice } from "../ui/Notice";
import { listSurface, quietButton, secondaryButton } from "../ui/styles";
import { addCameraPage, MAX_BULK_FILES, MAX_PAGES, openCameraDoc, prepareFilePages, release, toDraft, type UploadDoc } from "./bulk";
import { CropEditor } from "./CropEditor";

interface Props {
  docs: UploadDoc[];
  onChange: (docs: UploadDoc[]) => void;
  disabled?: boolean;
  /** True while files are being opened or a photo is being cropped. */
  onBusy: (busy: boolean) => void;
}

/** Prescriptions and reports for one patient: each file is a document, photos taken in a row are one. */
export function PhotosStep({ docs, onChange, disabled, onBusy }: Props) {
  const [editing, setEditing] = useState<ImageBitmap | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [opening, setOpening] = useState(false);
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const filesRef = useRef<HTMLInputElement>(null);

  function onFiles(event: ChangeEvent<HTMLInputElement>) {
    const picked = [...(event.target.files ?? [])];
    event.target.value = "";
    void addFiles(picked);
  }

  async function addFiles(picked: File[]) {
    if (picked.length === 0 || opening || disabled) return;
    const problems: string[] = [];
    setErrors([]);
    setOpening(true);
    onBusy(true);
    const next = [...docs];
    for (const file of picked) {
      if (next.length >= MAX_BULK_FILES) {
        problems.push(`One upload can hold ${MAX_BULK_FILES} documents. The extra files were left out.`);
        break;
      }
      try {
        const pages = (await prepareFilePages(file)).map(toDraft);
        next.push({ id: newId(), name: file.name, pages, fromCamera: false });
        onChange([...next]);
      } catch (e) {
        problems.push(`${file.name}: ${e instanceof Error ? e.message : "This file could not be opened."}`);
      }
    }
    setErrors(problems);
    setOpening(false);
    onBusy(false);
  }

  async function onPhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setErrors([]);
    try {
      setEditing(await createImageBitmap(file, { imageOrientation: "from-image" }));
      onBusy(true);
    } catch {
      setErrors(["This photo could not be opened. Take it again."]);
    }
  }

  function closeEditor(page?: PreparedPage) {
    editing?.close();
    setEditing(null);
    onBusy(false);
    if (page) onChange(addCameraPage(docs, toDraft(page)));
  }

  function remove(doc: UploadDoc) {
    release(doc);
    onChange(docs.filter((d) => d.id !== doc.id));
  }

  function removePage(doc: UploadDoc, pageId: string) {
    if (doc.pages.length === 1) return remove(doc);
    const page = doc.pages.find((p) => p.id === pageId);
    if (page) URL.revokeObjectURL(page.url);
    onChange(docs.map((d) => (d.id === doc.id ? { ...d, pages: d.pages.filter((p) => p.id !== pageId) } : d)));
  }

  if (editing) return <CropEditor bitmap={editing} onCancel={() => closeEditor()} onDone={closeEditor} />;

  const locked = disabled || opening;
  const full = docs.length >= MAX_BULK_FILES;
  const camera = openCameraDoc(docs);
  return (
    <div className="space-y-3">
      <div
        data-testid="drop-zone"
        className="rounded-md border border-dashed border-ink-300 bg-white px-4 py-5 text-center"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void addFiles([...e.dataTransfer.files]);
        }}
      >
        <FileUp aria-hidden="true" className="mx-auto size-7 text-brand-700" />
        <p className="mt-2 font-medium text-ink-900">Add prescriptions and imaging reports together</p>
        <p className="mt-1 text-sm text-ink-700">Drop one or many photos and PDFs here. A PDF holding several visits is split into separate documents. Up to {MAX_PAGES} pages per file.</p>
        <div className="mt-4 grid gap-2 sm:flex sm:flex-wrap sm:justify-center">
          <button type="button" disabled={locked || (full && !camera)} onClick={() => cameraRef.current?.click()} className={secondaryButton}>
            <Camera aria-hidden="true" className="size-5" />
            {camera ? "Add a page with the camera" : "Take photo"}
          </button>
          <button type="button" disabled={locked || full} onClick={() => galleryRef.current?.click()} className={secondaryButton}>
            <ImageIcon aria-hidden="true" className="size-5" />
            Choose from gallery
          </button>
          <button type="button" disabled={locked || full} onClick={() => filesRef.current?.click()} className={secondaryButton}>
            <FolderOpen aria-hidden="true" className="size-5" />
            Files or PDF
          </button>
        </div>
      </div>
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" onChange={(e) => void onPhoto(e)} className="hidden" data-testid="camera-input" />
      <input ref={galleryRef} type="file" multiple accept="image/*" onChange={onFiles} className="hidden" data-testid="gallery-input" />
      <input ref={filesRef} type="file" multiple accept="image/*,application/pdf,.pdf" onChange={onFiles} className="hidden" data-testid="files-input" />
      {opening && <Notice role="status">Opening the files…</Notice>}
      {errors.length > 0 && (
        <Notice tone="error">
          {errors.map((message, i) => (
            <p key={i}>{message}</p>
          ))}
        </Notice>
      )}
      {docs.length > 0 && (
        <ul aria-label="Documents to upload" className={listSurface}>
          {docs.map((doc) => (
            <li key={doc.id} className="px-3.5 py-2.5">
              <div className="flex items-center gap-3">
                {!doc.fromCamera && <img src={doc.pages[0].url} alt="" className="h-14 w-11 shrink-0 rounded border border-ink-200 bg-ink-100 object-cover" />}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-ink-900">{doc.name}</p>
                  <p className="text-xs text-ink-600">
                    {doc.pages.length} {doc.pages.length === 1 ? "page" : "pages"}
                    {doc === camera && " · your next photo joins this document"}
                  </p>
                  {doc.pages.some((p) => isBlurry(p.blur)) && <p className="mt-0.5 text-xs font-medium text-amber-800">Looks blurry. A sharper photo reads better.</p>}
                </div>
                <button
                  type="button"
                  disabled={locked}
                  aria-label={`Remove ${doc.name}`}
                  onClick={() => remove(doc)}
                  className="grid size-10 shrink-0 place-items-center rounded text-ink-600 transition-colors hover:bg-red-50 hover:text-red-700 disabled:opacity-50"
                >
                  <X aria-hidden="true" className="size-5" />
                </button>
              </div>
              {doc.fromCamera && (
                <ol className="mt-2 flex flex-wrap gap-2">
                  {doc.pages.map((page, i) => (
                    <li key={page.id} className="relative">
                      <img src={page.url} alt={`Page ${i + 1}`} className="h-28 w-22 rounded border border-ink-200 bg-ink-100 object-contain" />
                      {doc.pages.length > 1 && (
                        <button
                          type="button"
                          disabled={locked}
                          aria-label={`Remove page ${i + 1}`}
                          onClick={() => removePage(doc, page.id)}
                          className="absolute right-1 top-1 grid size-8 place-items-center rounded-full bg-white/95 text-ink-800 shadow-float hover:text-red-700"
                        >
                          <X aria-hidden="true" className="size-4" />
                        </button>
                      )}
                    </li>
                  ))}
                </ol>
              )}
              {doc === camera && !full && (
                <button type="button" disabled={locked} className={`${quietButton} mt-1`} onClick={() => onChange(docs.map((d) => (d.id === doc.id ? { ...d, closed: true } : d)))}>
                  Done with this document
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
