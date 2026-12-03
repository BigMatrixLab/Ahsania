import { ChevronLeft } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { pageTitle } from "./styles";

/** Title, one line of context and the page's main actions. `back` adds a breadcrumb-style way out for pages reached from a list. */
export function PageHeader({ title, subtitle, actions, back, titleAddon }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; back?: { to: string; label: string }; titleAddon?: ReactNode }) {
  return (
    <header className="mb-4 border-b border-ink-200 pb-3">
      {back && (
        <Link to={back.to} className="-ml-1 mb-1 inline-flex min-h-7 items-center gap-1 rounded px-1 text-xs font-medium text-brand-700 transition-colors hover:bg-brand-50 hover:text-brand-800">
          <ChevronLeft aria-hidden="true" className="size-3.5" />
          {back.label}
        </Link>
      )}
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className={pageTitle}>{title}</h1>
            {titleAddon}
          </div>
          {subtitle && <p className="mt-0.5 max-w-3xl text-[0.8125rem] text-ink-600">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  );
}
