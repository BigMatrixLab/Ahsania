import type { FieldDef, ReadingWarning } from "../api/types";
import { Notice } from "../ui/Notice";
import { labelOfPath } from "./fieldPaths";

/** "page 2", "pages 1 and 3", "pages 1, 2 and 4" */
export function pageList(pages: number[]): string {
  if (pages.length === 1) return `page ${pages[0]}`;
  return `pages ${pages.slice(0, -1).join(", ")} and ${pages[pages.length - 1]}`;
}

/** What reading the photo could not settle: shown to the doctor and then the admin, until the record is approved. */
export function ReadingWarnings({ warnings, fields, onGoTo }: { warnings: ReadingWarning[]; fields: FieldDef[]; onGoTo: (path: string) => void }) {
  if (warnings.length === 0) return null;
  return (
    <Notice tone="warn">
      <p className="font-semibold">Check before approving</p>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        {warnings.map((w, i) => (
          <li key={i}>
            {w.type === "page_not_read" && `Page ${w.pages[0]} could not be read. Check the photo and type what is missing.`}
            {w.type === "page_cut_off" && `Page ${w.pages[0]} was not fully read. Check it against the photo.`}
            {w.type === "pages_differ" && w.field && (
              <>
                <button type="button" onClick={() => onGoTo(w.field!)} className="font-semibold underline underline-offset-2">
                  {labelOfPath(fields, w.field)}
                </button>
                {`: ${pageList(w.pages)} do not say the same. The answer from page ${w.pages[0]} was filled in.`}
              </>
            )}
          </li>
        ))}
      </ul>
    </Notice>
  );
}
