import { CornerUpLeft, FileSearch, FileText, FileUp, Inbox, type LucideIcon } from "lucide-react";
import { Link, useLocation } from "react-router";
import { useRecords } from "../api/hooks";
import { useCurrentUser } from "../auth/RequireAuth";
import { useOutbox } from "../outbox/OutboxContext";
import { RecordList } from "../records/RecordList";
import { Notice } from "../ui/Notice";
import { PageHeader } from "../ui/PageHeader";
import { Panel } from "../ui/Panel";
import { ListSkeleton } from "../ui/Skeleton";
import { secondaryButton } from "../ui/styles";

function greeting(now = new Date()): string {
  const hour = now.getHours();
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

export default function HomePage() {
  const me = useCurrentUser();
  const location = useLocation();
  const notice = (location.state as { notice?: string } | null)?.notice;
  return (
    <div className="space-y-4">
      {notice && (
        <Notice tone="ok" role="status">
          {notice}
        </Notice>
      )}
      {me.role === "doctor" ? <DoctorHome name={me.name} /> : <AdminHome />}
    </div>
  );
}

/** A launcher on the dashboard's side panel. `primary` is the one most visits begin with. */
function ActionCard({ to, icon: Icon, title, text, primary = false }: { to: string; icon: LucideIcon; title: string; text: string; primary?: boolean }) {
  const tone = primary ? "border-brand-700 bg-brand-700 text-white hover:bg-brand-800 active:bg-brand-900" : "border-ink-200 bg-white text-ink-900 hover:border-brand-400 hover:bg-brand-50/50";
  const chip = primary ? "bg-white/15 text-white" : "bg-brand-50 text-brand-700";
  return (
    <Link to={to} className={`flex items-center gap-3 rounded border p-3 transition-colors ${tone}`}>
      <span aria-hidden="true" className={`grid size-9 shrink-0 place-items-center rounded ${chip}`}>
        <Icon className="size-5" />
      </span>
      <span className="block min-w-0">
        <span className="block text-sm font-semibold">{title}</span>
        <span className={`mt-px block text-xs ${primary ? "text-brand-100" : "text-ink-600"}`}>{text}</span>
      </span>
    </Link>
  );
}

function DoctorHome({ name }: { name: string }) {
  const outbox = useOutbox();
  const drafts = useRecords({ status: "draft", mine: true });
  const reading = useRecords({ status: "processing", mine: true });
  const waitingForAdmin = useRecords({ status: "pending_admin", mine: true });
  const approved = useRecords({ status: "approved", mine: true });
  const waiting = outbox.items.filter((item) => !item.failed);
  const refused = outbox.items.filter((item) => item.failed);
  const sentBack = (drafts.data ?? []).filter((r) => r.sent_to_admin);
  const otherDrafts = (drafts.data ?? []).filter((r) => !r.sent_to_admin);

  return (
    <>
      <PageHeader title={`${greeting()}, ${name}`} subtitle="Your worklist: start a capture, or pick up where you left off." />

      <nav aria-label="My records" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <CountTile to="/records?status=draft&mine=1" label="Drafts" count={drafts.data?.length} accent="border-t-blue-500" />
        <CountTile to="/records?status=processing&mine=1" label="Being read" count={reading.data?.length} accent="border-t-ink-400" />
        <CountTile to="/records?status=pending_admin&mine=1" label="With admin" count={waitingForAdmin.data?.length} accent="border-t-violet-500" />
        <CountTile to="/records?status=approved&mine=1" label="Done" count={approved.data?.length} accent="border-t-emerald-500" />
      </nav>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <div className="space-y-4">
          {(waiting.length > 0 || outbox.othersWaiting > 0 || refused.length > 0) && (
            <div className="space-y-2">
              {waiting.length > 0 && (
                <Notice tone="warn">
                  <p className="font-medium">{waiting.length} waiting to upload</p>
                  <button type="button" onClick={() => void outbox.flush()} className={`${secondaryButton} mt-2`}>
                    Try now
                  </button>
                </Notice>
              )}
              {outbox.othersWaiting > 0 && <p className="text-sm text-ink-700">{outbox.othersWaiting} waiting for another user to sign in on this device</p>}
              {refused.map((item) => (
                <Notice key={item.id} tone="error">
                  <p>
                    Upload refused for {item.meta.reg_no ?? "an earlier capture"}: {item.error}
                  </p>
                  <button type="button" onClick={() => void outbox.discard(item.id)} className={`${secondaryButton} mt-2`}>
                    Discard
                  </button>
                </Notice>
              ))}
            </div>
          )}
          {sentBack.length > 0 && (
            <Panel title="Sent back to me" icon={CornerUpLeft} tone="text-amber-800" count={sentBack.length} flush>
              <RecordList records={sentBack} empty="" />
            </Panel>
          )}
          {(reading.data?.length ?? 0) > 0 && (
            <Panel title="Being read" icon={FileSearch} count={reading.data?.length} flush>
              <RecordList records={reading.data ?? []} empty="" />
            </Panel>
          )}
          <Panel title="My drafts" icon={FileText} count={otherDrafts.length} flush>
            {drafts.isPending ? <ListSkeleton rows={2} /> : <RecordList records={otherDrafts} empty="No drafts. Start by uploading documents." />}
          </Panel>
        </div>

        <aside className="space-y-4 lg:sticky lg:top-16">
          <Panel title="Quick actions">
            <div className="space-y-2">
              <ActionCard primary to="/capture" icon={FileUp} title="Upload documents" text="A patient's prescriptions and reports, together" />
              <ActionCard to="/review" icon={FileSearch} title="Review uploads" text="Compare pages with the filled forms" />
            </div>
          </Panel>
        </aside>
      </div>
    </>
  );
}

function AdminHome() {
  const queue = useRecords({ status: "pending_admin" });
  const oldestFirst = [...(queue.data ?? [])].sort((a, b) => a.updated_at.localeCompare(b.updated_at));
  const count = queue.data?.length;
  return (
    <section>
      <PageHeader
        title="Waiting for admin"
        titleAddon={
          count ? (
            <span className="inline-flex items-center gap-1.5 rounded border border-violet-200 bg-violet-50 px-2 py-px text-sm font-semibold tabular-nums text-violet-800">
              <Inbox aria-hidden="true" className="size-4" />
              {count}
            </span>
          ) : undefined
        }
        subtitle="Review queue, oldest first. Open a record to check the values, then approve it or send it back."
      />
      {queue.isPending ? <ListSkeleton /> : <RecordList records={oldestFirst} empty="Nothing is waiting. Records appear here when a doctor sends them." />}
    </section>
  );
}

function CountTile({ to, label, count, accent }: { to: string; label: string; count: number | undefined; accent: string }) {
  return (
    <Link to={to} className={`flex flex-col gap-1 rounded-md border border-t-[3px] border-ink-200 bg-white px-4 py-3 shadow-panel transition-colors hover:bg-brand-50/40 ${accent}`}>
      <span className="text-[0.6875rem] font-semibold uppercase tracking-wider text-ink-600">{label}</span>
      <span className="text-3xl font-semibold leading-none tabular-nums text-ink-900">{count ?? "…"}</span>
    </Link>
  );
}
