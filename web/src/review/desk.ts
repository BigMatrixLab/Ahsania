import { createContext, useContext, useEffect, useRef } from "react";
import type { SourceBox } from "../api/types";

/** A place on the patient screen to jump to. `n` changes on every jump. */
export interface Target {
  recordId: string;
  formKey: string;
  path?: string;
  n: number;
}

/** Lets the approval bar save whatever the open editor still holds. */
export class Savers {
  private open = new Set<() => Promise<boolean>>();
  private leaving = new Set<Promise<unknown>>();
  /** Versions this screen wrote itself, which may be ahead of the patient's list. */
  readonly own = new Map<string, number>();
  readonly deleted = new Set<string>();
  private jumped = 0;

  add(save: () => Promise<boolean>) {
    this.open.add(save);
    return () => void this.open.delete(save);
  }

  track(save: Promise<unknown>) {
    const done = save.catch(() => false).finally(() => this.leaving.delete(done));
    this.leaving.add(done);
  }

  async flush(): Promise<boolean> {
    await Promise.all(this.leaving);
    const results = await Promise.all([...this.open].map((save) => save()));
    return results.every(Boolean);
  }

  /** True once per jump, so coming back to a tab later does not jump again. */
  take(target: Target): boolean {
    if (target.n <= this.jumped) return false;
    this.jumped = target.n;
    return true;
  }
}

export interface Desk {
  savers: Savers;
  target: Target | null;
  showRequired: boolean;
  onDeleted: (id: string) => void;
  onMarks: (marks: SourceBox[]) => void;
}

export const DeskContext = createContext<Desk | null>(null);
export const useDesk = () => useContext(DeskContext);

export function useSaver(save: () => Promise<boolean>) {
  const savers = useDesk()?.savers;
  const latest = useRef(save);
  latest.current = save;
  useEffect(() => savers?.add(() => latest.current()), [savers]);
  return {
    leave: (pending: Promise<unknown>) => savers?.track(pending),
    saved: (r: { id: string; row_version: number }) => savers?.own.set(r.id, r.row_version),
    gone: (id: string) => Boolean(savers?.deleted.has(id)),
  };
}

/** Bring a field into view once its tab has rendered. */
export function revealField(path: string) {
  requestAnimationFrame(() => {
    const field = [...document.querySelectorAll<HTMLElement>("[data-field]")].find((el) => el.dataset.field === path);
    if (!field) return;
    field.closest("[hidden]")?.closest("section")?.querySelector<HTMLElement>('button[aria-expanded="false"]')?.click();
    requestAnimationFrame(() => {
      field.scrollIntoView?.({ block: "center" });
      field.querySelector<HTMLElement>("input, select, textarea")?.focus({ preventScroll: true });
    });
  });
}
