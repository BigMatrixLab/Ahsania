import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { panel, panelHeader, panelTitle } from "./styles";

/** A titled block of a clinical screen: ruled header bar, optional count and actions, then the content. */
export function Panel({
  title,
  icon: Icon,
  count,
  actions,
  tone = "text-ink-700",
  children,
  flush = false,
  className = "",
}: {
  title: string;
  icon?: LucideIcon;
  count?: number;
  actions?: ReactNode;
  tone?: string;
  children: ReactNode;
  /** Content runs edge to edge (lists and tables) instead of sitting in padding. */
  flush?: boolean;
  className?: string;
}) {
  return (
    <section className={`${panel} ${className}`}>
      <header className={panelHeader}>
        {Icon && <Icon aria-hidden="true" className={`size-4 shrink-0 ${tone}`} />}
        <h2 className={`${panelTitle} ${tone}`}>{title}</h2>
        {count !== undefined && <span className="rounded bg-ink-200/70 px-1.5 py-px text-[0.6875rem] font-semibold tabular-nums text-ink-700">{count}</span>}
        {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
      </header>
      <div className={flush ? "" : "p-3.5"}>{children}</div>
    </section>
  );
}

/** One label/value pair of a chart: small caps label above, the value below. */
export function Datum({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[0.6875rem] font-semibold uppercase tracking-wider text-ink-500">{label}</dt>
      <dd className="mt-0.5 truncate text-sm font-medium text-ink-900">{children}</dd>
    </div>
  );
}
