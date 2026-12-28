/**
 * Shared class recipes for the clinical (EHR) look: small radii, hairline rules, dense controls.
 * Controls are 36px tall on a desktop and 44px on a touch screen, so the same screens still work on a tablet.
 */
export const inputClass =
  "mt-1 block min-h-11 w-full rounded border border-ink-300 bg-white px-2.5 py-1.5 text-sm text-ink-900 placeholder:text-ink-500 transition-colors hover:border-ink-400 focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-600/20 disabled:bg-ink-100 disabled:text-ink-600 md:min-h-9";
export const primaryButton =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded border border-brand-700 bg-brand-700 px-3.5 py-1.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-brand-800 active:bg-brand-900 disabled:cursor-not-allowed disabled:opacity-50 md:min-h-9";
export const secondaryButton =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded border border-ink-300 bg-white px-3.5 py-1.5 text-sm font-medium text-ink-800 transition-colors hover:border-ink-400 hover:bg-ink-50 active:bg-ink-100 disabled:cursor-not-allowed disabled:opacity-50 md:min-h-9";
/** For actions that should not compete with the main one. */
export const quietButton =
  "inline-flex min-h-11 items-center justify-center gap-1.5 rounded px-2.5 py-1 text-sm font-medium text-brand-700 transition-colors hover:bg-brand-50 active:bg-brand-100 disabled:cursor-not-allowed disabled:opacity-50 md:min-h-8";
export const dangerButton =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded border border-red-700 bg-red-700 px-3.5 py-1.5 text-sm font-semibold text-white transition-colors hover:bg-red-800 active:bg-red-900 disabled:cursor-not-allowed disabled:opacity-50 md:min-h-9";
/** A standalone surface. */
export const card = "rounded-md border border-ink-200 bg-white p-4 shadow-panel";
/** A panel: a surface with a ruled header bar (see ui/Panel). */
export const panel = "overflow-hidden rounded-md border border-ink-200 bg-white shadow-panel";
export const panelHeader = "flex min-h-10 items-center gap-2 border-b border-ink-200 bg-ink-50 px-3.5 py-2";
export const panelTitle = "text-xs font-semibold uppercase tracking-wider text-ink-700";
/** A list whose rows share one surface and are separated by hairlines (records, patients). */
export const listSurface = "divide-y divide-ink-100 overflow-hidden rounded-md border border-ink-200 bg-white shadow-panel";
/** The column-header strip above a dense list. Hidden on a phone, where rows stack. */
export const listHead = "hidden items-center gap-3 border-b border-ink-200 bg-ink-50 px-3.5 py-2 text-[0.6875rem] font-semibold uppercase tracking-wider text-ink-600 md:grid";
export const pageTitle = "text-xl font-semibold tracking-tight text-ink-900";
export const sectionTitle = "text-sm font-semibold text-ink-900";
