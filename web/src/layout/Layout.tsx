import { useQueryClient } from "@tanstack/react-query";
import { ClipboardCheck, ClipboardList, FileUp, KeyRound, LayoutDashboard, LogOut, Menu, Search, Upload, Users, X, type LucideIcon } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router";
import { api } from "../api/client";
import { useCurrentUser } from "../auth/RequireAuth";
import { ROLE_LABEL } from "../auth/roles";
import { OutboxProvider, useOutbox } from "../outbox/OutboxContext";
import { Notice } from "../ui/Notice";

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
}

interface NavGroup {
  heading: string;
  items: NavItem[];
}

function initials(name: string): string {
  const letters = name
    .replace(/^(dr|prof)\.?\s+/i, "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]);
  return letters.join("").toUpperCase() || "?";
}

/**
 * The application shell, laid out like a hospital EHR workstation:
 * a dark top bar (identity, patient search, user), a ruled left navigation, and a wide work area.
 * Below tablet width the navigation becomes a slide-in drawer.
 */
export function Layout({ children }: { children: ReactNode }) {
  const me = useCurrentUser();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [logoutError, setLogoutError] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [search, setSearch] = useState("");

  useEffect(() => setDrawer(false), [pathname]);

  async function logout() {
    setLogoutError(false);
    try {
      await api<void>("/auth/logout", { method: "POST" });
    } catch {
      setLogoutError(true);
      return;
    }
    queryClient.clear();
    navigate("/login", { replace: true });
  }

  function findPatient(event: FormEvent) {
    event.preventDefault();
    const wanted = search.replace(/\s+/g, "").toUpperCase();
    setSearch("");
    navigate(wanted ? `/patients?q=${encodeURIComponent(wanted)}` : "/patients");
  }

  const groups: NavGroup[] = [{ heading: "Workspace", items: [{ to: "/", label: "Dashboard", icon: LayoutDashboard, end: true }] }];
  if (me.role === "doctor") {
    groups[0].items.push({ to: "/capture", label: "Upload documents", icon: FileUp });
  }
  groups.push({
    heading: "Patient records",
    items: [
      { to: "/patients", label: "Patients", icon: Users },
      { to: "/review", label: "Review uploads", icon: ClipboardCheck },
      { to: "/records", label: "All records", icon: ClipboardList },
    ],
  });
  if (me.role === "admin") groups.push({ heading: "Administration", items: [{ to: "/accounts", label: "Accounts", icon: KeyRound }] });

  const nav = (
    <nav aria-label="Main" className="flex h-full flex-col">
      <div className="flex-1 space-y-5 overflow-y-auto px-2.5 py-4">
        {groups.map((group) => (
          <div key={group.heading}>
            <p className="mb-1.5 px-2.5 text-[0.6875rem] font-semibold uppercase tracking-wider text-ink-500">{group.heading}</p>
            <ul className="space-y-0.5">
              {group.items.map(({ to, label, icon: Icon, end }) => (
                <li key={to}>
                  <NavLink
                    to={to}
                    end={end}
                    className={({ isActive }) =>
                      `flex min-h-10 items-center gap-2.5 rounded border-l-[3px] px-2.5 text-sm font-medium transition-colors md:min-h-8 ${
                        isActive ? "border-brand-600 bg-brand-50 text-brand-800" : "border-transparent text-ink-700 hover:bg-ink-100 hover:text-ink-900"
                      }`
                    }
                  >
                    <Icon aria-hidden="true" className="size-4 shrink-0" />
                    {label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="border-t border-ink-200 px-4 py-3">
        <p className="text-[0.6875rem] font-semibold uppercase tracking-wider text-ink-500">Research partners</p>
        <div className="mt-2 flex items-center gap-3">
          <img src="/logo-bigmatrix.png" alt="Big-Matrix Lab" className="h-6 w-auto" />
          <img src="/logo-nsu.png" alt="North South University" className="h-7 w-auto" />
        </div>
        <p className="mt-2 text-[0.6875rem] leading-snug text-ink-500">Data collection for a lung cancer research study. No direct identifiers are stored.</p>
      </div>
    </nav>
  );

  return (
    <OutboxProvider>
      <div className="min-h-dvh">
        <header className="sticky top-0 z-40 bg-navy-900 pt-[env(safe-area-inset-top)] text-white shadow-[0_1px_0_0_rgb(255,255,255,0.06)_inset]">
          <div className="flex h-12 items-center gap-3 px-3 md:px-4">
            <button type="button" aria-label={drawer ? "Close menu" : "Open menu"} aria-expanded={drawer} onClick={() => setDrawer(!drawer)} className="grid size-10 place-items-center rounded text-white/80 hover:bg-white/10 md:hidden">
              {drawer ? <X aria-hidden="true" className="size-5" /> : <Menu aria-hidden="true" className="size-5" />}
            </button>
            <Link to="/" className="flex min-w-0 items-center gap-2.5 rounded pr-2">
              <span className="grid h-8 place-items-center rounded bg-white px-1.5">
                <img src="/logo-amcgh.png" alt="" className="h-6 w-auto" />
              </span>
              <span className="min-w-0 leading-tight">
                <span className="block truncate text-sm font-semibold">AMCGH Capture</span>
                <span className="hidden truncate text-[0.6875rem] text-white/60 lg:block">Ahsania Mission Cancer &amp; General Hospital · Clinical Data Platform</span>
              </span>
            </Link>

            <form role="search" onSubmit={findPatient} className="relative mx-auto hidden w-full max-w-md md:block">
              <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-white/50" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Quick search by RC number"
                placeholder="Search patient ID (RC number)…"
                autoComplete="off"
                className="h-8 w-full rounded border border-white/15 bg-white/10 pl-8 pr-3 text-sm text-white placeholder:text-white/50 transition-colors hover:bg-white/15 focus:border-white/40 focus:bg-white/15 focus:outline-none"
              />
            </form>

            <div className="ml-auto flex items-center gap-1.5 md:gap-3">
              <OutboxCount />
              <div className="flex items-center gap-2.5 border-l border-white/15 pl-3">
                <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full bg-brand-500 text-xs font-semibold text-white">
                  {initials(me.name)}
                </span>
                <span className="hidden flex-col leading-tight md:flex">
                  <span className="max-w-44 truncate text-sm font-semibold">{me.name}</span>
                  <span className="text-[0.6875rem] text-white/60">{ROLE_LABEL[me.role]}</span>
                </span>
              </div>
              <button type="button" onClick={() => void logout()} className="inline-flex min-h-9 items-center gap-1.5 rounded px-2.5 text-sm font-medium text-white/80 transition-colors hover:bg-white/10 hover:text-white">
                <LogOut aria-hidden="true" className="size-4" />
                <span className="sr-only lg:not-sr-only">Log out</span>
              </button>
            </div>
          </div>
          {logoutError && (
            <div className="px-4 pb-3">
              <Notice tone="error">Could not sign out. Check the connection and try again.</Notice>
            </div>
          )}
        </header>

        <div className="flex">
          {/* Desktop: a fixed navigation column. */}
          <aside className="sticky top-12 hidden h-[calc(100dvh-3rem)] w-56 shrink-0 border-r border-ink-200 bg-white md:block">{nav}</aside>

          {/* Phone / small tablet: a slide-in drawer. */}
          {drawer && (
            <div className="fixed inset-0 top-12 z-30 md:hidden">
              <button type="button" aria-label="Close menu" onClick={() => setDrawer(false)} className="absolute inset-0 bg-navy-950/50" />
              <aside className="absolute inset-y-0 left-0 w-64 max-w-[85vw] border-r border-ink-200 bg-white shadow-float">{nav}</aside>
            </div>
          )}

          <main className="min-w-0 flex-1 px-3 pb-10 pt-4 md:px-6 md:pt-5">
            <div className="mx-auto w-full max-w-[96rem]">{children}</div>
          </main>
        </div>
      </div>
    </OutboxProvider>
  );
}

function OutboxCount() {
  const { items } = useOutbox();
  const waiting = items.filter((item) => !item.failed).length;
  if (waiting === 0) return null;
  return (
    <span className="inline-flex min-h-7 items-center gap-1.5 rounded bg-amber-400 px-2 text-xs font-semibold text-amber-950">
      <Upload aria-hidden="true" className="size-3.5" />
      <span className="tabular-nums">{waiting}</span>
      <span className="sr-only sm:not-sr-only">waiting to upload</span>
    </span>
  );
}
