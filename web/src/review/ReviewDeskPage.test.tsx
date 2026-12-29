// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RecordDetail, Role, Status } from "../api/types";
import { RecordRedirect, ReviewRedirect } from "./Redirects";
import ReviewDeskPage from "./ReviewDeskPage";

const state: { role: Role; records: RecordDetail[]; calls: { url: string; body: any }[]; refuse: boolean } = { role: "doctor", records: [], calls: [], refuse: false };
vi.mock("../auth/RequireAuth", () => ({ useCurrentUser: () => ({ id: 1, name: "D", username: "d", role: state.role }) }));

const template = (key: string, kind = "form") => ({
  key, title: key, version: 1, phase: 1, kind, locked: false,
  definition: { key, kind, fields: [
    { key: "visit_date", label: "Visit date", type: "date", required: true, section: "Visit" },
    { key: "notes", label: "Notes", type: "text", required: false, section: "Other" },
  ] },
});

function record(id: string, key: string, status: Status = "draft", extra: Partial<RecordDetail> = {}): RecordDetail {
  return {
    id, reg_no: "RC1", template_key: key, template_title: key, template_version: 1, status, extraction_status: "done", document_date: null,
    created_by_id: 1, created_by_name: "D", created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-01T00:00:00Z", last_event: null,
    ai_amber: 0, ai_red: 0, sent_to_admin: false, values: {}, extraction: null, extraction_queued_at: null, row_version: 2,
    files: [], events: [], template: template(key, key === "patient_documents" ? "document" : "form"), errors: [], duplicate_of: [],
    hospital_snapshot: null, hospital_sync: null, ...extra,
  } as RecordDetail;
}

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const NEXT: Record<string, Status> = { submit: "pending_admin", approve: "approved", return: "draft", reopen: "draft" };

