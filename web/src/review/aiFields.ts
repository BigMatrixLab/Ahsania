import type { RecordDetail } from "../api/types";
import { isEmptyValue, sameValues } from "../records/fieldPaths";

const FILLED = "filled from an uploaded document";

type Values = Record<string, unknown>;

const same = (a: unknown, b: unknown) => (isEmptyValue(a) && isEmptyValue(b)) || sameValues(a, b);

/** Chart fields that still hold what the AI filled in, and those a person changed afterwards. */
export function aiChartFields(record: Pick<RecordDetail, "extraction" | "events" | "values">, onScreen: Values): { filled: Set<string>; edited: Set<string> } {
  const sources = record.extraction?.from_documents ?? [];
  const events = record.events ?? [];
  const fills = events.flatMap((event, i) => (event.comment === FILLED ? [i] : []));
  const filled = new Set<string>();
  const edited = new Set<string>();
  // The latest fill of a field decides.
  const aiValue = new Map<string, unknown>();
  sources.forEach((source, n) => {
    const after = fills.length === sources.length ? fills[n] : -1;
    for (const key of source.fields) {
      // Accepting a conflicting value records it on the fill itself.
      const accepted = after >= 0 ? events[after].field_changes?.find((c) => c.path === key) : undefined;
      let original = accepted ? accepted.new : record.values[key];
      for (const event of accepted ? [] : events.slice(after + 1)) {
        const change = event.field_changes?.find((c) => c.path === key);
        if (change && !isEmptyValue(change.old)) {
          original = change.old;
          break;
        }
      }
      aiValue.set(key, original);
    }
  });
  for (const [key, original] of aiValue) (same(onScreen[key], original) ? filled : edited).add(key);
  return { filled, edited };
}

/** Put the answers changed on screen since `base` on top of a newer server copy. */
export function rebase(base: Values, onScreen: Values, server: Values): Values {
  const next = { ...server };
  for (const key of new Set([...Object.keys(base), ...Object.keys(onScreen)])) {
    if (!same(base[key], onScreen[key])) next[key] = onScreen[key] ?? null;
  }
  return next;
}
