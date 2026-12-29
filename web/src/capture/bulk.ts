import { isPdf, pdfToPages } from "../imaging/pdf";
import { preparePage, type PreparedPage } from "../imaging/render";
import { newId } from "../storage/id";
import type { PageDraft } from "./types";

/** The one upload type: prescriptions, clinic notes and imaging reports together. */
export const UPLOAD_TEMPLATE = "patient_documents";
/** The server takes at most 20 pages per record. */
export const MAX_PAGES = 20;
/** One batch stays small enough to watch. Each file is one document. */
export const MAX_BULK_FILES = 30;

/** One document waiting to be uploaded. */
export interface UploadDoc {
  id: string;
  name: string;
  pages: PageDraft[];
  /** Photographed here: the next photo joins it. */
  fromCamera: boolean;
  /** The doctor closed this camera document, so the next photo starts another. */
  closed?: boolean;
}

export function toDraft(page: PreparedPage): PageDraft {
  return { id: newId(), blob: page.blob, url: URL.createObjectURL(page.blob), width: page.width, height: page.height, blur: page.blur };
}

export function release(doc: UploadDoc) {
  doc.pages.forEach((page) => URL.revokeObjectURL(page.url));
}

/** The camera document the next photo joins, if the last thing added was a photo. */
export function openCameraDoc(docs: UploadDoc[]): UploadDoc | undefined {
  const last = docs[docs.length - 1];
  return last?.fromCamera && !last.closed && last.pages.length < MAX_PAGES ? last : undefined;
}

export function addCameraPage(docs: UploadDoc[], page: PageDraft): UploadDoc[] {
  const open = openCameraDoc(docs);
  if (open) return docs.map((doc) => (doc === open ? { ...doc, pages: [...doc.pages, page] } : doc));
  const n = docs.filter((doc) => doc.fromCamera).length + 1;
  return [...docs, { id: newId(), name: `Camera photos ${n}`, pages: [page], fromCamera: true }];
}

/** Turn one chosen file into the JPEG pages the server accepts. A PDF keeps its pages together. */
export async function prepareFilePages(file: File): Promise<PreparedPage[]> {
  if (isPdf(file)) {
    let result: Awaited<ReturnType<typeof pdfToPages>>;
    try {
      result = await pdfToPages(file, MAX_PAGES);
    } catch {
      throw new Error("This PDF could not be opened. It may be damaged or locked with a password.");
    }
    const { pages, total } = result;
    if (pages.length === 0) throw new Error("This PDF has no pages.");
    if (total > pages.length) throw new Error(`This PDF has ${total} pages. One document can hold at most ${MAX_PAGES} pages.`);
    return pages;
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error("This file could not be opened as a photo or PDF.");
  }
  try {
    return [await preparePage(bitmap, 0, null)];
  } finally {
    bitmap.close();
  }
}