beforeEach(() => {
  Object.assign(state, { role: "doctor", records: [], calls: [], refuse: false });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const body = init.body ? JSON.parse(String(init.body)) : null;
    if (init.method) state.calls.push({ url, body });
    if (url === "/api/templates") return reply([template("import_patient"), template("treatment")]);
    if (url.endsWith("/pacs-pull")) return reply({ enabled: false, studies_at_pacs: 0, added: 0, failed: 0 });
    if (url === "/api/patients/RC1") return reply({ reg_no: "RC1", profile: { age_years: 60, sex: "male", stage_group: "IIIA" }, records: state.records });
    if (url === "/api/patients/RC1/transition") {
      if (state.refuse) return reply({ detail: "stale" }, 409);
      state.records = state.records.map((r) => (r.id in body.versions ? { ...r, status: NEXT[body.action], row_version: r.row_version + 1 } : r));
      return reply(state.records);
    }
    const [, id, action] = /\/api\/records\/([^/]+)\/?(.*)/.exec(url)!;
    const found = state.records.find((r) => r.id === id)!;
    if (action === "values") {
      const updated = { ...found, values: body.values, row_version: found.row_version + 1 };
      state.records = state.records.map((r) => (r.id === id ? updated : r));
      return reply(updated);
    }
    return reply(found);
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Where() {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
}

function open(path = "/patients/RC1") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Where />
        <Routes>
          <Route path="/patients/:regNo" element={<ReviewDeskPage />} />
          <Route path="/review/:regNo" element={<ReviewRedirect />} />
          <Route path="/records/:id" element={<RecordRedirect />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const moves = () => state.calls.filter((c) => c.url.endsWith("/transition"));

it("redirects old review links and keeps the chosen document", async () => {
  state.records = [record("d1", "patient_documents"), record("d2", "patient_documents", "draft", { document_kind: "prescription", document_date: "2026-10-12" })];
  open("/review/RC1?doc=d2");
  const picker = await screen.findByRole<HTMLSelectElement>("combobox", { name: /Document/ });
  expect(picker.value).toBe("d2");
  expect(screen.getByRole("option", { name: /Prescription · 12 Oct 2026/ })).toBeTruthy();
  expect(screen.getByTestId("where").textContent).toBe("/patients/RC1?doc=d2");
  expect(screen.getByText("60 y · male · stage IIIA")).toBeTruthy();
});

it("opens an old record link on its form tab, without a document pane", async () => {
  state.records = [record("f1", "import_patient"), record("f2", "treatment")];
  open("/records/f2");
  expect((await screen.findByRole("tab", { name: /Treatment/ })).getAttribute("aria-selected")).toBe("true");
  expect(screen.queryByRole("combobox", { name: /Document/ })).toBeNull();
  expect(screen.queryByText(/PACS/)).toBeNull();
});

it("saves unsaved edits, then sends the whole patient once", async () => {
  state.records = [record("f1", "import_patient"), record("d1", "patient_documents")];
  open();
  await userEvent.type(await screen.findByLabelText("Visit date"), "2026-10-01");
  await userEvent.click(screen.getByRole("button", { name: "Approve and send to admin" }));
  expect(await screen.findByText("Sent to the admin")).toBeTruthy();
  expect(moves()).toEqual([{ url: "/api/patients/RC1/transition", body: { action: "submit", comment: null, versions: { f1: 3, d1: 2 } } }]);
});

it("lists what is missing and jumps to it", async () => {
  state.records = [
    record("f1", "import_patient"),
    record("f2", "treatment", "draft", { errors: [{ path: "notes", message: "required" }] }),
    record("d1", "patient_documents", "draft", { errors: [{ path: "visit_date", message: "required" }] }),
  ];
  open();
  await userEvent.click(await screen.findByRole("button", { name: "Approve and send to admin" }));
  await userEvent.click(await screen.findByRole("button", { name: "Notes" }));
  expect(await screen.findByText("Needed before sending")).toBeTruthy();
  expect(screen.getByRole("tab", { name: /Treatment/ }).getAttribute("aria-selected")).toBe("true");
  await userEvent.click(screen.getByRole("button", { name: "Visit date" }));
  await waitFor(() => expect(screen.getByTestId("where").textContent).toContain("view=document"));
  expect(moves()).toHaveLength(0);
});

it("waits while a document is being read", async () => {
  state.records = [record("f1", "import_patient"), record("d1", "patient_documents", "processing")];
  open();
  expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Approve and send to admin" })).disabled).toBe(true);
});

it("shows the admin's comment at the top", async () => {
  const event = { id: 1, action: "return", comment: "Check the date", actor_name: "Ann", created_at: "2026-10-02T00:00:00Z", field_changes: null, field_flags: null };
  state.records = [record("f1", "import_patient", "draft", { sent_to_admin: true, events: [event] })];
  open();
  expect(await screen.findByText("Sent back by Ann: Check the date")).toBeTruthy();
});

it("lets the admin send back or approve everything", async () => {
  state.role = "admin";
  state.records = [record("f1", "import_patient", "pending_admin"), record("f2", "treatment", "pending_admin")];
  open();
  const bar = within(await screen.findByRole("region", { name: "Approval" }));
  await userEvent.click(bar.getByRole("button", { name: /Send back/ }));
  await userEvent.type(bar.getByLabelText("What needs fixing?"), "Fix it");
  await userEvent.click(bar.getByRole("button", { name: "Confirm" }));
  expect(await bar.findByText("Sent back to the doctor")).toBeTruthy();
  expect(moves()[0].body).toEqual({ action: "return", comment: "Fix it", versions: { f1: 2, f2: 2 } });
});

it("says so when the records changed underneath", async () => {
  state.role = "admin";
  state.refuse = true;
  state.records = [record("f1", "import_patient", "pending_admin")];
  open();
  await userEvent.click(await screen.findByRole("button", { name: "Approve" }));
  expect(await screen.findByText(/Nothing was applied/)).toBeTruthy();
});
